"use client";

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import styles from './page.module.css';
import { db, auth } from "../../../lib/firebase";
import { collection, getDocs, query, where, doc, getDoc, setDoc, addDoc, onSnapshot, orderBy, deleteDoc, writeBatch } from 'firebase/firestore';

// Types
interface ProductData {
  id: string;
  name: string;
  trackingCode: string;
}

interface CampaignData {
  campaign_id: string;
  campaign_name: string;
  spend: number;
  messages?: number;
  effective_status?: string;
  isActive?: boolean;
}

interface ReportRow {
  productId: string;
  productName: string;
  accountName: string;
  trackingCode: string;
  matchedCampaigns?: number;
  activeCampaignsCount?: number;
  matchedCampaignsList?: CampaignData[];
  messages?: number;
  totalSpend: number;
  validOrdersCount: number;
  deliveredOrdersCount?: number;
  cpa: number;
  netCpo?: number;
}

interface HourSnap {
  hour: number;
  hasData: boolean;
  totalSpend: number;
  totalOrders: number;
  cpa: number;
  products: ReportRow[];
  timestamp: any;
  archiveTime?: string;
}

interface DaySnap {
  day: string;
  label: string;
  hasData: boolean;
  totalSpend: number;
  totalOrders: number;
  cpa: number;
  products: ReportRow[];
  timestamp: any;
  archiveTime?: string;
}

type FbDateFilterType = 'اليوم' | 'الأسبوع' | 'الشهر' | 'الحد الأقصى' | 'مخصص';

const toLocalDateStr = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const parseLocalDayStart = (dateStr: string) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
};

const parseLocalDayEnd = (dateStr: string) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999);
};

const parseOrderDateValue = (order: any): Date | null => {
  const candidates = [order.date, order.createdAt, order.addDate, order.rawCreatedAt];
  for (const val of candidates) {
    if (!val) continue;
    if (typeof val?.toDate === 'function') {
      const d = val.toDate();
      if (!isNaN(d.getTime())) return d;
    }
    if (typeof val === 'object' && typeof val.seconds === 'number') {
      const d = new Date(val.seconds * 1000);
      if (!isNaN(d.getTime())) return d;
    }
    if (val instanceof Date && !isNaN(val.getTime())) {
      return val;
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        const [y, m, d] = trimmed.split('-').map(Number);
        return new Date(y, m - 1, d, 12, 0, 0, 0);
      }
      const parsed = new Date(trimmed);
      if (!isNaN(parsed.getTime())) return parsed;
    }
    if (typeof val === 'number') {
      const d = new Date(val);
      if (!isNaN(d.getTime())) return d;
    }
  }
  return null;
};

