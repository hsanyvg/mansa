"use client";

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import styles from './page.module.css';
import { db, auth } from "../../../lib/firebase";
import { 
  collection, 
  onSnapshot, 
  doc, 
  writeBatch, 
  serverTimestamp, 
  getDoc, 
  setDoc,
  query as fsQuery, 
  where, 
  getDocs,
  limit,
  runTransaction,
  Timestamp
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import { normalizeAndValidateIraqiPhone } from '../../../lib/iraqiPhone';

interface Product {
  id: string;
  name: string;
  barcode: string;
  units: any[];
  stock: Record<string, { quantity: number; unit: string }>;
}

interface CartItem {
  id: string; // unique cart item id (usually product id)
  product: Product;
  quantity: number;
  unitPrice: number;
}

function toEnglishDigits(str: string | number): string {
  if (str === null || str === undefined) return '';
  return str.toString()
    .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d).toString())
    .replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d).toString());
}

function normalizeIraqiPhone(raw: any): { phone: string; isValid: boolean; warning: string } {
  if (!raw) return { phone: '', isValid: false, warning: '' };
  
  let str = toEnglishDigits(raw).trim();
  let digits = str.replace(/\D/g, '');

  if (digits.startsWith('00964')) {
    digits = digits.slice(5);
  } else if (digits.startsWith('964')) {
    digits = digits.slice(3);
  }

  if (digits.startsWith('7') && digits.length === 10) {
    digits = '0' + digits;
  }

  const isValid = digits.length === 11 && digits.startsWith('07');
  let warning = '';
  if (digits.length === 0) {
    warning = '';
  } else if (digits.length < 11) {
    warning = `⚠️ رقم ناقص (${digits.length} من 11)`;
  } else if (digits.length > 11) {
    warning = `⚠️ رقم زائد (${digits.length} من 11)`;
  } else if (!digits.startsWith('07')) {
    warning = '⚠️ يجب أن يبدأ بـ 07';
  }

  return { phone: digits, isValid, warning };
}

