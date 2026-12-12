"use client";

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import QRCode from 'react-qr-code';
import styles from './page.module.css';
import DateRangePicker from '../../../components/DateRangePicker';
import { db, auth, storage } from "../../../lib/firebase";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { collection, onSnapshot, query, orderBy, Timestamp, doc, updateDoc, writeBatch, getDoc, serverTimestamp, limit, runTransaction, addDoc } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { createJenniShipment } from '../../../lib/jenni-api';
import { createPrimeShipment } from '../../../lib/prime-api';
import { createAlbarqShipment } from '../../../lib/albarq-api';
import { generateFastLabelsPdfBlob, downloadPdfsAsZip, openDatedSubDirectory, writeBlobToDirectory, triggerBlobDownload, openPdfBlobInBrowser, LabelOrderPayload } from '../../../lib/exportLabelsPdf';
import * as XLSX from 'xlsx';

export default function OrdersListPage() {
  const [orders, setOrders] = useState<any[]>([]);
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [showCompanyModal, setShowCompanyModal] = useState(false);
  const [printModalState, setPrintModalState] = useState<{ show: boolean; size: string }>({ show: false, size: '100x150' });
  const [printStoreNameMode, setPrintStoreNameMode] = useState<'auto' | 'custom'>('auto');
  const [customPrintStoreName, setCustomPrintStoreName] = useState<string>('');
  const [showBatchPdfModal, setShowBatchPdfModal] = useState<boolean>(false);
  const [readyDirectPdfs, setReadyDirectPdfs] = useState<{ fileName: string; url: string; blob: Blob; opened: boolean }[]>([]);
  const [batchPdfSelectedKeys, setBatchPdfSelectedKeys] = useState<string[]>([]);
  const [batchPdfCustomNames, setBatchPdfCustomNames] = useState<Record<string, string>>({});
  const [batchPdfConfig, setBatchPdfConfig] = useState<{
    template: 'default';
    size: '100x100' | '100x150' | '80x120';
    includeDeliveryCost: boolean;
    downloadMode: 'folder' | 'direct' | 'zip';
  }>({
    template: 'default',
    size: '100x150',
    includeDeliveryCost: true,
    downloadMode: 'folder'
  });
  const [batchPdfProgress, setBatchPdfProgress] = useState<{
    active: boolean;
    currentFile: number;
    totalFiles: number;
    currentProductName: string;
    currentLabel: number;
    totalLabels: number;
  }>({
    active: false,
    currentFile: 0,
    totalFiles: 0,
    currentProductName: '',
    currentLabel: 0,
    totalLabels: 0
  });

  useEffect(() => {
    try {
      const savedMode = localStorage.getItem('waybill_store_name_mode') as 'auto' | 'custom' | null;
      if (savedMode) setPrintStoreNameMode(savedMode);
      const savedName = localStorage.getItem('default_waybill_store_name');
      if (savedName) setCustomPrintStoreName(savedName);
    } catch (_) { }
  }, []);
  const [dateFilter, setDateFilter] = useState('الكل'); // Modified to show All conceptually first
  const [showArchivedInFilter, setShowArchivedInFilter] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');

  const [isSendingToDelivery, setIsSendingToDelivery] = useState(false);
  const currentUserId = 'default_tenant';
  const [isAdmin, setIsAdmin] = useState(true);

  const PRIMARY_STORE_UID = 'guAXkcygceeBkpwtFdf1n8O3dRX2';
  const [storeUid, setStoreUid] = useState<string>(PRIMARY_STORE_UID);
  const activeUid = storeUid || PRIMARY_STORE_UID;

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (user) {
        try {
          const mappingRef = doc(db, 'employee_mappings', user.uid);
          const snap = await getDoc(mappingRef);
          if (snap.exists() && snap.data()?.adminUid) {
            setStoreUid(snap.data().adminUid);
            setIsAdmin(false);
          } else if (!user.isAnonymous) {
            setStoreUid(user.uid);
            setIsAdmin(true);
          } else {
            setStoreUid(PRIMARY_STORE_UID);
            setIsAdmin(true);
          }
        } catch (e) {
          setStoreUid(PRIMARY_STORE_UID);
          setIsAdmin(false);
        }
      } else {
        setStoreUid(PRIMARY_STORE_UID);
        setIsAdmin(false);
      }
    });
    return () => unsubscribe();
  }, []);

  // Custom Modals
  const [notificationModal, setNotificationModal] = useState({ show: false, message: '' });

  // Details Modal State
  const [selectedOrder, setSelectedOrder] = useState<any | null>(null);
  const [orderLogs, setOrderLogs] = useState<any[]>([]);
  const [isFetchingLogs, setIsFetchingLogs] = useState(false);

  // Helper to parse dates from various formats (Timestamp, Date, String, Number)
  const parseLogDate = (val: any): Date => {
    if (!val) return new Date(0);
    if (typeof val.toDate === 'function') return val.toDate();
    if (val instanceof Date) return val;
    if (typeof val === 'number') return new Date(val);
    if (typeof val === 'string') {
      const parts = val.split(/[\s-]+/);
      if (parts[0] && parts[0].includes('/')) {
        const [d, m, y] = parts[0].split('/').map(Number);
        if (d && m && y) {
          const dObj = new Date(y, m - 1, d);
          return isNaN(dObj.getTime()) ? new Date(val) : dObj;
        }
      }
      const parsed = new Date(val);
      return isNaN(parsed.getTime()) ? new Date(0) : parsed;
    }
    if (val.seconds) return new Date(val.seconds * 1000);
    return new Date(0);
  };

  // Synthesize complete log history so past and new orders show full details
  const buildCompleteOrderLogs = (fetchedLogs: any[], order: any) => {
    if (!order) return fetchedLogs || [];
    const logs = [...(fetchedLogs || [])];

    // 1. Order Creation Event
    const hasCreationLog = logs.some(l =>
      (l.action && (l.action.includes('إنشاء') || l.action.includes('تثبيت'))) ||
      (l.details && (l.details.includes('إنشاء') || l.details.includes('تثبيت')))
    );
    if (!hasCreationLog && (order.date || order.createdAt)) {
      const isFromMobile = order.source === 'mobile_app' || order.createdVia === 'mobile_app' || (order.notes && order.notes.includes('تطبيق')) || (order.notes && order.notes.includes('وصل باركود'));
      const creator = order.systemUser || order.employeeName || order.bookingEmployeeName || 'النظام';
      const createTime = order.createdAt || order.date || new Date();
      logs.push({
        id: 'synthetic-creation',
        action: 'إنشاء الطلب',
        details: isFromMobile
          ? `تم إنشاء وتثبيت الطلب من تطبيق الهاتف برقم #${order.orderNumber || order.receiptNumber || order.id?.slice(0, 6)}`
          : `تم إنشاء وتثبيت الطلب في المنصة برقم #${order.orderNumber || order.receiptNumber || order.id?.slice(0, 6)}`,
        employeeName: creator,
        timestamp: createTime,
        type: 'create'
      });
    }

    // 2. Price Adjustment Event (Discrepancy / Treasury / Manual)
    const hasPriceLog = logs.some(l =>
      (l.action && (l.action.includes('تعديل سعر') || l.action.includes('تعديل السعر'))) ||
      (l.details && (l.details.includes('المبلغ الصافي') || l.details.includes('السعر القديم') || l.details.includes('تعديل السعر')))
    );
    if (!hasPriceLog && (order.priceAdjusted || (order.originalTotalAmount && Number(order.originalTotalAmount) !== Number(order.totalAmount)))) {
      const oldPrice = Number(order.originalTotalAmount || 0);
      const newPrice = Number(order.totalAmount || 0);
      logs.push({
        id: 'synthetic-price-adjustment',
        action: 'تعديل السعر في الخزينة',
        details: `تم تعديل المبلغ الصافي من ${oldPrice > 0 ? oldPrice.toLocaleString() + ' د.ع' : 'السعر السابق'} إلى ${newPrice.toLocaleString()} د.ع وقبول التعديل في الخزينة`,
        employeeName: order.settledBy || 'الخزينة',
        timestamp: order.settledAt || order.updatedAt || order.date || new Date(),
        type: 'finance'
      });
    }

    // 3. Treasury Settlement Event
    const hasSettlementLog = logs.some(l =>
      (l.action && (l.action.includes('تسوية') || l.action.includes('توريد') || l.action.includes('الخزينة'))) ||
      (l.details && (l.details.includes('تسوية') || l.details.includes('الخزينة')))
    );
    if (!hasSettlementLog && (order.is_settled === true || order.settlementStatementId)) {
      logs.push({
        id: 'synthetic-settlement',
        action: 'تسوية واستلام الخزينة',
        details: `تم توريد المبلغ الصافي (${Number(order.totalAmount || 0).toLocaleString()} د.ع) إلى الخزينة بنجاح${order.settlementStatementId ? ` (كشف رقم #${order.settlementStatementId})` : ''}`,
        employeeName: order.settledBy || 'الخزينة',
        timestamp: order.settledAt || order.updatedAt || order.date || new Date(),
        type: 'finance'
      });
    }

    // 4. Shipping Company Status / Note Event (if present and not logged)
    const hasDeliveryLog = logs.some(l =>
      (l.action && (l.action.includes('شركة') || l.action.includes('تلقائي') || l.action.includes('مزامنة'))) ||
      (l.employeeName && (l.employeeName.includes('البرق') || l.employeeName.includes('جيني') || l.employeeName.includes('شركة')))
    );
    if (!hasDeliveryLog && (order.deliveryStatus || order.deliveryNote)) {
      const company = order.shippingCompany || order.shipmentCompany || 'شركة التوصيل';
      let deliveryDetails = `حالة الشحنة لدى شركة التوصيل: ${order.deliveryStatus || 'قيد المتابعة'}`;
      if (order.deliveryNote) {
        deliveryDetails += ` - ملاحظة المندوب: "${order.deliveryNote}"`;
      }
      logs.push({
        id: 'synthetic-delivery-note',
        action: `تحديث شركة التوصيل (${company})`,
        details: deliveryDetails,
        employeeName: company,
        timestamp: order.updatedAt || order.date || new Date(),
        type: 'delivery'
      });
    }

    // Sort descending (newest first)
    return logs.sort((a, b) => {
      const timeA = parseLogDate(a.timestamp).getTime();
      const timeB = parseLogDate(b.timestamp).getTime();
      return timeB - timeA;
    });
  };

  useEffect(() => {
    if (selectedOrder) {
      setIsFetchingLogs(true);
      const uid = activeUid;
      const logsRef = collection(db, 'users', uid, 'orders', selectedOrder.id, 'logs');
      const q = query(logsRef, orderBy('timestamp', 'desc'));

      const unsub = onSnapshot(q, (snapshot) => {
        const fetchedLogs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        const completeLogs = buildCompleteOrderLogs(fetchedLogs, selectedOrder);
        setOrderLogs(completeLogs);
        setIsFetchingLogs(false);
      }, (error) => {
        console.error("Error fetching logs:", error);
        setOrderLogs(buildCompleteOrderLogs([], selectedOrder));
        setIsFetchingLogs(false);
      });
      return () => unsub();
    } else {
      setOrderLogs([]);
    }
  }, [selectedOrder]);

  const logOrderAction = async (orderId: string, actionType: string, details: string) => {
    try {
      const uid = auth.currentUser?.uid;
      if (!uid) return;
      const logsRef = collection(db, 'users', uid, 'orders', orderId, 'logs');
      await addDoc(logsRef, {
        action: actionType,
        details: details,
        employeeName: auth.currentUser?.displayName || auth.currentUser?.email || 'الموظف',
        timestamp: serverTimestamp()
      });
    } catch (e) {
      console.error('Failed to log order action:', e);
    }
  };

  const addLogToBatch = (batch: any, orderId: string, actionType: string, details: string) => {
    const uid = activeUid;
    const logsRef = collection(db, 'users', uid, 'orders', orderId, 'logs');
    batch.set(doc(logsRef), {
      action: actionType,
      details: details,
      employeeName: auth.currentUser?.displayName || auth.currentUser?.email || 'الموظف',
      timestamp: serverTimestamp()
    });
  };

  // Edit Modal State
  const [editingOrder, setEditingOrder] = useState<any | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);
  const [showGovDropdownEdit, setShowGovDropdownEdit] = useState(false);
  const [baseProducts, setBaseProducts] = useState<any[]>([]);
  const [compositeProductsData, setCompositeProductsData] = useState<any[]>([]);
  const [categoriesDb, setCategoriesDb] = useState<any[]>([]);
  const [pagesDb, setPagesDb] = useState<any[]>([]);
  const [shippingCompanies, setShippingCompanies] = useState<any[]>([]);

  const [searchQueryEdit, setSearchQueryEdit] = useState('');
  const [showProductDropdownEdit, setShowProductDropdownEdit] = useState(false);
  const [orderToDelete, setOrderToDelete] = useState<any | null>(null);
  const [activeTab, setActiveTab] = useState('all');
  const [selectedStatus, setSelectedStatus] = useState('all');
  const [isolatedOrderIds, setIsolatedOrderIds] = useState<string[]>([]);
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [isBarcodeMode, setIsBarcodeMode] = useState(false);
  const [showReturnReceiptModal, setShowReturnReceiptModal] = useState(false);

  // Category / Page / Product Filter States
  const [filterByProduct, setFilterByProduct] = useState<string[]>([]);
  const [filterByPage, setFilterByPage] = useState<string[]>([]);
  const [pageSearchTerm, setPageSearchTerm] = useState("");
  const [mainCatSearchTerm, setMainCatSearchTerm] = useState("");
  const [productSearchTerm, setProductSearchTerm] = useState("");
  const [filterByMainCat, setFilterByMainCat] = useState<string[]>([]);
  const [filterBySubCat, setFilterBySubCat] = useState<string[]>([]);
  const [openFilterDropdown, setOpenFilterDropdown] = useState<string | null>(null);
  const [showStatsModal, setShowStatsModal] = useState(false);
  const [showReturnsModal, setShowReturnsModal] = useState(false);
  const [returnsScannerInput, setReturnsScannerInput] = useState('');
  const returnsScannerInputRef = React.useRef<HTMLInputElement>(null);
  const [recentlyReceivedReturns, setRecentlyReceivedReturns] = useState<any[]>([]);
  const [isReceivingReturn, setIsReceivingReturn] = useState(false);
  const [statsActiveTab, setStatsActiveTab] = useState<'kpis' | 'products' | 'mainCat' | 'subCat' | 'pages'>('kpis');
  const [showSingleReceiveModal, setShowSingleReceiveModal] = useState(false);
  const [singleReceiveOrderId, setSingleReceiveOrderId] = useState<string | null>(null);
  const [singleReceiveEmployee, setSingleReceiveEmployee] = useState('');

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(25);

  // Settlement states and wallets removed (Moved to Treasury Page)
  const [receiverEmployee, setReceiverEmployee] = useState('');
  const [deliveryAgent, setDeliveryAgent] = useState('');
  const [returnBatchFile, setReturnBatchFile] = useState<File | null>(null);
  const [isUploadingFile, setIsUploadingFile] = useState(false);
  const [employeesList, setEmployeesList] = useState<string[]>([]);
  const [returnsArchive, setReturnsArchive] = useState<any[]>([]);
  const [selectedReturnBatch, setSelectedReturnBatch] = useState<any | null>(null);
  const [selectedReturnMonth, setSelectedReturnMonth] = useState<string | null>(null);
  const [selectedReturnDay, setSelectedReturnDay] = useState<string | null>(null);
  const [selectedBatchOrderIds, setSelectedBatchOrderIds] = useState<string[]>([]);
  const barcodeBufferRef = React.useRef('');

  const [showBulkDropdown, setShowBulkDropdown] = useState(false);
  const bulkActionsRef = React.useRef<HTMLDivElement>(null);
  const [showBulkSelectModal, setShowBulkSelectModal] = useState(false);
  const [bulkSelectText, setBulkSelectText] = useState('');

  const [showStatusFilterDropdown, setShowStatusFilterDropdown] = useState(false);
  const statusFilterRef = React.useRef<HTMLDivElement>(null);
  const [showPrintDropdown, setShowPrintDropdown] = useState(false);
  const printDropdownRef = React.useRef<HTMLDivElement>(null);
  const [showExportDropdown, setShowExportDropdown] = useState(false);
  const exportDropdownRef = React.useRef<HTMLDivElement>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  // Column Visibility State
  const defaultVisibleColumns = {
    id: true,
    governorate: true,
    phone: true,
    phone2: true,
    quantity: true,
    totalAmount: true,
    deliveryCost: true,
    netAmount: true,
    notes: true,
    status: true,
    addDate: true,
    employeeName: true,
    bookingEmployeeName: true,
    shippingCompany: true,
    goodsPosition: true
  };
  const [visibleColumns, setVisibleColumns] = useState<Record<string, boolean>>(defaultVisibleColumns);
  const [showColumnVisibilityDropdown, setShowColumnVisibilityDropdown] = useState(false);
  const columnVisibilityRef = React.useRef<HTMLDivElement>(null);
  const dragLineRef = React.useRef<HTMLDivElement>(null);

  useEffect(() => {
    const saved = localStorage.getItem('orders_visible_columns');
    if (saved) {
      try {
        setVisibleColumns({ ...defaultVisibleColumns, ...JSON.parse(saved) });
      } catch (e) { }
    }
  }, []);


  // Column Widths State
  const defaultColumnWidths = {
    selection: 40,
    id: 110,
    governorate: 120,
    phone: 130,
    phone2: 130,
    quantity: 80,
    totalAmount: 130,
    deliveryCost: 130,
    netAmount: 130,
    notes: 250,
    status: 180,
    addDate: 140,
    employeeName: 180,
    bookingEmployeeName: 180,
    shippingCompany: 140,
    goodsPosition: 140,
    actions: 70
  };
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>(defaultColumnWidths);
  const [resizingCol, setResizingCol] = useState<string | null>(null);
  const [startX, setStartX] = useState(0);
  const [startWidth, setStartWidth] = useState(0);

  useEffect(() => {
    const saved = localStorage.getItem('orders_column_widths');
    if (saved) {
      try {
        setColumnWidths({ ...defaultColumnWidths, ...JSON.parse(saved) });
      } catch (e) { }
    }
  }, []);

  const handleResizeStart = (e: React.MouseEvent, colKey: string) => {
    e.preventDefault();
    e.stopPropagation();
    setResizingCol(colKey);
    setStartX(e.clientX);
    setStartWidth(columnWidths[colKey] || defaultColumnWidths[colKey as keyof typeof defaultColumnWidths] || 100);
  };

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!resizingCol) return;
      if (dragLineRef.current) {
        dragLineRef.current.style.left = `${e.clientX}px`;
      }
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (resizingCol) {
        const diff = startX - e.clientX;
        let newWidth = startWidth + diff;
        if (newWidth < 40) newWidth = 40; // minimum width

        setColumnWidths(prev => {
          const next = {
            ...prev,
            [resizingCol]: newWidth
          };
          localStorage.setItem('orders_column_widths', JSON.stringify(next));
          return next;
        });
        setResizingCol(null);
        if (dragLineRef.current) {
          dragLineRef.current.style.display = 'none';
        }
      }
    };

    if (resizingCol) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      if (dragLineRef.current) {
        dragLineRef.current.style.display = 'block';
        dragLineRef.current.style.left = `${startX}px`;
      }
    } else {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (dragLineRef.current) {
        dragLineRef.current.style.display = 'none';
      }
    }

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [resizingCol, startX, startWidth]);



  const toggleColumnVisibility = (colKey: string) => {
    setVisibleColumns(prev => {
      const next = { ...prev, [colKey]: !prev[colKey] };
      localStorage.setItem('orders_visible_columns', JSON.stringify(next));
      return next;
    });
  };

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (bulkActionsRef.current && !bulkActionsRef.current.contains(event.target as Node)) {
        setShowBulkDropdown(false);
      }
      if (statusFilterRef.current && !statusFilterRef.current.contains(event.target as Node)) {
        setShowStatusFilterDropdown(false);
      }
      if (printDropdownRef.current && !printDropdownRef.current.contains(event.target as Node)) {
        setShowPrintDropdown(false);
      }
      if (exportDropdownRef.current && !exportDropdownRef.current.contains(event.target as Node)) {
        setShowExportDropdown(false);
      }
      if (columnVisibilityRef.current && !columnVisibilityRef.current.contains(event.target as Node)) {
        setShowColumnVisibilityDropdown(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);


  const governoratesList = [
    "بغداد", "البصرة", "نينوى (الموصل)", "أربيل", "النجف", "ذي قار (الناصرية)",
    "كركوك", "الأنبار (الرمادي)", "ديالى (بعقوبة)", "المثنى (السماوة)",
    "القادسية (الديوانية)", "ميسان (العمارة)", "واسط (الكوت)", "صلاح الدين (تكريت)",
    "دهوك", "السليمانية", "بابل (الحلة)", "كربلاء"
  ];

  // Column Filters State
  const [columnFilters, setColumnFilters] = useState({
    id: '', customerName: '', governorate: '', phone: '', phone2: '', quantity: '', totalAmount: '',
    deliveryCost: '', netAmount: '', notes: '', status: '', addDate: '',
    addTime: '', employeeName: '', bookingEmployeeName: '', shippingCompany: ''
  });

  useEffect(() => {
    const saved = localStorage.getItem('orders_column_filters');
    if (saved) {
      try {
        setColumnFilters(prev => ({ ...prev, ...JSON.parse(saved) }));
      } catch (e) { }
    }
  }, []);

  useEffect(() => {
    setSelectedStatus('all');
    setIsolatedOrderIds([]);
  }, [activeTab]);

  useEffect(() => {
    setCurrentPage(1);
  }, [globalSearch, columnFilters, activeTab, selectedStatus, isolatedOrderIds]);

  // Status Configuration
  const statusMap: Record<string, { label: string, color: string, bg: string }> = {
    'pending': { label: 'قيد الانتظار', color: '#60a5fa', bg: 'rgba(59, 130, 246, 0.15)' },
    'backordered': { label: 'قيد الانتظار (مخزن)', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.15)' },
    'processing': { label: 'قيد المعالجة', color: '#fbbf24', bg: 'rgba(251, 191, 36, 0.15)' },
    'shipped': { label: 'تم الشحن', color: '#a855f7', bg: 'rgba(168, 85, 247, 0.15)' },
    'ofd': { label: 'قيد التوصيل', color: '#06b6d4', bg: 'rgba(6, 182, 212, 0.15)' },
    'delivered': { label: 'مكتمل (لم تتم المحاسبة)', color: '#10b981', bg: 'rgba(16, 185, 129, 0.15)' },
    'delivered_settled': { label: 'مكتمل (تم المحاسبة)', color: '#10b981', bg: 'rgba(16, 185, 129, 0.15)' },
    'partial': { label: 'واصل جزئي (لم تتم المحاسبة)', color: '#14b8a6', bg: 'rgba(20, 184, 166, 0.15)' },
    'partial_settled': { label: 'واصل جزئي (تم المحاسبة)', color: '#14b8a6', bg: 'rgba(20, 184, 166, 0.15)' },
    'delivered_replaced': { label: 'واصل تم الاستبدال (لم تتم المحاسبة)', color: '#059669', bg: 'rgba(5, 150, 105, 0.15)' },
    'cancelled': { label: 'ملغي', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.15)' },
    'returned_agent': { label: 'راجع', color: '#f97316', bg: 'rgba(249, 115, 22, 0.15)' },
    'returned_warehouse': { label: 'راجع مخزن', color: '#ea580c', bg: 'rgba(234, 88, 12, 0.15)' },
    'postponed': { label: 'مؤجل', color: '#ec4899', bg: 'rgba(236, 72, 153, 0.15)' },
    'address_changed': { label: 'تغير عنوان', color: '#d946ef', bg: 'rgba(217, 70, 239, 0.15)' },
    'resent': { label: 'إعادة ارسال', color: '#8b5cf6', bg: 'rgba(139, 92, 246, 0.15)' }
  };

  const statusGroups = [
    { label: '📦 قسم التجهيز', keys: ['pending', 'backordered', 'processing'] },
    { label: '🚚 قسم التوصيل', keys: ['shipped', 'ofd'] },
    { label: '✅ قسم التسليم', keys: ['delivered', 'partial', 'delivered_replaced'] },
    { label: '⚠️ قسم المؤجلات', keys: ['postponed', 'address_changed', 'resent'] },
    { label: '↩️ قسم المرتجعات والإلغاء', keys: ['returned_agent', 'returned_warehouse', 'cancelled'] }
  ];

  const getStatusKey = (order: any) => {
    const status = (order.status || 'pending').toLowerCase();
    if (status === 'delivered') {
      return order.is_settled === true ? 'delivered_settled' : 'delivered';
    }
    if (status === 'partial') {
      return order.is_settled === true ? 'partial_settled' : 'partial';
    }
    if (status === 'returned') {
      return 'returned_agent'; // Unify 'returned' and 'returned_agent' for display & filtering
    }
    return status;
  };

  const getOrderFinancials = (order: any) => {
    if (!order) return { isAdjusted: false, currentNet: 0, oldNet: null, delivery: 0, currentTotal: 0, oldTotal: null };
    const orderNet = (order.totalAmount !== undefined && order.totalAmount !== null)
      ? Number(order.totalAmount)
      : (order.total_amount !== undefined && order.total_amount !== null)
        ? Number(order.total_amount)
        : (order.price !== undefined && order.price !== null)
          ? Number(order.price)
          : (order.totalPrice !== undefined && order.totalPrice !== null)
            ? Number(order.totalPrice)
            : 0;

    const isAdjusted = Boolean(
      order.priceAdjusted ||
      (order.originalTotalAmount && order.originalTotalAmount !== orderNet) ||
      (order.is_settled && order.paidAmount && order.paidAmount > 0 && order.paidAmount !== orderNet)
    );

    const currentNet = (order.priceAdjusted || !order.is_settled || !order.paidAmount)
      ? orderNet
      : (order.originalTotalAmount ? orderNet : order.paidAmount);

    const oldNet = order.originalTotalAmount || order.previousTotalAmount || (
      (order.is_settled && order.paidAmount && order.paidAmount !== orderNet)
        ? orderNet
        : null
    );

    const delivery = Number(order.deliveryCost || order.shippingCost || 0);
    const currentTotal = currentNet + delivery;
    const oldTotal = oldNet !== null ? oldNet + delivery : null;
    const hasDiff = isAdjusted && oldNet !== null && oldNet !== currentNet;

    return {
      isAdjusted: hasDiff,
      currentNet,
      oldNet,
      delivery,
      currentTotal,
      oldTotal
    };
  };

  // Fetch Orders from Firestore
  useEffect(() => {
    // A simple query, assuming orders might not all have dates, we just order by client-side or we can order by date desc.
    // Ensure you have an index if using orderBy('date', 'desc'). For now, we fetch all and sort client-side.
    const activeUid = storeUid || PRIMARY_STORE_UID;
    const q = process.env.NEXT_PUBLIC_REQUIRE_INDEX ? query(collection(db, 'users', activeUid, 'orders'), orderBy('date', 'desc')) : collection(db, 'users', activeUid, 'orders');

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const dbOrders: any[] = snapshot.docs.map(doc => {
        const data = doc.data();
        let addDate = '---';
        let addTime = '---';

        if (data.date) {
          const dateObj = data.date instanceof Timestamp ? data.date.toDate() : new Date(data.date);
          addDate = dateObj.toLocaleDateString('en-GB'); // DD/MM/YYYY
          addTime = dateObj.toLocaleTimeString('en-US', { hour: 'numeric', minute: 'numeric', hour12: true });
        }

        // Handle POS array structure or legacy structure gracefully
        const totalAmount = (data.totalAmount !== undefined && data.totalAmount !== null)
          ? Number(data.totalAmount)
          : (data.total_amount !== undefined && data.total_amount !== null)
            ? Number(data.total_amount)
            : (data.price !== undefined && data.price !== null)
              ? Number(data.price)
              : (data.totalPrice !== undefined && data.totalPrice !== null)
                ? Number(data.totalPrice)
                : 0;
        const formattedTotal = totalAmount ? new Intl.NumberFormat('en-US').format(totalAmount) : '0';

        // Prefer numeric sequential order_id if present
        const orderId = String(data.order_id || doc.id);

        return {
          docId: doc.id,
          order_id: orderId,
          customerName: data.customerName || data.customer_name || '---',
          customerPhone: data.customerPhone || data.customer_phone || data.phone || data.phoneNumber || '',
          customerPhone2: data.customerPhone2 || data.customer_phone2 || data.phone2 || '',
          employeeName: data.employeeName || data.bookingEmployeeName || (String(data.source || '').includes('صفحة') ? 'صفحة الهبوط' : ''),
          adId: data.adId || data.ad_id || '',
          adName: data.adName || data.ad_name || '',
          campaignName: data.campaignName || data.campaign_name || '',
          campaignId: data.campaignId || data.campaign_id || '',
          ...data,
          id: orderId,
          totalAmount: totalAmount,
          addDate,
          addTime,
          formattedTotal
        };
      });

      // Simple client-side sort if DB fetch was unordered
      dbOrders.sort((a, b) => {
        const tA = a.date instanceof Timestamp ? a.date.toMillis() : 0;
        const tB = b.date instanceof Timestamp ? b.date.toMillis() : 0;
        return tB - tA;
      });

      const validOrders = dbOrders.filter(o => o.isDeleted !== true);
      setOrders(validOrders);
    });

    return () => unsubscribe();
  }, [refreshKey]);

  // Fetch products from Firestore
  useEffect(() => {
    const activeUid = storeUid || PRIMARY_STORE_UID;
    const unsub = onSnapshot(collection(db, 'users', activeUid, 'products'), (snapshot) => {
      const pData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setBaseProducts(pData);
    });
    return () => unsub();
  }, []);

  // Fetch composite products
  useEffect(() => {
    const activeUid = storeUid || PRIMARY_STORE_UID;
    const unsub = onSnapshot(collection(db, 'users', activeUid, 'composite_products'), (snapshot) => {
      const cData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setCompositeProductsData(cData);
    });
    return () => unsub();
  }, []);

  // Fetch categories
  useEffect(() => {
    const activeUid = storeUid || PRIMARY_STORE_UID;
    const unsub = onSnapshot(collection(db, 'users', activeUid, 'categories'), (snapshot) => {
      setCategoriesDb(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    });
    return () => unsub();
  }, []);

  // Fetch pages_stores
  useEffect(() => {
    const activeUid = storeUid || PRIMARY_STORE_UID;
    const unsub = onSnapshot(collection(db, 'users', activeUid, 'pages_stores'), (snapshot) => {
      setPagesDb(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    });
    return () => unsub();
  }, []);

  const products = React.useMemo(() => {
    const merged = [...baseProducts];

    compositeProductsData.forEach(cp => {
      let minBundles = Infinity;
      if (cp.composition && cp.composition.length > 0) {
        for (const comp of cp.composition) {
          const prod = baseProducts.find(p => p.id === comp.itemId);
          if (!prod) { minBundles = 0; break; }

          let totalStock = 0;
          if (prod.stock) {
            for (const storeId in prod.stock) {
              totalStock += prod.stock[storeId].quantity || 0;
            }
          }
          const canMake = Math.floor(totalStock / comp.quantityNeeded);
          if (canMake < minBundles) minBundles = canMake;
        }
      } else {
        minBundles = 0;
      }
      if (minBundles === Infinity) minBundles = 0;

      merged.push({
        id: cp.id,
        name: cp.name,
        barcode: '',
        units: [{ selling: cp.sellingPrice || 0, type: 'بكج' }],
        stock: { 'virtual_store': { quantity: minBundles, unit: 'بكج' } },
        isComposite: true,
        composition: cp.composition || []
      });
    });

    return merged;
  }, [baseProducts, compositeProductsData]);

  // Fetch Returns Batches Archive
  useEffect(() => {
    const q = query(collection(db, 'users', activeUid, 'return_batches'), orderBy('timestamp', 'desc'), limit(100));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const docs = snapshot.docs.map(doc => {
        const data = doc.data();
        let formattedDate = '---';
        if (data.timestamp) {
          const dateObj = data.timestamp instanceof Timestamp ? data.timestamp.toDate() : new Date(data.timestamp);
          formattedDate = dateObj.toLocaleString('en-GB');
        }
        return { id: doc.id, ...data, formattedDate };
      });
      setReturnsArchive(docs);
    });
    return () => unsubscribe();
  }, []);

  // Fetch Employees List for Returns Documentation
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'users', activeUid, 'employees'), (snap) => {
      const names = snap.docs.map(d => d.data().name).filter(Boolean);
      setEmployeesList(names);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'users', activeUid, 'shipping_companies'), (snap) => {
      const companies = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      setShippingCompanies(companies);
    });
    return () => unsub();
  }, []);

  // Barcode Scanner Logic for scanners without Enter key
  useEffect(() => {
    if (!isBarcodeMode || !globalSearch) return;

    const terms = globalSearch.split(',').map(t => t.trim().toLowerCase());
    const lastTerm = terms[terms.length - 1];

    if (lastTerm && lastTerm.length >= 4) {
      const stripZero = (s: string) => s.replace(/^0+/, '');
      const sLast = stripZero(lastTerm);
      const found = orders.find(o => {
        const oIdStr = o.id.toLowerCase();
        const oIdShortStr = o.id.slice(-6).toLowerCase();
        const oNumStr = String(o.orderNumber || '').toLowerCase();
        return stripZero(oIdStr) === sLast || stripZero(oIdShortStr) === sLast || (oNumStr && stripZero(oNumStr) === sLast);
      });

      if (found) {
        setSelectedOrderIds(prev => {
          if (!prev.includes(found.id)) return [...prev, found.id];
          return prev;
        });

        // Auto-append comma for the next scan!
        if (!globalSearch.endsWith(', ')) {
          setGlobalSearch(prev => prev + ', ');
        }
      }
    }
  }, [globalSearch, isBarcodeMode, orders]);

  // Original Barcode Scanner Logic (for Enter key)
  useEffect(() => {
    if (!isBarcodeMode) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // If we are in barcode mode, we want to capture the input
      // However, we should be careful not to break normal typing if the user is intentionally typing in the search box
      // Barcode scanners usually type very fast.

      if (e.key === 'Enter') {
        const scanned = barcodeBufferRef.current.trim();
        if (scanned) {
          e.preventDefault();
          handleBarcodeScan(scanned);
        }
        barcodeBufferRef.current = '';
      } else if (e.key.length === 1) {
        barcodeBufferRef.current += e.key;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isBarcodeMode, orders, activeTab]);

  const handleBarcodeScan = (scanned: string) => {
    const stripZero = (s: string) => s.replace(/^0+/, '');
    const sScanned = stripZero(scanned.toLowerCase());
    const found = orders.find(o => {
      const oIdStr = o.id.toLowerCase();
      const oIdShortStr = o.id.slice(-6).toLowerCase();
      const oNumStr = String(o.orderNumber || '').toLowerCase();
      return stripZero(oIdStr) === sScanned || stripZero(oIdShortStr) === sScanned || (oNumStr && stripZero(oNumStr) === sScanned);
    });

    if (found) {
      setGlobalSearch(prev => {
        if (!prev) return scanned;
        const terms = prev.split(',').map(t => t.trim().toLowerCase());
        if (terms.includes(scanned.toLowerCase())) return prev;
        return `${prev}, ${scanned}`;
      });

      setSelectedOrderIds(prev => {
        if (!prev.includes(found.id)) return [...prev, found.id];
        return prev;
      });

      // If we are in the returns tab, maybe give visual feedback or show the quick confirm
      if (activeTab === 'returned') {
        setNotificationModal({ show: true, message: `✅ تم العثور على الطلب #${found.id.slice(-6).toUpperCase()}` });
      }
    } else {
      setNotificationModal({ show: true, message: `❌ لم يتم العثور على طلب برقم: ${scanned}` });
    }
  };


  const toggleOrderSelection = (id: string) => {
    setSelectedOrderIds(prev =>
      prev.includes(id)
        ? prev.filter(orderId => orderId !== id)
        : [...prev, id]
    );
  };

  const handleBulkSelectSubmit = () => {
    if (!bulkSelectText.trim()) return;

    const searchIds = bulkSelectText
      .split(/[\n,\s]+/)
      .map(id => id.trim().toLowerCase())
      .filter(id => id.length > 0);

    if (searchIds.length === 0) return;

    const matchedOrders = orders.filter(order => {
      const orderIdStr = String(order.id).toLowerCase();
      const orderNumberStr = String(order.orderNumber || '').toLowerCase();
      const orderIdShortStr = String(order.id.slice(-6)).toLowerCase();
      return searchIds.some(searchId => {
        const sId = searchId.replace(/^0+/, '');
        return orderIdStr.replace(/^0+/, '').includes(sId) ||
          orderIdShortStr.replace(/^0+/, '') === sId ||
          (orderNumberStr && orderNumberStr.replace(/^0+/, '').includes(sId))
      });
    });

    const matchedIds = matchedOrders.map(o => o.id);

    if (matchedIds.length > 0) {
      setSelectedOrderIds(prev => {
        const newSet = new Set([...prev, ...matchedIds]);
        return Array.from(newSet);
      });
      setNotificationModal({ show: true, message: `✅ تم العثور على وتحديد ${matchedIds.length} طلب بنجاح.` });
    } else {
      setNotificationModal({ show: true, message: `❌ لم يتم العثور على أي طلب يطابق الأرقام المدخلة.` });
    }

    setShowBulkSelectModal(false);
    setBulkSelectText('');
  };

  const handleBulkSelectInverse = () => {
    if (!bulkSelectText.trim()) return;

    const searchIds = bulkSelectText
      .split(/[\n,\s]+/)
      .map(id => id.trim().toLowerCase())
      .filter(id => id.length > 0);

    if (searchIds.length === 0) return;

    // Use filteredOrders here (which evaluates after render) to prevent selecting thousands of unrelated background orders
    const matchedIdsSet = new Set(
      orders.filter(order => {
        const orderIdStr = String(order.id).toLowerCase();
        const orderNumberStr = String(order.orderNumber || '').toLowerCase();
        const orderIdShortStr = String(order.id.slice(-6)).toLowerCase();
        const shipmentIdStr = String(order.shipmentId || '').toLowerCase();
        const jenniShipmentIdStr = String(order.jenniShipmentId || '').toLowerCase();
        const shipmentNumberStr = String(order.shipmentNumber || '').toLowerCase();
        const phoneStr = String(order.customerPhone || order.phone || '').toLowerCase();

        return searchIds.some(searchId => {
          const sId = searchId.replace(/^0+/, '');
          return orderIdStr.replace(/^0+/, '').includes(sId) ||
            orderIdShortStr.replace(/^0+/, '') === sId ||
            (orderNumberStr && orderNumberStr.replace(/^0+/, '').includes(sId)) ||
            (shipmentIdStr && shipmentIdStr.replace(/^0+/, '').includes(sId)) ||
            (jenniShipmentIdStr && jenniShipmentIdStr.replace(/^0+/, '').includes(sId)) ||
            (shipmentNumberStr && shipmentNumberStr.replace(/^0+/, '').includes(sId)) ||
            (phoneStr && phoneStr.replace(/^0+/, '').includes(sId))
        });
      }).map(o => o.id)
    );

    // Get unmatched orders from the currently filtered list
    const unmatchedIds = filteredOrders
      .filter(order => !matchedIdsSet.has(order.id))
      .map(o => o.id);

    if (unmatchedIds.length > 0) {
      setSelectedOrderIds(unmatchedIds);
      setNotificationModal({ show: true, message: `✅ تم العثور على وتحديد ${unmatchedIds.length} طلب غير مطابق للقائمة (من الطلبات المعروضة).` });
    } else {
      setNotificationModal({ show: true, message: `❌ جميع الطلبات المعروضة مطابقة للقائمة.` });
    }

    setShowBulkSelectModal(false);
    setBulkSelectText('');
  };

  const handleBulkSelectAndShow = () => {
    if (!bulkSelectText.trim()) return;

    const searchIds = bulkSelectText
      .split(/[\n,\s]+/)
      .map(id => id.trim().toLowerCase())
      .filter(id => id.length > 0);

    if (searchIds.length === 0) return;

    const matchedOrders = orders.filter(order => {
      const orderIdStr = String(order.id).toLowerCase();
      const orderNumberStr = String(order.orderNumber || '').toLowerCase();
      const orderIdShortStr = String(order.id.slice(-6)).toLowerCase();
      const shipmentIdStr = String(order.shipmentId || '').toLowerCase();
      const jenniShipmentIdStr = String(order.jenniShipmentId || '').toLowerCase();
      const shipmentNumberStr = String(order.shipmentNumber || '').toLowerCase();
      const phoneStr = String(order.customerPhone || order.phone || '').toLowerCase();

      return searchIds.some(searchId => {
        const sId = searchId.replace(/^0+/, '');
        return orderIdStr.replace(/^0+/, '') === sId ||
          orderIdShortStr.replace(/^0+/, '') === sId ||
          (orderNumberStr && orderNumberStr.replace(/^0+/, '') === sId) ||
          (shipmentIdStr && shipmentIdStr.replace(/^0+/, '') === sId) ||
          (jenniShipmentIdStr && jenniShipmentIdStr.replace(/^0+/, '') === sId) ||
          (shipmentNumberStr && shipmentNumberStr.replace(/^0+/, '') === sId) ||
          (phoneStr && (phoneStr.replace(/^0+/, '') === sId || (sId.length >= 10 && phoneStr.replace(/^0+/, '').includes(sId))))
      });
    });

    const matchedIds = matchedOrders.map(o => o.id);

    if (matchedIds.length > 0) {
      setSelectedOrderIds(matchedIds);
      setIsolatedOrderIds(matchedIds);
      setNotificationModal({ show: true, message: `✅ تم تحديد وتصفية الشاشة لعرض ${matchedIds.length} طلب فقط.` });
    } else {
      setNotificationModal({ show: true, message: `❌ لم يتم العثور على أي طلب يطابق الأرقام المدخلة.` });
    }

    setShowBulkSelectModal(false);
    setBulkSelectText('');
  };

  // Group Return Batches by Month
  const groupedReturnBatches = React.useMemo(() => {
    return returnsArchive.reduce((acc, record) => {
      let dateObj = new Date();
      if (record.timestamp) {
        dateObj = record.timestamp instanceof Timestamp ? record.timestamp.toDate() : new Date(record.timestamp);
      }
      const monthKey = `${dateObj.getFullYear()}-${(dateObj.getMonth() + 1).toString().padStart(2, '0')}`;
      if (!acc[monthKey]) acc[monthKey] = [];
      acc[monthKey].push(record);
      return acc;
    }, {} as Record<string, any[]>);
  }, [returnsArchive]);

  // Group Return Batches of selected month by Day
  const groupedReturnDays = React.useMemo(() => {
    if (!selectedReturnMonth) return {};
    const batches = groupedReturnBatches[selectedReturnMonth] || [];
    return batches.reduce((acc: Record<string, any[]>, record: any) => {
      let dateObj = new Date();
      if (record.timestamp) {
        dateObj = record.timestamp instanceof Timestamp ? record.timestamp.toDate() : new Date(record.timestamp);
      }
      const dayKey = dateObj.toLocaleDateString('en-GB'); // "dd/mm/yyyy"
      if (!acc[dayKey]) acc[dayKey] = [];
      acc[dayKey].push(record);
      return acc;
    }, {} as Record<string, any[]>);
  }, [selectedReturnMonth, groupedReturnBatches]);

  const handleFilterChange = (column: keyof typeof columnFilters, value: string) => {
    setColumnFilters(prev => {
      const next = { ...prev, [column]: value };
      localStorage.setItem('orders_column_filters', JSON.stringify(next));
      return next;
    });
  };

  const confirmSingleReturnReceipt = async () => {
    if (!singleReceiveOrderId || !singleReceiveEmployee) return;
    setIsUpdating(true);
    try {
      const orderRef = doc(db, 'users', activeUid, 'orders', singleReceiveOrderId);
      await updateDoc(orderRef, {
        status: 'returned_warehouse',
        returnStatus: 'in_warehouse',
        receivedByEmployee: singleReceiveEmployee,
        receivedAt: new Date().toISOString()
      });
      setShowSingleReceiveModal(false);
      setSingleReceiveOrderId(null);
      setSingleReceiveEmployee('');
      setNotificationModal({ show: true, message: 'تم استلام الطلب وتحديث حالته بنجاح!' });
    } catch (error) {
      console.error("Error receiving return:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء تحديث الاستلام.' });
    } finally {
      setIsUpdating(false);
    }
  };

  const matchDateFilter = React.useCallback((order: any) => {
    if (!dateFilter || dateFilter === 'الكل') return true;

    let d = null;
    if (order.date) {
      d = (order.date.toDate && typeof order.date.toDate === 'function') ? order.date.toDate() : new Date(order.date);
    }
    if (!d || isNaN(d.getTime())) return true;

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    if (dateFilter === 'اليوم') {
      return d >= today;
    }
    if (dateFilter === 'أمس') {
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      return d >= yesterday && d < today;
    }
    if (dateFilter === 'آخر 7 أيام') {
      const past7 = new Date(today);
      past7.setDate(past7.getDate() - 7);
      return d >= past7;
    }
    if (dateFilter === 'آخر 14 يومًا') {
      const past14 = new Date(today);
      past14.setDate(past14.getDate() - 14);
      return d >= past14;
    }
    if (dateFilter === 'هذا الشهر') {
      const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
      return d >= startOfMonth;
    }

    if (dateFilter.includes('-')) {
      const [startStr, endStr] = dateFilter.split('-').map((s: string) => s.trim());
      if (startStr && endStr) {
        const parseGB = (str: string) => {
          const [dd, mm, yyyy] = str.split('/');
          return new Date(Number(yyyy), Number(mm) - 1, Number(dd));
        };
        const date1 = parseGB(startStr);
        const date2 = parseGB(endStr);

        const sDate = new Date(Math.min(date1.getTime(), date2.getTime()));
        sDate.setHours(0, 0, 0, 0);
        const eDate = new Date(Math.max(date1.getTime(), date2.getTime()));
        eDate.setHours(23, 59, 59, 999);

        return d >= sDate && d <= eDate;
      }
    }

    return true;
  }, [dateFilter]);

  const dateFilteredOrders = React.useMemo(() => {
    return orders.filter(matchDateFilter);
  }, [orders, matchDateFilter]);

  const activeOrders = dateFilteredOrders.filter(o => !o.isArchived);
  const archivedOrdersList = dateFilteredOrders.filter(o => o.isArchived);

  const sourceOrders = showArchivedInFilter ? dateFilteredOrders : activeOrders;

  const phoneCounts = sourceOrders.reduce((acc, order) => {
    const ph = (order.customerPhone || order.phone || '').trim();
    if (ph) acc[ph] = (acc[ph] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  const duplicateOrdersList = sourceOrders.filter(order => {
    const ph = (order.customerPhone || order.phone || '').trim();
    return ph && phoneCounts[ph] > 1;
  }).sort((a, b) => {
    const phA = (a.customerPhone || a.phone || '').trim();
    const phB = (b.customerPhone || b.phone || '').trim();
    return phA.localeCompare(phB);
  });

  const isLandingPageOrder = (o: any) => {
    if (!o) return false;
    const sourceStr = String(o.source || '').toLowerCase();
    const notesStr = String(o.notes || '');
    const empIdStr = String(o.employeeId || '');
    const bookingEmpIdStr = String(o.bookingEmployeeId || '');
    const bookingEmpNameStr = String(o.bookingEmployeeName || '');
    const orderTypeStr = String(o.order_type || o.orderType || '').toLowerCase();

    return (
      empIdStr === 'landing_page_webhook' ||
      bookingEmpIdStr === 'landing_page_webhook' ||
      sourceStr.includes('landing') ||
      sourceStr.includes('صفحة الهبوط') ||
      sourceStr.includes('صفحة هبوط') ||
      sourceStr.includes('سناب شات') ||
      sourceStr.includes('snapchat') ||
      sourceStr.includes('ياقوت') ||
      notesStr.includes('طلب قادم من صفحة الهبوط') ||
      notesStr.includes('صفحة الهبوط') ||
      notesStr.includes('سناب شات') ||
      notesStr.includes('snapchat') ||
      bookingEmpNameStr.includes('صفحة') ||
      orderTypeStr.includes('snapchat') ||
      orderTypeStr.includes('landing')
    );
  };

  const returnedOrdersList = sourceOrders.filter(o => o.status === 'returned' || o.status === 'returned_agent');
  const returnedWarehouseList = sourceOrders.filter(o => o.status === 'returned_warehouse');
  const discrepancyOrdersList = sourceOrders.filter(o => o.has_discrepancy);
  const landingPageOrdersList = sourceOrders.filter(isLandingPageOrder);

  const baseList = activeTab === 'archived' ? archivedOrdersList
    : activeTab === 'duplicates' ? duplicateOrdersList
      : activeTab === 'returned' ? returnedOrdersList
        : activeTab === 'returned_warehouse' ? returnedWarehouseList
          : activeTab === 'discrepancies' ? discrepancyOrdersList
            : activeTab === 'landing_pages' ? landingPageOrdersList
              : sourceOrders;

  const statusCounts = React.useMemo(() => {
    const counts: Record<string, number> = {};
    const listToCount = isolatedOrderIds.length > 0
      ? dateFilteredOrders.filter(o => isolatedOrderIds.includes(o.id))
      : baseList;

    listToCount.forEach(order => {
      const status = getStatusKey(order);
      counts[status] = (counts[status] || 0) + 1;
    });
    return counts;
  }, [baseList, isolatedOrderIds, dateFilteredOrders]);

  const baseListAfterStatus = React.useMemo(() => {
    let list = baseList;
    if (selectedStatus === 'all') return list;
    return list.filter(o => getStatusKey(o) === selectedStatus);
  }, [baseList, selectedStatus]);

  const getItemHierarchy = React.useCallback((item: any) => {
    if (!item) return { productId: '', productName: 'غير معروف', categoryId: '', categoryName: 'غير محدد', subcategoryId: '', subcategoryName: '', pageId: '', pageName: 'غير محدد' };

    let prod = null;
    if (item.productId) {
      prod = products.find(p => p.id === item.productId);
    }
    if (!prod && item.productName) {
      const cleanName = item.productName.trim().toLowerCase();
      prod = products.find(p => p.name && p.name.trim().toLowerCase() === cleanName);
    }

    const categoryId = prod ? (prod.categoryId || '') : '';
    const cat = categoriesDb.find(c => c.id === categoryId);
    const categoryName = cat ? cat.name : 'أخرى / غير محدد';
    const pageId = cat ? (cat.pageId || '') : '';
    const page = pagesDb.find(pg => pg.id === pageId);
    const pageName = page ? page.name : 'عام / غير محدد';

    return {
      productId: prod ? prod.id : (item.productId || ''),
      productName: prod ? prod.name : (item.productName || 'غير معروف'),
      categoryId,
      categoryName,
      subcategoryId: prod ? (prod.subcategoryId || '') : '',
      subcategoryName: prod ? (prod.subcategoryName || '') : '',
      pageId,
      pageName
    };
  }, [products, categoriesDb, pagesDb]);

  const matchOrderSearchAndColumns = React.useCallback((order: any) => {
    const displayId = order.id.slice(-6).toLowerCase();
    const idStr = order.id.toLowerCase();
    const custName = (order.customerName || '').toLowerCase();
    const gov = (order.governorate || '').toLowerCase();
    const phone = (order.customerPhone || order.phone || '').toLowerCase();
    const statusKey = getStatusKey(order);
    const statusLabel = statusMap[statusKey]?.label.toLowerCase() || statusKey;
    const aDate = (order.addDate || '').toLowerCase();
    const aTime = (order.addTime || '').toLowerCase();
    const region = (order.region || '').toLowerCase();
    const notes = (order.notes || '').toLowerCase();
    const empName = (order.employeeName || '').toLowerCase();
    const bookingEmpName = (order.bookingEmployeeName || order.employeeName || '').toLowerCase();
    const shipComp = (order.shippingCompany || '').toLowerCase();

    const financials = getOrderFinancials(order);
    const delivery = (order.deliveryCost || '').toString().toLowerCase();
    const net = financials.currentNet.toString().toLowerCase();
    const oldNetStr = (financials.oldNet || '').toString().toLowerCase();
    const total = financials.currentTotal.toString().toLowerCase();
    const oldTotalStr = (financials.oldTotal || '').toString().toLowerCase();
    const rawTotal = (order.totalAmount || order.price || '').toString().toLowerCase();

    const orderQuantity = (order.items && order.items.length > 0)
      ? order.items.reduce((sum: number, it: any) => sum + (Number(it.quantity) || 1), 0)
      : (Number(order.totalQuantity) || Number(order.quantity) || 1);
    const orderQuantityStr = orderQuantity.toString();

    const matchesColumn = (
      (displayId.includes(columnFilters.id.toLowerCase()) || idStr.includes(columnFilters.id.toLowerCase())) &&
      custName.includes(columnFilters.customerName.toLowerCase()) &&
      gov.includes(columnFilters.governorate.toLowerCase()) &&
      phone.includes(columnFilters.phone.toLowerCase()) &&
      (order.customerPhone2 || order.phone2 || '').toLowerCase().includes(columnFilters.phone2?.toLowerCase() || '') &&
      (!columnFilters.quantity || orderQuantityStr.includes(columnFilters.quantity.trim())) &&
      (total.includes(columnFilters.totalAmount.toLowerCase()) || rawTotal.includes(columnFilters.totalAmount.toLowerCase()) || oldTotalStr.includes(columnFilters.totalAmount.toLowerCase())) &&
      (columnFilters.deliveryCost === '' || delivery.includes(columnFilters.deliveryCost.toLowerCase())) &&
      (columnFilters.netAmount === '' || net.includes(columnFilters.netAmount.toLowerCase()) || oldNetStr.includes(columnFilters.netAmount.toLowerCase())) &&
      notes.includes(columnFilters.notes.toLowerCase()) &&
      (columnFilters.status === '' || columnFilters.status.split(',').includes(statusKey)) &&
      aDate.includes(columnFilters.addDate.toLowerCase()) &&
      aTime.includes(columnFilters.addTime.toLowerCase()) &&
      empName.includes(columnFilters.employeeName.toLowerCase()) &&
      bookingEmpName.includes((columnFilters.bookingEmployeeName || '').toLowerCase()) &&
      shipComp.includes((columnFilters.shippingCompany || '').toLowerCase())
    );

    const searchLower = globalSearch.toLowerCase().trim();
    const normalizeStr = (str: string) => (str || '').toLowerCase().replace(/\s+/g, ' ').trim();

    const productNames = (order.items || []).map((item: any) => normalizeStr(item.productName));

    const allFields = [
      idStr, displayId, custName, gov, region, phone, total, rawTotal, oldTotalStr, net, oldNetStr,
      statusKey, statusLabel, aDate, aTime, empName, notes, shipComp, ...productNames
    ].map(normalizeStr);

    let matchesGlobal = true;
    if (searchLower) {
      const stripZero = (s: string) => s.replace(/^0+/, '');
      if (searchLower.includes(',')) {
        const terms = searchLower.split(',').map(t => t.trim()).filter(Boolean);
        matchesGlobal = terms.length === 0 || terms.some(term => {
          const sTerm = stripZero(term);
          return allFields.some(field => field.includes(term) || (sTerm && stripZero(field).includes(sTerm)));
        });
      } else {
        const normalizedSearch = searchLower.replace(/\s+/g, ' ');
        const sNormalized = stripZero(normalizedSearch);
        matchesGlobal = allFields.some(field => field.includes(normalizedSearch) || (sNormalized && stripZero(field).includes(sNormalized)));
      }
    }

    return matchesColumn && matchesGlobal;
  }, [columnFilters, globalSearch, statusMap]);

  const matchHierarchyFilters = React.useCallback((order: any) => {
    if (filterByProduct && filterByProduct.length > 0) {
      const matchProd = (order.items || []).some((it: any) => {
        const h = getItemHierarchy(it);
        return filterByProduct.includes(h.productId) || filterByProduct.includes(h.productName);
      });
      if (!matchProd) return false;
    }
    if (filterByPage && filterByPage.length > 0) {
      const matchPage = (order.items || []).some((it: any) => {
        const h = getItemHierarchy(it);
        return filterByPage.includes(h.pageId) || filterByPage.includes(h.pageName);
      });
      if (!matchPage) return false;
    }
    if (filterByMainCat && filterByMainCat.length > 0) {
      const matchMain = (order.items || []).some((it: any) => {
        const h = getItemHierarchy(it);
        return filterByMainCat.includes(h.categoryId) || filterByMainCat.includes(h.categoryName);
      });
      if (!matchMain) return false;
    }
    return true;
  }, [filterByProduct, filterByPage, filterByMainCat, getItemHierarchy]);



  const baseFilteredOrders = React.useMemo(() => {
    return (isolatedOrderIds.length > 0
      ? dateFilteredOrders.filter(o => isolatedOrderIds.includes(o.id)).filter(o => selectedStatus === 'all' || getStatusKey(o) === selectedStatus)
      : baseListAfterStatus)
      .filter(matchOrderSearchAndColumns);
  }, [isolatedOrderIds, dateFilteredOrders, selectedStatus, baseListAfterStatus, matchOrderSearchAndColumns]);

  const filteredOrders = React.useMemo(() => {
    return baseFilteredOrders.filter(matchHierarchyFilters);
  }, [baseFilteredOrders, matchHierarchyFilters]);

  const statsFilteredOrders = React.useMemo(() => {
    if (selectedOrderIds.length > 0) {
      return dateFilteredOrders.filter(o => selectedOrderIds.includes(o.id));
    }
    const afterStatus = selectedStatus === 'all'
      ? dateFilteredOrders
      : dateFilteredOrders.filter(o => getStatusKey(o) === selectedStatus);
    return afterStatus.filter(matchOrderSearchAndColumns).filter(matchHierarchyFilters);
  }, [dateFilteredOrders, selectedOrderIds, selectedStatus, matchOrderSearchAndColumns, matchHierarchyFilters]);

  const statsData = React.useMemo(() => {
    const prodMap: Record<string, { id: string; name: string; orderCount: number; quantity: number; amount: number; orderIds: string[] }> = {};
    const pageMap: Record<string, { id: string; name: string; orderCount: number; quantity: number; orderIds: string[] }> = {};
    const mainCatMap: Record<string, { id: string; name: string; orderCount: number; quantity: number; orderIds: string[] }> = {};
    const subCatMap: Record<string, { id: string; name: string; orderCount: number; quantity: number; orderIds: string[] }> = {};
    const batchGroupMap: Record<string, { id: string; name: string; orderCount: number; quantity: number; orderIds: string[]; isMultiProduct?: boolean }> = {};
    const multiProductGroup: { id: string; name: string; orderCount: number; quantity: number; orderIds: string[]; isMultiProduct: boolean } = {
      id: '__multi_product_orders__',
      name: 'طلبات متعددة المنتجات',
      orderCount: 0,
      quantity: 0,
      orderIds: [],
      isMultiProduct: true
    };

    let totalOrdersCount = statsFilteredOrders.length;
    let totalItemsQuantity = 0;

    let deliveredCount = 0;
    let deliveredAmount = 0;
    let deliveredQty = 0;

    let returnedCount = 0;
    let returnedAmount = 0;
    let returnedQty = 0;

    let inProgressCount = 0;
    let inProgressAmount = 0;
    let inProgressQty = 0;

    let cancelledCount = 0;
    let cancelledAmount = 0;
    let cancelledQty = 0;

    statsFilteredOrders.forEach(order => {
      const items = order.items || [];
      const seenProdInOrder = new Set<string>();
      const seenPageInOrder = new Set<string>();
      const seenMainInOrder = new Set<string>();
      const seenSubInOrder = new Set<string>();

      const statusKey = getStatusKey(order);
      const orderTotalAmount = Number(order.totalAmount || order.price || 0);
      const orderTotalQty = items.reduce((sum: number, it: any) => sum + (Number(it.quantity) || 1), 0);

      totalItemsQuantity += orderTotalQty;

      items.forEach((it: any) => {
        const h = getItemHierarchy(it);
        const qty = Number(it.quantity) || 1;
        const itemPrice = (Number(it.price) || 0) * qty;

        const pKey = h.productId || h.productName || 'unknown';
        if (!prodMap[pKey]) {
          prodMap[pKey] = { id: h.productId, name: h.productName, orderCount: 0, quantity: 0, amount: 0, orderIds: [] };
        }
        prodMap[pKey].quantity += qty;
        prodMap[pKey].amount += itemPrice;
        if (!seenProdInOrder.has(pKey)) {
          prodMap[pKey].orderCount += 1;
          prodMap[pKey].orderIds.push(order.id);
          seenProdInOrder.add(pKey);
        }

        const pgKey = h.pageId || h.pageName || 'unknown_page';
        if (!pageMap[pgKey]) {
          pageMap[pgKey] = { id: h.pageId, name: h.pageName, orderCount: 0, quantity: 0, orderIds: [] };
        }
        pageMap[pgKey].quantity += qty;
        if (!seenPageInOrder.has(pgKey)) {
          pageMap[pgKey].orderCount += 1;
          pageMap[pgKey].orderIds.push(order.id);
          seenPageInOrder.add(pgKey);
        }

        const mKey = h.categoryId || h.categoryName || 'unknown_cat';
        if (!mainCatMap[mKey]) {
          mainCatMap[mKey] = { id: h.categoryId, name: h.categoryName, orderCount: 0, quantity: 0, orderIds: [] };
        }
        mainCatMap[mKey].quantity += qty;
        if (!seenMainInOrder.has(mKey)) {
          mainCatMap[mKey].orderCount += 1;
          mainCatMap[mKey].orderIds.push(order.id);
          seenMainInOrder.add(mKey);
        }

        const sKey = h.subcategoryId || h.subcategoryName || 'unknown_subcat';
        if (!subCatMap[sKey]) {
          subCatMap[sKey] = { id: h.subcategoryId, name: h.subcategoryName, orderCount: 0, quantity: 0, orderIds: [] };
        }
        subCatMap[sKey].quantity += qty;
        if (!seenSubInOrder.has(sKey)) {
          subCatMap[sKey].orderCount += 1;
          subCatMap[sKey].orderIds.push(order.id);
          seenSubInOrder.add(sKey);
        }
      });

      // Group each order ONCE for Batch PDF export (no duplicate receipts for multi-product orders)
      if (seenProdInOrder.size > 1) {
        multiProductGroup.orderCount += 1;
        multiProductGroup.quantity += orderTotalQty;
        multiProductGroup.orderIds.push(order.id);
      } else if (seenProdInOrder.size === 1) {
        const onlyKey = Array.from(seenProdInOrder)[0];
        const prodInfo = prodMap[onlyKey];
        if (!batchGroupMap[onlyKey]) {
          batchGroupMap[onlyKey] = {
            id: onlyKey,
            name: prodInfo?.name || 'غير محدد',
            orderCount: 0,
            quantity: 0,
            orderIds: [],
            isMultiProduct: false
          };
        }
        batchGroupMap[onlyKey].orderCount += 1;
        batchGroupMap[onlyKey].quantity += orderTotalQty;
        batchGroupMap[onlyKey].orderIds.push(order.id);
      }

      if (statusKey === 'delivered' || statusKey === 'delivered_settled' || statusKey === 'partial' || statusKey === 'partial_settled') {
        deliveredCount += 1;
        deliveredAmount += orderTotalAmount;
        deliveredQty += orderTotalQty;
      } else if (statusKey === 'returned_agent' || statusKey === 'returned_warehouse' || statusKey === 'returned') {
        returnedCount += 1;
        returnedAmount += orderTotalAmount;
        returnedQty += orderTotalQty;
      } else if (statusKey === 'cancelled') {
        cancelledCount += 1;
        cancelledAmount += orderTotalAmount;
        cancelledQty += orderTotalQty;
      } else {
        inProgressCount += 1;
        inProgressAmount += orderTotalAmount;
        inProgressQty += orderTotalQty;
      }
    });

    const baseCountForPct = Math.max(0, totalOrdersCount - inProgressCount);
    const deliveredPct = baseCountForPct > 0 ? ((deliveredCount / baseCountForPct) * 100).toFixed(1) : '0';
    const returnedPct = baseCountForPct > 0 ? ((returnedCount / baseCountForPct) * 100).toFixed(1) : '0';
    const inProgressPct = '0';
    const cancelledPct = baseCountForPct > 0 ? ((cancelledCount / baseCountForPct) * 100).toFixed(1) : '0';

    const productsList = Object.values(prodMap).sort((a, b) => b.orderCount - a.orderCount);
    const batchPdfGroups = Object.values(batchGroupMap).sort((a, b) => b.orderCount - a.orderCount);
    if (multiProductGroup.orderCount > 0) {
      batchPdfGroups.push(multiProductGroup);
    }
    const pagesList = Object.values(pageMap).sort((a, b) => b.orderCount - a.orderCount);
    const mainCatList = Object.values(mainCatMap).sort((a, b) => b.orderCount - a.orderCount);
    const subCatList = Object.values(subCatMap).sort((a, b) => b.orderCount - a.orderCount);

    return {
      productsList,
      batchPdfGroups,
      pagesList,
      mainCatList,
      subCatList,
      totalOrdersCount,
      totalItemsQuantity,
      deliveredCount, deliveredAmount, deliveredQty, deliveredPct,
      returnedCount, returnedAmount, returnedQty, returnedPct,
      inProgressCount, inProgressAmount, inProgressQty, inProgressPct,
      cancelledCount, cancelledAmount, cancelledQty, cancelledPct
    };
  }, [statsFilteredOrders, getItemHierarchy]);

  const exportStatsToExcel = () => {
    let dataToExport: any[] = [];
    let sheetName = 'تقرير الإحصائيات';

    if (statsActiveTab === 'kpis') {
      sheetName = 'نسب التوصيل والراجع';
      dataToExport = [
        { 'الحالة': 'الواصل والمكتمل 🟢', 'عدد الطلبات': statsData.deliveredCount, 'النسبة المئوية': `${statsData.deliveredPct}%`, 'عدد القطع': statsData.deliveredQty, 'إجمالي المبلغ (دينار)': statsData.deliveredAmount },
        { 'الحالة': 'الراجعات 🟠', 'عدد الطلبات': statsData.returnedCount, 'النسبة المئوية': `${statsData.returnedPct}%`, 'عدد القطع': statsData.returnedQty, 'إجمالي المبلغ (دينار)': statsData.returnedAmount },
        { 'الحالة': 'قيد التوصيل والتجهيز ⏳', 'عدد الطلبات': statsData.inProgressCount, 'النسبة المئوية': `${statsData.inProgressPct}%`, 'عدد القطع': statsData.inProgressQty, 'إجمالي المبلغ (دينار)': statsData.inProgressAmount },
        { 'الحالة': 'الطلبات الملغاة 🔴', 'عدد الطلبات': statsData.cancelledCount, 'النسبة المئوية': `${statsData.cancelledPct}%`, 'عدد القطع': statsData.cancelledQty, 'إجمالي المبلغ (دينار)': statsData.cancelledAmount },
        { 'الحالة': 'الإجمالي الكلي', 'عدد الطلبات': statsData.totalOrdersCount, 'النسبة المئوية': '100%', 'عدد القطع': statsData.totalItemsQuantity, 'إجمالي المبلغ (دينار)': statsData.deliveredAmount + statsData.returnedAmount + statsData.inProgressAmount + statsData.cancelledAmount }
      ];
    } else if (statsActiveTab === 'products') {
      sheetName = 'إحصائيات الأصناف';
      dataToExport = statsData.productsList.map(p => ({
        'اسم الصنف': p.name,
        'عدد الطلبات': p.orderCount,
        'إجمالي القطع المطلوبة': p.quantity,
        'إجمالي المبلغ': p.amount
      }));
    } else if (statsActiveTab === 'pages') {
      sheetName = 'إحصائيات البيجات';
      dataToExport = statsData.pagesList.map(pg => ({
        'اسم البيج / المتجر': pg.name,
        'عدد الطلبات': pg.orderCount,
        'إجمالي القطع المطلوبة': pg.quantity,
        'النسبة من إجمالي الطلبات': statsData.totalOrdersCount > 0 ? `${((pg.orderCount / statsData.totalOrdersCount) * 100).toFixed(1)}%` : '0%'
      }));
    } else if (statsActiveTab === 'mainCat') {
      sheetName = 'إحصائيات الفئات الرئيسية';
      dataToExport = statsData.mainCatList.map(m => ({
        'الفئة الرئيسية': m.name,
        'عدد الطلبات': m.orderCount,
        'إجمالي القطع المطلوبة': m.quantity,
        'النسبة من إجمالي الطلبات': statsData.totalOrdersCount > 0 ? `${((m.orderCount / statsData.totalOrdersCount) * 100).toFixed(1)}%` : '0%'
      }));
    }

    const worksheet = XLSX.utils.json_to_sheet(dataToExport);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
    XLSX.writeFile(workbook, `${sheetName}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const totalPages = Math.max(1, Math.ceil(filteredOrders.length / itemsPerPage));
  const safeCurrentPage = Math.min(currentPage, totalPages);

  const paginatedOrders = filteredOrders.slice(
    (safeCurrentPage - 1) * itemsPerPage,
    safeCurrentPage * itemsPerPage
  );

  const isAllSelected = paginatedOrders.length > 0 && paginatedOrders.every(order => selectedOrderIds.includes(order.id));

  const toggleAllSelection = () => {
    const paginatedIds = paginatedOrders.map(order => order.id);
    if (isAllSelected) {
      setSelectedOrderIds(prev => prev.filter(id => !paginatedIds.includes(id)));
    } else {
      setSelectedOrderIds(prev => Array.from(new Set([...prev, ...paginatedIds])));
    }
  };

  const handleCompanySelection = async (company: any) => {
    if (selectedOrderIds.length === 0) return;

    setIsSendingToDelivery(true);
    try {
      const selectedOrdersData = orders.filter(o => selectedOrderIds.includes(o.id));
      const apiIntegration = company.apiIntegration || '';
      const companyName = company.name;
      const uid = activeUid;

      // ==========================================
      // المسار فائق السرعة للشركات بدون API (مثل شركة الليث وغيرها)
      // ترحيل جماعي ذري (Atomic Batch) دفعة واحدة خلال أجزاء من الثانية!
      // ==========================================
      if (!apiIntegration) {
        const validOrders = selectedOrdersData.filter(o =>
          o.status !== 'shipped' && o.status !== 'delivered' && o.status !== 'partial'
        );

        if (validOrders.length === 0) {
          setNotificationModal({ show: true, message: 'جميع الطلبات المحددة مشحونة أو مكتملة مسبقاً.' });
          setShowCompanyModal(false);
          setIsSendingToDelivery(false);
          return;
        }

        // 1. تجميع معرفات المنتجات لجلبها بالتوازي
        const productIdsToFetch = new Set<string>();
        validOrders.forEach(order => {
          (order.items || []).forEach((item: any) => {
            if (item.isComposite && item.composition) {
              item.composition.forEach((comp: any) => {
                if (comp.itemId) productIdsToFetch.add(comp.itemId);
              });
            } else if (item.productId) {
              productIdsToFetch.add(item.productId);
            }
          });
        });

        // 2. جلب المنتجات دفعة واحدة بالتوازي
        const productCache: Record<string, any> = {};
        await Promise.all(
          Array.from(productIdsToFetch).map(async (productId) => {
            const prodRef = doc(db, 'users', uid, 'products', productId);
            const prodSnap = await getDoc(prodRef);
            if (prodSnap.exists()) {
              const prodData = prodSnap.data();
              productCache[productId] = {
                ref: prodRef,
                data: prodData,
                stock: JSON.parse(JSON.stringify(prodData.stock || {})),
                isDirty: false
              };
            }
          })
        );

        // 3. معالجة الطلبات في مجموعات (Chunks) بحد أقصى 100 طلب لكل Batch
        const CHUNK_SIZE = 100;
        const GOV_ALIASES: Record<string, string[]> = {
          'بغداد': ['بغداد'],
          'البصرة': ['البصرة', 'بصرة'],
          'نينوى': ['نينوى', 'الموصل', 'موصل'],
          'أربيل': ['أربيل', 'اربيل'],
          'بابل': ['بابل', 'الحلة', 'حله', 'حلة'],
          'ذي قار': ['ذي قار', 'الناصرية', 'ناصرية', 'ناصريه'],
          'الأنبار': ['الأنبار', 'الانبار', 'الرمادي', 'رمادي', 'فلوجة', 'فلوجه'],
          'واسط': ['واسط', 'الكوت', 'كوت'],
          'النجف': ['النجف', 'نجف'],
          'كربلاء': ['كربلاء'],
          'السليمانية': ['السليمانية', 'سليمانية', 'سليمانيه'],
          'كركوك': ['كركوك'],
          'ميسان': ['ميسان', 'العمارة', 'عمارة', 'عماره'],
          'ديالى': ['ديالى', 'بعقوبة', 'بعقوبه'],
          'القادسية': ['القادسية', 'قادسية', 'الديوانية', 'ديوانية', 'ديوانيه'],
          'المثنى': ['المثنى', 'السماوة', 'سماوة', 'السماوه', 'سماوه', 'مثنى'],
          'دهوك': ['دهوك'],
          'صلاح الدين': ['صلاح الدين', 'تكريت', 'سامراء']
        };

        for (let i = 0; i < validOrders.length; i += CHUNK_SIZE) {
          const chunk = validOrders.slice(i, i + CHUNK_SIZE);
          const batch = writeBatch(db);

          for (const orderData of chunk) {
            const orderRef = doc(db, 'users', uid, 'orders', orderData.id);

            // حساب كلفة التوصيل
            let deliveryCostToDeduct = 0;
            if (company.rates && orderData.governorate) {
              const oGov = orderData.governorate.toLowerCase();
              let matchedKey = Object.keys(company.rates).find(k => k.toLowerCase() === oGov);
              if (!matchedKey) {
                matchedKey = Object.keys(company.rates).find(rKey => {
                  const aliases = GOV_ALIASES[rKey] || [rKey];
                  return aliases.some(alias => oGov.includes(alias.toLowerCase()) || alias.toLowerCase().includes(oGov));
                });
              }
              if (matchedKey) {
                deliveryCostToDeduct = company.rates[matchedKey] || 0;
              }
            }

            const updateData: any = {
              status: 'shipped',
              shippingCompany: companyName,
              shipmentCompany: companyName,
              updatedAt: serverTimestamp()
            };

            if (deliveryCostToDeduct > 0 && !orderData.deliveryCost) {
              updateData.deliveryCost = deliveryCostToDeduct;
              const currentTotal = orderData.totalAmount || orderData.price || 0;
              updateData.totalAmount = currentTotal - deliveryCostToDeduct;
            }

            batch.update(orderRef, updateData);
            addLogToBatch(batch, orderData.id, 'ترحيل الطلب', `تم التحديث إلى مشحون عبر ${companyName}`);

            // معالجة المخزون بالذاكرة
            const oldState = getStockState(orderData.status);
            const newState = getStockState('shipped');
            if (oldState !== newState) {
              for (const item of (orderData.items || [])) {
                if (item.isComposite && item.composition) {
                  for (const comp of item.composition) {
                    const cached = productCache[comp.itemId];
                    if (cached) {
                      let qty = comp.quantityNeeded * item.quantity;
                      applyStockTransition(cached.stock, oldState, newState, qty, cached.data.units?.[0]?.type || 'قطعة');
                      cached.isDirty = true;
                    }
                  }
                } else if (item.productId) {
                  const cached = productCache[item.productId];
                  if (cached) {
                    let qty = item.quantity;
                    applyStockTransition(cached.stock, oldState, newState, qty, cached.data.units?.[0]?.type || 'قطعة');
                    cached.isDirty = true;
                  }
                }
              }
            }
          }

          // تحديث المنتجات المتأثرة بالمخزون
          for (const productId in productCache) {
            const cached = productCache[productId];
            if (cached.isDirty) {
              let newTotalBaseQuantity = 0;
              Object.values(cached.stock).forEach((s: any) => {
                const uMul = cached.data.units?.find((u: any) => u.type === s.unit)?.count || 1;
                newTotalBaseQuantity += (Number(s.quantity) || 0) * uMul;
              });
              batch.update(cached.ref, { stock: cached.stock, totalBaseQuantity: newTotalBaseQuantity });
              cached.isDirty = false;
            }
          }

          await batch.commit();
        }

        setShowCompanyModal(false);
        setSelectedOrderIds([]);
        setNotificationModal({ show: true, message: `✅ تم ترحيل ${validOrders.length} طلبات إلى ${companyName} بنجاح!` });
        return;
      }

      // ==========================================
      // المسار الخاص بالشركات المربوطة بـ API (مثل البرق، برايم، جني)
      // ==========================================
      let successCount = 0;
      let failCount = 0;
      let lastError = '';

      for (const orderData of selectedOrdersData) {
        if (orderData.status === 'shipped' || orderData.status === 'delivered' || orderData.status === 'partial') {
          failCount++;
          lastError = 'الطلب مشحون أو مكتمل مسبقاً';
          continue;
        }

        let deliveryCostToDeduct = 0;
        if (company.rates && orderData.governorate) {
          const oGov = orderData.governorate.toLowerCase();
          let matchedKey = Object.keys(company.rates).find(k => k.toLowerCase() === oGov);
          if (!matchedKey) {
            const GOV_ALIASES: Record<string, string[]> = {
              'بغداد': ['بغداد'],
              'البصرة': ['البصرة', 'بصرة'],
              'نينوى': ['نينوى', 'الموصل', 'موصل'],
              'أربيل': ['أربيل', 'اربيل'],
              'بابل': ['بابل', 'الحلة', 'حله', 'حلة'],
              'ذي قار': ['ذي قار', 'الناصرية', 'ناصرية', 'ناصريه'],
              'الأنبار': ['الأنبار', 'الانبار', 'الرمادي', 'رمادي'],
              'واسط': ['واسط', 'الكوت', 'كوت'],
              'النجف': ['النجف', 'نجف'],
              'كربلاء': ['كربلاء'],
              'السليمانية': ['السليمانية', 'سليمانية'],
              'كركوك': ['كركوك'],
              'ميسان': ['ميسان', 'العمارة', 'عمارة'],
              'ديالى': ['ديالى', 'بعقوبة'],
              'القادسية': ['القادسية', 'الديوانية', 'ديوانية'],
              'المثنى': ['المثنى', 'السماوة', 'سماوة'],
              'دهوك': ['دهوك'],
              'صلاح الدين': ['صلاح الدين', 'تكريت']
            };
            matchedKey = Object.keys(company.rates).find(rKey => {
              const aliases = GOV_ALIASES[rKey] || [rKey];
              return aliases.some(alias => oGov.includes(alias.toLowerCase()) || alias.toLowerCase().includes(oGov));
            });
          }
          if (matchedKey) {
            deliveryCostToDeduct = company.rates[matchedKey] || 0;
          }
        }

        try {
          let shipmentId = '';
          if (apiIntegration === 'jenni') {
            const response = await createJenniShipment(orderData, currentUserId);
            shipmentId = response?.accepted_shipments?.[0]?.shipment_id || response?.shipment_id || response?.data?.shipment_id || response?.id || '';
          } else if (apiIntegration === 'prime') {
            const response = await createPrimeShipment(orderData, currentUserId);
            shipmentId = response?.caseId || response?.id || (Array.isArray(response) ? response[0] : '');
          } else if (apiIntegration === 'albarq') {
            const response = await createAlbarqShipment(currentUserId, orderData);
            shipmentId = response?.receiptNumber || '';
          }

          const batch = writeBatch(db);
          const orderRef = doc(db, 'users', uid, 'orders', orderData.id);

          const updateData: any = {
            status: 'shipped',
            updatedAt: serverTimestamp()
          };

          if (apiIntegration === 'jenni') {
            updateData.shipmentCompany = 'Jenni Logistics';
            updateData.jenniShipmentId = shipmentId;
            updateData.shippingCompany = companyName;
          } else if (apiIntegration === 'prime') {
            updateData.shipmentCompany = 'Prime Logistics';
            updateData.primeShipmentId = shipmentId;
            updateData.shippingCompany = companyName;
          } else if (apiIntegration === 'albarq') {
            updateData.shipmentCompany = 'Albarq Logistics';
            updateData.albarqReceiptNumber = shipmentId;
            updateData.shippingCompany = companyName;
          } else {
            updateData.shippingCompany = companyName;
            updateData.shipmentCompany = companyName;
          }

          if (deliveryCostToDeduct > 0 && !orderData.deliveryCost) {
            updateData.deliveryCost = deliveryCostToDeduct;
            const currentTotal = orderData.totalAmount || orderData.price || 0;
            updateData.totalAmount = currentTotal - deliveryCostToDeduct;
          }

          batch.update(orderRef, updateData);
          addLogToBatch(batch, orderData.id, 'ترحيل الطلب', `تم التحديث إلى مشحون عبر ${companyName}${apiIntegration ? ' (عبر API)' : ''}`);

          await syncStockForStatusChange(orderData.items || [], orderData.status, 'shipped', batch);
          await batch.commit();
          successCount++;
        } catch (err: any) {
          console.error("Failed to send order", orderData.id, err);
          failCount++;
          lastError = err.message;
          if (err.message && err.message.includes('Too many requests')) {
            await new Promise(resolve => setTimeout(resolve, 3000));
          }
        } finally {
          if (apiIntegration) {
            await new Promise(resolve => setTimeout(resolve, 1500));
          }
        }
      }

      setShowCompanyModal(false);
      setSelectedOrderIds([]);

      if (failCount === 0) {
        setNotificationModal({ show: true, message: '✅ تم ترحيل الطلبات بنجاح!' });
      } else if (successCount > 0) {
        setNotificationModal({ show: true, message: `✅ تم ترحيل ${successCount} بنجاح. ❌ فشل ${failCount}. السبب: ${lastError}` });
      } else {
        setNotificationModal({ show: true, message: `❌ فشل الترحيل: ${lastError}` });
      }

    } catch (error: any) {
      console.error(error);
      setNotificationModal({ show: true, message: `❌ حدث خطأ: ${error.message || 'فشل الاتصال'}` });
    } finally {
      setIsSendingToDelivery(false);
    }
  };

  const handleArchiveSelected = async () => {
    if (selectedOrderIds.length === 0) {
      setNotificationModal({ show: true, message: 'يرجى تحديد طلبات للأرشفة.' });
      return;
    }

    setIsUpdating(true);
    try {
      const batch = writeBatch(db);
      selectedOrderIds.forEach(id => {
        const orderRef = doc(db, 'users', activeUid, 'orders', id);
        batch.update(orderRef, { isArchived: true });
        addLogToBatch(batch, id, 'أرشفة الطلب', 'تم نقل الطلب إلى الأرشيف');
      });
      await batch.commit();
      setSelectedOrderIds([]);
      setNotificationModal({ show: true, message: `تم أرشفة ${selectedOrderIds.length} طلبات بنجاح!` });
    } catch (error) {
      console.error("Error archiving orders:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء الأرشفة.' });
    } finally {
      setIsUpdating(false);
    }
  };

  const handleRestoreSelected = async () => {
    if (selectedOrderIds.length === 0) {
      setNotificationModal({ show: true, message: 'يرجى تحديد طلبات للاستعادة.' });
      return;
    }

    setIsUpdating(true);
    try {
      const batch = writeBatch(db);
      selectedOrderIds.forEach(id => {
        const orderRef = doc(db, 'users', activeUid, 'orders', id);
        batch.update(orderRef, { isArchived: false });
        addLogToBatch(batch, id, 'استعادة الطلب', 'تمت استعادة الطلب من الأرشيف');
      });
      await batch.commit();
      setSelectedOrderIds([]);
      setNotificationModal({ show: true, message: `تم استعادة ${selectedOrderIds.length} طلبات بنجاح!` });
    } catch (error) {
      console.error("Error restoring orders:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء الاستعادة الجماعية.' });
    } finally {
      setIsUpdating(false);
    }
  };

  const handleRestoreOrder = async (orderId: string) => {
    setIsUpdating(true);
    try {
      const orderRef = doc(db, 'users', activeUid, 'orders', orderId);
      await updateDoc(orderRef, { isArchived: false });
      setNotificationModal({ show: true, message: 'تم استعادة الطلب بنجاح!' });
    } catch (error) {
      console.error("Error restoring order:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء الاستعادة.' });
    } finally {
      setIsUpdating(false);
    }
  };

  const handleReturnStatusToggle = async (orderId: string, currentStatus: string) => {
    setIsUpdating(true);
    try {
      const newStatus = currentStatus === 'in_warehouse' ? 'with_delivery' : 'in_warehouse';
      const orderRef = doc(db, 'users', activeUid, 'orders', orderId);
      await updateDoc(orderRef, { returnStatus: newStatus });
      setNotificationModal({ show: true, message: 'تم تحديث موقف البضاعة بنجاح!' });
    } catch (error) {
      console.error("Error updating return status:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء التحديث.' });
    } finally {
      setIsUpdating(false);
    }
  };

  const confirmDeleteOrder = async () => {
    if (!orderToDelete) return;

    const isDeleteLocked = !orderToDelete.isArchived && (['shipped', 'delivered', 'partial', 'returned', 'returned_agent', 'returned_warehouse', 'cancelled'].includes(orderToDelete.status) || orderToDelete.is_settled === true);
    if (isDeleteLocked) {
      alert("لا يمكن حذف طلب نشط تم تسليمه أو إرجاعه أو تسويته. يرجى أرشفة الطلب أولاً لحذفه نهائياً.");
      setOrderToDelete(null);
      return;
    }

    setIsUpdating(true);
    try {
      const batch = writeBatch(db);
      const orderRef = doc(db, 'users', activeUid, 'orders', orderToDelete.id);

      // If order is not cancelled or returned, we should return items to stock
      const state = getStockState(orderToDelete.status);
      const isAlreadyFreed = state === 'FREE';

      if (!isAlreadyFreed && orderToDelete.items && orderToDelete.items.length > 0) {
        for (const item of orderToDelete.items) {
          if (item.isComposite && item.composition) {
            for (const comp of item.composition) {
              const rawProdRef = doc(db, 'users', activeUid, 'products', comp.itemId);
              const rawSnap = await getDoc(rawProdRef);
              if (rawSnap.exists()) {
                const rawData = rawSnap.data();
                let stock = { ...rawData.stock };
                let qtyToAdd = comp.quantityNeeded * item.quantity;

                // Return stock to first available store
                const firstStoreKey = Object.keys(stock)[0] || 'default_store';
                if (!stock[firstStoreKey]) {
                  stock[firstStoreKey] = { quantity: 0, reserved: 0, unit: rawData.units?.[0]?.type || 'قطعة' };
                }
                const isHardDeducted = state === 'HARD_DEDUCTED';
                if (isHardDeducted) {
                  stock[firstStoreKey].quantity += qtyToAdd;
                } else {
                  stock[firstStoreKey].reserved = Math.max(0, (stock[firstStoreKey].reserved || 0) - qtyToAdd);
                }

                // Update totalBaseQuantity
                let newTotalBaseQuantity = 0;
                Object.values(stock).forEach((s: any) => {
                  const uMul = rawData.units?.find((u: any) => u.type === s.unit)?.count || 1;
                  newTotalBaseQuantity += (Number(s.quantity) || 0) * uMul;
                });

                batch.update(rawProdRef, { stock, totalBaseQuantity: newTotalBaseQuantity });
              }
            }
          } else if (item.productId) {
            const prodRef = doc(db, 'users', activeUid, 'products', item.productId);
            const prodSnap = await getDoc(prodRef);
            if (prodSnap.exists()) {
              const prodData = prodSnap.data();
              let stock = { ...prodData.stock };
              let qtyToAdd = item.quantity;

              const firstStoreKey = Object.keys(stock)[0] || 'default_store';
              if (!stock[firstStoreKey]) {
                stock[firstStoreKey] = { quantity: 0, reserved: 0, unit: prodData.units?.[0]?.type || 'قطعة' };
              }
              const isHardDeducted = state === 'HARD_DEDUCTED';
              if (isHardDeducted) {
                stock[firstStoreKey].quantity += qtyToAdd;
              } else {
                stock[firstStoreKey].reserved = Math.max(0, (stock[firstStoreKey].reserved || 0) - qtyToAdd);
              }

              // Update totalBaseQuantity
              let newTotalBaseQuantity = 0;
              Object.values(stock).forEach((s: any) => {
                const uMul = prodData.units?.find((u: any) => u.type === s.unit)?.count || 1;
                newTotalBaseQuantity += (Number(s.quantity) || 0) * uMul;
              });

              batch.update(prodRef, { stock, totalBaseQuantity: newTotalBaseQuantity });
            }
          }
        }
      }

      // Soft Delete the order document
      batch.update(orderRef, { isDeleted: true });
      await batch.commit();

      setOrderToDelete(null);
      setNotificationModal({ show: true, message: 'تم حذف الطلب وإعادة المواد للمخزن (إن وجدت) بنجاح!' });
    } catch (error) {
      console.error("Error deleting order:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء حذف الطلب.' });
    } finally {
      setIsUpdating(false);
    }
  };

  const confirmBulkDelete = async () => {
    if (selectedOrderIds.length === 0) return;

    setIsUpdating(true);
    try {
      const batch = writeBatch(db);
      const selectedOrdersData = orders.filter(o => selectedOrderIds.includes(o.id));
      const validOrdersToDelete = selectedOrdersData.filter(o => {
        const isDeleteLocked = !o.isArchived && (['shipped', 'delivered', 'partial', 'returned', 'returned_agent', 'returned_warehouse', 'cancelled'].includes(o.status) || o.is_settled === true);
        return !isDeleteLocked;
      });

      if (validOrdersToDelete.length === 0) {
        alert("لا توجد طلبات قابلة للحذف (مقفل بالكامل).");
        setIsUpdating(false);
        setShowBulkDeleteModal(false);
        return;
      }

      // Process each order for stock reversal
      for (const orderItem of validOrdersToDelete) {
        const orderRef = doc(db, 'users', activeUid, 'orders', orderItem.id);
        const state = getStockState(orderItem.status);
        const isAlreadyFreed = state === 'FREE';

        if (!isAlreadyFreed && orderItem.items && orderItem.items.length > 0) {
          for (const item of orderItem.items) {
            if (item.isComposite && item.composition) {
              for (const comp of item.composition) {
                const rawProdRef = doc(db, 'users', activeUid, 'products', comp.itemId);
                const rawSnap = await getDoc(rawProdRef);
                if (rawSnap.exists()) {
                  const rawData = rawSnap.data();
                  let stock = { ...rawData.stock };
                  let qtyToAdd = comp.quantityNeeded * item.quantity;

                  const firstStoreKey = Object.keys(stock)[0] || 'default_store';
                  if (!stock[firstStoreKey]) {
                    stock[firstStoreKey] = { quantity: 0, reserved: 0, unit: rawData.units?.[0]?.type || 'قطعة' };
                  }
                  const isHardDeducted = state === 'HARD_DEDUCTED';
                  if (isHardDeducted) {
                    stock[firstStoreKey].quantity += qtyToAdd;
                  } else {
                    stock[firstStoreKey].reserved = Math.max(0, (stock[firstStoreKey].reserved || 0) - qtyToAdd);
                  }

                  let newTotalBaseQuantity = 0;
                  Object.values(stock).forEach((s: any) => {
                    const uMul = rawData.units?.find((u: any) => u.type === s.unit)?.count || 1;
                    newTotalBaseQuantity += (Number(s.quantity) || 0) * uMul;
                  });

                  batch.update(rawProdRef, { stock, totalBaseQuantity: newTotalBaseQuantity });
                }
              }
            } else if (item.productId) {
              const prodRef = doc(db, 'users', activeUid, 'products', item.productId);
              const prodSnap = await getDoc(prodRef);
              if (prodSnap.exists()) {
                const prodData = prodSnap.data();
                let stock = { ...prodData.stock };
                let qtyToAdd = item.quantity;

                const firstStoreKey = Object.keys(stock)[0] || 'default_store';
                if (!stock[firstStoreKey]) {
                  stock[firstStoreKey] = { quantity: 0, reserved: 0, unit: prodData.units?.[0]?.type || 'قطعة' };
                }
                const isHardDeducted = state === 'HARD_DEDUCTED';
                if (isHardDeducted) {
                  stock[firstStoreKey].quantity += qtyToAdd;
                } else {
                  stock[firstStoreKey].reserved = Math.max(0, (stock[firstStoreKey].reserved || 0) - qtyToAdd);
                }

                let newTotalBaseQuantity = 0;
                Object.values(stock).forEach((s: any) => {
                  const uMul = prodData.units?.find((u: any) => u.type === s.unit)?.count || 1;
                  newTotalBaseQuantity += (Number(s.quantity) || 0) * uMul;
                });

                batch.update(prodRef, { stock, totalBaseQuantity: newTotalBaseQuantity });
              }
            }
          }
        }
        // Soft delete the order
        batch.update(orderRef, { isDeleted: true });
      }

      await batch.commit();
      setSelectedOrderIds([]);
      setShowBulkDeleteModal(false);
      setNotificationModal({ show: true, message: `تم حذف ${selectedOrdersData.length} طلبات بنجاح وإعادة المواد للمخزن.` });
    } catch (error) {
      console.error("Bulk delete error:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء الحذف الجماعي.' });
    } finally {
      setIsUpdating(false);
    }
  };

  const [showBulkStatusModal, setShowBulkStatusModal] = useState(false);
  const [bulkStatusValue, setBulkStatusValue] = useState('');
  const [deliveryCompany, setDeliveryCompany] = useState('');
  const [customDeliveryCompany, setCustomDeliveryCompany] = useState('');

  const getStockState = (status: string) => {
    if (['cancelled', 'returned_warehouse'].includes(status)) return 'FREE';
    if (['pending', 'backordered', 'new'].includes(status)) return 'SOFT_ALLOCATED';
    return 'HARD_DEDUCTED';
  };

  const applyStockTransition = (stock: any, oldState: string, newState: string, qty: number, defaultUnit: string) => {
    const changeReserved = (amount: number) => {
      const firstStoreKey = Object.keys(stock)[0] || 'default_store';
      if (!stock[firstStoreKey]) stock[firstStoreKey] = { quantity: 0, reserved: 0, unit: defaultUnit };
      stock[firstStoreKey].reserved = (stock[firstStoreKey].reserved || 0) + amount;
    };

    const changeQuantity = (amount: number) => {
      if (amount > 0) {
        const firstStoreKey = Object.keys(stock)[0] || 'default_store';
        if (!stock[firstStoreKey]) stock[firstStoreKey] = { quantity: 0, reserved: 0, unit: defaultUnit };
        stock[firstStoreKey].quantity += amount;
      } else {
        let remaining = Math.abs(amount);
        for (const storeId in stock) {
          if (remaining <= 0) break;
          if (stock[storeId].quantity > 0) {
            const deduct = Math.min(stock[storeId].quantity, remaining);
            stock[storeId].quantity -= deduct;
            remaining -= deduct;
          }
        }
        if (remaining > 0) {
          const firstStoreKey = Object.keys(stock)[0] || 'default_store';
          if (!stock[firstStoreKey]) stock[firstStoreKey] = { quantity: 0, reserved: 0, unit: defaultUnit };
          stock[firstStoreKey].quantity -= remaining;
        }
      }
    };

    if (oldState === 'SOFT_ALLOCATED' && newState === 'HARD_DEDUCTED') {
      changeReserved(-qty);
      changeQuantity(-qty);
    } else if (oldState === 'SOFT_ALLOCATED' && newState === 'FREE') {
      changeReserved(-qty);
    } else if (oldState === 'HARD_DEDUCTED' && newState === 'FREE') {
      changeQuantity(qty);
    } else if (oldState === 'FREE' && newState === 'SOFT_ALLOCATED') {
      changeReserved(qty);
    } else if (oldState === 'FREE' && newState === 'HARD_DEDUCTED') {
      changeQuantity(-qty);
    } else if (oldState === 'HARD_DEDUCTED' && newState === 'SOFT_ALLOCATED') {
      changeQuantity(qty);
      changeReserved(qty);
    }
  };

  const syncStockForStatusChange = async (items: any[], oldStatus: string, newStatus: string, batch: any) => {
    const oldState = getStockState(oldStatus);
    const newState = getStockState(newStatus);

    if (oldState === newState) return; // No stock changes needed

    for (const item of items) {
      if (item.isComposite && item.composition) {
        for (const comp of item.composition) {
          const rawProdRef = doc(db, 'users', activeUid, 'products', comp.itemId);
          const rawSnap = await getDoc(rawProdRef);
          if (rawSnap.exists()) {
            const rawData = rawSnap.data();
            let stock = { ...rawData.stock };
            let qty = comp.quantityNeeded * item.quantity;

            applyStockTransition(stock, oldState, newState, qty, rawData.units?.[0]?.type || 'قطعة');

            let newTotalBaseQuantity = 0;
            Object.values(stock).forEach((s: any) => {
              const uMul = rawData.units?.find((u: any) => u.type === s.unit)?.count || 1;
              newTotalBaseQuantity += (Number(s.quantity) || 0) * uMul;
            });
            batch.update(rawProdRef, { stock, totalBaseQuantity: newTotalBaseQuantity });
          }
        }
      } else {
        if (!item.productId) continue;
        const prodRef = doc(db, 'users', activeUid, 'products', item.productId);
        const prodSnap = await getDoc(prodRef);
        if (prodSnap.exists()) {
          const prodData = prodSnap.data();
          let stock = { ...prodData.stock };
          let qty = item.quantity;

          applyStockTransition(stock, oldState, newState, qty, prodData.units?.[0]?.type || 'قطعة');

          let newTotalBaseQuantity = 0;
          Object.values(stock).forEach((s: any) => {
            const uMul = prodData.units?.find((u: any) => u.type === s.unit)?.count || 1;
            newTotalBaseQuantity += (Number(s.quantity) || 0) * uMul;
          });
          batch.update(prodRef, { stock, totalBaseQuantity: newTotalBaseQuantity });
        }
      }
    }
  };

  const handleReturnScan = async (scanned: string) => {
    if (isReceivingReturn || !scanned.trim()) return;
    setIsReceivingReturn(true);
    try {
      const found = orders.find(o =>
        o.id.toLowerCase() === scanned.toLowerCase() ||
        o.id.slice(-6).toLowerCase() === scanned.toLowerCase()
      );

      if (!found) {
        alert("لم يتم العثور على الطلب");
        return;
      }

      if (found.status === 'returned_warehouse') {
        alert("هذا الطلب تم استلامه في المخزن مسبقاً.");
        return;
      }

      await confirmBulkStatusChange([found.id], 'returned_warehouse', true);

      setRecentlyReceivedReturns(prev => [found, ...prev].slice(0, 50));
      setReturnsScannerInput('');
      if (returnsScannerInputRef.current) returnsScannerInputRef.current.focus();

      const audio = new Audio('/success-beep.mp3');
      audio.play().catch(e => console.log('Audio play failed', e));

    } catch (e: any) {
      alert(`حدث خطأ: ${e.message}`);
    } finally {
      setIsReceivingReturn(false);
    }
  };

  useEffect(() => {
    if (!showReturnsModal) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (document.activeElement === returnsScannerInputRef.current) {
        if (e.key === 'Enter') {
          handleReturnScan(returnsScannerInput);
        }
        return;
      }

      if (e.key === 'Enter') {
        const scanned = barcodeBufferRef.current.trim();
        if (scanned) {
          handleReturnScan(scanned);
        }
        barcodeBufferRef.current = '';
      } else if (e.key.length === 1) {
        barcodeBufferRef.current += e.key;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showReturnsModal, orders, returnsScannerInput, isReceivingReturn]);

  const aggregateProductQuantities = (items: any[]) => {
    const productMap: Record<string, number> = {};
    for (const item of items) {
      if (item.isComposite && item.composition) {
        for (const comp of item.composition) {
          const id = comp.itemId;
          const qty = (Number(comp.quantityNeeded) || 0) * (Number(item.quantity) || 0);
          if (id) {
            productMap[id] = (productMap[id] || 0) + qty;
          }
        }
      } else {
        const id = item.productId;
        const qty = Number(item.quantity) || 0;
        if (id) {
          productMap[id] = (productMap[id] || 0) + qty;
        }
      }
    }
    return productMap;
  };

  const syncStockForOrderEdit = async (
    oldItems: any[],
    newItems: any[],
    oldStatus: string,
    newStatus: string,
    batch: any
  ) => {
    const oldState = getStockState(oldStatus);
    const newState = getStockState(newStatus);

    // 1. Aggregate quantities for each base product
    const aggregatedOld = aggregateProductQuantities(oldItems);
    const aggregatedNew = aggregateProductQuantities(newItems);

    // 2. Find all unique product IDs involved
    const allProductIds = Array.from(
      new Set([...Object.keys(aggregatedOld), ...Object.keys(aggregatedNew)])
    );

    if (allProductIds.length === 0) return;

    // 3. Fetch all product documents in parallel and build cache
    const productCache: Record<string, { ref: any; data: any; stock: any }> = {};
    const fetchPromises = allProductIds.map(async (productId) => {
      const prodRef = doc(db, 'users', activeUid, 'products', productId);
      const prodSnap = await getDoc(prodRef);
      if (prodSnap.exists()) {
        const prodData = prodSnap.data();
        productCache[productId] = {
          ref: prodRef,
          data: prodData,
          stock: JSON.parse(JSON.stringify(prodData.stock || {})) // deep copy
        };
      }
    });
    await Promise.all(fetchPromises);

    // 4. Process each product
    for (const productId of allProductIds) {
      const cached = productCache[productId];
      if (!cached) continue;

      const oldQty = aggregatedOld[productId] || 0;
      const newQty = aggregatedNew[productId] || 0;

      const defaultUnit = cached.data.units?.[0]?.type || 'قطعة';
      const stock = cached.stock;

      const changeReserved = (stockObj: any, amount: number) => {
        const firstStoreKey = Object.keys(stockObj)[0] || 'default_store';
        if (!stockObj[firstStoreKey]) {
          stockObj[firstStoreKey] = { quantity: 0, reserved: 0, unit: defaultUnit };
        }
        stockObj[firstStoreKey].reserved = (stockObj[firstStoreKey].reserved || 0) + amount;
      };

      // 4a. Apply difference under old state
      if (oldState === 'SOFT_ALLOCATED') {
        changeReserved(stock, newQty - oldQty);
      }

      // 4b. Transition status on new quantity
      if (oldState !== newState) {
        applyStockTransition(stock, oldState, newState, newQty, defaultUnit);
      }

      // 4c. Recalculate totalBaseQuantity
      let newTotalBaseQuantity = 0;
      Object.values(stock).forEach((s: any) => {
        const uMul = cached.data.units?.find((u: any) => u.type === s.unit)?.count || 1;
        newTotalBaseQuantity += (Number(s.quantity) || 0) * uMul;
      });

      // 4d. Queue database update
      batch.update(cached.ref, { stock, totalBaseQuantity: newTotalBaseQuantity });
    }
  };

  const handleStatusChangeRequest = (newStatus: string, targetOrderIds: string[]) => {
    const isExemptStatus = newStatus === 'pending' || newStatus === 'backordered' || newStatus === 'cancelled';

    // Check if ALL target orders already have a shipping company
    const allHaveCompany = targetOrderIds.every(id => {
      const order = orders.find(o => o.id === id);
      return order && !!order.shippingCompany && order.shippingCompany.trim() !== '';
    });

    setBulkStatusValue(newStatus);
    setSelectedOrderIds(targetOrderIds);

    if (isExemptStatus || allHaveCompany) {
      confirmBulkStatusChange(targetOrderIds, newStatus);
    } else {
      setShowBulkStatusModal(true);
    }
  };

  const handleInlineStatusChange = async (orderId: string, oldStatus: string, newStatus: string) => {
    if (oldStatus === newStatus && newStatus !== 'delivered' && newStatus !== 'shipped' && newStatus !== 'partial') return;
    handleStatusChangeRequest(newStatus, [orderId]);
  };

  const handleCancelOrder = async (order: any) => {
    if (['cancelled', 'returned', 'returned_agent', 'returned_warehouse', 'delivered', 'partial'].includes(order.status)) {
      alert("لا يمكن إلغاء طلب ملغي، راجع، مكتمل، أو واصل جزئي بالفعل.");
      return;
    }

    const hasJenniShipment = !!(order.jenniShipmentId || order.shipmentId || order.shipmentNumber || (order.status === 'shipped' && order.shipmentCompany === 'Jenni Logistics'));

    let cancelOnJenniSuccess = false;
    if (hasJenniShipment) {
      const confirmCancel = window.confirm(
        `الطلب يحتوي على شحنة لدى شركة التوصيل (Jenni Logistics).\nهل تريد إلغاء الشحنة من نظام شركة التوصيل وإلغاء الطلب في نظامك؟`
      );
      if (!confirmCancel) return;

      setIsUpdating(true);
      try {
        const res = await fetch('/api/orders/cancel-jenni', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            orderId: order.id,
            shipmentId: order.jenniShipmentId || order.shipmentId || order.shipmentNumber,
            skipDbUpdate: true
          })
        });
        const data = await res.json();
        if (data.success) {
          cancelOnJenniSuccess = true;
        } else {
          const forceLocal = window.confirm(
            `❌ فشل إلغاء الشحنة من شركة التوصيل: ${data.message || 'خطأ غير معروف'}.\n\nهل تريد إلغاء الطلب محلياً في نظامك فقط (دون إلغائه من شركة التوصيل)؟`
          );
          if (!forceLocal) {
            setIsUpdating(false);
            return;
          }
        }
      } catch (err) {
        console.error(err);
        const forceLocal = window.confirm(
          `❌ حدث خطأ أثناء الاتصال بشركة التوصيل.\n\nهل تريد إلغاء الطلب محلياً في نظامك فقط؟`
        );
        if (!forceLocal) {
          setIsUpdating(false);
          return;
        }
      }
    } else {
      const confirmCancel = window.confirm(`هل أنت متأكد أنك تريد إلغاء هذا الطلب وتعديل المخزون؟`);
      if (!confirmCancel) return;
      setIsUpdating(true);
    }

    try {
      const batch = writeBatch(db);
      const orderRef = doc(db, 'users', activeUid, 'orders', order.id);

      batch.update(orderRef, {
        status: 'cancelled',
        deliveryStatus: hasJenniShipment ? 'CANCELLED_API' : 'CANCELLED_LOCAL',
        updatedAt: serverTimestamp()
      });

      await syncStockForStatusChange(order.items || [], order.status || 'pending', 'cancelled', batch);

      addLogToBatch(batch, order.id, 'إلغاء طلب', 'تم إلغاء الطلب بالكامل');

      await batch.commit();
      setNotificationModal({ show: true, message: '✅ تم إلغاء الطلب وإرجاع المنتجات للمخزن بنجاح' });
    } catch (error: any) {
      console.error("Error cancelling order:", error);
      alert(`حدث خطأ أثناء إلغاء الطلب: ${error.message || error}`);
    } finally {
      setIsUpdating(false);
    }
  };

  const confirmBulkStatusChange = async (overrideOrderIds?: string[], overrideStatus?: string, skipNotification: boolean = false) => {
    const targetOrderIds = overrideOrderIds || selectedOrderIds;
    if (targetOrderIds.length === 0) return;

    setIsUpdating(true);
    try {
      const batch = writeBatch(db);
      let updatedCount = 0;

      const newStatus = overrideStatus || bulkStatusValue;
      const newState = getStockState(newStatus);

      const productCache: Record<string, { ref: any; data: any; stock: any; isDirty: boolean }> = {};
      const productIdsToFetch = new Set<string>();

      // 1. Identify which orders are valid and which products we need
      const validOrders = [];
      for (const orderId of targetOrderIds) {
        const orderToUpdate = orders.find(o => o.id === orderId);
        if (!orderToUpdate) continue;

        const isFullyLocked = false;
        if (isFullyLocked) continue; // Unlocked shipped and delivered statuses

        const oldStatus = orderToUpdate.status || 'pending';
        if (oldStatus !== newStatus || newStatus === 'delivered' || newStatus === 'shipped' || newStatus === 'partial') {
          validOrders.push({ order: orderToUpdate, oldStatus, newStatus });
          for (const item of (orderToUpdate.items || [])) {
            if (item.isComposite && item.composition) {
              for (const comp of item.composition) {
                if (comp.itemId) productIdsToFetch.add(comp.itemId);
              }
            } else if (item.productId) {
              productIdsToFetch.add(item.productId);
            }
          }
        }
      }

      if (validOrders.length === 0) {
        setNotificationModal({ show: true, message: 'لم يتم تحديث أي طلب (جميع الطلبات المحددة مقفلة أو بنفس الحالة).' });
        setShowBulkStatusModal(false);
        setBulkStatusValue('');
        setIsUpdating(false);
        return;
      }

      // 2. Fetch all products in parallel
      const fetchPromises = Array.from(productIdsToFetch).map(async (productId) => {
        const prodRef = doc(db, 'users', activeUid, 'products', productId);
        const prodSnap = await getDoc(prodRef);
        if (prodSnap.exists()) {
          const prodData = prodSnap.data();
          productCache[productId] = {
            ref: prodRef,
            data: prodData,
            stock: JSON.parse(JSON.stringify(prodData.stock || {})),
            isDirty: false
          };
        }
      });
      await Promise.all(fetchPromises);

      // 3. Process each order and apply stock transitions in memory
      for (const { order, oldStatus, newStatus } of validOrders) {
        const orderRef = doc(db, 'users', activeUid, 'orders', order.id);

        const inputDeliveryCompany = deliveryCompany === 'أخرى' ? customDeliveryCompany : deliveryCompany;
        const effectiveCompany = inputDeliveryCompany.trim() !== '' ? inputDeliveryCompany.trim() : (order.shippingCompany || '').trim();
        const updateData: any = { status: newStatus };

        if (effectiveCompany !== '') {
          // Only update shippingCompany if it was explicitly selected in the UI
          if (inputDeliveryCompany.trim() !== '') {
            updateData.shippingCompany = inputDeliveryCompany.trim();
          }

          // Apply delivery cost deduction based on governorate using the effective company
          const company = shippingCompanies.find(c => c.name === effectiveCompany);
          if (company && company.rates && order.governorate) {
            const EN_TO_AR_GOV: Record<string, string[]> = {
              "BAGHDAD": ["بغداد"], "BASRA": ["البصرة", "بصرة"], "BASRAH": ["البصرة", "بصرة"],
              "NINEVEH": ["نينوى", "الموصل", "موصل"], "MOSUL": ["نينوى", "الموصل", "موصل"],
              "ERBIL": ["أربيل", "اربيل"], "ARBIL": ["أربيل", "اربيل"],
              "BABIL": ["بابل", "الحلة", "حلة"], "BABYLON": ["بابل", "الحلة", "حلة"],
              "NAJAF": ["النجف", "نجف"], "KARBALA": ["كربلاء"], "KIRKUK": ["كركوك"],
              "ANBAR": ["الأنبار", "الانبار", "الرمادي", "رمادي"], "DIYALA": ["ديالى", "بعقوبة"],
              "DHI QAR": ["ذي قار", "الناصرية", "ناصرية"], "THI QAR": ["ذي قار", "الناصرية", "ناصرية"],
              "SALAH AL-DIN": ["صلاح الدين", "تكريت"], "SALAHADDIN": ["صلاح الدين", "تكريت"],
              "MAYSAN": ["ميسان", "العمارة", "عمارة", "العماره", "عماره"],
              "MUTHANNA": ["المثنى", "مثنى", "السماوة", "سماوة", "السماوه", "سماوه"],
              "AL-MUTHANNA": ["المثنى", "مثنى", "السماوة", "سماوة"],
              "WASIT": ["واسط", "الكوت", "كوت"], "SULAYMANIYAH": ["السليمانية", "سليمانية"],
              "DUHOK": ["دهوك"], "DOHUK": ["دهوك"],
              "QADISIYAH": ["القادسية", "قادسية", "الديوانية", "ديوانية"],
              "AL-QADISIYAH": ["القادسية", "قادسية", "الديوانية", "ديوانية"]
            };

            const matchedKey = Object.keys(company.rates).find(govKey => {
              const oGov = order.governorate.toUpperCase().trim();
              const rKey = govKey.trim();
              if (oGov.includes(rKey) || rKey.includes(oGov)) return true;

              const mapped = EN_TO_AR_GOV[oGov] || [];
              return mapped.some(ar => rKey.includes(ar) || ar.includes(rKey));
            });

            if (matchedKey) {
              const cost = company.rates[matchedKey];
              if (cost > 0 && !order.deliveryCost) {
                updateData.deliveryCost = cost;
                const currentTotal = order.totalAmount || order.price || 0;
                updateData.totalAmount = currentTotal - cost;
              }
            }
          }
        }

        if (newStatus === 'returned' || newStatus === 'returned_agent' || newStatus === 'returned_warehouse' || newStatus === 'pending') {
          updateData.deliveryCost = 0;
          if (order.deliveryCost > 0) {
            const currentTotal = order.totalAmount || order.price || 0;
            updateData.totalAmount = currentTotal + order.deliveryCost;
          }
          if (newStatus === 'pending') {
            updateData.shippingCompany = '';
            updateData.shipmentCompany = '';
            updateData.jenniShipmentId = '';
          }
        }

        batch.update(orderRef, updateData);
        updatedCount++;

        // Audit log for status change
        const oldStatusLabel = statusMap[oldStatus]?.label || oldStatus;
        const newStatusLabel = statusMap[newStatus]?.label || newStatus;
        let statusLogDetails = `تم تغيير الحالة من "${oldStatusLabel}" إلى "${newStatusLabel}"`;
        if (deliveryCompany) {
          statusLogDetails += ` (شركة التوصيل: ${deliveryCompany})`;
        }
        if (updateData.deliveryCost !== undefined && updateData.deliveryCost !== order.deliveryCost) {
          statusLogDetails += ` • أجرة التوصيل: ${Number(updateData.deliveryCost).toLocaleString()} د.ع`;
        }
        addLogToBatch(batch, order.id, 'تغيير حالة', statusLogDetails);

        const oldState = getStockState(oldStatus);
        if (oldState === newState) continue;

        for (const item of (order.items || [])) {
          if (item.isComposite && item.composition) {
            for (const comp of item.composition) {
              const cached = productCache[comp.itemId];
              if (cached) {
                let qty = comp.quantityNeeded * item.quantity;
                applyStockTransition(cached.stock, oldState, newState, qty, cached.data.units?.[0]?.type || 'قطعة');
                cached.isDirty = true;
              }
            }
          } else if (item.productId) {
            const cached = productCache[item.productId];
            if (cached) {
              let qty = item.quantity;
              applyStockTransition(cached.stock, oldState, newState, qty, cached.data.units?.[0]?.type || 'قطعة');
              cached.isDirty = true;
            }
          }
        }
      }

      // 4. Update dirty products in batch
      for (const productId in productCache) {
        const cached = productCache[productId];
        if (cached.isDirty) {
          let newTotalBaseQuantity = 0;
          Object.values(cached.stock).forEach((s: any) => {
            const uMul = cached.data.units?.find((u: any) => u.type === s.unit)?.count || 1;
            newTotalBaseQuantity += (Number(s.quantity) || 0) * uMul;
          });
          batch.update(cached.ref, { stock: cached.stock, totalBaseQuantity: newTotalBaseQuantity });
        }
      }

      await batch.commit();

      if (!skipNotification) {
        setNotificationModal({ show: true, message: `تم تحديث حالة ${updatedCount} طلبات بنجاح.` });
      }
      setShowBulkStatusModal(false);
      setBulkStatusValue('');
      setDeliveryCompany('');
      setCustomDeliveryCompany('');
    } catch (error) {
      console.error("Error updating bulk order status:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء التحديث الجماعي' });
    } finally {
      setIsUpdating(false);
    }
  };

  // Product Search for Edit Modal
  const filteredProductsEdit = React.useMemo(() => {
    return products.filter(p => {
      if (!searchQueryEdit) return false;
      const query = searchQueryEdit.toLowerCase();

      const pNameClean = p.name?.trim().toLowerCase();
      if (!pNameClean) return false;

      // Filter out Category, Subcategory or Page names so only real items (products) show up
      const isPageName = pagesDb.some(page => page.name?.trim().toLowerCase() === pNameClean);
      if (isPageName) return false;

      const isMainCatName = categoriesDb.some(cat => cat.name?.trim().toLowerCase() === pNameClean);
      if (isMainCatName) return false;

      const nameMatch = p.name?.toLowerCase().includes(query);
      const barcodeMatch = p.barcode?.toLowerCase() === query;
      return nameMatch || barcodeMatch;
    });
  }, [products, searchQueryEdit, pagesDb, categoriesDb]);

  const addProductToEditingOrder = (product: any) => {
    if (!editingOrder) return;
    const currentItems = editingOrder.items || [];
    const existing = currentItems.find((item: any) => item.productId === product.id);
    let newItems;
    if (existing) {
      newItems = currentItems.map((item: any) =>
        item.productId === product.id ? { ...item, quantity: item.quantity + 1, total: (item.quantity + 1) * item.unitPrice } : item
      );
    } else {
      const price = (product.units && product.units.length > 0) ? product.units[0].selling : 0;
      newItems = [...currentItems, {
        productId: product.id,
        productName: product.name,
        quantity: 1,
        unitPrice: price,
        total: price,
        isComposite: product.isComposite || false,
        composition: product.composition || null
      }];
    }

    const newTotal = newItems.reduce((sum: number, item: any) => sum + (item.quantity * item.unitPrice), 0);
    setEditingOrder({
      ...editingOrder,
      items: newItems,
      totalAmount: newTotal
    });
    setSearchQueryEdit('');
    setShowProductDropdownEdit(false);
  };

  const updateEditingOrderItemQuantity = (productId: string, newQty: number) => {
    if (!editingOrder || newQty < 1) return;
    const currentItems = editingOrder.items || [];
    const newItems = currentItems.map((item: any) =>
      item.productId === productId ? { ...item, quantity: newQty, total: newQty * item.unitPrice } : item
    );
    const newTotal = newItems.reduce((sum: number, item: any) => sum + (item.quantity * item.unitPrice), 0);
    setEditingOrder({
      ...editingOrder,
      items: newItems,
      totalAmount: newTotal
    });
  };

  const updateEditingOrderItemPrice = (productId: string, newPrice: number) => {
    if (!editingOrder || newPrice < 0) return;
    const currentItems = editingOrder.items || [];
    const newItems = currentItems.map((item: any) =>
      item.productId === productId ? { ...item, unitPrice: newPrice, total: item.quantity * newPrice } : item
    );
    const newTotal = newItems.reduce((sum: number, item: any) => sum + (item.quantity * item.unitPrice), 0);
    setEditingOrder({
      ...editingOrder,
      items: newItems,
      totalAmount: newTotal
    });
  };

  const removeProductFromEditingOrder = (productId: string) => {
    if (!editingOrder) return;
    const currentItems = editingOrder.items || [];
    const newItems = currentItems.filter((item: any) => item.productId !== productId);
    const newTotal = newItems.reduce((sum: number, item: any) => sum + (item.quantity * item.unitPrice), 0);
    setEditingOrder({
      ...editingOrder,
      items: newItems,
      totalAmount: newTotal
    });
  };

  const saveOrderUpdates = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingOrder) return;

    setIsUpdating(true);
    try {
      const oldOrder = orders.find(o => o.id === editingOrder.id);
      if (!oldOrder) return;

      const isFullyLocked = false; // TEMPORARILY UNLOCKED ['shipped', 'delivered', 'returned', 'cancelled'].includes(oldOrder.status) || oldOrder.isArchived || oldOrder.is_settled === true;
      if (isFullyLocked) {
        alert("🔒 إجراء مرفوض: الطلب مقفل بالكامل (مشحون، واصل، راجع، ملغى، أو متمت تسويته).");
        setIsUpdating(false);
        setEditingOrder(null);
        return;
      }

      const isPartiallyLocked = oldOrder.status === 'shipped';
      if (isPartiallyLocked) {
        // Force reset locked fields to old values
        editingOrder.customerName = oldOrder.customerName;
        editingOrder.region = oldOrder.region;
        editingOrder.status = oldOrder.status;
        editingOrder.employeeName = oldOrder.employeeName;
      }

      const orderRef = doc(db, 'users', activeUid, 'orders', editingOrder.id);
      const batch = writeBatch(db);

      const updates: any = {
        customerName: editingOrder.customerName || '',
        customerPhone: editingOrder.customerPhone || editingOrder.phone || '',
        customerPhone2: editingOrder.customerPhone2 || editingOrder.phone2 || '',
        governorate: editingOrder.governorate || '',
        region: editingOrder.region || '',
        notes: editingOrder.notes || '',
        status: editingOrder.status || 'pending',
        employeeName: editingOrder.employeeName || '',
        bookingEmployeeName: editingOrder.bookingEmployeeName || '',
        shippingCompany: editingOrder.shippingCompany || '',
        items: editingOrder.items || [],
        totalAmount: Number(editingOrder.totalAmount) || 0
      };

      if (editingOrder.status === 'returned' || editingOrder.status === 'returned_agent') {
        updates.deliveryCost = 0;
        if (oldOrder.deliveryCost > 0) {
          updates.totalAmount = (Number(editingOrder.totalAmount) || 0) + oldOrder.deliveryCost;
        }
      }

      batch.update(orderRef, updates);

      // Handle Stock Logic for order edits (both items and status changes)
      await syncStockForOrderEdit(
        oldOrder.items || [],
        editingOrder.items || [],
        oldOrder.status,
        editingOrder.status,
        batch
      );

      // Track all changes granularly
      const changes: string[] = [];
      if ((oldOrder.customerName || '') !== (editingOrder.customerName || '')) {
        changes.push(`اسم العميل: من "${oldOrder.customerName || 'فارغ'}" إلى "${editingOrder.customerName || 'فارغ'}"`);
      }
      const oldPhone = oldOrder.customerPhone || oldOrder.phone || '';
      const newPhone = editingOrder.customerPhone || editingOrder.phone || '';
      if (oldPhone !== newPhone) {
        changes.push(`رقم الهاتف: من "${oldPhone || 'فارغ'}" إلى "${newPhone || 'فارغ'}"`);
      }
      const oldPhone2 = oldOrder.customerPhone2 || oldOrder.phone2 || '';
      const newPhone2 = editingOrder.customerPhone2 || editingOrder.phone2 || '';
      if (oldPhone2 !== newPhone2) {
        changes.push(`رقم الهاتف الإضافي: من "${oldPhone2 || 'فارغ'}" إلى "${newPhone2 || 'فارغ'}"`);
      }
      const oldGov = oldOrder.governorate || '';
      const newGov = editingOrder.governorate || '';
      const oldReg = oldOrder.region || '';
      const newReg = editingOrder.region || '';
      if (oldGov !== newGov || oldReg !== newReg) {
        changes.push(`العنوان: من "${oldGov}${oldReg ? ' - ' + oldReg : ''}" إلى "${newGov}${newReg ? ' - ' + newReg : ''}"`);
      }
      const oldTotal = Number(oldOrder.totalAmount) || 0;
      const newTotal = Number(editingOrder.totalAmount) || 0;
      if (oldTotal !== newTotal) {
        changes.push(`المبلغ الصافي: من ${oldTotal.toLocaleString()} د.ع إلى ${newTotal.toLocaleString()} د.ع`);
        if (!oldOrder.originalTotalAmount) {
          updates.originalTotalAmount = oldTotal;
        }
        updates.priceAdjusted = true;
      }
      const oldDeliveryCost = Number(oldOrder.deliveryCost) || 0;
      const newDeliveryCost = Number(editingOrder.deliveryCost) || 0;
      if (oldDeliveryCost !== newDeliveryCost) {
        changes.push(`أجرة التوصيل: من ${oldDeliveryCost.toLocaleString()} د.ع إلى ${newDeliveryCost.toLocaleString()} د.ع`);
      }
      if (oldOrder.status !== editingOrder.status) {
        const oldLabel = statusMap[oldOrder.status]?.label || oldOrder.status || 'قيد الانتظار';
        const newLabel = statusMap[editingOrder.status]?.label || editingOrder.status || 'قيد الانتظار';
        changes.push(`الحالة: من "${oldLabel}" إلى "${newLabel}"`);
      }
      if ((oldOrder.shippingCompany || '') !== (editingOrder.shippingCompany || '')) {
        changes.push(`شركة التوصيل: من "${oldOrder.shippingCompany || 'غير محدد'}" إلى "${editingOrder.shippingCompany || 'غير محدد'}"`);
      }
      if ((oldOrder.notes || '') !== (editingOrder.notes || '')) {
        changes.push(`الملاحظات: "${editingOrder.notes || 'تم مسح الملاحظات'}"`);
      }
      if ((oldOrder.employeeName || '') !== (editingOrder.employeeName || '')) {
        changes.push(`الموظف المسؤول: من "${oldOrder.employeeName || 'غير محدد'}" إلى "${editingOrder.employeeName || 'غير محدد'}"`);
      }
      if ((oldOrder.bookingEmployeeName || '') !== (editingOrder.bookingEmployeeName || '')) {
        changes.push(`موظف الحجز: من "${oldOrder.bookingEmployeeName || 'غير محدد'}" إلى "${editingOrder.bookingEmployeeName || 'غير محدد'}"`);
      }
      // Check items differences
      const oldItems = oldOrder.items || [];
      const newItems = editingOrder.items || [];
      if (JSON.stringify(oldItems) !== JSON.stringify(newItems)) {
        const itemDiffs: string[] = [];
        newItems.forEach((newItem: any) => {
          const matchingOld = oldItems.find((o: any) => (o.productId || o.id) === (newItem.productId || newItem.id));
          if (!matchingOld) {
            itemDiffs.push(`إضافة "${newItem.name || newItem.productName}" (كمية: ${newItem.quantity})`);
          } else if (matchingOld.quantity !== newItem.quantity || matchingOld.price !== newItem.price) {
            itemDiffs.push(`تعديل "${newItem.name || newItem.productName}" (كمية: ${matchingOld.quantity} -> ${newItem.quantity})`);
          }
        });
        oldItems.forEach((oldItem: any) => {
          const stillExists = newItems.find((n: any) => (n.productId || n.id) === (oldItem.productId || oldItem.id));
          if (!stillExists) {
            itemDiffs.push(`حذف "${oldItem.name || oldItem.productName}"`);
          }
        });
        if (itemDiffs.length > 0) {
          changes.push(`الأصناف: ${itemDiffs.join('، ')}`);
        }
      }

      const logDetails = changes.length > 0 ? changes.join(' • ') : 'تم تحديث بيانات الطلب';
      addLogToBatch(batch, editingOrder.id, 'تعديل يدوي', logDetails);

      await batch.commit();
      setNotificationModal({ show: true, message: 'تم تحديث بيانات الطلب والمخزون بنجاح' });
      setEditingOrder(null);
    } catch (error) {
      console.error("Error updating order:", error);
      alert("حدث خطأ أثناء التحديث");
    } finally {
      setIsUpdating(false);
    }
  };



  const handleConfirmReturnReceipt = async () => {
    if (!receiverEmployee || !deliveryAgent || selectedOrderIds.length === 0) return;
    setIsUpdating(true);
    try {
      let fileUrl = null;
      if (returnBatchFile) {
        setIsUploadingFile(true);
        const uid = activeUid;
        const fileExt = returnBatchFile.name.split('.').pop();
        const fileName = `returns_${Date.now()}.${fileExt}`;
        const storageRef = ref(storage, `users/${uid}/returns/${fileName}`);
        const snapshot = await uploadBytes(storageRef, returnBatchFile);
        fileUrl = await getDownloadURL(snapshot.ref);
        setIsUploadingFile(false);
      }

      // 0. Generate Sequential Batch ID
      const counterRef = doc(db, 'users', activeUid, 'metadata', 'returnBatchCounter');
      const batchId = await runTransaction(db, async (transaction) => {
        const counterSnap = await transaction.get(counterRef);
        let currentId = 1000;
        if (counterSnap.exists()) {
          currentId = counterSnap.data().lastId;
        }
        const newId = currentId + 1;
        transaction.set(counterRef, { lastId: newId }, { merge: true });
        return `BATCH-${newId}`;
      });

      const batch = writeBatch(db);
      const batchDocRef = doc(collection(db, 'users', activeUid, 'return_batches'));

      const orderDetailsForBatch: any[] = [];

      for (const orderId of selectedOrderIds) {
        const orderRef = doc(db, 'users', activeUid, 'orders', orderId);
        const orderData = orders.find(o => o.id === orderId);

        const currentTotal = orderData?.totalAmount || orderData?.price || 0;
        const currentDeliveryCost = orderData?.deliveryCost || 0;
        const restoredTotal = currentTotal + currentDeliveryCost;

        // 1. Update internal Return Status AND Archive it, zero out deliveryCost and restore old totalAmount
        batch.update(orderRef, {
          returnStatus: 'in_warehouse',
          isArchived: true,
          archivedAt: serverTimestamp(),
          deliveryCost: 0,
          totalAmount: restoredTotal,
          returnBatchId: batchId
        });
        addLogToBatch(batch, orderId, 'استلام راجع', `تم استلام الطلب كراجع مخزن في كشف رقم ${batchId}`);

        if (orderData) {
          orderDetailsForBatch.push({
            id: orderId,
            customerName: orderData.customerName || 'غير معروف',
            totalAmount: orderData.totalAmount || 0,
            status: orderData.status
          });
        }
      }

      // 2. Create the Batch Document
      batch.set(batchDocRef, {
        batchId: batchId,
        driverName: deliveryAgent,
        employeeName: receiverEmployee,
        timestamp: serverTimestamp(),
        totalOrders: selectedOrderIds.length,
        orderIds: selectedOrderIds,
        orders: orderDetailsForBatch, // Storing basic info for easy preview
        fileUrl: fileUrl
      });

      await batch.commit();
      setShowReturnReceiptModal(false);
      setSelectedOrderIds([]);
      setReturnBatchFile(null);
      setNotificationModal({ show: true, message: `✅ تم إنشاء كشف المرتجعات رقم ${batchId} بنجاح` });
    } catch (error) {
      console.error("Error confirming return receipt batch:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء إنشاء الكشف' });
    } finally {
      setIsUpdating(false);
    }
  };

  // Helper calculations for dynamic bulk action eligibility
  const selectedOrders = orders.filter(o => selectedOrderIds.includes(o.id));

  const canTransfer = selectedOrders.some(o =>
    !['shipped', 'delivered', 'partial', 'returned', 'returned_agent', 'returned_warehouse', 'cancelled'].includes(o.status) &&
    !o.isArchived &&
    o.paymentStatus !== 'settled' &&
    o.is_settled !== true
  );

  const canArchive = selectedOrders.some(o => !o.isArchived);

  const canDelete = selectedOrders.some(o =>
    !['shipped', 'delivered', 'partial', 'returned', 'returned_agent', 'returned_warehouse', 'cancelled'].includes(o.status) &&
    !o.isArchived &&
    o.paymentStatus !== 'settled' &&
    o.is_settled !== true
  );

  const canReceiveToWarehouse = selectedOrders.some(o => (o.status === 'returned' || o.status === 'returned_agent') && !o.isArchived);
  const canConfirmReturn = selectedOrders.some(o => o.status === 'returned_warehouse' && !o.isArchived);

  const canRestore = selectedOrders.some(o => o.isArchived);
  const canDeletePermanent = selectedOrders.some(o => o.isArchived);

  const hasAnyBulkAction = canTransfer || canArchive || canDelete || canConfirmReturn || canReceiveToWarehouse || canRestore || canDeletePermanent;

  const handleExportExcel = () => {
    try {
      const ordersToExport = selectedOrders.length > 0 ? selectedOrders : filteredOrders;
      if (ordersToExport.length === 0) {
        setNotificationModal({ show: true, message: 'لا توجد طلبات للتصدير' });
        return;
      }
      const exportData = ordersToExport.map(order => {
        const itemsList = (order.items || []).map((item: any) => `${item.productName} (الكمية: ${item.quantity})`).join(' | ');
        const statusLabel = statusMap[order.status || 'pending']?.label || order.status;

        return {
          'رقم الطلب': order.id.slice(-6).toUpperCase(),
          'تاريخ الإضافة': order.addDate,
          'وقت الإضافة': order.addTime,
          'اسم العميل': order.bookingEmployeeName || order.employeeName || '---',
          'المحافظة': order.governorate,
          'المنطقة': order.region,
          'رقم الهاتف': order.customerPhone || order.phone,
          'المبلغ الكلي': order.totalAmount || order.price || 0,
          'اجرة التوصيل': order.deliveryCost || 0,
          'المنتجات': itemsList,
          'الحالة': statusLabel,
          'الموظف اللي حجز الطلب': order.bookingEmployeeName || order.employeeName || '---',
          'ملاحظات': order.notes
        };
      });

      const worksheet = XLSX.utils.json_to_sheet(exportData);
      worksheet['!dir'] = 'rtl';
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'الطلبات');
      XLSX.writeFile(workbook, 'Orders_Export.xlsx');
    } catch (error) {
      console.error("Error exporting to Excel:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء التصدير' });
    }
  };

  const handleExportZitaExcel = () => {
    try {
      const ordersToExport = selectedOrders.length > 0 ? selectedOrders : filteredOrders;
      if (ordersToExport.length === 0) {
        setNotificationModal({ show: true, message: 'لا توجد طلبات للتصدير' });
        return;
      }
      const exportData = ordersToExport.map(order => {
        const itemsList = (order.items || []).map((item: any) => `${item.productName}(${item.quantity || 1})`).join(' + ');
        const totalQuantity = (order.items || []).reduce((sum: number, item: any) => sum + (Number(item.quantity) || 1), 0);

        let formattedNotes = itemsList;
        if (order.notes) {
          formattedNotes += `\n\n*${order.notes}`;
        }

        let phone1 = order.customerPhone || order.phone || '';
        let phone2 = '';
        if (phone1.includes('-')) {
          const parts = phone1.split('-');
          phone1 = parts[0].trim();
          phone2 = parts[1].trim();
        } else if (phone1.includes('/')) {
          const parts = phone1.split('/');
          phone1 = parts[0].trim();
          phone2 = parts[1].trim();
        } else if (phone1.includes(',')) {
          const parts = phone1.split(',');
          phone1 = parts[0].trim();
          phone2 = parts[1].trim();
        }

        let zitaGov = (order.governorate || '').trim();
        if (zitaGov.includes('ميسان') || zitaGov.includes('العمارة')) zitaGov = 'ميسان';
        else if (zitaGov.includes('بابل') || zitaGov.includes('الحلة')) zitaGov = 'بابل';
        else if (zitaGov.includes('ذي قار') || zitaGov.includes('الناصرية')) zitaGov = 'الناصرية';
        else if (zitaGov.includes('واسط') || zitaGov.includes('الكوت')) zitaGov = 'واسط';
        else if (zitaGov.includes('المثنى') || zitaGov.includes('السماوة')) zitaGov = 'السماوة';
        else if (zitaGov.includes('القادسية') || zitaGov.includes('الديوانية')) zitaGov = 'الديوانية';
        else if (zitaGov.includes('نينوى') || zitaGov.includes('الموصل') || zitaGov.includes('موصل')) zitaGov = 'موصل';
        else if (zitaGov.includes('الأنبار') || zitaGov.includes('الرمادي') || zitaGov.includes('الانبار')) zitaGov = 'الانبار';
        else if (zitaGov.includes('ديالى') || zitaGov.includes('بعقوبة')) zitaGov = 'ديالى';
        else if (zitaGov.includes('صلاح الدين') || zitaGov.includes('تكريت')) zitaGov = 'صلاح الدين';
        else if (zitaGov.includes('أربيل') || zitaGov.includes('اربيل')) zitaGov = 'اربيل';
        // Fallback: if it still has parentheses, just take the first part
        if (zitaGov.includes('(')) {
          zitaGov = zitaGov.split('(')[0].trim();
        }

        return {
          'رقم الوصل': order.id.slice(-6).toUpperCase(),
          'اسم الزبون': order.bookingEmployeeName || order.employeeName || '',
          'هاتف الزبون': phone1,
          'هاتف الزبون2': phone2,
          'المحافظة': zitaGov,
          'المنطقة': order.region || '',
          'المبلغ الكلي': order.totalAmount || order.price || 0,
          'نوع البضاعة': '',
          'العدد': totalQuantity,
          'الملاحظات': formattedNotes
        };
      });

      const worksheet = XLSX.utils.json_to_sheet(exportData);
      worksheet['!dir'] = 'rtl';
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'زيطة');
      XLSX.writeFile(workbook, 'Zita_Orders_Export.xlsx');
    } catch (error) {
      console.error("Error exporting to Excel:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء التصدير' });
    }
  };

  const handleExportPrimeExcel = () => {
    try {
      const ordersToExport = selectedOrders.length > 0 ? selectedOrders : filteredOrders;
      if (ordersToExport.length === 0) {
        setNotificationModal({ show: true, message: 'لا توجد طلبات للتصدير' });
        return;
      }

      const PRIME_GOVS = [
        { name: 'بغداد', key: 'BGD' },
        { name: 'الناصرية ذي قار', key: 'NAS' },
        { name: 'ديالى', key: 'DYL' },
        { name: 'الكوت واسط', key: 'KOT' },
        { name: 'كربلاء', key: 'KRB' },
        { name: 'دهوك', key: 'DOH' },
        { name: 'بابل الحلة', key: 'BBL' },
        { name: 'النجف', key: 'NJF' },
        { name: 'البصرة', key: 'BAS' },
        { name: 'اربيل', key: 'ARB' },
        { name: 'كركوك', key: 'KRK' },
        { name: 'السليمانيه', key: 'SMH' },
        { name: 'صلاح الدين', key: 'SAH' },
        { name: 'الانبار', key: 'ANB' },
        { name: 'السماوة المثنى', key: 'SAM' },
        { name: 'موصل', key: 'MOS' },
        { name: 'الديوانية', key: 'DWN' },
        { name: 'العمارة ميسان', key: 'AMA' }
      ];

      const exportData = ordersToExport.map((order, index) => {
        const itemsList = (order.items || []).map((item: any) => `${item.productName}(${item.quantity || 1})`).join(' + ');
        const totalQuantity = (order.items || []).reduce((sum: number, item: any) => sum + (Number(item.quantity) || 1), 0);

        let formattedNotes = itemsList;
        if (order.notes) {
          formattedNotes += `\n\n*${order.notes}`;
        }

        let phone1 = order.customerPhone || order.phone || '';
        if (phone1.includes('-')) phone1 = phone1.split('-')[0].trim();
        else if (phone1.includes('/')) phone1 = phone1.split('/')[0].trim();
        else if (phone1.includes(',')) phone1 = phone1.split(',')[0].trim();

        let rawGov = (order.governorate || '').trim();
        let primeGov = rawGov;
        if (rawGov.includes('ميسان') || rawGov.includes('العمارة')) primeGov = 'العمارة ميسان';
        else if (rawGov.includes('بابل') || rawGov.includes('الحلة')) primeGov = 'بابل الحلة';
        else if (rawGov.includes('ذي قار') || rawGov.includes('الناصرية')) primeGov = 'الناصرية ذي قار';
        else if (rawGov.includes('واسط') || rawGov.includes('الكوت')) primeGov = 'الكوت واسط';
        else if (rawGov.includes('المثنى') || rawGov.includes('السماوة')) primeGov = 'السماوة المثنى';
        else if (rawGov.includes('القادسية') || rawGov.includes('الديوانية')) primeGov = 'الديوانية';
        else if (rawGov.includes('نينوى') || rawGov.includes('الموصل') || rawGov.includes('موصل')) primeGov = 'موصل';
        else if (rawGov.includes('الأنبار') || rawGov.includes('الرمادي') || rawGov.includes('الانبار')) primeGov = 'الانبار';
        else if (rawGov.includes('ديالى') || rawGov.includes('بعقوبة')) primeGov = 'ديالى';
        else if (rawGov.includes('صلاح الدين') || rawGov.includes('تكريت')) primeGov = 'صلاح الدين';
        else if (rawGov.includes('أربيل') || rawGov.includes('اربيل')) primeGov = 'اربيل';
        else if (rawGov.includes('كركوك')) primeGov = 'كركوك';
        else if (rawGov.includes('السليمانية') || rawGov.includes('السليمانيه')) primeGov = 'السليمانيه';
        else if (rawGov.includes('دهوك')) primeGov = 'دهوك';
        else if (rawGov.includes('كربلاء')) primeGov = 'كربلاء';
        else if (rawGov.includes('النجف')) primeGov = 'النجف';
        else if (rawGov.includes('البصرة') || rawGov.includes('البصره')) primeGov = 'البصرة';
        else if (rawGov.includes('بغداد')) primeGov = 'بغداد';

        const govObj = PRIME_GOVS.find(g => g.name === primeGov);
        const govKey = govObj ? govObj.key : primeGov;

        return {
          'ملاحظات': formattedNotes,
          'عدد القطع\nأجباري': totalQuantity,
          'يحتوي على ارجاع بضاعة؟': '',
          'هاتف المستلم\nأجباري 11 خانة': phone1,
          'تفاصيل العنوان\nأجباري': order.region || '',
          'شفرة المحافظة\nأجباري': govKey,
          'أسم المستلم': order.bookingEmployeeName || order.employeeName || '',
          'المبلغ عراقي\nكامل بالالاف .\nفي حال عدم توفره سيعتبر 0': order.totalAmount || order.price || 0,
          'رقم الوصل \nفي حال عدم وجود رقم وصل سيتم توليده من النظام': order.shipmentId || order.shipmentNumber || (order.id.length > 10 ? order.id.slice(-6).toUpperCase() : order.id),
          'كود الشحنة': '',
          'هاتف المستلم 2\n': order.customerPhone2 || order.phone2 || '',
          'نوع البضاعة': '.',
          'وصف البضاعة المسترجعة اوالمستبدلة': ''
        };
      });

      const worksheet = XLSX.utils.json_to_sheet(exportData);
      worksheet['!dir'] = 'rtl';
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'برايم');
      XLSX.writeFile(workbook, 'Prime_Orders_Export.xlsx');
    } catch (error) {
      console.error("Error exporting to Excel:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء التصدير' });
    }
  };

  const handleExportAlBarqExcel = () => {
    try {
      const ordersToExport = selectedOrders.length > 0 ? selectedOrders : filteredOrders;
      if (ordersToExport.length === 0) {
        setNotificationModal({ show: true, message: 'لا توجد طلبات للتصدير' });
        return;
      }

      const exportData = ordersToExport.map((order, index) => {
        const itemsList = (order.items || []).map((item: any) => `${item.productName}(${item.quantity || 1})`).join(' + ');

        let formattedNotes = itemsList;
        if (order.notes) {
          formattedNotes += `\n\n*${order.notes}`;
        }

        let phone1 = order.customerPhone || order.phone || '';
        if (phone1.includes('-')) phone1 = phone1.split('-')[0].trim();
        else if (phone1.includes('/')) phone1 = phone1.split('/')[0].trim();
        else if (phone1.includes(',')) phone1 = phone1.split(',')[0].trim();

        let rawGov = (order.governorate || '').trim();
        let barqGov = rawGov;

        if (rawGov.includes('الأنبار') || rawGov.includes('الرمادي') || rawGov.includes('الانبار')) barqGov = 'الأنبار';
        else if (rawGov.includes('بابل') || rawGov.includes('الحلة')) barqGov = 'بابل';
        else if (rawGov.includes('بغداد')) barqGov = 'بغداد';
        else if (rawGov.includes('البصرة') || rawGov.includes('البصره')) barqGov = 'البصرة';
        else if (rawGov.includes('ذي قار') || rawGov.includes('الناصرية')) barqGov = 'ذي قار';
        else if (rawGov.includes('القادسية') || rawGov.includes('الديوانية')) barqGov = 'القادسية';
        else if (rawGov.includes('ديالى') || rawGov.includes('بعقوبة')) barqGov = 'ديالى';
        else if (rawGov.includes('دهوك')) barqGov = 'دهوك';
        else if (rawGov.includes('أربيل') || rawGov.includes('اربيل')) barqGov = 'أربيل';
        else if (rawGov.includes('كربلاء')) barqGov = 'كربلاء';
        else if (rawGov.includes('كركوك')) barqGov = 'كركوك';
        else if (rawGov.includes('ميسان') || rawGov.includes('العمارة')) barqGov = 'ميسان';
        else if (rawGov.includes('المثنى') || rawGov.includes('السماوة')) barqGov = 'المثنى';
        else if (rawGov.includes('النجف')) barqGov = 'النجف';
        else if (rawGov.includes('نينوى') || rawGov.includes('الموصل') || rawGov.includes('موصل')) barqGov = 'نينوى';
        else if (rawGov.includes('صلاح الدين') || rawGov.includes('تكريت')) barqGov = 'صلاح الدين';
        else if (rawGov.includes('السليمانية') || rawGov.includes('السليمانيه')) barqGov = 'السليمانية';
        else if (rawGov.includes('واسط') || rawGov.includes('الكوت')) barqGov = 'واسط';

        return {
          'رقم الهاتف': phone1,
          'المحافظة': barqGov,
          'المنطقة': order.region || '',
          'العنوان': order.address || order.region || '',
          'المبلغ الكلي': order.totalAmount || order.price || 0,
          'الملاحظات': formattedNotes,
          'رقم الطلب': order.id.slice(-6).toUpperCase()
        };
      });

      const worksheet = XLSX.utils.json_to_sheet(exportData);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'البرق');
      XLSX.writeFile(workbook, 'AlBarq_Orders_Export.xlsx');
    } catch (error) {
      console.error("Error exporting to Excel:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء التصدير' });
    }
  };

  const handleExportAlLaithExcel = () => {
    try {
      const ordersToExport = selectedOrders.length > 0 ? selectedOrders : filteredOrders;
      if (ordersToExport.length === 0) {
        setNotificationModal({ show: true, message: 'لا توجد طلبات للتصدير' });
        return;
      }

      const mapToLaythGov = (rawGov: string) => {
        const g = (rawGov || '').trim();
        if (g.includes('بغداد')) return 'بغداد مركز';
        if (g.includes('ذي قار') || g.includes('ناصرية') || g.includes('ناصريه')) return 'ناصريه';
        if (g.includes('نجف')) return 'نجف';
        if (g.includes('واسط') || g.includes('كوت')) return 'واسط';
        if (g.includes('قادسية') || g.includes('قادسيه') || g.includes('ديوانية') || g.includes('ديوانيه')) return 'ديوانيه';
        if (g.includes('بابل') || g.includes('حلة') || g.includes('حله')) return 'بابل';
        if (g.includes('كربلاء')) return 'كربلاء';
        if (g.includes('ميسان') || g.includes('عمارة') || g.includes('عماره')) return 'ميسان';
        if (g.includes('أنبار') || g.includes('انبار') || g.includes('رمادي') || g.includes('فلوجة') || g.includes('فلوجه')) return 'الانبار';
        if (g.includes('نينوى') || g.includes('موصل')) return 'موصل';
        if (g.includes('دهوك')) return 'دهوك';
        if (g.includes('ديالى') || g.includes('بعقوبة') || g.includes('بعقوبه')) return 'ديالى';
        if (g.includes('كركوك')) return 'كركوك';
        if (g.includes('أربيل') || g.includes('اربيل')) return 'اربيل';
        if (g.includes('صلاح الدين') || g.includes('تكريت') || g.includes('سامراء')) return 'صلاح الدين';
        if (g.includes('سليمانية') || g.includes('سليمانيه')) return 'سليمانيه';
        if (g.includes('بصرة') || g.includes('بصره')) return 'بصره';
        if (g.includes('مثنى') || g.includes('المثنى') || g.includes('سماوة') || g.includes('سماوه')) return 'سماوه';
        return g;
      };

      const exportData = ordersToExport.map((order, index) => {
        const itemsList = (order.items || []).map((item: any) => `${item.productName}(${item.quantity || 1})`).join(' + ');
        const totalQuantity = (order.items || []).reduce((sum: number, item: any) => sum + (Number(item.quantity) || 1), 0);

        let formattedNotes = itemsList;
        if (order.notes) {
          formattedNotes += `\n\n*${order.notes}`;
        }

        let phone1 = order.customerPhone || order.phone || '';
        let phone2 = order.customerPhone2 || order.phone2 || '';
        if (phone1.includes('-')) {
          const parts = phone1.split('-');
          phone1 = parts[0].trim();
          if (!phone2 && parts[1]) phone2 = parts[1].trim();
        } else if (phone1.includes('/')) {
          const parts = phone1.split('/');
          phone1 = parts[0].trim();
          if (!phone2 && parts[1]) phone2 = parts[1].trim();
        } else if (phone1.includes(',')) {
          const parts = phone1.split(',');
          phone1 = parts[0].trim();
          if (!phone2 && parts[1]) phone2 = parts[1].trim();
        }

        const laythGov = mapToLaythGov(order.governorate);
        const orderReceiptNumber = order.orderNumber || order.albarqReceiptNumber || order.shipmentId || (order.id.length > 10 ? order.id.slice(-6).toUpperCase() : order.id);
        const customerName = order.bookingEmployeeName || order.employeeName || '';

        return {
          'رقم الوصل': orderReceiptNumber,
          'اسم الزبون': customerName,
          'هاتف الزبون': phone1,
          'هاتف الزبون2': phone2,
          'المحافظة': laythGov,
          'المنطقة': order.region || '',
          'المبلغ الكلي': order.totalAmount || order.price || 0,
          'نوع البضاعة': itemsList,
          'العدد': totalQuantity,
          'الملاحظات': formattedNotes
        };
      });

      const worksheet = XLSX.utils.json_to_sheet(exportData);
      worksheet['!dir'] = 'rtl';
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'شركة الليث');
      XLSX.writeFile(workbook, 'AlLaith_Orders_Export.xlsx');
    } catch (error) {
      console.error("Error exporting to Excel:", error);
      setNotificationModal({ show: true, message: 'حدث خطأ أثناء التصدير' });
    }
  };

  const getOrderWaybillStoreName = (order: any): string => {
    if (printStoreNameMode === 'custom' && customPrintStoreName.trim()) {
      return customPrintStoreName.trim();
    }

    // 1. Direct field on order if present
    if (order.storeName && typeof order.storeName === 'string') return order.storeName;
    if (order.pageName && typeof order.pageName === 'string') return order.pageName;
    if (order.store && typeof order.store === 'string') return order.store;
    if (order.page && typeof order.page === 'string') return order.page;

    // 2. Resolve via items -> product -> category -> pagesDb
    if (order.items && Array.isArray(order.items) && order.items.length > 0) {
      for (const item of order.items) {
        const prod = products.find((p: any) => p.id === item.productId || p.id === item.id);
        if (prod) {
          if (prod.pageId) {
            const pg = pagesDb.find((p: any) => p.id === prod.pageId);
            if (pg?.name) return pg.name;
          }
          if (prod.pageStore) {
            const pg = pagesDb.find((p: any) => p.id === prod.pageStore || p.name === prod.pageStore);
            if (pg?.name) return pg.name;
            return prod.pageStore;
          }
          if (prod.categoryId) {
            const cat = categoriesDb.find((c: any) => c.id === prod.categoryId);
            if (cat?.pageId) {
              const pg = pagesDb.find((p: any) => p.id === cat.pageId);
              if (pg?.name) return pg.name;
            }
          }
        }
      }
    }

    // 3. Fallbacks based on landing page or order source / bookingEmployeeName
    if (order.bookingEmployeeName && typeof order.bookingEmployeeName === 'string' && order.bookingEmployeeName.includes('عباية')) {
      return 'دار الحشمة الملكية';
    }
    if (order.source && typeof order.source === 'string' && !order.source.includes('Landing Page Webhook') && !order.source.includes('Legacy')) {
      return order.source;
    }
    if (order.employeeName && typeof order.employeeName === 'string' && !order.employeeName.includes('webhook') && !order.employeeName.includes('رابط خارجي') && !order.employeeName.includes('صفحة الهبوط')) {
      return order.employeeName;
    }

    // 4. Default fallback
    return customPrintStoreName.trim() || (pagesDb.length > 0 ? pagesDb[0].name : 'متجرنا');
  };

  const buildLabelsHtml = (
    ordersToPrint: any[],
    size = '100x150',
    includeDeliveryCost = false
  ) => {
    const printContent = `
      <html dir="rtl" lang="ar">
      <head>
        <title>طباعة وصولات</title>
        <style>
          @import url('https://fonts.googleapis.com/css2?family=Cairo:wght@600;700;800;900&family=Montserrat:wght@800;900&display=swap');
          @page { size: ${size === '100x150' ? '100mm 150mm' : size === '80x120' ? '80mm 120mm' : '100mm 100mm'}; margin: 0; }
          * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          body { 
            font-family: 'Cairo', sans-serif; 
            margin: 0; 
            padding: 0; 
            background: #fff;
            color: #000;
            display: flex;
            flex-direction: column;
            align-items: center;
          }
          .receipt { 
            width: 100mm; 
            height: ${size === '100x150' ? '148mm' : size === '80x120' ? '118mm' : '94mm'};
            page-break-after: always; 
            padding: ${size === '100x100' ? '2mm 3.5mm 5mm 3.5mm' : '5mm'}; 
            box-sizing: border-box;
            display: flex;
            flex-direction: column;
            background-color: #fff;
            overflow: hidden;
            position: relative;
            ${size === '80x120' ? 'zoom: 0.8;' : ''}
          }
          .receipt:last-child { page-break-after: auto; }

          /* Default Layout Adjustments */
          ${size === '100x100' ? `
            .receipt {
              height: 96mm !important;
              max-height: 96mm !important;
              padding: 2mm 3.5mm 4mm 3.5mm !important;
              box-sizing: border-box !important;
            }
            .top-banner-row { 
              min-height: 34px !important; 
              margin-bottom: 2px !important; 
            }
            .top-banner-black { 
              width: 90px !important; 
              font-size: 9pt !important; 
            }
            .store-info-row { 
              margin-top: 2px !important; 
              margin-bottom: 2px !important; 
            }
            .store-info-row > div:first-child { 
              font-size: 9.5pt !important; 
            }
            .store-info-row .qr-code { 
              width: 24px !important; 
              height: 24px !important; 
            }
            .middle-box { 
              min-height: 118px !important; 
              margin-top: 2px !important; 
              margin-bottom: 3px !important; 
            }
            .middle-box-left { 
              padding: 3px 6px 6px 6px !important; 
            }
            .middle-box-left > div:first-child { 
              margin-bottom: 2px !important; 
            }
            .middle-box-left table { 
              border-spacing: 0 1px !important; 
            }
            .middle-box-left table td { 
              padding: 1px 0 !important; 
              font-size: 7.8pt !important; 
            }
            .middle-box-right { 
              padding: 4px !important; 
            }
            .middle-box-right .qr-code { 
              width: 52px !important; 
              height: 52px !important; 
            }
            .middle-box-right div {
              margin-top: 2px !important;
              font-size: 7.5pt !important;
            }
            .notes-box { 
              height: 46px !important;
              min-height: 46px !important; 
              max-height: 46px !important; 
              overflow: hidden !important;
              margin-top: 2px !important; 
              margin-bottom: 3px !important; 
            }
            .notes-box > div:first-child {
              width: 70px !important;
              font-size: 9pt !important;
              font-weight: 900 !important;
              flex-shrink: 0 !important;
            }
            .notes-box > div:last-child {
              flex: 1 !important;
              min-width: 0 !important;
              padding: 2px 6px !important;
              overflow: hidden !important;
              display: -webkit-box !important;
              -webkit-line-clamp: 3 !important;
              -webkit-box-orient: vertical !important;
              word-break: break-word !important;
            }
            .bottom-barcode-row { 
              margin-top: auto !important; 
              padding-top: 2px !important; 
              margin-bottom: 4mm !important; 
              align-items: center !important;
            }
            .bottom-barcode-row svg.linear-barcode { 
              width: 125px !important; 
              height: 35px !important; 
            }
            .bottom-barcode-row > div:nth-child(2) {
              font-size: 13pt !important;
              font-weight: 900 !important;
              border: 1.5px solid #000 !important;
              border-radius: 4px !important;
              padding: 1px 8px !important;
              line-height: 1.1 !important;
              min-width: 28px !important;
              text-align: center !important;
            }
            .bottom-barcode-row > div:last-child > div:first-child {
              font-size: 7.2pt !important;
              line-height: 1.15 !important;
            }
            .bottom-barcode-row > div:last-child svg {
              width: 18px !important;
              height: 18px !important;
            }
            .bottom-barcode-row > div:last-child > div:nth-child(2) {
              height: 18px !important;
            }` : ''}
        </style>
        <script src="https://cdn.jsdelivr.net/npm/qrious@4.0.2/dist/qrious.min.js"></script>
        <script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script>
      </head>
      <body>
        ${ordersToPrint.map((order, index) => {
      const totalQuantity = (order.items || []).reduce((sum: number, item: any) => sum + (Number(item.quantity) || 1), 0);
      const productNames = (order.items || []).map((item: any) => `${item.productName}(${item.quantity || 1})`).join(' + ');
      const orderStoreName = getOrderWaybillStoreName(order);
      let dateObj = new Date();
      if (order.date) {
        dateObj = order.date.toDate ? order.date.toDate() : (order.date.seconds ? new Date(order.date.seconds * 1000) : new Date(order.date));
      }
      const formattedDate = `${dateObj.getDate().toString().padStart(2, '0')}-${(dateObj.getMonth() + 1).toString().padStart(2, '0')}-${dateObj.getFullYear()}`;
      const formattedTime = dateObj.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
      const orderId = order.orderNumber || order.id.slice(-10).toUpperCase();
      const finalReceiptNumber = order.receiptNumber || orderId;

      let phone1 = (order.customerPhone || order.phone || order.phoneNumber || order.customer_phone || '').toString().trim();
      let phone2 = (order.customerPhone2 || order.phone2 || order.secondaryPhone || order.customer_phone2 || order.altPhone || '').toString().trim();
      if (!phone2 && phone1) {
        if (phone1.includes('-')) {
          const parts = phone1.split('-');
          phone1 = parts[0].trim();
          if (parts[1]) phone2 = parts.slice(1).join('-').trim();
        } else if (phone1.includes('/')) {
          const parts = phone1.split('/');
          phone1 = parts[0].trim();
          if (parts[1]) phone2 = parts.slice(1).join('/').trim();
        } else if (phone1.includes(',')) {
          const parts = phone1.split(',');
          phone1 = parts[0].trim();
          if (parts[1]) phone2 = parts.slice(1).join(',').trim();
        } else if (phone1.includes('\n')) {
          const parts = phone1.split('\n');
          phone1 = parts[0].trim();
          if (parts[1]) phone2 = parts.slice(1).join(' ').trim();
        } else {
          const matches = phone1.match(/07\d{8,9}/g);
          if (matches && matches.length >= 2) {
            phone1 = matches[0];
            phone2 = matches[1];
          }
        }
      }
      if (phone2 === phone1) {
        phone2 = '';
      }

      let phoneStr = phone1;
      let waPhone = phoneStr.replace(/\D/g, '');
      if (waPhone.startsWith('07')) {
        waPhone = '964' + waPhone.substring(1);
      }

      const priceVal = (order.totalAmount || order.price || 0) + (includeDeliveryCost ? (order.deliveryCost || 0) : 0);
      const is100x100 = size === '100x100';

      const notesContent = [productNames, order.notes ? `ملاحظة: ${order.notes}` : ''].filter(Boolean).join(' | ');
      const notesLen = notesContent.length;
      let notesFontSize = '10pt';
      let notesLineHeight = '1.25';
      if (is100x100) {
        if (notesLen > 140) {
          notesFontSize = '7.5pt';
          notesLineHeight = '1.15';
        } else if (notesLen > 90) {
          notesFontSize = '8.5pt';
          notesLineHeight = '1.2';
        } else if (notesLen > 50) {
          notesFontSize = '9.5pt';
          notesLineHeight = '1.2';
        } else {
          notesFontSize = '10.5pt';
          notesLineHeight = '1.25';
        }
      }

      return `
            <div class="receipt">
              <!-- Top Date Row -->
              <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: ${is100x100 ? '2px' : '8px'};">
                <div style="font-size: ${is100x100 ? '9.5pt' : '11pt'}; font-weight: 900; display: flex; align-items: center; gap: 5px;">
                  شركة الوساطة للتوصيل السريع <span style="font-size: ${is100x100 ? '10pt' : '12pt'};">🛍️</span>
                </div>
                <div style="font-size: ${is100x100 ? '8pt' : '9pt'}; font-weight: bold; direction: rtl; display: flex; flex-direction: column; align-items: flex-end; line-height: 1.1;">
                  <div>تاريخ انشاء الشحنة <span style="font-weight: 900; margin-right: 5px; direction: ltr; display: inline-block;">${formattedDate}</span></div>
                  <div style="font-weight: 900; direction: ltr; color: #555; font-size: ${is100x100 ? '7.5pt' : '8pt'}; margin-top: 1px;">${formattedTime}</div>
                </div>
              </div>

              <!-- Row 1: Top Banner Arrow -->
              <div class="top-banner-row" style="display: flex; border: 1px solid #000; min-height: ${is100x100 ? '34px' : '55px'}; position: relative; align-items: stretch; margin-bottom: ${is100x100 ? '2px' : '0'};">
                <div class="top-banner-black" style="width: ${is100x100 ? '90px' : '140px'}; background: #000; color: #fff; display: flex; align-items: center; justify-content: center; font-size: ${is100x100 ? '9pt' : '11pt'}; font-weight: bold; clip-path: polygon(${is100x100 ? '16px' : '25px'} 0, 100% 0, 100% 100%, ${is100x100 ? '16px' : '25px'} 100%, 0 50%); margin-left: -1px;">
                  من المركز
                </div>
                <div style="flex: 1; display: flex; flex-direction: column; justify-content: center; align-items: center; padding: ${is100x100 ? '2px 4px' : '4px 5px'};">
                  <div style="font-size: ${is100x100 ? '9.5pt' : '11pt'}; font-weight: bold; line-height: 1.1; text-align: center;">الى <span style="font-size: ${is100x100 ? '12pt' : '14pt'}; font-weight: 900;">${order.governorate || ''}</span></div>
                  <div style="font-size: ${is100x100 ? '7.8pt' : '9pt'}; font-weight: bold; line-height: 1.1; text-align: center; margin-top: 1px;">${order.region || ''}</div>
                </div>
              </div>

              <!-- Row 2: Store Info -->
              <div class="store-info-row" style="display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: ${is100x100 ? '2px' : '10px'}; margin-bottom: ${is100x100 ? '2px' : '0'};">
                <div style="flex: 1; min-width: 0; font-size: ${is100x100 ? '9.5pt' : '11pt'}; font-weight: bold; text-align: right; line-height: 1.25;">
                  اسم المتجر: <span style="font-weight: 900;">${orderStoreName}</span>
                </div>
                <div style="flex-shrink: 0; text-align: center;">
                  <canvas class="qr-code" data-value="${orderId}" style="width: ${is100x100 ? '24px' : '32px'}; height: ${is100x100 ? '24px' : '32px'};"></canvas>
                  <div style="font-size: 6pt; color: #666; font-weight: bold;">رقم الوصل</div>
                  <div style="font-weight: bold; font-size: ${is100x100 ? '7.5pt' : '8pt'};">${orderId}</div>
                </div>
              </div>

              <!-- Row 3: Middle Box -->
              <div class="middle-box" style="border: 1px solid #000; display: flex; margin-top: ${is100x100 ? '2px' : '10px'}; min-height: ${is100x100 ? (phone2 ? '128px' : '118px') : '205px'}; box-sizing: border-box; margin-bottom: ${is100x100 ? '3px' : '0'};">
                <div class="middle-box-left" style="width: ${is100x100 ? '70%' : '69%'}; padding: ${is100x100 ? '3px 6px 6px 6px' : '10px'}; box-sizing: border-box; position: relative; display: flex; flex-direction: column;">
                   <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: ${is100x100 ? '2px' : '12px'};">
                      <div style="font-weight: 900; font-size: ${is100x100 ? '9pt' : '10.5pt'}; display: flex; align-items: center; gap: 4px; white-space: nowrap;">
                         معلومات الزبون <span style="font-size: ${is100x100 ? '10pt' : '12pt'};">👤</span>
                      </div>
                      <div style="background: #000; color: #fff; padding: ${is100x100 ? '2px 8px' : '4px 15px 4px 5px'}; font-weight: bold; font-size: ${is100x100 ? '9pt' : '10pt'}; clip-path: polygon(0 0, 100% 0, 85% 50%, 100% 100%, 0 100%); width: ${is100x100 ? '90px' : '110px'}; text-align: center; margin-left: ${is100x100 ? '-6px' : '-10px'};">
                         ${new Intl.NumberFormat('en-US').format(priceVal)} د.ع
                      </div>
                   </div>
                   
                   <table style="width: 100%; font-size: ${is100x100 ? '8.5pt' : '9pt'}; font-weight: bold; border-collapse: separate; border-spacing: ${is100x100 ? '0 2px' : '0 5px'};">
                      <tr>
                        <td style="color: #000; width: ${is100x100 ? '68px' : '68px'}; text-align: right; padding: ${is100x100 ? '1px 0' : '0'}; white-space: nowrap;">اسم الزبون:</td>
                        <td style="text-align: right; font-size: ${is100x100 ? '9.5pt' : '11pt'}; padding: ${is100x100 ? '1px 0' : '0'}; font-weight: 800;">${order.customerName || order.customer_name || order.bookingEmployeeName || order.employeeName || ''}</td>
                      </tr>
                      <tr>
                        <td style="color: #000; width: ${is100x100 ? '68px' : '68px'}; text-align: right; padding: ${is100x100 ? '1px 0' : '0'}; white-space: nowrap;">هاتف الزبون:</td>
                        <td style="text-align: right; direction: ltr; font-size: ${is100x100 ? '9.5pt' : '11.5pt'}; padding: ${is100x100 ? '1px 0' : '0'}; font-weight: 900; letter-spacing: 0.3px;">${phone1 || ''}</td>
                      </tr>
                      ${phone2 ? `
                      <tr>
                        <td style="color: #000; width: ${is100x100 ? '68px' : '68px'}; text-align: right; padding: ${is100x100 ? '1px 0' : '0'}; white-space: nowrap;">هاتف احتياطي:</td>
                        <td style="text-align: right; direction: ltr; font-size: ${is100x100 ? '9.5pt' : '11pt'}; padding: ${is100x100 ? '1px 0' : '0'}; font-weight: 900; letter-spacing: 0.3px;">${phone2}</td>
                      </tr>` : ''}
                      ${size === '100x100' ? `
                      <tr>
                        <td style="color: #000; width: 68px; text-align: right; padding: 1px 0; white-space: nowrap;">العنوان:</td>
                        <td style="text-align: right; font-size: 9pt; padding: 1px 0; font-weight: 800;">${order.governorate || ''} / ${order.region || ''}</td>
                      </tr>
                      ` : `
                      <tr><td style="color: #000; text-align: right; white-space: nowrap;">المحافظة:</td><td style="text-align: right; font-size: 11pt; font-weight: 800;">${order.governorate || ''}</td></tr>
                      <tr><td style="color: #000; text-align: right; white-space: nowrap;">المنطقة:</td><td style="text-align: right; font-size: 11pt; font-weight: 800;">${order.region || ''}</td></tr>
                      `}
                      <tr>
                        <td style="color: #000; width: ${is100x100 ? '68px' : '68px'}; text-align: right; padding: ${is100x100 ? '1px 0' : '0'}; white-space: nowrap;">العدد:</td>
                        <td style="text-align: right; font-size: ${is100x100 ? '9.5pt' : '10.5pt'}; padding: ${is100x100 ? '1px 0' : '0'}; font-weight: 900;">${totalQuantity}</td>
                      </tr>
                   </table>
                </div>
                <div class="middle-box-right" style="width: ${is100x100 ? '30%' : '31%'}; border-right: 1px solid #000; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: ${is100x100 ? '4px' : '10px'}; box-sizing: border-box;">
                   <canvas class="qr-code" data-value="${orderId}" style="width: ${is100x100 ? '52px' : '80px'}; height: ${is100x100 ? '52px' : '80px'};"></canvas>
                   <div style="font-size: ${is100x100 ? '6pt' : '7pt'}; margin-top: ${is100x100 ? '2px' : '10px'}; color: #666; font-weight: bold;">رقم الوصل</div>
                   <div style="font-weight: bold; font-size: ${is100x100 ? '8pt' : '10pt'};">${orderId}</div>
                </div>
              </div>

              <!-- Row 3.5: Notes Box -->
              <div class="notes-box" style="border: 1px solid #000; display: flex; margin-top: ${is100x100 ? '2px' : '10px'}; height: ${is100x100 ? '46px' : 'auto'}; min-height: ${is100x100 ? '46px' : '40px'}; max-height: ${is100x100 ? '46px' : 'none'}; box-sizing: border-box; align-items: stretch; margin-bottom: ${is100x100 ? '3px' : '0'}; overflow: hidden;">
                <div style="width: ${is100x100 ? '70px' : '80px'}; flex-shrink: 0; background: #000; color: #fff; display: flex; align-items: center; justify-content: center; font-size: ${is100x100 ? '9pt' : '10pt'}; font-weight: 900; margin-right: -1px;">
                  الملاحظات
                </div>
                <div style="flex: 1; min-width: 0; padding: ${is100x100 ? '2px 6px' : '5px 10px'}; font-size: ${is100x100 ? notesFontSize : '12.5pt'}; line-height: ${is100x100 ? notesLineHeight : '1.3'}; font-weight: 800; display: -webkit-box; -webkit-line-clamp: ${is100x100 ? '3' : '3'}; -webkit-box-orient: vertical; overflow: hidden; text-align: right; word-break: break-word; align-self: center;">
                  ${notesContent}
                </div>
              </div>

              <!-- Row 4: Bottom Barcode -->
              <div class="bottom-barcode-row" style="display: flex; justify-content: space-between; align-items: center; margin-top: ${is100x100 ? 'auto' : 'auto'}; margin-bottom: ${is100x100 ? '4mm' : '0'}; padding-top: ${is100x100 ? '2px' : '5px'};">
                <div style="text-align: center;">
                  <svg class="linear-barcode" data-value="${orderId}" style="width: ${is100x100 ? '125px' : '130px'}; height: ${is100x100 ? '35px' : '45px'};"></svg>
                </div>
                <div style="font-weight: 900; font-size: ${is100x100 ? '13pt' : '14pt'}; border: 1.5px solid #000; border-radius: 4px; padding: 1px 8px; line-height: 1.1; min-width: 28px; text-align: center;">${index + 1}</div>
                <div style="display: flex; align-items: center; gap: ${is100x100 ? '6px' : '8px'};">
                  <div style="text-align: right; font-weight: bold; font-size: ${is100x100 ? '7.2pt' : '8pt'}; line-height: 1.15;">قابل للكسر<br>تعامل بعناية</div>
                  <div style="width: 2px; height: ${is100x100 ? '18px' : '25px'}; background-color: #000;"></div>
                  <svg width="${is100x100 ? '18' : '24'}" height="${is100x100 ? '18' : '24'}" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M8 22h8"></path>
                    <path d="M12 15v7"></path>
                    <path d="M8 3h8"></path>
                    <path d="M8 3v4c0 3 4 8 4 8s4-5 4-8V3"></path>
                    <path d="M11 3l-1 3 2 1-1 2"></path>
                  </svg>
                </div>
              </div>
            </div>
          `;
    }).join('')}
        <script>
          // Render Default QR Codes
          document.querySelectorAll('.qr-code').forEach(canvas => {
            new QRious({
              element: canvas,
              value: canvas.getAttribute('data-value'),
              size: 250,
              level: 'H'
            });
          });
          // Render Phone QR Codes
          document.querySelectorAll('.phone-qr').forEach(canvas => {
            const val = canvas.getAttribute('data-value');
            if (val && val.trim() !== '') {
              new QRious({
                element: canvas,
                value: val,
                size: 150,
                level: 'L'
              });
            }
          });
          // Render Linear Barcodes
          const isCompact = ${size === '100x100' ? 'true' : 'false'};
          document.querySelectorAll('.linear-barcode').forEach(svg => {
            JsBarcode(svg, svg.getAttribute('data-value'), {
              format: "CODE128",
              displayValue: true,
              fontSize: isCompact ? 10 : 14,
              textMargin: isCompact ? 1 : 2,
              margin: 0,
              width: isCompact ? 1.5 : 2,
              height: isCompact ? 20 : 40
            });
          });

          setTimeout(() => {
            window.print();
            window.close();
          }, 1000);
        </script>
      </body>
      </html>
    `;
    return printContent;
  };

  const handlePrintLabels = (size = '100x150', includeDeliveryCost = false, specificOrders?: any[]) => {
    const ordersToPrint = specificOrders && specificOrders.length > 0
      ? specificOrders
      : (selectedOrders.length > 0 ? selectedOrders : filteredOrders);

    if (ordersToPrint.length === 0) {
      setNotificationModal({ show: true, message: 'لا يوجد طلبات للطباعة' });
      return;
    }

    const printContent = buildLabelsHtml(ordersToPrint, size, includeDeliveryCost);

    const printWin = window.open('', '_blank');
    if (printWin) {
      printWin.document.write(printContent);
      printWin.document.close();
      printWin.focus();
    }
  };

  const openBatchPdfModal = () => {
    const prods = statsData.batchPdfGroups || [];
    if (prods.length === 0) {
      setNotificationModal({ show: true, message: 'لا توجد أصناف في الطلبات المعروضة حالياً لتصديرها.' });
      return;
    }
    const keys = prods.map((p: any, i: number) => p.id || p.name || String(i));
    const namesMap: Record<string, string> = {};
    prods.forEach((p: any, i: number) => {
      const k = p.id || p.name || String(i);
      namesMap[k] = p.name;
    });
    setBatchPdfSelectedKeys(keys);
    setBatchPdfCustomNames(namesMap);
    setShowBatchPdfModal(true);
  };

  const handleRunBatchPdfExport = async () => {
    const prods = statsData.batchPdfGroups || [];
    const selectedProds = prods.filter((p: any, i: number) =>
      batchPdfSelectedKeys.includes(p.id || p.name || String(i))
    );

    if (selectedProds.length === 0) {
      setNotificationModal({ show: true, message: 'يرجى تحديد صنف واحد على الأقل لتنزيل ملفات PDF.' });
      return;
    }

    const companyLabel = 'الوساطة';
    const priceLabel = batchPdfConfig.includeDeliveryCost ? 'إجمالي' : 'صافي';
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const totalEstimatedOrders = selectedProds.reduce((s: number, p: any) => s + (p.orderCount || 0), 0);
    const folderName = `وصولات ${todayStr} - ${companyLabel} ${batchPdfConfig.size} (${selectedProds.length} أصناف - ${totalEstimatedOrders} طلب)`;

    // Must request directory handle immediately inside user click gesture (Chrome/Edge requirement)
    let openDirHandle: any = null;
    if (batchPdfConfig.downloadMode === 'folder') {
      try {
        openDirHandle = await openDatedSubDirectory(folderName);
      } catch (dirErr: any) {
        if (dirErr?.name === 'AbortError') {
          return; // User cancelled folder picker
        }
        console.warn('Directory picker unavailable, falling back to direct downloads:', dirErr);
      }
    }

    // Pre-open browser tabs synchronously inside the click gesture so HTTPS popup blockers allow opening directly
    const preOpenedTabs: (Window | null)[] = [];
    if (batchPdfConfig.downloadMode === 'direct') {
      // Revoke any previous direct PDF URLs
      readyDirectPdfs.forEach((f) => {
        try { URL.revokeObjectURL(f.url); } catch (_) {}
      });
      setReadyDirectPdfs([]);

      for (let i = 0; i < selectedProds.length; i++) {
        try {
          const w = window.open('', '_blank');
          if (w && !w.closed) {
            w.document.open();
            w.document.write(
              `<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>جاري تجهيز الوصل...</title><style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#e2e8f0;font-family:Tahoma,Arial,sans-serif;font-size:18px;}</style></head><body>⏳ جاري تجهيز ملف PDF (${i + 1} من ${selectedProds.length})...</body></html>`
            );
            w.document.close();
          }
          preOpenedTabs.push(w);
        } catch (_) {
          preOpenedTabs.push(null);
        }
      }
    }

    setBatchPdfProgress({
      active: true,
      currentFile: 0,
      totalFiles: selectedProds.length,
      currentProductName: '',
      currentLabel: 0,
      totalLabels: 0
    });

    try {
      const pdfFiles: { fileName: string; blob: Blob }[] = [];
      const directOpenedList: { fileName: string; url: string; blob: Blob; opened: boolean }[] = [];
      const exportedOrderIds = new Set<string>();
      let totalExportedOrders = 0;

      for (let idx = 0; idx < selectedProds.length; idx++) {
        const prod: any = selectedProds[idx];
        const prodKey = prod.id || prod.name || String(idx);
        const prodDisplayName = (batchPdfCustomNames[prodKey] || prod.name || `منتج-${idx + 1}`).trim();
        const orderIdSet = new Set(prod.orderIds || []);
        const prodOrders = filteredOrders.filter((o: any) => orderIdSet.has(o.id) && !exportedOrderIds.has(o.id));

        if (prodOrders.length === 0) continue;
        prodOrders.forEach((o: any) => exportedOrderIds.add(o.id));

        setBatchPdfProgress({
          active: true,
          currentFile: idx + 1,
          totalFiles: selectedProds.length,
          currentProductName: prodDisplayName,
          currentLabel: 0,
          totalLabels: prodOrders.length
        });

        const labelPayloads: LabelOrderPayload[] = prodOrders.map((order: any, orderIdx: number) => {
          const totalQuantity = (order.items || []).reduce((sum: number, item: any) => sum + (Number(item.quantity) || 1), 0);
          const productNames = (order.items || []).map((item: any) => `${item.productName}(${item.quantity || 1})`).join(' + ');
          const storeName = getOrderWaybillStoreName(order);
          let dateObj = new Date();
          if (order.date) {
            dateObj = order.date.toDate ? order.date.toDate() : (order.date.seconds ? new Date(order.date.seconds * 1000) : new Date(order.date));
          }
          const formattedDate = `${dateObj.getDate().toString().padStart(2, '0')}-${(dateObj.getMonth() + 1).toString().padStart(2, '0')}-${dateObj.getFullYear()}`;
          const formattedTime = dateObj.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
          const orderId = order.orderNumber || String(order.id || '').slice(-10).toUpperCase();
          const finalReceiptNumber = order.receiptNumber || orderId;

          let phone1 = (order.customerPhone || order.phone || order.phoneNumber || order.customer_phone || '').toString().trim();
          let phone2 = (order.customerPhone2 || order.phone2 || order.secondaryPhone || order.customer_phone2 || order.altPhone || '').toString().trim();
          if (phone2 === phone1) phone2 = '';
          const priceVal = (order.totalAmount || order.price || 0) + (batchPdfConfig.includeDeliveryCost ? (order.deliveryCost || 0) : 0);

          return {
            index: orderIdx,
            orderId,
            finalReceiptNumber,
            storeName,
            customerName: order.customerName || order.customer_name || order.bookingEmployeeName || order.employeeName || '',
            phone1,
            phone2,
            governorate: order.governorate || '',
            region: order.region || '',
            addressDetails: order.addressDetails || '',
            priceVal,
            totalQuantity,
            productNames,
            notes: order.notes || '',
            formattedDate,
            formattedTime
          };
        });

        const pdfFileName = `${prodDisplayName} - ${prodOrders.length} طلب (${prod.quantity || prodOrders.length} قطعة) - ${companyLabel} ${batchPdfConfig.size} (${priceLabel}) - ${todayStr}.pdf`;

        const blob = await generateFastLabelsPdfBlob({
          orders: labelPayloads,
          size: batchPdfConfig.size,
          template: batchPdfConfig.template,
          onProgress: (current, total) => {
            setBatchPdfProgress((prev) => ({
              ...prev,
              currentLabel: current,
              totalLabels: total
            }));
          }
        });

        if (openDirHandle) {
          await writeBlobToDirectory(openDirHandle, pdfFileName, blob);
        } else if (batchPdfConfig.downloadMode === 'direct') {
          const preWin = preOpenedTabs[idx] || null;
          const res = openPdfBlobInBrowser(blob, pdfFileName, preWin);
          directOpenedList.push({ fileName: pdfFileName, url: res.url, blob, opened: res.opened });
        } else if (batchPdfConfig.downloadMode === 'folder') {
          triggerBlobDownload(blob, pdfFileName);
          if (idx < selectedProds.length - 1) await new Promise((r) => setTimeout(r, 350));
        }

        pdfFiles.push({ fileName: pdfFileName, blob });
        totalExportedOrders += prodOrders.length;
      }

      // Close any unused pre-opened tabs (e.g. if a selected product had 0 matching orders)
      if (batchPdfConfig.downloadMode === 'direct') {
        preOpenedTabs.forEach((w, i) => {
          if (w && !w.closed && i >= directOpenedList.length) {
            try { w.close(); } catch (_) {}
          }
        });
      }

      if (pdfFiles.length === 0) {
        setNotificationModal({ show: true, message: 'لم يتم العثور على طلبات مطابقة للأصناف المحددة.' });
        return;
      }

      if (batchPdfConfig.downloadMode === 'zip') {
        const finalZipName = `وصولات ${todayStr} - ${companyLabel} ${batchPdfConfig.size} (${pdfFiles.length} أصناف - ${totalExportedOrders} طلب)`;
        await downloadPdfsAsZip(pdfFiles, `${finalZipName}.zip`, finalZipName);
        setShowBatchPdfModal(false);
        setNotificationModal({
          show: true,
          message: `✅ تم تنزيل ملف واحد مضغوط بتاريخ اليوم (${todayStr}) يحتوي على ${pdfFiles.length} ملف PDF مفصّل باسم كل منتج!`
        });
      } else if (openDirHandle) {
        setShowBatchPdfModal(false);
        setNotificationModal({
          show: true,
          message: `✅ تم إنشاء مجلد مفتوح باسم «${folderName}» وحفظ ${pdfFiles.length} ملف PDF بداخله مباشرة بدون أي ضغط!`
        });
      } else if (batchPdfConfig.downloadMode === 'direct') {
        setShowBatchPdfModal(false);
        const openedCount = directOpenedList.filter((f) => f.opened).length;
        const blockedCount = directOpenedList.length - openedCount;
        if (blockedCount > 0) {
          setReadyDirectPdfs(directOpenedList);
        } else {
          setNotificationModal({
            show: true,
            message: `✅ تم فتح ${openedCount} ملف PDF مباشرة في تبويبات المتصفح!`
          });
        }
      } else {
        setShowBatchPdfModal(false);
        setNotificationModal({
          show: true,
          message: `✅ تم تنزيل ${pdfFiles.length} ملف PDF مفتوحة مباشرة باسم كل منتج وتفاصيله!`
        });
      }
    } catch (err: any) {
      console.error('Batch PDF export error:', err);
      setNotificationModal({
        show: true,
        message: `⚠️ حدث خطأ أثناء تجهيز ملفات PDF: ${err?.message || 'حاول مجدداً'}`
      });
    } finally {
      setBatchPdfProgress({
        active: false,
        currentFile: 0,
        totalFiles: 0,
        currentProductName: '',
        currentLabel: 0,
        totalLabels: 0
      });
    }
  };

  const handlePrintManifest = () => {
    const ordersToPrint = selectedOrders.length > 0 ? selectedOrders : filteredOrders;

    if (ordersToPrint.length === 0) {
      setNotificationModal({ show: true, message: 'لا يوجد طلبات لطباعتها في الكشف' });
      return;
    }

    const todayDate = new Date().toLocaleDateString('en-GB');
    const randomListId = Math.floor(10000 + Math.random() * 90000);

    const printContent = `
      <html dir="rtl">
      <head>
        <title>كشف الطلبات (A4)</title>
        <style>
          @import url('https://fonts.googleapis.com/css2?family=Cairo:wght@600;700;800&display=swap');
          @page { size: A4 landscape; margin: 10mm; }
          body { 
            font-family: 'Cairo', sans-serif; 
            margin: 0; 
            padding: 0; 
            background: #fff;
            color: #000;
            font-size: 10pt;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          .header-grid {
            display: grid;
            grid-template-columns: 1fr auto 1fr;
            align-items: center;
            margin-bottom: 20px;
          }
          .header-info-box {
            border: 2px solid #000;
            display: flex;
            flex-direction: column;
            width: 220px;
            text-align: center;
            font-weight: bold;
          }
          .header-info-row {
            display: grid;
            grid-template-columns: 1fr 1fr;
            border-bottom: 2px solid #000;
          }
          .header-info-row:last-child {
            border-bottom: none;
          }
          .header-info-cell {
            padding: 8px 5px;
            border-left: 2px solid #000;
            font-size: 11pt;
          }
          .header-info-cell:last-child {
            border-left: none;
          }
          .logo-container {
            text-align: center;
          }
          .logo-circle {
            width: 110px;
            height: 110px;
            background: #000;
            border-radius: 50%;
            display: flex;
            align-items: center;
            justify-content: center;
            color: #fff;
            font-weight: 800;
            font-size: 16pt;
            margin: 0 auto;
            text-align: center;
            line-height: 1.2;
          }
          .company-name {
            font-size: 16pt;
            font-weight: 800;
            margin-top: 10px;
          }
          table.manifest-table {
            width: 100%;
            border-collapse: collapse;
            text-align: center;
            font-weight: bold;
            font-size: 11pt;
          }
          table.manifest-table th, table.manifest-table td {
            border: 2px solid #000;
            padding: 2px;
            vertical-align: middle;
          }
          table.manifest-table th {
            background-color: #f2f2f2;
            font-size: 11pt;
          }
          .barcode-img {
            width: 120px;
            height: 40px;
          }
        </style>
      </head>
      <body>
        <div class="header-grid">
          <div class="header-info-box" style="margin-right: auto;">
            <div class="header-info-row">
              <div class="header-info-cell">رقم القائمة</div>
              <div class="header-info-cell">${randomListId}</div>
            </div>
          </div>
          
          <div class="logo-container">
            <div class="logo-circle" style="font-size: 11pt; line-height: 1.3; padding: 4px;">شركة الوساطة<br>للتوصيل السريع</div>
            <div class="company-name">كشف تسليم الطلبات</div>
          </div>

          <div class="header-info-box" style="margin-left: auto;">
            <div class="header-info-row">
              <div class="header-info-cell">التاريخ</div>
              <div class="header-info-cell" style="direction: ltr;">${todayDate}</div>
            </div>
            <div class="header-info-row">
              <div class="header-info-cell">عدد الوصولات</div>
              <div class="header-info-cell">${ordersToPrint.length}</div>
            </div>
          </div>
        </div>

        <table class="manifest-table">
          <thead>
            <tr>
              <th style="width: 3%;">#</th>
              <th style="width: 10%;">الوصل</th>
              <th style="width: 10%;">الهاتف</th>
              <th style="width: 20%;">الملاحظات</th>
              <th style="width: 15%;">المنطقة</th>
              <th style="width: 22%;">الأصناف</th>
              <th style="width: 10%;">الموظفين</th>
              <th style="width: 5%;">المبلغ</th>
              <th style="width: 5%;">الحالة</th>
            </tr>
          </thead>
          <tbody>
            ${ordersToPrint.map((order, idx) => {
      const orderId = order.orderNumber || order.id.slice(-10).toUpperCase();
      const itemsList = order.items && order.items.length > 0
        ? order.items.map((item: any) => `<div style="text-align: right; margin-bottom: 2px;">- ${item.productName || 'صنف غير معروف'} (${item.quantity || 1})</div>`).join('')
        : '---';
      const statusLabel = statusMap[order.status]?.label || 'قيد الانتظار';

      return `
              <tr>
                <td>${idx + 1}</td>
                <td>
                  <img src="https://api.qrserver.com/v1/create-qr-code/?size=100x100&data=${orderId}" alt="${orderId}" style="width:45px;height:45px; display:block; margin: 0 auto 2px auto;"/>
                  <span style="font-size: 10pt;">${orderId}</span>
                </td>
                <td style="direction: ltr; font-size: 11pt;">${order.customerPhone || order.phone || ''}</td>
                <td style="font-size: 10pt;">${order.notes || '---'}</td>
                <td style="font-size: 10pt;">${order.governorate || ''}<br>${order.region || ''}</td>
                <td style="font-size: 10pt; padding-right: 5px;">${itemsList}</td>
                <td style="font-size: 10pt;">
                  <div>المدخل: ${order.employeeName || '---'}</div>
                  <div>النازل: ${order.deliveryAgent || '---'}</div>
                </td>
                <td style="direction: ltr; font-size: 11pt;">${new Intl.NumberFormat('en-US').format(order.totalAmount || order.price || 0)}</td>
                <td style="font-size: 11pt; font-weight: bold;">${statusLabel}</td>
              </tr>
              `;
    }).join('')}
          </tbody>
        </table>

        <script>
          setTimeout(() => {
            window.print();
            window.close();
          }, 1500);
        </script>
      </body>
      </html>
    `;

    const printWin = window.open('', '_blank');
    if (printWin) {
      printWin.document.write(printContent);
      printWin.document.close();
      printWin.focus();
    }
  };

  const calculateTableWidth = () => {
    let w = (columnWidths.selection || 50) + (columnWidths.actions || 160);
    if (visibleColumns.id) w += columnWidths.id || 110;
    if (visibleColumns.employeeName) w += columnWidths.employeeName || 180;
    if (visibleColumns.governorate) w += columnWidths.governorate || 120;
    if (visibleColumns.phone) w += columnWidths.phone || 130;
    if (visibleColumns.phone2) w += columnWidths.phone2 || 130;
    if (visibleColumns.quantity) w += columnWidths.quantity || 80;
    if (visibleColumns.totalAmount) w += columnWidths.totalAmount || 130;
    if (visibleColumns.deliveryCost) w += columnWidths.deliveryCost || 130;
    if (visibleColumns.netAmount) w += columnWidths.netAmount || 130;
    if (visibleColumns.notes) w += columnWidths.notes || 250;
    if (visibleColumns.status) w += columnWidths.status || 180;
    if (visibleColumns.addDate) w += columnWidths.addDate || 140;
    if (visibleColumns.bookingEmployeeName) w += columnWidths.bookingEmployeeName || 180;
    if (visibleColumns.shippingCompany) w += columnWidths.shippingCompany || 140;
    if (activeTab === 'returned' && visibleColumns.goodsPosition) w += columnWidths.goodsPosition || 180;
    return w;
  };

  return (
    <div className={styles.container}>
      <div
        ref={dragLineRef}
        style={{
          display: 'none',
          position: 'fixed',
          top: 0,
          bottom: 0,
          width: '2px',
          backgroundColor: 'var(--primary)',
          zIndex: 9999,
          pointerEvents: 'none'
        }}
      />
      {/* Header Area */}
      <div className={styles.header}>
        <div className={styles.title}>
          <span className={styles.titleIcon}>📦</span>
          الطلبات
        </div>

        <div className={styles.headerActions}>
          <DateRangePicker
            initialPreset={dateFilter}
            onApply={(val: string) => {
              setDateFilter(val);
              setShowArchivedInFilter(false);
            }}
            onApplyWithArchived={(val: string) => {
              setDateFilter(val);
              setShowArchivedInFilter(true);
            }}
          />


          {selectedOrderIds.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', backgroundColor: 'var(--surface)', border: '1px solid rgba(139, 92, 246, 0.3)', padding: '0.5rem 1rem', borderRadius: '0.6rem' }}>
              <span style={{ color: 'var(--primary)', fontWeight: 'bold', fontSize: '1.1rem' }}>حالة الطلبات:</span>
              <select
                style={{
                  backgroundColor: 'var(--background)', color: 'var(--text-main)', border: '1px solid var(--border)',
                  padding: '0.4rem 0.8rem', borderRadius: '6px', outline: 'none', cursor: 'pointer', fontWeight: 'bold', fontSize: '1.1rem'
                }}
                value={bulkStatusValue}
                onChange={(e) => {
                  const newStatus = e.target.value;
                  handleStatusChangeRequest(newStatus, selectedOrderIds);
                }}
              >
                <option value="" disabled style={{ color: 'var(--text-muted)', backgroundColor: 'var(--surface)', fontSize: '1.1rem', padding: '0.5rem' }}>اختر الحالة...</option>
                {statusGroups.map((group, idx) => (
                  <optgroup key={idx} label={group.label} style={{ backgroundColor: 'var(--surface-hover)', color: 'var(--primary)', fontStyle: 'normal' }}>
                    {group.keys.map(key => {
                      const info = statusMap[key];
                      if (!info || key === 'returned_warehouse' || key === 'delivered_settled' || key === 'partial_settled') return null;
                      return (
                        <option key={key} value={key} disabled={key === 'shipped' || key === 'ofd'} style={{ color: info.color, backgroundColor: 'var(--surface)', textAlign: 'right', fontSize: '1.1rem', padding: '0.5rem', fontWeight: 'bold' }}>
                          {info.label} {(key === 'shipped' || key === 'ofd') ? '(استخدم الترحيل)' : ''}
                        </option>
                      );
                    })}
                  </optgroup>
                ))}
              </select>
            </div>
          )}

          {hasAnyBulkAction && (
            <div className={styles.dropdownContainer} ref={bulkActionsRef}>
              <button
                className={styles.bulkTriggerButton}
                onClick={() => setShowBulkDropdown(!showBulkDropdown)}
              >
                <span>⚡ العمليات الجماعية</span>
                <span className={styles.bulkBadge}>{selectedOrderIds.length}</span>
                <span className={styles.bulkArrow}>{showBulkDropdown ? '▲' : '▼'}</span>
              </button>

              {showBulkDropdown && (
                <div className={styles.bulkDropdownMenu}>
                  {canTransfer && (
                    <button
                      className={styles.bulkDropdownItem}
                      onClick={() => {
                        setShowBulkDropdown(false);
                        setShowCompanyModal(true);
                      }}
                    >
                      <span className={styles.itemIcon}>🚚</span>
                      <span>ترحيل الطلبات</span>
                    </button>
                  )}

                  {canArchive && (
                    <button
                      className={styles.bulkDropdownItem}
                      onClick={() => {
                        setShowBulkDropdown(false);
                        handleArchiveSelected();
                      }}
                    >
                      <span className={styles.itemIcon}>📁</span>
                      <span>أرشفة المحددة</span>
                    </button>
                  )}
                  {canReceiveToWarehouse && (
                    <button
                      className={styles.bulkDropdownItem}
                      onClick={() => {
                        setShowBulkDropdown(false);
                        confirmBulkStatusChange(selectedOrderIds, 'returned_warehouse');
                      }}
                    >
                      <span className={styles.itemIcon}>📦</span>
                      <span>استلام الراجع (للمحدد)</span>
                    </button>
                  )}

                  {canConfirmReturn && (
                    <button
                      className={styles.bulkDropdownItem}
                      onClick={() => {
                        setShowBulkDropdown(false);
                        setShowReturnReceiptModal(true);
                      }}
                    >
                      <span className={styles.itemIcon}>📝</span>
                      <span>إنشاء كشف الرواجع (وثيقة)</span>
                    </button>
                  )}

                  {canRestore && (
                    <button
                      className={styles.bulkDropdownItem}
                      onClick={() => {
                        setShowBulkDropdown(false);
                        handleRestoreSelected();
                      }}
                    >
                      <span className={styles.itemIcon}>🔄</span>
                      <span>استعادة الطلبات</span>
                    </button>
                  )}

                  {(canTransfer || canArchive || canConfirmReturn || canRestore) && (canDelete || canDeletePermanent) && isAdmin && (
                    <div className={styles.bulkDropdownDivider} />
                  )}

                  {canDelete && isAdmin && (
                    <button
                      className={`${styles.bulkDropdownItem} ${styles.bulkDropdownItemDanger}`}
                      onClick={() => {
                        setShowBulkDropdown(false);
                        setShowBulkDeleteModal(true);
                      }}
                    >
                      <span className={styles.itemIcon}>❌</span>
                      <span>حذف المحددة</span>
                    </button>
                  )}

                  {canDeletePermanent && isAdmin && (
                    <button
                      className={`${styles.bulkDropdownItem} ${styles.bulkDropdownItemDanger}`}
                      onClick={() => {
                        setShowBulkDropdown(false);
                        setShowBulkDeleteModal(true);
                      }}
                    >
                      <span className={styles.itemIcon}>❌</span>
                      <span>حذف النهائي</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          <button
            onClick={() => setShowStatsModal(true)}
            style={{
              backgroundColor: '#3b82f6',
              color: 'white',
              border: 'none',
              padding: '0.6rem 1.2rem',
              borderRadius: '0.6rem',
              cursor: 'pointer',
              fontWeight: 'bold',
              fontSize: '1rem',
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              boxShadow: '0 2px 4px rgba(139, 92, 246, 0.2)'
            }}
          >
            <span>📊 إحصائيات وتجهيز الطلبات</span>
          </button>

          <Link href="/orders/entry" className={styles.addButton}>
            <span>إضافة طلب</span>
            <span style={{ fontSize: '1rem' }}>➕</span>
          </Link>
        </div>
      </div>

      {/* Permanent Concise Delivery & Return KPI Bar */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        backgroundColor: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: '10px',
        padding: '0.8rem 1.2rem',
        marginBottom: '1rem',
        flexWrap: 'wrap',
        gap: '0.8rem',
        boxShadow: '0 2px 4px rgba(0,0,0,0.05)'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1.5rem', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 'bold', fontSize: '0.95rem' }}>
            <span>📦 إجمالي الطلبات:</span>
            <span style={{ color: '#fff', backgroundColor: '#2a2d3d', padding: '0.1rem 0.6rem', borderRadius: '4px' }}>{statsData.totalOrdersCount}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 'bold', fontSize: '0.95rem' }}>
            <span>🟢 الواصل والمكتمل:</span>
            <span style={{ color: '#10b981' }}>{statsData.deliveredCount}</span>
            <span style={{ fontSize: '0.8rem', color: '#10b981', backgroundColor: 'rgba(16, 185, 129, 0.15)', padding: '0.1rem 0.5rem', borderRadius: '4px' }}>({statsData.deliveredPct}%)</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 'bold', fontSize: '0.95rem' }}>
            <span>🟠 الراجعات:</span>
            <span style={{ color: '#f97316' }}>{statsData.returnedCount}</span>
            <span style={{ fontSize: '0.8rem', color: '#f97316', backgroundColor: 'rgba(249, 115, 22, 0.15)', padding: '0.1rem 0.5rem', borderRadius: '4px' }}>({statsData.returnedPct}%)</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 'bold', fontSize: '0.95rem' }}>
            <span>⏳ قيد التوصيل / التجهيز:</span>
            <span style={{ color: '#60a5fa' }}>{statsData.inProgressCount}</span>
            <span style={{ fontSize: '0.8rem', color: '#60a5fa', backgroundColor: 'rgba(59, 130, 246, 0.15)', padding: '0.1rem 0.5rem', borderRadius: '4px' }}>({statsData.inProgressPct}%)</span>
          </div>
        </div>
        <button
          onClick={() => { setStatsActiveTab('kpis'); setShowStatsModal(true); }}
          style={{
            backgroundColor: 'rgba(59, 130, 246, 0.15)',
            color: '#3b82f6',
            border: '1px solid rgba(59, 130, 246, 0.3)',
            padding: '0.4rem 0.8rem',
            borderRadius: '6px',
            fontWeight: 'bold',
            cursor: 'pointer',
            fontSize: '0.85rem',
            display: 'flex',
            alignItems: 'center',
            gap: '0.4rem'
          }}
        >
          <span>📊 تفاصيل النسب والتوصيل</span>
        </button>
      </div>

      {/* Tabs Section */}
      <div className={styles.tabsContainer}>
        <button
          className={`${styles.tabButton} ${activeTab === 'all' ? styles.tabButtonActive : ''}`}
          onClick={() => setActiveTab('all')}
        >
          كافة الطلبات
          {activeOrders.length > 0 && (
            <span className={styles.badgeGreen}>{activeOrders.length}</span>
          )}
        </button>
        <button
          className={`${styles.tabButton} ${activeTab === 'landing_pages' ? styles.tabButtonActive : ''}`}
          onClick={() => setActiveTab('landing_pages')}

        >
          طلبات صفحات الهبوط
          {landingPageOrdersList.length > 0 && (
            <span className={styles.badge} style={{ backgroundColor: '#8b5cf6' }}>{landingPageOrdersList.length}</span>
          )}
        </button>
        <button
          className={`${styles.tabButton} ${activeTab === 'discrepancies' ? styles.tabButtonActive : ''}`}
          onClick={() => setActiveTab('discrepancies')}

        >
          الطلبات غير المتطابقة
          {discrepancyOrdersList.length > 0 && (
            <span className={styles.badge} style={{ backgroundColor: '#ef4444' }}>{discrepancyOrdersList.length}</span>
          )}
        </button>
        <button
          className={`${styles.tabButton} ${activeTab === 'returned' ? styles.tabButtonActive : ''}`}
          onClick={() => setActiveTab('returned')}
        >
          تأكيد استلام الراجعات
          {returnedOrdersList.length > 0 && (
            <span className={styles.badge} style={{ backgroundColor: '#f97316' }}>{returnedOrdersList.length}</span>
          )}
        </button>
        <button
          className={`${styles.tabButton} ${activeTab === 'returned_warehouse' ? styles.tabButtonActive : ''}`}
          onClick={() => setActiveTab('returned_warehouse')}
        >
          راجع مخزن
          {returnedWarehouseList.length > 0 && (
            <span className={styles.badge} style={{ backgroundColor: 'var(--primary)' }}>{returnedWarehouseList.length}</span>
          )}
        </button>
        <button
          className={`${styles.tabButton} ${activeTab === 'duplicates' ? styles.tabButtonActive : ''}`}
          onClick={() => setActiveTab('duplicates')}
        >
          الطلبات المكررة
          {duplicateOrdersList.length > 0 && (
            <span className={styles.badge}>{duplicateOrdersList.length}</span>
          )}
        </button>
        <button
          className={`${styles.tabButton} ${activeTab === 'archived' ? styles.tabButtonActive : ''}`}
          onClick={() => setActiveTab('archived')}
        >
          الطلبات المؤرشفة
        </button>
        <button
          className={`${styles.tabButton} ${activeTab === 'returns_archive' ? styles.tabButtonActive : ''}`}
          onClick={() => setActiveTab('returns_archive')}

        >
          سجل استلام الراجعات
        </button>
      </div>

      {/* Status Filter Buttons Row */}
      {activeTab !== 'returns_archive' && (
        <div style={{
          display: 'flex',
          gap: '0.8rem',

          overflowX: 'auto',

          width: '100%',
          padding: '0.75rem 1rem',
          margin: '0.5rem 0 1rem 0',
          backgroundColor: 'var(--surface)',
          borderRadius: '10px',
          border: '1px solid var(--border)',
          scrollbarWidth: 'none',
          msOverflowStyle: 'none'
        }}>
          <button
            onClick={() => setSelectedStatus('all')}
            style={{
              display: 'flex',

              alignItems: 'center',

              justifyContent: 'center',

              flex: '1 1 auto',

              gap: '0.5rem',

              padding: '0.7rem 1rem',

              borderRadius: '12px',
              border: selectedStatus === 'all' ? '2px solid var(--accent-primary)' : '1px solid rgba(255,255,255,0.08)',
              backgroundColor: selectedStatus === 'all' ? 'rgba(139, 92, 246, 0.25)' : 'transparent',
              color: '#fff',
              cursor: 'pointer',
              fontWeight: 'bold',
              fontSize: '0.95rem',
              transition: 'all 0.2s',
              whiteSpace: 'nowrap'
            }}
          >
            <span>📁 الكل</span>
            <span style={{
              backgroundColor: 'rgba(255,255,255,0.12)',
              padding: '0.2rem 0.5rem',
              borderRadius: '20px',
              fontSize: '0.9rem',
              color: '#fff'
            }}>
              {baseList.length}
            </span>
          </button>

          {Object.entries(statusMap).map(([statusKey, info]) => {
            const count = statusCounts[statusKey] || 0;
            const isActive = selectedStatus === statusKey;
            if (count === 0 && !isActive) return null;

            return (
              <button
                key={statusKey}
                onClick={() => setSelectedStatus(statusKey)}
                style={{
                  display: 'flex',

                  alignItems: 'center',

                  justifyContent: 'center',

                  flex: '1 1 auto',

                  gap: '0.5rem',

                  padding: '0.7rem 1rem',

                  borderRadius: '12px',
                  border: isActive ? `1px solid ${info.color}` : `1px solid ${info.bg}`,
                  backgroundColor: info.bg,
                  boxShadow: isActive ? `0 4px 20px ${info.bg}` : `0 2px 10px ${info.bg}`,
                  color: isActive ? 'var(--text-main)' : 'var(--text-muted)',
                  cursor: 'pointer',
                  fontWeight: 'bold',
                  fontSize: '0.95rem',
                  transition: 'all 0.2s',
                  whiteSpace: 'nowrap'
                }}
              >
                <span>{info.label}</span>
                <span style={{
                  backgroundColor: info.bg,
                  color: info.color,
                  padding: '0.2rem 0.5rem',
                  borderRadius: '20px',
                  fontSize: '0.9rem',
                  fontWeight: 'bold'
                }}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {isolatedOrderIds.length > 0 && (
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          backgroundColor: 'rgba(245, 158, 11, 0.15)',
          border: '1px solid rgba(245, 158, 11, 0.3)',
          color: '#fbbf24',
          padding: '0.6rem 1rem',
          borderRadius: '8px',
          margin: '0.5rem 0 1rem 0',
          fontWeight: 'bold',
          fontSize: '0.95rem'
        }}>
          <span>📌 يتم الآن عرض الطلبات المحددة بالقائمة فقط ({filteredOrders.length} طلب)</span>
          <button
            onClick={() => setIsolatedOrderIds([])}
            style={{
              backgroundColor: '#f59e0b',
              color: '#fff',
              border: 'none',
              borderRadius: '4px',
              padding: '0.25rem 0.75rem',
              cursor: 'pointer',
              fontWeight: 'bold',
              fontFamily: 'inherit'
            }}
          >
            إظهار كافة الطلبات ✖
          </button>
        </div>
      )}

      {/* Category / Page / Product Active Filter Banner */}
      {(filterByProduct.length > 0 || filterByPage.length > 0 || filterByMainCat.length > 0) && (
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          backgroundColor: 'rgba(59, 130, 246, 0.15)',
          border: '1px solid rgba(59, 130, 246, 0.3)',
          color: '#60a5fa',
          padding: '0.6rem 1rem',
          borderRadius: '8px',
          margin: '0.5rem 0 1rem 0',
          fontWeight: 'bold',
          fontSize: '0.95rem',
          flexWrap: 'wrap',
          gap: '0.5rem'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <span>🔍 تصفية نشطة حسب: </span>
            {filterByProduct && filterByProduct.length > 0 && (
              <span style={{ backgroundColor: 'rgba(59, 130, 246, 0.2)', padding: '0.2rem 0.6rem', borderRadius: '4px', border: '1px solid rgba(59, 130, 246, 0.4)', display: 'inline-flex', alignItems: 'center', gap: '0.4rem', color: '#fff' }}>
                التصنيف: {filterByProduct.map(id => products.find(p => p.id === id || p.name === id)?.name || id).join('، ')}
                <button onClick={() => setFilterByProduct([])} style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontWeight: 'bold', fontSize: '1.1rem' }}>✖</button>
              </span>
            )}
            {filterByPage && filterByPage.length > 0 && (
              <span style={{ backgroundColor: 'rgba(59, 130, 246, 0.2)', padding: '0.2rem 0.6rem', borderRadius: '4px', border: '1px solid rgba(59, 130, 246, 0.4)', display: 'inline-flex', alignItems: 'center', gap: '0.4rem', color: '#fff' }}>
                البيج: {filterByPage.map(id => pagesDb.find(pg => pg.id === id || pg.name === id)?.name || id).join('، ')}
                <button onClick={() => setFilterByPage([])} style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontWeight: 'bold', fontSize: '1.1rem' }}>✖</button>
              </span>
            )}
            {filterByMainCat && filterByMainCat.length > 0 && (
              <span style={{ backgroundColor: 'rgba(59, 130, 246, 0.2)', padding: '0.2rem 0.6rem', borderRadius: '4px', border: '1px solid rgba(59, 130, 246, 0.4)', display: 'inline-flex', alignItems: 'center', gap: '0.4rem', color: '#fff' }}>
                الفئة: {filterByMainCat.map(id => categoriesDb.find(c => c.id === id || c.name === id)?.name || id).join('، ')}
                <button onClick={() => setFilterByMainCat([])} style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontWeight: 'bold', fontSize: '1.1rem' }}>✖</button>
              </span>
            )}
          </div>
          <button
            onClick={() => {
              setFilterByProduct([]);
              setFilterByPage([]);
              setFilterByMainCat([]);
            }}
            style={{
              backgroundColor: '#ef4444',
              color: '#fff',
              border: 'none',
              borderRadius: '4px',
              padding: '0.35rem 0.85rem',
              cursor: 'pointer',
              fontWeight: 'bold',
              fontFamily: 'inherit'
            }}
          >
            إلغاء كافة فلاتر التصفية ✖
          </button>
        </div>
      )}

      {/* Table Top Controls */}
      <div className={styles.tableControls}>
        <div className={styles.controlsLeft}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-muted)', marginLeft: '1rem' }}>
            <span>أظهر</span>
            <select
              value={itemsPerPage}
              onChange={(e) => { setItemsPerPage(Number(e.target.value)); setCurrentPage(1); }}
              className={styles.colFilterInput}
              style={{ width: '70px', textAlign: 'center', padding: '0.3rem', backgroundColor: 'var(--surface)' }}
            >
              <option value={25}>25</option>
              <option value={100}>100</option>
              <option value={300}>300</option>
              <option value={500}>500</option>
              <option value={1000}>1000</option>
            </select>
            <span>مدخلات</span>
          </div>
          <div className={styles.neonSearchContainer} style={{ position: 'relative', flex: 1 }}>
            <svg className={styles.neonSearchIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
            <input
              type="text"
              placeholder="البحث في كل الحقول..."
              className={styles.neonSearchInput}
              style={{ paddingLeft: '3.5rem', paddingRight: '1rem' }}
              value={globalSearch}
              onChange={(e) => setGlobalSearch(e.target.value)}
            />
            <button
              onClick={() => {
                setIsBarcodeMode(!isBarcodeMode);
                if (!isBarcodeMode) {
                  setNotificationModal({ show: true, message: '⚡ تم تفعيل وضع الباركود' });
                }
              }}
              style={{
                position: 'absolute',
                left: '0.8rem',
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'transparent',
                border: 'none',
                cursor: 'pointer',
                fontSize: '1.4rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: isBarcodeMode ? '#10b981' : '#64748b',
                filter: isBarcodeMode ? 'drop-shadow(0 0 5px rgba(16, 185, 129, 0.5))' : 'none',
                transition: 'all 0.3s ease'
              }}
              title={isBarcodeMode ? "إيقاف الباركود" : "تفعيل الباركود"}
            >
              🏷️
            </button>
            <button
              onClick={() => setShowBulkSelectModal(true)}
              style={{
                position: 'absolute',
                left: '3rem',
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'transparent',
                border: 'none',
                cursor: 'pointer',
                fontSize: '1.2rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#64748b',
                transition: 'all 0.3s ease'
              }}
              title="تحديد متعدد بالمعرفات (نسخ ولصق)"
            >
              📋
            </button>
          </div>
        </div>
        <div className={styles.controlsRight}>
          <button
            className={styles.controlButton}
            onClick={() => {
              setRefreshKey(prev => prev + 1);
              setSelectedOrderIds([]);
              setGlobalSearch('');
              setDateFilter('الكل');
              setSelectedStatus('all');
              setIsolatedOrderIds([]);
              setFilterByProduct([]);
              setFilterByPage([]);
              setFilterByMainCat([]);
              setCurrentPage(1);
              const resetFilters = {
                id: '', customerName: '', governorate: '', phone: '', phone2: '', quantity: '', totalAmount: '',
                deliveryCost: '', netAmount: '', notes: '', status: '', addDate: '',
                addTime: '', employeeName: '', bookingEmployeeName: '', shippingCompany: ''
              };
              setColumnFilters(resetFilters);
              localStorage.setItem('orders_column_filters', JSON.stringify(resetFilters));
            }}
          >
            تحديث 🔄
          </button>
          <button
            className={styles.controlButton}
            onClick={async () => {
              try {
                // Filter active orders from the local state
                const activeStatuses = ['shipped', 'ofd', 'postponed'];
                const activeOrders = orders.filter(o => activeStatuses.includes(o.status));

                if (activeOrders.length === 0) {
                  setNotificationModal({ show: true, message: 'ℹ️ لا توجد طلبات نشطة للمزامنة' });
                  return;
                }

                // Prepare shipment numbers and map
                const shipmentsToQuery = activeOrders.map(o => o.shipmentNumber || o.orderNumber || o.id).filter(Boolean);

                const res = await fetch('/api/orders/sync-jenni', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    userId: auth.currentUser?.uid,
                    shipmentNumbers: shipmentsToQuery
                  })
                });
                const data = await res.json();
                if (!data.success) {
                  setNotificationModal({ show: true, message: `❌ فشل المزامنة: ${data.message}` });
                  return;
                }

                // Apply updates returned by the API on the client side
                if (data.updates && data.updates.length > 0) {
                  let updatedCount = 0;
                  const batch = writeBatch(db);

                  for (const update of data.updates) {
                    const localOrder = activeOrders.find(o => (o.shipmentNumber || o.orderNumber || o.id) === update.shipmentNumber);
                    if (localOrder) {
                      // Compare to see if fields actually changed to avoid unnecessary Firestore writes
                      const targetStatus = update.newStatus || localOrder.status;
                      const statusChanged = localOrder.status !== targetStatus;
                      const missingIds = !localOrder.jenniShipmentId || !localOrder.shipmentId;
                      const detailsChanged = localOrder.deliveryStatus !== update.deliveryStatus || localOrder.deliveryNote !== (update.deliveryNote || '');

                      if (statusChanged || missingIds || detailsChanged) {
                        const orderRef = doc(db, 'users', activeUid, 'orders', localOrder.id);
                        batch.update(orderRef, {
                          status: targetStatus,
                          deliveryStatus: update.deliveryStatus,
                          deliveryNote: update.deliveryNote || '',
                          shipmentId: update.shipmentNumber || localOrder.id,
                          jenniShipmentId: update.jenniShipmentId,
                          updatedAt: new Date()
                        });

                        const company = localOrder.shippingCompany || 'شركة التوصيل';
                        const targetStatusLabel = statusMap[targetStatus]?.label || targetStatus;
                        let syncLogMsg = `تحديث تلقائي من شركة التوصيل (${company})`;
                        if (statusChanged) {
                          syncLogMsg = `تم تحديث الحالة إلى "${targetStatusLabel}"`;
                        }
                        if (update.deliveryStatus) {
                          syncLogMsg += ` • حالة الشحنة: ${update.deliveryStatus}`;
                        }
                        if (update.deliveryNote) {
                          syncLogMsg += ` • ملاحظة المندوب: "${update.deliveryNote}"`;
                        }
                        addLogToBatch(batch, localOrder.id, `تحديث تلقائي (${company})`, syncLogMsg);

                        updatedCount++;
                      }
                    }
                  }

                  if (updatedCount > 0) {
                    await batch.commit();
                  }
                  setNotificationModal({ show: true, message: `✅ تمت المزامنة وتحديث ${updatedCount} طلبات` });
                } else {
                  setNotificationModal({ show: true, message: '✅ جميع الحالات مطابقة ومحدثة بالفعل' });
                }
              } catch (err) {
                console.error("Sync error:", err);
                setNotificationModal({ show: true, message: '❌ حدث خطأ في الاتصال' });
              }
            }}
          >
            مزامنة الحالات 🔄
          </button>
          <button className={styles.controlButton} onClick={handlePrintManifest}>طباعة كشف (قائمة)</button>
          <div style={{ position: 'relative' }} ref={printDropdownRef}>
            <button
              className={styles.controlButton}
              onClick={() => setShowPrintDropdown(!showPrintDropdown)}
            >
              طباعة ملصق 🖨️ ▾
            </button>
            {showPrintDropdown && (
              <div style={{
                position: 'absolute', top: '100%', right: 0, zIndex: 60, minWidth: '225px',
                backgroundColor: 'var(--background)', border: '1px solid var(--border)',
                borderRadius: '8px', padding: '0.5rem', boxShadow: '0 8px 16px rgba(0,0,0,0.25)',
                display: 'flex', flexDirection: 'column', gap: '5px'
              }}>
                <button className={styles.controlButton} style={{ width: '100%', textAlign: 'right' }} onClick={() => { setPrintModalState({ show: true, size: '100x150' }); setShowPrintDropdown(false); }}>🖨️ وصل الوساطة 100x150</button>
                <button className={styles.controlButton} style={{ width: '100%', textAlign: 'right', backgroundColor: '#475569' }} onClick={() => { setPrintModalState({ show: true, size: '80x120' }); setShowPrintDropdown(false); }}>🖨️ وصل الوساطة 80x120</button>
                <button className={styles.controlButton} style={{ width: '100%', textAlign: 'right', backgroundColor: '#64748b' }} onClick={() => { setPrintModalState({ show: true, size: '100x100' }); setShowPrintDropdown(false); }}>🖨️ وصل الوساطة 100x100</button>
              </div>
            )}
          </div>
          <div style={{ position: 'relative' }} ref={exportDropdownRef}>
            <button
              className={styles.controlButton}
              style={{ backgroundColor: 'rgba(139, 92, 246, 0.15)', color: '#c4b5fd', border: '1px solid #8b5cf6' }}
              onClick={() => setShowExportDropdown(!showExportDropdown)}
            >
              تصدير Excel 📊 ▾
            </button>
            {showExportDropdown && (
              <div style={{
                position: 'absolute', top: '100%', right: 0, zIndex: 60, minWidth: '160px',
                backgroundColor: 'var(--background)', border: '1px solid var(--border)',
                borderRadius: '8px', padding: '0.5rem', boxShadow: '0 4px 6px rgba(0,0,0,0.1)',
                display: 'flex', flexDirection: 'column', gap: '5px'
              }}>
                <button className={styles.controlButton} style={{ width: '100%', textAlign: 'center', backgroundColor: '#8b5cf6', color: '#fff', border: 'none' }} onClick={() => { handleExportExcel(); setShowExportDropdown(false); }}>اكسل النظام</button>
                <button className={styles.controlButton} style={{ width: '100%', textAlign: 'center', backgroundColor: '#7c3aed', color: '#fff', border: 'none' }} onClick={() => { handleExportZitaExcel(); setShowExportDropdown(false); }}>اكسل نظام (زيطة)</button>
                <button className={styles.controlButton} style={{ width: '100%', textAlign: 'center', backgroundColor: '#6d28d9', color: '#fff', border: 'none' }} onClick={() => { handleExportPrimeExcel(); setShowExportDropdown(false); }}>اكسل لبرايم</button>
                <button className={styles.controlButton} style={{ width: '100%', textAlign: 'center', backgroundColor: '#5b21b6', color: '#fff', border: 'none' }} onClick={() => { handleExportAlBarqExcel(); setShowExportDropdown(false); }}>اكسل للبرق</button>
                <button className={styles.controlButton} style={{ width: '100%', textAlign: 'center', backgroundColor: '#ec4899', color: '#fff', border: 'none' }} onClick={() => { handleExportAlLaithExcel(); setShowExportDropdown(false); }}>🦁 اكسل شركة الليث</button>
              </div>
            )}
          </div>
          <Link href="/orders/entry" className={styles.controlButton} style={{ background: 'linear-gradient(135deg, var(--primary) 0%, #7c3aed 100%)', color: '#fff', fontWeight: 'bold', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span>📥 استيراد Excel / إدخال طلبات</span>
          </Link>
          <div style={{ position: 'relative' }} ref={columnVisibilityRef}>
            <button
              className={styles.controlButton}
              style={{ backgroundColor: 'rgba(139, 92, 246, 0.15)', color: 'var(--primary)' }}
              onClick={() => setShowColumnVisibilityDropdown(!showColumnVisibilityDropdown)}
            >
              عرض الأعمدة 👁️
            </button>
            {showColumnVisibilityDropdown && (
              <div style={{
                position: 'absolute', top: '100%', right: 0, zIndex: 60, minWidth: '200px',
                backgroundColor: 'var(--surface)', border: '1px solid var(--border)',
                borderRadius: '6px', marginTop: '4px', padding: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.3rem',
                boxShadow: '0 8px 24px rgba(0,0,0,0.6)'
              }}>
                <div style={{ fontSize: '0.8rem', color: '#94a3b8', padding: '0.3rem', borderBottom: '1px solid rgba(255,255,255,0.1)', marginBottom: '0.3rem', textAlign: 'center' }}>
                  تخصيص أعمدة الجدول
                </div>
                {[
                  { key: 'id', label: 'المعرف' },
                  { key: 'employeeName', label: 'مستخدم النظام' },
                  { key: 'governorate', label: 'المحافظة' },
                  { key: 'phone', label: 'الهاتف' },
                  { key: 'phone2', label: 'رقم الهاتف الثاني' },
                  { key: 'quantity', label: 'العدد' },
                  { key: 'totalAmount', label: 'المبلغ الكلي' },
                  { key: 'deliveryCost', label: 'أجرة التوصيل' },
                  { key: 'netAmount', label: 'المبلغ الصافي' },
                  { key: 'notes', label: 'الملاحظات' },
                  { key: 'status', label: 'الحالة' },
                  { key: 'addDate', label: 'تاريخ الإضافة' },
                  { key: 'bookingEmployeeName', label: 'الموظف اللي حجز الطلب' },
                  { key: 'shippingCompany', label: 'شركة الشحن' }
                ].map(col => (
                  <label key={col.key} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', padding: '0.3rem', borderRadius: '4px', backgroundColor: visibleColumns[col.key] ? 'rgba(59, 130, 246, 0.1)' : 'transparent' }}>
                    <input
                      type="checkbox"
                      checked={visibleColumns[col.key]}
                      onChange={() => toggleColumnVisibility(col.key)}
                      style={{ width: '16px', height: '16px', accentColor: '#3b82f6', cursor: 'pointer' }}
                    />
                    <span style={{ fontSize: '0.85rem', color: 'var(--text-main)' }}>{col.label}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>





      {/* Advanced Filters Row - MultiSelect */}
      <div style={{ display: 'flex', gap: '1.5rem', padding: '0.8rem 1.5rem', flexWrap: 'wrap', backgroundColor: 'var(--surface)', borderBottom: '1px solid var(--border)', alignItems: 'center' }}>

        {/* Pages MultiSelect */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', position: 'relative' }}>
          <span style={{ color: 'var(--text-muted)', fontSize: '0.95rem', fontWeight: 'bold' }}>البيج:</span>
          <button
            onClick={() => setOpenFilterDropdown(openFilterDropdown === 'page' ? null : 'page')}
            style={{ padding: '0.5rem 1rem', borderRadius: '10px', backgroundColor: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-main)', fontSize: '0.95rem', cursor: 'pointer', minWidth: '160px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>{filterByPage.length === 0 ? 'الكل' : 'محدد (' + filterByPage.length + ')'}</span>
            <span style={{ fontSize: '0.8rem', marginLeft: '0.5rem' }}>▼</span>
          </button>
          {openFilterDropdown === 'page' && (
            <div style={{ position: 'absolute', top: '100%', right: 0, marginTop: '0.5rem', backgroundColor: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '12px', boxShadow: '0 10px 25px rgba(0,0,0,0.15)', zIndex: 100, minWidth: '220px', maxHeight: '350px', overflowY: 'auto', padding: '0.5rem' }}>
              <div style={{ padding: '0.5rem', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <button onClick={() => { setFilterByPage(pagesDb.map(p => p.id)); setCurrentPage(1); }} style={{ background: 'none', border: 'none', color: '#3b82f6', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 'bold' }}>تحديد الكل</button>
                <button onClick={() => { setFilterByPage([]); setCurrentPage(1); }} style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 'bold' }}>إلغاء</button>
              </div>

              <div style={{ padding: '0.5rem', borderBottom: '1px solid var(--border)' }}>
                <input type="text" autoFocus placeholder="بحث عن بيج..." value={pageSearchTerm} onChange={e => setPageSearchTerm(e.target.value)} style={{ width: '100%', padding: '0.4rem', borderRadius: '4px', border: '1px solid var(--border)', backgroundColor: 'var(--bg-body)', color: 'var(--text-main)' }} />
              </div>
              {pagesDb.filter(p => p.name && p.name.toLowerCase().includes(pageSearchTerm.toLowerCase())).map(p => (
                <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.5rem', cursor: 'pointer', borderRadius: '6px', transition: 'background 0.2s' }} onMouseOver={e => e.currentTarget.style.backgroundColor = 'var(--bg-card)'} onMouseOut={e => e.currentTarget.style.backgroundColor = 'transparent'}>
                  <input type="checkbox" checked={filterByPage.includes(p.id)} onChange={() => { setFilterByPage(prev => prev.includes(p.id) ? prev.filter(id => id !== p.id) : [...prev, p.id]); setCurrentPage(1); }} style={{ width: '16px', height: '16px', accentColor: '#3b82f6', cursor: 'pointer' }} />
                  <span style={{ fontSize: '0.9rem', color: 'var(--text-main)' }}>{p.name}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        {/* MainCat (categoriesDb) -> Now Labeled "الفئة" MultiSelect */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', position: 'relative' }}>
          <span style={{ color: 'var(--text-muted)', fontSize: '0.95rem', fontWeight: 'bold' }}>الفئة:</span>
          <button
            onClick={() => setOpenFilterDropdown(openFilterDropdown === 'mainCat' ? null : 'mainCat')}
            style={{ padding: '0.5rem 1rem', borderRadius: '10px', backgroundColor: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-main)', fontSize: '0.95rem', cursor: 'pointer', minWidth: '160px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>{filterByMainCat.length === 0 ? 'الكل' : 'محدد (' + filterByMainCat.length + ')'}</span>
            <span style={{ fontSize: '0.8rem', marginLeft: '0.5rem' }}>▼</span>
          </button>
          {openFilterDropdown === 'mainCat' && (
            <div style={{ position: 'absolute', top: '100%', right: 0, marginTop: '0.5rem', backgroundColor: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '12px', boxShadow: '0 10px 25px rgba(0,0,0,0.15)', zIndex: 100, minWidth: '220px', maxHeight: '350px', overflowY: 'auto', padding: '0.5rem' }}>
              <div style={{ padding: '0.5rem', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <button onClick={() => { setFilterByMainCat(categoriesDb.map(c => c.id)); setCurrentPage(1); }} style={{ background: 'none', border: 'none', color: '#3b82f6', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 'bold' }}>تحديد الكل</button>
                <button onClick={() => { setFilterByMainCat([]); setCurrentPage(1); }} style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 'bold' }}>إلغاء</button>
              </div>

              <div style={{ padding: '0.5rem', borderBottom: '1px solid var(--border)' }}>
                <input type="text" autoFocus placeholder="بحث عن فئة..." value={mainCatSearchTerm} onChange={e => setMainCatSearchTerm(e.target.value)} style={{ width: '100%', padding: '0.4rem', borderRadius: '4px', border: '1px solid var(--border)', backgroundColor: 'var(--bg-body)', color: 'var(--text-main)' }} />
              </div>
              {categoriesDb.filter(c => c.name && c.name.toLowerCase().includes(mainCatSearchTerm.toLowerCase())).map(c => (
                <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.5rem', cursor: 'pointer', borderRadius: '6px', transition: 'background 0.2s' }} onMouseOver={e => e.currentTarget.style.backgroundColor = 'var(--bg-card)'} onMouseOut={e => e.currentTarget.style.backgroundColor = 'transparent'}>
                  <input type="checkbox" checked={filterByMainCat.includes(c.id)} onChange={() => { setFilterByMainCat(prev => prev.includes(c.id) ? prev.filter(id => id !== c.id) : [...prev, c.id]); setCurrentPage(1); }} style={{ width: '16px', height: '16px', accentColor: '#3b82f6', cursor: 'pointer' }} />
                  <span style={{ fontSize: '0.9rem', color: 'var(--text-main)' }}>{c.name}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        {/* Product (baseProducts) -> Now Labeled "التصنيف" MultiSelect */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', position: 'relative' }}>
          <span style={{ color: 'var(--text-muted)', fontSize: '0.95rem', fontWeight: 'bold' }}>التصنيف:</span>
          <button
            onClick={() => setOpenFilterDropdown(openFilterDropdown === 'product' ? null : 'product')}
            style={{ padding: '0.5rem 1rem', borderRadius: '10px', backgroundColor: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-main)', fontSize: '0.95rem', cursor: 'pointer', minWidth: '160px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>{filterByProduct.length === 0 ? 'الكل' : 'محدد (' + filterByProduct.length + ')'}</span>
            <span style={{ fontSize: '0.8rem', marginLeft: '0.5rem' }}>▼</span>
          </button>
          {openFilterDropdown === 'product' && (
            <div style={{ position: 'absolute', top: '100%', right: 0, marginTop: '0.5rem', backgroundColor: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '12px', boxShadow: '0 10px 25px rgba(0,0,0,0.15)', zIndex: 100, minWidth: '220px', maxHeight: '350px', overflowY: 'auto', padding: '0.5rem' }}>
              <div style={{ padding: '0.5rem', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <button onClick={() => { setFilterByProduct([...baseProducts, ...compositeProductsData].map(p => p.id)); setCurrentPage(1); }} style={{ background: 'none', border: 'none', color: '#3b82f6', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 'bold' }}>تحديد الكل</button>
                <button onClick={() => { setFilterByProduct([]); setCurrentPage(1); }} style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 'bold' }}>إلغاء</button>
              </div>

              <div style={{ padding: '0.5rem', borderBottom: '1px solid var(--border)' }}>
                <input type="text" autoFocus placeholder="بحث عن تصنيف..." value={productSearchTerm} onChange={e => setProductSearchTerm(e.target.value)} style={{ width: '100%', padding: '0.4rem', borderRadius: '4px', border: '1px solid var(--border)', backgroundColor: 'var(--bg-body)', color: 'var(--text-main)' }} />
              </div>
              {[...baseProducts, ...compositeProductsData].filter(p => p.name && p.name.toLowerCase().includes(productSearchTerm.toLowerCase())).map(p => (
                <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.5rem', cursor: 'pointer', borderRadius: '6px', transition: 'background 0.2s' }} onMouseOver={e => e.currentTarget.style.backgroundColor = 'var(--bg-card)'} onMouseOut={e => e.currentTarget.style.backgroundColor = 'transparent'}>
                  <input type="checkbox" checked={filterByProduct.includes(p.id)} onChange={() => { setFilterByProduct(prev => prev.includes(p.id) ? prev.filter(id => id !== p.id) : [...prev, p.id]); setCurrentPage(1); }} style={{ width: '16px', height: '16px', accentColor: '#3b82f6', cursor: 'pointer' }} />
                  <span style={{ fontSize: '0.9rem', color: 'var(--text-main)' }}>{p.name}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      </div>
      {/* Data Table */}
      {activeTab !== 'returns_archive' && (
        <div className={styles.tableWrapper}>
          <table className={styles.table} style={{ minWidth: '100%', width: calculateTableWidth() }}>
            <thead>
              <tr>
                <th style={{ width: columnWidths.selection || 50, position: 'relative', verticalAlign: 'top' }}>
                  <div className={styles.checkboxContainer} style={{ marginTop: '0.5rem' }}>
                    <input
                      type="checkbox"
                      className={styles.checkbox}
                      checked={isAllSelected}
                      onChange={toggleAllSelection}
                    />
                  </div>
                  <div onMouseDown={(e) => handleResizeStart(e, 'selection')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'selection' ? '#3b82f6' : 'transparent' }}></div>
                </th>
                {visibleColumns.id && (
                  <th style={{ width: columnWidths.id || 110, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>المعرف</span>
                      <input type="text" className={styles.colFilterInput} placeholder="بحث..." value={columnFilters.id} onChange={(e) => handleFilterChange('id', e.target.value)} />
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'id')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'id' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                {visibleColumns.employeeName && (
                  <th style={{ width: columnWidths.employeeName || 180, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>مستخدم النظام</span>
                      <input type="text" className={styles.colFilterInput} placeholder="بحث..." value={columnFilters.employeeName} onChange={(e) => handleFilterChange('employeeName', e.target.value)} />
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'employeeName')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'employeeName' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                {visibleColumns.governorate && (
                  <th style={{ width: columnWidths.governorate || 120, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>المحافظة</span>
                      <input type="text" className={styles.colFilterInput} placeholder="بحث..." value={columnFilters.governorate} onChange={(e) => handleFilterChange('governorate', e.target.value)} />
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'governorate')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'governorate' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                {visibleColumns.phone && (
                  <th style={{ width: columnWidths.phone || 130, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>الهاتف</span>
                      <input type="text" className={styles.colFilterInput} placeholder="بحث..." value={columnFilters.phone} onChange={(e) => handleFilterChange('phone', e.target.value)} />
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'phone')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'phone' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                {visibleColumns.phone2 && (
                  <th style={{ width: columnWidths.phone2 || 130, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>رقم الهاتف الثاني</span>
                      <input type="text" className={styles.colFilterInput} placeholder="بحث..." value={columnFilters.phone2} onChange={(e) => handleFilterChange('phone2', e.target.value)} />
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'phone2')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'phone2' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                {visibleColumns.quantity && (
                  <th style={{ width: columnWidths.quantity || 80, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>العدد</span>
                      <input type="text" className={styles.colFilterInput} placeholder="بحث..." value={columnFilters.quantity || ''} onChange={(e) => handleFilterChange('quantity', e.target.value)} />
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'quantity')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'quantity' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                {visibleColumns.totalAmount && (
                  <th style={{ width: columnWidths.totalAmount || 130, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>المبلغ الكلي</span>
                      <input type="text" className={styles.colFilterInput} placeholder="بحث..." value={columnFilters.totalAmount} onChange={(e) => handleFilterChange('totalAmount', e.target.value)} />
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'totalAmount')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'totalAmount' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                {visibleColumns.deliveryCost && (
                  <th style={{ width: columnWidths.deliveryCost || 130, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>أجرة التوصيل</span>
                      <input type="text" className={styles.colFilterInput} placeholder="بحث..." value={columnFilters.deliveryCost} onChange={(e) => handleFilterChange('deliveryCost', e.target.value)} />
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'deliveryCost')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'deliveryCost' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                {visibleColumns.netAmount && (
                  <th style={{ width: columnWidths.netAmount || 130, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>المبلغ الصافي</span>
                      <input type="text" className={styles.colFilterInput} placeholder="بحث..." value={columnFilters.netAmount} onChange={(e) => handleFilterChange('netAmount', e.target.value)} />
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'netAmount')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'netAmount' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                {visibleColumns.notes && (
                  <th style={{ width: columnWidths.notes || 250, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>الملاحظات</span>
                      <input type="text" className={styles.colFilterInput} placeholder="بحث..." value={columnFilters.notes} onChange={(e) => handleFilterChange('notes', e.target.value)} />
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'notes')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'notes' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                {visibleColumns.status && (
                  <th style={{ width: columnWidths.status || 180, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>الحالة</span>
                      <div style={{ position: 'relative', width: '100%' }} ref={statusFilterRef}>
                        <div
                          className={styles.colFilterInput}
                          style={{ padding: '0.4rem', cursor: 'pointer', backgroundColor: 'var(--surface)', color: 'var(--text-main)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', minHeight: '32px', userSelect: 'none' }}
                          onClick={() => setShowStatusFilterDropdown(!showStatusFilterDropdown)}
                        >
                          <span style={{ fontSize: '0.85rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {columnFilters.status === '' ? 'الكل' : `${columnFilters.status.split(',').length} محدد`}
                          </span>
                          <span style={{ fontSize: '0.6rem' }}>▼</span>
                        </div>
                        {showStatusFilterDropdown && (
                          <div style={{
                            position: 'absolute', top: '100%', right: 0, zIndex: 50, minWidth: '220px',
                            backgroundColor: 'var(--surface)', border: '1px solid var(--border)',
                            borderRadius: '6px', marginTop: '4px', maxHeight: '300px', overflowY: 'auto',
                            boxShadow: '0 8px 24px rgba(0,0,0,0.6)', padding: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.3rem'
                          }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', padding: '0.3rem', borderRadius: '4px', backgroundColor: columnFilters.status === '' ? 'rgba(59, 130, 246, 0.1)' : 'transparent' }} onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                checked={columnFilters.status === ''}
                                onChange={() => handleFilterChange('status', '')}
                                style={{ width: '16px', height: '16px', accentColor: '#3b82f6', cursor: 'pointer' }}
                              />
                              <span style={{ fontSize: '0.85rem', color: 'var(--text-main)', fontWeight: 'bold' }}>تحديد الكل</span>
                            </label>
                            <div style={{ height: '1px', backgroundColor: 'rgba(255,255,255,0.1)', margin: '0.2rem 0' }}></div>
                            {Object.entries(statusMap).map(([key, info]) => {
                              const isChecked = (columnFilters.status ? columnFilters.status.split(',') : []).includes(key);
                              return (
                                <label key={key} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', padding: '0.3rem', borderRadius: '4px', backgroundColor: isChecked ? 'rgba(59, 130, 246, 0.15)' : 'transparent' }} onClick={(e) => e.stopPropagation()}>
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={(e) => {
                                      const currentArr = columnFilters.status ? columnFilters.status.split(',') : [];
                                      let newArr;
                                      if (e.target.checked) {
                                        newArr = [...currentArr, key];
                                      } else {
                                        newArr = currentArr.filter(k => k !== key);
                                      }
                                      handleFilterChange('status', newArr.join(','));
                                    }}
                                    style={{ width: '16px', height: '16px', accentColor: '#3b82f6', cursor: 'pointer' }}
                                  />
                                  <span style={{ fontSize: '0.85rem', color: 'var(--text-main)' }}>{info.label} ({key})</span>
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'status')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'status' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                {visibleColumns.addDate && (
                  <th style={{ width: columnWidths.addDate || 140, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>تاريخ الإضافة</span>
                      <input type="text" className={styles.colFilterInput} placeholder="بحث..." value={columnFilters.addDate} onChange={(e) => handleFilterChange('addDate', e.target.value)} />
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'addDate')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'addDate' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                {visibleColumns.bookingEmployeeName && (
                  <th style={{ width: columnWidths.bookingEmployeeName || 180, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>الموظف اللي حجز الطلب</span>
                      <input type="text" className={styles.colFilterInput} placeholder="بحث..." value={columnFilters.bookingEmployeeName || ''} onChange={(e) => handleFilterChange('bookingEmployeeName', e.target.value)} />
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'bookingEmployeeName')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'bookingEmployeeName' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                {visibleColumns.shippingCompany && (
                  <th style={{ width: columnWidths.shippingCompany || 140, position: 'relative' }}>
                    <div className={styles.thContent}>
                      <span>شركة الشحن</span>
                      <input type="text" className={styles.colFilterInput} placeholder="بحث..." value={columnFilters.shippingCompany || ''} onChange={(e) => handleFilterChange('shippingCompany', e.target.value)} />
                    </div>
                    <div onMouseDown={(e) => handleResizeStart(e, 'shippingCompany')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'shippingCompany' ? '#3b82f6' : 'transparent' }}></div>
                  </th>
                )}
                <th style={{ width: columnWidths.actions || 160, position: 'relative' }}>
                  <div className={styles.thContent}>
                    <span>الإجراءات</span>
                    <input type="text" className={styles.colFilterInput} disabled style={{ visibility: 'hidden' }} />
                  </div>
                  <div onMouseDown={(e) => handleResizeStart(e, 'actions')} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '5px', cursor: 'col-resize', zIndex: 10, backgroundColor: resizingCol === 'actions' ? '#3b82f6' : 'transparent' }}></div>
                </th>
              </tr>
            </thead>
            <tbody>
              {paginatedOrders.length > 0 ? paginatedOrders.map((order) => {
                const isSelected = selectedOrderIds.includes(order.id);
                const isFullyLocked = false;
                const isDeleteLocked = false;

                return (
                  <tr
                    key={order.id}
                    className={styles.tr}
                    style={isSelected ? { backgroundColor: 'var(--surface-hover)' } : {}}
                    onClick={() => toggleOrderSelection(order.id)}
                  >
                    <td onClick={(e) => e.stopPropagation()}>
                      <div className={styles.checkboxContainer}>
                        <input
                          type="checkbox"
                          className={styles.checkbox}
                          checked={isSelected}
                          onChange={() => toggleOrderSelection(order.id)}
                        />
                      </div>
                    </td>
                    {visibleColumns.id && (
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.3rem' }}>
                          <div style={{ display: 'inline-block', background: 'var(--surface)', padding: '4px', borderRadius: '4px', overflow: 'hidden' }}>
                            <QRCode value={String(order.order_id || order.id || '').slice(-6).toUpperCase()} size={40} />
                            <div style={{ textAlign: 'center', fontSize: '10px', color: 'var(--text-main)', fontWeight: 'bold', marginTop: '2px' }}>
                              {String(order.order_id || order.id || '').slice(-6).toUpperCase()}
                            </div>
                          </div>
                          {order.isArchived && (
                            <span style={{ backgroundColor: '#475569', color: '#f8fafc', padding: '0.1rem 0.5rem', borderRadius: '4px', fontSize: '0.7rem', fontWeight: 'bold' }}>
                              📁 مؤرشف
                            </span>
                          )}
                        </div>
                      </td>
                    )}
                    {visibleColumns.employeeName && (
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', fontSize: '0.9rem' }}>
                          <span style={{ fontWeight: "600", color: "var(--primary)" }} title="مستخدم النظام">{order.employeeName || (isLandingPageOrder(order) ? 'صفحة الهبوط' : '---')}</span>
                        </div>
                      </td>
                    )}
                    {visibleColumns.governorate && <td>{order.governorate}</td>}
                    {visibleColumns.phone && <td style={{ direction: 'ltr', textAlign: 'right' }}>{order.customerPhone || order.customer_phone || order.phone || order.phoneNumber || '-'}</td>}
                    {visibleColumns.phone2 && <td style={{ direction: 'ltr', textAlign: 'right' }}>{order.customerPhone2 || order.customer_phone2 || order.phone2 || ''}</td>}
                    {visibleColumns.quantity && (() => {
                      const orderQty = (order.items && order.items.length > 0)
                        ? order.items.reduce((sum: number, it: any) => sum + (Number(it.quantity) || 1), 0)
                        : (Number(order.totalQuantity) || Number(order.quantity) || 1);
                      return (
                        <td style={{ textAlign: 'center', fontWeight: 'bold' }}>
                          <span style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            minWidth: '28px',
                            padding: '2px 8px',
                            borderRadius: '12px',
                            backgroundColor: 'rgba(59, 130, 246, 0.1)',
                            color: '#3b82f6',
                            fontSize: '0.95rem',
                            border: '1px solid rgba(59, 130, 246, 0.2)'
                          }}>
                            {orderQty}
                          </span>
                        </td>
                      );
                    })()}
                    {visibleColumns.totalAmount && (() => {
                      const financials = getOrderFinancials(order);
                      return (
                        <td style={{ color: financials.isAdjusted ? '#10b981' : 'var(--primary)', fontWeight: "bold" }}>
                          <div>{new Intl.NumberFormat('en-US').format(financials.currentTotal)} د.ع</div>
                          {financials.isAdjusted && financials.oldTotal !== null && (
                            <div style={{ marginTop: '2px' }}>
                              <span style={{ fontSize: '0.75rem', color: '#ef4444', textDecoration: 'line-through', opacity: 0.85 }}>
                                {new Intl.NumberFormat('en-US').format(financials.oldTotal)} د.ع
                              </span>
                            </div>
                          )}
                        </td>
                      );
                    })()}
                    {visibleColumns.deliveryCost && (
                      <td style={{ color: "var(--primary)", fontWeight: "bold", opacity: 0.8 }}>
                        {order.deliveryCost ? `${new Intl.NumberFormat('en-US').format(order.deliveryCost)} د.ع` : '-'}
                      </td>
                    )}
                    {visibleColumns.netAmount && (() => {
                      const financials = getOrderFinancials(order);
                      return (
                        <td style={{ color: financials.isAdjusted ? '#10b981' : 'var(--primary)', fontWeight: "bold" }}>
                          <div style={{ fontSize: '1rem', fontWeight: 'bold' }}>
                            {new Intl.NumberFormat('en-US').format(financials.currentNet)} د.ع
                          </div>
                          {financials.isAdjusted && financials.oldNet !== null && (
                            <div style={{ marginTop: '3px', display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'center' }}>
                              <span style={{ fontSize: '0.78rem', color: '#ef4444', textDecoration: 'line-through', opacity: 0.9 }}>
                                {new Intl.NumberFormat('en-US').format(financials.oldNet)} د.ع
                              </span>
                              <span
                                title={`تم تعديل السعر: كان ${new Intl.NumberFormat('en-US').format(financials.oldNet)} د.ع وأصبح ${new Intl.NumberFormat('en-US').format(financials.currentNet)} د.ع`}
                                style={{
                                  fontSize: '0.68rem',
                                  color: '#f59e0b',
                                  backgroundColor: 'rgba(245, 158, 11, 0.15)',
                                  padding: '1px 6px',
                                  borderRadius: '4px',
                                  border: '1px solid rgba(245, 158, 11, 0.3)',
                                  whiteSpace: 'nowrap',
                                  fontWeight: 'bold',
                                  cursor: 'default'
                                }}
                              >
                                تعديل سعر
                              </span>
                            </div>
                          )}
                        </td>
                      );
                    })()}
                    {visibleColumns.notes && <td>{order.notes || '-'}</td>}
                    {visibleColumns.status && (
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'center' }}>
                          <select
                            style={{
                              backgroundColor: statusMap[getStatusKey(order)]?.bg || 'rgba(148, 163, 184, 0.15)',
                              color: statusMap[getStatusKey(order)]?.color || '#94a3b8',
                              padding: '0.45rem 0.8rem',
                              borderRadius: '1.5rem',
                              fontSize: '1rem',
                              fontWeight: 'bold',
                              border: '1px solid var(--border)',
                              outline: 'none',
                              cursor: 'pointer',
                              appearance: 'none',
                              textAlign: 'center',
                              width: '100%'
                            }}
                            value={getStatusKey(order)}
                            onChange={(e) => handleInlineStatusChange(order.id, order.status || 'pending', e.target.value)}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {statusGroups.map((group, idx) => (
                              <optgroup key={idx} label={group.label} style={{ backgroundColor: 'var(--surface-hover)', color: 'var(--primary)', fontStyle: 'normal' }}>
                                {group.keys.map(key => {
                                  const info = statusMap[key];
                                  if (!info || (key === 'returned_warehouse' && order.status !== 'returned_warehouse') || key === 'delivered_settled' || key === 'partial_settled') return null;
                                  return (
                                    <option key={key} value={key} disabled={key === 'shipped' || key === 'ofd'} style={{ color: info.color, backgroundColor: 'var(--surface)', textAlign: 'right', fontSize: '1.1rem', padding: '0.5rem', fontWeight: 'bold' }}>
                                      {info.label} {(key === 'shipped' || key === 'ofd') ? '(استخدم الترحيل)' : ''}
                                    </option>
                                  );
                                })}
                              </optgroup>
                            ))}
                          </select>
                          {order.paymentStatus === 'settled' ? (
                            <div style={{ fontSize: '0.85rem', color: '#10b981', width: '100%', textAlign: 'center', marginTop: '2px', fontWeight: 'bold' }}>
                              (تم المحاسبة)
                            </div>
                          ) : (
                            <div style={{ fontSize: '0.85rem', color: '#ef4444', width: '100%', textAlign: 'center', marginTop: '2px', fontWeight: 'bold' }}>
                              (لم تتم المحاسبة)
                            </div>
                          )}
                          {order.returnBatchId && (
                            <div style={{ fontSize: '0.85rem', color: '#a78bfa', width: '100%', textAlign: 'center', marginTop: '2px', fontWeight: 'bold', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
                              <span>كشف: {order.returnBatchId}</span>
                            </div>
                          )}
                          {order.paymentStatus === 'settled' && order.settlementStatementId && (
                            <div style={{ fontSize: '0.85rem', color: '#10b981', width: '100%', textAlign: 'center', marginTop: '2px', fontWeight: 'bold', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
                              <span>كشف المحاسبة: {order.settlementStatementId}</span>
                            </div>
                          )}
                          {order.updatedBy === 'albarq_webhook' && (
                            <div style={{ fontSize: '0.75rem', color: '#6366f1', width: '100%', textAlign: 'center', marginTop: '4px', fontWeight: 'bold' }}>
                              تم التحديث من البرق
                            </div>
                          )}
                          {order.updatedBy === 'jenni_webhook' && (
                            <div style={{ fontSize: '0.75rem', color: '#ec4899', width: '100%', textAlign: 'center', marginTop: '4px', fontWeight: 'bold' }}>
                              تم التحديث من جيني
                            </div>
                          )}
                          {order.deliveryNote && (
                            <div style={{ fontSize: '0.75rem', color: '#fcd34d', width: '100%', textAlign: 'center', marginTop: '4px', fontWeight: 'bold' }}>
                              {order.deliveryNote}
                            </div>
                          )}
                          {order.deliveryStatus && (
                            <div style={{
                              width: '100%',
                              marginTop: '0.4rem',
                              padding: '0.3rem 0.5rem',
                              backgroundColor: 'rgba(59, 130, 246, 0.1)',
                              border: '1px solid rgba(59, 130, 246, 0.3)',
                              borderRadius: '0.5rem',
                              color: '#60a5fa',
                              fontSize: '0.75rem',
                              fontWeight: 'bold',
                              textAlign: 'center',
                              lineHeight: '1.4'
                            }}>
                              تحديث {order.shippingCompany || 'الشحن'}:
                              <br />
                              <span style={{ color: '#fff' }}>{order.deliveryStatus}</span>
                            </div>
                          )}
                        </div>
                      </td>
                    )}
                    {visibleColumns.addDate && (
                      <td onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: 'flex', flexDirection: 'column', fontSize: '0.9rem' }}>
                          <span>{order.addDate}</span>
                          <span style={{ color: 'var(--text-muted)' }}>{order.addTime}</span>
                        </div>
                      </td>
                    )}
                    {visibleColumns.bookingEmployeeName && (
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', fontSize: '0.9rem' }}>
                          <span style={{ fontWeight: "600", color: "var(--primary)" }} title="الموظف اللي حجز الطلب">{order.bookingEmployeeName || order.employeeName || '---'}</span>
                        </div>
                      </td>
                    )}
                    {visibleColumns.shippingCompany && <td>{order.shippingCompany || '---'}</td>}
                    <td>
                      <div style={{ display: 'flex', gap: '0.5rem' }}>
                        <button
                          className={styles.actionButton}
                          title="عرض التفاصيل"
                          onClick={() => setSelectedOrder(order)}
                        >
                          👁️
                        </button>
                        <button
                          className={styles.actionButton}
                          title="تعديل"
                          onClick={() => !isFullyLocked && setEditingOrder({ ...order })}
                          style={{
                            borderColor: isFullyLocked ? '#475569' : '#3b82f6',
                            color: isFullyLocked ? '#475569' : '#3b82f6',
                            opacity: isFullyLocked ? 0.5 : 1,
                            cursor: isFullyLocked ? 'not-allowed' : 'pointer'
                          }}
                          disabled={isFullyLocked}
                        >
                          ✏️
                        </button>
                        <button
                          className={styles.actionButton}
                          title="حذف الطلب"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!isDeleteLocked) setOrderToDelete(order);
                          }}
                          style={{
                            borderColor: isDeleteLocked ? '#475569' : '#ef4444',
                            color: isDeleteLocked ? '#475569' : '#ef4444',
                            opacity: isDeleteLocked ? 0.5 : 1,
                            cursor: isDeleteLocked ? 'not-allowed' : 'pointer'
                          }}
                          disabled={isDeleteLocked}
                        >
                          🗑️
                        </button>
                        {!['cancelled', 'returned', 'returned_agent', 'returned_warehouse', 'delivered', 'partial'].includes(order.status) && (
                          <button
                            className={styles.actionButton}
                            title="إلغاء الطلب"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCancelOrder(order);
                            }}
                            style={{ borderColor: '#f97316', color: '#f97316' }}
                          >
                            🚫
                          </button>
                        )}
                        {activeTab === 'archived' && (
                          <button
                            className={styles.actionButton}
                            title="استعادة الطلب"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRestoreOrder(order.id);
                            }}
                            style={{ borderColor: '#10b981', color: '#10b981' }}
                          >
                            🔄
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              }) : (
                <tr>
                  <td colSpan={9} style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)' }}>
                    لا توجد طلبات تطابق الفلتر الحالي.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {filteredOrders.length > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1rem', backgroundColor: 'var(--surface)', borderTop: '1px solid var(--border)', borderBottomLeftRadius: 'var(--radius-lg)', borderBottomRightRadius: 'var(--radius-lg)' }}>
              <div style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                إظهار {(safeCurrentPage - 1) * itemsPerPage + 1} إلى {Math.min(safeCurrentPage * itemsPerPage, filteredOrders.length)} من أصل {filteredOrders.length} مدخل
              </div>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button
                  onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                  disabled={safeCurrentPage === 1}
                  style={{ padding: '0.4rem 0.8rem', backgroundColor: safeCurrentPage === 1 ? 'transparent' : 'var(--surface-hover)', border: '1px solid var(--border)', color: safeCurrentPage === 1 ? 'var(--text-muted)' : 'var(--text-main)', borderRadius: 'var(--radius-sm)', cursor: safeCurrentPage === 1 ? 'not-allowed' : 'pointer' }}
                >
                  السابق
                </button>

                <div style={{ display: 'flex', alignItems: 'center', padding: '0 0.5rem', fontWeight: 'bold' }}>
                  {safeCurrentPage} / {totalPages}
                </div>

                <button
                  onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                  disabled={safeCurrentPage === totalPages}
                  style={{ padding: '0.4rem 0.8rem', backgroundColor: safeCurrentPage === totalPages ? 'transparent' : 'var(--surface-hover)', border: '1px solid var(--border)', color: safeCurrentPage === totalPages ? 'var(--text-muted)' : 'var(--text-main)', borderRadius: 'var(--radius-sm)', cursor: safeCurrentPage === totalPages ? 'not-allowed' : 'pointer' }}
                >
                  التالي
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'returns_archive' && (
        <div className={styles.tableWrapper}>
          {!selectedReturnMonth ? (
            <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', padding: '2rem' }}>
              {Object.keys(groupedReturnBatches).sort((a, b) => b.localeCompare(a)).map(monthKey => {
                const [year, month] = monthKey.split('-');
                return (
                  <div
                    key={monthKey}
                    onClick={() => setSelectedReturnMonth(monthKey)}
                    style={{
                      background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '12px',
                      padding: '1.5rem', width: '200px', cursor: 'pointer', textAlign: 'center', transition: 'transform 0.2s',
                      display: 'flex', flexDirection: 'column', alignItems: 'center'
                    }}
                    onMouseOver={e => e.currentTarget.style.transform = 'translateY(-5px)'}
                    onMouseOut={e => e.currentTarget.style.transform = 'translateY(0)'}
                  >
                    <div style={{ fontSize: '3.5rem', marginBottom: '1rem' }}>📁</div>
                    <h3 style={{ margin: '0 0 0.5rem 0', color: 'var(--accent-primary)', fontSize: '1.1rem' }}>شهر {month}-{year}</h3>
                    <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                      {groupedReturnBatches[monthKey].length} كشوفات مستلمة
                    </p>
                  </div>
                );
              })}
              {Object.keys(groupedReturnBatches).length === 0 && (
                <div style={{ textAlign: 'center', width: '100%', padding: '3rem', color: 'var(--text-muted)' }}>
                  لا توجد كشوفات راجعات حالياً.
                </div>
              )}
            </div>
          ) : !selectedReturnDay ? (
            <div style={{ padding: '1rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                <h3 style={{ margin: 0, color: 'var(--accent-primary)' }}>أيام كشوفات شهر {selectedReturnMonth}</h3>
                <button className={styles.cancelButton} onClick={() => { setSelectedReturnMonth(null); setSelectedReturnDay(null); }}>🔙 العودة للمجلدات</button>
              </div>
              <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', padding: '1.5rem 0' }}>
                {Object.keys(groupedReturnDays).sort((a, b) => b.localeCompare(a)).map(dayKey => {
                  return (
                    <div
                      key={dayKey}
                      onClick={() => setSelectedReturnDay(dayKey)}
                      style={{
                        background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '12px',
                        padding: '1.5rem', width: '200px', cursor: 'pointer', textAlign: 'center', transition: 'transform 0.2s',
                        display: 'flex', flexDirection: 'column', alignItems: 'center'
                      }}
                      onMouseOver={e => e.currentTarget.style.transform = 'translateY(-5px)'}
                      onMouseOut={e => e.currentTarget.style.transform = 'translateY(0)'}
                    >
                      <div style={{ fontSize: '3.5rem', marginBottom: '1rem' }}>📅</div>
                      <h3 style={{ margin: '0 0 0.5rem 0', color: 'var(--accent-primary)', fontSize: '1.1rem' }}>يوم {dayKey}</h3>
                      <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                        {groupedReturnDays[dayKey].length} كشوفات مستلمة
                      </p>
                    </div>
                  );
                })}
                {Object.keys(groupedReturnDays).length === 0 && (
                  <div style={{ textAlign: 'center', width: '100%', padding: '3rem', color: 'var(--text-muted)' }}>
                    لا توجد أيام مسجلة لهذا الشهر.
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div style={{ padding: '1rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                <h3 style={{ margin: 0, color: 'var(--accent-primary)' }}>كشوفات يوم {selectedReturnDay}</h3>
                <button className={styles.cancelButton} onClick={() => setSelectedReturnDay(null)}>🔙 العودة للأيام</button>
              </div>
              <table className={styles.table}>
                <thead>
                  <tr className={styles.trHead}>
                    <th>رقم الكشف</th>
                    <th>المندوب المسلم</th>
                    <th>الموظف المستلم</th>
                    <th>عدد الطلبات</th>
                    <th>التاريخ</th>
                    <th>الإجراءات</th>
                  </tr>
                </thead>
                <tbody>
                  {groupedReturnDays[selectedReturnDay]?.map((record: any) => (
                    <tr key={record.id} className={styles.tr}>
                      <td style={{ fontWeight: 'bold', color: 'var(--accent-primary)' }}>{record.batchId}</td>
                      <td style={{ color: '#f97316', fontWeight: 'bold' }}>🚚 {record.driverName}</td>
                      <td style={{ color: '#10b981', fontWeight: 'bold' }}>👤 {record.employeeName}</td>
                      <td>
                        <span style={{ backgroundColor: 'rgba(59, 130, 246, 0.1)', color: '#3b82f6', padding: '0.2rem 0.6rem', borderRadius: '1rem', fontWeight: 'bold' }}>
                          {record.totalOrders} طلبات
                        </span>
                      </td>
                      <td>{record.formattedDate}</td>
                      <td>
                        <button
                          className={styles.actionButton}
                          title="عرض الطلبات"
                          onClick={() => { setSelectedReturnBatch(record); setSelectedBatchOrderIds([]); }}
                        >
                          👁️ عرض التفاصيل
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Statistics and Preparation Modal */}
      {showStatsModal && (
        <div className={styles.modalOverlay} onClick={() => setShowStatsModal(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '850px', width: '95%', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}>
            <div className={styles.modalHeader} style={{ borderBottom: '1px solid var(--border)', paddingBottom: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
                <span style={{ fontSize: '1.5rem' }}>📊</span>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.3rem' }}>إحصائيات وتجهيز الطلبات (حسب الصنف، البيج، والفئة)</h2>
                  <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                    إجمالي الطلبات المعروضة حالياً: <strong>{statsData.totalOrdersCount}</strong> طلب | إجمالي القطع المطلوبة: <strong>{statsData.totalItemsQuantity}</strong> قطعة
                  </span>
                </div>
              </div>
              <button className={styles.closeButton} onClick={() => setShowStatsModal(false)}>×</button>
            </div>

            <div style={{ display: 'flex', gap: '0.5rem', padding: '1rem 1.5rem 0', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
              <button
                onClick={() => setStatsActiveTab('kpis')}
                style={{
                  padding: '0.6rem 1.2rem',
                  borderRadius: '10px 10px 0 0',
                  border: statsActiveTab === 'kpis' ? 'none' : '1px solid var(--border)',
                  borderBottom: 'none',
                  backgroundColor: statsActiveTab === 'kpis' ? '#059669' : 'var(--background)',
                  color: statsActiveTab === 'kpis' ? '#fff' : 'var(--text-main)',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.95rem'
                }}
              >
                <span>📈</span>
                <span>نسب التوصيل والراجع</span>
              </button>
              <button
                onClick={() => setStatsActiveTab('products')}
                style={{
                  padding: '0.6rem 1.2rem',
                  borderRadius: '10px 10px 0 0',
                  border: statsActiveTab === 'products' ? 'none' : '1px solid var(--border)',
                  borderBottom: 'none',
                  backgroundColor: statsActiveTab === 'products' ? 'var(--primary)' : 'var(--background)',
                  color: statsActiveTab === 'products' ? '#fff' : 'var(--text-main)',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.95rem'
                }}
              >
                <span>📦</span>
                <span>الأصناف ({statsData.productsList.length})</span>
              </button>
              <button
                onClick={() => setStatsActiveTab('pages')}
                style={{
                  padding: '0.6rem 1.2rem',
                  borderRadius: '10px 10px 0 0',
                  border: statsActiveTab === 'pages' ? 'none' : '1px solid var(--border)',
                  borderBottom: 'none',
                  backgroundColor: statsActiveTab === 'pages' ? 'var(--primary)' : 'var(--background)',
                  color: statsActiveTab === 'pages' ? '#fff' : 'var(--text-main)',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.95rem'
                }}
              >
                <span>🌐</span>
                <span>البيجات / المتاجر ({statsData.pagesList.length})</span>
              </button>
              <button
                onClick={() => setStatsActiveTab('mainCat')}
                style={{
                  padding: '0.6rem 1.2rem',
                  borderRadius: '10px 10px 0 0',
                  border: statsActiveTab === 'mainCat' ? 'none' : '1px solid var(--border)',
                  borderBottom: 'none',
                  backgroundColor: statsActiveTab === 'mainCat' ? 'var(--primary)' : 'var(--background)',
                  color: statsActiveTab === 'mainCat' ? '#fff' : 'var(--text-main)',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.95rem'
                }}
              >
                <span>📁</span>
                <span>الفئات الرئيسية ({statsData.mainCatList.length})</span>
              </button>
            </div>

            <div className={styles.modalBody} style={{ padding: '1.5rem', overflowY: 'auto', flex: 1 }}>
              <div style={{ backgroundColor: 'rgba(139, 92, 246, 0.08)', border: '1px solid rgba(139, 92, 246, 0.25)', padding: '0.85rem 1.1rem', borderRadius: '10px', marginBottom: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <span style={{ color: 'var(--text-main)', fontSize: '0.9rem', fontWeight: 600 }}>
                  💡 <strong>ملاحظة:</strong> اضغط على زر <strong style={{ color: 'var(--primary)' }}>[تصفية وعرض الطلبات 🔍]</strong> أمام أي عنصر لفلترة جدول الطلبات الرئيسي وعرض طلبات هذا العنصر فقط!
                </span>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={openBatchPdfModal}
                    style={{
                      background: 'linear-gradient(135deg, #0ea5e9 0%, #2563eb 100%)',
                      color: '#fff',
                      border: 'none',
                      padding: '0.45rem 0.95rem',
                      borderRadius: '8px',
                      fontWeight: 'bold',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      fontSize: '0.85rem',
                      boxShadow: '0 3px 10px rgba(37, 99, 235, 0.3)'
                    }}
                  >
                    <span>📄</span>
                    <span>سحب الكل PDF (كل منتج بملف)</span>
                  </button>
                  <button
                    onClick={exportStatsToExcel}
                    style={{
                      backgroundColor: 'var(--primary)',
                      color: '#fff',
                      border: 'none',
                      padding: '0.45rem 0.9rem',
                      borderRadius: '8px',
                      fontWeight: 'bold',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      fontSize: '0.85rem'
                    }}
                  >
                    <span>📥</span>
                    <span>تصدير هذا التبويب (Excel)</span>
                  </button>
                </div>
              </div>

              {statsActiveTab === 'kpis' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.2rem' }}>
                  {/* Progress Bar */}
                  <div style={{ backgroundColor: 'var(--background)', padding: '1.2rem', borderRadius: '12px', border: '1.5px solid var(--border)' }}>
                    <h3 style={{ margin: '0 0 0.8rem 0', fontSize: '1.1rem', fontWeight: 800, color: 'var(--text-main)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>📊 التوزيع النسبي لحالات الطلبات</span>
                      <span style={{ fontSize: '0.92rem', color: 'var(--text-muted)', fontWeight: 700 }}>إجمالي: <strong style={{ color: 'var(--text-main)' }}>{statsData.totalOrdersCount}</strong> طلب</span>
                    </h3>
                    <div style={{ width: '100%', height: '24px', backgroundColor: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '12px', overflow: 'hidden', display: 'flex', margin: '0.8rem 0' }}>
                      {Number(statsData.deliveredPct) > 0 && (
                        <div style={{ width: `${statsData.deliveredPct}%`, backgroundColor: 'var(--primary)', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 'bold', fontSize: '0.8rem', transition: 'width 0.3s ease' }} title={`الواصل: ${statsData.deliveredPct}%`}>
                          {Number(statsData.deliveredPct) >= 8 ? `${statsData.deliveredPct}%` : ''}
                        </div>
                      )}
                      {Number(statsData.inProgressPct) > 0 && (
                        <div style={{ width: `${statsData.inProgressPct}%`, backgroundColor: '#2563eb', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 'bold', fontSize: '0.8rem', transition: 'width 0.3s ease' }} title={`قيد التوصيل: ${statsData.inProgressPct}%`}>
                          {Number(statsData.inProgressPct) >= 8 ? `${statsData.inProgressPct}%` : ''}
                        </div>
                      )}
                      {Number(statsData.returnedPct) > 0 && (
                        <div style={{ width: `${statsData.returnedPct}%`, backgroundColor: '#ea580c', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 'bold', fontSize: '0.8rem', transition: 'width 0.3s ease' }} title={`الراجع: ${statsData.returnedPct}%`}>
                          {Number(statsData.returnedPct) >= 8 ? `${statsData.returnedPct}%` : ''}
                        </div>
                      )}
                      {Number(statsData.cancelledPct) > 0 && (
                        <div style={{ width: `${statsData.cancelledPct}%`, backgroundColor: '#dc2626', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 'bold', fontSize: '0.8rem', transition: 'width 0.3s ease' }} title={`الملغي: ${statsData.cancelledPct}%`}>
                          {Number(statsData.cancelledPct) >= 8 ? `${statsData.cancelledPct}%` : ''}
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-around', flexWrap: 'wrap', gap: '0.75rem', marginTop: '1rem', fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-main)' }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}><span style={{ width: '12px', height: '12px', borderRadius: '3px', backgroundColor: 'var(--primary)', display: 'inline-block' }}></span> واصل ومكتمل ({statsData.deliveredPct}%)</span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}><span style={{ width: '12px', height: '12px', borderRadius: '3px', backgroundColor: '#2563eb', display: 'inline-block' }}></span> قيد التوصيل / التجهيز ({statsData.inProgressPct}%)</span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}><span style={{ width: '12px', height: '12px', borderRadius: '3px', backgroundColor: '#ea580c', display: 'inline-block' }}></span> راجعات ({statsData.returnedPct}%)</span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}><span style={{ width: '12px', height: '12px', borderRadius: '3px', backgroundColor: '#dc2626', display: 'inline-block' }}></span> ملغي ({statsData.cancelledPct}%)</span>
                    </div>
                  </div>

                  {/* KPI Cards Grid */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem' }}>
                    <div style={{ backgroundColor: 'rgba(16, 185, 129, 0.1)', border: '1.5px solid rgba(16, 185, 129, 0.35)', padding: '1.2rem', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ color: '#059669', fontWeight: 800, fontSize: '1.05rem' }}>🟢 الطلبات الواصلة والمكتملة</span>
                        <span style={{ backgroundColor: 'var(--primary)', color: '#fff', fontWeight: 'bold', padding: '0.2rem 0.65rem', borderRadius: '20px', fontSize: '0.85rem' }}>{statsData.deliveredPct}%</span>
                      </div>
                      <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--text-main)', margin: '0.4rem 0' }}>{statsData.deliveredCount} <span style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-muted)' }}>طلب</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.88rem', color: 'var(--text-muted)', borderTop: '1px solid rgba(16, 185, 129, 0.25)', paddingTop: '0.6rem' }}>
                        <span>عدد القطع: <strong style={{ color: 'var(--text-main)' }}>{statsData.deliveredQty}</strong></span>
                        <span>المبلغ: <strong style={{ color: '#059669' }}>{statsData.deliveredAmount.toLocaleString()} دينار</strong></span>
                      </div>
                    </div>

                    <div style={{ backgroundColor: 'rgba(249, 115, 22, 0.1)', border: '1.5px solid rgba(249, 115, 22, 0.35)', padding: '1.2rem', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ color: '#ea580c', fontWeight: 800, fontSize: '1.05rem' }}>🟠 الطلبات الراجعة</span>
                        <span style={{ backgroundColor: '#ea580c', color: '#fff', fontWeight: 'bold', padding: '0.2rem 0.65rem', borderRadius: '20px', fontSize: '0.85rem' }}>{statsData.returnedPct}%</span>
                      </div>
                      <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--text-main)', margin: '0.4rem 0' }}>{statsData.returnedCount} <span style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-muted)' }}>طلب</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.88rem', color: 'var(--text-muted)', borderTop: '1px solid rgba(249, 115, 22, 0.25)', paddingTop: '0.6rem' }}>
                        <span>عدد القطع: <strong style={{ color: 'var(--text-main)' }}>{statsData.returnedQty}</strong></span>
                        <span>المبلغ: <strong style={{ color: '#ea580c' }}>{statsData.returnedAmount.toLocaleString()} دينار</strong></span>
                      </div>
                    </div>

                    <div style={{ backgroundColor: 'rgba(59, 130, 246, 0.1)', border: '1.5px solid rgba(59, 130, 246, 0.35)', padding: '1.2rem', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ color: '#2563eb', fontWeight: 800, fontSize: '1.05rem' }}>⏳ قيد التوصيل والتجهيز</span>
                        <span style={{ backgroundColor: '#2563eb', color: '#fff', fontWeight: 'bold', padding: '0.2rem 0.65rem', borderRadius: '20px', fontSize: '0.85rem' }}>{statsData.inProgressPct}%</span>
                      </div>
                      <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--text-main)', margin: '0.4rem 0' }}>{statsData.inProgressCount} <span style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-muted)' }}>طلب</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.88rem', color: 'var(--text-muted)', borderTop: '1px solid rgba(59, 130, 246, 0.25)', paddingTop: '0.6rem' }}>
                        <span>عدد القطع: <strong style={{ color: 'var(--text-main)' }}>{statsData.inProgressQty}</strong></span>
                        <span>المبلغ: <strong style={{ color: '#2563eb' }}>{statsData.inProgressAmount.toLocaleString()} دينار</strong></span>
                      </div>
                    </div>

                    <div style={{ backgroundColor: 'rgba(239, 68, 68, 0.1)', border: '1.5px solid rgba(239, 68, 68, 0.35)', padding: '1.2rem', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ color: '#dc2626', fontWeight: 800, fontSize: '1.05rem' }}>🔴 الطلبات الملغاة</span>
                        <span style={{ backgroundColor: '#dc2626', color: '#fff', fontWeight: 'bold', padding: '0.2rem 0.65rem', borderRadius: '20px', fontSize: '0.85rem' }}>{statsData.cancelledPct}%</span>
                      </div>
                      <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--text-main)', margin: '0.4rem 0' }}>{statsData.cancelledCount} <span style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-muted)' }}>طلب</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.88rem', color: 'var(--text-muted)', borderTop: '1px solid rgba(239, 68, 68, 0.25)', paddingTop: '0.6rem' }}>
                        <span>عدد القطع: <strong style={{ color: 'var(--text-main)' }}>{statsData.cancelledQty}</strong></span>
                        <span>المبلغ: <strong style={{ color: '#dc2626' }}>{statsData.cancelledAmount.toLocaleString()} دينار</strong></span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {statsActiveTab === 'products' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  {statsData.productsList.length === 0 ? (
                    <p style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>لا توجد أصناف في الطلبات المعروضة حالياً.</p>
                  ) : (
                    statsData.productsList.map((prod, idx) => {
                      const isFiltered = filterByProduct.includes(prod.id) || filterByProduct.includes(prod.name);
                      return (
                        <div key={idx} style={{
                          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                          padding: '0.85rem 1.1rem', backgroundColor: isFiltered ? 'rgba(139, 92, 246, 0.14)' : 'var(--background)',
                          border: isFiltered ? '1.5px solid var(--primary)' : '1px solid var(--border)', borderRadius: '10px',
                          flexWrap: 'wrap', gap: '0.8rem'
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
                            <span style={{ width: '28px', height: '28px', borderRadius: '50%', backgroundColor: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85rem', fontWeight: 'bold', color: '#fff' }}>{idx + 1}</span>
                            <div>
                              <div style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--text-main)' }}>{prod.name}</div>
                              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>موجود في <strong style={{ color: 'var(--text-main)' }}>{prod.orderCount}</strong> طلب</div>
                            </div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '1.2rem' }}>
                            <div style={{ textAlign: 'left' }}>
                              <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#059669' }}>{prod.quantity} <span style={{ fontSize: '0.8rem' }}>قطعة</span></div>
                              {prod.amount > 0 && <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', fontWeight: 600 }}>{prod.amount.toLocaleString()} دينار</div>}
                            </div>
                            <button
                              onClick={() => {
                                if (isFiltered) {
                                  setFilterByProduct([]);
                                  setSelectedOrderIds([]);
                                } else {
                                  setFilterByProduct(prev => [...prev, prod.id || prod.name]);
                                  setSelectedOrderIds(prod.orderIds);
                                }
                                setFilterByPage([]);
                                setFilterByMainCat([]);
                                setShowStatsModal(false);
                              }}
                              style={{
                                backgroundColor: isFiltered ? '#dc2626' : 'var(--primary)', color: '#fff', border: 'none',
                                padding: '0.5rem 1rem', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '0.85rem'
                              }}
                            >
                              {isFiltered ? 'إلغاء التصفية ✖' : 'تصفية وعرض الطلبات 🔍'}
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {statsActiveTab === 'pages' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  {statsData.pagesList.length === 0 ? (
                    <p style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>لا توجد بيانات بيجات في الطلبات المعروضة حالياً.</p>
                  ) : (
                    statsData.pagesList.map((pg, idx) => {
                      const isFiltered = filterByPage.includes(pg.id) || filterByPage.includes(pg.name);
                      const pct = statsData.totalOrdersCount > 0 ? ((pg.orderCount / statsData.totalOrdersCount) * 100).toFixed(1) : '0';
                      return (
                        <div key={idx} style={{
                          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                          padding: '0.85rem 1.1rem', backgroundColor: isFiltered ? 'rgba(139, 92, 246, 0.14)' : 'var(--background)',
                          border: isFiltered ? '1.5px solid var(--primary)' : '1px solid var(--border)', borderRadius: '10px',
                          flexWrap: 'wrap', gap: '0.8rem'
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
                            <span style={{ width: '28px', height: '28px', borderRadius: '50%', backgroundColor: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85rem', fontWeight: 'bold', color: '#fff' }}>{idx + 1}</span>
                            <div>
                              <div style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--text-main)' }}>🌐 {pg.name}</div>
                              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>النسبة من إجمالي الطلبات: <strong style={{ color: '#2563eb' }}>{pct}%</strong></div>
                            </div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '1.2rem' }}>
                            <div style={{ textAlign: 'left' }}>
                              <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#d97706' }}>{pg.orderCount} <span style={{ fontSize: '0.8rem' }}>طلب</span></div>
                              <div style={{ fontSize: '0.85rem', color: '#059669', fontWeight: 700 }}>{pg.quantity} قطعة</div>
                            </div>
                            <button
                              onClick={() => {
                                if (isFiltered) {
                                  setFilterByPage([]);
                                  setSelectedOrderIds([]);
                                } else {
                                  setFilterByPage(prev => [...prev, pg.id || pg.name]);
                                  setSelectedOrderIds(pg.orderIds);
                                }
                                setFilterByProduct([]);
                                setFilterByMainCat([]);
                                setShowStatsModal(false);
                              }}
                              style={{
                                backgroundColor: isFiltered ? '#dc2626' : 'var(--primary)', color: '#fff', border: 'none',
                                padding: '0.5rem 1rem', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '0.85rem'
                              }}
                            >
                              {isFiltered ? 'إلغاء التصفية ✖' : 'تصفية وعرض الطلبات 🔍'}
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {statsActiveTab === 'mainCat' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  {statsData.mainCatList.length === 0 ? (
                    <p style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>لا توجد فئات رئيسية في الطلبات المعروضة حالياً.</p>
                  ) : (
                    statsData.mainCatList.map((mCat, idx) => {
                      const isFiltered = filterByMainCat.includes(mCat.id) || filterByMainCat.includes(mCat.name);
                      const pct = statsData.totalOrdersCount > 0 ? ((mCat.orderCount / statsData.totalOrdersCount) * 100).toFixed(1) : '0';
                      return (
                        <div key={idx} style={{
                          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                          padding: '0.85rem 1.1rem', backgroundColor: isFiltered ? 'rgba(139, 92, 246, 0.14)' : 'var(--background)',
                          border: isFiltered ? '1.5px solid var(--primary)' : '1px solid var(--border)', borderRadius: '10px',
                          flexWrap: 'wrap', gap: '0.8rem'
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
                            <span style={{ width: '28px', height: '28px', borderRadius: '50%', backgroundColor: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85rem', fontWeight: 'bold', color: '#fff' }}>{idx + 1}</span>
                            <div>
                              <div style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--text-main)' }}>📁 {mCat.name}</div>
                              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>النسبة من إجمالي الطلبات: <strong style={{ color: '#2563eb' }}>{pct}%</strong></div>
                            </div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '1.2rem' }}>
                            <div style={{ textAlign: 'left' }}>
                              <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#d97706' }}>{mCat.orderCount} <span style={{ fontSize: '0.8rem' }}>طلب</span></div>
                              <div style={{ fontSize: '0.85rem', color: '#059669', fontWeight: 700 }}>{mCat.quantity} قطعة</div>
                            </div>
                            <button
                              onClick={() => {
                                if (isFiltered) {
                                  setFilterByMainCat([]);
                                  setSelectedOrderIds([]);
                                } else {
                                  setFilterByMainCat(prev => [...prev, mCat.id || mCat.name]);
                                  setSelectedOrderIds(mCat.orderIds);
                                }
                                setFilterByProduct([]);
                                setFilterByPage([]);
                                setShowStatsModal(false);
                              }}
                              style={{
                                backgroundColor: isFiltered ? '#dc2626' : 'var(--primary)', color: '#fff', border: 'none',
                                padding: '0.5rem 1rem', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '0.85rem'
                              }}
                            >
                              {isFiltered ? 'إلغاء التصفية ✖' : 'تصفية وعرض الطلبات 🔍'}
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            <div className={styles.modalFooter} style={{ padding: '1rem 1.5rem', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>يمكنك الضغط خارج النافذة لإغلاقها والعودة لجدول الطلبات</span>
              <button className={styles.cancelButton} onClick={() => setShowStatsModal(false)}>إغلاق النافذة</button>
            </div>
          </div>
        </div>
      )}

      {showSingleReceiveModal && (
        <div className={styles.modalOverlay} onClick={() => setShowSingleReceiveModal(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '400px' }}>
            <div className={styles.modalHeader}>
              <h2>استلام راجع في المخزن</h2>
              <button className={styles.closeButton} onClick={() => setShowSingleReceiveModal(false)}>×</button>
            </div>
            <div className={styles.modalBody}>
              <div className={styles.formGroup}>
                <label className={styles.label}>اسم الموظف المستلم <span style={{ color: '#ef4444' }}>*</span></label>
                <select
                  className={styles.input}
                  value={singleReceiveEmployee}
                  onChange={(e) => setSingleReceiveEmployee(e.target.value)}
                  required
                >
                  <option value="">اختر الموظف...</option>
                  {employeesList.map((emp, idx) => (
                    <option key={idx} value={emp}>{emp}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className={styles.modalFooter}>
              <button className={styles.cancelButton} onClick={() => setShowSingleReceiveModal(false)}>إلغاء</button>
              <button
                className={styles.saveButton}
                onClick={confirmSingleReturnReceipt}
                disabled={!singleReceiveEmployee || isUpdating}
              >
                {isUpdating ? 'جاري التأكيد...' : 'تأكيد الاستلام ✅'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showReturnReceiptModal && (
        <div className={styles.modalOverlay} onClick={() => setShowReturnReceiptModal(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <div className={styles.modalHeader}>
              <h2>إنشاء كشف الرواجع (وثيقة)</h2>
              <button className={styles.closeButton} onClick={() => setShowReturnReceiptModal(false)}>×</button>
            </div>
            <div className={styles.modalBody}>
              <div className={styles.formGroup}>
                <label className={styles.label}>المندوب / شركة التوصيل <span style={{ color: '#ef4444' }}>*</span></label>
                <input
                  type="text"
                  className={styles.input}
                  value={deliveryAgent}
                  onChange={(e) => setDeliveryAgent(e.target.value)}
                  placeholder="اسم المندوب أو الشركة"
                  required
                />
              </div>
              <div className={styles.formGroup}>
                <label className={styles.label}>الموظف المستلم <span style={{ color: '#ef4444' }}>*</span></label>
                <select
                  className={styles.input}
                  value={receiverEmployee}
                  onChange={(e) => setReceiverEmployee(e.target.value)}
                  required
                >
                  <option value="">اختر الموظف...</option>
                  {employeesList.map((emp, idx) => (
                    <option key={idx} value={emp}>{emp}</option>
                  ))}
                </select>
              </div>
              <div className={styles.formGroup}>
                <label className={styles.label}>إرفاق صورة الكشف (اختياري)</label>
                <input
                  type="file"
                  className={styles.input}
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      setReturnBatchFile(e.target.files[0]);
                    }
                  }}
                  accept="image/*,.pdf"
                />
              </div>
              <p style={{ marginTop: '1rem', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                سيتم تغيير حالة الطلبات المحددة ({selectedOrderIds.length}) إلى "راجع مخزن" وأرشفتها تحت رقم كشف جديد.
              </p>
            </div>
            <div className={styles.modalFooter}>
              <button className={styles.cancelButton} onClick={() => setShowReturnReceiptModal(false)}>إلغاء</button>
              <button
                className={styles.saveButton}
                onClick={handleConfirmReturnReceipt}
                disabled={!receiverEmployee || !deliveryAgent || isUpdating}
              >
                {isUpdating ? 'جاري الإنشاء...' : 'إنشاء وتأكيد ✅'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Order Details Modal (Newly added for POS structure) */}
      {selectedOrder && (
        <div className={styles.modalOverlay} onClick={() => setSelectedOrder(null)}>
          <div className={styles.detailsModal} onClick={(e) => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h2>📄 تفاصيل الطلب <span style={{ color: 'var(--primary)', fontSize: '1rem', marginRight: '0.5rem' }}>#{selectedOrder.id.slice(-6).toUpperCase()}</span></h2>
              <button className={styles.closeButton} onClick={() => setSelectedOrder(null)}>×</button>
            </div>

            <div className={styles.modalBody}>
              {selectedOrder.has_discrepancy && (
                <div style={{ backgroundColor: 'rgba(239, 68, 68, 0.1)', border: '1px solid #ef4444', padding: '1rem', borderRadius: '0.5rem', marginBottom: '1rem', color: '#fca5a5' }}>
                  <h3 style={{ color: '#ef4444', margin: '0 0 0.5rem 0', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <span>🚨</span> مشكلة في كشف التسوية
                  </h3>
                  <p style={{ margin: 0, fontSize: '0.95rem', lineHeight: '1.5' }}>
                    {selectedOrder.discrepancy_note || 'تمت محاولة استلام هذا الوصل ضمن كشف تسوية، ولكن كان هناك اختلاف في المبلغ.'}
                  </p>
                </div>
              )}
              {/* Snapchat Ad Tracking Card */}
              {(selectedOrder.adId || selectedOrder.adName || selectedOrder.campaignName || selectedOrder.source?.includes('سناب')) && (
                <div style={{
                  backgroundColor: 'rgba(255, 252, 0, 0.05)',
                  border: '1px solid rgba(255, 252, 0, 0.25)',
                  borderRadius: '10px',
                  padding: '0.9rem 1.1rem',
                  marginBottom: '1rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.6rem'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid rgba(255, 252, 0, 0.15)', paddingBottom: '0.4rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ fontSize: '1.2rem' }}>👻</span>
                      <span style={{ fontWeight: 'bold', color: '#b45309', fontSize: '0.95rem' }}>بيانات إعلان سناب شات (تتبع الإدارة)</span>
                    </div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', backgroundColor: 'rgba(148, 163, 184, 0.14)', padding: '2px 8px', borderRadius: '4px' }}>
                      🔒 داخلي فقط (لا يُطبع في بوليصة الشحن)
                    </span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.8rem', marginTop: '0.2rem' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                      <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>📢 الحملة الإعلانية:</span>
                      <span style={{ fontSize: '0.92rem', color: 'var(--text-main)', fontWeight: 'bold' }}>
                        {selectedOrder.campaignName || 'حملة العبايات'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                      <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>🎬 اسم الإعلان:</span>
                      <span style={{ fontSize: '0.92rem', color: '#0284c7', fontWeight: 'bold' }}>
                        {selectedOrder.adName || 'إعلان سناب شات'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                      <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>🆔 مُعرّف الإعلان (Ad ID):</span>
                      <span style={{ fontSize: '0.92rem', color: 'var(--primary)', fontFamily: 'monospace', fontWeight: 'bold' }}>
                        {selectedOrder.adId || '---'}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Customer Information Grid */}
              <div className={styles.detailsGrid}>
                <div className={styles.detailsItem}>
                  <span className={styles.detailsLabel}>مستخدم النظام</span>
                  <span className={styles.detailsValue}>{selectedOrder.customerName || '---'}</span>
                </div>
                <div className={styles.detailsItem}>
                  <span className={styles.detailsLabel}>رقم الهاتف</span>
                  <span className={styles.detailsValue} style={{ direction: 'ltr', textAlign: 'right' }}>{selectedOrder.customerPhone || selectedOrder.phone || '---'}</span>
                </div>
                <div className={styles.detailsItem}>
                  <span className={styles.detailsLabel}>المحافظة</span>
                  <span className={styles.detailsValue}>{selectedOrder.governorate || '---'}</span>
                </div>
                <div className={styles.detailsItem}>
                  <span className={styles.detailsLabel}>المنطقة</span>
                  <span className={styles.detailsValue}>{selectedOrder.region || '---'}</span>
                </div>
                <div className={styles.detailsItem}>
                  <span className={styles.detailsLabel}>تاريخ وتوقت الطلب</span>
                  <span className={styles.detailsValue}>{selectedOrder.addDate} - {selectedOrder.addTime}</span>
                </div>
                <div className={styles.detailsItem}>
                  <span className={styles.detailsLabel}>الموظف المسؤول</span>
                  <span className={styles.detailsValue}>
                    {selectedOrder.employeeName || '---'}
                    {selectedOrder.isPaidToStaff && (
                      <span style={{ color: '#10b981', fontSize: '0.8rem', marginRight: '0.5rem' }}>(✔️ تم دفع العمولة)</span>
                    )}
                  </span>
                </div>
                {selectedOrder.paymentStatus === 'settled' && (
                  <div className={styles.detailsItem}>
                    <span className={styles.detailsLabel} style={{ color: '#10b981' }}>تم استلام المبلغ إلى</span>
                    <span className={styles.detailsValue} style={{ color: '#10b981', fontWeight: 'bold' }}>
                      💰 الخزينة {selectedOrder.settledWalletName ? `(${selectedOrder.settledWalletName})` : ''}
                    </span>
                  </div>
                )}
              </div>

              {/* Items Table */}
              <div className={styles.itemsTableContainer}>
                <table className={styles.itemsTable}>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>الصنف</th>
                      <th>الكمية</th>
                      <th>السعر المفرد</th>
                      <th>الإجمالي</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedOrder.items && selectedOrder.items.length > 0 ? (
                      selectedOrder.items.map((item: any, idx: number) => (
                        <tr key={idx}>
                          <td>{idx + 1}</td>
                          <td style={{ fontWeight: 'bold' }}>{item.productName || 'صنف غير معروف'}</td>
                          <td>{item.quantity}</td>
                          <td>{new Intl.NumberFormat('en-US').format(item.unitPrice || 0)} د.ع</td>
                          <td style={{ color: "var(--primary)", fontWeight: "bold" }}>
                            {new Intl.NumberFormat('en-US').format((item.quantity || 0) * (item.unitPrice || 0))} د.ع
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>لا توجد أصناف في السلة لهذا الطلب</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Operations Log Timeline */}
              <div style={{ marginTop: '2rem', borderTop: '1px solid var(--border)', paddingTop: '1rem' }}>
                <h3 style={{ margin: '0 0 1rem 0', fontSize: '1.1rem', color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <span>🕒</span> سجل عمليات الطلب
                </h3>
                {isFetchingLogs ? (
                  <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', textAlign: 'center' }}>جاري تحميل السجل...</p>
                ) : orderLogs.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
                    {orderLogs.map((log: any, index: number) => {
                      const dateObj = parseLogDate(log.timestamp);
                      const dateStr = dateObj.toLocaleDateString('en-GB');
                      const timeStr = dateObj.toLocaleTimeString('en-US', { hour: 'numeric', minute: 'numeric', hour12: true });

                      // Determine category styling
                      const isDelivery = log.action?.includes('شركة') || log.action?.includes('تلقائي') || log.action?.includes('البرق') || log.action?.includes('جيني') || log.action?.includes('مزامنة') || log.employeeName?.includes('شركة') || log.employeeName?.includes('البرق') || log.employeeName?.includes('جيني');
                      const isFinance = log.action?.includes('سعر') || log.action?.includes('خزينة') || log.action?.includes('الخزينة') || log.action?.includes('تسوية') || log.action?.includes('مبلغ');
                      const isManualEdit = log.action?.includes('تعديل يدوي') || log.action?.includes('تعديل طلب');
                      const isCreate = log.action?.includes('إنشاء');
                      const isStatus = log.action?.includes('حالة');
                      const isCancelOrReturn = log.action?.includes('إلغاء') || log.action?.includes('راجع');

                      let dotColor = '#3b82f6';
                      let authorBg = 'rgba(16, 185, 129, 0.1)';
                      let authorColor = '#10b981';
                      let authorIcon = '👤';
                      let actionBadgeBg = 'rgba(59, 130, 246, 0.12)';
                      let actionBadgeColor = '#60a5fa';

                      if (isDelivery) {
                        dotColor = '#a855f7';
                        authorBg = 'rgba(168, 85, 247, 0.15)';
                        authorColor = '#c084fc';
                        authorIcon = '🤖';
                        actionBadgeBg = 'rgba(168, 85, 247, 0.15)';
                        actionBadgeColor = '#c084fc';
                      } else if (isFinance) {
                        dotColor = '#10b981';
                        authorBg = 'rgba(16, 185, 129, 0.15)';
                        authorColor = '#34d399';
                        authorIcon = '🏦';
                        actionBadgeBg = 'rgba(16, 185, 129, 0.15)';
                        actionBadgeColor = '#34d399';
                      } else if (isManualEdit) {
                        dotColor = '#f59e0b';
                        authorBg = 'rgba(245, 158, 11, 0.15)';
                        authorColor = '#fbbf24';
                        authorIcon = '✍️';
                        actionBadgeBg = 'rgba(245, 158, 11, 0.15)';
                        actionBadgeColor = '#fbbf24';
                      } else if (isCreate) {
                        dotColor = '#0ea5e9';
                        authorBg = 'rgba(14, 165, 233, 0.15)';
                        authorColor = '#38bdf8';
                        authorIcon = '📦';
                        actionBadgeBg = 'rgba(14, 165, 233, 0.15)';
                        actionBadgeColor = '#38bdf8';
                      } else if (isCancelOrReturn) {
                        dotColor = '#ef4444';
                        authorBg = 'rgba(239, 68, 68, 0.15)';
                        authorColor = '#f87171';
                        authorIcon = '⚠️';
                        actionBadgeBg = 'rgba(239, 68, 68, 0.15)';
                        actionBadgeColor = '#f87171';
                      } else if (isStatus) {
                        dotColor = '#d946ef';
                        authorBg = 'rgba(217, 70, 239, 0.15)';
                        authorColor = '#e879f9';
                        authorIcon = '🔄';
                        actionBadgeBg = 'rgba(217, 70, 239, 0.15)';
                        actionBadgeColor = '#e879f9';
                      }

                      const detailItems = typeof log.details === 'string' && log.details.includes(' • ')
                        ? log.details.split(' • ').map((s: string) => s.trim()).filter(Boolean)
                        : null;

                      return (
                        <div key={log.id || `${log.action}-${index}`} style={{ display: 'flex', gap: '1rem', alignItems: 'flex-start' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: '85px', marginTop: '0.2rem' }}>
                            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 'bold' }}>{timeStr}</span>
                            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{dateStr}</span>
                          </div>
                          <div style={{ width: '2px', backgroundColor: 'var(--border)', alignSelf: 'stretch', margin: '0 0.5rem', position: 'relative' }}>
                            <div style={{ position: 'absolute', top: '0.5rem', left: '-4px', width: '10px', height: '10px', borderRadius: '50%', backgroundColor: dotColor, boxShadow: `0 0 8px ${dotColor}` }}></div>
                          </div>
                          <div style={{ backgroundColor: 'var(--bg-secondary)', padding: '0.85rem', borderRadius: '0.6rem', flexGrow: 1, border: '1px solid var(--border)', boxShadow: '0 2px 6px rgba(0,0,0,0.1)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                              <span style={{ fontSize: '0.88rem', fontWeight: 'bold', color: actionBadgeColor, backgroundColor: actionBadgeBg, padding: '0.2rem 0.6rem', borderRadius: '0.4rem', border: `1px solid ${actionBadgeColor}33` }}>
                                {log.action}
                              </span>
                              <span style={{ fontSize: '0.78rem', color: authorColor, backgroundColor: authorBg, padding: '0.15rem 0.6rem', borderRadius: '1rem', fontWeight: '500' }}>
                                {authorIcon} {log.employeeName}
                              </span>
                            </div>

                            {detailItems ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginTop: '0.4rem' }}>
                                {detailItems.map((item: string, i: number) => (
                                  <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: '0.4rem', fontSize: '0.84rem', color: 'var(--text)' }}>
                                    <span style={{ color: dotColor, fontWeight: 'bold', lineHeight: '1.2' }}>▪</span>
                                    <span style={{ lineHeight: '1.4' }}>{item}</span>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)', lineHeight: '1.45' }}>{log.details}</p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div style={{ backgroundColor: 'var(--bg-secondary)', padding: '1rem', borderRadius: '0.5rem', textAlign: 'center', color: 'var(--text-muted)', border: '1px dashed var(--border)' }}>
                    لا توجد حركات مسجلة لهذا الطلب حتى الآن.
                  </div>
                )}
              </div>
            </div>

            <div className={styles.modalFooter}>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <button
                  className={styles.controlButton}
                  style={{ backgroundColor: '#0284c7', color: '#fff', fontWeight: 'bold', padding: '0.55rem 1rem', borderRadius: '8px', display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.9rem' }}
                  onClick={() => handlePrintLabels('100x150', false, [selectedOrder])}
                  title="طباعة وصل استلام لهذا الطلب"
                >
                  <span>🖨️</span> طباعة وصل الوساطة
                </button>
              </div>
              <div className={styles.notesSection}>
                {selectedOrder.notes ? (
                  <><strong>ملاحظات:</strong> {selectedOrder.notes}</>
                ) : (
                  <span style={{ opacity: 0.5 }}>لا توجد ملاحظات</span>
                )}
              </div>
              <div className={styles.totalHighlight}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', textAlign: 'left' }}>
                  {(() => {
                    const financials = getOrderFinancials(selectedOrder);
                    return (
                      <>
                        {financials.isAdjusted && financials.oldNet !== null && (
                          <div style={{ display: 'flex', justifyContent: 'space-between', width: '220px', backgroundColor: 'rgba(245, 158, 11, 0.1)', padding: '4px 8px', borderRadius: '4px', border: '1px solid rgba(245, 158, 11, 0.25)' }}>
                            <span style={{ fontSize: '0.85rem', color: '#f59e0b', fontWeight: 'bold' }}>السعر قبل التعديل:</span>
                            <span style={{ fontSize: '0.85rem', color: '#ef4444', textDecoration: 'line-through', fontWeight: 'bold' }}>
                              {new Intl.NumberFormat('en-US').format(financials.oldNet)} د.ع
                            </span>
                          </div>
                        )}
                        <div style={{ display: 'flex', justifyContent: 'space-between', width: '220px' }}>
                          <span style={{ fontSize: '0.9rem', color: 'var(--text-muted)' }}>المبلغ الكلي:</span>
                          <span style={{ fontSize: '0.9rem', fontWeight: 'bold' }}>
                            {new Intl.NumberFormat('en-US').format(financials.currentTotal)} د.ع
                          </span>
                        </div>
                        {selectedOrder.deliveryCost > 0 && (
                          <div style={{ display: 'flex', justifyContent: 'space-between', width: '220px' }}>
                            <span style={{ fontSize: '0.9rem', color: '#f59e0b' }}>أجرة التوصيل:</span>
                            <span style={{ fontSize: '0.9rem', color: '#f59e0b' }}>{new Intl.NumberFormat('en-US').format(selectedOrder.deliveryCost)} د.ع</span>
                          </div>
                        )}
                        <div style={{ display: 'flex', justifyContent: 'space-between', width: '220px', borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: '0.5rem' }}>
                          <span style={{ fontWeight: 'bold' }}>المبلغ الصافي:</span>
                          <span style={{ fontWeight: 'bold', color: financials.isAdjusted ? '#10b981' : 'var(--primary)' }}>
                            {new Intl.NumberFormat('en-US').format(financials.currentNet)} د.ع
                          </span>
                        </div>
                      </>
                    );
                  })()}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Optional: Edit Order Modal */}
      {editingOrder && (() => {
        const originalOrder = orders.find(o => o.id === editingOrder.id);
        const isPartiallyLocked = originalOrder?.status === 'shipped';
        const lockedInputStyle = isPartiallyLocked ? { backgroundColor: '#1e293b', color: '#94a3b8', cursor: 'not-allowed' } : {};

        return (
          <div className={styles.modalOverlay} onClick={() => setEditingOrder(null)}>
            <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '900px', width: '95%', backgroundColor: 'var(--surface)' }}>
              <div className={styles.modalHeader}>
                <h2>✏️ تعديل الطلب <span style={{ color: 'var(--primary)', fontSize: '1rem', marginRight: '0.5rem' }}>#{editingOrder.id.slice(-6).toUpperCase()}</span></h2>
                <button className={styles.closeButton} onClick={() => setEditingOrder(null)}>×</button>
              </div>
              <div className={styles.modalBody}>
                <form onSubmit={saveOrderUpdates} style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                  <div style={{ display: 'flex', gap: '2rem', flexWrap: 'wrap' }}>

                    {/* Right Column: Customer Details */}
                    <div style={{ flex: 1, minWidth: '300px', display: 'flex', flexDirection: 'column', gap: '1rem', borderInlineEnd: '1px solid rgba(255,255,255,0.08)', paddingInlineEnd: '1.5rem' }}>
                      <h3 style={{ color: 'var(--primary)', borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: '0.5rem', marginBottom: '0.5rem' }}>👤 بيانات الصفحة / الموظف</h3>
                      <div className={styles.formGroup}>
                        <label className={styles.label}>الموظف اللي حجز الطلب (الصفحة)</label>
                        <select
                          className={styles.input}
                          value={editingOrder.bookingEmployeeName || ''}
                          onChange={e => setEditingOrder({ ...editingOrder, bookingEmployeeName: e.target.value })}
                          required
                          disabled={isPartiallyLocked}
                          style={lockedInputStyle}
                        >
                          <option value="">-- اختر الصفحة أو الموظف --</option>
                          {employeesList.map((name, idx) => (
                            <option key={idx} value={name}>{name}</option>
                          ))}
                        </select>
                      </div>
                      <div className={styles.formGroup}>
                        <label className={styles.label}>رقم الهاتف</label>
                        <input
                          type="text"
                          className={styles.input}
                          value={editingOrder.customerPhone || editingOrder.phone || ''}
                          onChange={e => setEditingOrder({ ...editingOrder, customerPhone: e.target.value, phone: e.target.value })}
                          required
                        />
                      </div>
                      <div className={styles.formGroup}>
                        <label className={styles.label}>رقم الهاتف الثاني (اختياري)</label>
                        <input
                          type="text"
                          className={styles.input}
                          value={editingOrder.customerPhone2 || editingOrder.phone2 || ''}
                          onChange={e => setEditingOrder({ ...editingOrder, customerPhone2: e.target.value, phone2: e.target.value })}
                        />
                      </div>
                      <div style={{ display: 'flex', gap: '1rem' }}>
                        <div className={styles.formGroup} style={{ flex: 1, position: 'relative' }}>
                          <label className={styles.label}>المحافظة</label>
                          <div className={styles.searchableSelectContainer}>
                            <input
                              type="text"
                              className={styles.input}
                              placeholder="اختر المحافظة أو اكتب للبحث"
                              value={editingOrder.governorate || ''}
                              onChange={e => setEditingOrder({ ...editingOrder, governorate: e.target.value })}
                              onFocus={() => setShowGovDropdownEdit(true)}
                              onBlur={() => setTimeout(() => setShowGovDropdownEdit(false), 200)}
                            />
                            <div className={styles.selectArrow}>▼</div>
                          </div>
                          {showGovDropdownEdit && (
                            <ul className={styles.dropdownList}>
                              {governoratesList
                                .filter(g => g.includes(editingOrder.governorate || ''))
                                .map((gov, idx) => (
                                  <li
                                    key={idx}
                                    className={styles.dropdownItem}
                                    onClick={() => {
                                      setEditingOrder({ ...editingOrder, governorate: gov });
                                      setShowGovDropdownEdit(false);
                                    }}
                                  >
                                    {gov}
                                  </li>
                                ))
                              }
                              {governoratesList.filter(g => g.includes(editingOrder.governorate || '')).length === 0 && (
                                <li className={styles.noResults}>لا توجد نتائج تطابق بحثك</li>
                              )}
                            </ul>
                          )}
                        </div>
                        <div className={styles.formGroup} style={{ flex: 1 }}>
                          <label className={styles.label}>المنطقة</label>
                          <input type="text" className={styles.input} value={editingOrder.region || ''} onChange={e => setEditingOrder({ ...editingOrder, region: e.target.value })} disabled={isPartiallyLocked} style={lockedInputStyle} />
                        </div>
                      </div>
                      <div className={styles.formGroup}>
                        <label className={styles.label}>الحالة</label>
                        <select className={styles.input} value={editingOrder.status} onChange={e => setEditingOrder({ ...editingOrder, status: e.target.value })} disabled={isPartiallyLocked} style={lockedInputStyle}>
                          <option value="pending">قيد الانتظار (pending)</option>
                          <option value="in_progress">قيد التنفيذ (in_progress)</option>
                          <option value="backordered">بانتظار المخزون (backordered)</option>
                          <option value="processing">قيد المعالجة (processing)</option>
                          <option value="shipped">مشحون (shipped)</option>
                          <option value="delivered">مكتمل (delivered)</option>
                          <option value="partial">واصل جزئي (partial)</option>
                          <option value="cancelled">ملغي (cancelled)</option>
                          <option value="returned">راجع (returned)</option>
                        </select>
                      </div>
                      <div className={styles.formGroup}>
                        <label className={styles.label}>اسم الموظف (موظف الحجز)</label>
                        <select
                          className={styles.input}
                          value={editingOrder.bookingEmployeeName || ''}
                          onChange={e => setEditingOrder({ ...editingOrder, bookingEmployeeName: e.target.value })}
                          disabled={isPartiallyLocked}
                          style={lockedInputStyle}
                        >
                          <option value="">-- اختر الموظف --</option>
                          {employeesList.map((name, idx) => (
                            <option key={idx} value={name}>{name}</option>
                          ))}
                        </select>
                      </div>
                      <div className={styles.formGroup}>
                        <label className={styles.label}>شركة الشحن</label>
                        <select
                          className={styles.input}
                          value={editingOrder.shippingCompany || ''}
                          onChange={e => setEditingOrder({ ...editingOrder, shippingCompany: e.target.value })}
                          disabled={isPartiallyLocked}
                          style={lockedInputStyle}
                        >
                          <option value="">-- اختر شركة الشحن --</option>
                          {shippingCompanies.map((c, idx) => (
                            <option key={idx} value={c.name}>{c.name}</option>
                          ))}
                        </select>
                      </div>
                      <div className={styles.formGroup}>
                        <label className={styles.label}>الملاحظات</label>
                        <textarea className={styles.input} value={editingOrder.notes || ''} onChange={e => setEditingOrder({ ...editingOrder, notes: e.target.value })} rows={2}></textarea>
                      </div>
                    </div>

                    {/* Left Column: Cart / Items */}
                    <div style={{ flex: 1.2, minWidth: '350px', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                      <h3 style={{ color: '#10b981', borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: '0.5rem', marginBottom: '0.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span>🛒 سلة المشتريات</span>
                        <span style={{ fontSize: '1rem', color: '#10b981', background: 'rgba(16,185,129,0.1)', padding: '0.2rem 0.6rem', borderRadius: '4px', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          المجموع:
                          <input
                            type="number"
                            value={(editingOrder.totalAmount || 0) + (editingOrder.deliveryCost || 0)}
                            onChange={(e) => setEditingOrder({ ...editingOrder, totalAmount: Number(e.target.value) - (editingOrder.deliveryCost || 0) })}
                            style={{ width: '90px', background: 'transparent', border: 'none', borderBottom: '1px dashed rgba(16,185,129,0.5)', color: '#10b981', outline: 'none', padding: '0.1rem', textAlign: 'center', fontWeight: 'bold', fontSize: '1.1rem' }}
                          />
                          د.ع
                        </span>
                      </h3>

                      {/* Product Search Input inside Modal */}
                      <div className={styles.formGroup} style={{ position: 'relative' }}>
                        <label className={styles.label}>إضافة منتجات للطلب</label>
                        <div className={styles.searchableSelectContainer}>
                          <input
                            type="text"
                            className={styles.input}
                            placeholder="ابحث بالاسم أو الباركود لإضافة منتج..."
                            value={searchQueryEdit}
                            onChange={e => {
                              setSearchQueryEdit(e.target.value);
                              setShowProductDropdownEdit(true);
                            }}
                            onFocus={() => setShowProductDropdownEdit(true)}
                            onBlur={() => setTimeout(() => setShowProductDropdownEdit(false), 250)}
                          />
                          {searchQueryEdit && (
                            <button
                              type="button"
                              onClick={() => { setSearchQueryEdit(''); setShowProductDropdownEdit(false); }}
                              style={{ position: 'absolute', left: '0.75rem', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: '1.1rem' }}
                            >
                              ×
                            </button>
                          )}
                        </div>
                        {showProductDropdownEdit && searchQueryEdit.trim() !== '' && (
                          <ul className={styles.dropdownList} style={{ width: '100%' }}>
                            {filteredProductsEdit.map(product => (
                              <li
                                key={product.id}
                                className={styles.dropdownItem}
                                onClick={() => addProductToEditingOrder(product)}
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
                                  <span>{product.name}</span>
                                  <span style={{ color: '#10b981', fontWeight: 'bold' }}>
                                    {product.units && product.units.length > 0 ? `${product.units[0].selling} د.ع` : '---'}
                                  </span>
                                </div>
                              </li>
                            ))}
                            {filteredProductsEdit.length === 0 && (
                              <li className={styles.noResults}>لا توجد نتائج تطابق بحثك</li>
                            )}
                          </ul>
                        )}
                      </div>

                      {/* Cart Items List */}
                      <div style={{ maxHeight: '280px', overflowY: 'auto', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '6px', backgroundColor: 'rgba(0,0,0,0.1)' }}>
                        {(editingOrder.items || []).length === 0 ? (
                          <div style={{ padding: '2rem', textAlign: 'center', color: '#94a3b8' }}>السلة فارغة حالياً</div>
                        ) : (
                          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead>
                              <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)', backgroundColor: 'rgba(255,255,255,0.02)' }}>
                                <th style={{ padding: '0.5rem', textAlign: 'right', fontSize: '0.85rem', color: '#94a3b8' }}>المنتج</th>
                                <th style={{ padding: '0.5rem', textAlign: 'center', fontSize: '0.85rem', color: '#94a3b8', width: '90px' }}>السعر</th>
                                <th style={{ padding: '0.5rem', textAlign: 'center', fontSize: '0.85rem', color: '#94a3b8', width: '100px' }}>الكمية</th>
                                <th style={{ padding: '0.5rem', textAlign: 'left', fontSize: '0.85rem', color: '#94a3b8', width: '40px' }}></th>
                              </tr>
                            </thead>
                            <tbody>
                              {(editingOrder.items || []).map((item: any, idx: number) => (
                                <tr key={idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                                  <td style={{ padding: '0.5rem', fontSize: '0.9rem' }}>
                                    <div style={{ fontWeight: 'bold' }}>{item.productName}</div>
                                  </td>
                                  <td style={{ padding: '0.3rem', textAlign: 'center' }}>
                                    <input
                                      type="number"
                                      value={item.unitPrice || 0}
                                      onChange={e => updateEditingOrderItemPrice(item.productId, Number(e.target.value))}
                                      style={{
                                        width: '100%',
                                        backgroundColor: 'var(--background)',
                                        border: '1px solid var(--border)',
                                        color: '#ffffff',
                                        padding: '0.2rem',
                                        borderRadius: '4px',
                                        textAlign: 'center',
                                        fontSize: '0.85rem'
                                      }}
                                    />
                                  </td>
                                  <td style={{ padding: '0.3rem', textAlign: 'center' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.25rem' }}>
                                      <button
                                        type="button"
                                        onClick={() => updateEditingOrderItemQuantity(item.productId, item.quantity - 1)}
                                        style={{ width: '20px', height: '20px', backgroundColor: '#3b82f6', color: '#fff', border: 'none', borderRadius: '3px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold' }}
                                      >
                                        -
                                      </button>
                                      <input
                                        type="number"
                                        value={item.quantity || 1}
                                        onChange={e => updateEditingOrderItemQuantity(item.productId, Number(e.target.value))}
                                        style={{
                                          width: '40px',
                                          backgroundColor: 'var(--background)',
                                          border: '1px solid var(--border)',
                                          color: '#ffffff',
                                          padding: '0.2rem',
                                          borderRadius: '4px',
                                          textAlign: 'center',
                                          fontSize: '0.85rem'
                                        }}
                                      />
                                      <button
                                        type="button"
                                        onClick={() => updateEditingOrderItemQuantity(item.productId, item.quantity + 1)}
                                        style={{ width: '20px', height: '20px', backgroundColor: '#3b82f6', color: '#fff', border: 'none', borderRadius: '3px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold' }}
                                      >
                                        +
                                      </button>
                                    </div>
                                  </td>
                                  <td style={{ padding: '0.5rem', textAlign: 'center' }}>
                                    <button
                                      type="button"
                                      onClick={() => removeProductFromEditingOrder(item.productId)}
                                      style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: '1.1rem' }}
                                      title="حذف المنتج"
                                    >
                                      🗑️
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    </div>
                  </div>

                  <div style={{ marginTop: '1.5rem', display: 'flex', justifyContent: 'flex-end', gap: '1rem', borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '1rem' }}>
                    <button type="button" className={styles.controlButton} onClick={() => setEditingOrder(null)}>إلغاء</button>
                    <button type="submit" className={styles.routeButton} disabled={isUpdating}>
                      {isUpdating ? 'جاري الحفظ...' : 'حفظ التعديلات'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Basic Notifications & Modals */}
      {notificationModal.show && (
        <div className={styles.modalOverlay}>
          <div className={styles.notificationModal}>
            <div className={styles.notificationContent}>
              <p>{notificationModal.message}</p>
              <button
                className={styles.notificationBtn}
                onClick={() => setNotificationModal({ show: false, message: '' })}
              >
                حسناً
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Shipping Company Selection Modal */}
      {showCompanyModal && (
        <div className={styles.modalOverlay} onClick={() => setShowCompanyModal(false)}>
          <div className={styles.modal} onClick={(e) => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h2>🚚 اختيار شركة الشحن</h2>
              <button
                className={styles.closeButton}
                onClick={() => setShowCompanyModal(false)}
              >
                ×
              </button>
            </div>

            <div className={styles.modalBody}>
              <div className={styles.companyList} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {shippingCompanies.length === 0 ? (
                  <div style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>
                    لم تقم بإضافة أي شركة شحن في الإعدادات. يرجى إضافتها من "إدارة شركات الشحن".
                  </div>
                ) : (
                  shippingCompanies.map((company) => (
                    <button
                      key={company.id}
                      className={styles.companyCard}
                      onClick={() => handleCompanySelection(company)}
                      disabled={isSendingToDelivery}
                      style={{
                        background: 'var(--background)',
                        border: company.apiIntegration ? '1.5px solid rgba(16, 185, 129, 0.4)' : '1.5px solid var(--border)',
                        cursor: isSendingToDelivery ? 'not-allowed' : 'pointer',
                        width: '100%',
                        textAlign: 'right',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        opacity: isSendingToDelivery ? 0.65 : 1,
                        padding: '0.9rem 1.1rem',
                        borderRadius: '12px',
                        fontFamily: 'inherit',
                        transition: 'all 0.2s ease'
                      }}
                    >
                      <div className={styles.companyInfo} style={{ display: 'flex', alignItems: 'center', gap: '0.9rem' }}>
                        <div
                          className={styles.companyIcon}
                          style={{
                            fontSize: '1.45rem',
                            width: '44px',
                            height: '44px',
                            borderRadius: '12px',
                            background: company.apiIntegration ? 'rgba(16, 185, 129, 0.14)' : 'rgba(139, 92, 246, 0.12)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0
                          }}
                        >
                          {company.apiIntegration ? '⚡' : '🚚'}
                        </div>
                        <div className={styles.companyDetails} style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                          <span className={styles.companyName} style={{ fontWeight: 800, fontSize: '1.08rem', color: 'var(--text-main)' }}>{company.name}</span>
                          <span className={styles.companyDesc} style={{ fontSize: '0.84rem', fontWeight: company.apiIntegration ? 700 : 500, color: company.apiIntegration ? '#059669' : 'var(--text-muted)' }}>
                            {company.apiIntegration ? `إرسال تلقائي عبر API (${company.apiIntegration})` : 'بدون ربط API (ترحيل في النظام فقط)'}
                          </span>
                        </div>
                      </div>
                      {isSendingToDelivery ? (
                        <div style={{ width: '20px', height: '20px', border: '2.5px solid #059669', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 1s linear infinite' }}></div>
                      ) : (
                        <div className={styles.routeIcon} style={{ color: 'var(--primary)', fontWeight: 800, fontSize: '1.1rem' }}>←</div>
                      )}
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Print Options Modal */}
      {printModalState.show && (
        <div className={styles.modalOverlay} onClick={() => setPrintModalState({ show: false, size: '' })}>
          <div className={styles.modal} onClick={(e) => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h2>🖨️ خيارات الطباعة</h2>
              <button
                className={styles.closeButton}
                onClick={() => setPrintModalState({ show: false, size: '' })}
              >
                ×
              </button>
            </div>

            <div className={styles.modalBody}>
              {/* Store Name Selection for Waybills */}
              <div style={{
                background: 'var(--background)',
                border: '1.5px solid var(--border)',
                borderRadius: '12px',
                padding: '12px 14px',
                marginBottom: '1rem',
                textAlign: 'right'
              }}>
                <div style={{ fontSize: '0.92rem', fontWeight: 800, color: 'var(--text-main)', marginBottom: '10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span>🏷️</span>
                    <span>اسم المتجر على البوليصة (الوصل):</span>
                  </div>
                  {printStoreNameMode === 'auto' && (
                    <span style={{ fontSize: '0.76rem', color: '#059669', background: 'rgba(16, 185, 129, 0.14)', border: '1px solid rgba(16, 185, 129, 0.3)', padding: '2px 8px', borderRadius: '6px', fontWeight: 700 }}>
                      ⚡ تحديد ذكي لكل طلب
                    </span>
                  )}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: printStoreNameMode === 'custom' ? '10px' : '0' }}>
                  <button
                    type="button"
                    onClick={() => {
                      setPrintStoreNameMode('auto');
                      try { localStorage.setItem('waybill_store_name_mode', 'auto'); } catch (_) { }
                    }}
                    style={{
                      padding: '8px 10px',
                      borderRadius: '9px',
                      border: printStoreNameMode === 'auto' ? '1.5px solid #2563eb' : '1px solid var(--border)',
                      background: printStoreNameMode === 'auto' ? 'rgba(37, 99, 235, 0.12)' : 'var(--surface)',
                      color: printStoreNameMode === 'auto' ? '#2563eb' : 'var(--text-muted)',
                      fontWeight: 700,
                      cursor: 'pointer',
                      fontSize: '0.84rem',
                      fontFamily: 'inherit',
                      transition: 'all 0.2s'
                    }}
                  >
                    ⚡ تلقائي حسب صفحة المنتج
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPrintStoreNameMode('custom');
                      try { localStorage.setItem('waybill_store_name_mode', 'custom'); } catch (_) { }
                    }}
                    style={{
                      padding: '8px 10px',
                      borderRadius: '9px',
                      border: printStoreNameMode === 'custom' ? '1.5px solid #059669' : '1px solid var(--border)',
                      background: printStoreNameMode === 'custom' ? 'rgba(16, 185, 129, 0.14)' : 'var(--surface)',
                      color: printStoreNameMode === 'custom' ? '#059669' : 'var(--text-muted)',
                      fontWeight: 700,
                      cursor: 'pointer',
                      fontSize: '0.84rem',
                      fontFamily: 'inherit',
                      transition: 'all 0.2s'
                    }}
                  >
                    ✏️ اسم ثابت مخصص
                  </button>
                </div>

                {printStoreNameMode === 'custom' && (
                  <div style={{ marginTop: '8px' }}>
                    <input
                      type="text"
                      placeholder="اكتب اسم المتجر (مثال: دليلك الطبي)..."
                      value={customPrintStoreName}
                      onChange={(e) => {
                        setCustomPrintStoreName(e.target.value);
                        try { localStorage.setItem('default_waybill_store_name', e.target.value); } catch (_) { }
                      }}
                      style={{
                        width: '100%',
                        padding: '9px 12px',
                        borderRadius: '8px',
                        background: 'var(--surface)',
                        border: '1.5px solid var(--border)',
                        color: 'var(--text-main)',
                        fontFamily: 'inherit',
                        fontSize: '0.9rem',
                        boxSizing: 'border-box'
                      }}
                    />
                  </div>
                )}
              </div>

              <div style={{ padding: '0.5rem', textAlign: 'center', marginBottom: '0.85rem', fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-main)' }}>
                هل تريد طباعة الملصق بالمبلغ الإجمالي أم الصافي؟
              </div>
              <div className={styles.companyList} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                <button
                  className={styles.companyCard}
                  onClick={() => { handlePrintLabels(printModalState.size, true); setPrintModalState({ show: false, size: '' }); }}
                  style={{
                    background: 'rgba(16, 185, 129, 0.12)', border: '1.5px solid #059669',
                    cursor: 'pointer', width: '100%', textAlign: 'center', padding: '0.95rem', borderRadius: '12px',
                    fontFamily: 'inherit', color: '#059669', fontWeight: 800, fontSize: '1.05rem'
                  }}
                >
                  طباعة بالمبلغ الإجمالي (بدون خصم التوصيل)
                </button>
                <button
                  className={styles.companyCard}
                  onClick={() => { handlePrintLabels(printModalState.size, false); setPrintModalState({ show: false, size: '' }); }}
                  style={{
                    background: 'rgba(37, 99, 235, 0.1)', border: '1.5px solid #2563eb',
                    cursor: 'pointer', width: '100%', textAlign: 'center', padding: '0.95rem', borderRadius: '12px',
                    fontFamily: 'inherit', color: '#2563eb', fontWeight: 800, fontSize: '1.05rem'
                  }}
                >
                  طباعة بالمبلغ الصافي (مخصوم منه التوصيل)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {orderToDelete && (
        <div className={styles.modalOverlay} style={{ zIndex: 1200 }}>
          <div className={styles.modal} style={{ maxWidth: '400px', textAlign: 'center' }}>
            <div className={styles.modalHeader}>
              <h2 style={{ color: '#ef4444' }}>⚠️ تأكيد الحذف</h2>
              <button className={styles.closeButton} onClick={() => setOrderToDelete(null)}>×</button>
            </div>
            <div className={styles.modalBody} style={{ padding: '2rem' }}>
              <p>هل أنت متأكد من رغبتك في حذف الطلب رقم:</p>
              <h3 style={{ margin: '1rem 0', color: 'var(--accent-primary)' }}>#{orderToDelete.id.slice(-6).toUpperCase()}</h3>
              <p style={{ fontSize: '0.9rem', opacity: 0.7 }}>باسم الزبون: <strong>{orderToDelete.customerName}</strong></p>
              <p style={{ marginTop: '1rem', color: '#fbbf24', fontSize: '0.85rem' }}>
                سيتم إعادة المواد المرتبطة بهذا الطلب إلى المخزن تلقائياً.
              </p>
            </div>
            <div className={styles.modalFooter} style={{ display: 'flex', gap: '1rem', justifyContent: 'center' }}>
              <button
                className={styles.submitButton}
                style={{ background: '#ef4444' }}
                onClick={confirmDeleteOrder}
                disabled={isUpdating}
              >
                {isUpdating ? 'جاري الحذف...' : 'نعم، حذف'}
              </button>
              <button
                className={styles.cancelButton}
                onClick={() => setOrderToDelete(null)}
                disabled={isUpdating}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Delete Modal */}
      {showBulkDeleteModal && (
        <div className={styles.modalOverlay} onClick={() => setShowBulkDeleteModal(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h2>⚠️ تأكيد الحذف الجماعي</h2>
              <button className={styles.closeButton} onClick={() => setShowBulkDeleteModal(false)}>×</button>
            </div>
            <div className={styles.modalBody} style={{ padding: '2rem' }}>
              <p style={{ fontSize: '1.1rem', marginBottom: '1rem' }}>هل أنت متأكد من رغبتك في حذف:</p>
              <div style={{
                background: 'rgba(239, 68, 68, 0.1)',
                padding: '1.5rem',
                borderRadius: '12px',
                border: '1px solid rgba(239, 68, 68, 0.2)',
                marginBottom: '1.5rem'
              }}>
                <span style={{ fontSize: '2.5rem', fontWeight: '900', color: '#ef4444' }}>{selectedOrderIds.length}</span>
                <p style={{ fontWeight: 'bold', marginTop: '0.5rem' }}>طلبات محددة</p>
              </div>
              <p style={{ fontSize: '0.9rem', color: '#fbbf24' }}>
                سيتم حذف هذه الطلبات نهائياً من النظام وإعادة جميع المواد المرتبطة بها إلى المخزن تلقائياً. هذه العملية لا يمكن التراجع عنها.
              </p>
            </div>
            <div className={styles.modalFooter} style={{ display: 'flex', gap: '1rem', justifyContent: 'center' }}>
              <button
                className={styles.submitButton}
                style={{ background: '#ef4444', flex: 1 }}
                onClick={confirmBulkDelete}
                disabled={isUpdating}
              >
                {isUpdating ? 'جاري الحذف...' : 'نعم، احذف الكل'}
              </button>
              <button
                className={styles.cancelButton}
                style={{ flex: 1 }}
                onClick={() => setShowBulkDeleteModal(false)}
                disabled={isUpdating}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Returns Receiver Modal */}
      {showReturnsModal && (
        <div className={styles.modalOverlay} onClick={() => setShowReturnsModal(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '600px', width: '90%' }}>
            <div className={styles.modalHeader}>
              <h2>📦 استلام الراجع (المخزن)</h2>
              <button className={styles.closeButton} onClick={() => setShowReturnsModal(false)}>×</button>
            </div>
            <div className={styles.modalBody} style={{ padding: '1.5rem' }}>
              <div style={{ marginBottom: '1rem', textAlign: 'center' }}>
                <p style={{ color: '#94a3b8', marginBottom: '1rem' }}>
                  قم بمسح الباركود باستخدام القارئ أو إدخال رقم الطلب يدوياً. سيتم تسجيل الطلب كـ "راجع مستلم بالمخزن" وستعود البضاعة للمخزون فوراً.
                </p>
                <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center', marginBottom: '1rem' }}>
                  <input
                    ref={returnsScannerInputRef}
                    type="text"
                    placeholder="امسح الباركود هنا أو اكتب المعرف..."
                    value={returnsScannerInput}
                    onChange={(e) => setReturnsScannerInput(e.target.value)}
                    disabled={isReceivingReturn}
                    style={{
                      padding: '0.8rem',
                      borderRadius: '8px',
                      border: '1px solid rgba(255,255,255,0.1)',
                      backgroundColor: 'rgba(255,255,255,0.05)',
                      color: 'white',
                      width: '70%',
                      fontSize: '1.1rem',
                      textAlign: 'center'
                    }}
                  />
                  <button
                    onClick={() => handleReturnScan(returnsScannerInput)}
                    disabled={isReceivingReturn || !returnsScannerInput.trim()}
                    style={{
                      padding: '0.8rem 1.5rem',
                      borderRadius: '8px',
                      border: 'none',
                      backgroundColor: '#3b82f6',
                      color: 'white',
                      fontWeight: 'bold',
                      cursor: isReceivingReturn || !returnsScannerInput.trim() ? 'not-allowed' : 'pointer',
                      opacity: isReceivingReturn || !returnsScannerInput.trim() ? 0.5 : 1
                    }}
                  >
                    {isReceivingReturn ? 'جاري...' : 'استلام'}
                  </button>
                </div>
              </div>

              {/* Recently scanned returns list */}
              {recentlyReceivedReturns.length > 0 && (
                <div style={{ marginTop: '2rem' }}>
                  <h3 style={{ fontSize: '1.1rem', borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '0.5rem', marginBottom: '1rem' }}>
                    ✅ المرتجعات المستلمة للتو ({recentlyReceivedReturns.length}):
                  </h3>
                  <div style={{ maxHeight: '200px', overflowY: 'auto' }}>
                    <table className={styles.table} style={{ fontSize: '0.9rem' }}>
                      <thead>
                        <tr>
                          <th>رقم الطلب</th>
                          <th>اسم الزبون</th>
                          <th>المبلغ</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recentlyReceivedReturns.map(o => (
                          <tr key={o.id} style={{ backgroundColor: 'rgba(16, 185, 129, 0.1)' }}>
                            <td style={{ fontWeight: 'bold' }}>{o.id.slice(-6).toUpperCase()}</td>
                            <td>{o.customerName}</td>
                            <td>{o.totalAmount.toLocaleString()} دينار</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Bulk Status Update Modal */}
      {showBulkStatusModal && (
        <div className={styles.modalOverlay} onClick={() => { setShowBulkStatusModal(false); setBulkStatusValue(''); }}>
          <div className={styles.modal} onClick={e => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h2>🔄 تأكيد التحديث الجماعي للحالة</h2>
              <button className={styles.closeButton} onClick={() => { setShowBulkStatusModal(false); setBulkStatusValue(''); }}>×</button>
            </div>
            <div className={styles.modalBody} style={{ padding: '2rem', textAlign: 'center' }}>
              <p style={{ fontSize: '1.1rem', marginBottom: '1rem' }}>
                هل أنت متأكد من تغيير حالة <strong>{selectedOrderIds.length}</strong> طلبات إلى <br />
                <span style={{
                  display: 'inline-block',
                  marginTop: '1rem',
                  padding: '0.5rem 1.5rem',
                  borderRadius: '2rem',
                  backgroundColor: statusMap[bulkStatusValue]?.bg || '#f1f5f9',
                  color: statusMap[bulkStatusValue]?.color || '#333',
                  fontWeight: 'bold',
                  fontSize: '1.2rem'
                }}>
                  {statusMap[bulkStatusValue]?.label}
                </span>
                ؟
              </p>
              {(bulkStatusValue === 'cancelled' || bulkStatusValue === 'returned' || bulkStatusValue === 'returned_agent' || bulkStatusValue === 'returned_warehouse') && (
                <p style={{ color: '#fbbf24', fontSize: '0.9rem', marginTop: '1rem' }}>
                  ملاحظة: سيتم إرجاع المواد للمخزن تلقائياً.
                </p>
              )}
              {(bulkStatusValue === 'delivered' || bulkStatusValue === 'shipped' || bulkStatusValue === 'partial') && (
                <div style={{ marginTop: '1.5rem', textAlign: 'right', backgroundColor: 'var(--surface-hover)', padding: '1rem', borderRadius: '8px', border: '1px solid var(--border)' }}>
                  <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: 'bold', color: 'var(--text-main)' }}>
                    أي شركة توصيل استلمت/سلمت هذا الطلب؟ {bulkStatusValue === 'shipped' && <span style={{ color: '#ef4444' }}>* إجباري</span>}
                  </label>
                  <select
                    className={styles.input}
                    value={deliveryCompany}
                    onChange={(e) => {
                      setDeliveryCompany(e.target.value);
                      if (e.target.value !== 'أخرى') setCustomDeliveryCompany('');
                    }}
                  >
                    <option value="">-- حدد الشركة --</option>
                    {shippingCompanies.map(c => (
                      <option key={c.id} value={c.name}>{c.name}</option>
                    ))}
                    <option value="أخرى">أخرى...</option>
                  </select>
                  {deliveryCompany === 'أخرى' && (
                    <input
                      type="text"
                      className={styles.input}
                      style={{ marginTop: '0.5rem' }}
                      placeholder="اكتب اسم الشركة..."
                      value={customDeliveryCompany}
                      onChange={(e) => setCustomDeliveryCompany(e.target.value)}
                    />
                  )}
                </div>
              )}
            </div>
            <div className={styles.modalFooter} style={{ display: 'flex', gap: '1rem', justifyContent: 'center' }}>
              <button
                className={styles.submitButton}
                onClick={() => confirmBulkStatusChange()}
                disabled={isUpdating || ((bulkStatusValue === 'delivered' || bulkStatusValue === 'shipped' || bulkStatusValue === 'partial') && (!deliveryCompany || (deliveryCompany === 'أخرى' && !customDeliveryCompany)))}
                style={{ flex: 1, opacity: ((bulkStatusValue === 'delivered' || bulkStatusValue === 'shipped' || bulkStatusValue === 'partial') && !deliveryCompany) ? 0.5 : 1 }}
              >
                {isUpdating ? 'جاري التحديث...' : 'نعم، تحديث الحالة'}
              </button>
              <button
                className={styles.cancelButton}
                onClick={() => { setShowBulkStatusModal(false); setBulkStatusValue(''); }}
                disabled={isUpdating}
                style={{ flex: 1 }}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Return Receipt Documentation Modal */}
      {showReturnReceiptModal && (
        <div className={styles.modalOverlay} onClick={() => {
          setShowReturnReceiptModal(false);
          setReturnBatchFile(null);
        }}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <div className={styles.modalHeader}>
              <h2>📝 توثيق استلام المرجوعات</h2>
              <button className={styles.closeButton} onClick={() => {
                setShowReturnReceiptModal(false);
                setReturnBatchFile(null);
              }}>×</button>
            </div>
            <div className={styles.modalBody} style={{ padding: '2rem' }}>
              <p style={{ textAlign: 'center', marginBottom: '1.5rem', color: 'var(--text-muted)' }}>
                أنت على وشك تأكيد استلام <strong>{selectedOrderIds.length}</strong> طلبات. يرجى إدخال بيانات التسليم للتوثيق.
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                <div className={styles.formGroup}>
                  <label className={styles.label}>اسم الموظف المستلم <span style={{ color: 'red' }}>*</span></label>
                  <select
                    className={styles.input}
                    value={receiverEmployee}
                    onChange={e => setReceiverEmployee(e.target.value)}
                    required
                  >
                    <option value="">اختر الموظف...</option>
                    {employeesList.map((name, idx) => (
                      <option key={idx} value={name}>{name}</option>
                    ))}
                  </select>
                </div>

                <div className={styles.formGroup}>
                  <label className={styles.label}>اسم/رقم المندوب المُسلّم <span style={{ color: 'red' }}>*</span></label>
                  <input
                    type="text"
                    className={styles.input}
                    placeholder="مثال: علي المندوب أو 077..."
                    value={deliveryAgent}
                    onChange={e => setDeliveryAgent(e.target.value)}
                    required
                  />
                </div>

                <div className={styles.formGroup}>
                  <label className={styles.label}>إرفاق ملف الكشف (Excel أو PDF)</label>
                  <input
                    type="file"
                    className={styles.input}
                    accept=".xlsx,.xls,.pdf"
                    onChange={e => {
                      if (e.target.files && e.target.files.length > 0) {
                        setReturnBatchFile(e.target.files[0]);
                      } else {
                        setReturnBatchFile(null);
                      }
                    }}
                    style={{ padding: '0.5rem', backgroundColor: 'var(--surface)' }}
                  />
                  {returnBatchFile && <small style={{ color: 'var(--accent-primary)', marginTop: '0.5rem', display: 'block' }}>تم اختيار: {returnBatchFile.name}</small>}
                </div>
              </div>
            </div>
            <div className={styles.modalFooter} style={{ display: 'flex', gap: '1rem', justifyContent: 'center' }}>
              <button
                className={styles.submitButton}
                onClick={handleConfirmReturnReceipt}
                disabled={isUpdating || !receiverEmployee || !deliveryAgent || isUploadingFile}
                style={{ flex: 1, backgroundColor: '#f97316' }}
              >
                {isUpdating || isUploadingFile ? 'جاري الحفظ...' : 'تأكيد وحفظ الكشف'}
              </button>
              <button
                className={styles.cancelButton}
                onClick={() => {
                  setShowReturnReceiptModal(false);
                  setReturnBatchFile(null);
                }}
                style={{ flex: 1 }}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Return Batch Details Modal */}
      {selectedReturnBatch && (
        <div className={styles.modalOverlay} onClick={() => setSelectedReturnBatch(null)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '800px' }}>
            <div className={styles.modalHeader}>
              <h2>📦 تفاصيل كشف المرتجعات <span style={{ color: 'var(--primary)', fontSize: '1rem', marginRight: '0.5rem' }}>{selectedReturnBatch.batchId}</span></h2>
              <button className={styles.closeButton} onClick={() => setSelectedReturnBatch(null)}>×</button>
            </div>
            <div className={styles.modalBody} style={{ maxHeight: '60vh', overflowY: 'auto' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginBottom: '2rem', background: 'var(--surface)', padding: '1rem', borderRadius: '8px' }}>
                <div><strong>الموظف المستلم:</strong> {selectedReturnBatch.employeeName}</div>
                <div><strong>المندوب المسلم:</strong> {selectedReturnBatch.driverName}</div>
                <div><strong>تاريخ الكشف:</strong> {selectedReturnBatch.formattedDate}</div>
                <div><strong>إجمالي الطلبات:</strong> {selectedReturnBatch.totalOrders}</div>
                {selectedReturnBatch.fileUrl && (
                  <div style={{ gridColumn: '1 / -1', marginTop: '0.5rem', paddingTop: '0.5rem', borderTop: '1px solid var(--border)' }}>
                    <strong>ملف الكشف المرفق:</strong> <a href={selectedReturnBatch.fileUrl} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent-primary)', textDecoration: 'underline', marginRight: '0.5rem' }}>عرض / تنزيل الملف 📥</a>
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                <span style={{ fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                  {selectedBatchOrderIds.length > 0
                    ? `تم تحديد ${selectedBatchOrderIds.length} طلبات للطباعة`
                    : 'إذا لم تقم بتحديد أي طلب، ستتم طباعة كافة الطلبات في الكشف.'}
                </span>
                <button
                  onClick={() => {
                    if (selectedBatchOrderIds.length === selectedReturnBatch.orders?.length) {
                      setSelectedBatchOrderIds([]);
                    } else {
                      setSelectedBatchOrderIds(selectedReturnBatch.orders?.map((o: any) => o.id) || []);
                    }
                  }}
                  style={{ background: 'transparent', color: 'var(--accent-primary)', border: 'none', cursor: 'pointer', fontWeight: 'bold' }}
                >
                  {selectedBatchOrderIds.length === selectedReturnBatch.orders?.length ? 'إلغاء التحديد' : 'تحديد الكل'}
                </button>
              </div>

              <table className={styles.table}>
                <thead>
                  <tr className={styles.trHead}>
                    <th style={{ width: '40px' }}>تحديد</th>
                    <th>المعرف</th>
                    <th>اسم الزبون</th>
                    <th>المبلغ</th>
                    <th>حالة الطلب</th>
                    <th style={{ width: '60px' }}>تفاصيل</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedReturnBatch.orders?.map((ord: any, idx: number) => {
                    const isSelected = selectedBatchOrderIds.includes(ord.id);
                    return (
                      <tr key={idx} className={styles.tr} style={isSelected ? { backgroundColor: 'var(--surface-hover)' } : {}} onClick={() => {
                        if (isSelected) {
                          setSelectedBatchOrderIds(prev => prev.filter(id => id !== ord.id));
                        } else {
                          setSelectedBatchOrderIds(prev => [...prev, ord.id]);
                        }
                      }}>
                        <td onClick={e => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            className={styles.checkbox}
                            checked={isSelected}
                            onChange={(e) => {
                              if (e.target.checked) setSelectedBatchOrderIds(prev => [...prev, ord.id]);
                              else setSelectedBatchOrderIds(prev => prev.filter(id => id !== ord.id));
                            }}
                          />
                        </td>
                        <td style={{ fontWeight: 'bold' }}>#{ord.id?.slice(-6).toUpperCase()}</td>
                        <td>{ord.customerName}</td>
                        <td>{new Intl.NumberFormat('en-US').format(ord.totalAmount)} د.ع</td>
                        <td>
                          <span style={{
                            padding: '0.2rem 0.5rem',
                            borderRadius: '1rem',
                            backgroundColor: statusMap[getStatusKey(ord)]?.bg || '#f1f5f9',
                            color: statusMap[getStatusKey(ord)]?.color || '#333',
                            fontSize: '0.75rem',
                            fontWeight: 'bold'
                          }}>
                            {statusMap[getStatusKey(ord)]?.label || ord.status}
                          </span>
                        </td>
                        <td onClick={e => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => {
                              const fullOrder = orders.find(o => o.id === ord.id);
                              if (fullOrder) {
                                setSelectedOrder(fullOrder);
                              } else {
                                alert("لم يتم العثور على تفاصيل هذا الطلب.");
                              }
                            }}
                            style={{
                              background: 'none',
                              border: 'none',
                              cursor: 'pointer',
                              fontSize: '1.2rem',
                              padding: '4px'
                            }}
                            title="عرض تفاصيل الطلب كاملة"
                          >
                            👁️
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div className={styles.modalFooter}>
              <button
                className={styles.submitButton}
                onClick={() => {
                  const ordersToPrint = selectedBatchOrderIds.length > 0
                    ? selectedReturnBatch.orders.filter((o: any) => selectedBatchOrderIds.includes(o.id))
                    : selectedReturnBatch.orders;

                  const printContent = `
                    <html dir="rtl">
                    <head>
                      <title>كشف المرتجعات المستلمة</title>
                      <style>
                        body { font-family: Arial, sans-serif; padding: 20px; }
                        table { width: 100%; border-collapse: collapse; margin-top: 20px; }
                        th, td { border: 1px solid #ddd; padding: 8px; text-align: center; }
                        th { background-color: #f2f2f2; }
                        .header { text-align: center; margin-bottom: 20px; }
                      </style>
                    </head>
                    <body>
                      <div class="header">
                        <h2>كشف مرتجعات مستلمة</h2>
                        <p><strong>رقم الكشف:</strong> ${selectedReturnBatch.batchId}</p>
                        <p><strong>المندوب المسلم:</strong> ${selectedReturnBatch.driverName} | <strong>الموظف المستلم:</strong> ${selectedReturnBatch.employeeName}</p>
                        <p><strong>التاريخ:</strong> ${selectedReturnBatch.formattedDate}</p>
                      </div>
                      <table>
                        <thead>
                          <tr>
                            <th>المعرف</th>
                            <th>اسم الزبون</th>
                            <th>المبلغ</th>
                            <th>حالة الطلب</th>
                          </tr>
                        </thead>
                        <tbody>
                          ${ordersToPrint.map((ord: any) => `
                            <tr>
                              <td>#${ord.id?.slice(-6).toUpperCase()}</td>
                              <td>${ord.customerName}</td>
                              <td>${new Intl.NumberFormat('en-US').format(ord.totalAmount)} د.ع</td>
                              <td>${statusMap[getStatusKey(ord)]?.label || ord.status}</td>
                            </tr>
                          `).join('')}
                        </tbody>
                      </table>
                    </body>
                    </html>
                  `;
                  const printWin = window.open('', '_blank');
                  if (printWin) {
                    printWin.document.write(printContent);
                    printWin.document.close();
                    printWin.focus();
                    setTimeout(() => { printWin.print(); printWin.close(); }, 250);
                  }
                }}
                style={{ backgroundColor: '#4b5563' }}
              >
                {selectedBatchOrderIds.length > 0 ? 'طباعة المحدد' : 'طباعة الكشف'}
              </button>
              <button className={styles.cancelButton} onClick={() => setSelectedReturnBatch(null)}>إغلاق</button>
            </div>
          </div>
        </div>
      )}

      {showBulkSelectModal && (
        <div className={styles.modalOverlay} onClick={() => setShowBulkSelectModal(false)}>
          <div className={styles.modalContent} onClick={e => e.stopPropagation()} style={{
            maxWidth: '650px',
            borderRadius: '24px',
            padding: '2.5rem',
            backgroundColor: 'var(--surface)',
            border: '1px solid rgba(0,0,0,0.05)',
            boxShadow: '0 20px 40px -10px rgba(0, 0, 0, 0.15), 0 0 0 1px rgba(0,0,0,0.02)'
          }}>
            <div className={styles.modalHeader} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
              <h3 style={{ margin: 0, color: 'var(--text-main)', fontSize: '1.4rem', fontWeight: '700', letterSpacing: '-0.5px' }}>تحديد متعدد (لصق المعرفات)</h3>
              <button className={styles.closeButton} onClick={() => setShowBulkSelectModal(false)} style={{ background: 'var(--bg-card)', color: 'var(--text-muted)', border: 'none', borderRadius: '50%', width: '36px', height: '36px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.2rem', cursor: 'pointer', transition: 'all 0.2s', boxShadow: '0 2px 5px rgba(0,0,0,0.05)' }} onMouseOver={e => { e.currentTarget.style.background = '#ef4444'; e.currentTarget.style.color = '#fff'; }} onMouseOut={e => { e.currentTarget.style.background = 'var(--bg-card)'; e.currentTarget.style.color = 'var(--text-muted)'; }}>×</button>
            </div>
            <div className={styles.modalBody}>
              <p style={{ color: 'var(--text-muted)', marginBottom: '1.5rem', fontSize: '1rem', lineHeight: '1.6' }}>
                قم بلصق أرقام الطلبات أو المعرفات هنا (يمكنك نسخ عمود كامل من الإكسل ولصقه مباشرة). سيتم تحديد الطلبات المطابقة تلقائياً.
              </p>
              <textarea
                value={bulkSelectText}
                onChange={(e) => {
                  const formatted = e.target.value.replace(/[\s,]+/g, '\n').replace(/^\n/, '');
                  setBulkSelectText(formatted);
                }}
                placeholder="مثال:&#10;206061600027&#10;100209&#10;100208"
                style={{
                  width: '100%',
                  height: '250px',
                  backgroundColor: 'rgba(255, 255, 255, 0.5)',
                  backdropFilter: 'blur(16px)',
                  WebkitBackdropFilter: 'blur(16px)',
                  color: 'var(--text-main)',
                  border: '1px solid rgba(0, 0, 0, 0.08)',
                  borderRadius: '16px',
                  padding: '1.5rem',
                  fontSize: '1.1rem',
                  resize: 'vertical',
                  direction: 'ltr',
                  textAlign: 'left',
                  outline: 'none',
                  fontFamily: 'monospace',
                  boxShadow: 'inset 0 2px 6px rgba(0,0,0,0.02), 0 2px 10px rgba(0,0,0,0.02)',
                  transition: 'all 0.3s'
                }}
                onFocus={(e) => {
                  e.target.style.borderColor = 'var(--primary)';
                  e.target.style.backgroundColor = 'var(--surface)';
                  e.target.style.boxShadow = '0 0 0 4px rgba(139, 92, 246, 0.15), inset 0 2px 6px rgba(0,0,0,0.01)';
                }}
                onBlur={(e) => {
                  e.target.style.borderColor = 'rgba(0, 0, 0, 0.08)';
                  e.target.style.backgroundColor = 'rgba(255, 255, 255, 0.5)';
                  e.target.style.boxShadow = 'inset 0 2px 6px rgba(0,0,0,0.02), 0 2px 10px rgba(0,0,0,0.02)';
                }}
              />
            </div>
            <div className={styles.modalFooter} style={{ display: 'flex', gap: '0.8rem', flexWrap: 'wrap', justifyContent: 'flex-start', paddingTop: '1.5rem', marginTop: '1.5rem' }}>
              <button onClick={handleBulkSelectSubmit} style={{ padding: '0.8rem 1.2rem', backgroundColor: 'var(--primary)', color: '#fff', border: 'none', borderRadius: '10px', fontWeight: 'bold', cursor: 'pointer', flex: 1, boxShadow: '0 4px 12px rgba(139, 92, 246, 0.3)', transition: 'all 0.2s' }}>تحديد الطلبات</button>

              <button onClick={handleBulkSelectAndShow} style={{ padding: '0.8rem 1.2rem', backgroundColor: 'rgba(16, 185, 129, 0.1)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.3)', borderRadius: '10px', fontWeight: 'bold', cursor: 'pointer', flex: 1, transition: 'all 0.2s' }}>إظهار المحددة</button>

              <button onClick={handleBulkSelectInverse} style={{ padding: '0.8rem 1.2rem', backgroundColor: 'rgba(239, 68, 68, 0.1)', color: '#ef4444', border: '1px solid rgba(239, 68, 68, 0.3)', borderRadius: '10px', fontWeight: 'bold', cursor: 'pointer', flex: 1, transition: 'all 0.2s' }}>تحديد غير المطابق</button>

              <button onClick={() => setShowBulkSelectModal(false)} style={{ padding: '0.8rem 1.5rem', backgroundColor: 'transparent', color: 'var(--text-muted)', border: '1px solid var(--border)', borderRadius: '10px', fontWeight: 'bold', cursor: 'pointer', transition: 'all 0.2s' }}>إلغاء</button>
            </div>
          </div>
        </div>
      )}

      {/* Statistics and Preparation Modal */}
      {showStatsModal && (
        <div className={styles.modalOverlay} onClick={() => setShowStatsModal(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '850px', width: '95%', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}>
            <div className={styles.modalHeader} style={{ borderBottom: '1px solid var(--border)', paddingBottom: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
                <span style={{ fontSize: '1.5rem' }}>📊</span>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.3rem' }}>إحصائيات وتجهيز الطلبات (حسب الصنف، البيج، والفئة)</h2>
                  <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                    إجمالي الطلبات المعروضة حالياً: <strong>{statsData.totalOrdersCount}</strong> طلب | إجمالي القطع المطلوبة: <strong>{statsData.totalItemsQuantity}</strong> قطعة
                  </span>
                </div>
              </div>
              <button className={styles.closeButton} onClick={() => setShowStatsModal(false)}>×</button>
            </div>

            <div style={{ display: 'flex', gap: '0.5rem', padding: '1rem 1.5rem 0', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
              <button
                onClick={() => setStatsActiveTab('kpis')}
                style={{
                  padding: '0.6rem 1.2rem',
                  borderRadius: '10px 10px 0 0',
                  border: statsActiveTab === 'kpis' ? 'none' : '1px solid var(--border)',
                  borderBottom: 'none',
                  backgroundColor: statsActiveTab === 'kpis' ? '#059669' : 'var(--background)',
                  color: statsActiveTab === 'kpis' ? '#fff' : 'var(--text-main)',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.95rem'
                }}
              >
                <span>📈</span>
                <span>نسب التوصيل والراجع</span>
              </button>
              <button
                onClick={() => setStatsActiveTab('products')}
                style={{
                  padding: '0.6rem 1.2rem',
                  borderRadius: '10px 10px 0 0',
                  border: statsActiveTab === 'products' ? 'none' : '1px solid var(--border)',
                  borderBottom: 'none',
                  backgroundColor: statsActiveTab === 'products' ? 'var(--primary)' : 'var(--background)',
                  color: statsActiveTab === 'products' ? '#fff' : 'var(--text-main)',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.95rem'
                }}
              >
                <span>📦</span>
                <span>الأصناف ({statsData.productsList.length})</span>
              </button>
              <button
                onClick={() => setStatsActiveTab('pages')}
                style={{
                  padding: '0.6rem 1.2rem',
                  borderRadius: '10px 10px 0 0',
                  border: statsActiveTab === 'pages' ? 'none' : '1px solid var(--border)',
                  borderBottom: 'none',
                  backgroundColor: statsActiveTab === 'pages' ? 'var(--primary)' : 'var(--background)',
                  color: statsActiveTab === 'pages' ? '#fff' : 'var(--text-main)',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.95rem'
                }}
              >
                <span>🌐</span>
                <span>البيجات / المتاجر ({statsData.pagesList.length})</span>
              </button>
              <button
                onClick={() => setStatsActiveTab('mainCat')}
                style={{
                  padding: '0.6rem 1.2rem',
                  borderRadius: '10px 10px 0 0',
                  border: statsActiveTab === 'mainCat' ? 'none' : '1px solid var(--border)',
                  borderBottom: 'none',
                  backgroundColor: statsActiveTab === 'mainCat' ? 'var(--primary)' : 'var(--background)',
                  color: statsActiveTab === 'mainCat' ? '#fff' : 'var(--text-main)',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.95rem'
                }}
              >
                <span>📁</span>
                <span>الفئات الرئيسية ({statsData.mainCatList.length})</span>
              </button>
              <button
                onClick={() => setStatsActiveTab('subCat')}
                style={{
                  padding: '0.6rem 1.2rem',
                  borderRadius: '10px 10px 0 0',
                  border: statsActiveTab === 'subCat' ? 'none' : '1px solid var(--border)',
                  borderBottom: 'none',
                  backgroundColor: statsActiveTab === 'subCat' ? 'var(--primary)' : 'var(--background)',
                  color: statsActiveTab === 'subCat' ? '#fff' : 'var(--text-main)',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.95rem'
                }}
              >
                <span>📂</span>
                <span>الفئات الفرعية ({statsData.subCatList.length})</span>
              </button>
            </div>

            <div className={styles.modalBody} style={{ padding: '1.5rem', overflowY: 'auto', flex: 1 }}>
              <div style={{ backgroundColor: 'rgba(139, 92, 246, 0.08)', border: '1px solid rgba(139, 92, 246, 0.25)', padding: '0.85rem 1.1rem', borderRadius: '10px', marginBottom: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <span style={{ color: 'var(--text-main)', fontSize: '0.9rem', fontWeight: 600 }}>
                  💡 <strong>ملاحظة:</strong> اضغط على زر <strong style={{ color: 'var(--primary)' }}>[تصفية وعرض الطلبات 🔍]</strong> أمام أي عنصر لفلترة جدول الطلبات الرئيسي وعرض طلبات هذا العنصر فقط!
                </span>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={openBatchPdfModal}
                    style={{
                      background: 'linear-gradient(135deg, #0ea5e9 0%, #2563eb 100%)',
                      color: '#fff',
                      border: 'none',
                      padding: '0.45rem 0.95rem',
                      borderRadius: '8px',
                      fontWeight: 'bold',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      fontSize: '0.85rem',
                      boxShadow: '0 3px 10px rgba(37, 99, 235, 0.3)'
                    }}
                  >
                    <span>📄</span>
                    <span>سحب الكل PDF (كل منتج بملف)</span>
                  </button>
                  <button
                    onClick={exportStatsToExcel}
                    style={{
                      backgroundColor: 'var(--primary)',
                      color: '#fff',
                      border: 'none',
                      padding: '0.45rem 0.9rem',
                      borderRadius: '8px',
                      fontWeight: 'bold',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      fontSize: '0.85rem'
                    }}
                  >
                    <span>📥</span>
                    <span>تصدير هذا التبويب (Excel)</span>
                  </button>
                </div>
              </div>

              {statsActiveTab === 'kpis' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.2rem' }}>
                  {/* Progress Bar */}
                  <div style={{ backgroundColor: 'var(--background)', padding: '1.2rem', borderRadius: '12px', border: '1.5px solid var(--border)' }}>
                    <h3 style={{ margin: '0 0 0.8rem 0', fontSize: '1.1rem', fontWeight: 800, color: 'var(--text-main)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>📊 التوزيع النسبي لحالات الطلبات</span>
                      <span style={{ fontSize: '0.92rem', color: 'var(--text-muted)', fontWeight: 700 }}>إجمالي: <strong style={{ color: 'var(--text-main)' }}>{statsData.totalOrdersCount}</strong> طلب</span>
                    </h3>
                    <div style={{ width: '100%', height: '24px', backgroundColor: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '12px', overflow: 'hidden', display: 'flex', margin: '0.8rem 0' }}>
                      {Number(statsData.deliveredPct) > 0 && (
                        <div style={{ width: `${statsData.deliveredPct}%`, backgroundColor: 'var(--primary)', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 'bold', fontSize: '0.8rem', transition: 'width 0.3s ease' }} title={`الواصل: ${statsData.deliveredPct}%`}>
                          {Number(statsData.deliveredPct) >= 8 ? `${statsData.deliveredPct}%` : ''}
                        </div>
                      )}
                      {Number(statsData.inProgressPct) > 0 && (
                        <div style={{ width: `${statsData.inProgressPct}%`, backgroundColor: '#2563eb', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 'bold', fontSize: '0.8rem', transition: 'width 0.3s ease' }} title={`قيد التوصيل: ${statsData.inProgressPct}%`}>
                          {Number(statsData.inProgressPct) >= 8 ? `${statsData.inProgressPct}%` : ''}
                        </div>
                      )}
                      {Number(statsData.returnedPct) > 0 && (
                        <div style={{ width: `${statsData.returnedPct}%`, backgroundColor: '#ea580c', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 'bold', fontSize: '0.8rem', transition: 'width 0.3s ease' }} title={`الراجع: ${statsData.returnedPct}%`}>
                          {Number(statsData.returnedPct) >= 8 ? `${statsData.returnedPct}%` : ''}
                        </div>
                      )}
                      {Number(statsData.cancelledPct) > 0 && (
                        <div style={{ width: `${statsData.cancelledPct}%`, backgroundColor: '#dc2626', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 'bold', fontSize: '0.8rem', transition: 'width 0.3s ease' }} title={`الملغي: ${statsData.cancelledPct}%`}>
                          {Number(statsData.cancelledPct) >= 8 ? `${statsData.cancelledPct}%` : ''}
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-around', flexWrap: 'wrap', gap: '0.75rem', marginTop: '1rem', fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-main)' }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}><span style={{ width: '12px', height: '12px', borderRadius: '3px', backgroundColor: 'var(--primary)', display: 'inline-block' }}></span> واصل ومكتمل ({statsData.deliveredPct}%)</span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}><span style={{ width: '12px', height: '12px', borderRadius: '3px', backgroundColor: '#2563eb', display: 'inline-block' }}></span> قيد التوصيل / التجهيز ({statsData.inProgressPct}%)</span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}><span style={{ width: '12px', height: '12px', borderRadius: '3px', backgroundColor: '#ea580c', display: 'inline-block' }}></span> راجعات ({statsData.returnedPct}%)</span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}><span style={{ width: '12px', height: '12px', borderRadius: '3px', backgroundColor: '#dc2626', display: 'inline-block' }}></span> ملغي ({statsData.cancelledPct}%)</span>
                    </div>
                  </div>

                  {/* KPI Cards Grid */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem' }}>
                    {/* Delivered Card */}
                    <div style={{ backgroundColor: 'rgba(16, 185, 129, 0.1)', border: '1.5px solid rgba(16, 185, 129, 0.35)', padding: '1.2rem', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ color: '#059669', fontWeight: 800, fontSize: '1.05rem' }}>🟢 الطلبات الواصلة والمكتملة</span>
                        <span style={{ backgroundColor: 'var(--primary)', color: '#fff', fontWeight: 'bold', padding: '0.2rem 0.65rem', borderRadius: '20px', fontSize: '0.85rem' }}>{statsData.deliveredPct}%</span>
                      </div>
                      <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--text-main)', margin: '0.4rem 0' }}>{statsData.deliveredCount} <span style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-muted)' }}>طلب</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.88rem', color: 'var(--text-muted)', borderTop: '1px solid rgba(16, 185, 129, 0.25)', paddingTop: '0.6rem' }}>
                        <span>عدد القطع: <strong style={{ color: 'var(--text-main)' }}>{statsData.deliveredQty}</strong></span>
                        <span>المبلغ: <strong style={{ color: '#059669' }}>{statsData.deliveredAmount.toLocaleString()} دينار</strong></span>
                      </div>
                    </div>

                    {/* Returned Card */}
                    <div style={{ backgroundColor: 'rgba(249, 115, 22, 0.1)', border: '1.5px solid rgba(249, 115, 22, 0.35)', padding: '1.2rem', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ color: '#ea580c', fontWeight: 800, fontSize: '1.05rem' }}>🟠 الطلبات الراجعة</span>
                        <span style={{ backgroundColor: '#ea580c', color: '#fff', fontWeight: 'bold', padding: '0.2rem 0.65rem', borderRadius: '20px', fontSize: '0.85rem' }}>{statsData.returnedPct}%</span>
                      </div>
                      <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--text-main)', margin: '0.4rem 0' }}>{statsData.returnedCount} <span style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-muted)' }}>طلب</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.88rem', color: 'var(--text-muted)', borderTop: '1px solid rgba(249, 115, 22, 0.25)', paddingTop: '0.6rem' }}>
                        <span>عدد القطع: <strong style={{ color: 'var(--text-main)' }}>{statsData.returnedQty}</strong></span>
                        <span>المبلغ: <strong style={{ color: '#ea580c' }}>{statsData.returnedAmount.toLocaleString()} دينار</strong></span>
                      </div>
                    </div>

                    {/* In Progress Card */}
                    <div style={{ backgroundColor: 'rgba(59, 130, 246, 0.1)', border: '1.5px solid rgba(59, 130, 246, 0.35)', padding: '1.2rem', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ color: '#2563eb', fontWeight: 800, fontSize: '1.05rem' }}>⏳ قيد التوصيل والتجهيز</span>
                        <span style={{ backgroundColor: '#2563eb', color: '#fff', fontWeight: 'bold', padding: '0.2rem 0.65rem', borderRadius: '20px', fontSize: '0.85rem' }}>{statsData.inProgressPct}%</span>
                      </div>
                      <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--text-main)', margin: '0.4rem 0' }}>{statsData.inProgressCount} <span style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-muted)' }}>طلب</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.88rem', color: 'var(--text-muted)', borderTop: '1px solid rgba(59, 130, 246, 0.25)', paddingTop: '0.6rem' }}>
                        <span>عدد القطع: <strong style={{ color: 'var(--text-main)' }}>{statsData.inProgressQty}</strong></span>
                        <span>المبلغ: <strong style={{ color: '#2563eb' }}>{statsData.inProgressAmount.toLocaleString()} دينار</strong></span>
                      </div>
                    </div>

                    {/* Cancelled Card */}
                    <div style={{ backgroundColor: 'rgba(239, 68, 68, 0.1)', border: '1.5px solid rgba(239, 68, 68, 0.35)', padding: '1.2rem', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ color: '#dc2626', fontWeight: 800, fontSize: '1.05rem' }}>🔴 الطلبات الملغاة</span>
                        <span style={{ backgroundColor: '#dc2626', color: '#fff', fontWeight: 'bold', padding: '0.2rem 0.65rem', borderRadius: '20px', fontSize: '0.85rem' }}>{statsData.cancelledPct}%</span>
                      </div>
                      <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--text-main)', margin: '0.4rem 0' }}>{statsData.cancelledCount} <span style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-muted)' }}>طلب</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.88rem', color: 'var(--text-muted)', borderTop: '1px solid rgba(239, 68, 68, 0.25)', paddingTop: '0.6rem' }}>
                        <span>عدد القطع: <strong style={{ color: 'var(--text-main)' }}>{statsData.cancelledQty}</strong></span>
                        <span>المبلغ: <strong style={{ color: '#dc2626' }}>{statsData.cancelledAmount.toLocaleString()} دينار</strong></span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {statsActiveTab === 'products' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  {statsData.productsList.length === 0 ? (
                    <p style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>لا توجد أصناف في الطلبات المعروضة حالياً.</p>
                  ) : (
                    statsData.productsList.map((prod, idx) => {
                      const isFiltered = filterByProduct.includes(prod.id) || filterByProduct.includes(prod.name);
                      return (
                        <div key={idx} style={{
                          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                          padding: '0.85rem 1.1rem', backgroundColor: isFiltered ? 'rgba(139, 92, 246, 0.14)' : 'var(--background)',
                          border: isFiltered ? '1.5px solid var(--primary)' : '1px solid var(--border)', borderRadius: '10px',
                          flexWrap: 'wrap', gap: '0.8rem'
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
                            <span style={{ width: '28px', height: '28px', borderRadius: '50%', backgroundColor: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85rem', fontWeight: 'bold', color: '#fff' }}>{idx + 1}</span>
                            <div>
                              <div style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--text-main)' }}>{prod.name}</div>
                              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>موجود في <strong style={{ color: 'var(--text-main)' }}>{prod.orderCount}</strong> طلب</div>
                            </div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '1.2rem' }}>
                            <div style={{ textAlign: 'left' }}>
                              <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#059669' }}>{prod.quantity} <span style={{ fontSize: '0.8rem' }}>قطعة</span></div>
                              {prod.amount > 0 && <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', fontWeight: 600 }}>{prod.amount.toLocaleString()} دينار</div>}
                            </div>
                            <button
                              onClick={() => {
                                if (isFiltered) {
                                  setFilterByProduct([]);
                                  setSelectedOrderIds([]);
                                } else {
                                  setFilterByProduct(prev => [...prev, prod.id || prod.name]);
                                  setSelectedOrderIds(prod.orderIds);
                                }
                                setFilterByPage([]);
                                setFilterByMainCat([]);
                                setFilterBySubCat([]);
                                setShowStatsModal(false);
                              }}
                              style={{
                                backgroundColor: isFiltered ? '#dc2626' : 'var(--primary)', color: '#fff', border: 'none',
                                padding: '0.5rem 1rem', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '0.85rem'
                              }}
                            >
                              {isFiltered ? 'إلغاء التصفية ✖' : 'تصفية وعرض الطلبات 🔍'}
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {statsActiveTab === 'pages' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  {statsData.pagesList.length === 0 ? (
                    <p style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>لا توجد بيانات بيجات في الطلبات المعروضة حالياً.</p>
                  ) : (
                    statsData.pagesList.map((pg, idx) => {
                      const isFiltered = filterByPage.includes(pg.id) || filterByPage.includes(pg.name);
                      const pct = statsData.totalOrdersCount > 0 ? ((pg.orderCount / statsData.totalOrdersCount) * 100).toFixed(1) : '0';
                      return (
                        <div key={idx} style={{
                          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                          padding: '0.85rem 1.1rem', backgroundColor: isFiltered ? 'rgba(139, 92, 246, 0.14)' : 'var(--background)',
                          border: isFiltered ? '1.5px solid var(--primary)' : '1px solid var(--border)', borderRadius: '10px',
                          flexWrap: 'wrap', gap: '0.8rem'
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
                            <span style={{ width: '28px', height: '28px', borderRadius: '50%', backgroundColor: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85rem', fontWeight: 'bold', color: '#fff' }}>{idx + 1}</span>
                            <div>
                              <div style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--text-main)' }}>🌐 {pg.name}</div>
                              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>النسبة من إجمالي الطلبات: <strong style={{ color: '#2563eb' }}>{pct}%</strong></div>
                            </div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '1.2rem' }}>
                            <div style={{ textAlign: 'left' }}>
                              <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#d97706' }}>{pg.orderCount} <span style={{ fontSize: '0.8rem' }}>طلب</span></div>
                              <div style={{ fontSize: '0.85rem', color: '#059669', fontWeight: 700 }}>{pg.quantity} قطعة</div>
                            </div>
                            <button
                              onClick={() => {
                                if (isFiltered) {
                                  setFilterByPage([]);
                                  setSelectedOrderIds([]);
                                } else {
                                  setFilterByPage(prev => [...prev, pg.id || pg.name]);
                                  setSelectedOrderIds(pg.orderIds);
                                }
                                setFilterByProduct([]);
                                setFilterByMainCat([]);
                                setFilterBySubCat([]);
                                setShowStatsModal(false);
                              }}
                              style={{
                                backgroundColor: isFiltered ? '#dc2626' : 'var(--primary)', color: '#fff', border: 'none',
                                padding: '0.5rem 1rem', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '0.85rem'
                              }}
                            >
                              {isFiltered ? 'إلغاء التصفية ✖' : 'تصفية وعرض الطلبات 🔍'}
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {statsActiveTab === 'mainCat' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  {statsData.mainCatList.length === 0 ? (
                    <p style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>لا توجد فئات رئيسية في الطلبات المعروضة حالياً.</p>
                  ) : (
                    statsData.mainCatList.map((mCat, idx) => {
                      const isFiltered = filterByMainCat.includes(mCat.id) || filterByMainCat.includes(mCat.name);
                      const pct = statsData.totalOrdersCount > 0 ? ((mCat.orderCount / statsData.totalOrdersCount) * 100).toFixed(1) : '0';
                      return (
                        <div key={idx} style={{
                          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                          padding: '0.85rem 1.1rem', backgroundColor: isFiltered ? 'rgba(139, 92, 246, 0.14)' : 'var(--background)',
                          border: isFiltered ? '1.5px solid var(--primary)' : '1px solid var(--border)', borderRadius: '10px',
                          flexWrap: 'wrap', gap: '0.8rem'
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
                            <span style={{ width: '28px', height: '28px', borderRadius: '50%', backgroundColor: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85rem', fontWeight: 'bold', color: '#fff' }}>{idx + 1}</span>
                            <div>
                              <div style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--text-main)' }}>📁 {mCat.name}</div>
                              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>النسبة من إجمالي الطلبات: <strong style={{ color: '#2563eb' }}>{pct}%</strong></div>
                            </div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '1.2rem' }}>
                            <div style={{ textAlign: 'left' }}>
                              <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#d97706' }}>{mCat.orderCount} <span style={{ fontSize: '0.8rem' }}>طلب</span></div>
                              <div style={{ fontSize: '0.85rem', color: '#059669', fontWeight: 700 }}>{mCat.quantity} قطعة</div>
                            </div>
                            <button
                              onClick={() => {
                                if (isFiltered) {
                                  setFilterByMainCat([]);
                                  setSelectedOrderIds([]);
                                } else {
                                  setFilterByMainCat(prev => [...prev, mCat.id || mCat.name]);
                                  setSelectedOrderIds(mCat.orderIds);
                                }
                                setFilterByProduct([]);
                                setFilterByPage([]);
                                setFilterBySubCat([]);
                                setShowStatsModal(false);
                              }}
                              style={{
                                backgroundColor: isFiltered ? '#dc2626' : 'var(--primary)', color: '#fff', border: 'none',
                                padding: '0.5rem 1rem', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '0.85rem'
                              }}
                            >
                              {isFiltered ? 'إلغاء التصفية ✖' : 'تصفية وعرض الطلبات 🔍'}
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {statsActiveTab === 'subCat' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  {statsData.subCatList.length === 0 ? (
                    <p style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>لا توجد فئات فرعية في الطلبات المعروضة حالياً.</p>
                  ) : (
                    statsData.subCatList.map((sCat, idx) => {
                      const isFiltered = filterBySubCat.includes(sCat.id) || filterBySubCat.includes(sCat.name);
                      return (
                        <div key={idx} style={{
                          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                          padding: '0.85rem 1.1rem', backgroundColor: isFiltered ? 'rgba(139, 92, 246, 0.14)' : 'var(--background)',
                          border: isFiltered ? '1.5px solid var(--primary)' : '1px solid var(--border)', borderRadius: '10px',
                          flexWrap: 'wrap', gap: '0.8rem'
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
                            <span style={{ width: '28px', height: '28px', borderRadius: '50%', backgroundColor: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85rem', fontWeight: 'bold', color: '#fff' }}>{idx + 1}</span>
                            <div>
                              <div style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--text-main)' }}>📂 {sCat.name}</div>
                              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>موجود في <strong style={{ color: 'var(--text-main)' }}>{sCat.orderCount}</strong> طلب</div>
                            </div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '1.2rem' }}>
                            <div style={{ textAlign: 'left' }}>
                              <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#059669' }}>{sCat.quantity} <span style={{ fontSize: '0.8rem' }}>قطعة</span></div>
                            </div>
                            <button
                              onClick={() => {
                                if (isFiltered) {
                                  setFilterBySubCat([]);
                                  setSelectedOrderIds([]);
                                } else {
                                  setFilterBySubCat(prev => [...prev, sCat.id || sCat.name]);
                                  setSelectedOrderIds(sCat.orderIds);
                                }
                                setFilterByProduct([]);
                                setFilterByPage([]);
                                setFilterByMainCat([]);
                                setShowStatsModal(false);
                              }}
                              style={{
                                backgroundColor: isFiltered ? '#dc2626' : 'var(--primary)', color: '#fff', border: 'none',
                                padding: '0.5rem 1rem', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '0.85rem'
                              }}
                            >
                              {isFiltered ? 'إلغاء التصفية ✖' : 'تصفية وعرض الطلبات 🔍'}
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            <div className={styles.modalFooter} style={{ padding: '1rem 1.5rem', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>يمكنك الضغط خارج النافذة لإغلاقها والعودة لجدول الطلبات</span>
              <button className={styles.cancelButton} onClick={() => setShowStatsModal(false)}>إغلاق النافذة</button>
            </div>
          </div>
        </div>
      )}

      {showSingleReceiveModal && (
        <div className={styles.modalOverlay} onClick={() => setShowSingleReceiveModal(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '400px' }}>
            <div className={styles.modalHeader}>
              <h2>استلام راجع في المخزن</h2>
              <button className={styles.closeButton} onClick={() => setShowSingleReceiveModal(false)}>×</button>
            </div>
            <div className={styles.modalBody}>
              <div className={styles.formGroup}>
                <label className={styles.label}>اسم الموظف المستلم <span style={{ color: '#ef4444' }}>*</span></label>
                <select
                  className={styles.input}
                  value={singleReceiveEmployee}
                  onChange={(e) => setSingleReceiveEmployee(e.target.value)}
                  required
                >
                  <option value="">اختر الموظف...</option>
                  {employeesList.map((emp, idx) => (
                    <option key={idx} value={emp}>{emp}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className={styles.modalFooter}>
              <button className={styles.cancelButton} onClick={() => setShowSingleReceiveModal(false)}>إلغاء</button>
              <button
                className={styles.saveButton}
                onClick={confirmSingleReturnReceipt}
                disabled={!singleReceiveEmployee || isUpdating}
              >
                {isUpdating ? 'جاري التأكيد...' : 'تأكيد الاستلام ✅'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Per-Product PDF Export Modal */}
      {showBatchPdfModal && (
        <div
          className={styles.modalOverlay}
          style={{ zIndex: 10050 }}
          onClick={() => !batchPdfProgress.active && setShowBatchPdfModal(false)}
        >
          <div
            className={styles.modal}
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: '720px', width: '95%', maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}
          >
            <div className={styles.modalHeader} style={{ borderBottom: '1px solid var(--border)', paddingBottom: '0.9rem' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.2rem' }}>📄 سحب الوصولات PDF (كل منتج بملف منفصل)</h2>
                <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                  اختر شركة الشحن وحجم الوصل والمنتجات المطلوبة وسينزل كل منتج بملف PDF مستقل باسمه تلقائياً
                </span>
              </div>
              {!batchPdfProgress.active && (
                <button className={styles.closeButton} onClick={() => setShowBatchPdfModal(false)}>×</button>
              )}
            </div>

            <div className={styles.modalBody} style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1.2rem 1.5rem' }}>
              {/* 1. Label Size */}
              <div style={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: '12px', padding: '0.95rem' }}>
                <div style={{ fontWeight: 800, fontSize: '0.92rem', color: 'var(--text-main)', marginBottom: '0.65rem' }}>
                  🖨️ 1. اختر حجم الوصل (الوساطة):
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.5rem' }}>
                  {[
                    { template: 'default' as const, size: '100x150' as const, label: '🖨️ الوساطة 100x150' },
                    { template: 'default' as const, size: '80x120' as const, label: '🖨️ الوساطة 80x120' },
                    { template: 'default' as const, size: '100x100' as const, label: '🖨️ الوساطة 100x100' }
                  ].map((opt) => {
                    const isSelected = batchPdfConfig.template === opt.template && batchPdfConfig.size === opt.size;
                    return (
                      <button
                        key={`${opt.template}-${opt.size}`}
                        type="button"
                        disabled={batchPdfProgress.active}
                        onClick={() => setBatchPdfConfig((prev) => ({ ...prev, template: opt.template, size: opt.size }))}
                        style={{
                          padding: '0.6rem 0.75rem',
                          borderRadius: '9px',
                          border: isSelected ? '2px solid #0ea5e9' : '1px solid var(--border)',
                          background: isSelected ? 'rgba(14, 165, 233, 0.16)' : 'var(--surface)',
                          color: isSelected ? '#0284c7' : 'var(--text-main)',
                          fontWeight: isSelected ? 800 : 600,
                          fontSize: '0.84rem',
                          cursor: batchPdfProgress.active ? 'not-allowed' : 'pointer',
                          textAlign: 'center',
                          transition: 'all 0.15s ease'
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. Store Name & Price Options */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.75rem' }}>
                <div style={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: '12px', padding: '0.9rem' }}>
                  <div style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--text-main)', marginBottom: '0.55rem' }}>
                    🏷️ 2. اسم المتجر على الوصل:
                  </div>
                  <div style={{ display: 'flex', gap: '0.45rem', marginBottom: printStoreNameMode === 'custom' ? '0.55rem' : 0 }}>
                    <button
                      type="button"
                      disabled={batchPdfProgress.active}
                      onClick={() => {
                        setPrintStoreNameMode('auto');
                        try { localStorage.setItem('waybill_store_name_mode', 'auto'); } catch (_) {}
                      }}
                      style={{
                        flex: 1,
                        padding: '0.48rem 0.6rem',
                        borderRadius: '8px',
                        border: printStoreNameMode === 'auto' ? '1.5px solid #2563eb' : '1px solid var(--border)',
                        background: printStoreNameMode === 'auto' ? 'rgba(37, 99, 235, 0.14)' : 'var(--surface)',
                        color: printStoreNameMode === 'auto' ? '#2563eb' : 'var(--text-main)',
                        fontWeight: 700,
                        fontSize: '0.8rem',
                        cursor: 'pointer'
                      }}
                    >
                      ⚡ تلقائي حسب الصفحة
                    </button>
                    <button
                      type="button"
                      disabled={batchPdfProgress.active}
                      onClick={() => {
                        setPrintStoreNameMode('custom');
                        try { localStorage.setItem('waybill_store_name_mode', 'custom'); } catch (_) {}
                      }}
                      style={{
                        flex: 1,
                        padding: '0.48rem 0.6rem',
                        borderRadius: '8px',
                        border: printStoreNameMode === 'custom' ? '1.5px solid var(--primary)' : '1px solid var(--border)',
                        background: printStoreNameMode === 'custom' ? 'rgba(139, 92, 246, 0.14)' : 'var(--surface)',
                        color: printStoreNameMode === 'custom' ? 'var(--primary)' : 'var(--text-main)',
                        fontWeight: 700,
                        fontSize: '0.8rem',
                        cursor: 'pointer'
                      }}
                    >
                      ✏️ اسم ثابت مخصص
                    </button>
                  </div>
                  {printStoreNameMode === 'custom' && (
                    <input
                      type="text"
                      className={styles.input}
                      value={customPrintStoreName}
                      disabled={batchPdfProgress.active}
                      onChange={(e) => {
                        setCustomPrintStoreName(e.target.value);
                        try { localStorage.setItem('default_waybill_store_name', e.target.value); } catch (_) {}
                      }}
                      placeholder="اكتب اسم المتجر..."
                      style={{ width: '100%', padding: '0.45rem 0.7rem', fontSize: '0.85rem' }}
                    />
                  )}
                </div>

                <div style={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: '12px', padding: '0.9rem' }}>
                  <div style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--text-main)', marginBottom: '0.55rem' }}>
                    💰 3. المبلغ على الملصق:
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                    <button
                      type="button"
                      disabled={batchPdfProgress.active}
                      onClick={() => setBatchPdfConfig((prev) => ({ ...prev, includeDeliveryCost: true }))}
                      style={{
                        padding: '0.48rem 0.65rem',
                        borderRadius: '8px',
                        border: batchPdfConfig.includeDeliveryCost ? '1.5px solid #10b981' : '1px solid var(--border)',
                        background: batchPdfConfig.includeDeliveryCost ? 'rgba(16, 185, 129, 0.14)' : 'var(--surface)',
                        color: batchPdfConfig.includeDeliveryCost ? '#059669' : 'var(--text-main)',
                        fontWeight: 700,
                        fontSize: '0.8rem',
                        cursor: 'pointer'
                      }}
                    >
                      المبلغ الإجمالي (بدون خصم التوصيل)
                    </button>
                    <button
                      type="button"
                      disabled={batchPdfProgress.active}
                      onClick={() => setBatchPdfConfig((prev) => ({ ...prev, includeDeliveryCost: false }))}
                      style={{
                        padding: '0.48rem 0.65rem',
                        borderRadius: '8px',
                        border: !batchPdfConfig.includeDeliveryCost ? '1.5px solid #3b82f6' : '1px solid var(--border)',
                        background: !batchPdfConfig.includeDeliveryCost ? 'rgba(59, 130, 246, 0.14)' : 'var(--surface)',
                        color: !batchPdfConfig.includeDeliveryCost ? '#2563eb' : 'var(--text-main)',
                        fontWeight: 700,
                        fontSize: '0.8rem',
                        cursor: 'pointer'
                      }}
                    >
                      المبلغ الصافي (مخصوم منه التوصيل)
                    </button>
                  </div>
                </div>
              </div>

              {/* 3.5 Download Mode (Open Folder vs Direct PDFs vs ZIP) */}
              <div style={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: '12px', padding: '0.85rem 0.95rem' }}>
                <div style={{ fontWeight: 800, fontSize: '0.88rem', color: 'var(--text-main)', marginBottom: '0.55rem' }}>
                  📂 4. طريقة التنزيل:
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.45rem' }}>
                  {[
                    { id: 'folder' as const, label: '📂 مجلد مفتوح بتاريخ اليوم (بدون ضغط)' },
                    { id: 'direct' as const, label: '📄 ملفات PDF مفتوحة مباشرة' },
                    { id: 'zip' as const, label: '🗜️ ملف واحد مضغوط (ZIP)' }
                  ].map((m) => {
                    const active = batchPdfConfig.downloadMode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        disabled={batchPdfProgress.active}
                        onClick={() => setBatchPdfConfig((prev) => ({ ...prev, downloadMode: m.id }))}
                        style={{
                          padding: '0.5rem 0.65rem',
                          borderRadius: '8px',
                          border: active ? '1.5px solid #10b981' : '1px solid var(--border)',
                          background: active ? 'rgba(16, 185, 129, 0.15)' : 'var(--surface)',
                          color: active ? '#059669' : 'var(--text-main)',
                          fontWeight: active ? 800 : 600,
                          fontSize: '0.8rem',
                          cursor: 'pointer'
                        }}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 3. Select Products & Output PDF Names */}
              <div style={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: '12px', padding: '0.95rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.7rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <span style={{ fontWeight: 800, fontSize: '0.92rem', color: 'var(--text-main)' }}>
                    📦 4. المنتجات المطلوبة ({batchPdfSelectedKeys.length} من {statsData.batchPdfGroups.length} محدد):
                  </span>
                  <div style={{ display: 'flex', gap: '0.45rem' }}>
                    <button
                      type="button"
                      disabled={batchPdfProgress.active}
                      onClick={() => setBatchPdfSelectedKeys(statsData.batchPdfGroups.map((p: any, i: number) => p.id || p.name || String(i)))}
                      style={{ padding: '0.3rem 0.65rem', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-main)', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer' }}
                    >
                      تحديد الكل
                    </button>
                    <button
                      type="button"
                      disabled={batchPdfProgress.active}
                      onClick={() => setBatchPdfSelectedKeys([])}
                      style={{ padding: '0.3rem 0.65rem', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-muted)', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer' }}
                    >
                      إلغاء الكل
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '230px', overflowY: 'auto' }}>
                  {statsData.batchPdfGroups.map((prod: any, idx: number) => {
                    const key = prod.id || prod.name || String(idx);
                    const checked = batchPdfSelectedKeys.includes(key);
                    const customName = batchPdfCustomNames[key] ?? prod.name;
                    return (
                      <div
                        key={key}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '0.65rem',
                          padding: '0.55rem 0.75rem',
                          borderRadius: '9px',
                          border: checked
                            ? (prod.isMultiProduct ? '1.5px solid rgba(245, 158, 11, 0.65)' : '1.5px solid rgba(14, 165, 233, 0.5)')
                            : '1px solid var(--border)',
                          background: checked
                            ? (prod.isMultiProduct ? 'rgba(245, 158, 11, 0.1)' : 'rgba(14, 165, 233, 0.08)')
                            : 'var(--surface)',
                          flexWrap: 'wrap'
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={batchPdfProgress.active}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setBatchPdfSelectedKeys((prev) => [...prev, key]);
                            } else {
                              setBatchPdfSelectedKeys((prev) => prev.filter((k) => k !== key));
                            }
                          }}
                          style={{ width: '17px', height: '17px', cursor: 'pointer', accentColor: '#0ea5e9' }}
                        />
                        <input
                          type="text"
                          value={customName}
                          disabled={batchPdfProgress.active || !checked}
                          onChange={(e) => setBatchPdfCustomNames((prev) => ({ ...prev, [key]: e.target.value }))}
                          title="اسم ملف PDF لهذا المنتج (يمكنك تعديله)"
                          style={{
                            flex: 1,
                            minWidth: '170px',
                            padding: '0.35rem 0.6rem',
                            borderRadius: '6px',
                            border: '1px solid var(--border)',
                            background: 'var(--background)',
                            color: 'var(--text-main)',
                            fontWeight: 700,
                            fontSize: '0.88rem',
                            outline: 'none'
                          }}
                        />
                        <span style={{ fontSize: '0.8rem', fontWeight: 700, color: '#059669', whiteSpace: 'nowrap' }}>
                          {prod.orderCount} طلب ({prod.quantity} قطعة)
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Live Progress Bar */}
              {batchPdfProgress.active && (
                <div style={{ background: 'rgba(14, 165, 233, 0.12)', border: '1.5px solid rgba(14, 165, 233, 0.45)', borderRadius: '10px', padding: '0.85rem 1rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem', fontWeight: 800, fontSize: '0.88rem', color: '#0284c7' }}>
                    <span>⏳ جاري تجهيز ملف ({batchPdfProgress.currentFile} من {batchPdfProgress.totalFiles}): {batchPdfProgress.currentProductName}</span>
                    <span>
                      {batchPdfProgress.totalLabels > 0
                        ? `وصل ${batchPdfProgress.currentLabel} / ${batchPdfProgress.totalLabels}`
                        : 'جاري التحضير...'}
                    </span>
                  </div>
                  <div style={{ width: '100%', height: '8px', background: 'rgba(14, 165, 233, 0.2)', borderRadius: '999px', overflow: 'hidden' }}>
                    <div
                      style={{
                        width: `${batchPdfProgress.totalLabels > 0 ? Math.round((batchPdfProgress.currentLabel / batchPdfProgress.totalLabels) * 100) : 15}%`,
                        height: '100%',
                        background: 'linear-gradient(90deg, #0ea5e9, #2563eb)',
                        transition: 'width 0.2s ease'
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className={styles.modalFooter} style={{ borderTop: '1px solid var(--border)', paddingTop: '0.9rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
              <button
                type="button"
                className={styles.cancelButton}
                disabled={batchPdfProgress.active}
                onClick={() => setShowBatchPdfModal(false)}
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={batchPdfProgress.active || batchPdfSelectedKeys.length === 0}
                onClick={handleRunBatchPdfExport}
                style={{
                  background: batchPdfProgress.active || batchPdfSelectedKeys.length === 0
                    ? 'var(--surface-hover)'
                    : 'linear-gradient(135deg, #0ea5e9 0%, #2563eb 100%)',
                  color: batchPdfProgress.active || batchPdfSelectedKeys.length === 0 ? 'var(--text-muted)' : '#fff',
                  border: 'none',
                  padding: '0.68rem 1.35rem',
                  borderRadius: '10px',
                  fontWeight: 800,
                  fontSize: '0.92rem',
                  cursor: batchPdfProgress.active || batchPdfSelectedKeys.length === 0 ? 'not-allowed' : 'pointer',
                  boxShadow: batchPdfSelectedKeys.length > 0 && !batchPdfProgress.active ? '0 4px 14px rgba(37, 99, 235, 0.35)' : 'none'
                }}
              >
                {batchPdfProgress.active
                  ? '⏳ جاري تجهيز ملفات PDF...'
                  : batchPdfConfig.downloadMode === 'folder'
                    ? `📂 حفظ كمجلد مفتوح (${batchPdfSelectedKeys.length} ملف PDF)`
                    : batchPdfConfig.downloadMode === 'direct'
                      ? `🌐 فتح ${batchPdfSelectedKeys.length} ملف PDF مباشرة بالمتصفح`
                      : `🗜️ تنزيل ملف مضغوط ZIP (${batchPdfSelectedKeys.length} ملف PDF)`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Ready Direct PDFs Modal (when browser popup blocker blocks extra tabs on HTTPS) */}
      {readyDirectPdfs.length > 0 && (
        <div
          className={styles.modalOverlay}
          style={{ zIndex: 10050 }}
          onClick={() => setReadyDirectPdfs([])}
        >
          <div
            className={styles.modal}
            style={{ maxWidth: '620px', width: '94%', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.modalHeader}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.1rem' }}>📄 ملفات PDF جاهزة للفتح بالمتصفح</h2>
                <p style={{ margin: '0.25rem 0 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  حظر المتصفح فتح بعض التبويبات التلقائية — اضغط على أي ملف لفتحه فوراً بالمتصفح أو اسمح بالنوافذ المنبثقة (Pop-ups) لهذا الموقع.
                </p>
              </div>
              <button className={styles.closeButton} onClick={() => setReadyDirectPdfs([])}>×</button>
            </div>
            <div className={styles.modalBody} style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.55rem', padding: '1rem 1.25rem' }}>
              {readyDirectPdfs.map((item, i) => (
                <div
                  key={i}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.6rem',
                    padding: '0.65rem 0.85rem',
                    borderRadius: '10px',
                    border: item.opened ? '1px solid rgba(16, 185, 129, 0.35)' : '1.5px solid rgba(14, 165, 233, 0.5)',
                    background: item.opened ? 'rgba(16, 185, 129, 0.07)' : 'rgba(14, 165, 233, 0.08)',
                    flexWrap: 'wrap'
                  }}
                >
                  <div style={{ flex: 1, minWidth: '180px', fontSize: '0.86rem', fontWeight: 700, color: 'var(--text-main)' }}>
                    {item.opened ? '✅ ' : '📄 '}{item.fileName}
                  </div>
                  <div style={{ display: 'flex', gap: '0.45rem', flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={() => {
                        const res = openPdfBlobInBrowser(item.blob, item.fileName);
                        if (res.opened) {
                          setReadyDirectPdfs((prev) => prev.map((p, idx) => idx === i ? { ...p, opened: true } : p));
                        }
                      }}
                      style={{
                        padding: '0.4rem 0.8rem',
                        borderRadius: '8px',
                        border: 'none',
                        background: 'linear-gradient(135deg, #0ea5e9 0%, #2563eb 100%)',
                        color: '#fff',
                        fontWeight: 700,
                        fontSize: '0.8rem',
                        cursor: 'pointer'
                      }}
                    >
                      👁️ فتح بالمتصفح
                    </button>
                    <button
                      type="button"
                      onClick={() => triggerBlobDownload(item.blob, item.fileName)}
                      style={{
                        padding: '0.4rem 0.7rem',
                        borderRadius: '8px',
                        border: '1px solid var(--border)',
                        background: 'var(--surface)',
                        color: 'var(--text-main)',
                        fontWeight: 700,
                        fontSize: '0.8rem',
                        cursor: 'pointer'
                      }}
                    >
                      ⬇️ تنزيل
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className={styles.modalFooter} style={{ borderTop: '1px solid var(--border)', paddingTop: '0.8rem', display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className={styles.cancelButton}
                onClick={() => setReadyDirectPdfs([])}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
