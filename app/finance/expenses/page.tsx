"use client";

import React, { useState, useEffect, useRef } from 'react';
import styles from './page.module.css';
import SearchableSelect from '../../../components/SearchableSelect';
import { db, auth } from "../../../lib/firebase";
import {
  collection, onSnapshot, addDoc, updateDoc, deleteDoc,
  doc, serverTimestamp, writeBatch
} from 'firebase/firestore';

// Helper to compress and convert image to low-quality JPEG Base64
const compressImageToBase64 = (file: File): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target?.result as string;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_WIDTH = 800;
        const MAX_HEIGHT = 800;
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > MAX_WIDTH) {
            height *= MAX_WIDTH / width;
            width = MAX_WIDTH;
          }
        } else {
          if (height > MAX_HEIGHT) {
            width *= MAX_HEIGHT / height;
            height = MAX_HEIGHT;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas context not available'));
        ctx.drawImage(img, 0, 0, width, height);

        // Export as low-quality JPEG (0.6 quality is highly compressed and small)
        const base64 = canvas.toDataURL('image/jpeg', 0.6);
        resolve(base64);
      };
      img.onerror = (err) => reject(err);
    };
    reader.onerror = (err) => reject(err);
  });
};

// Types
interface Expense {
  id: string;
  categoryId: string;
  categoryName: string;
  amount: number;
  currency: string;
  date: string;
  time: string;
  details: string;
  pageName: string;
  branchName?: string;
  itemName?: string;
  walletId?: string;
  walletName?: string;
  isArchived?: boolean;
  tags?: string[];
  createdAt: any;
  imageUrl?: string;
  imageUrls?: string[];
}

const toLocalDate = (d: Date) => {
  const date = new Date(d.getTime() - (d.getTimezoneOffset() * 60000));
  return date.toISOString().split('T')[0];
};