export default function UnifiedCPOControlCenter() {
  const [activeTab, setActiveTab] = useState<'live' | 'flashback' | 'archive'>('live');

  // ==========================================
  // ⚙️ General Settings Modal & Auto-Archive Countdown State
  // ==========================================
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isSettingsLoading, setIsSettingsLoading] = useState(true);
  const [isSettingsSaving, setIsSettingsSaving] = useState(false);
  const [alertActive, setAlertActive] = useState(false);
  const [alertInterval, setAlertInterval] = useState(30);

  // Active saved auto-archive schedule state (drives the live countdown)
  const [savedAlertActive, setSavedAlertActive] = useState(false);
  const [savedAlertInterval, setSavedAlertInterval] = useState(30);
  const [nextArchiveAt, setNextArchiveAt] = useState<number | null>(null);
  const [lastAutoArchiveAt, setLastAutoArchiveAt] = useState<number | null>(null);
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  const [isAutoArchiving, setIsAutoArchiving] = useState(false);
  const [isTogglingAutoArchive, setIsTogglingAutoArchive] = useState(false);
  const autoArchiveInFlightRef = useRef(false);

  const formatCountdown = (ms: number) => {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  };

  // Subscribe to alert settings in real-time so countdown stays synced across refreshes
  useEffect(() => {
    const uid = auth.currentUser?.uid || 'anonymous';
    const docRef = doc(db, 'users', uid, 'alerts_settings', 'cpo_alerts');
    const unsubscribe = onSnapshot(
      docRef,
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          const active = Boolean(data.isActive);
          const interval = Math.max(1, Number(data.intervalMinutes) || 30);
          const intervalMs = interval * 60 * 1000;

          setSavedAlertActive(active);
          setSavedAlertInterval(interval);
          setAlertActive(active);
          setAlertInterval(interval);

          let lastMs: number | null = null;
          if (data.lastAutoArchiveAt) {
            const parsedLast = typeof data.lastAutoArchiveAt?.toDate === 'function'
              ? data.lastAutoArchiveAt.toDate().getTime()
              : new Date(data.lastAutoArchiveAt).getTime();
            lastMs = isNaN(parsedLast) ? null : parsedLast;
          }
          setLastAutoArchiveAt(lastMs);

          if (active) {
            let nextMs: number | null = null;
            if (typeof data.nextArchiveAt === 'number' && !isNaN(data.nextArchiveAt)) {
              nextMs = data.nextArchiveAt;
            } else if (typeof data.nextArchiveAt?.toDate === 'function') {
              nextMs = data.nextArchiveAt.toDate().getTime();
            } else if (data.updatedAt) {
              const updatedMs = typeof data.updatedAt?.toDate === 'function'
                ? data.updatedAt.toDate().getTime()
                : new Date(data.updatedAt).getTime();
              if (!isNaN(updatedMs)) {
                nextMs = updatedMs + intervalMs;
              }
            }

            if (!nextMs || isNaN(nextMs) || nextMs <= Date.now() - intervalMs) {
              nextMs = Date.now() + intervalMs;
              setDoc(docRef, { nextArchiveAt: nextMs }, { merge: true }).catch(() => {});
            }

            setNextArchiveAt(nextMs);
            setRemainingMs(Math.max(0, nextMs - Date.now()));
          } else {
            setNextArchiveAt(null);
            setRemainingMs(null);
          }
        } else {
          setSavedAlertActive(false);
          setNextArchiveAt(null);
          setRemainingMs(null);
        }
        setIsSettingsLoading(false);
      },
      (err) => {
        console.error("Error listening to alert settings:", err);
        setIsSettingsLoading(false);
      }
    );
    return () => unsubscribe();
  }, []);

  const handleToggleAutoArchive = async () => {
    if (isTogglingAutoArchive || isAutoArchiving) return;
    setIsTogglingAutoArchive(true);
    try {
      const uid = auth.currentUser?.uid || 'anonymous';
      const docRef = doc(db, 'users', uid, 'alerts_settings', 'cpo_alerts');
      const nextState = !savedAlertActive;
      const intervalNum = Math.max(1, Number(savedAlertInterval) || 30);
      const nextTarget = nextState ? Date.now() + intervalNum * 60 * 1000 : null;

      await setDoc(docRef, {
        isActive: nextState,
        intervalMinutes: intervalNum,
        nextArchiveAt: nextTarget,
        updatedAt: new Date()
      }, { merge: true });

      setSavedAlertActive(nextState);
      setAlertActive(nextState);
      setNextArchiveAt(nextTarget);
      setRemainingMs(nextTarget ? Math.max(0, nextTarget - Date.now()) : null);
    } catch (err) {
      console.error("Error toggling auto-archive:", err);
      alert('حدث خطأ أثناء تغيير حالة الأرشفة التلقائية');
    } finally {
      setIsTogglingAutoArchive(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!alertInterval || alertInterval < 1) {
      alert('الحد الأدنى المسموح به هو دقيقة واحدة (1 دقيقة).');
      return;
    }
    setIsSettingsSaving(true);
    try {
      const uid = auth.currentUser?.uid || 'anonymous';
      const docRef = doc(db, 'users', uid, 'alerts_settings', 'cpo_alerts');
      const intervalNum = Number(alertInterval);
      const nextTarget = alertActive ? Date.now() + intervalNum * 60 * 1000 : null;

      await setDoc(docRef, {
        isActive: alertActive,
        intervalMinutes: intervalNum,
        nextArchiveAt: nextTarget,
        updatedAt: new Date()
      }, { merge: true });

      setSavedAlertActive(alertActive);
      setSavedAlertInterval(intervalNum);
      setNextArchiveAt(nextTarget);
      setRemainingMs(nextTarget ? Math.max(0, nextTarget - Date.now()) : null);

      alert(alertActive ? '✅ تم تفعيل الأرشفة التلقائية وبدأ العد التنازلي الآن!' : 'تم إيقاف الأرشفة التلقائية بنجاح.');
      setIsSettingsOpen(false);
    } catch (err) {
      console.error("Error saving alert settings:", err);
      alert('حدث خطأ أثناء حفظ الإعدادات');
    } finally {
      setIsSettingsSaving(false);
    }
  };

  // ==========================================
  // 📊 Tab 1: Live Reports State & Logic
  // ==========================================
  const [isLiveLoading, setIsLiveLoading] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [liveAccounts, setLiveAccounts] = useState<any[]>([]);
  const [hasLiveAccounts, setHasLiveAccounts] = useState<boolean>(false);
  const [liveReportData, setLiveReportData] = useState<ReportRow[]>([]);
  const [expandedRowKeys, setExpandedRowKeys] = useState<Record<string, boolean>>({});
  const [campaignStatusFilterByRow, setCampaignStatusFilterByRow] = useState<Record<string, 'all' | 'active' | 'paused'>>({});
  const [liveFetchErrors, setLiveFetchErrors] = useState<string[]>([]);
  const [autoRefreshEnabled, setAutoRefreshEnabled] = useState<boolean>(false);
  const [autoRefreshCountdown, setAutoRefreshCountdown] = useState<number>(45);
  const [isSilentRefreshing, setIsSilentRefreshing] = useState<boolean>(false);
  const [lastLiveUpdatedAt, setLastLiveUpdatedAt] = useState<string>('');
  const isFetchingLiveRef = useRef<boolean>(false);
  const nextRefreshAtRef = useRef<number>(0);
  const latestDatesRef = useRef<{ since: string; until: string }>({ since: '', until: '' });

  const [liveSinceDate, setLiveSinceDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return toLocalDateStr(d);
  });
  const [liveUntilDate, setLiveUntilDate] = useState(() => {
    return toLocalDateStr(new Date());
  });

  useEffect(() => {
    latestDatesRef.current = { since: liveSinceDate, until: liveUntilDate };
  }, [liveSinceDate, liveUntilDate]);

  // Fetch Meta accounts on load
  useEffect(() => {
    const fetchAccounts = async () => {
      try {
        const querySnap = await getDocs(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'meta_api_accounts'));
        if (!querySnap.empty) {
          setHasLiveAccounts(true);
          const allAccs = querySnap.docs.map(d => ({ id: d.id, ...d.data() }));
          const active = allAccs.filter((a: any) => a.isActive !== false);
          setLiveAccounts(active);
        } else {
          setHasLiveAccounts(false);
          setLiveAccounts([]);
        }
      } catch (err) {
        console.error("Error fetching meta accounts:", err);
      }
    };
    fetchAccounts();
  }, []);

  const generateLiveReport = async (overrideSince?: string, overrideUntil?: string, silent: boolean = false) => {
    if (isFetchingLiveRef.current) return;
    isFetchingLiveRef.current = true;
    const sinceDateStr = typeof overrideSince === 'string' ? overrideSince : latestDatesRef.current.since || liveSinceDate;
    const untilDateStr = typeof overrideUntil === 'string' ? overrideUntil : latestDatesRef.current.until || liveUntilDate;
    if (silent) {
      setIsSilentRefreshing(true);
    } else {
      setIsLiveLoading(true);
    }
    setLiveFetchErrors([]);
    try {
      const querySnap = await getDocs(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'meta_api_accounts'));
      const allAccs = querySnap.docs.map(d => ({ id: d.id, ...d.data() })) as any[];
      const active = allAccs.filter(a => a.isActive !== false);

      if (allAccs.length === 0) {
        if (!silent) alert("⚠️ الرجاء إعداد وتفعيل بوابة الربط (Meta Ads API) أولاً وإضافة حساب إعلاني واحد على الأقل.");
        return;
      }

      if (active.length === 0) {
        if (!silent) alert("⚠️ جميع حسابات الربط معطلة حالياً. يرجى تفعيل حساب واحد على الأقل من بوابة الربط.");
        return;
      }

      setHasLiveAccounts(true);
      setLiveAccounts(active);

      const categoriesSnap = await getDocs(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'categories'));
      const categoriesDb = categoriesSnap.docs.map(doc => ({ id: doc.id, ...doc.data() as any }));

      const pagesSnap = await getDocs(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'pages_stores'));
      const pagesDb = pagesSnap.docs.map(doc => ({ id: doc.id, ...doc.data() as any }));

      const productsSnap = await getDocs(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'products'));
      const groupedTrackedMap = new Map<string, { trackingCode: string, productIds: string[], productNames: string[] }>();
      const allProductsMap = new Map<string, any>();

      productsSnap.forEach(doc => {
        const data = doc.data();
        const pNameClean = data.name?.trim().toLowerCase();
        if (pNameClean) {
          const isPageName = pagesDb.some(page => page.name?.trim().toLowerCase() === pNameClean);
          const isMainCatName = categoriesDb.some(cat => cat.name?.trim().toLowerCase() === pNameClean);
          const isSubCatName = categoriesDb.some(cat =>
            cat.subcategories?.some((sub: any) => sub.name?.trim().toLowerCase() === pNameClean)
          );
          if (isPageName || isMainCatName || isSubCatName) return;
        }

        allProductsMap.set(doc.id, { id: doc.id, ...data });
        const tCode = data.trackingCode?.trim();
        if (tCode && tCode !== '') {
          const key = tCode.toLowerCase();
          if (!groupedTrackedMap.has(key)) {
            groupedTrackedMap.set(key, { trackingCode: tCode, productIds: [], productNames: [] });
          }
          const group = groupedTrackedMap.get(key)!;
          group.productIds.push(doc.id);
          group.productNames.push(data.name);
        }
      });

      const compProductsSnap = await getDocs(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'composite_products'));
      compProductsSnap.forEach(doc => {
        const data = doc.data();
        allProductsMap.set(doc.id, { id: doc.id, isComposite: true, ...data });
        const tCode = data.trackingCode?.trim();
        if (tCode && tCode !== '') {
          const key = tCode.toLowerCase();
          if (!groupedTrackedMap.has(key)) {
            groupedTrackedMap.set(key, { trackingCode: tCode, productIds: [], productNames: [] });
          }
          const group = groupedTrackedMap.get(key)!;
          group.productIds.push(doc.id);
          group.productNames.push(data.name);
        }
      });

      const trackedProducts = Array.from(groupedTrackedMap.values()).sort(
        (a: any, b: any) => b.trackingCode.length - a.trackingCode.length
      ) as any[];

      if (trackedProducts.length === 0) {
        if (!silent) alert("لم يتم العثور على أي منتجات تحتوي على كود تتبع (CPO). الرجاء إضافتها من صفحة المنتجات.");
        return;
      }

      const ordersSnap = await getDocs(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'orders'));
      const validOrdersCountByProduct = new Map<string, Set<string>>();
      const deliveredOrdersCountByProduct = new Map<string, Set<string>>();

      const sDateObj = parseLocalDayStart(sinceDateStr);
      const uDateObj = parseLocalDayEnd(untilDateStr);

      ordersSnap.forEach(doc => {
        const order = { id: doc.id, ...doc.data() } as any;
        const orderDate = parseOrderDateValue(order);
        if (!orderDate) return;

        if (orderDate >= sDateObj && orderDate <= uDateObj) {
          const status = order.status || 'pending';
          const isCancelledOrReturned = ['cancelled', 'returned'].includes(status);
          const isDelivered = status === 'delivered' || status === 'partial';
          const isValid = !isCancelledOrReturned;

          if (order.items && Array.isArray(order.items)) {
            order.items.forEach((item: any) => {
              const prodId = item.productId || item.id;
              if (!prodId) return;

              if (isValid) {
                if (!validOrdersCountByProduct.has(prodId)) validOrdersCountByProduct.set(prodId, new Set());
                validOrdersCountByProduct.get(prodId)!.add(order.id);
              }

              if (isDelivered) {
                if (!deliveredOrdersCountByProduct.has(prodId)) deliveredOrdersCountByProduct.set(prodId, new Set());
                deliveredOrdersCountByProduct.get(prodId)!.add(order.id);
              }
            });
          }
        }
      });

      const allCampaignsByAccount = await Promise.all(active.map(async (account: any) => {
        try {
          const res = await fetch('/api/meta-campaigns', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              accessToken: account.accessToken,
              adAccountId: account.adAccountId,
              since: sinceDateStr,
              until: untilDateStr
            })
          });
          const data = await res.json();
          if (res.ok) {
            return {
              accountName: account.name,
              campaigns: data.campaigns || [],
              error: null
            };
          } else {
            return {
              accountName: account.name,
              campaigns: [],
              error: data.error || 'استجابة غير صحيحة من السيرفر'
            };
          }
        } catch (e: any) {
          return {
            accountName: account.name,
            campaigns: [],
            error: e.message || 'خطأ في شبكة الاتصال'
          };
        }
      }));

      const errorsList: string[] = [];
      allCampaignsByAccount.forEach(acc => {
        if (acc.error) {
          errorsList.push(`${acc.accountName}: ${acc.error}`);
        }
      });
      setLiveFetchErrors(errorsList);

      const finalReport: ReportRow[] = [];

      // Track already matched campaigns per account to prevent double counting spend
      const matchedCampaignsByAccount = new Map<string, Set<string>>();
      allCampaignsByAccount.forEach(acc => {
        matchedCampaignsByAccount.set(acc.accountName, new Set<string>());
      });

      trackedProducts.forEach(product => {
        const tCode = product.trackingCode.toLowerCase();

        const matchedOrderIds = new Set<string>();
        const matchedDeliveredOrderIds = new Set<string>();

        product.productIds.forEach((prodId: string) => {
          const vOrders = validOrdersCountByProduct.get(prodId);
          if (vOrders) vOrders.forEach(id => matchedOrderIds.add(id));

          const dOrders = deliveredOrdersCountByProduct.get(prodId);
          if (dOrders) dOrders.forEach(id => matchedDeliveredOrderIds.add(id));
        });

        const validOrders = matchedOrderIds.size;
        const deliveredOrders = matchedDeliveredOrderIds.size;

        allCampaignsByAccount.forEach(accData => {
          const matchedSet = matchedCampaignsByAccount.get(accData.accountName)!;
          const matched = accData.campaigns.filter((c: any) => {
            const campaignKey = c.campaign_id || c.id;
            if (matchedSet.has(campaignKey)) return false; // Already matched for this account

            const cName = c.campaign_name.toLowerCase();
            const isMatch = cName.includes(tCode) || cName.includes(`[${tCode}]`);
            if (isMatch) {
              matchedSet.add(campaignKey);
            }
            return isMatch;
          });

          const totalSpend = matched.reduce((sum: number, c: any) => sum + c.spend, 0);
          const totalMessages = matched.reduce((sum: number, c: any) => sum + (Number(c.messages) || 0), 0);

          if (matched.length > 0 || totalSpend > 0) {
            const cpa = validOrders > 0 ? (totalSpend / validOrders) : (totalSpend > 0 ? -1 : 0);
            const netCpo = deliveredOrders > 0 ? (totalSpend / deliveredOrders) : (totalSpend > 0 ? -1 : 0);
            const mappedCampaigns: CampaignData[] = matched
              .map((c: any) => ({
                campaign_id: c.campaign_id,
                campaign_name: c.campaign_name,
                spend: Number(c.spend) || 0,
                messages: Number(c.messages) || 0,
                effective_status: c.effective_status || 'UNKNOWN',
                isActive: Boolean(c.isActive || c.effective_status === 'ACTIVE'),
              }))
              .sort((a: CampaignData, b: CampaignData) => b.spend - a.spend);
            const activeCampaignsCount = mappedCampaigns.filter((c) => c.isActive).length;

            finalReport.push({
              productId: product.trackingCode,
              productName: product.productNames.join(" + "),
              accountName: accData.accountName,
              trackingCode: product.trackingCode,
              matchedCampaigns: matched.length,
              activeCampaignsCount,
              matchedCampaignsList: mappedCampaigns,
              messages: totalMessages,
              totalSpend,
              validOrdersCount: validOrders,
              deliveredOrdersCount: deliveredOrders,
              cpa,
              netCpo
            });
          }
        });
      });

      finalReport.sort((a, b) => b.totalSpend - a.totalSpend);
      setLiveReportData(finalReport);
      const now = new Date();
      setLastLiveUpdatedAt(
        `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`
      );
      return finalReport;

    } catch (err: any) {
      console.error("Error generating report:", err);
      if (!silent) alert("حدث خطأ أثناء جلب البيانات: " + err.message);
      return null;
    } finally {
      isFetchingLiveRef.current = false;
      setIsLiveLoading(false);
      setIsSilentRefreshing(false);
    }
  };

  const runAutoArchiveToday = useCallback(async () => {
    if (autoArchiveInFlightRef.current) return;
    autoArchiveInFlightRef.current = true;
    setIsAutoArchiving(true);

    const uid = auth.currentUser?.uid || 'anonymous';
    const settingsDocRef = doc(db, 'users', uid, 'alerts_settings', 'cpo_alerts');
    const intervalMs = Math.max(1, savedAlertInterval) * 60 * 1000;

    try {
      const today = new Date();
      const todayStr = toLocalDateStr(today);
      let rows = await generateLiveReport(todayStr, todayStr, true);
      if ((!rows || rows.length === 0) && liveReportData.length > 0) {
        rows = liveReportData;
      }

      if (rows && rows.length > 0) {
        const yearMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
        let reportText = `📊 *تحديث تقارير التكلفة (CPO) اليومية (أرشفة تلقائية)*\n📅 التاريخ: ${today.toLocaleDateString('ar-IQ')}\n⏰ الوقت: ${today.toLocaleTimeString('ar-IQ')}\n\n`;

        rows.forEach(row => {
          const formattedSpend = row.totalSpend.toFixed(2) + '$';
          const formattedCpa = row.cpa === -1 ? '∞' : row.cpa.toFixed(2) + '$';
          const msgs = row.messages || 0;
          const msgsPerOrder = row.validOrdersCount > 0 && msgs > 0 ? Number((msgs / row.validOrdersCount).toFixed(1)) : null;

          reportText += `📦 الصنف: *${row.productName}*\n`;
          reportText += `🔗 الحساب: ${row.accountName}\n`;
          reportText += `💬 الرسائل: ${msgs}\n`;
          if (msgsPerOrder !== null) {
            reportText += `👥 معدل الحجز: كل ${msgsPerOrder} شخص = 1 طلب\n`;
          }
          reportText += `💸 الإنفاق: ${formattedSpend}\n`;
          reportText += `📝 الطلبات الصالحة: ${row.validOrdersCount}\n`;
          reportText += `🎯 تكلفة الطلب (CPA): *${formattedCpa}*\n`;
          reportText += `--------------------------\n`;
        });

        await addDoc(collection(db, 'users', uid, 'reports_archive'), {
          month: yearMonth,
          day: todayStr,
          timestamp: new Date(),
          data: rows,
          summaryText: reportText,
          isAuto: true
        });
      }

      const nextTarget = Date.now() + intervalMs;
      await setDoc(settingsDocRef, {
        nextArchiveAt: nextTarget,
        lastAutoArchiveAt: new Date()
      }, { merge: true });

      setNextArchiveAt(nextTarget);
      setLastAutoArchiveAt(Date.now());
      setRemainingMs(Math.max(0, nextTarget - Date.now()));
    } catch (err) {
      console.error("Auto-archive error:", err);
      const retryTarget = Date.now() + intervalMs;
      setNextArchiveAt(retryTarget);
      setRemainingMs(Math.max(0, retryTarget - Date.now()));
      setDoc(settingsDocRef, { nextArchiveAt: retryTarget }, { merge: true }).catch(() => {});
    } finally {
      setIsAutoArchiving(false);
      autoArchiveInFlightRef.current = false;
    }
  }, [savedAlertInterval, liveReportData]);

  // Live 1-second countdown tick while auto-archive is enabled
  useEffect(() => {
    if (!savedAlertActive || !nextArchiveAt) {
      setRemainingMs(null);
      return;
    }

    const tick = () => {
      const diff = nextArchiveAt - Date.now();
      if (diff <= 0) {
        setRemainingMs(0);
        if (!autoArchiveInFlightRef.current) {
          runAutoArchiveToday();
        }
      } else {
        setRemainingMs(diff);
      }
    };

    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [savedAlertActive, nextArchiveAt, runAutoArchiveToday]);

  // Auto-refresh every 45 seconds when explicitly enabled.
  // Keeps running when switching browser tabs or switching inner CPO tabs,
  // and stops automatically when leaving the CPO page / closing the system.
  useEffect(() => {
    if (!autoRefreshEnabled) {
      setAutoRefreshCountdown(45);
      return;
    }

    const INTERVAL_MS = 45000;
    nextRefreshAtRef.current = Date.now() + INTERVAL_MS;
    setAutoRefreshCountdown(45);

    const timer = window.setInterval(() => {
      const remainingMs = nextRefreshAtRef.current - Date.now();
      if (remainingMs <= 0) {
        nextRefreshAtRef.current = Date.now() + INTERVAL_MS;
        setAutoRefreshCountdown(45);
        generateLiveReport(undefined, undefined, true);
      } else {
        setAutoRefreshCountdown(Math.ceil(remainingMs / 1000));
      }
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [autoRefreshEnabled]);

  const toggleAutoRefresh = () => {
    setAutoRefreshEnabled((prev) => {
      const next = !prev;
      if (next) {
        // Trigger an immediate refresh when activating
        generateLiveReport(undefined, undefined, liveReportData.length > 0);
      }
      return next;
    });
  };

  const handleManualArchive = async () => {
    if (liveReportData.length === 0) {
      alert("⚠️ الرجاء استخراج التقرير المباشر أولاً بالضغط على زر 'استخراج التقرير المباشر' قبل حفظه في الأرشيف.");
      return;
    }

    setIsArchiving(true);
    try {
      const today = new Date();
      const year = today.getFullYear();
      const monthStr = String(today.getMonth() + 1).padStart(2, '0');
      const dayStr = String(today.getDate()).padStart(2, '0');

      const yearMonth = `${year}-${monthStr}`;
      const dayKey = `${yearMonth}-${dayStr}`;

      // Build text summary for CAPI style reports
      let reportText = `📊 *تحديث تقارير التكلفة (CPO) اليومية (حفظ يدوي)*\n📅 التاريخ: ${today.toLocaleDateString('ar-IQ')}\n⏰ الوقت: ${today.toLocaleTimeString('ar-IQ')}\n\n`;

      liveReportData.forEach(row => {
        const formattedSpend = row.totalSpend.toFixed(2) + '$';
        const formattedCpa = row.cpa === -1 ? '∞' : row.cpa.toFixed(2) + '$';

        const msgs = row.messages || 0;
        const msgsPerOrder = row.validOrdersCount > 0 && msgs > 0 ? Number((msgs / row.validOrdersCount).toFixed(1)) : null;

        reportText += `📦 الصنف: *${row.productName}*\n`;
        reportText += `🔗 الحساب: ${row.accountName}\n`;
        reportText += `💬 الرسائل: ${msgs}\n`;
        if (msgsPerOrder !== null) {
          reportText += `👥 معدل الحجز: كل ${msgsPerOrder} شخص = 1 طلب\n`;
        }
        reportText += `💸 الإنفاق: ${formattedSpend}\n`;
        reportText += `📝 الطلبات الصالحة: ${row.validOrdersCount}\n`;
        reportText += `🎯 تكلفة الطلب (CPA): *${formattedCpa}*\n`;
        reportText += `--------------------------\n`;
      });

      // Save directly to Firestore reports_archive collection
      const archiveRef = collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'reports_archive');
      await addDoc(archiveRef, {
        month: yearMonth,
        day: dayKey,
        timestamp: new Date(),
        data: liveReportData,
        summaryText: reportText
      });

      alert("✅ تم بنجاح حفظ وأرشفة التقرير المعروض حالياً على الشاشة!");
    } catch (err: any) {
      console.error("Error archiving manually:", err);
      alert("⚠️ فشل الأرشفة اليدوية: " + err.message);
    } finally {
      setIsArchiving(false);
    }
  };

  const handleDeleteReport = async (reportId: string) => {
    if (!window.confirm("هل أنت متأكد من رغبتك في حذف هذا التقرير نهائياً من الأرشيف؟")) {
      return;
    }
    try {
      await deleteDoc(doc(db, 'users', auth.currentUser?.uid || 'anonymous', 'reports_archive', reportId));
      alert("✅ تم حذف التقرير بنجاح!");
    } catch (err: any) {
      console.error("Error deleting report:", err);
      alert("⚠️ فشل حذف التقرير: " + err.message);
    }
  };

  const formatCurrency = (val: number) => {
    if (val === -1) return '∞ (لا يوجد طلبات)';
    if (val === 0) return '0.00$';
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(val);
  };

  // ==========================================
  // 🕒 Tab 2: Flashback State & Logic
  // ==========================================
  const [fbDateFilter, setFbDateFilter] = useState<FbDateFilterType>('اليوم');
  const [fbStartDate, setFbStartDate] = useState<string>(() => toLocalDateStr(new Date()));
  const [fbEndDate, setFbEndDate] = useState<string>(() => toLocalDateStr(new Date()));
  const [isFbCalOpen, setIsFbCalOpen] = useState(false);
  const [tempFbFilter, setTempFbFilter] = useState<FbDateFilterType>('اليوم');
  const [tempFbStartDate, setTempFbStartDate] = useState<string>(() => toLocalDateStr(new Date()));
  const [tempFbEndDate, setTempFbEndDate] = useState<string>(() => toLocalDateStr(new Date()));
  const fbCalRef = useRef<HTMLDivElement>(null);

  const [fbSelectedHour, setFbSelectedHour] = useState<number>(() => {
    return new Date().getHours();
  });
  const [fbSelectedDayIdx, setFbSelectedDayIdx] = useState<number>(-1); // -1 = full period aggregated
  const [fbGranularity, setFbGranularity] = useState<'hourly' | 'daily'>('hourly');
  const [fbHourlyDay, setFbHourlyDay] = useState<string>('');
  const [fbIsLoading, setFbIsLoading] = useState(false);
  const [isSeeding, setIsSeeding] = useState(false);
  const [isClearingDemo, setIsClearingDemo] = useState(false);
  const [hoveredHour, setHoveredHour] = useState<number | null>(null);
  const [fbReports, setFbReports] = useState<any[]>([]);
  const [fbTargetCpas, setFbTargetCpas] = useState<Record<string, number>>({});
  const [selectedDesign, setSelectedDesign] = useState<'classic' | 'purple'>('classic');
  const [purpleMetric, setPurpleMetric] = useState<'spend' | 'orders' | 'cpa'>('spend');

  // Close Flashback date dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (fbCalRef.current && !fbCalRef.current.contains(event.target as Node)) {
        setIsFbCalOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const resolveFbDateRange = (filter: FbDateFilterType, customStart: string, customEnd: string) => {
    const now = new Date();
    const todayStr = toLocalDateStr(now);
    if (filter === 'اليوم') {
      return { start: todayStr, end: todayStr, isAllTime: false };
    }
    if (filter === 'الأسبوع') {
      const startD = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
      return { start: toLocalDateStr(startD), end: todayStr, isAllTime: false };
    }
    if (filter === 'الشهر') {
      const startD = new Date(now.getFullYear(), now.getMonth(), 1);
      return { start: toLocalDateStr(startD), end: todayStr, isAllTime: false };
    }
    if (filter === 'الحد الأقصى') {
      return { start: '', end: '', isAllTime: true };
    }
    let s = customStart || todayStr;
    let e = customEnd || todayStr;
    if (s > e) {
      const tmp = s;
      s = e;
      e = tmp;
    }
    return { start: s, end: e, isAllTime: false };
  };

  const resolvedFbRange = useMemo(
    () => resolveFbDateRange(fbDateFilter, fbStartDate, fbEndDate),
    [fbDateFilter, fbStartDate, fbEndDate]
  );

  const hasMultipleDaysRange = resolvedFbRange.isAllTime || resolvedFbRange.start !== resolvedFbRange.end;
  const isMultiDayFb = fbGranularity === 'daily';

  const getFbDateRangeLabel = () => {
    if (fbDateFilter === 'اليوم') return 'تاريخ: اليوم';
    if (fbDateFilter === 'الأسبوع') return 'تاريخ: الأسبوع';
    if (fbDateFilter === 'الشهر') return 'تاريخ: الشهر';
    if (fbDateFilter === 'الحد الأقصى') return 'تاريخ: الحد الأقصى';
    if (fbDateFilter === 'مخصص') {
      if (fbStartDate && fbEndDate) {
        if (fbStartDate === fbEndDate) return `تاريخ: ${fbStartDate}`;
        return `${fbStartDate} ⬅️ ${fbEndDate}`;
      }
      return 'تاريخ: مخصص';
    }
    return 'تاريخ: اليوم';
  };

  const toggleFbCal = () => {
    if (!isFbCalOpen) {
      setTempFbFilter(fbDateFilter);
      setTempFbStartDate(fbStartDate);
      setTempFbEndDate(fbEndDate);
    }
    setIsFbCalOpen((prev) => !prev);
  };

  const selectFbShortcut = (shortcut: FbDateFilterType) => {
    setTempFbFilter(shortcut);
    const r = resolveFbDateRange(shortcut, tempFbStartDate, tempFbEndDate);
    if (!r.isAllTime) {
      setTempFbStartDate(r.start);
      setTempFbEndDate(r.end);
    }
  };

  const handleCustomFbDateChange = (which: 'start' | 'end', val: string) => {
    setTempFbFilter('مخصص');
    if (which === 'start') {
      setTempFbStartDate(val);
    } else {
      setTempFbEndDate(val);
    }
  };

  const handleApplyFbFilter = () => {
    const nextRange = resolveFbDateRange(tempFbFilter, tempFbStartDate, tempFbEndDate);
    const nextIsMulti = nextRange.isAllTime || nextRange.start !== nextRange.end;
    setFbDateFilter(tempFbFilter);
    setFbStartDate(tempFbStartDate);
    setFbEndDate(tempFbEndDate);
    setFbGranularity(nextIsMulti ? 'daily' : 'hourly');
    setFbHourlyDay('');
    setFbSelectedDayIdx(-1);
    setHoveredHour(null);
    setIsFbCalOpen(false);
  };

  const handleCancelFbFilter = () => {
    setIsFbCalOpen(false);
  };

  // Load target CPAs
  useEffect(() => {
    const stored = localStorage.getItem('cpo_target_cpas');
    if (stored) {
      try {
        setFbTargetCpas(JSON.parse(stored));
      } catch (e) {
        console.error(e);
      }
    }
  }, []);

  const saveTargetCpa = (productId: string, val: number) => {
    const updated = { ...fbTargetCpas, [productId]: val };
    setFbTargetCpas(updated);
    localStorage.setItem('cpo_target_cpas', JSON.stringify(updated));
  };

  const fetchFlashbackData = async () => {
    setFbIsLoading(true);
    try {
      const archiveRef = collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'reports_archive');
      const { start, end, isAllTime } = resolveFbDateRange(fbDateFilter, fbStartDate, fbEndDate);
      let snap;
      if (isAllTime) {
        snap = await getDocs(archiveRef);
      } else if (start === end) {
        snap = await getDocs(query(archiveRef, where('day', '==', start)));
      } else {
        snap = await getDocs(query(archiveRef, where('day', '>=', start), where('day', '<=', end)));
      }
      setFbReports(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch (e) {
      console.error(e);
    } finally {
      setFbIsLoading(false);
    }
  };

  const seedDemoData = async () => {
    setIsSeeding(true);
    try {
      const productsSnap = await getDocs(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'products'));
      const activeTrackingCodes: { code: string, name: string }[] = [];

      productsSnap.forEach(doc => {
        const data = doc.data();
        const code = data.trackingCode?.trim();
        if (code) {
          activeTrackingCodes.push({ code, name: data.name });
        }
      });

      const compProductsSnap = await getDocs(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'composite_products'));
      compProductsSnap.forEach(doc => {
        const data = doc.data();
        const code = data.trackingCode?.trim();
        if (code) {
          activeTrackingCodes.push({ code, name: data.name });
        }
      });

      if (activeTrackingCodes.length === 0) {
        activeTrackingCodes.push({ code: 'فيروكس', name: 'منتج فيروكس الأساسي' });
        activeTrackingCodes.push({ code: 'سيروم', name: 'سيروم الحلزون الفاخر' });
      }

      const batchDocs = [];
      const archiveRef = collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'reports_archive');
      const today = new Date();

      for (let dayOffset = 0; dayOffset < 14; dayOffset++) {
        const currentDayDate = new Date();
        currentDayDate.setDate(today.getDate() - dayOffset);

        const year = currentDayDate.getFullYear();
        const monthStr = String(currentDayDate.getMonth() + 1).padStart(2, '0');
        const dayStr = String(currentDayDate.getDate()).padStart(2, '0');

        const yearMonth = `${year}-${monthStr}`;
        const dayKey = `${yearMonth}-${dayStr}`;

        let cumSpendBase = 0;
        let cumOrdersBase = 0;

        for (let h = 0; h < 24; h++) {
          const snapshotTime = new Date(currentDayDate);
          snapshotTime.setHours(h, 0, 0, 0);

          const multiplier = Math.sin((h / 24) * Math.PI);
          const activeMultiplier = multiplier > 0 ? multiplier : 0.05;

          let dayFactor = 1.0;
          if (dayOffset === 7) {
            dayFactor = 0.88;
          } else if (dayOffset > 7) {
            dayFactor = 0.85 + (Math.sin(dayOffset) * 0.1);
          } else if (dayOffset < 7 && dayOffset > 0) {
            dayFactor = 0.95 + (Math.sin(dayOffset) * 0.05);
          }

          // Accumulate hour-by-hour so every snapshot represents true cumulative day performance (00:00 -> h:00)
          cumSpendBase += 2.5 * activeMultiplier * dayFactor;
          cumOrdersBase += Math.max(0, Math.round(2 * activeMultiplier * dayFactor));

          const reportData = activeTrackingCodes.map((p, idx) => {
            const prodSpend = Number((cumSpendBase * (1 + (idx * 0.2))).toFixed(2));
            const prodOrders = Math.round(cumOrdersBase * (1 - (idx * 0.1)));
            const validOrders = prodOrders > 0 ? prodOrders : 0;
            const deliveredOrders = Math.round(validOrders * 0.85);

            const cpa = validOrders > 0 ? prodSpend / validOrders : (prodSpend > 0 ? -1 : 0);
            const netCpo = deliveredOrders > 0 ? prodSpend / deliveredOrders : (prodSpend > 0 ? -1 : 0);

            return {
              productId: p.code,
              productName: p.name,
              accountName: `حساب إعلاني ${idx + 1}`,
              trackingCode: p.code,
              matchedCampaigns: 2,
              totalSpend: prodSpend,
              validOrdersCount: validOrders,
              deliveredOrdersCount: deliveredOrders,
              cpa,
              netCpo
            };
          });

          let reportText = `📊 *تحديث تقارير التكلفة (CPO) اليومية (بيانات تجريبية)*\n📅 التاريخ: ${snapshotTime.toLocaleDateString('ar-IQ')}\n⏰ الوقت: ${snapshotTime.toLocaleTimeString('ar-IQ')}\n\n`;
          reportData.forEach(row => {
            reportText += `📦 الصنف: *${row.productName}*\n`;
            reportText += `💸 الإنفاق: ${row.totalSpend.toFixed(2)}$\n`;
            reportText += `📝 الطلبات الصالحة: ${row.validOrdersCount}\n`;
            reportText += `🎯 تكلفة الطلب (CPA): ${row.cpa === -1 ? '∞' : row.cpa.toFixed(2) + '$'}\n`;
            reportText += `--------------------------\n`;
          });

          batchDocs.push({
            month: yearMonth,
            day: dayKey,
            timestamp: snapshotTime,
            data: reportData,
            summaryText: reportText,
            isDemo: true
          });
        }
      }

      const promises = batchDocs.map(docData => addDoc(archiveRef, docData));
      await Promise.all(promises);

      alert(`✅ تم توليد بيانات تجريبية لـ 14 يوماً بنجاح (إجمالي ${batchDocs.length} لقطة زمنيّة). يمكنك الآن المقارنة التاريخية بالفلاش باك.`);
      fetchFlashbackData();
    } catch (err: any) {
      console.error("Error seeding CPO data:", err);
      alert("⚠️ فشل توليد البيانات: " + err.message);
    } finally {
      setIsSeeding(false);
    }
  };

  const clearDemoData = async () => {
    setIsClearingDemo(true);
    try {
      const archiveRef = collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'reports_archive');
      const snap = await getDocs(archiveRef);
      const demoDocs = snap.docs.filter(d => {
        const data = d.data();
        return data.isDemo === true || String(data.summaryText || '').includes('بيانات تجريبية');
      });

      if (demoDocs.length === 0) {
        alert('✅ لا توجد أي بيانات تجريبية في الأرشيف — جميع التقارير الحالية حقيقية.');
        return;
      }

      const confirmed = window.confirm(
        `تم العثور على ${demoDocs.length} لقطة تجريبية في الأرشيف.\nهل تريد حذف البيانات التجريبية فقط؟ (تقاريرك الحقيقية لن تتأثر أبداً)`
      );
      if (!confirmed) return;

      const chunkSize = 400;
      for (let i = 0; i < demoDocs.length; i += chunkSize) {
        const batch = writeBatch(db);
        demoDocs.slice(i, i + chunkSize).forEach(d => batch.delete(d.ref));
        await batch.commit();
      }

      alert(`✅ تم مسح ${demoDocs.length} لقطة تجريبية بنجاح! الآن الفلاش باك والأرشيف يعرضان بياناتك الحقيقية فقط.`);
      fetchFlashbackData();
    } catch (err: any) {
      console.error('Error clearing demo CPO data:', err);
      alert('⚠️ فشل مسح البيانات التجريبية: ' + (err?.message || 'حدث خطأ'));
    } finally {
      setIsClearingDemo(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'flashback') {
      fetchFlashbackData();
    }
  }, [fbDateFilter, fbStartDate, fbEndDate, activeTab]);

  const dailySeries = useMemo(() => buildDailySeries(fbReports), [fbReports]);
  const activeHourlyDay = useMemo(() => {
    if (!hasMultipleDaysRange) return resolvedFbRange.start || '';
    if (fbHourlyDay && dailySeries.some(d => d.day === fbHourlyDay)) return fbHourlyDay;
    return dailySeries.length > 0 ? dailySeries[dailySeries.length - 1].day : '';
  }, [hasMultipleDaysRange, resolvedFbRange.start, fbHourlyDay, dailySeries]);

  const hourlyScopedReports = useMemo(() => {
    if (!activeHourlyDay) return fbReports;
    return fbReports.filter(r => r.day === activeHourlyDay);
  }, [fbReports, activeHourlyDay]);

  const profile = useMemo(() => buildProfile(hourlyScopedReports), [hourlyScopedReports]);
  const periodAggregatedSnap = useMemo(() => aggregateDailySnaps(dailySeries), [dailySeries]);

  const activeSnap: HourSnap | DaySnap = useMemo(() => {
    if (!isMultiDayFb) {
      return profile[fbSelectedHour];
    }
    if (fbSelectedDayIdx >= 0 && fbSelectedDayIdx < dailySeries.length) {
      return dailySeries[fbSelectedDayIdx];
    }
    return periodAggregatedSnap;
  }, [isMultiDayFb, profile, fbSelectedHour, dailySeries, fbSelectedDayIdx, periodAggregatedSnap]);

  // Auto-jump slider to the latest actual archived hour whenever single-day reports load
  useEffect(() => {
    if (isMultiDayFb) {
      setFbSelectedDayIdx(-1);
      return;
    }
    const archivedHours = profile.filter(p => p.hasData);
    if (archivedHours.length > 0) {
      setFbSelectedHour(archivedHours[archivedHours.length - 1].hour);
    }
  }, [profile, isMultiDayFb]);

  const getHourTrend = (h: number) => {
    if (h === 0) return null;
    const currentCpa = profile[h].cpa;
    const prevCpa = profile[h - 1].cpa;
    if (currentCpa === 0 || prevCpa === 0 || currentCpa === -1 || prevCpa === -1) return null;
    if (currentCpa < prevCpa) return { direction: 'down', icon: '▼', color: '#10b981' }; // CPA went down
    if (currentCpa > prevCpa) return { direction: 'up', icon: '▲', color: '#ef4444' };   // CPA went up
    return null;
  };

  const renderSpendSparkline = () => {
    const series = isMultiDayFb
      ? dailySeries.map(d => d.totalSpend)
      : Array.from({ length: 24 }, (_, i) => profile[i].totalSpend);
    if (series.length === 0) return null;

    let maxHrSpend = 1;
    series.forEach(s => {
      if (s > maxHrSpend) maxHrSpend = s;
    });

    const width = 120;
    const height = 30;
    const padding = 2;
    const denom = Math.max(1, series.length - 1);

    const points = series.map((val, idx) => {
      const x = series.length === 1 ? width / 2 : padding + (idx * (width - padding * 2)) / denom;
      const y = height - padding - (val / maxHrSpend) * (height - padding * 2);
      return `${x},${y}`;
    });

    return (
      <svg width={width} height={height} style={{ overflow: 'visible' }}>
        <polyline
          fill="none"
          stroke="#8b5cf6"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={points.join(' ')}
        />
      </svg>
    );
  };

  // Mixed chart logic
  const chartHeight = 240;
  const chartWidth = 1000;
  const paddingLeft = 45;
  const paddingRight = 45;
  const paddingTop = 20;
  const paddingBottom = 30;

  const flashbackChartData = useMemo(() => {
    let maxSpend = 10;
    let maxOrders = 5;
    let maxCpa = 10;

    const rawItems = isMultiDayFb
      ? dailySeries.map((d, idx) => ({
          idx,
          label: d.label,
          tooltipLabel: `📅 يوم ${d.day}${d.archiveTime ? ` (آخر أرشفة ${d.archiveTime})` : ''}`,
          spend: d.totalSpend,
          orders: d.totalOrders,
          cpa: d.cpa,
          hasData: d.hasData
        }))
      : Array.from({ length: 24 }, (_, h) => ({
          idx: h,
          label: `${String(h).padStart(2, '0')}:00`,
          tooltipLabel:
            profile[h].hasData && profile[h].archiveTime
              ? `🕒 وقت الأرشفة: ${profile[h].archiveTime}`
              : `🕒 الساعة ${String(h).padStart(2, '0')}:00 (بلا أرشفة)`,
          spend: profile[h].totalSpend,
          orders: profile[h].totalOrders,
          cpa: profile[h].cpa,
          hasData: profile[h].hasData
        }));

    rawItems.forEach(item => {
      if (item.spend > maxSpend) maxSpend = item.spend;
      if (item.orders > maxOrders) maxOrders = item.orders;
      if (item.cpa > maxCpa) maxCpa = item.cpa;
    });

    maxSpend = Math.ceil(maxSpend * 1.15) || 10;
    maxOrders = Math.ceil(maxOrders * 1.15) || 5;
    maxCpa = Math.ceil(maxCpa * 1.15) || 10;

    const count = rawItems.length;
    const denom = Math.max(1, count - 1);

    const points = rawItems.map((item, i) => {
      const x = count === 1
        ? (paddingLeft + chartWidth - paddingRight) / 2
        : paddingLeft + (i * (chartWidth - paddingLeft - paddingRight)) / denom;
      const ySpend = chartHeight - paddingBottom - (item.spend / maxSpend) * (chartHeight - paddingTop - paddingBottom);
      const yOrders = chartHeight - paddingBottom - (item.orders / maxOrders) * (chartHeight - paddingTop - paddingBottom);
      const yCpa = chartHeight - paddingBottom - (item.cpa === -1 ? 0 : (item.cpa / maxCpa) * (chartHeight - paddingTop - paddingBottom));

      return {
        hour: item.idx,
        label: item.label,
        tooltipLabel: item.tooltipLabel,
        x,
        ySpend,
        yOrders,
        yCpa,
        spend: item.spend,
        orders: item.orders,
        cpa: item.cpa,
        hasData: item.hasData
      };
    });

    const activePoints = points.filter(pt => pt.hasData && (pt.spend > 0 || pt.orders > 0));

    return { points, activePoints, maxSpend, maxOrders, maxCpa };
  }, [profile, dailySeries, isMultiDayFb]);

  const purplePoints = useMemo(() => {
    return flashbackChartData.points.map(pt => {
      let y = pt.ySpend;
      if (purpleMetric === 'orders') y = pt.yOrders;
      if (purpleMetric === 'cpa') y = pt.yCpa;
      return { x: pt.x, y };
    });
  }, [flashbackChartData.points, purpleMetric]);

  const getBezierPath = (pts: { x: number, y: number }[]) => {
    if (pts.length === 0) return '';
    let d = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const cpX1 = p0.x + (p1.x - p0.x) / 3;
      const cpY1 = p0.y;
      const cpX2 = p0.x + 2 * (p1.x - p0.x) / 3;
      const cpY2 = p1.y;
      d += ` C ${cpX1} ${cpY1}, ${cpX2} ${cpY2}, ${p1.x} ${p1.y}`;
    }
    return d;
  };

  const linePath = useMemo(() => getBezierPath(purplePoints), [purplePoints]);
  const fillPath = useMemo(() => {
    if (purplePoints.length === 0) return '';
    return `${linePath} L ${purplePoints[purplePoints.length - 1].x} ${chartHeight - paddingBottom} L ${purplePoints[0].x} ${chartHeight - paddingBottom} Z`;
  }, [purplePoints, linePath]);

  const flashbackProductIds = useMemo(() => {
    const set = new Set<string>();
    activeSnap.products.forEach(p => set.add(p.productId));
    return Array.from(set);
  }, [activeSnap]);

  const hasFlashbackData = fbReports.length > 0;

  // ==========================================
  // 📂 Tab 3: Archive State & Logic
  // ==========================================
  const [archiveReports, setArchiveReports] = useState<any[]>([]);
  const [archiveLoading, setArchiveLoading] = useState(true);
  const [archiveView, setArchiveView] = useState<'months' | 'days' | 'reports'>('months');
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);

  useEffect(() => {
    const q = query(collection(db, 'users', auth.currentUser?.uid || 'anonymous', 'reports_archive'), orderBy('timestamp', 'desc'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      setArchiveReports(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
      setArchiveLoading(false);
    });
    return () => unsubscribe();
  }, []);

  const months = useMemo(() => {
    return Array.from(new Set(archiveReports.map(r => r.month))).filter(Boolean);
  }, [archiveReports]);

  const daysInMonth = useMemo(() => {
    return selectedMonth
      ? Array.from(new Set(archiveReports.filter(r => r.month === selectedMonth).map(r => r.day))).filter(Boolean)
      : [];
  }, [selectedMonth, archiveReports]);

  const reportsInDay = useMemo(() => {
    return selectedDay
      ? archiveReports.filter(r => r.day === selectedDay)
      : [];
  }, [selectedDay, archiveReports]);

  const formatTimestamp = (timestamp: any) => {
    if (!timestamp) return '---';
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
    return date.toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' });
  };

  return (
    <div className={styles.container}>
      {/* Header Area */}
      <header className={styles.header}>
        <div className={styles.titleArea}>
          <div className={styles.title}>
            <span>📊 مركز إدارة وتقارير تكلفة الطلب (CPO Control Center)</span>
          </div>
          <div className={styles.headerControlsRight}>
            {savedAlertActive ? (
              <button
                type="button"
                className={styles.countdownBadge}
                onClick={handleToggleAutoArchive}
                disabled={isTogglingAutoArchive}
                title="الأرشفة التلقائية مشتغلة — اضغط هنا لإيقافها"
              >
                <span className={styles.countdownDot} />
                {isAutoArchiving ? (
                  <span className={styles.countdownLabel}>⏳ جاري الأرشفة التلقائية الآن...</span>
                ) : (
                  <>
                    <span className={styles.countdownLabel}>الأرشفة التلقائية بعد:</span>
                    <span className={styles.countdownTime} dir="ltr">
                      {remainingMs !== null ? formatCountdown(remainingMs) : '--:--:--'}
                    </span>
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                className={styles.countdownBadgeOff}
                onClick={handleToggleAutoArchive}
                disabled={isTogglingAutoArchive}
                title="الأرشفة التلقائية متوقفة — اضغط هنا لتشغيلها"
              >
                <span className={styles.countdownDotOff} />
                <span style={{ fontSize: '0.82rem', fontWeight: 700 }}>
                  {isTogglingAutoArchive ? 'جاري التشغيل...' : 'الأرشفة التلقائية متوقفة — اضغط للتشغيل'}
                </span>
              </button>
            )}
            <button className={styles.settingsBtn} onClick={() => setIsSettingsOpen(true)} title="إعدادات مدة الأرشفة والجدولة">
              ⚙️
            </button>
          </div>
        </div>
        <p className={styles.subtitle}>شاشة موحدة لمراجعة تكاليف الإعلانات ومطابقتها مع الطلبات، وتصفح الأرشيف والمقارنات التاريخية.</p>

        {/* Navigation Tabs */}
        <div className={styles.tabsContainer}>
          <button
            className={`${styles.tabButton} ${activeTab === 'live' ? styles.active : ''}`}
            onClick={() => setActiveTab('live')}
          >
            📊 التقارير المباشرة
          </button>
          <button
            className={`${styles.tabButton} ${activeTab === 'flashback' ? styles.active : ''}`}
            onClick={() => setActiveTab('flashback')}
          >
            🕒 تحليل الفلاش باك (Flashback)
          </button>
          <button
            className={`${styles.tabButton} ${activeTab === 'archive' ? styles.active : ''}`}
            onClick={() => setActiveTab('archive')}
          >
            📂 أرشيف التقارير الذكية
          </button>
        </div>
      </header>

      {/* ========================================================= */}
      {/* 📊 Tab 1: Live Reports View */}
      {/* ========================================================= */}
      {activeTab === 'live' && (
        <div className={styles.contentWrapper}>
          <div className={styles.headerActions} style={{ background: 'var(--surface)', padding: '1rem', borderRadius: '12px', border: '1px solid var(--border)', marginBottom: '0.5rem' }}>
            <div className={styles.dateGroup}>
              <span className={styles.dateLabel}>من:</span>
              <input
                type="date"
                className={styles.dateInput}
                value={liveSinceDate}
                onChange={(e) => setLiveSinceDate(e.target.value)}
              />
            </div>
            <div className={styles.dateGroup}>
              <span className={styles.dateLabel}>إلى:</span>
              <input
                type="date"
                className={styles.dateInput}
                value={liveUntilDate}
                onChange={(e) => setLiveUntilDate(e.target.value)}
              />
            </div>
            <button
              type="button"
              className={styles.fetchButton}
              style={{ background: 'rgba(139, 92, 246, 0.16)', border: '1px solid rgba(139, 92, 246, 0.45)', color: '#c4b5fd', boxShadow: 'none' }}
              onClick={() => {
                const today = toLocalDateStr(new Date());
                setLiveSinceDate(today);
                setLiveUntilDate(today);
                generateLiveReport(today, today);
              }}
              disabled={isLiveLoading || isArchiving}
            >
              📅 اليوم فقط
            </button>
            <button
              className={styles.fetchButton}
              onClick={() => generateLiveReport()}
              disabled={isLiveLoading || isArchiving}
            >
              {isLiveLoading ? 'جاري التحليل والمطابقة...' : '🔄 استخراج التقرير المباشر'}
            </button>
            <button
              type="button"
              className={styles.fetchButton}
              onClick={toggleAutoRefresh}
              disabled={isArchiving}
              style={{
                background: autoRefreshEnabled
                  ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.22) 0%, rgba(5, 150, 105, 0.28) 100%)'
                  : 'rgba(255, 255, 255, 0.05)',
                border: autoRefreshEnabled
                  ? '1.5px solid #10b981'
                  : '1px solid var(--border)',
                color: autoRefreshEnabled ? '#34d399' : 'var(--text-main)',
                boxShadow: autoRefreshEnabled ? '0 0 14px rgba(16, 185, 129, 0.25)' : 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.45rem'
              }}
              title={autoRefreshEnabled ? 'اضغط لإيقاف التحديث التلقائي' : 'تفعيل التحديث المباشر كل 45 ثانية'}
            >
              <span>{autoRefreshEnabled ? '🟢' : '⚪'}</span>
              <span>
                {autoRefreshEnabled
                  ? (isSilentRefreshing ? 'جاري التحديث...' : `تحديث تلقائي مفعّل (${autoRefreshCountdown}ث)`)
                  : 'تحديث تلقائي (كل 45ث)'}
              </span>
            </button>
            {lastLiveUpdatedAt && (
              <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                🕒 آخر تحديث: {lastLiveUpdatedAt}
              </span>
            )}
            <button
              className={styles.fetchButton}
              style={{ background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)', boxShadow: '0 4px 12px rgba(16, 185, 129, 0.3)', marginRight: 'auto' }}
              onClick={handleManualArchive}
              disabled={isArchiving || isLiveLoading}
            >
              {isArchiving ? '⏳ جاري الحفظ...' : '📸 أرشفة الأداء الحالي الآن'}
            </button>
          </div>

          {liveFetchErrors.length > 0 && (
            <div style={{ backgroundColor: 'rgba(239, 68, 68, 0.1)', border: '1px solid #ef4444', color: '#ef4444', padding: '1rem', borderRadius: '8px', direction: 'rtl' }}>
              <strong>⚠️ تنبيه: فشل جلب البيانات لبعض الحسابات الإعلانية:</strong>
              <ul style={{ marginTop: '0.5rem', marginRight: '1.5rem', listStyleType: 'disc', fontSize: '0.9rem' }}>
                {liveFetchErrors.map((err, i) => (
                  <li key={i} style={{ marginBottom: '0.25rem' }}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          {!hasLiveAccounts && (
            <div style={{ backgroundColor: 'rgba(239, 68, 68, 0.1)', border: '1px solid #ef4444', color: '#ef4444', padding: '1rem', borderRadius: '8px' }}>
              ⚠️ <strong>تنبيه:</strong> لم يتم العثور على أي حسابات ربط مضافة. يرجى تهيئة حسابات ميتا الإعلانية في إعدادات المنصة لتتمكن من تشغيل التقارير.
            </div>
          )}

          {isLiveLoading ? (
            <div className={styles.statusOverlay}>
              <div className={styles.spinner}></div>
              <p>جاري مطابقة الأكواد مع حسابات فيسبوك الإعلانية...</p>
            </div>
          ) : liveReportData.length > 0 ? (
            <>
              {/* Summary Cards */}
              <div className={styles.infoCards}>
                <div className={styles.infoCard}>
                  <span className={styles.infoCardTitle}>إجمالي إنفاق الحملات المطابقة</span>
                  <span className={styles.infoCardValue}>
                    {formatCurrency(liveReportData.reduce((sum, row) => sum + row.totalSpend, 0))}
                  </span>
                </div>
                <div className={styles.infoCard}>
                  <span className={styles.infoCardTitle}>إجمالي الرسائل</span>
                  <span className={styles.infoCardValue} style={{ color: '#38bdf8' }}>
                    {liveReportData.reduce((sum, row) => sum + (row.messages || 0), 0).toLocaleString('en-US')} رسالة
                  </span>
                </div>
                <div className={styles.infoCard}>
                  <span className={styles.infoCardTitle}>معدل الحجز (كل كم شخص)</span>
                  <span className={styles.infoCardValue} style={{ color: '#f59e0b' }}>
                    {(() => {
                      const tMsgs = liveReportData.reduce((sum, row) => sum + (row.messages || 0), 0);
                      const tOrders = liveReportData.reduce((sum, row) => sum + row.validOrdersCount, 0);
                      return tOrders > 0 && tMsgs > 0 ? `كل ${Number((tMsgs / tOrders).toFixed(1))} شخص` : '—';
                    })()}
                  </span>
                </div>
                <div className={styles.infoCard}>
                  <span className={styles.infoCardTitle}>إجمالي الطلبات الصالحة</span>
                  <span className={`${styles.infoCardValue} ${styles.accent}`}>
                    {liveReportData.reduce((sum, row) => sum + row.validOrdersCount, 0)} طلب
                  </span>
                </div>
                <div className={styles.infoCard}>
                  <span className={styles.infoCardTitle}>متوسط تكلفة الاستحواذ (CPA)</span>
                  <span className={styles.infoCardValue} style={{ color: '#3b82f6' }}>
                    {(() => {
                      const tSpend = liveReportData.reduce((sum, row) => sum + row.totalSpend, 0);
                      const tOrders = liveReportData.reduce((sum, row) => sum + row.validOrdersCount, 0);
                      return tOrders > 0 ? formatCurrency(tSpend / tOrders) : '0.00$';
                    })()}
                  </span>
                </div>
              </div>

              {/* Data Table */}
              <div className={styles.tableContainer}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>المنتج</th>
                      <th>الحساب الإعلاني</th>
                      <th>كود التتبع</th>
                      <th>الحملات المطابقة</th>
                      <th>عدد الرسائل</th>
                      <th>كل كم شخص يحجز</th>
                      <th>إجمالي الإنفاق</th>
                      <th>الطلبات الصالحة</th>
                      <th>تكلفة الاستحواذ (CPA)</th>
                      <th>الطلبات المكتملة</th>
                      <th>صافي التكلفة (Net CPO)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {liveReportData.map((row, idx) => {
                      const rowKey = `${row.productId}-${row.accountName}-${idx}`;
                      const isExpanded = !!expandedRowKeys[rowKey];
                      const hasCampaignDetails = Array.isArray(row.matchedCampaignsList) && row.matchedCampaignsList.length > 0;
                      return (
                        <React.Fragment key={rowKey}>
                          <tr>
                            <td style={{ fontWeight: 'bold', color: '#fff' }}>{row.productName}</td>
                            <td style={{ color: 'var(--text-muted)' }}>{row.accountName}</td>
                            <td><span className={styles.trackingBadge}>{row.trackingCode}</span></td>
                            <td>
                              {hasCampaignDetails ? (
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', justifyContent: 'center' }}>
                                  <button
                                    type="button"
                                    onClick={() => setExpandedRowKeys(prev => ({ ...prev, [rowKey]: !prev[rowKey] }))}
                                    style={{
                                      background: isExpanded ? 'rgba(56, 189, 248, 0.18)' : 'rgba(255, 255, 255, 0.06)',
                                      border: isExpanded ? '1px solid rgba(56, 189, 248, 0.5)' : '1px solid rgba(255, 255, 255, 0.15)',
                                      color: '#fff',
                                      borderRadius: '6px',
                                      padding: '0.2rem 0.55rem',
                                      cursor: 'pointer',
                                      fontWeight: 700,
                                      fontSize: '0.85rem',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '0.35rem'
                                    }}
                                    title="عرض تفاصيل الحملات وحالتها (شغالة / متوقفة)"
                                  >
                                    <span>{row.matchedCampaigns}</span>
                                    <span style={{ fontSize: '0.72rem', opacity: 0.85 }}>{isExpanded ? '▲' : '▼'}</span>
                                  </button>
                                  {typeof row.activeCampaignsCount === 'number' && (
                                    <span
                                      style={{
                                        fontSize: '0.74rem',
                                        fontWeight: 700,
                                        padding: '0.15rem 0.45rem',
                                        borderRadius: '999px',
                                        background: row.activeCampaignsCount > 0 ? 'rgba(16, 185, 129, 0.16)' : 'rgba(148, 163, 184, 0.12)',
                                        border: row.activeCampaignsCount > 0 ? '1px solid rgba(16, 185, 129, 0.4)' : '1px solid rgba(148, 163, 184, 0.25)',
                                        color: row.activeCampaignsCount > 0 ? '#34d399' : '#94a3b8',
                                        whiteSpace: 'nowrap'
                                      }}
                                      title="عدد الحملات المشتغلة حالياً"
                                    >
                                      {row.activeCampaignsCount > 0 ? `🟢 ${row.activeCampaignsCount} شغالة` : '⏸️ 0 شغالة'}
                                    </span>
                                  )}
                                </div>
                              ) : (
                                row.matchedCampaigns
                              )}
                            </td>
                            <td style={{ color: '#38bdf8', fontWeight: 'bold' }}>
                              {(row.messages || 0).toLocaleString('en-US')}
                            </td>
                            <td style={{ color: '#f59e0b', fontWeight: 'bold', whiteSpace: 'nowrap' }}>
                              {row.validOrdersCount > 0 && (row.messages || 0) > 0
                                ? `كل ${Number(((row.messages || 0) / row.validOrdersCount).toFixed(1))} شخص`
                                : '—'}
                            </td>
                            <td style={{ color: '#f87171', fontWeight: 'bold' }}>
                              {formatCurrency(row.totalSpend)}
                            </td>
                            <td>{row.validOrdersCount}</td>
                            <td className={styles.metricSecondary}>
                              {formatCurrency(row.cpa)}
                            </td>
                            <td>{row.deliveredOrdersCount}</td>
                            <td className={styles.metricPrimary}>
                              {formatCurrency(row.netCpo || 0)}
                            </td>
                          </tr>
                          {isExpanded && hasCampaignDetails && (() => {
                            const statusFilter = campaignStatusFilterByRow[rowKey] || 'all';
                            const allCamps = row.matchedCampaignsList!;
                            const activeCount = allCamps.filter((c) => c.isActive).length;
                            const pausedCount = allCamps.length - activeCount;
                            const filteredCamps =
                              statusFilter === 'active'
                                ? allCamps.filter((c) => c.isActive)
                                : statusFilter === 'paused'
                                  ? allCamps.filter((c) => !c.isActive)
                                  : allCamps;

                            const renderCampaignStatusBadge = (camp: CampaignData) => {
                              const st = (camp.effective_status || 'UNKNOWN').toUpperCase();
                              if (st === 'ACTIVE') {
                                return (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '0.15rem 0.55rem', borderRadius: '999px', background: 'rgba(16, 185, 129, 0.18)', border: '1px solid rgba(16, 185, 129, 0.45)', color: '#34d399', fontWeight: 700, fontSize: '0.76rem', whiteSpace: 'nowrap' }}>
                                    🟢 شغالة
                                  </span>
                                );
                              }
                              if (st === 'PAUSED' || st === 'CAMPAIGN_PAUSED' || st === 'ADSET_PAUSED') {
                                return (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '0.15rem 0.55rem', borderRadius: '999px', background: 'rgba(245, 158, 11, 0.14)', border: '1px solid rgba(245, 158, 11, 0.35)', color: '#fbbf24', fontWeight: 700, fontSize: '0.76rem', whiteSpace: 'nowrap' }}>
                                    ⏸️ متوقفة
                                  </span>
                                );
                              }
                              if (st === 'WITH_ISSUES' || st === 'DISAPPROVED') {
                                return (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '0.15rem 0.55rem', borderRadius: '999px', background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.4)', color: '#f87171', fontWeight: 700, fontSize: '0.76rem', whiteSpace: 'nowrap' }}>
                                    ⚠️ مشكلة
                                  </span>
                                );
                              }
                              if (st === 'ARCHIVED' || st === 'DELETED') {
                                return (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '0.15rem 0.55rem', borderRadius: '999px', background: 'rgba(148, 163, 184, 0.12)', border: '1px solid rgba(148, 163, 184, 0.3)', color: '#94a3b8', fontWeight: 700, fontSize: '0.76rem', whiteSpace: 'nowrap' }}>
                                    📦 مؤرشفة
                                  </span>
                                );
                              }
                              return (
                                <span style={{ color: '#94a3b8', fontSize: '0.76rem' }}>—</span>
                              );
                            };

                            return (
                              <tr>
                                <td colSpan={11} style={{ padding: '0.75rem 1rem', background: 'rgba(15, 23, 42, 0.55)' }}>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.6rem' }}>
                                    <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#94a3b8' }}>
                                      تفاصيل الحملات المطابقة ({allCamps.length} حملة — <span style={{ color: '#34d399' }}>{activeCount} شغالة</span> / <span style={{ color: '#fbbf24' }}>{pausedCount} متوقفة</span>):
                                    </div>
                                    <div style={{ display: 'inline-flex', gap: '0.35rem', background: 'rgba(15, 23, 42, 0.7)', padding: '3px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.1)' }}>
                                      {[
                                        { key: 'all' as const, label: `الكل (${allCamps.length})` },
                                        { key: 'active' as const, label: `🟢 الشغالة فقط (${activeCount})` },
                                        { key: 'paused' as const, label: `⏸️ المتوقفة (${pausedCount})` },
                                      ].map((opt) => (
                                        <button
                                          key={opt.key}
                                          type="button"
                                          onClick={() => setCampaignStatusFilterByRow((prev) => ({ ...prev, [rowKey]: opt.key }))}
                                          style={{
                                            padding: '0.22rem 0.6rem',
                                            borderRadius: '6px',
                                            border: statusFilter === opt.key ? '1px solid rgba(56, 189, 248, 0.55)' : '1px solid transparent',
                                            background: statusFilter === opt.key ? 'rgba(56, 189, 248, 0.2)' : 'transparent',
                                            color: statusFilter === opt.key ? '#fff' : '#94a3b8',
                                            fontSize: '0.76rem',
                                            fontWeight: 700,
                                            cursor: 'pointer',
                                            fontFamily: 'inherit'
                                          }}
                                        >
                                          {opt.label}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                  <div style={{ overflowX: 'auto' }}>
                                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
                                      <thead>
                                        <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)', color: '#94a3b8' }}>
                                          <th style={{ textAlign: 'right', padding: '0.4rem 0.6rem' }}>اسم الحملة</th>
                                          <th style={{ textAlign: 'center', padding: '0.4rem 0.6rem' }}>الحالة</th>
                                          <th style={{ textAlign: 'center', padding: '0.4rem 0.6rem' }}>عدد الرسائل</th>
                                          <th style={{ textAlign: 'center', padding: '0.4rem 0.6rem' }}>الإنفاق</th>
                                          <th style={{ textAlign: 'center', padding: '0.4rem 0.6rem' }}>تكلفة الرسالة</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {filteredCamps.length === 0 ? (
                                          <tr>
                                            <td colSpan={5} style={{ textAlign: 'center', padding: '0.8rem', color: '#94a3b8' }}>
                                              لا توجد حملات مطابقة لهذا الفلتر.
                                            </td>
                                          </tr>
                                        ) : (
                                          filteredCamps.map((camp) => {
                                            const msgs = camp.messages || 0;
                                            const costPerMsg = msgs > 0 ? camp.spend / msgs : 0;
                                            return (
                                              <tr key={camp.campaign_id} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                                                <td style={{ textAlign: 'right', padding: '0.4rem 0.6rem', color: '#e2e8f0' }}>{camp.campaign_name}</td>
                                                <td style={{ textAlign: 'center', padding: '0.4rem 0.6rem' }}>{renderCampaignStatusBadge(camp)}</td>
                                                <td style={{ textAlign: 'center', padding: '0.4rem 0.6rem', color: '#38bdf8', fontWeight: 700 }}>{msgs.toLocaleString('en-US')}</td>
                                                <td style={{ textAlign: 'center', padding: '0.4rem 0.6rem', color: '#f87171', fontWeight: 700 }}>{formatCurrency(camp.spend)}</td>
                                                <td style={{ textAlign: 'center', padding: '0.4rem 0.6rem', color: '#cbd5e1' }}>
                                                  {msgs > 0 ? formatCurrency(costPerMsg) : '—'}
                                                </td>
                                              </tr>
                                            );
                                          })
                                        )}
                                      </tbody>
                                    </table>
                                  </div>
                                </td>
                              </tr>
                            );
                          })()}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className={styles.emptyState}>
              <div className={styles.emptyStateIcon}>📊</div>
              <h3>بانتظار استخراج التقرير</h3>
              <p>حدد تاريخ البداية والنهاية ثم اضغط على "استخراج التقرير المباشر" لمزامنة البيانات الآن.</p>
            </div>
          )}
        </div>
      )}

      {/* ========================================================= */}
      {/* 🕒 Tab 2: Flashback View */}
      {/* ========================================================= */}
      {activeTab === 'flashback' && (
        <div>
          {/* Timeline and Dates Controls */}
          <div className={styles.timelineCard} style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
            <div className={styles.headerActions} style={{ marginBottom: '1rem', borderBottom: '1px solid var(--border)', paddingBottom: '1rem' }}>
              {/* Advanced Date Range Dropdown (Today / Week / Month / Max / Month+Year / From-To) */}
              <div className={styles.fbDatePickerContainer} ref={fbCalRef}>
                <button
                  type="button"
                  className={styles.fbDateRangeBtn}
                  onClick={toggleFbCal}
                >
                  📅 {getFbDateRangeLabel()}
                </button>

                {isFbCalOpen && (
                  <div className={styles.fbDateModal}>
                    <div className={styles.fbShortcutList}>
                      <button
                        type="button"
                        className={`${styles.fbShortcutBtn} ${tempFbFilter === 'اليوم' ? styles.activeShortcut : ''}`}
                        onClick={() => selectFbShortcut('اليوم')}
                      >
                        اليوم
                      </button>
                      <button
                        type="button"
                        className={`${styles.fbShortcutBtn} ${tempFbFilter === 'الأسبوع' ? styles.activeShortcut : ''}`}
                        onClick={() => selectFbShortcut('الأسبوع')}
                      >
                        الأسبوع
                      </button>
                      <button
                        type="button"
                        className={`${styles.fbShortcutBtn} ${tempFbFilter === 'الشهر' ? styles.activeShortcut : ''}`}
                        onClick={() => selectFbShortcut('الشهر')}
                      >
                        الشهر
                      </button>
                      <button
                        type="button"
                        className={`${styles.fbShortcutBtn} ${tempFbFilter === 'الحد الأقصى' ? styles.activeShortcut : ''}`}
                        onClick={() => selectFbShortcut('الحد الأقصى')}
                      >
                        الحد الأقصى
                      </button>
                    </div>

                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                      <select
                        className={styles.fbDateInput}
                        style={{ flex: 1 }}
                        value={
                          tempFbStartDate && tempFbEndDate &&
                          new Date(tempFbStartDate).getDate() === 1 &&
                          new Date(tempFbEndDate).getDate() === new Date(new Date(tempFbStartDate).getFullYear(), new Date(tempFbStartDate).getMonth() + 1, 0).getDate() &&
                          new Date(tempFbStartDate).getMonth() === new Date(tempFbEndDate).getMonth() &&
                          new Date(tempFbStartDate).getFullYear() === new Date(tempFbEndDate).getFullYear()
                            ? new Date(tempFbStartDate).getMonth() + 1
                            : ''
                        }
                        onChange={(e) => {
                          const year = tempFbStartDate ? new Date(tempFbStartDate).getFullYear() : new Date().getFullYear();
                          const month = parseInt(e.target.value, 10);
                          if (isNaN(month)) return;
                          const start = new Date(year, month - 1, 1);
                          const end = new Date(year, month, 0);
                          setTempFbFilter('مخصص');
                          setTempFbStartDate(toLocalDateStr(start));
                          setTempFbEndDate(toLocalDateStr(end));
                        }}
                      >
                        <option value="" style={{ backgroundColor: '#1a1a2e', color: '#fff' }}>اختر الشهر...</option>
                        {Array.from({ length: 12 }, (_, i) => i + 1).map(m => (
                          <option key={m} value={m} style={{ backgroundColor: '#1a1a2e', color: '#fff' }}>شهر {m}</option>
                        ))}
                      </select>

                      <select
                        className={styles.fbDateInput}
                        style={{ flex: 1 }}
                        value={tempFbStartDate ? new Date(tempFbStartDate).getFullYear() : new Date().getFullYear()}
                        onChange={(e) => {
                          const year = parseInt(e.target.value, 10);
                          const month = tempFbStartDate ? new Date(tempFbStartDate).getMonth() : new Date().getMonth();
                          const start = new Date(year, month, 1);
                          const end = new Date(year, month + 1, 0);
                          setTempFbFilter('مخصص');
                          setTempFbStartDate(toLocalDateStr(start));
                          setTempFbEndDate(toLocalDateStr(end));
                        }}
                      >
                        {Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - 2 + i).map(y => (
                          <option key={y} value={y} style={{ backgroundColor: '#1a1a2e', color: '#fff' }}>{y}</option>
                        ))}
                      </select>
                    </div>

                    <div className={styles.fbDateInputs}>
                      <div className={styles.fbDateInputGroup}>
                        <label>من تاريخ:</label>
                        <input
                          type="date"
                          className={styles.fbDateInput}
                          value={tempFbStartDate}
                          onChange={(e) => handleCustomFbDateChange('start', e.target.value)}
                        />
                      </div>
                      <div className={styles.fbDateInputGroup}>
                        <label>إلى تاريخ:</label>
                        <input
                          type="date"
                          className={styles.fbDateInput}
                          value={tempFbEndDate}
                          onChange={(e) => handleCustomFbDateChange('end', e.target.value)}
                        />
                      </div>
                    </div>

                    <div className={styles.fbModalActions}>
                      <button
                        type="button"
                        className={styles.fbApplyBtn}
                        onClick={handleApplyFbFilter}
                      >
                        تم
                      </button>
                      <button
                        type="button"
                        className={styles.fbCancelBtn}
                        onClick={handleCancelFbFilter}
                      >
                        إلغاء
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <button className={styles.fetchButton} onClick={fetchFlashbackData} disabled={fbIsLoading}>
                🔄 تحديث البيانات
              </button>

              {/* Granularity Switcher: Hourly vs Daily */}
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  background: 'rgba(15, 23, 42, 0.7)',
                  border: '1px solid var(--border)',
                  borderRadius: '10px',
                  padding: '3px',
                  gap: '4px'
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (fbSelectedDayIdx >= 0 && dailySeries[fbSelectedDayIdx]) {
                      setFbHourlyDay(dailySeries[fbSelectedDayIdx].day);
                    }
                    setFbGranularity('hourly');
                    setHoveredHour(null);
                  }}
                  style={{
                    padding: '0.42rem 0.85rem',
                    borderRadius: '8px',
                    border: fbGranularity === 'hourly' ? '1px solid rgba(139, 92, 246, 0.6)' : '1px solid transparent',
                    background: fbGranularity === 'hourly' ? 'linear-gradient(135deg, rgba(139, 92, 246, 0.35), rgba(59, 130, 246, 0.28))' : 'transparent',
                    color: fbGranularity === 'hourly' ? '#fff' : 'var(--text-muted)',
                    fontWeight: 700,
                    fontSize: '0.84rem',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                    transition: 'all 0.2s ease'
                  }}
                >
                  ⏱️ تقسيم كل ساعة
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFbGranularity('daily');
                    setHoveredHour(null);
                  }}
                  style={{
                    padding: '0.42rem 0.85rem',
                    borderRadius: '8px',
                    border: fbGranularity === 'daily' ? '1px solid rgba(16, 185, 129, 0.6)' : '1px solid transparent',
                    background: fbGranularity === 'daily' ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.3), rgba(6, 182, 212, 0.25))' : 'transparent',
                    color: fbGranularity === 'daily' ? '#fff' : 'var(--text-muted)',
                    fontWeight: 700,
                    fontSize: '0.84rem',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                    transition: 'all 0.2s ease'
                  }}
                >
                  📅 تقسيم حسب الأيام
                </button>
              </div>

              <button
                type="button"
                className={styles.fetchButton}
                style={{
                  background: 'rgba(239, 68, 68, 0.14)',
                  border: '1px solid rgba(239, 68, 68, 0.4)',
                  color: '#f87171',
                  boxShadow: 'none',
                  marginRight: 'auto'
                }}
                onClick={clearDemoData}
                disabled={isClearingDemo || fbIsLoading}
              >
                {isClearingDemo ? '⏳ جاري المسح...' : '🗑️ مسح البيانات التجريبية فقط'}
              </button>
            </div>

            {!isMultiDayFb ? (
              <>
                <div className={styles.timelineHeader}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                    <span className={styles.timelineTitle}>⏱️ شريط التحكم بالزمن (كل ساعة)</span>
                    {dailySeries.length > 1 && (
                      <select
                        value={activeHourlyDay}
                        onChange={(e) => {
                          setFbHourlyDay(e.target.value);
                          setHoveredHour(null);
                        }}
                        style={{
                          background: 'rgba(139, 92, 246, 0.16)',
                          border: '1px solid rgba(139, 92, 246, 0.45)',
                          color: '#e9d5ff',
                          borderRadius: '8px',
                          padding: '0.25rem 0.6rem',
                          fontSize: '0.82rem',
                          fontWeight: 700,
                          fontFamily: 'inherit',
                          cursor: 'pointer'
                        }}
                        title="اختر اليوم لعرض تقسيمه ساعة بساعة"
                      >
                        {dailySeries.map((d) => (
                          <option key={d.day} value={d.day} style={{ background: '#0f172a', color: '#fff' }}>
                            يوم {d.day}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div>
                    <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginLeft: '0.5rem' }}>
                      {activeSnap?.hasData ? 'وقت الأرشفة:' : 'الساعة المحددة:'}
                    </span>
                    <span className={styles.selectedHourBadge}>
                      {activeSnap?.hasData && activeSnap.archiveTime
                        ? activeSnap.archiveTime
                        : `${String(fbSelectedHour).padStart(2, '0')}:00 (بلا أرشفة)`}
                    </span>
                  </div>
                </div>

                <div className={styles.sliderContainer}>
                  <input
                    type="range"
                    min="0"
                    max="23"
                    value={fbSelectedHour}
                    onChange={(e) => setFbSelectedHour(Number(e.target.value))}
                    className={styles.rangeInput}
                  />
                  <div className={styles.sliderTicks}>
                    {Array.from({ length: 24 }).map((_, h) => {
                      const hasSnap = profile[h]?.hasData;
                      return (
                        <span
                          key={h}
                          className={`${styles.tick} ${fbSelectedHour === h ? styles.active : ''}`}
                          style={hasSnap ? { color: fbSelectedHour === h ? '#fff' : '#a78bfa', fontWeight: 700 } : { opacity: 0.45 }}
                          title={hasSnap && profile[h]?.archiveTime ? `أرشفة الساعة ${profile[h].archiveTime}` : `لا توجد أرشفة في الساعة ${String(h).padStart(2, '0')}:00`}
                          onClick={() => setFbSelectedHour(h)}
                        >
                          {String(h).padStart(2, '0')}
                        </span>
                      );
                    })}
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className={styles.timelineHeader}>
                  <span className={styles.timelineTitle}>📅 عرض الفترة المختارة (يوم بيوم)</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                    {fbSelectedDayIdx !== -1 && (
                      <button
                        type="button"
                        onClick={() => setFbSelectedDayIdx(-1)}
                        style={{
                          background: 'rgba(139, 92, 246, 0.2)',
                          border: '1px solid rgba(139, 92, 246, 0.45)',
                          color: '#ddd6fe',
                          borderRadius: '8px',
                          padding: '0.25rem 0.65rem',
                          fontSize: '0.8rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          fontFamily: 'inherit'
                        }}
                      >
                        📊 عرض إجمالي الفترة بالكامل
                      </button>
                    )}
                    <span className={styles.selectedHourBadge}>
                      {fbSelectedDayIdx >= 0 && dailySeries[fbSelectedDayIdx]
                        ? `يوم ${dailySeries[fbSelectedDayIdx].day}`
                        : `كل الفترة (${dailySeries.length} يوم مؤرشف)`}
                    </span>
                  </div>
                </div>

                {dailySeries.length > 1 && (
                  <div className={styles.sliderContainer}>
                    <input
                      type="range"
                      min="-1"
                      max={dailySeries.length - 1}
                      value={fbSelectedDayIdx}
                      onChange={(e) => setFbSelectedDayIdx(Number(e.target.value))}
                      className={styles.rangeInput}
                    />
                    <div className={styles.sliderTicks}>
                      <span
                        className={`${styles.tick} ${fbSelectedDayIdx === -1 ? styles.active : ''}`}
                        style={{ fontWeight: 700, color: fbSelectedDayIdx === -1 ? '#34d399' : '#c4b5fd' }}
                        onClick={() => setFbSelectedDayIdx(-1)}
                      >
                        الكل
                      </span>
                      {dailySeries.map((d, idx) => {
                        const step = Math.max(1, Math.ceil(dailySeries.length / 12));
                        const showLabel = idx === 0 || idx === dailySeries.length - 1 || idx % step === 0 || fbSelectedDayIdx === idx;
                        return (
                          <span
                            key={d.day}
                            className={`${styles.tick} ${fbSelectedDayIdx === idx ? styles.active : ''}`}
                            style={{ color: fbSelectedDayIdx === idx ? '#fff' : '#a78bfa', fontWeight: 700 }}
                            title={`يوم ${d.day}`}
                            onClick={() => setFbSelectedDayIdx(idx)}
                          >
                            {showLabel ? d.label : '•'}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {fbIsLoading ? (
            <div className={styles.statusOverlay}>
              <div className={styles.spinner}></div>
              <p>جاري سحب لقطات الأرشيف الزمني...</p>
            </div>
          ) : !hasFlashbackData ? (
            <div className={styles.statusOverlay}>
              <div className={styles.emptyIcon}>📂</div>
              <h3>لا توجد لقطات مؤرشفة للفترة المحددة</h3>
              <p>يرجى اختيار تاريخ أو فترة أخرى تحتوي على لقطات محفوظة أو تفعيل الأرشفة التلقائية لحفظ الأرقام بشكل دوري.</p>
            </div>
          ) : (
            <>
              {/* 🎯 Summary Card for the Entire Day / Selected Period */}
              {(() => {
                if (isMultiDayFb) {
                  return (
                    <div className={styles.daySummaryCard}>
                      <div className={styles.daySummaryHeader}>
                        <span className={styles.daySummaryTitle}>📊 ملخص أداء الفترة بالكامل ({dailySeries.length} يوم مؤرشف)</span>
                        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                          <span className={styles.daySummaryBadge}>{getFbDateRangeLabel()}</span>
                        </div>
                      </div>
                      <div className={styles.daySummaryGrid}>
                        <div className={styles.daySummaryItem}>
                          <span className={styles.daySummaryLabel}>إجمالي الطلبات (Total Orders)</span>
                          <strong className={styles.daySummaryValue} style={{ color: '#3b82f6' }}>
                            {periodAggregatedSnap.totalOrders} طلب
                          </strong>
                        </div>
                        <div className={styles.daySummaryItem}>
                          <span className={styles.daySummaryLabel}>متوسط تكلفة الاستحواذ (Average CPA)</span>
                          <strong className={styles.daySummaryValue} style={{ color: '#10b981' }}>
                            {periodAggregatedSnap.cpa === -1 ? '∞' : formatCurrency(periodAggregatedSnap.cpa)}
                          </strong>
                        </div>
                        <div className={styles.daySummaryItem}>
                          <span className={styles.daySummaryLabel}>إجمالي الميزانية المصروفة (Total Spend)</span>
                          <strong className={styles.daySummaryValue} style={{ color: '#c084fc' }}>
                            {formatCurrency(periodAggregatedSnap.totalSpend)}
                          </strong>
                        </div>
                      </div>
                    </div>
                  );
                }

                // Single-day mode: Real snapshots are cumulative (00:00 -> latest actual archived snapshot)
                const archivedSnaps = profile.filter(p => p.hasData);
                const latestSnap = archivedSnaps.length > 0 ? archivedSnaps[archivedSnaps.length - 1] : profile[23];
                const peakOrders = Math.max(...profile.map(p => p.totalOrders), 0);
                const isLegacyNonCumulativeDemo =
                  fbReports.some(r => r.isDemo === true || String(r.summaryText || '').includes('بيانات تجريبية')) &&
                  latestSnap.totalOrders < peakOrders;

                const dayTotalOrders = isLegacyNonCumulativeDemo
                  ? archivedSnaps.reduce((s, p) => s + p.totalOrders, 0)
                  : latestSnap.totalOrders;
                const dayTotalSpend = isLegacyNonCumulativeDemo
                  ? archivedSnaps.reduce((s, p) => s + p.totalSpend, 0)
                  : latestSnap.totalSpend;
                const dayCpa = dayTotalOrders > 0 ? dayTotalSpend / dayTotalOrders : (dayTotalSpend > 0 ? -1 : 0);

                return (
                  <div className={styles.daySummaryCard}>
                    <div className={styles.daySummaryHeader}>
                      <span className={styles.daySummaryTitle}>📊 ملخص أداء اليوم بالكامل (حتى آخر أرشفة)</span>
                      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        {latestSnap?.archiveTime && (
                          <span className={styles.daySummaryBadge} style={{ background: 'rgba(16, 185, 129, 0.14)', color: '#34d399', borderColor: 'rgba(16, 185, 129, 0.35)' }}>
                            🕒 آخر أرشفة: {latestSnap.archiveTime}
                          </span>
                        )}
                        <span className={styles.daySummaryBadge}>اليوم المختار: {resolvedFbRange.start}</span>
                      </div>
                    </div>
                    <div className={styles.daySummaryGrid}>
                      <div className={styles.daySummaryItem}>
                        <span className={styles.daySummaryLabel}>إجمالي الطلبات (Total Orders)</span>
                        <strong className={styles.daySummaryValue} style={{ color: '#3b82f6' }}>
                          {dayTotalOrders} طلب
                        </strong>
                      </div>
                      <div className={styles.daySummaryItem}>
                        <span className={styles.daySummaryLabel}>متوسط تكلفة الاستحواذ (Average CPA)</span>
                        <strong className={styles.daySummaryValue} style={{ color: '#10b981' }}>
                          {dayCpa === -1 ? '∞' : formatCurrency(dayCpa)}
                        </strong>
                      </div>
                      <div className={styles.daySummaryItem}>
                        <span className={styles.daySummaryLabel}>إجمالي الميزانية المصروفة (Total Spend)</span>
                        <strong className={styles.daySummaryValue} style={{ color: '#c084fc' }}>
                          {formatCurrency(dayTotalSpend)}
                        </strong>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* 📊 Premium KPI Cards Row */}
              <div className={styles.kpiCardsRow}>
                {/* Card 1: Total Orders */}
                <div className={`${styles.kpiCard} ${styles.kpiCardNeutral}`}>
                  <span className={styles.kpiCardTitle}>إجمالي الطلبات (Total Orders)</span>
                  <div className={styles.kpiCardMainRow}>
                    <span className={styles.kpiCardValue}>{activeSnap.totalOrders}</span>
                  </div>
                  <span className={styles.kpiCardDesc}>شرح: "شكد بعنا باليوم والساعة المحددة؟"</span>
                </div>

                {/* Card 2: Average CPA */}
                <div className={`${styles.kpiCard} ${styles.kpiCardNeutral}`}>
                  <span className={styles.kpiCardTitle}>متوسط تكلفة الطلب (Average CPA)</span>
                  <div className={styles.kpiCardMainRow}>
                    <span className={styles.kpiCardValue}>
                      {activeSnap.cpa === -1 ? '∞' : formatCurrency(activeSnap.cpa)}
                    </span>
                  </div>
                  <span className={styles.kpiCardDesc}>شرح: "شكد دندفع حتى نجيب هذا الطلب؟"</span>
                </div>

                {/* Card 3: Total Spend */}
                <div className={`${styles.kpiCard} ${styles.kpiCardNeutral}`}>
                  <span className={styles.kpiCardTitle}>الميزانية المصروفة (Total Spend)</span>
                  <div className={styles.kpiCardMainRow} style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className={styles.kpiCardValue}>{formatCurrency(activeSnap.totalSpend)}</span>
                    <div className={styles.sparklineContainer}>
                      {renderSpendSparkline()}
                    </div>
                  </div>
                  <span className={styles.kpiCardDesc}>شرح: "شكد حركنا فلوس من الميزانية؟"</span>
                </div>
              </div>

              {/* Mixed Chart & Side comparisons */}
              <div className={styles.dashboardGrid} style={{ gridTemplateColumns: '1fr' }}>
                {selectedDesign === 'classic' ? (
                  /* SVG 3-Axes Chart Card */
                  <div className={styles.chartCard}>
                    <div className={styles.chartHeader}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                        <span className={styles.chartTitle}>
                          {isMultiDayFb ? '🎯 مؤشر كفاءة الطلب والتكلفة (يوم بيوم)' : '🎯 مؤشر كفاءة الطلب والتكلفة (ساعة بساعة)'}
                        </span>
                        <select
                          value={selectedDesign}
                          onChange={(e) => setSelectedDesign(e.target.value as 'classic' | 'purple')}
                          style={{
                            backgroundColor: 'var(--surface-hover)',
                            color: '#fff',
                            border: '1px solid var(--border)',
                            borderRadius: '8px',
                            padding: '0.4rem 0.8rem',
                            fontSize: '0.85rem',
                            fontFamily: 'inherit',
                            cursor: 'pointer',
                            outline: 'none',
                          }}
                        >
                          <option value="classic">📊 التصميم الكلاسيكي (أعمدة وخطوط)</option>
                          <option value="purple">✨ التصميم البنفسجي المضيء (Purple Line)</option>
                        </select>
                      </div>
                      <div className={styles.chartLegend}>
                        <div className={styles.legendItem}>
                          <span className={styles.legendDot} style={{ backgroundColor: '#8b5cf6' }}></span>
                          <span>ميزانية الإنفاق (أعمدة)</span>
                        </div>
                        <div className={styles.legendItem}>
                          <span className={styles.legendDot} style={{ backgroundColor: '#3b82f6', height: '3px', borderRadius: '0' }}></span>
                          <span>عدد الطلبات (خط أزرق)</span>
                        </div>
                        <div className={styles.legendItem}>
                          <span className={styles.legendDot} style={{ backgroundColor: '#10b981', height: '3px', borderRadius: '0' }}></span>
                          <span>مؤشر CPA (خط أخضر)</span>
                        </div>
                      </div>
                    </div>

                    <div className={styles.svgWrapper}>
                      <svg viewBox={`0 0 ${chartWidth} ${chartHeight}`} className={styles.svg} preserveAspectRatio="none">
                        {/* Left Y-axis Grid Lines (Spend) */}
                        {Array.from({ length: 5 }).map((_, idx) => {
                          const ratio = idx / 4;
                          const y = chartHeight - paddingBottom - ratio * (chartHeight - paddingTop - paddingBottom);
                          const spendVal = Math.round(ratio * flashbackChartData.maxSpend);

                          return (
                            <g key={`spendGrid-${idx}`}>
                              <line x1={paddingLeft} y1={y} x2={chartWidth - paddingRight} y2={y} className={styles.svgGridLine} />
                              <text x={paddingLeft - 8} y={y + 4} textAnchor="end" className={styles.svgText}>
                                {spendVal}$
                              </text>
                            </g>
                          );
                        })}

                        {/* Right Y-axis Labels (Orders) */}
                        {Array.from({ length: 5 }).map((_, idx) => {
                          const ratio = idx / 4;
                          const y = chartHeight - paddingBottom - ratio * (chartHeight - paddingTop - paddingBottom);
                          const ordersVal = Math.round(ratio * flashbackChartData.maxOrders);

                          return (
                            <g key={`ordersGrid-${idx}`}>
                              <text x={chartWidth - paddingRight + 8} y={y + 4} textAnchor="start" className={styles.svgText}>
                                {ordersVal} ط
                              </text>
                            </g>
                          );
                        })}

                        {/* X Axis Hours / Days */}
                        {flashbackChartData.points.map((pt, idx) => {
                          const totalPts = flashbackChartData.points.length;
                          const step = totalPts > 14 ? Math.ceil(totalPts / 12) : 1;
                          if (totalPts > 14 && idx !== 0 && idx !== totalPts - 1 && idx % step !== 0) return null;
                          return (
                            <text key={idx} x={pt.x} y={chartHeight - 8} textAnchor="middle" className={styles.svgText}>
                              {pt.label}
                            </text>
                          );
                        })}

                        {/* Spend columns (Left axis) */}
                        {flashbackChartData.points.map((pt) => {
                          const barWidth = Math.max(8, Math.min(26, Math.floor(620 / Math.max(flashbackChartData.points.length, 1))));
                          const heightSpend = chartHeight - paddingBottom - pt.ySpend;
                          const selectedIndex = isMultiDayFb ? fbSelectedDayIdx : fbSelectedHour;
                          const isSelected = selectedIndex === pt.hour || hoveredHour === pt.hour;
                          return (
                            <rect
                              key={`barSpend-${pt.hour}`}
                              x={pt.x - barWidth / 2}
                              y={pt.ySpend}
                              width={barWidth}
                              height={Math.max(0, heightSpend)}
                              fill="#8b5cf6"
                              opacity={isSelected ? 0.9 : 0.4}
                              rx="2"
                            />
                          );
                        })}

                        {/* Orders Path (Right axis) */}
                        {flashbackChartData.points.length > 1 && (
                          <path
                            d={flashbackChartData.points.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.yOrders}`).join(' ')}
                            fill="none"
                            stroke="#3b82f6"
                            strokeWidth="2.5"
                            opacity="0.8"
                          />
                        )}

                        {/* CPA Path (Green line) */}
                        {flashbackChartData.points.length > 1 && (
                          <path
                            d={flashbackChartData.points.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.yCpa}`).join(' ')}
                            fill="none"
                            stroke="#10b981"
                            strokeWidth="3"
                            opacity="0.9"
                          />
                        )}

                        {/* Points and Hover Zones */}
                        {flashbackChartData.points.map((pt) => {
                          const selectedIndex = isMultiDayFb ? fbSelectedDayIdx : fbSelectedHour;
                          const isSelected = selectedIndex === pt.hour || hoveredHour === pt.hour;
                          const shouldShowDots = (pt.hasData && (pt.spend > 0 || pt.orders > 0)) || isSelected;
                          const hitWidth = Math.max(18, Math.min(44, Math.floor(860 / Math.max(flashbackChartData.points.length, 1))));
                          return (
                            <g key={`interactive-${pt.hour}`}>
                              {/* Tiny dots on lines */}
                              {shouldShowDots && (
                                <>
                                  <circle
                                    cx={pt.x}
                                    cy={pt.yCpa}
                                    r={isSelected ? 5 : 3}
                                    fill="#10b981"
                                    stroke={isSelected ? "#fff" : "none"}
                                    strokeWidth="1.5"
                                  />
                                  <circle
                                    cx={pt.x}
                                    cy={pt.yOrders}
                                    r={isSelected ? 5 : 3}
                                    fill="#3b82f6"
                                    stroke={isSelected ? "#fff" : "none"}
                                    strokeWidth="1.5"
                                  />
                                </>
                              )}

                              {/* Hover capture rectangles */}
                              <rect
                                x={pt.x - hitWidth / 2}
                                y={paddingTop}
                                width={hitWidth}
                                height={chartHeight - paddingTop - paddingBottom}
                                fill="transparent"
                                style={{ cursor: 'pointer' }}
                                onMouseEnter={() => setHoveredHour(pt.hour)}
                                onMouseLeave={() => setHoveredHour(null)}
                                onClick={() => isMultiDayFb ? setFbSelectedDayIdx(pt.hour) : setFbSelectedHour(pt.hour)}
                              />
                            </g>
                          );
                        })}
                      </svg>

                      {/* Floating Tooltip card */}
                      {(() => {
                        const fallbackIdx = isMultiDayFb
                          ? (fbSelectedDayIdx >= 0 ? fbSelectedDayIdx : flashbackChartData.points.length - 1)
                          : fbSelectedHour;
                        const activeIdx = hoveredHour !== null ? hoveredHour : fallbackIdx;
                        const pt = flashbackChartData.points[activeIdx];
                        if (!pt) return null;

                        return (
                          <div
                            className={styles.chartTooltip}
                            style={{
                              position: 'absolute',
                              left: `${(pt.x / chartWidth) * 100}%`,
                              top: `${(Math.min(pt.yCpa, pt.yOrders) / chartHeight) * 100}%`,
                              transform: 'translate(-50%, -105%)',
                              pointerEvents: 'none',
                              zIndex: 10
                            }}
                          >
                            <div className={styles.tooltipTime}>{pt.tooltipLabel}</div>
                            <div className={styles.tooltipRow}>
                              <span>📝 الطلبات:</span>
                              <strong>{pt.orders} طلب</strong>
                            </div>
                            <div className={styles.tooltipRow}>
                              <span>💸 الإنفاق:</span>
                              <strong style={{ color: '#f87171' }}>{formatCurrency(pt.spend)}</strong>
                            </div>
                            <div className={styles.tooltipRow}>
                              <span>🎯 تكلفة CPA:</span>
                              <strong style={{ color: '#10b981' }}>{pt.cpa === -1 ? '∞' : formatCurrency(pt.cpa)}</strong>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                ) : (
                  /* SVG Purple Line Chart Card (Purple Edition) */
                  <div className={styles.purpleContainer}>
                    <div className={styles.purpleBacklight} />

                    <div className={styles.purpleHeader}>
                      <div className={styles.purpleHeaderLeft}>
                        {/* Icon */}
                        <div className={styles.purpleIconContainer}>
                          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#a855f7" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M18 20V10"></path>
                            <path d="M12 20V4"></path>
                            <path d="M6 20V14"></path>
                          </svg>
                        </div>
                        {/* Text */}
                        <div>
                          <p className={styles.purpleHeaderTitle}>
                            {purpleMetric === 'spend' ? 'Your Total Spend (الإنفاق)' : purpleMetric === 'orders' ? 'Your Total Orders (الطلبات)' : 'Your Average CPA (التكلفة)'}
                          </p>
                          <h2 className={styles.purpleHeaderValue}>
                            {purpleMetric === 'spend'
                              ? formatCurrency(activeSnap.totalSpend)
                              : purpleMetric === 'orders'
                                ? `${activeSnap.totalOrders} طلب`
                                : activeSnap.cpa === -1 ? '∞' : formatCurrency(activeSnap.cpa)
                            }
                          </h2>
                        </div>
                      </div>

                      {/* Filters */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap', position: 'relative', zIndex: 20 }}>
                        <select
                          value={selectedDesign}
                          onChange={(e) => setSelectedDesign(e.target.value as 'classic' | 'purple')}
                          style={{
                            backgroundColor: '#0a0d11',
                            color: '#fff',
                            border: '1px solid rgba(156, 163, 175, 0.1)',
                            borderRadius: '20px',
                            padding: '0.4rem 1rem',
                            fontSize: '0.85rem',
                            fontFamily: 'inherit',
                            cursor: 'pointer',
                            outline: 'none',
                          }}
                        >
                          <option value="classic">📊 التصميم الكلاسيكي (أعمدة وخطوط)</option>
                          <option value="purple">✨ التصميم البنفسجي المضيء (Purple Line)</option>
                        </select>

                        <div className={styles.purpleFilterContainer}>
                          <button
                            onClick={() => setPurpleMetric('spend')}
                            className={`${styles.purpleFilterBtn} ${purpleMetric === 'spend' ? styles.purpleFilterBtnActive : ''}`}
                          >
                            Spend
                          </button>
                          <button
                            onClick={() => setPurpleMetric('orders')}
                            className={`${styles.purpleFilterBtn} ${purpleMetric === 'orders' ? styles.purpleFilterBtnActive : ''}`}
                          >
                            Orders
                          </button>
                          <button
                            onClick={() => setPurpleMetric('cpa')}
                            className={`${styles.purpleFilterBtn} ${purpleMetric === 'cpa' ? styles.purpleFilterBtnActive : ''}`}
                          >
                            CPA
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Chart area */}
                    <div className={styles.purpleSvgWrapper}>
                      <svg viewBox={`0 0 ${chartWidth} ${chartHeight}`} className={styles.svg} preserveAspectRatio="none">
                        <defs>
                          <linearGradient id="purpleGradient" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#a855f7" stopOpacity="0.25" />
                            <stop offset="100%" stopColor="#a855f7" stopOpacity="0" />
                          </linearGradient>
                        </defs>

                        {/* Y-axis Grid Lines */}
                        {Array.from({ length: 5 }).map((_, idx) => {
                          const ratio = idx / 4;
                          const y = chartHeight - paddingBottom - ratio * (chartHeight - paddingTop - paddingBottom);
                          let valStr = '';
                          if (purpleMetric === 'spend') {
                            const maxVal = flashbackChartData.maxSpend;
                            valStr = `${Math.round(ratio * maxVal)}$`;
                          } else if (purpleMetric === 'orders') {
                            const maxVal = flashbackChartData.maxOrders;
                            valStr = `${Math.round(ratio * maxVal)} ط`;
                          } else {
                            const maxVal = flashbackChartData.maxCpa;
                            valStr = `${Math.round(ratio * maxVal)}$`;
                          }

                          return (
                            <g key={`purpleGrid-${idx}`}>
                              <line
                                x1={paddingLeft}
                                y1={y}
                                x2={chartWidth - paddingRight}
                                y2={y}
                                stroke="rgba(255, 255, 255, 0.03)"
                                strokeWidth="1"
                                strokeDasharray="5,5"
                              />
                              <text x={paddingLeft - 8} y={y + 4} textAnchor="end" className={styles.svgText} fill="#64748b">
                                {valStr}
                              </text>
                            </g>
                          );
                        })}

                        {/* X Axis Hours / Days */}
                        {flashbackChartData.points.map((pt, idx) => {
                          const totalPts = flashbackChartData.points.length;
                          const step = totalPts > 14 ? Math.ceil(totalPts / 12) : 1;
                          if (totalPts > 14 && idx !== 0 && idx !== totalPts - 1 && idx % step !== 0) return null;
                          return (
                            <text key={idx} x={pt.x} y={chartHeight - 8} textAnchor="middle" className={styles.svgText} fill="#64748b">
                              {pt.label}
                            </text>
                          );
                        })}

                        {/* Gradient Fill under path */}
                        {fillPath && (
                          <path d={fillPath} fill="url(#purpleGradient)" />
                        )}

                        {/* Glowing Smooth Curve Line */}
                        {linePath && (
                          <path
                            d={linePath}
                            fill="none"
                            stroke="#a855f7"
                            strokeWidth="3"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            style={{ filter: 'drop-shadow(0px 0px 8px rgba(168, 85, 247, 0.5))' }}
                          />
                        )}

                        {/* Interactive Hover Zones & Point Indicators */}
                        {flashbackChartData.points.map((pt, idx) => {
                          const selectedIndex = isMultiDayFb ? fbSelectedDayIdx : fbSelectedHour;
                          const isSelected = selectedIndex === pt.hour || hoveredHour === pt.hour;
                          const ptY = purplePoints[idx]?.y;
                          const val = purpleMetric === 'spend' ? pt.spend : purpleMetric === 'orders' ? pt.orders : pt.cpa;
                          const shouldShowDot = isSelected || (pt.hasData && val > 0);
                          const hitWidth = Math.max(18, Math.min(44, Math.floor(860 / Math.max(flashbackChartData.points.length, 1))));

                          return (
                            <g key={`purpleInteractive-${pt.hour}`}>
                              {shouldShowDot && ptY !== undefined && (
                                <circle
                                  cx={pt.x}
                                  cy={ptY}
                                  r={isSelected ? 6 : 4}
                                  fill={isSelected ? '#f3e8ff' : '#13161b'}
                                  stroke="#a855f7"
                                  strokeWidth="3"
                                />
                              )}

                              <rect
                                x={pt.x - hitWidth / 2}
                                y={paddingTop}
                                width={hitWidth}
                                height={chartHeight - paddingTop - paddingBottom}
                                fill="transparent"
                                style={{ cursor: 'pointer' }}
                                onMouseEnter={() => setHoveredHour(pt.hour)}
                                onMouseLeave={() => setHoveredHour(null)}
                                onClick={() => isMultiDayFb ? setFbSelectedDayIdx(pt.hour) : setFbSelectedHour(pt.hour)}
                              />
                            </g>
                          );
                        })}
                      </svg>

                      {/* Floating Tooltip card */}
                      {(() => {
                        const fallbackIdx = isMultiDayFb
                          ? (fbSelectedDayIdx >= 0 ? fbSelectedDayIdx : flashbackChartData.points.length - 1)
                          : fbSelectedHour;
                        const activeIdx = hoveredHour !== null ? hoveredHour : fallbackIdx;
                        const pt = flashbackChartData.points[activeIdx];
                        if (!pt) return null;

                        return (
                          <div
                            className={styles.chartTooltip}
                            style={{
                              position: 'absolute',
                              left: `${(pt.x / chartWidth) * 100}%`,
                              top: `${((purplePoints[activeIdx]?.y || pt.yCpa) / chartHeight) * 100}%`,
                              transform: 'translate(-50%, -105%)',
                              pointerEvents: 'none',
                              zIndex: 100
                            }}
                          >
                            <div className={styles.tooltipTime}>{pt.tooltipLabel}</div>
                            <div className={styles.tooltipRow}>
                              <span>📝 الطلبات:</span>
                              <strong>{pt.orders} طلب</strong>
                            </div>
                            <div className={styles.tooltipRow}>
                              <span>💸 الإنفاق:</span>
                              <strong style={{ color: '#f87171' }}>{formatCurrency(pt.spend)}</strong>
                            </div>
                            <div className={styles.tooltipRow}>
                              <span>🎯 تكلفة CPA:</span>
                              <strong style={{ color: '#10b981' }}>{pt.cpa === -1 ? '∞' : formatCurrency(pt.cpa)}</strong>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                )}
              </div>

              {/* Product Breakdown Table */}
              <div className={styles.tableCard}>
                <div className={styles.tableHeader}>
                  <span className={styles.tableTitle}>
                    📦 أداء الأصناف التاريخي — {isMultiDayFb
                      ? (fbSelectedDayIdx >= 0 && dailySeries[fbSelectedDayIdx]
                        ? `يوم ${dailySeries[fbSelectedDayIdx].day}`
                        : `إجمالي الفترة (${getFbDateRangeLabel()})`)
                      : (activeSnap?.hasData && activeSnap.archiveTime
                        ? `وقت الأرشفة ${activeSnap.archiveTime}`
                        : `الساعة ${String(fbSelectedHour).padStart(2, '0')}:00 (بلا أرشفة)`)}
                  </span>
                  <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                    * مطابق لبطاقات الساعة المحددة ({activeSnap.totalOrders} طلب | {formatCurrency(activeSnap.totalSpend)})
                  </span>
                </div>
                <div className={styles.tableContainer}>
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th>الصنف</th>
                        <th>الإنفاق</th>
                        <th>الطلبات الصالحة</th>
                        <th>تكلفة الاستحواذ (CPA)</th>
                        <th>التكلفة المستهدفة (Target)</th>
                        <th>تحليل حالة الأداء والقرارات السريعة</th>
                      </tr>
                    </thead>
                    <tbody>
                      {flashbackProductIds.map(prodId => {
                        const matchingRows = activeSnap.products.filter(p => p.productId === prodId);
                        const pName = matchingRows[0]?.productName || 'صنف غير معروف';
                        const spend = matchingRows.reduce((s, r) => s + (r.totalSpend || 0), 0);
                        // Orders for the same product across multiple ad accounts represent the same product's valid orders (avoid double counting)
                        const orders = matchingRows.reduce((max, r) => Math.max(max, r.validOrdersCount || 0), 0);
                        const cpa = orders > 0 ? spend / orders : (spend > 0 ? -1 : 0);
                        const target = fbTargetCpas[prodId] || 0;

                        let decision = { text: 'لا يوجد صرف أو طلبات', status: 'normal' };
                        if (spend > 0) {
                          if (orders === 0) {
                            if (spend > 20) {
                              decision = { text: '🔴 خطر! صرف إعلاني مستمر بدون أي طلبات.', status: 'bad' };
                            } else {
                              decision = { text: '🟡 صرف إعلاني منخفض وبلا طلبات بعد. يرجى المراقبة.', status: 'warning' };
                            }
                          } else {
                            if (target > 0) {
                              if (cpa <= target * 0.7) {
                                decision = { text: '🟢 ممتاز! التكلفة أقل بكثير من المستهدفة. زد الصرف.', status: 'good' };
                              } else if (cpa > target) {
                                decision = { text: '🔴 خسارة! التكلفة تجاوزت الحد الأقصى المستهدف. أوقف الحملة.', status: 'bad' };
                              } else {
                                decision = { text: '🟡 أداء مقبول ولكن قريب من الحد الحرج. راقب بعناية.', status: 'warning' };
                              }
                            } else {
                              decision = { text: '⚪ حملة نشطة. حدد التكلفة المستهدفة لتحليل أفضل.', status: 'normal' };
                            }
                          }
                        }

                        return (
                          <tr key={prodId}>
                            <td className={styles.productName}>{pName}</td>
                            <td style={{ color: spend > 0 ? '#f87171' : 'var(--text-muted)' }}>{formatCurrency(spend)}</td>
                            <td style={{ fontWeight: 'bold' }}>{orders}</td>
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                {cpa > 0 ? (
                                  <span className={`${styles.cpaBadge} ${target > 0 ? (cpa <= target ? styles.cpaGood : styles.cpaBad) : styles.cpaGood
                                    }`}>
                                    {formatCurrency(cpa)}
                                  </span>
                                ) : spend > 0 ? (
                                  <span className={`${styles.cpaBadge} ${styles.cpaBad}`}>∞ (بلا طلبات)</span>
                                ) : (
                                  <span style={{ color: 'var(--text-muted)' }}>0.00$</span>
                                )}
                              </div>
                            </td>
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                                <input
                                  type="number"
                                  value={target || ''}
                                  onChange={(e) => saveTargetCpa(prodId, parseFloat(e.target.value) || 0)}
                                  placeholder="0.00"
                                  style={{
                                    width: '60px',
                                    padding: '0.25rem',
                                    border: '1px solid var(--border)',
                                    background: 'var(--surface-hover)',
                                    color: '#fff',
                                    borderRadius: '4px',
                                    textAlign: 'center',
                                    fontSize: '0.85rem'
                                  }}
                                />
                                <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>$</span>
                              </div>
                            </td>
                            <td className={
                              decision.status === 'good' ? styles.metricPrimary :
                                decision.status === 'bad' ? styles.metricWarning :
                                  styles.recText
                            }>
                              {decision.text}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr style={{ background: 'rgba(139, 92, 246, 0.08)', fontWeight: 'bold', borderTop: '2px solid var(--border)' }}>
                        <td style={{ color: '#c4b5fd' }}>
                          الإجمالي ({isMultiDayFb
                            ? (fbSelectedDayIdx >= 0 && dailySeries[fbSelectedDayIdx]
                              ? `يوم ${dailySeries[fbSelectedDayIdx].day}`
                              : `${dailySeries.length} يوم`)
                            : (activeSnap?.hasData && activeSnap.archiveTime
                              ? `أرشفة ${activeSnap.archiveTime}`
                              : `${String(fbSelectedHour).padStart(2, '0')}:00`)})
                        </td>
                        <td style={{ color: '#f87171' }}>{formatCurrency(activeSnap.totalSpend)}</td>
                        <td style={{ color: '#3b82f6' }}>{activeSnap.totalOrders} طلب</td>
                        <td>
                          <span className={`${styles.cpaBadge} ${styles.cpaGood}`}>
                            {activeSnap.cpa === -1 ? '∞' : formatCurrency(activeSnap.cpa)}
                          </span>
                        </td>
                        <td colSpan={2} style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                          مطابق 100% لبطاقات ومخطط الساعة المحددة
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ========================================================= */}
      {/* 📂 Tab 3: Archived Reports View */}
      {/* ========================================================= */}
      {activeTab === 'archive' && (
        <div className={styles.contentWrapper}>
          {/* Breadcrumb */}
          {archiveView !== 'months' && (
            <div className={styles.breadcrumb}>
              <span className={styles.crumbLink} onClick={() => { setSelectedMonth(null); setSelectedDay(null); setArchiveView('months'); }}>الأرشيف (جميع الأشهر)</span>
              {selectedMonth && (
                <>
                  <span> / </span>
                  <span
                    className={archiveView === 'reports' ? styles.crumbLink : ''}
                    onClick={() => { setSelectedDay(null); setArchiveView('days'); }}
                  >
                    شهر {selectedMonth}
                  </span>
                </>
              )}
              {selectedDay && (
                <>
                  <span> / </span>
                  <span>يوم {selectedDay.split('-').pop()}</span>
                </>
              )}
            </div>
          )}

          {archiveLoading ? (
            <div className={styles.statusOverlay}>
              <div className={styles.spinner}></div>
              <p>جاري تحميل أرشيف التقارير...</p>
            </div>
          ) : archiveReports.length === 0 ? (
            <div className={styles.emptyState}>
              <div className={styles.emptyIcon}>📁</div>
              <p>الأرشيف فارغ حالياً. قم بأخذ لقطات وحفظها لتظهر هنا.</p>
            </div>
          ) : (
            <>
              {/* View: Months */}
              {archiveView === 'months' && (
                <div className={styles.foldersGrid}>
                  {months.map(month => {
                    const count = archiveReports.filter(r => r.month === month).length;
                    return (
                      <div key={month} className={styles.folderCard} onClick={() => { setSelectedMonth(month); setArchiveView('days'); }}>
                        <div className={styles.folderIcon}>📁</div>
                        <div className={styles.folderName}>{month}</div>
                        <div className={styles.folderCount}>{count} تقرير</div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* View: Days */}
              {archiveView === 'days' && (
                <div className={styles.foldersGrid}>
                  {daysInMonth.map(day => {
                    const count = archiveReports.filter(r => r.day === day).length;
                    const dayNumber = day.split('-').pop();
                    return (
                      <div key={day} className={styles.folderCard} onClick={() => { setSelectedDay(day); setArchiveView('reports'); }}>
                        <div className={styles.folderIcon}>📄</div>
                        <div className={styles.folderName}>يوم {dayNumber}</div>
                        <div className={styles.folderCount}>{count} تقرير</div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* View: Reports list */}
              {archiveView === 'reports' && (
                <div className={styles.reportsList}>
                  {reportsInDay.map(report => (
                    <div key={report.id} className={styles.reportItem}>
                      <div className={styles.reportHeader}>
                        <div className={styles.reportTime}>
                          🕒 {formatTimestamp(report.timestamp)}
                        </div>
                        <div className={styles.reportMeta} style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                          <span>عدد المنتجات: {report.data ? report.data.length : 0}</span>
                          <button
                            onClick={() => handleDeleteReport(report.id)}
                            style={{
                              background: 'rgba(239, 68, 68, 0.1)',
                              border: '1px solid rgba(239, 68, 68, 0.2)',
                              color: '#ef4444',
                              cursor: 'pointer',
                              fontSize: '0.85rem',
                              padding: '0.25rem 0.6rem',
                              borderRadius: '6px',
                              fontFamily: 'inherit',
                              fontWeight: 'bold',
                              transition: 'all 0.2s',
                            }}
                            title="حذف التقرير"
                          >
                            🗑️ حذف
                          </button>
                        </div>
                      </div>
                      <pre className={styles.summaryPre}>
                        {report.summaryText || 'لا يوجد ملخص نصي متوفر'}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ========================================================= */}
      {/* ⚙️ Settings Modal */}
      {/* ========================================================= */}
      {isSettingsOpen && (
        <div className={styles.modalOverlay} onClick={() => setIsSettingsOpen(false)}>
          <div className={styles.modal} onClick={(e) => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <div className={styles.modalTitle}>🤖 إعدادات الأرشفة والجدولة الآلية</div>
              <button className={styles.closeBtn} onClick={() => setIsSettingsOpen(false)}>&times;</button>
            </div>

            {isSettingsLoading ? (
              <div style={{ textAlign: 'center', padding: '2rem' }}>جاري التحميل...</div>
            ) : (
              <form onSubmit={handleSaveSettings}>
                <div className={styles.toggleContainer}>
                  <div className={styles.toggleLabel}>
                    <span className={styles.toggleTitle}>تفعيل الأرشفة التلقائية</span>
                    <span className={styles.toggleDesc}>عند التفعيل، سيقوم النظام بحفظ تقرير أداء CPO دورياً في الأرشيف.</span>
                  </div>
                  <label className={styles.switch}>
                    <input
                      type="checkbox"
                      checked={alertActive}
                      onChange={(e) => setAlertActive(e.target.checked)}
                    />
                    <span className={styles.slider}></span>
                  </label>
                </div>

                {savedAlertActive && (
                  <div className={styles.modalCountdownBox}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span className={styles.countdownDot} />
                      <span style={{ fontSize: '0.88rem', color: '#a7f3d0', fontWeight: 600 }}>
                        {isAutoArchiving ? '⏳ جاري الأرشفة التلقائية...' : 'الوقت المتبقي للأرشفة القادمة:'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px' }}>
                      <span className={styles.countdownTime} dir="ltr" style={{ fontSize: '1.05rem' }}>
                        {remainingMs !== null ? formatCountdown(remainingMs) : '--:--:--'}
                      </span>
                      {lastAutoArchiveAt && (
                        <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                          آخر أرشفة: {new Date(lastAutoArchiveAt).toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                <div className={styles.formGroup}>
                  <label className={styles.label}>معدل التحديث والجدولة (بالدقائق):</label>
                  <input
                    type="number"
                    className={styles.input}
                    value={alertInterval}
                    onChange={(e) => setAlertInterval(Number(e.target.value))}
                    min="1"
                    max="1440"
                    required
                  />
                  <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)', fontWeight: 'bold', marginTop: '0.25rem' }}>
                    * يمكنك تحديد أي مدة بدءاً من 1 دقيقة (يُنصح بـ 15–60 دقيقة لتقليل الضغط على ميتا).
                  </span>
                </div>

                <div className={styles.actions}>
                  <button
                    type="button"
                    className={styles.btnSave}
                    style={{ background: 'linear-gradient(135deg, #eab308 0%, #ca8a04 100%)', boxShadow: '0 4px 12px rgba(234, 179, 8, 0.3)', marginLeft: 'auto' }}
                    onClick={seedDemoData}
                    disabled={isSeeding}
                  >
                    {isSeeding ? '⏳ جاري التوليد...' : '⚡ توليد بيانات تجريبية (14 يوماً)'}
                  </button>
                  <button type="button" className={styles.btnCancel} onClick={() => setIsSettingsOpen(false)} disabled={isSettingsSaving || isSeeding}>
                    إلغاء
                  </button>
                  <button type="submit" className={styles.btnSave} disabled={isSettingsSaving || isSeeding}>
                    {isSettingsSaving ? 'جاري الحفظ...' : '💾 حفظ الإعدادات'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// Helpers
function buildProfile(dayReports: any[]): HourSnap[] {
  const sorted = [...dayReports].sort((a, b) => {
    const tA = a.timestamp?.toDate ? a.timestamp.toDate().getTime() : new Date(a.timestamp).getTime();
    const tB = b.timestamp?.toDate ? b.timestamp.toDate().getTime() : new Date(b.timestamp).getTime();
    return tA - tB;
  });

  return Array.from({ length: 24 }, (_, hour) => {
    // Only bind snapshots actually archived in this exact hour (never carry forward onto future/unarchived hours)
    let bestReport: any = null;
    for (const r of sorted) {
      const rDate = r.timestamp?.toDate ? r.timestamp.toDate() : new Date(r.timestamp);
      if (rDate.getHours() === hour) {
        bestReport = r; // Sorted ascending, so later archives within the same hour win
      }
    }

    if (bestReport) {
      const rDate = bestReport.timestamp?.toDate ? bestReport.timestamp.toDate() : new Date(bestReport.timestamp);
      const archiveTime = `${String(rDate.getHours()).padStart(2, '0')}:${String(rDate.getMinutes()).padStart(2, '0')}`;
      const rawProducts = bestReport.data || [];
      const groupedMap: Record<string, any> = {};

      rawProducts.forEach((row: any) => {
        const code = (row.trackingCode || '').trim().toLowerCase();
        const account = (row.accountName || '').trim();
        if (!code) return;

        const key = `${code}::${account}`;
        if (!groupedMap[key]) {
          groupedMap[key] = {
            productId: row.productId || row.trackingCode,
            productName: row.productName,
            accountName: row.accountName,
            trackingCode: row.trackingCode,
            matchedCampaigns: row.matchedCampaigns || 0,
            messages: row.messages || 0,
            totalSpend: row.totalSpend || 0,
            validOrdersCount: row.validOrdersCount || 0,
            deliveredOrdersCount: row.deliveredOrdersCount || 0,
          };
        } else {
          const currentName = groupedMap[key].productName;
          if (row.productName && !currentName.includes(row.productName)) {
            groupedMap[key].productName = currentName + " + " + row.productName;
          }
          groupedMap[key].totalSpend = Math.max(groupedMap[key].totalSpend, row.totalSpend || 0);
          groupedMap[key].validOrdersCount += row.validOrdersCount || 0;
          groupedMap[key].deliveredOrdersCount += (row.deliveredOrdersCount || 0);
        }
      });

      const products = Object.values(groupedMap).map((row: any) => {
        row.cpa = row.validOrdersCount > 0 ? row.totalSpend / row.validOrdersCount : (row.totalSpend > 0 ? -1 : 0);
        row.netCpo = row.deliveredOrdersCount > 0 ? row.totalSpend / row.deliveredOrdersCount : (row.totalSpend > 0 ? -1 : 0);
        return row;
      });

      const totalSpend = products.reduce((sum: number, r: any) => sum + (r.totalSpend || 0), 0);
      // Deduplicate valid orders per trackingCode across multiple ad accounts so totals match product breakdown exactly
      const ordersByCode = new Map<string, number>();
      products.forEach((r: any) => {
        const codeKey = (r.trackingCode || r.productId || '').trim().toLowerCase();
        const prev = ordersByCode.get(codeKey) || 0;
        ordersByCode.set(codeKey, Math.max(prev, r.validOrdersCount || 0));
      });
      const totalOrders = Array.from(ordersByCode.values()).reduce((sum, n) => sum + n, 0);
      const cpa = totalOrders > 0 ? totalSpend / totalOrders : (totalSpend > 0 ? -1 : 0);
      return {
        hour,
        hasData: true,
        totalSpend,
        totalOrders,
        cpa,
        products,
        timestamp: bestReport.timestamp,
        archiveTime
      };
    } else {
      return {
        hour,
        hasData: false,
        totalSpend: 0,
        totalOrders: 0,
        cpa: 0,
        products: [],
        timestamp: null
      };
    }
  });
}

function buildDailySeries(reports: any[]): DaySnap[] {
  const byDay = new Map<string, any[]>();
  reports.forEach(r => {
    const dayKey = r.day || (r.timestamp?.toDate ? toLocalDateStr(r.timestamp.toDate()) : '');
    if (!dayKey) return;
    if (!byDay.has(dayKey)) byDay.set(dayKey, []);
    byDay.get(dayKey)!.push(r);
  });

  const sortedDays = Array.from(byDay.keys()).sort();

  return sortedDays.map(dayKey => {
    const dayReports = byDay.get(dayKey)!;
    // Pick the latest archived snapshot for that day (cumulative end-of-day snapshot)
    const sorted = [...dayReports].sort((a, b) => {
      const tA = a.timestamp?.toDate ? a.timestamp.toDate().getTime() : new Date(a.timestamp || 0).getTime();
      const tB = b.timestamp?.toDate ? b.timestamp.toDate().getTime() : new Date(b.timestamp || 0).getTime();
      return tA - tB;
    });
    const bestReport = sorted[sorted.length - 1];
    const rDate = bestReport.timestamp?.toDate ? bestReport.timestamp.toDate() : new Date(bestReport.timestamp);
    const archiveTime = !isNaN(rDate.getTime())
      ? `${String(rDate.getHours()).padStart(2, '0')}:${String(rDate.getMinutes()).padStart(2, '0')}`
      : undefined;

    const rawProducts = bestReport.data || [];
    const groupedMap: Record<string, any> = {};

    rawProducts.forEach((row: any) => {
      const code = (row.trackingCode || '').trim().toLowerCase();
      const account = (row.accountName || '').trim();
      if (!code) return;

      const key = `${code}::${account}`;
      if (!groupedMap[key]) {
        groupedMap[key] = {
          productId: row.productId || row.trackingCode,
          productName: row.productName,
          accountName: row.accountName,
          trackingCode: row.trackingCode,
          matchedCampaigns: row.matchedCampaigns || 0,
          messages: row.messages || 0,
          totalSpend: row.totalSpend || 0,
          validOrdersCount: row.validOrdersCount || 0,
          deliveredOrdersCount: row.deliveredOrdersCount || 0,
        };
      } else {
        const currentName = groupedMap[key].productName;
        if (row.productName && !currentName.includes(row.productName)) {
          groupedMap[key].productName = currentName + ' + ' + row.productName;
        }
        groupedMap[key].totalSpend = Math.max(groupedMap[key].totalSpend, row.totalSpend || 0);
        groupedMap[key].validOrdersCount += row.validOrdersCount || 0;
        groupedMap[key].deliveredOrdersCount += row.deliveredOrdersCount || 0;
      }
    });

    const products = Object.values(groupedMap).map((row: any) => {
      row.cpa = row.validOrdersCount > 0 ? row.totalSpend / row.validOrdersCount : (row.totalSpend > 0 ? -1 : 0);
      row.netCpo = row.deliveredOrdersCount > 0 ? row.totalSpend / row.deliveredOrdersCount : (row.totalSpend > 0 ? -1 : 0);
      return row;
    });

    const totalSpend = products.reduce((sum: number, r: any) => sum + (r.totalSpend || 0), 0);
    const ordersByCode = new Map<string, number>();
    products.forEach((r: any) => {
      const codeKey = (r.trackingCode || r.productId || '').trim().toLowerCase();
      const prev = ordersByCode.get(codeKey) || 0;
      ordersByCode.set(codeKey, Math.max(prev, r.validOrdersCount || 0));
    });
    const totalOrders = Array.from(ordersByCode.values()).reduce((sum, n) => sum + n, 0);
    const cpa = totalOrders > 0 ? totalSpend / totalOrders : (totalSpend > 0 ? -1 : 0);

    const parts = dayKey.split('-');
    const label = parts.length === 3 ? `${parts[2]}/${parts[1]}` : dayKey;

    return {
      day: dayKey,
      label,
      hasData: true,
      totalSpend,
      totalOrders,
      cpa,
      products,
      timestamp: bestReport.timestamp,
      archiveTime
    };
  });
}

function aggregateDailySnaps(days: DaySnap[]): DaySnap {
  if (days.length === 0) {
    return {
      day: '',
      label: 'الكل',
      hasData: false,
      totalSpend: 0,
      totalOrders: 0,
      cpa: 0,
      products: [],
      timestamp: null
    };
  }

  let totalSpend = 0;
  let totalOrders = 0;
  const prodMap = new Map<string, ReportRow>();

  days.forEach(d => {
    totalSpend += d.totalSpend;
    totalOrders += d.totalOrders;

    // Within each day, deduplicate orders per productId across ad accounts before summing across days
    const dayProdAgg = new Map<string, { productName: string; accountName: string; trackingCode: string; spend: number; validOrders: number; deliveredOrders: number }>();
    d.products.forEach(p => {
      const pid = p.productId || p.trackingCode;
      const existing = dayProdAgg.get(pid);
      if (!existing) {
        dayProdAgg.set(pid, {
          productName: p.productName,
          accountName: p.accountName,
          trackingCode: p.trackingCode,
          spend: p.totalSpend || 0,
          validOrders: p.validOrdersCount || 0,
          deliveredOrders: p.deliveredOrdersCount || 0
        });
      } else {
        existing.spend += p.totalSpend || 0;
        existing.validOrders = Math.max(existing.validOrders, p.validOrdersCount || 0);
        existing.deliveredOrders = Math.max(existing.deliveredOrders, p.deliveredOrdersCount || 0);
      }
    });

    dayProdAgg.forEach((val, pid) => {
      const cur = prodMap.get(pid);
      if (!cur) {
        prodMap.set(pid, {
          productId: pid,
          productName: val.productName,
          accountName: val.accountName,
          trackingCode: val.trackingCode,
          totalSpend: val.spend,
          validOrdersCount: val.validOrders,
          deliveredOrdersCount: val.deliveredOrders,
          cpa: 0,
          netCpo: 0
        });
      } else {
        cur.totalSpend += val.spend;
        cur.validOrdersCount += val.validOrders;
        cur.deliveredOrdersCount = (cur.deliveredOrdersCount || 0) + val.deliveredOrders;
      }
    });
  });

  const products = Array.from(prodMap.values()).map(p => ({
    ...p,
    cpa: p.validOrdersCount > 0 ? p.totalSpend / p.validOrdersCount : (p.totalSpend > 0 ? -1 : 0),
    netCpo: (p.deliveredOrdersCount || 0) > 0 ? p.totalSpend / (p.deliveredOrdersCount || 1) : (p.totalSpend > 0 ? -1 : 0)
  }));

  const cpa = totalOrders > 0 ? totalSpend / totalOrders : (totalSpend > 0 ? -1 : 0);

  return {
    day: `${days[0].day} → ${days[days.length - 1].day}`,
    label: 'الكل',
    hasData: true,
    totalSpend,
    totalOrders,
    cpa,
    products,
    timestamp: days[days.length - 1].timestamp
  };
}