export default function OrderEntryPage() {
  // Form Data (Right side)
  const [formData, setFormData] = useState({
    customerName: '',
    customerPhone: '',
    customerPhone2: '',
    governorate: '',
    region: '',
    notes: '',
    paymentMethod: 'كاش عند التوصيل',
    fbLoginId: ''
  });
  
  const [manualTotal, setManualTotal] = useState<string>('');
  const [customDate, setCustomDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [showExcelModal, setShowExcelModal] = useState<boolean>(false);
  const [importedRows, setImportedRows] = useState<any[]>([]);
  const [importStatus, setImportStatus] = useState<string>('pending');
  const [importDeductStock, setImportDeductStock] = useState<boolean>(true);
  const [isImporting, setIsImporting] = useState<boolean>(false);

  const [showQuickSaleModal, setShowQuickSaleModal] = useState<boolean>(false);
  const [quickProdId, setQuickProdId] = useState<string>('');
  const [quickQty, setQuickQty] = useState<number>(1);
  const [quickTotalAmount, setQuickTotalAmount] = useState<string>('');
  const [quickDate, setQuickDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [quickDeductStock, setQuickDeductStock] = useState<boolean>(true);
  const [quickSettleFinance, setQuickSettleFinance] = useState<boolean>(true);
  const [isSavingQuick, setIsSavingQuick] = useState<boolean>(false);

  const [customerHistory, setCustomerHistory] = useState<{
    count: number;
    totalSpent: number;
    returns: number;
    deliveredCount: number;
    lastProfile?: any;
  } | null>(null);
  const [isSearchingHistory, setIsSearchingHistory] = useState(false);
  const [ordersMatches, setOrdersMatches] = useState<any[]>([]);

  const [customersDb, setCustomersDb] = useState<any[]>([]);
  const [showPhoneDropdown, setShowPhoneDropdown] = useState(false);

  const [showGovDropdown, setShowGovDropdown] = useState(false);
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);
  const [notificationModal, setNotificationModal] = useState({ show: false, message: '' });
  const [bottomToast, setBottomToast] = useState<{ show: boolean; message: string }>({ show: false, message: '' });
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerBottomToast = (message: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setBottomToast({ show: true, message });
    toastTimerRef.current = setTimeout(() => {
      setBottomToast({ show: false, message: '' });
    }, 3500);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // AI Order Modal State
  const [showAiModal, setShowAiModal] = useState<boolean>(false);
  const [aiRawText, setAiRawText] = useState<string>('');
  const [isAiLoading, setIsAiLoading] = useState<boolean>(false);
  const [aiExtractedData, setAiExtractedData] = useState<any>(null);
  const [aiError, setAiError] = useState<string>('');
  const [aiBridgeUrl, setAiBridgeUrl] = useState<string>('https://ais-dev-cpneyqzpaair6eln3zyha6-241357430663.europe-west2.run.app/api/v1/chat');
  const [showAiSettings, setShowAiSettings] = useState<boolean>(false);
  const [aiSource, setAiSource] = useState<string>('');
  const [inlineAiText, setInlineAiText] = useState<string>('');
  const [inlineAiSuccess, setInlineAiSuccess] = useState<boolean>(false);
  const [aiMissingLocation, setAiMissingLocation] = useState<{ gov: boolean; region: boolean }>({ gov: false, region: false });

  const [baseProducts, setBaseProducts] = useState<Product[]>([]);
  const [compositeProductsData, setCompositeProductsData] = useState<any[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [employees, setEmployees] = useState<any[]>([]);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState('');
  const [selectedBookingEmployeeId, setSelectedBookingEmployeeId] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [showProductDropdown, setShowProductDropdown] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  
  const [categoriesDb, setCategoriesDb] = useState<any[]>([]);
  const [pagesDb, setPagesDb] = useState<any[]>([]);

  const governoratesList = [
    "بغداد", "البصرة", "نينوى (الموصل)", "أربيل", "النجف", "ذي قار (الناصرية)",
    "كركوك", "الأنبار (الرمادي)", "ديالى (بعقوبة)", "المثنى (السماوة)",
    "القادسية (الديوانية)", "ميسان (العمارة)", "واسط (الكوت)", "صلاح الدين (تكريت)",
    "دهوك", "السليمانية", "بابل (الحلة)", "كربلاء"
  ];

  // Fetch products from Firestore
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'products'), (snapshot) => {
      const pData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })) as Product[];
      setBaseProducts(pData);
    });
    return () => unsub();
  }, []);

  // Fetch employees
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'employees'), (snapshot) => {
      const empData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setEmployees(empData.filter((e: any) => e.isActive));
    });
    const savedEmpId = localStorage.getItem('selectedEmployeeId');
    if (savedEmpId) setSelectedEmployeeId(savedEmpId);
    const savedBookingEmpId = localStorage.getItem('selectedBookingEmployeeId');
    if (savedBookingEmpId) setSelectedBookingEmployeeId(savedBookingEmpId);
    return () => unsub();
  }, []);

  // Fetch composite products
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'composite_products'), (snapshot) => {
      const cData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setCompositeProductsData(cData);
    });
    return () => unsub();
  }, []);

  // Fetch customers
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'customers'), (snapshot) => {
      setCustomersDb(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    });
    return () => unsub();
  }, []);

  // Fetch categories to filter search results
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'categories'), (snapshot) => {
      setCategoriesDb(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    });
    return () => unsub();
  }, []);

  // Fetch pages_stores to filter search results
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'pages_stores'), (snapshot) => {
      setPagesDb(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    });
    return () => unsub();
  }, []);

  // Fetch customer history when phone is 11 digits
  useEffect(() => {
    const phone = formData.customerPhone.trim();
    const name = formData.customerName.trim().toLowerCase();
    
    // Smart Lookup: If name matches an official record exactly, we treat it as identifying the customer.
    const officialMatch = customersDb.find(c => c.name.toLowerCase() === name);
    const searchPhone = officialMatch ? officialMatch.phone : (phone.length >= 10 ? phone : null);

    if (searchPhone) {
      const fetchHistory = async () => {
        setIsSearchingHistory(true);
        try {
          // 1. Query Orders
          const qOrders = fsQuery(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'orders'), where('customerPhone', '==', searchPhone));
          const snapOrders = await getDocs(qOrders);
          
          let count = 0;
          let totalSpent = 0;
          let returns = 0;
          let deliveredCount = 0;

          snapOrders.forEach(doc => {
            const data = doc.data();
            count++;
            if (data.status === 'delivered' || data.status === 'partial') {
              totalSpent += (data.totalAmount || 0);
              deliveredCount++;
            }
            if (data.status === 'cancelled' || data.status === 'returned') {
              returns++;
            }
          });

          // 2. Query Profile
          const qCust = fsQuery(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'customers'), where('phone', '==', searchPhone));
          const snapCust = await getDocs(qCust);
          let lastProfile = null;
          if (!snapCust.empty) {
            lastProfile = snapCust.docs[0].data();
          }

          setCustomerHistory({ count, totalSpent, returns, deliveredCount, lastProfile });
        } catch (err) {
          console.error("Error fetching history:", err);
        } finally {
          setIsSearchingHistory(false);
        }
      };
      fetchHistory();
    } else {
      setCustomerHistory(null);
    }
  }, [formData.customerPhone, customersDb]);

  useEffect(() => {
    const phoneQuery = formData.customerPhone.trim();

    if (phoneQuery.length < 10) {
      setOrdersMatches([]);
      return;
    }

    const searchOrders = async () => {
      try {
        const matches: any[] = [];
        
        // Search by Phone ONLY
        const qPhone = fsQuery(
          collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'orders'), 
          where('customerPhone', '>=', phoneQuery), 
          where('customerPhone', '<=', phoneQuery + '\uf8ff'),
          limit(5)
        );
        const snapPhone = await getDocs(qPhone);
        snapPhone.forEach(doc => {
          const d = doc.data();
          matches.push({
            id: 'ord-' + doc.id,
            name: d.customerName,
            phone: d.customerPhone,
            province: d.governorate,
            area: d.region,
            source: 'order'
          });
        });

        setOrdersMatches(matches);
      } catch (err) {
        console.error("Phone search error:", err);
      }
    };

    const timer = setTimeout(searchOrders, 300); // Simple debounce
    return () => clearTimeout(timer);
  }, [formData.customerPhone]);

  // Merge products and dynamically calculate available bundles
  const products = React.useMemo(() => {
    const merged = [...baseProducts];
    
    compositeProductsData.forEach(cp => {
      // Calculate max available bundles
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
        barcode: '', // Currently composite products might not have barcodes
        units: [{ selling: cp.sellingPrice || 0, type: 'بكج' }],
        stock: { 'virtual_store': { quantity: minBundles, unit: 'بكج' } },
        isComposite: true,
        composition: cp.composition || []
      } as any);
    });
    
    return merged;
  }, [baseProducts, compositeProductsData]);

  // Form Handlers
  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    let nextValue = value;
    if (name === 'customerPhone' || name === 'customerPhone2') {
      nextValue = normalizeAndValidateIraqiPhone(value).phone;
    }
    setFormData(prev => ({
      ...prev,
      [name]: nextValue
    }));
    if (name === 'customerPhone') {
      setShowPhoneDropdown(true);
    }
  };

  const handleSelectCustomer = (customer: any) => {
    setFormData(prev => ({
      ...prev,
      customerName: customer.name,
      customerPhone: customer.phone,
      governorate: customer.province || '',
      region: customer.area || '',
      notes: customer.notes || prev.notes
    }));
    setShowPhoneDropdown(false);
    // History Effect will trigger automatically because phone matches
  };

  const handleAddReplaceNote = () => {
    setFormData(prev => {
      const tag = "استبدال هذا الطلب";
      const currentNotes = prev.notes || "";
      if (currentNotes.includes(tag)) return prev; // Avoid duplicates
      return {
        ...prev,
        notes: currentNotes ? `${currentNotes}\n${tag}` : tag
      };
    });
  };

  const applyHistoricalData = () => {
    if (customerHistory?.lastProfile) {
      const p = customerHistory.lastProfile;
      setFormData(prev => ({
        ...prev,
        customerName: p.name || prev.customerName,
        governorate: p.province || prev.governorate,
        region: p.area || prev.region,
        notes: p.notes || prev.notes
      }));
    } else if (customerHistory?.count && customerHistory.count > 0) {
       // If no profile in 'customers' collection, try to find an order with the same phone to get Name/Address
       // This is a fallback if the customer wasn't explicitly saved to the 'customers' collection.
       // However, the user mainly wants auto-fill from recognized data.
    }
  };



  const filteredCustomersByPhone = React.useMemo(() => {
    const phoneQuery = (formData.customerPhone || '').trim();
    if (phoneQuery.length < 10) return [];

    const list: any[] = [];
    const customersMatched = customersDb
      .filter(c => c.phone.includes(phoneQuery))
      .map(c => ({ ...c, source: 'customer' }));
    list.push(...customersMatched);

    ordersMatches.forEach(om => {
      if (om.phone.includes(phoneQuery) && !list.find(item => item.phone === om.phone)) {
        list.push(om);
      }
    });

    return list;
  }, [customersDb, ordersMatches, formData.customerPhone]);

  const phoneValidation = normalizeAndValidateIraqiPhone(formData.customerPhone);
  const phone2Validation = formData.customerPhone2.trim()
    ? normalizeAndValidateIraqiPhone(formData.customerPhone2)
    : { phone: '', isValid: true, length: 0, error: '' };

  const isValidPhoneNumber = (phone: string) => {
    return normalizeAndValidateIraqiPhone(phone).isValid;
  };

  const isPhoneInvalid = (formData.customerPhone.trim().length > 0 && !phoneValidation.isValid) ||
                         (hasAttemptedSubmit && !phoneValidation.isValid);

  const isPhone2Invalid = formData.customerPhone2.trim().length > 0 && !phone2Validation.isValid;

  const isFieldInvalid = (fieldName: keyof typeof formData) => {
    if (!hasAttemptedSubmit) return false;
    if (fieldName === 'notes') return false; // Optional
    if (fieldName === 'customerName') return false; // No longer required
    if (fieldName === 'governorate' || fieldName === 'region') return false; // Warning only, never blocks order entry
    if (fieldName === 'customerPhone') return isPhoneInvalid;
    return formData[fieldName].trim() === '';
  };

  const showGovMissingWarning = aiMissingLocation.gov && formData.governorate.trim() === '';
  const showRegionMissingWarning = aiMissingLocation.region && formData.region.trim() === '';

  const getInputClass = (fieldName: keyof typeof formData) => {
    return `${styles.input} ${isFieldInvalid(fieldName) ? styles.inputError : ''}`;
  };

  const hasGlobalError = hasAttemptedSubmit && (
    isPhoneInvalid ||
    isPhone2Invalid
  );

  // Cart Functions
  const calculatedTotal = cart.reduce((sum, item) => sum + (item.quantity * item.unitPrice), 0);
  const totalAmount = manualTotal !== '' ? Number(manualTotal) : calculatedTotal;

  const addToCart = (product: Product) => {
    setCart(prev => {
      const existing = prev.find(item => item.id === product.id);
      if (existing) {
        return prev.map(item => item.id === product.id ? { ...item, quantity: item.quantity + 1 } : item);
      } else {
        // Price strategy: use first unit selling price if available, else 0
        const price = (product.units && product.units.length > 0) ? product.units[0].selling : 0;
        return [...prev, { id: product.id, product, quantity: 1, unitPrice: price }];
      }
    });
    setSearchQuery('');
    setShowProductDropdown(false);
    if (searchInputRef.current) searchInputRef.current.focus();
  };

  const updateQuantity = (id: string, newQty: number) => {
    if (newQty < 1) return;
    setCart(prev => prev.map(item => item.id === id ? { ...item, quantity: newQty } : item));
  };

  const updateUnitPrice = (id: string, newPrice: number) => {
    if (newPrice < 0) return;
    setCart(prev => prev.map(item => item.id === id ? { ...item, unitPrice: newPrice } : item));
  };

  const updateItemTotal = (id: string, newTotal: number) => {
    if (newTotal < 0) return;
    setCart(prev => prev.map(item => item.id === id ? { ...item, unitPrice: newTotal / item.quantity } : item));
  };

  const removeFromCart = (id: string) => {
    setCart(prev => prev.filter(item => item.id !== id));
  };

  // AI Order Extraction Handlers
  const handleExtractWithAI = async () => {
    if (!aiRawText.trim()) {
      setAiError('يرجى كتابة أو لصق نص المحادثة أولاً.');
      return;
    }
    setIsAiLoading(true);
    setAiError('');
    setAiExtractedData(null);
    setAiSource('');

    try {
      const res = await fetch('/api/ai/parse-order', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: aiRawText
        })
      });

      const resJson = await res.json();
      if (!res.ok || !resJson.ok) {
        throw new Error(resJson.error || 'تعذر استخراج بيانات الطلب');
      }

      // 1. Employee / Current logged-in user name
      const emp = employees.find(e => e.id === selectedEmployeeId);
      const bookingEmp = employees.find(e => e.id === selectedBookingEmployeeId);
      const systemUserName = bookingEmp?.name || emp?.name || auth.currentUser?.displayName || 'المدير';

      // 2. Normalize governorate strictly to governoratesList (never guess/default when missing)
      const rawGov = (resJson.data?.governorate || '').trim().toLowerCase();
      let matchedGov = rawGov
        ? (governoratesList.find(g => {
            const baseG = g.split(' ')[0].toLowerCase();
            return g.toLowerCase().includes(rawGov) || rawGov.includes(baseG);
          }) || (resJson.data?.governorate || '').trim())
        : '';

      setAiExtractedData({
        ...resJson.data,
        customerName: resJson.data?.customerName || '',
        governorate: matchedGov
      });
      setAiSource(resJson.source || 'google_gemini_ai');
      if (resJson.aiWarning) {
        setAiError(resJson.aiWarning);
      }
    } catch (err: any) {
      setAiError(err?.message || 'حدث خطأ أثناء الاتصال بالذكاء الاصطناعي');
    } finally {
      setIsAiLoading(false);
    }
  };

  const handleApplyAiOrder = () => {
    if (!aiExtractedData) return;

    // 1. Map governorate to matching item in governoratesList
    let matchedGov = '';
    if (aiExtractedData.governorate) {
      const cleanGov = aiExtractedData.governorate.trim().toLowerCase();
      matchedGov = governoratesList.find(g => {
        const baseG = g.split(' ')[0].toLowerCase();
        return g.toLowerCase().includes(cleanGov) || cleanGov.includes(baseG);
      }) || aiExtractedData.governorate;
    }

    // 2. Replace ALL order fields cleanly as if starting a brand-new order
    const extractedRegion = (aiExtractedData.region || '').trim();
    setHasAttemptedSubmit(false);
    setCustomerHistory(null);
    setOrdersMatches([]);
    setShowPhoneDropdown(false);
    setShowGovDropdown(false);
    setFormData({
      customerName: aiExtractedData.customerName || '',
      customerPhone: aiExtractedData.customerPhone || '',
      customerPhone2: aiExtractedData.customerPhone2 || '',
      governorate: matchedGov || '',
      region: extractedRegion,
      notes: aiExtractedData.notes || '',
      paymentMethod: 'كاش عند التوصيل',
      fbLoginId: ''
    });
    setAiMissingLocation({
      gov: !matchedGov,
      region: !extractedRegion
    });

    // 3. Set total price cleanly (reset if new order has no extracted price)
    if (aiExtractedData.totalPrice && aiExtractedData.totalPrice > 0) {
      setManualTotal(aiExtractedData.totalPrice.toString());
    } else {
      setManualTotal('');
    }

    // ملاحظة: اختيار المنتجات يدوي من قبل المستخدم (بدون إضافة تلقائية من الذكاء)

    setShowAiModal(false);
    setInlineAiSuccess(true);
  };

  const handleInlineAiExtract = async () => {
    const textToParse = inlineAiText.trim();
    if (!textToParse) {
      setNotificationModal({ show: true, message: 'يرجى لصق نص المحادثة أولاً في المربع المخصص.' });
      return;
    }
    setIsAiLoading(true);
    setAiError('');
    setInlineAiSuccess(false);

    // Reset ALL previous order fields immediately so editing/re-pasting always starts like a brand-new order
    setHasAttemptedSubmit(false);
    setCustomerHistory(null);
    setOrdersMatches([]);
    setShowPhoneDropdown(false);
    setShowGovDropdown(false);
    setManualTotal('');
    setAiMissingLocation({ gov: false, region: false });
    setFormData({
      customerName: '',
      customerPhone: '',
      customerPhone2: '',
      governorate: '',
      region: '',
      notes: '',
      paymentMethod: 'كاش عند التوصيل',
      fbLoginId: ''
    });

    try {
      const res = await fetch('/api/ai/parse-order', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: textToParse })
      });

      const resJson = await res.json();
      if (!res.ok || !resJson.ok) {
        throw new Error(resJson.error || 'تعذر استخراج بيانات الطلب');
      }

      // 1. Strict Governorate match (never guess/default when missing)
      const rawGov = (resJson.data?.governorate || '').trim().toLowerCase();
      let matchedGov = rawGov
        ? (governoratesList.find(g => {
            const baseG = g.split(' ')[0].toLowerCase();
            return g.toLowerCase().includes(rawGov) || rawGov.includes(baseG);
          }) || (resJson.data?.governorate || '').trim())
        : '';
      const extractedRegion = (resJson.data?.region || '').trim();

      // 2. Populate cleanly as a brand-new order
      setFormData({
        customerName: resJson.data?.customerName || '',
        customerPhone: resJson.data?.customerPhone || '',
        customerPhone2: resJson.data?.customerPhone2 || '',
        governorate: matchedGov || '',
        region: extractedRegion,
        notes: resJson.data?.notes || '',
        paymentMethod: 'كاش عند التوصيل',
        fbLoginId: ''
      });
      setAiMissingLocation({
        gov: !matchedGov,
        region: !extractedRegion
      });

      // 3. Update total amount cleanly (reset if new order has no extracted price)
      if (resJson.data?.totalPrice && resJson.data.totalPrice > 0) {
        setManualTotal(resJson.data.totalPrice.toString());
      } else {
        setManualTotal('');
      }

      if (resJson.aiWarning) {
        setNotificationModal({
          show: true,
          message: `⚠️ تنبيه: ${resJson.aiWarning}\n\n(تمت التعبئة بالمحلل الاحتياطي مؤقتاً، يرجى مراجعة الحقول)`
        });
      } else {
        setInlineAiSuccess(true);
      }
    } catch (err: any) {
      setNotificationModal({
        show: true,
        message: `⚠️ خطأ: ${err?.message || 'تعذر الاتصال بالذكاء الاصطناعي'}`
      });
    } finally {
      setIsAiLoading(false);
    }
  };

  // Search logic
  const filteredProducts = products.filter(p => {
    if (!searchQuery) return false;
    const query = searchQuery.toLowerCase();
    
    const pNameClean = p.name?.trim().toLowerCase();
    if (!pNameClean) return false;

    // Filter out Category, Subcategory or Page names so only real items (products) show up
    const isPageName = pagesDb.some(page => page.name?.trim().toLowerCase() === pNameClean);
    if (isPageName) return false;

    const isMainCatName = categoriesDb.some(cat => cat.name?.trim().toLowerCase() === pNameClean);
    if (isMainCatName) return false;

    const isSubCatName = categoriesDb.some(cat => 
      cat.subcategories?.some((sub: any) => sub.name?.trim().toLowerCase() === pNameClean)
    );
    if (isSubCatName) return false;

    const nameMatch = p.name?.toLowerCase().includes(query);
    const barcodeMatch = p.barcode?.toLowerCase() === query;
    return nameMatch || barcodeMatch;
  });

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const query = e.currentTarget.value;
      if (!query) return;

      const exactMatch = products.find(p => p.barcode === query);
      if (exactMatch) {
         addToCart(exactMatch);
      } else {
         const validProducts = products.filter(p => {
           const pNameClean = p.name?.trim().toLowerCase();
           if (!pNameClean) return false;
           const isPageName = pagesDb.some(page => page.name?.trim().toLowerCase() === pNameClean);
           const isMainCatName = categoriesDb.some(cat => cat.name?.trim().toLowerCase() === pNameClean);
           if (isPageName || isMainCatName) return false;
           return p.name?.toLowerCase().includes(query.toLowerCase()) || p.barcode === query;
         });
         
         if (validProducts.length === 1) {
           addToCart(validProducts[0]);
         }
      }
    }
  };

  const handleKeyDownForm = (e: React.KeyboardEvent<HTMLInputElement>, nextFieldId: string) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const nextField = document.getElementById(nextFieldId);
      if (nextField) nextField.focus();
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (evt) => {
      const bstr = evt.target?.result;
      const wb = XLSX.read(bstr, { type: 'binary' });
      const wsName = wb.SheetNames[0];
      const ws = wb.Sheets[wsName];
      const data = XLSX.utils.sheet_to_json(ws);

      const parsed = data.map((row: any, idx: number) => {
        const custName = (row['اسم الزبون'] || row['الزبون'] || row['الاسم'] || row['customerName'] || row['name'] || 'زبون بدون اسم').toString().trim();
        const custPhone = (row['هاتف الزبون'] || row['رقم الهاتف'] || row['الموبايل'] || row['الهاتف'] || row['رقم الموبايل'] || row['customerPhone'] || row['phone'] || '').toString().trim();
        const custPhone2 = (row['هاتف ثاني'] || row['هاتف 2'] || row['رقم ثاني'] || row['customerPhone2'] || '').toString().trim();
        const gov = (row['المحافظة'] || row['محافظة'] || row['governorate'] || 'بغداد').toString().trim();
        const reg = (row['المنطقة'] || row['العنوان'] || row['المنطقه'] || row['region'] || row['address'] || '').toString().trim();
        const notes = (row['الملاحظات'] || row['ملاحظات'] || row['ملاحظة'] || row['notes'] || '').toString().trim();
        
        const prodStr = (row['المنتج'] || row['اسم المنتج'] || row['الصنف'] || row['المادة'] || row['productName'] || row['product'] || 'منتج عام').toString().trim();
        const matchedProd = products.find(p => p.name && p.name.trim().toLowerCase() === prodStr.toLowerCase()) || products.find(p => p.barcode && p.barcode.toString() === prodStr);

        const qty = Number(row['الكمية'] || row['العدد'] || row['quantity'] || 1) || 1;
        const itemTotal = Number(row['السعر'] || row['المبلغ'] || row['السعر الكلي'] || row['الاجمالي'] || row['totalAmount'] || row['price'] || 0);
        const unitPrice = qty > 0 ? itemTotal / qty : itemTotal;

        const rowDateVal = row['التاريخ'] || row['تاريخ الطلب'] || row['date'] || null;

        return {
          id: idx + 1,
          customerName: custName,
          customerPhone: custPhone,
          customerPhone2: custPhone2,
          governorate: gov,
          region: reg,
          notes: notes,
          productName: matchedProd ? matchedProd.name : prodStr,
          productId: matchedProd ? matchedProd.id : 'imported_' + Math.random().toString(36).substring(2, 9),
          matchedProd: matchedProd || null,
          quantity: qty,
          unitPrice: unitPrice,
          totalAmount: itemTotal,
          rawDate: rowDateVal
        };
      });

      setImportedRows(parsed);
    };
    reader.readAsBinaryString(file);
  };

  const handleSaveImportedOrders = async () => {
    if (importedRows.length === 0) return;
    if (!selectedEmployeeId || !selectedBookingEmployeeId) {
      alert("يرجى اختيار موظف الإدخال وموظف الحجز من أعلى الصفحة أولاً!");
      return;
    }

    setIsImporting(true);
    try {
      const batch = writeBatch(db);
      const ordersColl = collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'orders');
      const emp = employees.find(e => e.id === selectedEmployeeId);
      const bookingEmp = employees.find(e => e.id === selectedBookingEmployeeId);

      for (const row of importedRows) {
        const newRef = doc(ordersColl);
        
        let orderDate: any;
        if (!row.rawDate) {
          const todayStr = new Date().toISOString().split('T')[0];
          orderDate = customDate === todayStr ? serverTimestamp() : Timestamp.fromDate(new Date(customDate + 'T12:00:00'));
        } else if (typeof row.rawDate === 'number') {
          const date = new Date(Math.round((row.rawDate - 25569) * 86400 * 1000));
          orderDate = Timestamp.fromDate(date);
        } else {
          const d = new Date(row.rawDate);
          orderDate = !isNaN(d.getTime()) ? Timestamp.fromDate(d) : Timestamp.fromDate(new Date(customDate + 'T12:00:00'));
        }

        const orderData = {
          employeeId: selectedEmployeeId,
          employeeName: emp?.name || 'مجهول',
          bookingEmployeeId: selectedBookingEmployeeId,
          bookingEmployeeName: bookingEmp?.name || 'مجهول',
          customerName: row.customerName,
          customerPhone: row.customerPhone,
          customerPhone2: row.customerPhone2 || '',
          governorate: row.governorate,
          region: row.region || '',
          notes: row.notes || 'تم الاستيراد من ملف إكسل',
          paymentMethod: 'كاش عند التوصيل',
          totalAmount: row.totalAmount,
          items: [{
            productId: row.productId,
            productName: row.productName,
            quantity: row.quantity,
            unitPrice: row.unitPrice,
            total: row.totalAmount,
            isComposite: row.matchedProd?.isComposite || false,
            composition: row.matchedProd?.composition || null
          }],
          date: orderDate,
          status: importStatus, // 'pending' or 'delivered'
          is_settled: false
        };

        batch.set(newRef, orderData);

        // Deduct stock if delivered and option checked
        if (importStatus === 'delivered' && importDeductStock && row.matchedProd && row.matchedProd.stock) {
          const prodRef = doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'products', row.matchedProd.id);
          const currentStock = { ...row.matchedProd.stock };
          let remainingQty = row.quantity;
          
          for (const storeId in currentStock) {
            if (remainingQty <= 0) break;
            const available = currentStock[storeId].quantity || 0;
            if (available > 0) {
              const deduct = Math.min(available, remainingQty);
              currentStock[storeId].quantity -= deduct;
              remainingQty -= deduct;
            }
          }
          batch.update(prodRef, { stock: currentStock });
        }
      }

      await batch.commit();
      alert(`تم استيراد وحفظ ${importedRows.length} طلب بنجاح! 🎉`);
      setShowExcelModal(false);
      setImportedRows([]);
    } catch (err) {
      console.error("Error importing orders:", err);
      alert("حدث خطأ أثناء استيراد الطلبات.");
    } finally {
      setIsImporting(false);
    }
  };

  const handleSaveQuickSale = async () => {
    if (!quickProdId) {
      alert("يرجى اختيار المنتج أو الصنف المباع أولاً.");
      return;
    }
    if (!selectedEmployeeId || !selectedBookingEmployeeId) {
      alert("يرجى اختيار موظف الإدخال وموظف الحجز من أعلى الصفحة أولاً.");
      return;
    }
    const qty = Number(quickQty) || 0;
    const total = parseFloat(quickTotalAmount) || 0;
    if (qty <= 0) {
      alert("يرجى إدخال عدد قطع صحيح أكبر من صفر.");
      return;
    }
    if (total < 0) {
      alert("يرجى إدخال مبلغ صحيح.");
      return;
    }

    setIsSavingQuick(true);
    try {
      const prod = products.find(p => p.id === quickProdId);
      if (!prod) {
        alert("المنتج غير موجود.");
        return;
      }

      const batch = writeBatch(db);
      const ordersColl = collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'orders');
      const emp = employees.find(e => e.id === selectedEmployeeId);
      const bookingEmp = employees.find(e => e.id === selectedBookingEmployeeId);

      const todayStr = new Date().toISOString().split('T')[0];
      const orderDate = quickDate === todayStr ? serverTimestamp() : Timestamp.fromDate(new Date(quickDate + 'T12:00:00'));

      const unitPrice = qty > 0 ? total / qty : total;

      const newRef = doc(ordersColl);
      const orderData = {
        employeeId: selectedEmployeeId,
        employeeName: emp?.name || 'مجهول',
        bookingEmployeeId: selectedBookingEmployeeId,
        bookingEmployeeName: bookingEmp?.name || 'مجهول',
        customerName: 'مبيعات واصلة سريعة (فاتورة مجمعة)',
        customerPhone: '07000000000',
        customerPhone2: '',
        governorate: 'بغداد',
        region: 'مبيعات مباشر / مجمع',
        notes: `فاتورة مبيعات واصلة سريعة بدون تفاصيل زبائن - منتج: ${prod.name} (عدد ${qty} قطعة)`,
        paymentMethod: 'كاش عند التوصيل',
        totalAmount: total,
        items: [{
          productId: prod.id,
          productName: prod.name,
          quantity: qty,
          unitPrice: unitPrice,
          total: total,
          isComposite: (prod as any).isComposite || false,
          composition: (prod as any).composition || null
        }],
        date: orderDate,
        status: 'delivered',
        is_settled: quickSettleFinance,
        isQuickSale: true
      };

      batch.set(newRef, orderData);

      // Deduct stock if checked
      if (quickDeductStock && prod.stock) {
        const prodRef = doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'products', prod.id);
        const currentStock = { ...prod.stock };
        let remainingQty = qty;
        for (const storeId in currentStock) {
          if (remainingQty <= 0) break;
          const available = currentStock[storeId].quantity || 0;
          if (available > 0) {
            const deduct = Math.min(available, remainingQty);
            currentStock[storeId].quantity -= deduct;
            remainingQty -= deduct;
          }
        }
        batch.update(prodRef, { stock: currentStock });
      }

      await batch.commit();
      alert(`تم تسجيل وحفظ ${qty} قطعة من (${prod.name}) كمبيعات واصلة بنجاح! 🟢🎉`);
      setShowQuickSaleModal(false);
      setQuickQty(1);
      setQuickTotalAmount('');
      setQuickProdId('');
    } catch (err) {
      console.error("Error saving quick sale:", err);
      alert("حدث خطأ أثناء حفظ الفاتورة السريعة.");
    } finally {
      setIsSavingQuick(false);
    }
  };

  // Submit Logic with Batch Write
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setHasAttemptedSubmit(true);
    
    // Validation
    if (!selectedEmployeeId || !selectedBookingEmployeeId) {
      alert("يرجى اختيار الموظف مُدخل الطلب وموظف الحجز أولاً.");
      return;
    }

    const primaryPhoneCheck = normalizeAndValidateIraqiPhone(formData.customerPhone);
    const secondaryPhoneCheck = formData.customerPhone2.trim()
      ? normalizeAndValidateIraqiPhone(formData.customerPhone2)
      : { phone: '', isValid: true, length: 0, error: '' };

    if (!primaryPhoneCheck.isValid) {
      const phoneEl = document.getElementById('customerPhone');
      if (phoneEl) {
        phoneEl.focus();
        phoneEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return;
    }

    if (!secondaryPhoneCheck.isValid) {
      const phone2El = document.getElementById('customerPhone2');
      if (phone2El) {
        phone2El.focus();
        phone2El.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return;
    }

    if (cart.length === 0) {
      alert("سلة المشتريات فارغة!");
      return;
    }

    try {
      // 0. Generate Numeric Sequential ID
      const counterRef = doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'metadata', 'orderCounter');
      const nextId = await runTransaction(db, async (transaction) => {
        const counterSnap = await transaction.get(counterRef);
        let currentId = 100000; // Start numeric IDs from 100,000
        if (counterSnap.exists()) {
          currentId = counterSnap.data().lastId;
        }
        const newId = currentId + 1;
        transaction.set(counterRef, { lastId: newId }, { merge: true });
        return newId;
      });

      const batch = writeBatch(db);
      const newOrderRef = doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'orders', nextId.toString());

      const emp = employees.find(e => e.id === selectedEmployeeId);
      const bookingEmp = employees.find(e => e.id === selectedBookingEmployeeId);

      let isOrderBackordered = false;

      // 1. Determine if order is backordered
      for (const item of cart) {
        const productData = item.product as any;
        if (productData.isComposite && productData.composition) {
          for (const component of productData.composition) {
            const rawProdRef = doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'products', component.itemId);
            const rawSnap = await getDoc(rawProdRef);
            if (rawSnap.exists()) {
              const rawData = rawSnap.data();
              let totalAvailable = 0;
              Object.values(rawData.stock || {}).forEach((s: any) => {
                 const uMul = rawData.units?.find((u: any) => u.type === s.unit)?.count || 1;
                 totalAvailable += ((Number(s.quantity) || 0) - (Number(s.reserved) || 0)) * uMul;
              });
              if (totalAvailable < component.quantityNeeded * item.quantity) {
                 isOrderBackordered = true;
              }
            }
          }
        } else {
           const prodRef = doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'products', item.product.id);
           const prodSnap = await getDoc(prodRef);
           if (prodSnap.exists()) {
              const prodData = prodSnap.data();
              let totalAvailable = 0;
              Object.values(prodData.stock || {}).forEach((s: any) => {
                 const uMul = prodData.units?.find((u: any) => u.type === s.unit)?.count || 1;
                 totalAvailable += ((Number(s.quantity) || 0) - (Number(s.reserved) || 0)) * uMul;
              });
              if (totalAvailable < item.quantity) {
                 isOrderBackordered = true;
              }
           }
        }
      }

      // 2. Save Order Document
      const todayStr = new Date().toISOString().split('T')[0];
      const isToday = customDate === todayStr || !customDate;
      const orderDate = isToday ? serverTimestamp() : Timestamp.fromDate(new Date(customDate + 'T12:00:00'));

      const orderData = {
        employeeId: selectedEmployeeId,
        employeeName: emp?.name || 'مجهول',
        bookingEmployeeId: selectedBookingEmployeeId,
        bookingEmployeeName: bookingEmp?.name || 'مجهول',
        customerName: formData.customerName || 'زبون',
        customerPhone: formData.customerPhone,
        customerPhone2: formData.customerPhone2,
        governorate: formData.governorate,
        region: formData.region,
        notes: formData.notes,
        paymentMethod: formData.paymentMethod,
        fbLoginId: formData.fbLoginId,
        totalAmount: totalAmount,
        items: cart.map(item => {
          const p = item.product as any;
          return {
            productId: item.id,
            productName: item.product.name,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            total: item.quantity * item.unitPrice,
            isComposite: p.isComposite || false,
            composition: p.composition || null
          };
        }),
        date: serverTimestamp(),
        status: isOrderBackordered ? 'backordered' : 'pending',

        is_settled: false
      };

      batch.set(newOrderRef, orderData);

      // 3. Reserve Stock for Products
      for (const item of cart) {
        const productData = item.product as any;

        // --- Handle Composite Products (BOM) ---
        if (productData.isComposite && productData.composition) {
          for (const component of productData.composition) {
            const rawProdRef = doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'products', component.itemId);
            const rawSnap = await getDoc(rawProdRef);
            
            if (rawSnap.exists()) {
              const rawData = rawSnap.data();
              let stock = { ...rawData.stock };
              let remainingToReserve = component.quantityNeeded * item.quantity;
              
              const firstStoreKey = Object.keys(stock)[0] || 'default_store';
              if (!stock[firstStoreKey]) {
                 stock[firstStoreKey] = { quantity: 0, reserved: remainingToReserve, unit: rawData.units?.[0]?.type || 'قطعة' };
              } else {
                 stock[firstStoreKey].reserved = (stock[firstStoreKey].reserved || 0) + remainingToReserve;
              }

              batch.update(rawProdRef, { stock });
            }
          }
        } 
        // --- Handle Regular Products ---
        else {
          const prodRef = doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'products', item.product.id);
          const prodSnap = await getDoc(prodRef);
          
          if (prodSnap.exists()) {
            const prodData = prodSnap.data();
            let stock = { ...prodData.stock };
            let remainingToReserve = item.quantity;

            const firstStoreKey = Object.keys(stock)[0] || 'default_store';
            if (!stock[firstStoreKey]) {
               stock[firstStoreKey] = { quantity: 0, reserved: remainingToReserve, unit: prodData.units?.[0]?.type || 'قطعة' };
            } else {
               stock[firstStoreKey].reserved = (stock[firstStoreKey].reserved || 0) + remainingToReserve;
            }

            batch.update(prodRef, { stock });
          }
        }
      }

      // Commit Batch
      await batch.commit();

      // --- Trigger Meta & TikTok Pixels for each item in the order ---
      try {
        const baseUrl = window.location.origin;
        const orderId = newOrderRef.id;
        for (const item of cart) {
          const pixelPayload = {
            orderId: orderId,
            productId: item.product.id,
            productName: item.product.name,
            quantity: item.quantity,
            value: item.unitPrice * item.quantity,
            currency: 'IQD',
            email: '',
            phone: formData.customerPhone,
            firstName: formData.customerName,
            state: formData.governorate,
            userId: auth.currentUser?.uid || 'anonymous',
            client_ip: '127.0.0.1',
            user_agent: window.navigator.userAgent,
            event_source_url: window.location.href
          };

          // Trigger Meta Pixel
          fetch(`${baseUrl}/api/webhooks/meta-purchase`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(pixelPayload)
          }).catch(e => console.error("Meta API error:", e));

          // Trigger TikTok Pixel
          fetch(`${baseUrl}/api/webhooks/tiktok-purchase`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(pixelPayload)
          }).catch(e => console.error("TikTok API error:", e));
        }
      } catch (pixelErr) {
        console.error("Failed to trigger Pixels:", pixelErr);
      }

      triggerBottomToast('تم حفظ الطلب وتحديث المخزون بنجاح!');
      
      // Reset State
      setHasAttemptedSubmit(false);
      setFormData({
        customerName: '', 
        customerPhone: '', 
        customerPhone2: '', 
        governorate: '', 
        region: '', 
        notes: '',
        paymentMethod: 'كاش عند التوصيل',
        fbLoginId: ''
      });
      setCart([]);
      setSearchQuery('');
      setManualTotal('');
      setInlineAiText('');
      setInlineAiSuccess(false);
      setAiRawText('');
      setAiExtractedData(null);
      setAiMissingLocation({ gov: false, region: false });
      
    } catch (error) {
      console.error("Error creating order: ", error);
      alert("حدث خطأ أثناء حفظ الطلب. يرجى المحاولة مرة أخرى.");
    }
  };

  return (
    <div className={styles.container}>
      
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', background: 'var(--surface)', padding: '1.1rem 1.5rem', borderRadius: '16px', border: '1.5px solid var(--border)', flexWrap: 'wrap', gap: '1rem', boxShadow: '0 4px 20px -2px rgba(139, 92, 246, 0.08)' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '1.35rem', color: 'var(--text-main)', fontWeight: '800' }}>✍️ إدخال الطلبات والمبيعات</h1>
          <p style={{ margin: '4px 0 0 0', fontSize: '0.85rem', color: 'var(--text-muted)' }}>اختر بين الإدخال الفردي المفصل للزبائن، أو تسجيل المبيعات الواصلة السريعة دفعة واحدة</p>
        </div>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <button 
            type="button"
            onClick={() => {
              setShowAiModal(true);
              setAiError('');
            }}
            style={{ 
              padding: '0.7rem 1.25rem', 
              background: 'linear-gradient(135deg, #6366f1 0%, #8b5cf6 50%, #d946ef 100%)', 
              color: '#fff', 
              fontWeight: 'bold', 
              border: 'none', 
              borderRadius: '8px', 
              cursor: 'pointer', 
              display: 'flex', 
              alignItems: 'center', 
              gap: '8px', 
              boxShadow: '0 4px 15px rgba(139, 92, 246, 0.35)', 
              fontSize: '0.92rem' 
            }}
          >
            <span style={{ fontSize: '1.15rem' }}>✨</span>
            <span>إدخال ذكي بالذكاء الاصطناعي (AI)</span>
          </button>
          <button 
            type="button"
            onClick={() => setShowQuickSaleModal(true)}
            style={{ 
              padding: '0.7rem 1.25rem', 
              background: 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)', 
              color: '#fff', 
              fontWeight: 'bold', 
              border: 'none', 
              borderRadius: '8px', 
              cursor: 'pointer', 
              display: 'flex', 
              alignItems: 'center', 
              gap: '8px', 
              boxShadow: '0 4px 15px rgba(245, 158, 11, 0.25)', 
              fontSize: '0.92rem' 
            }}
          >
            <span>⚡ مبيعات واصلة سريعة (بدون أسماء)</span>
          </button>
          <button 
            type="button"
            onClick={() => setShowExcelModal(true)}
            style={{ 
              padding: '0.7rem 1.1rem', 
              background: 'var(--surface)', 
              color: 'var(--text-main)', 
              fontWeight: 'bold', 
              border: '1.5px solid var(--border)', 
              borderRadius: '8px', 
              cursor: 'pointer', 
              display: 'flex', 
              alignItems: 'center', 
              gap: '6px', 
              fontSize: '0.9rem',
              boxShadow: '0 2px 6px rgba(0,0,0,0.03)'
            }}
          >
            <span>📥 استيراد Excel</span>
          </button>
        </div>
      </div>

      <div className={styles.contentWrapper}>
      <div className={styles.mainLayout}>
        <div className={`${styles.formSection} ${hasGlobalError ? styles.formWrapperError : ''}`}>
          <form onSubmit={handleSubmit}>
          
          {/* Compact Integrated Date Banner */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', marginBottom: '1.25rem', background: 'rgba(139, 92, 246, 0.04)', padding: '0.75rem 1rem', borderRadius: '10px', border: '1px solid rgba(139, 92, 246, 0.15)', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <span style={{ color: 'var(--text-main)', fontSize: '0.85rem', fontWeight: 'bold' }}>📅 تاريخ تسجيل الطلب (لإحصائيات الأيام السابقة):</span>
              <input 
                type="date"
                className={styles.input}
                value={customDate}
                onChange={(e) => setCustomDate(e.target.value)}
                style={{ width: 'auto', padding: '0.4rem 0.75rem', borderColor: customDate === new Date().toISOString().split('T')[0] ? 'var(--border)' : '#10b981', background: 'var(--surface)', color: customDate === new Date().toISOString().split('T')[0] ? 'var(--text-main)' : '#059669', fontWeight: 'bold', borderRadius: '6px', fontSize: '0.85rem' }}
              />
              {customDate !== new Date().toISOString().split('T')[0] && (
                <span style={{ color: '#d97706', fontSize: '0.8rem', background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.25)', padding: '3px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
                  ⚠️ أثر رجعي ({customDate})
                </span>
              )}
            </div>
            {customDate !== new Date().toISOString().split('T')[0] && (
              <button 
                type="button"
                onClick={() => setCustomDate(new Date().toISOString().split('T')[0])}
                style={{ padding: '0.35rem 0.85rem', background: 'rgba(16, 185, 129, 0.15)', color: '#059669', border: '1px solid rgba(16, 185, 129, 0.3)', fontWeight: 'bold', borderRadius: '6px', cursor: 'pointer', fontSize: '0.82rem' }}
              >
                تاريخ اليوم 🟢
              </button>
            )}
          </div>

          <div style={{ display: 'flex', gap: '1rem', marginBottom: '1.25rem', background: 'rgba(139, 92, 246, 0.03)', padding: '0.9rem 1rem', borderRadius: '10px', border: '1px solid rgba(139, 92, 246, 0.12)' }}>
            <div className={styles.formGroup} style={{ flex: 1, marginBottom: 0 }}>
              <label className={styles.label} style={{ color: '#7c3aed', fontWeight: '700' }}>مُدخل الطلب (عنده النظام) *</label>
              <select 
                className={styles.input}
                value={selectedEmployeeId}
                onChange={(e) => {
                  setSelectedEmployeeId(e.target.value);
                  localStorage.setItem('selectedEmployeeId', e.target.value);
                }}
                required
              >
                <option value="">-- اختر موظف الإدخال --</option>
                {employees.map(emp => (
                  <option key={emp.id} value={emp.id}>{emp.name}</option>
                ))}
              </select>
            </div>
            
            <div className={styles.formGroup} style={{ flex: 1, marginBottom: 0 }}>
              <label className={styles.label} style={{ color: '#2563eb', fontWeight: '700' }}>موظف الحجز (منزل الطلب) *</label>
              <select 
                className={styles.input}
                value={selectedBookingEmployeeId}
                onChange={(e) => {
                  setSelectedBookingEmployeeId(e.target.value);
                  localStorage.setItem('selectedBookingEmployeeId', e.target.value);
                }}
                required
              >
                <option value="">-- اختر موظف الحجز --</option>
                {employees.map(emp => (
                  <option key={emp.id} value={emp.id}>{emp.name}</option>
                ))}
              </select>
            </div>
          </div>

          {/* إدخال طلبات بالذكاء */}
          <div
            className={styles.formGroup}
            style={{
              background: inlineAiSuccess
                ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.16) 0%, rgba(5, 150, 105, 0.12) 100%)'
                : 'linear-gradient(135deg, rgba(139, 92, 246, 0.06) 0%, rgba(99, 102, 241, 0.06) 100%)',
              padding: '0.9rem 1.1rem',
              borderRadius: '12px',
              border: inlineAiSuccess ? '1.5px solid #10b981' : '1.5px solid rgba(139, 92, 246, 0.25)',
              boxShadow: inlineAiSuccess ? '0 0 18px rgba(16, 185, 129, 0.22)' : 'none',
              marginBottom: '1.5rem',
              alignItems: 'flex-start',
              transition: 'all 0.3s ease'
            }}
          >
            <label className={styles.label} style={{ color: inlineAiSuccess ? '#10b981' : '#7c3aed', paddingTop: '8px', display: 'flex', flexDirection: 'column', gap: '3px', transition: 'color 0.3s ease' }}>
              <span style={{ fontSize: '0.95rem', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '5px' }}>
                <span>{inlineAiSuccess ? '✅' : '🤖'}</span> إدخال بالذكاء
              </span>
              <span style={{ fontSize: '0.74rem', color: inlineAiSuccess ? '#10b981' : 'var(--text-muted)', fontWeight: inlineAiSuccess ? '700' : 'normal' }}>
                {inlineAiSuccess ? 'تم استخراج الطلب' : '(الصق محادثة الزبون)'}
              </span>
            </label>
            <div style={{ flex: 1, display: 'flex', gap: '10px', alignItems: 'center' }}>
              <textarea 
                rows={2}
                className={styles.textarea}
                style={{ 
                  minHeight: '55px', 
                  marginBottom: 0, 
                  background: inlineAiSuccess ? 'rgba(16, 185, 129, 0.08)' : 'var(--surface)', 
                  border: inlineAiSuccess ? '1.5px solid #10b981' : '1.5px solid rgba(139, 92, 246, 0.3)', 
                  color: 'var(--text-main)', 
                  fontSize: '0.9rem',
                  borderRadius: '8px',
                  transition: 'all 0.3s ease'
                }}
                placeholder={inlineAiSuccess ? '✅ تم تعبئة بيانات الطلب بنجاح! الصق طلباً جديداً هنا متى شئت...' : 'الصق نص محادثة الزبون من الواتساب هنا، واضغط Enter أو زر الاستخراج لتعبئة الحقول أدناه تلقائياً...'}
                value={inlineAiText}
                onChange={(e) => {
                  setInlineAiText(e.target.value);
                  if (inlineAiSuccess) setInlineAiSuccess(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleInlineAiExtract();
                  }
                }}
              />
              <button
                type="button"
                disabled={isAiLoading || !inlineAiText.trim()}
                onClick={handleInlineAiExtract}
                style={{
                  padding: '0.75rem 1.25rem',
                  background: isAiLoading
                    ? 'var(--surface-hover)'
                    : inlineAiText.trim()
                      ? 'linear-gradient(135deg, #6366f1 0%, #8b5cf6 50%, #7c3aed 100%)'
                      : inlineAiSuccess
                        ? 'rgba(16, 185, 129, 0.18)'
                        : 'var(--surface-hover)',
                  color: isAiLoading
                    ? 'var(--text-muted)'
                    : inlineAiText.trim()
                      ? '#ffffff'
                      : inlineAiSuccess
                        ? '#10b981'
                        : 'var(--text-muted)',
                  border: isAiLoading
                    ? '1px solid var(--border)'
                    : inlineAiText.trim()
                      ? 'none'
                      : inlineAiSuccess
                        ? '1px solid rgba(16, 185, 129, 0.5)'
                        : '1px solid var(--border)',
                  borderRadius: '8px',
                  fontWeight: 'bold',
                  fontSize: '0.9rem',
                  cursor: (!inlineAiText.trim() || isAiLoading) ? 'not-allowed' : 'pointer',
                  boxShadow: inlineAiText.trim() ? '0 4px 15px rgba(139, 92, 246, 0.35)' : 'none',
                  whiteSpace: 'nowrap',
                  height: '55px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  transition: 'all 0.25s'
                }}
              >
                {isAiLoading ? '⏳ جاري الاستخراج...' : (inlineAiSuccess ? '✅ تم الاستخراج (إعادة استخراج)' : '⚡ استخراج وتعبئة')}
              </button>
              {inlineAiText.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setInlineAiText('');
                    setInlineAiSuccess(false);
                  }}
                  title="مسح النص"
                  style={{
                    padding: '0 0.75rem',
                    height: '55px',
                    background: 'var(--surface-hover)',
                    color: 'var(--text-muted)',
                    border: '1px solid var(--border)',
                    borderRadius: '8px',
                    fontWeight: 'bold',
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                >
                  ✕ مسح
                </button>
              )}
            </div>
          </div>

          <div className={styles.formGroup}>
            <label className={styles.label}>اسم الزبون (اختياري)</label>
            <input 
              id="customerName"
              type="text" 
              name="customerName"
              className={getInputClass('customerName')}
              value={formData.customerName}
              onChange={handleChange}
              onKeyDown={(e) => handleKeyDownForm(e, 'customerPhone')}
              placeholder="أدخل اسم الزبون إذا توفر (اختياري)..."
              autoComplete="off"
            />
          </div>

          <div className={styles.formGroup}>
            <label className={styles.label}>هاتف الزبون</label>
            <div className={styles.searchableSelectContainer}>
              <div className={styles.inputWrapper}>
                <input 
                  id="customerPhone"
                  type="text" 
                  name="customerPhone"
                  className={getInputClass('customerPhone')} 
                  value={formData.customerPhone}
                  onChange={handleChange}
                  onFocus={() => setShowPhoneDropdown(true)}
                  onBlur={() => setTimeout(() => setShowPhoneDropdown(false), 200)}
                  onKeyDown={(e) => handleKeyDownForm(e, 'customerPhone2')}
                  placeholder="07XXXXXXXXX (11 رقماً)"
                  autoComplete="off"
                />
                {isPhoneInvalid && (
                  <span
                    className={styles.errorMessage}
                    style={{
                      display: 'block',
                      marginTop: '6px',
                      color: '#ef4444',
                      fontWeight: 700,
                      fontSize: '0.84rem',
                      background: 'rgba(239, 68, 68, 0.08)',
                      border: '1px solid rgba(239, 68, 68, 0.25)',
                      padding: '5px 10px',
                      borderRadius: '8px'
                    }}
                  >
                    {phoneValidation.error}
                  </span>
                )}
                {!isPhoneInvalid && phoneValidation.isValid && (
                  <span style={{ display: 'block', marginTop: '4px', color: '#059669', fontWeight: 700, fontSize: '0.78rem' }}>
                    ✓ رقم هاتف صحيح (11 رقماً)
                  </span>
                )}
              </div>
              {showPhoneDropdown && formData.customerPhone.trim().length >= 10 && filteredCustomersByPhone.length > 0 && (
                <ul className={styles.dropdownList}>
                  {filteredCustomersByPhone.length > 0 ? (
                    filteredCustomersByPhone.map((customer: any) => (
                    <li 
                      key={customer.id} 
                      className={styles.dropdownItem}
                      onPointerDown={(e) => { e.preventDefault(); handleSelectCustomer(customer); }}
                    >
                      <div className={styles.customerRow}>
                        <div className={styles.customerMain}>
                          <span className={styles.custName}>{customer.name}</span>
                          <span className={styles.custPhone}>{customer.phone}</span>
                        </div>
                        <div className={styles.customerBadges}>
                          {customer.source === 'customer' ? (
                            <span className={`${styles.sourceBadge} ${styles.badgeRecord}`}>سجل</span>
                          ) : (
                            <span className={`${styles.sourceBadge} ${styles.badgeOrder}`}>أرشيف</span>
                          )}
                          {customer.tag && <span className={styles.custTag}>({customer.tag})</span>}
                        </div>
                      </div>
                    </li>
                    ))
                  ) : (
                    <li className={styles.dropdownItem} style={{ color: 'var(--text-muted)' }}>لا توجد نتائج مطابقة في سجل العملاء</li>
                  )}
                </ul>
              )}
            </div>
          </div>

          <div className={styles.formGroup}>
            <label className={styles.label}>رقم هاتف ثاني للزبون (اختياري)</label>
            <div style={{ flex: 1 }}>
              <input 
                id="customerPhone2"
                type="text" 
                name="customerPhone2"
                className={`${styles.input} ${isPhone2Invalid ? styles.inputError : ''}`} 
                value={formData.customerPhone2}
                onChange={handleChange}
                onKeyDown={(e) => handleKeyDownForm(e, 'governorate')}
                placeholder="أدخل الهاتف الثاني إذا توفر..."
                autoComplete="off"
              />
              {isPhone2Invalid && (
                <span
                  style={{
                    display: 'block',
                    marginTop: '6px',
                    color: '#ef4444',
                    fontWeight: 700,
                    fontSize: '0.82rem',
                    background: 'rgba(239, 68, 68, 0.08)',
                    border: '1px solid rgba(239, 68, 68, 0.25)',
                    padding: '5px 10px',
                    borderRadius: '8px'
                  }}
                >
                  {phone2Validation.error}
                </span>
              )}
            </div>
          </div>

          <div className={styles.formGroup}>
            <label className={styles.label}>المحافظة</label>
            <div style={{ flex: 1 }}>
              <div className={styles.searchableSelectContainer}>
                <input 
                  id="governorate"
                  type="text" 
                  name="governorate"
                  className={getInputClass('governorate')} 
                  style={showGovMissingWarning ? { borderColor: '#f59e0b', boxShadow: '0 0 0 2px rgba(245, 158, 11, 0.2)' } : undefined}
                  value={formData.governorate}
                  onChange={(e) => {
                    handleChange(e);
                    setShowGovDropdown(true);
                  }}
                  onFocus={() => setShowGovDropdown(true)}
                  onBlur={() => setTimeout(() => setShowGovDropdown(false), 200)}
                  onKeyDown={(e) => handleKeyDownForm(e, 'region')}
                  placeholder="اختر المحافظة أو اكتب للبحث"
                  autoComplete="off"
                />
                <span className={styles.selectArrow}>▼</span>
                
                {showGovDropdown && (
                  <ul className={styles.dropdownList}>
                    {governoratesList
                      .filter(gov => gov.includes(formData.governorate))
                      .map((gov, index) => (
                        <li 
                          key={index} 
                          className={styles.dropdownItem}
                          onPointerDown={(e) => {
                            e.preventDefault();
                            setFormData(prev => ({ ...prev, governorate: gov }));
                            setShowGovDropdown(false);
                          }}
                        >
                          {gov}
                        </li>
                      ))}
                    {governoratesList.filter(gov => gov.includes(formData.governorate)).length === 0 && (
                      <li className={styles.dropdownItem} style={{ color: 'var(--text-muted)' }}>لا توجد نتائج مطابقة</li>
                    )}
                  </ul>
                )}
              </div>
              {showGovMissingWarning && (
                <span
                  style={{
                    display: 'block',
                    marginTop: '6px',
                    color: '#d97706',
                    fontWeight: 700,
                    fontSize: '0.83rem',
                    background: 'rgba(245, 158, 11, 0.12)',
                    border: '1px solid rgba(245, 158, 11, 0.38)',
                    padding: '5px 10px',
                    borderRadius: '8px'
                  }}
                >
                  ⚠️ تحذير: المحافظة غير موجودة في الطلب
                </span>
              )}
            </div>
          </div>

          <div className={styles.formGroup}>
            <label className={styles.label}>المنطقة</label>
            <div style={{ flex: 1 }}>
              <input 
                id="region"
                type="text" 
                name="region"
                className={getInputClass('region')} 
                style={showRegionMissingWarning ? { borderColor: '#f59e0b', boxShadow: '0 0 0 2px rgba(245, 158, 11, 0.2)' } : undefined}
                value={formData.region}
                onChange={handleChange}
                onKeyDown={(e) => handleKeyDownForm(e, 'notes')}
              />
              {showRegionMissingWarning && (
                <span
                  style={{
                    display: 'block',
                    marginTop: '6px',
                    color: '#d97706',
                    fontWeight: 700,
                    fontSize: '0.83rem',
                    background: 'rgba(245, 158, 11, 0.12)',
                    border: '1px solid rgba(245, 158, 11, 0.38)',
                    padding: '5px 10px',
                    borderRadius: '8px'
                  }}
                >
                  ⚠️ تحذير: المنطقة غير موجودة في الطلب
                </span>
              )}
            </div>
          </div>

          {/* Editable Total Amount */}
          <div className={styles.formGroup}>
            <label className={styles.label}>المبلغ الكلي (دينار)</label>
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', background: 'rgba(16, 185, 129, 0.05)', borderRadius: '10px', border: '1.5px solid rgba(16, 185, 129, 0.25)', overflow: 'hidden' }}>
              <input 
                type="text" 
                inputMode="numeric"
                dir="ltr"
                className={styles.input} 
                style={{ border: 'none', background: 'transparent', flex: 1, color: '#059669', fontWeight: '800', fontSize: '1.15rem', textAlign: 'right', fontFamily: 'system-ui, sans-serif', padding: '0.75rem 1rem' }}
                value={manualTotal !== '' ? new Intl.NumberFormat('en-US').format(Number(manualTotal)) : new Intl.NumberFormat('en-US').format(calculatedTotal)}
                onChange={(e) => {
                  const val = e.target.value.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d).toString());
                  const numericVal = val.replace(/[^0-9]/g, '');
                  setManualTotal(numericVal);
                }}
                placeholder="تلقائي..."
              />
              <span style={{ color: '#059669', fontWeight: '800', padding: '0 1.25rem', fontSize: '0.95rem', background: 'rgba(16, 185, 129, 0.1)', height: '100%', display: 'flex', alignItems: 'center' }}>د.ع</span>
            </div>
          </div>

          <div className={styles.formGroup}>
            <label className={styles.label}>طريقة الدفع</label>
            <select 
              name="paymentMethod"
              className={styles.input}
              value={formData.paymentMethod}
              onChange={handleChange}
            >
              <option value="كاش عند التوصيل">كاش عند التوصيل</option>
              <option value="حوالة زين كاش">حوالة زين كاش</option>
              <option value="حوالة بنكية">حوالة بنكية</option>
            </select>
          </div>

          <div className={styles.formGroup}>
            <div className={styles.labelWithAction}>
              <label className={styles.label}>ملاحظات الطلب</label>
              <button 
                type="button" 
                className={styles.replaceBtn}
                onClick={handleAddReplaceNote}
              >
                🔄 استبدال
              </button>
            </div>
            <textarea 
              id="notes"
              name="notes"
              className={styles.textarea} 
              value={formData.notes}
              onChange={handleChange}
              rows={3}
            />
          </div>

          <div className={styles.submitBtnContainer}>
            <button type="submit" className={styles.submitBtn}>
              حفظ الطلب
            </button>
            <Link href="/orders/list" className={styles.secondaryBtn}>
              جميع الطلبات
            </Link>
          </div>

          </form>
        </div>

        {/* Customer Info Card (Left of the form) */}
        {customerHistory && (
          <div className={styles.customerInfoCard}>
            <div className={styles.cardHeader}>
              <span className={styles.cardIcon}>👤</span>
              <h3>معلومات الزبون</h3>
            </div>
            
            <div className={styles.statsGrid}>
              <div className={styles.statItem}>
                <span className={styles.statIcon} style={{ background: 'rgba(59, 130, 246, 0.1)' }}>📦</span>
                <div className={styles.statInfo}>
                  <span className={styles.statLabel}>إجمالي الطلبات</span>
                  <span className={styles.statValue}>{customerHistory.count}</span>
                </div>
              </div>

              <div className={styles.statItem}>
                <span className={styles.statIcon} style={{ background: 'rgba(16, 185, 129, 0.1)' }}>✅</span>
                <div className={styles.statInfo}>
                  <span className={styles.statLabel}>ناجحة</span>
                  <span className={`${styles.statValue} ${styles.successText}`}>{customerHistory.deliveredCount}</span>
                </div>
              </div>
              
              <div className={styles.statItem}>
                <span className={styles.statIcon} style={{ background: 'rgba(239, 68, 68, 0.1)' }}>❌</span>
                <div className={styles.statInfo}>
                  <span className={styles.statLabel}>راجعة</span>
                  <span className={`${styles.statValue} ${styles.failText}`}>{customerHistory.returns}</span>
                </div>
              </div>

              <div className={styles.statItem}>
                <span className={styles.statIcon} style={{ background: 'rgba(251, 191, 36, 0.1)' }}>📈</span>
                <div className={styles.statInfo}>
                  <span className={styles.statLabel}>نسبة الاستلام</span>
                  <span className={styles.statValue} style={{ color: '#d97706' }}>
                    {customerHistory.count > 0 
                      ? Math.round((customerHistory.deliveredCount / customerHistory.count) * 100) 
                      : 0}%
                  </span>
                </div>
              </div>
            </div>

            <div className={styles.totalSpentSection}>
               <span className={styles.statLabel}>إجمالي الإنفاق (المستلم)</span>
               <span className={styles.totalSpentValue}>{new Intl.NumberFormat('en-US').format(customerHistory.totalSpent)} د.ع</span>
            </div>

            {customerHistory.returns > 0 && (
              <div className={styles.returnWarning}>
                <span className={styles.warningIcon}>⚠️</span>
                <span>تحذير: لديه {customerHistory.returns} طلبات مرتجعة سابقاً!</span>
              </div>
            )}

            {customerHistory.lastProfile && (
              <div className={styles.autoFillPrompt}>
                <p>هل تود تعبئة البيانات تلقائياً؟</p>
                <button 
                  type="button" 
                  className={styles.autoFillBtn}
                  onClick={applyHistoricalData}
                >
                  نعم، تعبئة الآن ✨
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* LEFT COLUMN: CART (POS UI) */}
      <div className={styles.cartSection}>
        <div className={styles.cartHeaderContainer}>
          <div className={styles.cartTitleBg}>سلة الزبون</div>
        </div>

        <div className={styles.productSearchContainer}>
          <input 
            type="text" 
            ref={searchInputRef}
            className={styles.productSearchInput}
            placeholder="ابحث عن صنف أو امسح الباركود..."
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setShowProductDropdown(true);
            }}
            onFocus={() => setShowProductDropdown(true)}
            onKeyDown={handleSearchKeyDown}
            onBlur={() => setTimeout(() => setShowProductDropdown(false), 200)}
          />
          <span className={styles.searchIcon}>🔍</span>

          {showProductDropdown && searchQuery && (
            <ul className={styles.dropdownList} style={{ top: 'calc(100% - 1.5rem)', left: '1.5rem', right: '1.5rem' }}>
              {filteredProducts.map(p => (
                <li key={p.id} className={styles.dropdownItem} onPointerDown={(e) => { e.preventDefault(); addToCart(p); }}>
                  <strong>{p.name}</strong> {p.barcode && <small style={{color: 'var(--text-muted)'}}>({p.barcode})</small>}
                </li>
              ))}
              {filteredProducts.length === 0 && (
                <li className={styles.dropdownItem} style={{ color: 'var(--text-muted)' }}>لا توجد منتجات مطابقة</li>
              )}
            </ul>
          )}
        </div>

        <div className={styles.cartItemsContainer}>
          {cart.length > 0 ? (
            <table className={styles.cartTable}>
              <thead>
                <tr>
                  <th>الصنف</th>
                  <th>الكمية</th>
                  <th>السعر المفرد</th>
                  <th>الإجمالي</th>
                  <th>حذف</th>
                </tr>
              </thead>
              <tbody>
                {cart.map(item => (
                  <tr key={item.id}>
                    <td style={{ fontWeight: 'bold' }}>{item.product.name}</td>
                    <td>
                      <div className={styles.qtyControl}>
                        <button type="button" className={styles.qtyBtn} onClick={() => updateQuantity(item.id, item.quantity + 1)}>+</button>
                        <input 
                          type="number" 
                          className={styles.qtyInput} 
                          value={item.quantity} 
                          onChange={(e) => {
                            const val = parseInt(e.target.value) || 1;
                            updateQuantity(item.id, val);
                          }}
                        />
                        <button type="button" className={styles.qtyBtn} onClick={() => updateQuantity(item.id, item.quantity - 1)}>-</button>
                      </div>
                    </td>
                    <td>
                      <input 
                        type="text" 
                        className={styles.priceInput} 
                        value={new Intl.NumberFormat('en-US').format(item.unitPrice)} 
                        onChange={(e) => {
                          const val = parseFloat(e.target.value.replace(/,/g, '')) || 0;
                          updateUnitPrice(item.id, val);
                        }}
                      />
                    </td>
                    <td>
                      <input 
                        type="text" 
                        className={styles.priceInput} 
                        value={`${new Intl.NumberFormat('en-US').format(item.quantity * item.unitPrice)} د.ع`} 
                        onChange={(e) => {
                          const val = parseFloat(e.target.value.replace(/,/g, '').replace(' د.ع', '')) || 0;
                          updateItemTotal(item.id, val);
                        }}
                        style={{ color: '#10B981', fontWeight: 'bold' }}
                      />
                    </td>
                    <td>
                      <button type="button" className={styles.deleteBtn} onClick={() => removeFromCart(item.id)}>🗑️</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className={styles.emptyCart}>
              <div className={styles.emptyCartIcon}>🛒</div>
              <p>السلة فارغة. ابحث عن أصناف لإضافتها.</p>
            </div>
          )}
        </div>
      </div>
      </div>

      {bottomToast.show && (
        <div className={styles.bottomToast} role="status" aria-live="polite">
          <span style={{ fontSize: '1.15rem' }}>✅</span>
          <span>{bottomToast.message}</span>
          <button
            type="button"
            className={styles.bottomToastClose}
            onClick={() => setBottomToast({ show: false, message: '' })}
            aria-label="إغلاق الإشعار"
          >
            ✕
          </button>
        </div>
      )}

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

      {showExcelModal && (
        <div className={styles.modalOverlay} style={{ zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0, 0, 0, 0.8)', backdropFilter: 'blur(8px)' }}>
          <div style={{ background: '#0f172a', border: '1px solid rgba(255, 255, 255, 0.15)', borderRadius: '16px', width: '90%', maxWidth: '1000px', maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.7)' }}>
            
            {/* Modal Header */}
            <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid rgba(255, 255, 255, 0.1)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(255, 255, 255, 0.02)' }}>
              <h2 style={{ margin: 0, color: '#fff', fontSize: '1.25rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span>📥 استيراد طلبات من ملف Excel دفعة واحدة</span>
              </h2>
              <button 
                type="button"
                onClick={() => { setShowExcelModal(false); setImportedRows([]); }}
                style={{ background: 'transparent', border: 'none', color: '#94a3b8', fontSize: '1.5rem', cursor: 'pointer' }}
              >
                ×
              </button>
            </div>

            {/* Modal Body */}
            <div style={{ padding: '1.5rem', overflowY: 'auto', flex: 1 }}>
              
              {/* Instructions and File Input */}
              <div style={{ background: 'rgba(139, 92, 246, 0.08)', border: '1px dashed rgba(139, 92, 246, 0.4)', borderRadius: '12px', padding: '1.5rem', textAlign: 'center', marginBottom: '1.5rem' }}>
                <p style={{ margin: '0 0 1rem 0', color: '#c4b5fd', fontSize: '0.95rem', lineHeight: '1.6' }}>
                  يرجى التأكد من اختيار موظف الإدخال وموظف الحجز من أعلى الصفحة أولاً. <br />
                  يمكن أن يحتوي شيت الإكسل على أعمدة مثل: (اسم الزبون، هاتف الزبون، المحافظة، المنطقة، المنتج، الكمية، السعر، التاريخ).
                </p>
                <label style={{ display: 'inline-block', padding: '0.75rem 1.5rem', background: 'linear-gradient(135deg, #8b5cf6 0%, #6d28d9 100%)', color: '#fff', fontWeight: 'bold', borderRadius: '8px', cursor: 'pointer', boxShadow: '0 4px 12px rgba(139, 92, 246, 0.3)' }}>
                  <span>📂 اختر ملف Excel (.xlsx / .xls / .csv)</span>
                  <input type="file" accept=".xlsx,.xls,.csv" onChange={handleFileUpload} style={{ display: 'none' }} />
                </label>
              </div>

              {/* Status & Options Selection */}
              {importedRows.length > 0 && (
                <div style={{ background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.3)', borderRadius: '12px', padding: '1.25rem', marginBottom: '1.5rem', display: 'flex', flexWrap: 'wrap', gap: '1.5rem', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <label style={{ display: 'block', color: '#10b981', fontWeight: 'bold', marginBottom: '6px', fontSize: '0.95rem' }}>
                      🎯 حالة الطلبات المستوردة عند الحفظ:
                    </label>
                    <select 
                      value={importStatus}
                      onChange={(e) => setImportStatus(e.target.value)}
                      style={{ padding: '0.6rem 1rem', background: '#0f172a', color: '#fff', border: '1px solid #10b981', borderRadius: '8px', fontWeight: 'bold', fontSize: '0.95rem' }}
                    >
                      <option value="pending">⏳ قيد الانتظار (طلب جديد عادي)</option>
                      <option value="delivered">🟢 واصل ومكتمل (طلبات قديمة واصلة)</option>
                    </select>
                  </div>

                  {importStatus === 'delivered' && (
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#fff', fontWeight: 'bold', cursor: 'pointer', background: 'rgba(0,0,0,0.3)', padding: '0.6rem 1rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.1)' }}>
                      <input 
                        type="checkbox" 
                        checked={importDeductStock} 
                        onChange={(e) => setImportDeductStock(e.target.checked)} 
                        style={{ width: '18px', height: '18px', accentColor: '#10b981' }}
                      />
                      <span>☑ خصم كميات المنتجات المباعة من رصيد المخزون تلقائياً</span>
                    </label>
                  )}
                </div>
              )}

              {/* Preview Table */}
              {importedRows.length > 0 ? (
                <div>
                  <h3 style={{ margin: '0 0 1rem 0', color: '#fff', fontSize: '1.1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span>👀 معاينة الطلبات المستخرجة من الملف ({importedRows.length} طلب):</span>
                    <span style={{ fontSize: '0.85rem', color: '#94a3b8', fontWeight: 'normal' }}>تأكد من مطابقة أسماء المنتجات مع المخزن</span>
                  </h3>
                  <div style={{ maxHeight: '350px', overflowY: 'auto', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '8px' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'right', fontSize: '0.9rem', color: '#e2e8f0' }}>
                      <thead style={{ background: 'rgba(255, 255, 255, 0.05)', position: 'sticky', top: 0, zIndex: 10 }}>
                        <tr>
                          <th style={{ padding: '10px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>#</th>
                          <th style={{ padding: '10px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>الزبون</th>
                          <th style={{ padding: '10px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>الهاتف</th>
                          <th style={{ padding: '10px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>المحافظة / المنطقة</th>
                          <th style={{ padding: '10px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>المنتج بالمخزن</th>
                          <th style={{ padding: '10px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>الكمية</th>
                          <th style={{ padding: '10px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>المبلغ الكلي</th>
                        </tr>
                      </thead>
                      <tbody>
                        {importedRows.map((r, i) => (
                          <tr key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', background: i % 2 === 0 ? 'transparent' : 'rgba(255,255,255,0.02)' }}>
                            <td style={{ padding: '8px 10px' }}>{r.id}</td>
                            <td style={{ padding: '8px 10px', fontWeight: 'bold' }}>{r.customerName}</td>
                            <td style={{ padding: '8px 10px', fontFamily: 'monospace' }}>{r.customerPhone}</td>
                            <td style={{ padding: '8px 10px' }}>{r.governorate} {r.region && `- ${r.region}`}</td>
                            <td style={{ padding: '8px 10px' }}>
                              {r.matchedProd ? (
                                <span style={{ color: '#10b981', background: 'rgba(16, 185, 129, 0.15)', padding: '3px 8px', borderRadius: '4px', display: 'inline-block', fontWeight: 'bold' }}>
                                  ✔ {r.matchedProd.name}
                                </span>
                              ) : (
                                <span style={{ color: '#fbbf24', background: 'rgba(251, 191, 36, 0.15)', padding: '3px 8px', borderRadius: '4px', display: 'inline-block' }}>
                                  ⚠️ {r.productName} (غير مدرج)
                                </span>
                              )}
                            </td>
                            <td style={{ padding: '8px 10px', fontWeight: 'bold' }}>{r.quantity}</td>
                            <td style={{ padding: '8px 10px', color: '#38bdf8', fontWeight: 'bold' }}>{new Intl.NumberFormat('en-US').format(r.totalAmount)} د.ع</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div style={{ textAlign: 'center', padding: '3rem 1rem', color: '#64748b' }}>
                  <div style={{ fontSize: '3rem', marginBottom: '1rem' }}>📊</div>
                  <p style={{ margin: 0 }}>لم يتم اختيار ملف بعد. اختر ملف Excel لعرض ومعاينة الطلبات هنا.</p>
                </div>
              )}

            </div>

            {/* Modal Footer */}
            <div style={{ padding: '1.25rem 1.5rem', borderTop: '1px solid rgba(255, 255, 255, 0.1)', display: 'flex', justifyContent: 'flex-end', gap: '1rem', background: 'rgba(255, 255, 255, 0.02)' }}>
              <button 
                type="button"
                onClick={() => { setShowExcelModal(false); setImportedRows([]); }}
                style={{ padding: '0.75rem 1.5rem', background: 'rgba(255, 255, 255, 0.1)', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer' }}
              >
                إلغاء
              </button>
              <button 
                type="button"
                disabled={importedRows.length === 0 || isImporting}
                onClick={handleSaveImportedOrders}
                style={{ padding: '0.75rem 2rem', background: importedRows.length === 0 ? '#475569' : 'linear-gradient(135deg, #10b981 0%, #059669 100%)', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: importedRows.length === 0 ? 'not-allowed' : 'pointer', boxShadow: importedRows.length > 0 ? '0 4px 12px rgba(16, 185, 129, 0.3)' : 'none' }}
              >
                {isImporting ? '⏳ جاري حفظ الطلبات...' : `🚀 تأكيد وحفظ (${importedRows.length}) طلب`}
              </button>
            </div>

          </div>
        </div>
      )}

      {showQuickSaleModal && (
        <div className={styles.modalOverlay} style={{ zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0, 0, 0, 0.85)', backdropFilter: 'blur(10px)' }}>
          <div style={{ background: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.4)', borderRadius: '16px', width: '90%', maxWidth: '650px', maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.8)' }}>
            
            {/* Modal Header */}
            <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid rgba(255, 255, 255, 0.1)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.15) 0%, rgba(217, 119, 6, 0.15) 100%)' }}>
              <h2 style={{ margin: 0, color: '#f59e0b', fontSize: '1.25rem', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 'bold' }}>
                <span>⚡ تسجيل مبيعات واصلة سريعة (فاتورة مجمعة)</span>
              </h2>
              <button 
                type="button"
                onClick={() => setShowQuickSaleModal(false)}
                style={{ background: 'transparent', border: 'none', color: '#94a3b8', fontSize: '1.5rem', cursor: 'pointer' }}
              >
                ×
              </button>
            </div>

            {/* Modal Body */}
            <div style={{ padding: '1.5rem', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '1.25rem', textAlign: 'right' }}>
              
              <div style={{ background: 'rgba(245, 158, 11, 0.1)', border: '1px dashed rgba(245, 158, 11, 0.4)', borderRadius: '10px', padding: '1rem', color: '#fde68a', fontSize: '0.9rem', lineHeight: '1.6' }}>
                💡 <strong>هذه الميزة مخصصة للسرعة والراحة:</strong> تُسجل الطلبات القديمة الواصلة دفعة واحدة لضبط جرد المخزن، وأرباح الفئة والبيج، ورصيد الخزينة <strong>بدون إدخال أسماء الزبائن أو عناوينهم نهائياً!</strong>
              </div>

              {/* Date & Product Selection */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                <div>
                  <label style={{ display: 'block', color: '#cbd5e1', fontWeight: 'bold', marginBottom: '6px', fontSize: '0.9rem' }}>
                    📅 تاريخ المبيعات القديم:
                  </label>
                  <input 
                    type="date"
                    value={quickDate}
                    onChange={(e) => setQuickDate(e.target.value)}
                    style={{ width: '100%', padding: '0.7rem 1rem', background: '#1e293b', color: '#fff', border: '1px solid #f59e0b', borderRadius: '8px', fontWeight: 'bold', fontSize: '0.95rem' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', color: '#cbd5e1', fontWeight: 'bold', marginBottom: '6px', fontSize: '0.9rem' }}>
                    📦 المنتج أو الصنف المباع *:
                  </label>
                  <select 
                    value={quickProdId}
                    onChange={(e) => setQuickProdId(e.target.value)}
                    style={{ width: '100%', padding: '0.7rem 1rem', background: '#1e293b', color: '#fff', border: '1px solid rgba(255,255,255,0.2)', borderRadius: '8px', fontWeight: 'bold', fontSize: '0.95rem' }}
                  >
                    <option value="">-- اختر المنتج من المخزن --</option>
                    {products.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.name} {p.stock ? `(المتوفر: ${Object.values(p.stock).reduce((s: number, st: any) => s + (st.quantity || 0), 0)})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Quantity & Total Amount */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                <div>
                  <label style={{ display: 'block', color: '#cbd5e1', fontWeight: 'bold', marginBottom: '6px', fontSize: '0.9rem' }}>
                    🔢 العدد الكلي المباع والواصل *:
                  </label>
                  <input 
                    type="number"
                    min="1"
                    value={quickQty}
                    onChange={(e) => setQuickQty(parseInt(e.target.value) || 0)}
                    placeholder="مثال: 15"
                    style={{ width: '100%', padding: '0.7rem 1rem', background: '#1e293b', color: '#38bdf8', border: '1px solid rgba(255,255,255,0.2)', borderRadius: '8px', fontWeight: 'bold', fontSize: '1.1rem', textAlign: 'center' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', color: '#cbd5e1', fontWeight: 'bold', marginBottom: '6px', fontSize: '0.9rem' }}>
                    💰 المبلغ الإجمالي المستلم (دينار) *:
                  </label>
                  <input 
                    type="text"
                    value={quickTotalAmount}
                    onChange={(e) => setQuickTotalAmount(e.target.value.replace(/[^0-9]/g, ''))}
                    placeholder="مثال: 450000"
                    style={{ width: '100%', padding: '0.7rem 1rem', background: '#1e293b', color: '#10b981', border: '1px solid rgba(255,255,255,0.2)', borderRadius: '8px', fontWeight: 'bold', fontSize: '1.1rem', textAlign: 'center' }}
                  />
                  {quickTotalAmount && (
                    <div style={{ fontSize: '0.8rem', color: '#94a3b8', marginTop: '4px', textAlign: 'left' }}>
                      ({new Intl.NumberFormat('en-US').format(Number(quickTotalAmount))} د.ع)
                    </div>
                  )}
                </div>
              </div>

              {/* Automation Options */}
              <div style={{ background: 'rgba(255, 255, 255, 0.03)', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '10px', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}>
                  <input 
                    type="checkbox" 
                    checked={quickDeductStock} 
                    onChange={(e) => setQuickDeductStock(e.target.checked)} 
                    style={{ width: '18px', height: '18px', accentColor: '#10b981' }}
                  />
                  <span>☑ خصم العدد المباع ({quickQty} قطعة) من رصيد المخزن تلقائياً</span>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}>
                  <input 
                    type="checkbox" 
                    checked={quickSettleFinance} 
                    onChange={(e) => setQuickSettleFinance(e.target.checked)} 
                    style={{ width: '18px', height: '18px', accentColor: '#10b981' }}
                  />
                  <span>☑ تسديد الحساب مالياً وإيداع المبلغ في صندوق الخزينة مباشرة</span>
                </label>
              </div>

            </div>

            {/* Modal Footer */}
            <div style={{ padding: '1.25rem 1.5rem', borderTop: '1px solid rgba(255, 255, 255, 0.1)', display: 'flex', justifyContent: 'flex-end', gap: '1rem', background: 'rgba(255, 255, 255, 0.02)' }}>
              <button 
                type="button"
                onClick={() => setShowQuickSaleModal(false)}
                style={{ padding: '0.75rem 1.5rem', background: 'rgba(255, 255, 255, 0.1)', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer' }}
              >
                إلغاء
              </button>
              <button 
                type="button"
                disabled={!quickProdId || isSavingQuick}
                onClick={handleSaveQuickSale}
                style={{ padding: '0.75rem 2rem', background: !quickProdId ? '#475569' : 'linear-gradient(135deg, #10b981 0%, #059669 100%)', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: !quickProdId ? 'not-allowed' : 'pointer', boxShadow: quickProdId ? '0 4px 15px rgba(16, 185, 129, 0.4)' : 'none', fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '8px' }}
              >
                {isSavingQuick ? '⏳ جاري التسجيل...' : `🚀 اعتماد وحفظ المبيعات الواصلة 🟢`}
              </button>
            </div>

          </div>
        </div>
      )}
      {/* AI Order Extraction Modal */}
      {showAiModal && (
        <div className={styles.modalOverlay} style={{ zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0, 0, 0, 0.85)', backdropFilter: 'blur(8px)', padding: '1rem' }}>
          <div style={{ background: '#0f172a', border: '1px solid rgba(139, 92, 246, 0.3)', borderRadius: '16px', width: '95%', maxWidth: '750px', maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 25px 50px -12px rgba(139, 92, 246, 0.3)' }}>
            
            {/* Header */}
            <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid rgba(255, 255, 255, 0.1)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'linear-gradient(90deg, rgba(99, 102, 241, 0.15) 0%, rgba(217, 70, 239, 0.15) 100%)' }}>
              <h2 style={{ margin: 0, color: '#fff', fontSize: '1.25rem', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '1.4rem' }}>🤖</span>
                <span>إدخال الطلب بالذكاء الاصطناعي (وصلة الذكاء)</span>
              </h2>
              <button 
                type="button" 
                onClick={() => { setShowAiModal(false); setAiExtractedData(null); setAiError(''); }}
                style={{ background: 'transparent', border: 'none', color: '#94a3b8', fontSize: '1.5rem', cursor: 'pointer', lineHeight: 1 }}
              >
                ×
              </button>
            </div>

            {/* Body */}
            <div style={{ padding: '1.5rem', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              
              {/* Instructions */}
              <div style={{ background: 'rgba(99, 102, 241, 0.08)', border: '1px solid rgba(99, 102, 241, 0.25)', borderRadius: '10px', padding: '0.9rem 1.1rem', color: '#c7d2fe', fontSize: '0.88rem', lineHeight: '1.6' }}>
                💡 <strong>طريقة الاستخدام:</strong> الصق نص محادثة الزبون من الواتساب أو الإنستغرام كما هي، وسيقوم الذكاء الاصطناعي باستخراج اسم الزبون، ورقم الهاتف، والمحافظة، والعنوان، والسعر، والملاحظات تلقائياً وتعبئتها في الاستمارة فوراً.
              </div>

              {/* Sample Quick Fill Buttons */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span style={{ color: '#94a3b8', fontSize: '0.8rem', fontWeight: 'bold' }}>نماذج تجريبية سريعة:</span>
                <button
                  type="button"
                  onClick={() => setAiRawText("السلام عليكم خوية\nاريد احجز هذا المنتج\nالاسم: كرار حيدر علي\nالرقم: 07801234567\nرقم ثاني: 07709876543\nالمحافظة: النجف الاشرف\nالمنطقة: حي السلام قرب جامع الامام\nالسعر الكلي: 35000 مع التوصيل\nالعدد: 2\nملاحظة: التوصيل بعد الساعة 5 العصر")}
                  style={{ padding: '4px 10px', background: 'rgba(255, 255, 255, 0.08)', color: '#a5b4fc', border: '1px solid rgba(165, 180, 252, 0.2)', borderRadius: '6px', fontSize: '0.8rem', cursor: 'pointer' }}
                >
                  📍 تجربة (النجف)
                </button>
                <button
                  type="button"
                  onClick={() => setAiRawText("مرحبا اريد اطلب\nالاسم: سارة احمد\nالموبايل: 07712345678\nبغداد - المنصور شارع الرواد مقابيل مطعم الساعة\nالسعر 25 الف\nالملاحظة: الاتصال قبل الوصول بنصف ساعة")}
                  style={{ padding: '4px 10px', background: 'rgba(255, 255, 255, 0.08)', color: '#a5b4fc', border: '1px solid rgba(165, 180, 252, 0.2)', borderRadius: '6px', fontSize: '0.8rem', cursor: 'pointer' }}
                >
                  📍 تجربة (بغداد)
                </button>
                <button
                  type="button"
                  onClick={() => setAiRawText("هلو عيني، سجل طلبية باسم مصطفى البصراوي\nرقمي 07788990011\nالبصرة - العشار شارع الكويت\nالسعر 40000")}
                  style={{ padding: '4px 10px', background: 'rgba(255, 255, 255, 0.08)', color: '#a5b4fc', border: '1px solid rgba(165, 180, 252, 0.2)', borderRadius: '6px', fontSize: '0.8rem', cursor: 'pointer' }}
                >
                  📍 تجربة (البصرة)
                </button>
              </div>

              {/* Text Area */}
              <div>
                <label style={{ display: 'block', color: '#e2e8f0', fontWeight: 'bold', fontSize: '0.9rem', marginBottom: '6px' }}>
                  📝 نص محادثة الزبون:
                </label>
                <textarea
                  rows={6}
                  value={aiRawText}
                  onChange={(e) => setAiRawText(e.target.value)}
                  placeholder="الصق رسالة الزبون من الواتساب أو الإنستغرام هنا..."
                  style={{ width: '100%', padding: '0.85rem', background: 'rgba(0, 0, 0, 0.5)', border: '1px solid rgba(255, 255, 255, 0.15)', borderRadius: '10px', color: '#fff', fontSize: '0.92rem', lineHeight: '1.5', resize: 'vertical', boxSizing: 'border-box' }}
                />
              </div>

              {/* Extract Button */}
              <div>
                <button
                  type="button"
                  disabled={isAiLoading || !aiRawText.trim()}
                  onClick={handleExtractWithAI}
                  style={{
                    width: '100%',
                    padding: '0.85rem',
                    background: (!aiRawText.trim() || isAiLoading) ? '#334155' : 'linear-gradient(135deg, #6366f1 0%, #8b5cf6 50%, #d946ef 100%)',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '10px',
                    fontWeight: 'bold',
                    fontSize: '1rem',
                    cursor: (!aiRawText.trim() || isAiLoading) ? 'not-allowed' : 'pointer',
                    boxShadow: aiRawText.trim() ? '0 4px 15px rgba(139, 92, 246, 0.4)' : 'none',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '10px'
                  }}
                >
                  {isAiLoading ? '⏳ جاري المعالجة والاستخراج بالذكاء الاصطناعي...' : '⚡ استخراج بيانات الطلب فوراً'}
                </button>
              </div>

              {/* Error Banner */}
              {aiError && (
                <div style={{ background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)', borderRadius: '8px', padding: '0.75rem 1rem', color: '#fca5a5', fontSize: '0.88rem' }}>
                  ⚠️ {aiError}
                </div>
              )}

              {/* Extracted Preview Result (Fully Editable Inputs) */}
              {aiExtractedData && (
                <div style={{ background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.3)', borderRadius: '12px', padding: '1.25rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', borderBottom: '1px solid rgba(16, 185, 129, 0.2)', paddingBottom: '0.5rem' }}>
                    <div style={{ color: '#10b981', fontWeight: 'bold', fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>✅ تم الاستخراج بنجاح (يمكنك تعديل أي حقل مباشرة):</span>
                    </div>
                    {aiSource && (
                      <span style={{ fontSize: '0.75rem', background: 'rgba(16, 185, 129, 0.2)', color: '#6ee7b7', padding: '2px 8px', borderRadius: '4px' }}>
                        المصدر: {aiSource === 'google_gemini_ai' ? 'Google Gemini AI ⚡' : 'المحلل الذكي'}
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem', fontSize: '0.88rem' }}>
                    <div style={{ background: 'rgba(0,0,0,0.4)', padding: '0.6rem 0.8rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.08)' }}>
                      <label style={{ color: '#94a3b8', display: 'block', fontSize: '0.75rem', marginBottom: '4px' }}>👤 اسم الزبون:</label>
                      <input
                        type="text"
                        value={aiExtractedData.customerName || ''}
                        onChange={(e) => setAiExtractedData((prev: any) => ({ ...prev, customerName: e.target.value }))}
                        style={{ width: '100%', padding: '6px 10px', background: 'rgba(15, 23, 42, 0.9)', border: '1px solid #334155', borderRadius: '6px', color: '#fff', fontSize: '0.9rem', outline: 'none' }}
                      />
                    </div>

                    {/* Primary Phone */}
                    {(() => {
                      const pInfo = normalizeIraqiPhone(aiExtractedData.customerPhone || '');
                      return (
                        <div style={{ background: 'rgba(0,0,0,0.4)', padding: '0.6rem 0.8rem', borderRadius: '8px', border: pInfo.warning ? '1px solid #ef4444' : '1px solid rgba(255,255,255,0.08)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                            <label style={{ color: '#94a3b8', fontSize: '0.75rem' }}>📞 رقم الهاتف الأساسي:</label>
                            {pInfo.warning ? (
                              <span style={{ color: '#f87171', fontSize: '0.72rem', fontWeight: 'bold' }}>{pInfo.warning}</span>
                            ) : pInfo.isValid ? (
                              <span style={{ color: '#4ade80', fontSize: '0.72rem', fontWeight: 'bold' }}>✓ رقم صحيح (11 رقم)</span>
                            ) : null}
                          </div>
                          <input
                            type="text"
                            value={aiExtractedData.customerPhone || ''}
                            onChange={(e) => {
                              const cleaned = normalizeIraqiPhone(e.target.value);
                              setAiExtractedData((prev: any) => ({ ...prev, customerPhone: cleaned.phone }));
                            }}
                            placeholder="07xxxxxxxxx"
                            style={{ width: '100%', padding: '6px 10px', background: 'rgba(15, 23, 42, 0.9)', border: pInfo.warning ? '1px solid #ef4444' : '1px solid #334155', borderRadius: '6px', color: pInfo.warning ? '#fca5a5' : '#38bdf8', fontSize: '0.95rem', direction: 'ltr', outline: 'none', fontWeight: 'bold' }}
                          />
                        </div>
                      );
                    })()}

                    {/* Secondary Phone */}
                    {(() => {
                      const p2Info = aiExtractedData.customerPhone2 ? normalizeIraqiPhone(aiExtractedData.customerPhone2) : null;
                      return (
                        <div style={{ background: 'rgba(0,0,0,0.4)', padding: '0.6rem 0.8rem', borderRadius: '8px', border: p2Info?.warning ? '1px solid #ef4444' : '1px solid rgba(255,255,255,0.08)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                            <label style={{ color: '#94a3b8', fontSize: '0.75rem' }}>📱 رقم هاتف احتياطي:</label>
                            {p2Info?.warning ? (
                              <span style={{ color: '#f87171', fontSize: '0.72rem', fontWeight: 'bold' }}>{p2Info.warning}</span>
                            ) : p2Info?.isValid ? (
                              <span style={{ color: '#4ade80', fontSize: '0.72rem', fontWeight: 'bold' }}>✓ صحيح</span>
                            ) : null}
                          </div>
                          <input
                            type="text"
                            value={aiExtractedData.customerPhone2 || ''}
                            onChange={(e) => {
                              const cleaned = normalizeIraqiPhone(e.target.value);
                              setAiExtractedData((prev: any) => ({ ...prev, customerPhone2: cleaned.phone }));
                            }}
                            placeholder="فارغ (إن وجد)"
                            style={{ width: '100%', padding: '6px 10px', background: 'rgba(15, 23, 42, 0.9)', border: p2Info?.warning ? '1px solid #ef4444' : '1px solid #334155', borderRadius: '6px', color: p2Info?.warning ? '#fca5a5' : '#38bdf8', fontSize: '0.95rem', direction: 'ltr', outline: 'none' }}
                          />
                        </div>
                      );
                    })()}

                    <div style={{ background: 'rgba(0,0,0,0.4)', padding: '0.6rem 0.8rem', borderRadius: '8px', border: !aiExtractedData.governorate ? '1px solid rgba(245, 158, 11, 0.5)' : '1px solid rgba(255,255,255,0.08)' }}>
                      <label style={{ color: '#94a3b8', display: 'block', fontSize: '0.75rem', marginBottom: '4px' }}>📍 المحافظة (مطابقة للنظام):</label>
                      <select
                        value={aiExtractedData.governorate || ''}
                        onChange={(e) => setAiExtractedData((prev: any) => ({ ...prev, governorate: e.target.value }))}
                        style={{ width: '100%', padding: '6px 10px', background: '#0f172a', border: !aiExtractedData.governorate ? '1px solid #f59e0b' : '1px solid #334155', borderRadius: '6px', color: '#fbbf24', fontSize: '0.9rem', outline: 'none' }}
                      >
                        <option value="">اختر المحافظة...</option>
                        {governoratesList.map((gov) => (
                          <option key={gov} value={gov}>{gov}</option>
                        ))}
                      </select>
                      {!aiExtractedData.governorate && (
                        <span style={{ display: 'block', marginTop: '5px', color: '#fbbf24', fontSize: '0.76rem', fontWeight: 'bold' }}>
                          ⚠️ تحذير: المحافظة غير موجودة في الطلب
                        </span>
                      )}
                    </div>

                    <div style={{ background: 'rgba(0,0,0,0.4)', padding: '0.6rem 0.8rem', borderRadius: '8px', border: !aiExtractedData.region ? '1px solid rgba(245, 158, 11, 0.5)' : '1px solid rgba(255,255,255,0.08)' }}>
                      <label style={{ color: '#94a3b8', display: 'block', fontSize: '0.75rem', marginBottom: '4px' }}>🗺️ المنطقة / العنوان التفصيلي:</label>
                      <input
                        type="text"
                        value={aiExtractedData.region || ''}
                        onChange={(e) => setAiExtractedData((prev: any) => ({ ...prev, region: e.target.value }))}
                        style={{ width: '100%', padding: '6px 10px', background: 'rgba(15, 23, 42, 0.9)', border: !aiExtractedData.region ? '1px solid #f59e0b' : '1px solid #334155', borderRadius: '6px', color: '#fff', fontSize: '0.9rem', outline: 'none' }}
                      />
                      {!aiExtractedData.region && (
                        <span style={{ display: 'block', marginTop: '5px', color: '#fbbf24', fontSize: '0.76rem', fontWeight: 'bold' }}>
                          ⚠️ تحذير: المنطقة غير موجودة في الطلب
                        </span>
                      )}
                    </div>

                    {/* Total Price */}
                    <div style={{ background: 'rgba(0,0,0,0.4)', padding: '0.6rem 0.8rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.08)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                        <label style={{ color: '#94a3b8', fontSize: '0.75rem' }}>💰 السعر الإجمالي:</label>
                        {aiExtractedData.totalPrice > 0 && (
                          <span style={{ color: '#34d399', fontSize: '0.75rem', fontWeight: 'bold' }}>
                            {new Intl.NumberFormat('en-US').format(aiExtractedData.totalPrice)} د.ع
                          </span>
                        )}
                      </div>
                      <input
                        type="text"
                        value={aiExtractedData.totalPrice ? new Intl.NumberFormat('en-US').format(aiExtractedData.totalPrice) : ''}
                        onChange={(e) => {
                          const digitsOnly = toEnglishDigits(e.target.value).replace(/\D/g, '');
                          const num = parseInt(digitsOnly, 10);
                          setAiExtractedData((prev: any) => ({ ...prev, totalPrice: isNaN(num) ? 0 : num }));
                        }}
                        placeholder="20,000"
                        style={{ width: '100%', padding: '6px 10px', background: 'rgba(15, 23, 42, 0.9)', border: '1px solid #334155', borderRadius: '6px', color: '#34d399', fontSize: '1rem', fontWeight: 'bold', direction: 'ltr', outline: 'none' }}
                      />
                    </div>
                  </div>

                  <div style={{ marginTop: '0.75rem', background: 'rgba(0,0,0,0.4)', padding: '0.6rem 0.8rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.08)' }}>
                    <label style={{ color: '#94a3b8', display: 'block', fontSize: '0.75rem', marginBottom: '4px' }}>📝 ملاحظات إضافية:</label>
                    <input
                      type="text"
                      value={aiExtractedData.notes || ''}
                      onChange={(e) => setAiExtractedData((prev: any) => ({ ...prev, notes: e.target.value }))}
                      placeholder="لا توجد ملاحظات"
                      style={{ width: '100%', padding: '6px 10px', background: 'rgba(15, 23, 42, 0.9)', border: '1px solid #334155', borderRadius: '6px', color: '#cbd5e1', fontSize: '0.88rem', outline: 'none' }}
                    />
                  </div>

                  <div style={{ marginTop: '0.6rem', padding: '0.4rem 0.6rem', background: 'rgba(59, 130, 246, 0.1)', border: '1px solid rgba(59, 130, 246, 0.25)', borderRadius: '6px', color: '#93c5fd', fontSize: '0.78rem' }}>
                    ℹ️ ملاحظة: اختيار المنتجات والمواد يتم يدوياً من قائمة المنتجات بالصفحة بدون تدخل الذكاء الاصطناعي.
                  </div>

                  <div style={{ marginTop: '1.25rem', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                    <button
                      type="button"
                      onClick={() => setAiExtractedData(null)}
                      style={{ padding: '0.6rem 1.25rem', background: 'rgba(255, 255, 255, 0.1)', color: '#cbd5e1', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold' }}
                    >
                      إعادة المحاولة
                    </button>
                    <button
                      type="button"
                      onClick={handleApplyAiOrder}
                      style={{ padding: '0.65rem 1.75rem', background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', fontSize: '0.95rem', boxShadow: '0 4px 12px rgba(16, 185, 129, 0.4)', display: 'flex', alignItems: 'center', gap: '8px' }}
                    >
                      <span>🚀 تطبيق وتعبئة الاستمارة فوراً</span>
                    </button>
                  </div>
                </div>
              )}

            </div>
          </div>
        </div>
      )}
    </div>
  );
}