export default function ExpensesPage() {
  const [isMounted, setIsMounted] = useState(false);
  const [categories, setCategories] = useState<any[]>([]);
  const [tagsList, setTagsList] = useState<any[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [pages, setPages] = useState<any[]>([]);
  const [allCategories, setAllCategories] = useState<any[]>([]);
  const [allProducts, setAllProducts] = useState<any[]>([]);
  const [wallets, setWallets] = useState<any[]>([]);
  const [treasuryTransactions, setTreasuryTransactions] = useState<any[]>([]);

  // Form State
  const [categoryId, setCategoryId] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('IQD');
  const [date, setDate] = useState('');
  const [details, setDetails] = useState('');
  const [selectedPageId, setSelectedPageId] = useState('');
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [selectedItemId, setSelectedItemId] = useState('');
  const [selectedWalletId, setSelectedWalletId] = useState('');
  const [imagePreviews, setImagePreviews] = useState<string[]>([]);
  const [imageUrls, setImageUrls] = useState<string[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [activeImagesList, setActiveImagesList] = useState<string[] | null>(null);

  // Filtering & Search State
  const [searchQuery, setSearchQuery] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const datePickerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const expenseFormRef = useRef<HTMLFormElement>(null);
  const amountWrapperRef = useRef<HTMLDivElement>(null);
  const amountInputRef = useRef<HTMLInputElement>(null);
  const dateWrapperRef = useRef<HTMLDivElement>(null);
  const dateInputRef = useRef<HTMLInputElement>(null);
  const detailsWrapperRef = useRef<HTMLDivElement>(null);
  const detailsInputRef = useRef<HTMLTextAreaElement>(null);
  const lastBackspaceRef = useRef<number>(0);
  const [editingField, setEditingField] = useState<'amount' | 'date' | 'details' | null>(null);

  const isQuickDoubleBackspace = (e: React.KeyboardEvent) => {
    if (e.key !== 'Backspace' || e.repeat) return false;
    const now = Date.now();
    if (now - lastBackspaceRef.current <= 380) {
      lastBackspaceRef.current = 0;
      return true;
    }
    lastBackspaceRef.current = now;
    return false;
  };

  const [colFilters, setColFilters] = useState<{ date: string; category: string[]; tags: string[]; costCenter: string; details: string; amount: string }>({ date: '', category: [], tags: [], costCenter: '', details: '', amount: '' });
  const [isCatFilterOpen, setIsCatFilterOpen] = useState(false);
  const [isTagFilterOpen, setIsTagFilterOpen] = useState(false);
  const [sortConfig, setSortConfig] = useState<{ key: string | null, direction: 'asc' | 'desc' }>({ key: null, direction: 'asc' });

  const handleSort = (key: string) => {
    if (sortConfig.key === key) {
      setSortConfig({ key, direction: sortConfig.direction === 'asc' ? 'desc' : 'asc' });
    } else {
      setSortConfig({ key, direction: 'asc' });
    }
  };

  const renderSortIcon = (key: string) => {
    if (sortConfig.key === key) {
      return sortConfig.direction === 'asc' ? ' 🔼' : ' 🔽';
    }
    return <span style={{ opacity: 0.3 }}> ↕️</span>;
  };

  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'current' | 'archive'>('current');
  const [showArchivedInActive, setShowArchivedInActive] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string, type: 'success' | 'error' } | null>(null);

  // Aggregated Expenses Summary States
  const [showSummary, setShowSummary] = useState(false);
  const [expandedSummaryPages, setExpandedSummaryPages] = useState<Record<string, boolean>>({});
  const [expandedSummaryBranches, setExpandedSummaryBranches] = useState<Record<string, boolean>>({});


  useEffect(() => {
    setIsMounted(true);
    const today = toLocalDate(new Date());
    setDate(today);

    // Default range: This Month
    const now = new Date();
    const firstDay = toLocalDate(new Date(now.getFullYear(), now.getMonth(), 1));
    setStartDate(firstDay);
    setEndDate(today);

    // Close date picker on click outside
    const handleClickOutside = (event: MouseEvent) => {
      if (datePickerRef.current && !datePickerRef.current.contains(event.target as Node)) {
        setIsDatePickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Full-form 2D keyboard navigation (Left/Right/Up/Down between ALL fields; Enter activates/opens a field)
  useEffect(() => {
    if (!isMounted || activeTab !== 'current') return;

    const getNavFields = (): HTMLElement[] => {
      const formEl = expenseFormRef.current;
      if (!formEl) return [];
      const nodes = Array.from(
        formEl.querySelectorAll<HTMLElement>('[data-nav-field="true"]')
      ).filter((el) => {
        if (el.getAttribute('aria-disabled') === 'true') return false;
        if ((el as HTMLButtonElement).disabled) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      // Sort visually in RTL reading order: top-to-bottom rows (within 24px), then right-to-left
      nodes.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        if (Math.abs(ra.top - rb.top) > 24) return ra.top - rb.top;
        return rb.right - ra.right;
      });
      return nodes;
    };

    const handleGlobalArrows = (e: KeyboardEvent) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;

      const formEl = expenseFormRef.current;
      if (!formEl) return;

      // Never intercept if any dropdown is currently open
      if (formEl.querySelector('[data-searchable-select-trigger="true"][aria-expanded="true"]')) {
        return;
      }

      // Never intercept if user is actively typing inside an input/textarea/search outside nav mode
      const active = document.activeElement as HTMLElement | null;
      if (editingField !== null) return;
      if (active) {
        const tag = active.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable) {
          return;
        }
      }

      const fields = getNavFields();
      if (fields.length === 0) return;

      e.preventDefault();

      const currentIdx = active ? fields.indexOf(active) : -1;
      if (currentIdx === -1) {
        const first = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? fields[fields.length - 1] : fields[0];
        first.focus();
        first.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }

      let nextEl: HTMLElement | null = null;

      if (e.key === 'ArrowLeft') {
        nextEl = fields[(currentIdx + 1) % fields.length];
      } else if (e.key === 'ArrowRight') {
        nextEl = fields[(currentIdx - 1 + fields.length) % fields.length];
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const curRect = fields[currentIdx].getBoundingClientRect();
        const curCenterX = curRect.left + curRect.width / 2;
        const candidates = fields.filter((el, idx) => {
          if (idx === currentIdx) return false;
          const r = el.getBoundingClientRect();
          return e.key === 'ArrowDown' ? r.top > curRect.top + 20 : r.bottom < curRect.bottom - 20;
        });

        if (candidates.length > 0) {
          // Pick closest row vertically, then closest horizontally
          candidates.sort((a, b) => {
            const ra = a.getBoundingClientRect();
            const rb = b.getBoundingClientRect();
            const dyA = e.key === 'ArrowDown' ? ra.top - curRect.top : curRect.bottom - ra.bottom;
            const dyB = e.key === 'ArrowDown' ? rb.top - curRect.top : curRect.bottom - rb.bottom;
            const dxA = Math.abs((ra.left + ra.width / 2) - curCenterX);
            const dxB = Math.abs((rb.left + rb.width / 2) - curCenterX);
            // Prioritize vertical proximity strongly, with horizontal alignment tie-breaking
            return (dyA + dxA * 0.65) - (dyB + dxB * 0.65);
          });
          nextEl = candidates[0];
        } else {
          // Wrap vertically
          nextEl = e.key === 'ArrowDown' ? fields[0] : fields[fields.length - 1];
        }
      }

      if (nextEl) {
        nextEl.focus();
        nextEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    };

    window.addEventListener('keydown', handleGlobalArrows);
    return () => window.removeEventListener('keydown', handleGlobalArrows);
  }, [isMounted, activeTab, editingField]);

  useEffect(() => {
    if (!isMounted) return;
    const unsubCats = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'expense_categories'), s => setCategories(s.docs.map(d => ({ id: d.id, ...d.data() }))));
    const unsubTags = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'expense_tags'), s => setTagsList(s.docs.map(d => ({ id: d.id, ...d.data() }))));
    const unsubPages = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'pages_stores'), s => setPages(s.docs.map(d => ({ id: d.id, ...d.data() }))));
    const unsubBranches = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'categories'), s => setAllCategories(s.docs.map(d => ({ id: d.id, ...d.data() }))));
    const unsubProducts = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'products'), s => setAllProducts(s.docs.map(d => ({ id: d.id, ...d.data() }))));
    const unsubExp = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'expenses'), s => {
      setExpenses(s.docs.map(d => ({ id: d.id, ...d.data() })) as Expense[]);
      setLoading(false);
    });
    const unsubWallets = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'wallets'), s => setWallets(s.docs.map(d => ({ id: d.id, ...d.data() }))));
    const unsubTreasury = onSnapshot(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'treasury_transactions'), s => setTreasuryTransactions(s.docs.map(d => ({ id: d.id, ...d.data() }))));

    return () => { unsubCats(); unsubTags(); unsubPages(); unsubBranches(); unsubProducts(); unsubExp(); unsubWallets(); unsubTreasury(); };
  }, [isMounted]);

  const showToastMsg = (m: string, t: 'success' | 'error' = 'success') => {
    setToast({ message: m, type: t });
    setTimeout(() => setToast(null), 3000);
  };

  const resetForm = () => {
    setCategoryId(''); setAmount(''); setDetails('');
    setSelectedPageId(''); setSelectedBranchId(''); setSelectedItemId(''); setSelectedWalletId('');
    setDate(toLocalDate(new Date()));
    setEditingId(null);
    setImagePreviews([]);
    setImageUrls([]);
    setSelectedTags([]);
  };

  const getWalletBalance = (walletId: string, curr: string) => {
    return treasuryTransactions.reduce((total, t) => {
      if (t.currency !== curr) return total;
      if (t.type === 'deposit' && t.walletId === walletId) return total + t.amount;
      if (t.type === 'withdraw' && t.walletId === walletId) return total - t.amount;
      if (t.type === 'transfer') {
        if (t.fromWalletId === walletId) return total - t.amount;
        if (t.toWalletId === walletId) return total + t.amount;
      }
      return total;
    }, 0);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!categoryId || !amount || !date || !details || !selectedWalletId) return showToastMsg("يرجى ملء الحقول الإجبارية واختيار المحفظة", "error");

    const numAmount = Number(amount);
    const currentBalance = getWalletBalance(selectedWalletId, currency);
    if (!editingId && numAmount > currentBalance) {
      return showToastMsg("عذراً، رصيد المحفظة المحددة لا يكفي لدفع هذا المصروف", "error");
    }

    const cat = categories.find(c => c.id === categoryId);
    const pg = pages.find(p => p.id === selectedPageId);
    const br = allCategories.find(b => b.id === selectedBranchId);
    const it = allProducts.find(i => i.id === selectedItemId);
    const selectedWallet = wallets.find(w => w.id === selectedWalletId);

    const now = new Date();
    const currentTime = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

    const data: any = {
      categoryId,
      categoryName: cat?.name || 'غير محدد',
      amount: numAmount,
      currency,
      date,
      time: currentTime,
      details,
      pageName: pg?.name || '',
      branchName: br?.name || '',
      itemName: it?.name || '',
      walletId: selectedWalletId,
      walletName: selectedWallet?.name || '',
      imageUrl: imageUrls[0] || '',
      imageUrls: imageUrls,
      tags: selectedTags
    };

    try {
      if (editingId) {
        await updateDoc(doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'expenses', editingId), data);
        showToastMsg("تم التحديث بنجاح");
      } else {
        const batch = writeBatch(db);
        const expenseRef = doc(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'expenses'));
        const treasuryRef = doc(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'treasury_transactions'));

        batch.set(expenseRef, { ...data, isArchived: false, createdAt: serverTimestamp() });
        batch.set(treasuryRef, {
          type: 'withdraw',
          walletId: selectedWalletId,
          amount: numAmount,
          currency: currency,
          date: date,
          time: currentTime,
          details: `صرف آلي لفئة ${cat?.name || 'غير محدد'} - ${details}`,
          createdAt: serverTimestamp(),
          isAutomated: true,
          expenseId: expenseRef.id
        });

        await batch.commit();
        showToastMsg("تم حفظ المصروف وخصمه من الخزينة بنجاح");

        // Ensure visibility: If date is outside current range, expand range
        if (startDate && date < startDate) setStartDate(date);
        if (endDate && date > endDate) setEndDate(date);
      }
      resetForm();
    } catch (err) {
      showToastMsg("حدث خطأ أثناء الحفظ", "error");
    }
  };

  const handleEdit = (exp: Expense) => {
    setEditingId(exp.id); setCategoryId(exp.categoryId); setAmount(exp.amount.toString());
    setCurrency(exp.currency); setDate(exp.date); setDetails(exp.details); setSelectedTags(exp.tags || []);
    if (exp.walletId) setSelectedWalletId(exp.walletId);

    const urls = exp.imageUrls || (exp.imageUrl ? [exp.imageUrl] : []);
    setImageUrls(urls);
    setImagePreviews(urls);
    const pg = pages.find(p => p.name === exp.pageName);
    if (pg) {
      setSelectedPageId(pg.id);
      const br = allCategories.find(b => b.pageId === pg.id && b.name === exp.branchName);
      if (br) {
        setSelectedBranchId(br.id);
        const it = allProducts.find(i => i.categoryId === br.id && i.name === exp.itemName);
        if (it) setSelectedItemId(it.id);
      }
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'expenses', id));
      showToastMsg("تم الحذف بنجاح");
      setDeleteConfirmId(null);
    } catch (err) { showToastMsg("فشل الحذف", "error"); }
  };

  const handleArchive = async (id: string) => {
    try {
      await updateDoc(doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'expenses', id), { isArchived: true });
      showToastMsg("تمت الأرشفة");
    } catch (err) { showToastMsg("فشل الأرشفة", "error"); }
  };

  const handleRestore = async (id: string) => {
    try {
      await updateDoc(doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'expenses', id), { isArchived: false });
      showToastMsg("تمت الاستعادة");
    } catch (err) { showToastMsg("فشل الاستعادة", "error"); }
  };

  const handleArchiveFiltered = async () => {
    const toArchive = filteredAndSearched.filter(e => !e.isArchived);
    if (toArchive.length === 0) return showToastMsg("لا توجد مصروفات نشطة للأرشفة", "error");

    try {
      await Promise.all(toArchive.map(e => updateDoc(doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'expenses', e.id), { isArchived: true })));
      showToastMsg("تمت أرشفة العمليات المحددة بنجاح");
    } catch (err) { showToastMsg("فشل الأرشفة الجماعية", "error"); }
  };

  const setRangeShortcut = (type: string) => {
    const today = new Date();
    let start = new Date();
    let end = new Date();

    switch (type) {
      case 'today':
        break;
      case 'yesterday':
        start.setDate(today.getDate() - 1);
        end.setDate(today.getDate() - 1);
        break;
      case 'last7':
        start.setDate(today.getDate() - 6);
        break;
      case 'last14':
        start.setDate(today.getDate() - 13);
        break;
      case 'thisMonth':
        start = new Date(today.getFullYear(), today.getMonth(), 1);
        break;
    }

    setStartDate(toLocalDate(start));
    setEndDate(toLocalDate(end));
    setIsDatePickerOpen(false);
  };

  const filteredAndSearched = expenses.filter(exp => {
    // 1. Tab & Archive Toggle Logic
    if (activeTab === 'archive') {
      if (!exp.isArchived) return false;
    } else {
      // Active tab: show active items. If toggle is ON, show both.
      if (!showArchivedInActive && exp.isArchived) return false;
    }
    const matchDate = (!startDate || exp.date >= startDate) && (!endDate || exp.date <= endDate);
    if (!matchDate) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const matchSearch =
        (exp.details && exp.details.toLowerCase().includes(q)) ||
        (exp.categoryName && exp.categoryName.toLowerCase().includes(q)) ||
        (exp.pageName && exp.pageName.toLowerCase().includes(q)) ||
        (exp.branchName && exp.branchName.toLowerCase().includes(q)) ||
        (exp.itemName && exp.itemName.toLowerCase().includes(q)) ||
        (exp.amount && exp.amount.toString().includes(q)) ||
        (exp.amount && exp.amount.toLocaleString().includes(q)) ||
        (exp.date && exp.date.includes(q)) ||
        (exp.time && exp.time.includes(q));
      if (!matchSearch) return false;
    }

    if (colFilters.date && !exp.date.includes(colFilters.date)) return false;
    if (colFilters.category && colFilters.category.length > 0) {
      if (!exp.categoryName || !colFilters.category.includes(exp.categoryName)) return false;
    }
    if (colFilters.tags && colFilters.tags.length > 0) {
      if (!exp.tags || !colFilters.tags.some(tag => exp.tags?.includes(tag))) return false;
    }
    if (colFilters.costCenter) {
      const costCenterStr = `${exp.pageName || ''} ${exp.branchName || ''} ${exp.itemName || ''}`.toLowerCase();
      if (!costCenterStr.includes(colFilters.costCenter.toLowerCase())) return false;
    }
    if (colFilters.details && (!exp.details || !exp.details.toLowerCase().includes(colFilters.details.toLowerCase()))) return false;
    if (colFilters.amount) {
      const amountStr = `${exp.amount || ''} ${exp.currency || ''}`.toLowerCase();
      if (!amountStr.includes(colFilters.amount.toLowerCase())) return false;
    }

    return true;
  });

  if (sortConfig.key) {
    filteredAndSearched.sort((a, b) => {
      let valA, valB;
      switch (sortConfig.key) {
        case 'date': valA = a.date; valB = b.date; break;
        case 'category': valA = a.categoryName || ''; valB = b.categoryName || ''; break;
        case 'costCenter': valA = a.pageName || ''; valB = b.pageName || ''; break;
        case 'details': valA = a.details || ''; valB = b.details || ''; break;
        case 'amount': valA = a.amount || 0; valB = b.amount || 0; break;
        default: return 0;
      }
      if (valA < valB) return sortConfig.direction === 'asc' ? -1 : 1;
      if (valA > valB) return sortConfig.direction === 'asc' ? 1 : -1;
      return 0;
    });
  }

  const grouped = filteredAndSearched.reduce((acc: any, e) => {
    const k = e.date ? e.date.substring(0, 7) : 'Unknown';
    if (!acc[k]) acc[k] = [];
    acc[k].push(e);
    return acc;
  }, {});

  const months = Object.keys(grouped).sort((a, b) => b.localeCompare(a));

  const toggleSummaryPage = (pageName: string) => {
    setExpandedSummaryPages(prev => ({ ...prev, [pageName]: !prev[pageName] }));
  };

  const toggleSummaryBranch = (branchKey: string) => {
    setExpandedSummaryBranches(prev => ({ ...prev, [branchKey]: !prev[branchKey] }));
  };



  const getAggregatedSummary = () => {
    let totalIQD = 0;
    let totalUSD = 0;
    let generalIQD = 0;
    let generalUSD = 0;
    let pageIQD = 0;
    let pageUSD = 0;

    const pageGroups: Record<string, {
      name: string;
      totalIQD: number;
      totalUSD: number;
      branches: Record<string, {
        name: string;
        totalIQD: number;
        totalUSD: number;
        items: Record<string, {
          name: string;
          totalIQD: number;
          totalUSD: number;
        }>
      }>
    }> = {};

    filteredAndSearched.forEach(exp => {
      const amt = Number(exp.amount) || 0;
      const curr = exp.currency || 'IQD';

      if (curr === 'IQD') {
        totalIQD += amt;
        if (!exp.pageName) generalIQD += amt;
        else pageIQD += amt;
      } else {
        totalUSD += amt;
        if (!exp.pageName) generalUSD += amt;
        else pageUSD += amt;
      }

      const pKey = exp.pageName || 'مصروفات عامة (بدون بيج)';
      if (!pageGroups[pKey]) {
        pageGroups[pKey] = {
          name: pKey,
          totalIQD: 0,
          totalUSD: 0,
          branches: {}
        };
      }
      const pGrp = pageGroups[pKey];
      if (curr === 'IQD') pGrp.totalIQD += amt;
      else pGrp.totalUSD += amt;

      if (exp.branchName) {
        const bKey = exp.branchName;
        if (!pGrp.branches[bKey]) {
          pGrp.branches[bKey] = {
            name: bKey,
            totalIQD: 0,
            totalUSD: 0,
            items: {}
          };
        }
        const bGrp = pGrp.branches[bKey];
        if (curr === 'IQD') bGrp.totalIQD += amt;
        else bGrp.totalUSD += amt;

        if (exp.itemName) {
          const iKey = exp.itemName;
          if (!bGrp.items[iKey]) {
            bGrp.items[iKey] = {
              name: iKey,
              totalIQD: 0,
              totalUSD: 0
            };
          }
          const iGrp = bGrp.items[iKey];
          if (curr === 'IQD') iGrp.totalIQD += amt;
          else iGrp.totalUSD += amt;
        }
      }
    });

    return {
      totalIQD,
      totalUSD,
      generalIQD,
      generalUSD,
      pageIQD,
      pageUSD,
      pageGroups
    };
  };

  const summary = getAggregatedSummary();

  if (!isMounted) return null;

  const renderTableHeader = () => (
    <thead>
      <tr>
        <th style={{ verticalAlign: 'top', minWidth: '120px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <div style={{ cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }} onClick={() => handleSort('date')}>
              <span>التاريخ</span>
              <span>{renderSortIcon('date')}</span>
            </div>
            <input type="text" className={styles.input} style={{ padding: '4px', fontSize: '12px' }} placeholder="بحث..." value={colFilters.date} onChange={e => setColFilters({ ...colFilters, date: e.target.value })} />
          </div>
        </th>
        <th style={{ verticalAlign: 'top', minWidth: '150px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <div style={{ cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }} onClick={() => handleSort('category')}>
              <span>الفئة</span>
              <span>{renderSortIcon('category')}</span>
            </div>
            <div style={{ position: 'relative' }}>
              <div
                className={styles.input}
                tabIndex={0}
                role="button"
                style={{ padding: '4px', fontSize: '12px', minHeight: '26px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
                onClick={() => setIsCatFilterOpen(!isCatFilterOpen)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.code === 'NumpadEnter' || e.key === ' ') {
                    e.preventDefault();
                    setIsCatFilterOpen(prev => !prev);
                  } else if (e.key === 'Escape') {
                    setIsCatFilterOpen(false);
                  }
                }}
              >
                <span>{colFilters.category.length > 0 ? `محدد (${colFilters.category.length})` : 'الكل'}</span>
                <span>▼</span>
              </div>
              {isCatFilterOpen && (
                <div style={{ position: 'absolute', top: '100%', right: 0, zIndex: 100, background: 'var(--card-bg, #1e293b)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '8px', padding: '0.5rem', maxHeight: '200px', overflowY: 'auto', minWidth: '150px', boxShadow: '0 4px 12px rgba(0,0,0,0.5)' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', marginBottom: '0.5rem', borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '0.25rem' }}>
                    <input
                      type="checkbox"
                      checked={colFilters.category.length === 0}
                      onChange={() => setColFilters({ ...colFilters, category: [] })}
                    />
                    <span style={{ fontSize: '12px' }}>الكل</span>
                  </label>
                  {categories.map(c => (
                    <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', marginBottom: '0.25rem' }}>
                      <input
                        type="checkbox"
                        checked={colFilters.category.includes(c.name)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setColFilters({ ...colFilters, category: [...colFilters.category, c.name] });
                          } else {
                            setColFilters({ ...colFilters, category: colFilters.category.filter(cat => cat !== c.name) });
                          }
                        }}
                      />
                      <span style={{ fontSize: '12px' }}>{c.name}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          </div>
        </th>
        <th style={{ verticalAlign: 'top', minWidth: '150px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <div style={{ cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }} onClick={() => handleSort('costCenter')}>
              <span>المركز المالي</span>
              <span>{renderSortIcon('costCenter')}</span>
            </div>
            <input type="text" className={styles.input} style={{ padding: '4px', fontSize: '12px' }} placeholder="بحث..." value={colFilters.costCenter} onChange={e => setColFilters({ ...colFilters, costCenter: e.target.value })} />
          </div>
        </th>
        <th style={{ verticalAlign: 'top', minWidth: '150px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>الوسوم</span>
            </div>
            <div style={{ position: 'relative' }}>
              <div
                className={styles.input}
                tabIndex={0}
                role="button"
                style={{ padding: '4px', fontSize: '12px', minHeight: '26px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
                onClick={() => setIsTagFilterOpen(!isTagFilterOpen)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.code === 'NumpadEnter' || e.key === ' ') {
                    e.preventDefault();
                    setIsTagFilterOpen(prev => !prev);
                  } else if (e.key === 'Escape') {
                    setIsTagFilterOpen(false);
                  }
                }}
              >
                <span>{colFilters.tags.length > 0 ? `محدد (${colFilters.tags.length})` : 'الكل'}</span>
                <span>▼</span>
              </div>
              {isTagFilterOpen && (
                <div style={{ position: 'absolute', top: '100%', right: 0, zIndex: 100, background: 'var(--card-bg, #1e293b)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '8px', padding: '0.5rem', maxHeight: '200px', overflowY: 'auto', minWidth: '150px', boxShadow: '0 4px 12px rgba(0,0,0,0.5)' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', marginBottom: '0.5rem', borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '0.25rem' }}>
                    <input
                      type="checkbox"
                      checked={colFilters.tags.length === 0}
                      onChange={() => setColFilters({ ...colFilters, tags: [] })}
                    />
                    <span style={{ fontSize: '12px' }}>الكل</span>
                  </label>
                  {tagsList.map(t => (
                    <label key={t.id} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', marginBottom: '0.25rem' }}>
                      <input
                        type="checkbox"
                        checked={colFilters.tags.includes(t.name)}
                        onChange={(e) => {
                          if (e.target.checked) setColFilters({ ...colFilters, tags: [...colFilters.tags, t.name] });
                          else setColFilters({ ...colFilters, tags: colFilters.tags.filter(tag => tag !== t.name) });
                        }}
                      />
                      <span style={{ fontSize: '12px' }}>{t.name}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          </div>
        </th>
        <th style={{ verticalAlign: 'top', minWidth: '200px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <div style={{ cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }} onClick={() => handleSort('details')}>
              <span>البيان / التفاصيل</span>
              <span>{renderSortIcon('details')}</span>
            </div>
            <input type="text" className={styles.input} style={{ padding: '4px', fontSize: '12px' }} placeholder="بحث..." value={colFilters.details} onChange={e => setColFilters({ ...colFilters, details: e.target.value })} />
          </div>
        </th>
        <th style={{ verticalAlign: 'top' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '4px' }}>
            <span>المرفقات</span>
            <div style={{ height: '24px' }}></div>
          </div>
        </th>
        <th style={{ verticalAlign: 'top', minWidth: '120px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <div style={{ cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }} onClick={() => handleSort('amount')}>
              <span>المبلغ</span>
              <span>{renderSortIcon('amount')}</span>
            </div>
            <input type="text" className={styles.input} style={{ padding: '4px', fontSize: '12px' }} placeholder="بحث..." value={colFilters.amount} onChange={e => setColFilters({ ...colFilters, amount: e.target.value })} />
          </div>
        </th>
        <th style={{ verticalAlign: 'top', textAlign: 'center', minWidth: '80px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '4px' }}>
            <span>إجراءات</span>
            <div style={{ height: '24px' }}></div>
          </div>
        </th>
      </tr>
    </thead>
  );

  return (
    <div className={styles.container}>
      {toast && <div className={`${styles.toast} ${styles[toast.type]}`}>{toast.message}</div>}

      <header className={styles.header}>
        <h1 className={styles.title}>إدارة المصروفات</h1>
        <div className={styles.tabs}>
          <button
            className={`${styles.tab} ${activeTab === 'current' ? styles.activeTab : ''}`}
            onClick={() => { setActiveTab('current'); setSearchQuery(''); setShowArchivedInActive(false); }}
          >
            📋 المصروفات النشطة
          </button>
          <button
            className={`${styles.tab} ${activeTab === 'archive' ? styles.activeTab : ''}`}
            onClick={() => { setActiveTab('archive'); setSearchQuery(''); }}
          >
            🗄️ أرشيف المصروفات
          </button>
        </div>
      </header>

      {activeTab === 'current' && (
        <form ref={expenseFormRef} className={styles.card} onSubmit={handleSave}>
          <div className={styles.formGrid}>
            <div className={styles.formGroup} style={{ position: 'relative' }}>
              <label className={styles.label}>الفئة</label>
              <SearchableSelect
                className={styles.select}
                options={categories.map(c => ({ value: c.id, label: c.name }))}
                value={categoryId}
                onChange={setCategoryId}
                placeholder="اختر الفئة..."
                searchPlaceholder="ابحث عن الفئة..."
                required
              />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>المبلغ</label>
              <div className={styles.amountWrapper}>
                <div
                  ref={amountWrapperRef}
                  data-nav-field="true"
                  tabIndex={0}
                  className={styles.navFieldWrapper}
                  style={{ flex: 1, display: 'flex' }}
                  onClick={() => {
                    setEditingField('amount');
                    setTimeout(() => amountInputRef.current?.focus(), 0);
                  }}
                  onKeyDown={(e) => {
                    if (editingField !== 'amount' && (e.key === 'Enter' || e.code === 'NumpadEnter')) {
                      e.preventDefault();
                      e.stopPropagation();
                      setEditingField('amount');
                      setTimeout(() => {
                        amountInputRef.current?.focus();
                        amountInputRef.current?.select();
                      }, 0);
                    }
                  }}
                >
                  <input
                    ref={amountInputRef}
                    type="text"
                    inputMode="numeric"
                    tabIndex={editingField === 'amount' ? 0 : -1}
                    readOnly={editingField !== 'amount'}
                    className={`${styles.input} ${styles.amountInput}`}
                    style={{
                      width: '100%',
                      cursor: editingField === 'amount' ? 'text' : 'pointer',
                      borderColor: editingField === 'amount' ? '#10b981' : undefined,
                      boxShadow: editingField === 'amount' ? '0 0 0 3px rgba(16, 185, 129, 0.25)' : undefined
                    }}
                    value={amount ? amount.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",") : ""}
                    onChange={e => setAmount(e.target.value.replace(/,/g, ""))}
                    onBlur={() => setEditingField(prev => prev === 'amount' ? null : prev)}
                    onKeyDown={(e) => {
                      if (
                        e.key === 'Enter' ||
                        e.code === 'NumpadEnter' ||
                        e.key === 'Escape' ||
                        isQuickDoubleBackspace(e)
                      ) {
                        e.preventDefault();
                        e.stopPropagation();
                        setEditingField(null);
                        setTimeout(() => amountWrapperRef.current?.focus(), 0);
                      }
                    }}
                    required
                    placeholder="0.00"
                  />
                </div>
                <SearchableSelect
                  className={styles.select}
                  style={{ width: '92px', flexShrink: 0 }}
                  options={[
                    { value: 'IQD', label: 'د.ع' },
                    { value: 'USD', label: '$' }
                  ]}
                  value={currency}
                  onChange={setCurrency}
                  searchable={false}
                />
              </div>
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>دُفع من محفظة (إلزامي)</label>
              <SearchableSelect
                className={styles.select}
                options={wallets.map(w => ({ value: w.id, label: w.name }))}
                value={selectedWalletId}
                onChange={setSelectedWalletId}
                placeholder="اختر المحفظة..."
                searchPlaceholder="ابحث عن المحفظة..."
                required
                disabled={!!editingId}
              />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>التاريخ</label>
              <div className={styles.dateInputWrapper}>
                <div
                  ref={dateWrapperRef}
                  data-nav-field="true"
                  tabIndex={0}
                  className={styles.navFieldWrapper}
                  onClick={() => {
                    setEditingField('date');
                    setTimeout(() => dateInputRef.current?.focus(), 0);
                  }}
                  onKeyDown={(e) => {
                    if (editingField !== 'date' && (e.key === 'Enter' || e.code === 'NumpadEnter')) {
                      e.preventDefault();
                      e.stopPropagation();
                      setEditingField('date');
                      setTimeout(() => {
                        dateInputRef.current?.focus();
                        try { (dateInputRef.current as any)?.showPicker?.(); } catch (_) { }
                      }, 0);
                    }
                  }}
                >
                  <input
                    ref={dateInputRef}
                    type="date"
                    tabIndex={editingField === 'date' ? 0 : -1}
                    readOnly={editingField !== 'date'}
                    className={`${styles.input} ${date !== new Date().toISOString().split('T')[0] ? styles.notToday : ''}`}
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      cursor: editingField === 'date' ? 'text' : 'pointer',
                      borderColor: editingField === 'date' ? '#10b981' : undefined,
                      boxShadow: editingField === 'date' ? '0 0 0 3px rgba(16, 185, 129, 0.25)' : undefined
                    }}
                    value={date}
                    onChange={e => setDate(e.target.value)}
                    onBlur={() => setEditingField(prev => prev === 'date' ? null : prev)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.code === 'NumpadEnter' || e.key === 'Escape' || isQuickDoubleBackspace(e)) {
                        e.preventDefault();
                        e.stopPropagation();
                        setEditingField(null);
                        setTimeout(() => dateWrapperRef.current?.focus(), 0);
                      }
                    }}
                    required
                  />
                </div>
                {date !== new Date().toISOString().split('T')[0] && <span className={styles.dateWarning}>⚠️ انتبه! ليس تاريخ اليوم</span>}
              </div>
            </div>
            <div className={`${styles.formGroup} ${styles.detailsGroup}`}>
              <label className={styles.label}>البيان / التفاصيل</label>
              <div
                ref={detailsWrapperRef}
                data-nav-field="true"
                tabIndex={0}
                className={styles.navFieldWrapper}
                style={{ height: '100%', display: 'flex' }}
                onClick={() => {
                  setEditingField('details');
                  setTimeout(() => detailsInputRef.current?.focus(), 0);
                }}
                onKeyDown={(e) => {
                  if (editingField !== 'details' && (e.key === 'Enter' || e.code === 'NumpadEnter')) {
                    e.preventDefault();
                    e.stopPropagation();
                    setEditingField('details');
                    setTimeout(() => detailsInputRef.current?.focus(), 0);
                  }
                }}
              >
                <textarea
                  ref={detailsInputRef}
                  tabIndex={editingField === 'details' ? 0 : -1}
                  readOnly={editingField !== 'details'}
                  className={styles.input}
                  style={{
                    width: '100%',
                    height: '100%',
                    minHeight: '120px',
                    resize: 'vertical',
                    cursor: editingField === 'details' ? 'text' : 'pointer',
                    borderColor: editingField === 'details' ? '#10b981' : undefined,
                    boxShadow: editingField === 'details' ? '0 0 0 3px rgba(16, 185, 129, 0.25)' : undefined
                  }}
                  value={details}
                  onChange={e => setDetails(e.target.value)}
                  onBlur={() => setEditingField(prev => prev === 'details' ? null : prev)}
                  onKeyDown={(e) => {
                    if (
                      ((e.key === 'Enter' || e.code === 'NumpadEnter') && !e.shiftKey) ||
                      e.key === 'Escape' ||
                      isQuickDoubleBackspace(e)
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      setEditingField(null);
                      setTimeout(() => detailsWrapperRef.current?.focus(), 0);
                    }
                  }}
                  required
                  placeholder="اكتب التفاصيل هنا..."
                />
              </div>
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>البيج (اختياري)</label>
              <SearchableSelect
                className={styles.select}
                options={pages.map(p => ({ value: p.id, label: p.name }))}
                value={selectedPageId}
                onChange={(val) => { setSelectedPageId(val); setSelectedBranchId(''); setSelectedItemId(''); }}
                placeholder="اختر البيج..."
                searchPlaceholder="ابحث عن البيج..."
                clearable
              />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>الفرع (اختياري)</label>
              <SearchableSelect
                className={styles.select}
                options={allCategories.filter(b => b.pageId === selectedPageId).map(b => ({ value: b.id, label: b.name }))}
                value={selectedBranchId}
                onChange={(val) => { setSelectedBranchId(val); setSelectedItemId(''); }}
                placeholder="اختر الفرع..."
                searchPlaceholder="ابحث عن الفرع..."
                clearable
                disabled={!selectedPageId}
              />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>الصنف (اختياري)</label>
              <SearchableSelect
                className={styles.select}
                options={allProducts.filter(i => i.categoryId === selectedBranchId).map(i => ({ value: i.id, label: i.name }))}
                value={selectedItemId}
                onChange={setSelectedItemId}
                placeholder="اختر الصنف..."
                searchPlaceholder="ابحث عن الصنف..."
                clearable
                disabled={!selectedBranchId}
              />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>الوسوم / الإشارات (اختياري)</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', background: 'var(--card-bg, rgba(0,0,0,0.2))', padding: '0.5rem', borderRadius: '8px', minHeight: '42px', border: '1px solid rgba(255,255,255,0.1)' }}>
                {tagsList.length === 0 ? <span style={{ fontSize: '12px', color: '#888' }}>لا توجد وسوم. أضفها من الإعدادات.</span> : null}
                {tagsList.map(tag => (
                  <label key={tag.id} style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', cursor: 'pointer', background: selectedTags.includes(tag.name) ? 'var(--primary, #8b5cf6)' : 'rgba(255,255,255,0.1)', padding: '4px 8px', borderRadius: '12px', fontSize: '12px', color: '#fff', transition: '0.2s' }}>
                    <input
                      type="checkbox"
                      style={{ display: 'none' }}
                      checked={selectedTags.includes(tag.name)}
                      onChange={(e) => {
                        if (e.target.checked) setSelectedTags([...selectedTags, tag.name]);
                        else setSelectedTags(selectedTags.filter(t => t !== tag.name));
                      }}
                    />
                    {tag.name}
                  </label>
                ))}
              </div>
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>صور الفاتورة / الوصل (اختياري)</label>
              <input
                type="file"
                multiple
                ref={fileInputRef}
                accept="image/*"
                onChange={async e => {
                  const files = Array.from(e.target.files || []);
                  if (files.length > 0) {
                    setIsUploading(true);
                    try {
                      const compressedList = await Promise.all(
                        files.map(file => compressImageToBase64(file))
                      );
                      setImagePreviews(prev => [...prev, ...compressedList]);
                      setImageUrls(prev => [...prev, ...compressedList]);
                    } catch (err) {
                      showToastMsg("فشل معالجة وضغط الصور", "error");
                    } finally {
                      setIsUploading(false);
                    }
                  }
                }}
                style={{ display: 'none' }}
              />

              {imagePreviews.length === 0 ? (
                <button
                  type="button"
                  data-nav-field="true"
                  onClick={() => fileInputRef.current?.click()}
                  className={`${styles.uploadAreaBtn} ${styles.navFieldWrapper}`}
                >
                  📁 اختيار صور الفاتورة
                </button>
              ) : (
                <div className={styles.imageManagerContainer}>
                  <div className={styles.previewsGrid}>
                    {imagePreviews.map((preview, index) => (
                      <div key={index} className={styles.previewItem}>
                        <img src={preview} alt={`Preview ${index + 1}`} className={styles.previewImage} />
                        <button
                          type="button"
                          onClick={() => {
                            setImagePreviews(prev => prev.filter((_, i) => i !== index));
                            setImageUrls(prev => prev.filter((_, i) => i !== index));
                          }}
                          className={styles.removeImageBtnSmall}
                          title="حذف الصورة"
                        >
                          ❌
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className={styles.imageActionButtonsRow}>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className={styles.addImageBtnInline}
                    >
                      ➕ إضافة صورة
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setImagePreviews([]);
                        setImageUrls([]);
                      }}
                      className={styles.deleteAllImagesBtnInline}
                    >
                      🗑️ حذف الكل
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className={styles.formActions}>
            <button type="submit" data-nav-field="true" className={`${styles.submitBtn} ${styles.navFieldWrapper}`} disabled={isUploading}>
              {isUploading ? '⏳ جاري ضغط الصور...' : editingId ? '🔄 تحديث العملية' : '💾 حفظ العملية'}
            </button>
            {editingId && <button type="button" className={styles.cancelBtn} onClick={resetForm} disabled={isUploading}>إلغاء التعديل</button>}
          </div>
        </form>
      )}

      <div className={styles.filterSection}>
        <div className={styles.searchWrapper}><span className={styles.searchIcon}>🔍</span><input type="text" className={styles.searchInput} placeholder="بحث عن تاريخ، مبلغ، بيان أو فئة..." value={searchQuery} onChange={e => setSearchQuery(e.target.value)} /></div>
        <div className={styles.datePickerContainer} ref={datePickerRef} style={{ position: 'relative' }}>
          <button className={styles.dateRangeBtn} onClick={() => setIsDatePickerOpen(!isDatePickerOpen)}>📅 {startDate || 'من'} ⬅️ {endDate || 'إلى'}</button>
          {isDatePickerOpen && (
            <div className={styles.dateModal}>
              <div className={styles.shortcutList}>
                <button className={styles.shortcutBtn} onClick={() => setRangeShortcut('today')}>اليوم</button>
                <button className={styles.shortcutBtn} onClick={() => setRangeShortcut('yesterday')}>أمس</button>
                <button className={styles.shortcutBtn} onClick={() => setRangeShortcut('last7')}>آخر 7 أيام</button>
                <button className={styles.shortcutBtn} onClick={() => setRangeShortcut('last14')}>آخر 14 يوماً</button>
                <button className={styles.shortcutBtn} onClick={() => setRangeShortcut('thisMonth')}>هذا الشهر</button>
              </div>
              <div className={styles.dateInputs}>
                <div className={styles.dateInputGroup}><label>من تاريخ:</label><input type="date" className={styles.input} value={startDate} onChange={e => setStartDate(e.target.value)} /></div>
                <div className={styles.dateInputGroup}><label>إلى تاريخ:</label><input type="date" className={styles.input} value={endDate} onChange={e => setEndDate(e.target.value)} /></div>
              </div>
            </div>
          )}
        </div>
        {activeTab === 'current' ? (
          <button
            className={`${styles.showArchivedBtn} ${showArchivedInActive ? styles.activeToggle : ''}`}
            onClick={() => setShowArchivedInActive(!showArchivedInActive)}
          >
            {showArchivedInActive ? '🚫 إخفاء المؤرشفة' : '📂 إظهار المؤرشفة مع النشطة'}
          </button>
        ) : (
          <button className={styles.archiveAllBtn} onClick={handleArchiveFiltered}>📦 أرشفة المصفاة</button>
        )}
      </div>

      <div className={styles.summaryToggleContainer}>
        <button
          className={styles.summaryToggleBtn}
          onClick={() => setShowSummary(!showSummary)}
        >
          {showSummary ? '📊 إخفاء خلاصة المصروفات المجمّعة' : '📊 عرض خلاصة وإجمالي المصروفات بالتفصيل'}
        </button>
      </div>

      {showSummary && (
        <div className={styles.summaryCard}>
          <div className={styles.statsGrid}>
            <div className={styles.statCard}>
              <div className={styles.statIcon}>💰</div>
              <div className={styles.statInfo}>
                <span className={styles.statLabel}>إجمالي المصروفات (دينار)</span>
                <span className={styles.statValue}>{summary.totalIQD.toLocaleString()} د.ع</span>
              </div>
            </div>
            <div className={styles.statCard}>
              <div className={styles.statIcon}>💵</div>
              <div className={styles.statInfo}>
                <span className={styles.statLabel}>إجمالي المصروفات (دولار)</span>
                <span className={styles.statValue}>${summary.totalUSD.toLocaleString()}</span>
              </div>
            </div>
            <div className={styles.statCard}>
              <div className={styles.statIcon}>🏢</div>
              <div className={styles.statInfo}>
                <span className={styles.statLabel}>مصروفات البيجات</span>
                <span className={styles.statValue}>{summary.pageIQD.toLocaleString()} د.ع / ${summary.pageUSD.toLocaleString()}</span>
              </div>
            </div>
            <div className={styles.statCard}>
              <div className={styles.statIcon}>🌍</div>
              <div className={styles.statInfo}>
                <span className={styles.statLabel}>مصروفات عامة (بدون بيج)</span>
                <span className={styles.statValue}>{summary.generalIQD.toLocaleString()} د.ع / ${summary.generalUSD.toLocaleString()}</span>
              </div>
            </div>
          </div>

          <div className={styles.treeSection}>
            <h3 className={styles.treeSectionTitle}>📂 تفصيل المصروفات الهرمي (شجرة الحسابات)</h3>
            <div className={styles.treeContainer}>
              {Object.values(summary.pageGroups).map(page => {
                const pageKey = page.name;
                const isPageExpanded = !!expandedSummaryPages[pageKey];
                const hasBranches = Object.keys(page.branches).length > 0;

                return (
                  <div key={pageKey} className={styles.treeNode}>
                    <div
                      className={`${styles.nodeHeader} ${styles.pageNode}`}
                      onClick={() => hasBranches && toggleSummaryPage(pageKey)}
                      style={{ cursor: hasBranches ? 'pointer' : 'default' }}
                    >
                      <div className={styles.nodeLeft}>
                        {hasBranches && <span className={styles.arrowIcon}>{isPageExpanded ? '▼' : '▶'}</span>}
                        <span className={styles.nodeName}>🏢 {page.name}</span>
                      </div>
                      <div className={styles.nodeAmount}>
                        {page.totalIQD > 0 && <span className={styles.iqdBadge}>{page.totalIQD.toLocaleString()} د.ع</span>}
                        {page.totalUSD > 0 && <span className={styles.usdBadge}>${page.totalUSD.toLocaleString()}</span>}
                      </div>
                    </div>

                    {isPageExpanded && hasBranches && (
                      <div className={styles.nodeChildren}>
                        {Object.values(page.branches).map(branch => {
                          const branchKey = `${pageKey}::${branch.name}`;
                          const isBranchExpanded = !!expandedSummaryBranches[branchKey];
                          const hasItems = Object.keys(branch.items).length > 0;

                          return (
                            <div key={branchKey} className={styles.treeNode}>
                              <div
                                className={`${styles.nodeHeader} ${styles.branchNode}`}
                                onClick={() => hasItems && toggleSummaryBranch(branchKey)}
                                style={{ cursor: hasItems ? 'pointer' : 'default' }}
                              >
                                <div className={styles.nodeLeft}>
                                  {hasItems && <span className={styles.arrowIcon}>{isBranchExpanded ? '▼' : '▶'}</span>}
                                  <span className={styles.nodeName}>🌿 {branch.name}</span>
                                </div>
                                <div className={styles.nodeAmount}>
                                  {branch.totalIQD > 0 && <span className={styles.iqdBadge}>{branch.totalIQD.toLocaleString()} د.ع</span>}
                                  {branch.totalUSD > 0 && <span className={styles.usdBadge}>${branch.totalUSD.toLocaleString()}</span>}
                                </div>
                              </div>

                              {isBranchExpanded && hasItems && (
                                <div className={styles.nodeChildren}>
                                  {Object.values(branch.items).map(item => (
                                    <div key={item.name} className={`${styles.nodeHeader} ${styles.itemNode}`}>
                                      <div className={styles.nodeLeft}>
                                        <span className={styles.nodeName}>🏷️ {item.name}</span>
                                      </div>
                                      <div className={styles.nodeAmount}>
                                        {item.totalIQD > 0 && <span className={styles.iqdBadge}>{item.totalIQD.toLocaleString()} د.ع</span>}
                                        {item.totalUSD > 0 && <span className={styles.usdBadge}>${item.totalUSD.toLocaleString()}</span>}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <section className={styles.tableSection}>
        {activeTab === 'archive' ? (
          <>
            {months.map(m => (
              <div key={m} className={styles.archiveGroup}>
                <div className={styles.monthHeader}>
                  <span>📅 شهر: {m}</span>
                  <span className={styles.monthTotal}>إجمالي: {grouped[m].reduce((s: any, e: any) => s + (e.currency === 'IQD' ? e.amount : 0), 0).toLocaleString('en-US')} د.ع / {grouped[m].reduce((s: any, e: any) => s + (e.currency === 'USD' ? e.amount : 0), 0).toLocaleString('en-US')} $</span>
                </div>
                <div className={styles.tableContainer}>
                  <table className={styles.table}>
                    {renderTableHeader()}
                    <tbody>
                      {grouped[m].map((exp: any) => (
                        <tr key={exp.id}>
                          <td>{exp.date}{exp.time && <span className={styles.timeText}>🕒 {exp.time}</span>}</td>
                          <td><span className={styles.categoryTag}>{exp.categoryName}</span></td>
                          <td><div className={styles.costCenterBox}><span className={styles.pageText}>{exp.pageName}</span>{exp.branchName && <span className={styles.branchText}> / {exp.branchName}</span>}{exp.itemName && <span className={styles.itemText}> / {exp.itemName}</span>}</div></td>
                          <td>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                              {exp.tags?.map((t: string) => <span key={t} style={{ background: 'var(--primary, #8b5cf6)', color: '#fff', fontSize: '10px', padding: '2px 6px', borderRadius: '8px' }}>{t}</span>)}
                            </div>
                          </td>
                          <td>
                            {exp.details}
                            {exp.isArchived && <span className={styles.archivedBadge}>مؤرشف</span>}
                          </td>
                          <td>
                            {exp.imageUrls && exp.imageUrls.length > 0 ? (
                              <button
                                type="button"
                                onClick={() => setActiveImagesList(exp.imageUrls || [])}
                                className={styles.attachmentBtnLink}
                              >
                                🖼️ عرض الوصل ({exp.imageUrls.length})
                              </button>
                            ) : exp.imageUrl ? (
                              <button
                                type="button"
                                onClick={() => setActiveImagesList([exp.imageUrl || ''])}
                                className={styles.attachmentBtnLink}
                              >
                                🖼️ عرض الوصل (1)
                              </button>
                            ) : (
                              <span className={styles.noAttachment}>-</span>
                            )}
                          </td>
                          <td className={styles.amountCell}>{exp.amount.toLocaleString('en-US')} {exp.currency === 'IQD' ? 'د.ع' : '$'}</td>
                          <td>
                            <div className={styles.actionButtons}>
                              <button className={styles.editBtn} onClick={() => handleRestore(exp.id)} title="استعادة">🔓</button>
                              <button className={styles.deleteBtn} onClick={() => setDeleteConfirmId(exp.id)} title="حذف">🗑️</button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
            {months.length === 0 && !loading && <div className={styles.emptyState}>لا توجد نتائج في الأرشيف</div>}
          </>
        ) : (
          <div className={styles.tableContainer}>
            <table className={styles.table}>
              {renderTableHeader()}
              <tbody>
                {filteredAndSearched.map(exp => (
                  <tr key={exp.id} className={`${editingId === exp.id ? styles.editingRow : ''} ${exp.isArchived ? styles.archivedRow : ''}`}>
                    <td>{exp.date}{exp.time && <span className={styles.timeText}>🕒 {exp.time}</span>}</td>
                    <td><span className={styles.categoryTag}>{exp.categoryName}</span></td>
                    <td><div className={styles.costCenterBox}><span className={styles.pageText}>{exp.pageName}</span>{exp.branchName && <span className={styles.branchText}> / {exp.branchName}</span>}{exp.itemName && <span className={styles.itemText}> / {exp.itemName}</span>}</div></td>
                    <td>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                        {exp.tags?.map((t: string) => <span key={t} style={{ background: 'var(--primary, #8b5cf6)', color: '#fff', fontSize: '10px', padding: '2px 6px', borderRadius: '8px' }}>{t}</span>)}
                      </div>
                    </td>
                    <td>
                      {exp.details}
                      {exp.isArchived && <span className={styles.archivedBadge}>مؤرشف</span>}
                    </td>
                    <td>
                      {exp.imageUrls && exp.imageUrls.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => setActiveImagesList(exp.imageUrls || [])}
                          className={styles.attachmentBtnLink}
                        >
                          🖼️ عرض الوصل ({exp.imageUrls.length})
                        </button>
                      ) : exp.imageUrl ? (
                        <button
                          type="button"
                          onClick={() => setActiveImagesList([exp.imageUrl || ''])}
                          className={styles.attachmentBtnLink}
                        >
                          🖼️ عرض الوصل (1)
                        </button>
                      ) : (
                        <span className={styles.noAttachment}>-</span>
                      )}
                    </td>
                    <td className={styles.amountCell}>{exp.amount.toLocaleString('en-US')} {exp.currency === 'IQD' ? 'د.ع' : '$'}</td>
                    <td>
                      <div className={styles.actionButtons}>
                        {exp.isArchived ? (
                          <button className={styles.editBtn} onClick={() => handleRestore(exp.id)} title="استعادة">🔓</button>
                        ) : (
                          <>
                            <button className={styles.editBtn} onClick={() => handleEdit(exp)} title="تعديل">✏️</button>
                            <button className={styles.archiveBtn} onClick={() => handleArchive(exp.id)} title="أرشفة">📦</button>
                          </>
                        )}
                        <button className={styles.deleteBtn} onClick={() => setDeleteConfirmId(exp.id)} title="حذف">🗑️</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filteredAndSearched.length === 0 && !loading && <div className={styles.emptyState}><span className={styles.emptyIcon}>📉</span><p>لا توجد نتائج مطابقة</p></div>}
          </div>
        )}
      </section>

      {/* Delete Confirmation Modal */}
      {deleteConfirmId && (
        <div className={styles.modalOverlay}>
          <div className={styles.confirmModal}>
            <div className={styles.modalIcon}>⚠️</div>
            <h3 className={styles.modalTitle}>تأكيد الحذف</h3>
            <p className={styles.modalText}>هل أنت متأكد من حذف هذه العملية؟ لا يمكن التراجع عن هذا الإجراء.</p>
            <div className={styles.modalActions}>
              <button className={styles.confirmDeleteBtn} onClick={() => handleDelete(deleteConfirmId)}>تأكيد الحذف</button>
              <button className={styles.cancelDeleteBtn} onClick={() => setDeleteConfirmId(null)}>إلغاء</button>
            </div>
          </div>
        </div>
      )}

      {/* Image Attachment Viewer Modal (Gallery) */}
      {activeImagesList && activeImagesList.length > 0 && (
        <div className={styles.modalOverlay} onClick={() => setActiveImagesList(null)}>
          <div className={styles.imageModalContent} onClick={e => e.stopPropagation()}>
            <div className={styles.galleryContainer}>
              {activeImagesList.map((url, idx) => (
                <div key={idx} className={styles.galleryItem}>
                  <img src={url} alt={`Attachment ${idx + 1}`} className={styles.fullImage} />
                  <span className={styles.galleryCounter}>صورة {idx + 1} من {activeImagesList.length}</span>
                </div>
              ))}
            </div>
            <button className={styles.closeImageModalBtn} onClick={() => setActiveImagesList(null)}>❌ إغلاق المعاينة</button>
          </div>
        </div>
      )}
    </div>
  );
}
