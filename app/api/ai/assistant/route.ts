import { NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { adminDb } from '../../../../lib/firebaseAdmin';
import { Timestamp } from 'firebase-admin/firestore';

// Default tenant with active production data
const FALLBACK_UID = 'guAXkcygceeBkpwtFdf1n8O3dRX2';
const IRAQ_OFFSET_MS = 3 * 60 * 60 * 1000; // Asia/Baghdad UTC+3

const SMART_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-flash-latest'
];

const ARABIC_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

function getDb() {
  return adminDb;
}

function toEnglishDigits(str: string): string {
  return str
    .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d).toString())
    .replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d).toString());
}

function normalizeArabic(str: string): string {
  return toEnglishDigits(str)
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F]/g, '')
    .trim();
}

function formatYMD(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatDMY(ymd: string): string {
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y}`;
}

function getIraqDateInfo(offsetDays: number = 0) {
  const ms = Date.now() + IRAQ_OFFSET_MS + offsetDays * 24 * 60 * 60 * 1000;
  const dt = new Date(ms);
  const year = dt.getUTCFullYear();
  const month = dt.getUTCMonth() + 1;
  const day = dt.getUTCDate();
  const weekday = ARABIC_DAYS[dt.getUTCDay()];
  const ymd = formatYMD(year, month, day);
  return { year, month, day, weekday, ymd, dmy: formatDMY(ymd) };
}

function makeIraqRange(startYmd: string, endYmd: string, label: string) {
  return {
    startDate: new Date(`${startYmd}T00:00:00.000+03:00`),
    endDate: new Date(`${endYmd}T23:59:59.999+03:00`),
    startYmd,
    endYmd,
    label
  };
}

// Parse exact date range in Iraq Time (UTC+3) from Iraqi Arabic or AI-extracted dates
function parseIraqDateRange(
  rawMsg: string,
  intentStartYmd?: string,
  intentEndYmd?: string,
  timeframe?: string
) {
  const norm = normalizeArabic(rawMsg);
  const today = getIraqDateInfo(0);
  const yesterday = getIraqDateInfo(-1);
  const twoDaysAgo = getIraqDateInfo(-2);

  // 1. Explicit full date in user message: DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = norm.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmyMatch) {
    const ymd = formatYMD(Number(dmyMatch[3]), Number(dmyMatch[2]), Number(dmyMatch[1]));
    return makeIraqRange(ymd, ymd, `يوم ${formatDMY(ymd)}`);
  }

  // 2. Explicit YYYY-MM-DD in user message
  const ymdMatch = norm.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (ymdMatch) {
    const ymd = formatYMD(Number(ymdMatch[1]), Number(ymdMatch[2]), Number(ymdMatch[3]));
    return makeIraqRange(ymd, ymd, `يوم ${formatDMY(ymd)}`);
  }

  // 3. Short date DD/MM (assumes current Iraq year)
  const dmMatch = norm.match(/(?:يوم|تاريخ|بتاريخ)?\s*(\d{1,2})[\/\-](\d{1,2})(?![\/\-]\d)/);
  if (dmMatch) {
    const day = Number(dmMatch[1]);
    const month = Number(dmMatch[2]);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      const ymd = formatYMD(today.year, month, day);
      return makeIraqRange(ymd, ymd, `يوم ${formatDMY(ymd)}`);
    }
  }

  // 4. Iraqi dialect explicit keywords (high priority, never miss "البارحه" or "اول البارحه")
  if (
    norm.includes('اول البارحه') ||
    norm.includes('اولت البارحه') ||
    norm.includes('اول امس') ||
    norm.includes('قبل يومين') ||
    timeframe === 'day_before_yesterday'
  ) {
    return makeIraqRange(
      twoDaysAgo.ymd,
      twoDaysAgo.ymd,
      `أول البارحة (${twoDaysAgo.weekday} ${twoDaysAgo.dmy})`
    );
  }

  if (
    norm.includes('البارحه') ||
    norm.includes('بارحه') ||
    norm.includes('امس') ||
    timeframe === 'yesterday'
  ) {
    return makeIraqRange(
      yesterday.ymd,
      yesterday.ymd,
      `البارحة (${yesterday.weekday} ${yesterday.dmy})`
    );
  }

  // "قبل X ايام" or "اخر X ايام"
  const lastDaysMatch = norm.match(/(?:اخر|خلال|قبل)\s*(\d{1,2})\s*(?:يوم|ايام)/);
  if (lastDaysMatch) {
    const n = Math.min(90, Math.max(1, Number(lastDaysMatch[1])));
    const start = getIraqDateInfo(-(n - 1));
    return makeIraqRange(start.ymd, today.ymd, `آخر ${n} أيام (${start.dmy} إلى ${today.dmy})`);
  }

  if (
    norm.includes('الاسبوع الفات') ||
    norm.includes('الاسبوع الماضي') ||
    norm.includes('اسبوع الفات') ||
    timeframe === 'last_week'
  ) {
    const start = getIraqDateInfo(-13);
    const end = getIraqDateInfo(-7);
    return makeIraqRange(start.ymd, end.ymd, `الأسبوع الماضي (${start.dmy} إلى ${end.dmy})`);
  }

  if (
    norm.includes('هذا الاسبوع') ||
    norm.includes('هالاسبوع') ||
    norm.includes('هذالاسبوع') ||
    norm.includes('اخر اسبوع') ||
    timeframe === 'this_week'
  ) {
    const start = getIraqDateInfo(-6);
    return makeIraqRange(start.ymd, today.ymd, `آخر 7 أيام (${start.dmy} إلى ${today.dmy})`);
  }

  if (
    norm.includes('الشهر الفات') ||
    norm.includes('الشهر الماضي') ||
    norm.includes('شهر الفات') ||
    timeframe === 'last_month'
  ) {
    const prevMonthYear = today.month === 1 ? today.year - 1 : today.year;
    const prevMonth = today.month === 1 ? 12 : today.month - 1;
    const lastDay = new Date(Date.UTC(prevMonthYear, prevMonth, 0)).getUTCDate();
    const startYmd = formatYMD(prevMonthYear, prevMonth, 1);
    const endYmd = formatYMD(prevMonthYear, prevMonth, lastDay);
    return makeIraqRange(startYmd, endYmd, `الشهر الماضي (${String(prevMonth).padStart(2, '0')}/${prevMonthYear})`);
  }

  if (
    norm.includes('هذا الشهر') ||
    norm.includes('هالشهر') ||
    norm.includes('الشهر الحالي') ||
    timeframe === 'this_month'
  ) {
    const startYmd = formatYMD(today.year, today.month, 1);
    return makeIraqRange(startYmd, today.ymd, `هذا الشهر (${String(today.month).padStart(2, '0')}/${today.year})`);
  }

  if (
    norm.includes('كل الاوقات') ||
    norm.includes('كل الطلبات') ||
    norm.includes('الاجمالي الكلي') ||
    norm.includes('من البدايه') ||
    timeframe === 'all'
  ) {
    return {
      startDate: null as Date | null,
      endDate: null as Date | null,
      startYmd: '',
      endYmd: '',
      label: 'كل الأوقات'
    };
  }

  // 5. Trust AI-extracted YYYY-MM-DD range (handles "يوم الثلاثاء الفات", "من يوم 1 ليوم 3", etc.)
  const isoPattern = /^\d{4}-\d{2}-\d{2}$/;
  if (intentStartYmd && isoPattern.test(intentStartYmd)) {
    const endYmd = intentEndYmd && isoPattern.test(intentEndYmd) ? intentEndYmd : intentStartYmd;
    const label =
      intentStartYmd === endYmd
        ? `يوم ${formatDMY(intentStartYmd)}`
        : `من ${formatDMY(intentStartYmd)} إلى ${formatDMY(endYmd)}`;
    return makeIraqRange(intentStartYmd, endYmd, label);
  }

  // 6. Default: Today in Iraq Time
  return makeIraqRange(today.ymd, today.ymd, `اليوم (${today.weekday} ${today.dmy})`);
}

// Match exact status logic of app/orders/list/page.tsx
function getStatusKey(order: any): string {
  const status = String(order.status || 'pending').toLowerCase();
  if (status === 'delivered') {
    return order.is_settled === true ? 'delivered_settled' : 'delivered';
  }
  if (status === 'partial') {
    return order.is_settled === true ? 'partial_settled' : 'partial';
  }
  if (status === 'returned') {
    return 'returned_agent';
  }
  return status;
}

// 1. Search Orders (by phone, shipment number, ID, customer name, governorate, region)
async function searchOrders(targetUid: string, query: string) {
  const db = getDb();
  if (!db) return [];

  const rawQ = toEnglishDigits(query).trim();
  const cleanQ = normalizeArabic(rawQ);
  const digitsOnly = rawQ.replace(/\D/g, '');
  const ordersRef = db.collection('users').doc(targetUid).collection('orders');

  // Exact order document ID match
  if (digitsOnly.length >= 4 && digitsOnly.length <= 8) {
    const docSnap = await ordersRef.doc(digitsOnly).get();
    if (docSnap.exists) {
      return [formatOrderSummary(docSnap.id, docSnap.data())];
    }
  }

  // Exact phone match (handle +964 / 07)
  if (digitsOnly.length >= 10) {
    let phone = digitsOnly;
    if (phone.startsWith('00964')) phone = '0' + phone.slice(5);
    else if (phone.startsWith('964')) phone = '0' + phone.slice(3);
    else if (phone.startsWith('7') && phone.length === 10) phone = '0' + phone;

    const snapPhone = await ordersRef.where('customerPhone', '==', phone).limit(8).get();
    if (!snapPhone.empty) {
      return snapPhone.docs.map(d => formatOrderSummary(d.id, d.data()));
    }
  }

  // Exact shipment number match
  if (digitsOnly.length >= 4) {
    const snapShip = await ordersRef.where('shipmentNumber', '==', digitsOnly).limit(8).get();
    if (!snapShip.empty) {
      return snapShip.docs.map(d => formatOrderSummary(d.id, d.data()));
    }
  }

  // Scan recent 600 orders in memory with Arabic normalization
  const recentSnap = await ordersRef.orderBy('date', 'desc').limit(600).get();
  const matches: any[] = [];

  for (const doc of recentSnap.docs) {
    const d = doc.data();
    const haystack = normalizeArabic(
      `${doc.id} ${d.customerName || ''} ${d.customerPhone || ''} ${d.customerPhone2 || ''} ${d.governorate || ''} ${d.region || ''} ${d.shipmentNumber || ''} ${d.shipmentId || ''} ${d.notes || ''}`
    );
    if (haystack.includes(cleanQ) || (digitsOnly.length >= 5 && haystack.includes(digitsOnly))) {
      matches.push(formatOrderSummary(doc.id, d));
      if (matches.length >= 8) break;
    }
  }

  return matches;
}

function formatOrderSummary(id: string, d: any) {
  let dateStr = '';
  if (d?.date?.toDate) {
    const iraqMs = d.date.toDate().getTime() + IRAQ_OFFSET_MS;
    const dt = new Date(iraqMs);
    dateStr = `${String(dt.getUTCDate()).padStart(2, '0')}/${String(dt.getUTCMonth() + 1).padStart(2, '0')}/${dt.getUTCFullYear()} ${String(dt.getUTCHours()).padStart(2, '0')}:${String(dt.getUTCMinutes()).padStart(2, '0')}`;
  }
  const items = Array.isArray(d?.items)
    ? d.items.map((it: any) => `${it.name || it.productName || 'صنف'} (العدد: ${it.quantity || 1})`)
    : [];

  return {
    orderId: id,
    shipmentNumber: d?.shipmentNumber || '',
    dateIraq: dateStr,
    status: getStatusKey(d),
    customerName: d?.customerName || '',
    customerPhone: d?.customerPhone || '',
    governorate: d?.governorate || '',
    region: d?.region || '',
    totalAmount: Number(d?.totalAmount || d?.price || 0),
    shippingCompany: d?.shippingCompany || '',
    bookingEmployee: d?.bookingEmployeeName || '',
    entryEmployee: d?.employeeName || '',
    items,
    notes: d?.notes || ''
  };
}

// 2. Exact Sales & Orders Statistics (Matches Orders List Page 100%)
async function getSalesStats(
  targetUid: string,
  dateRange: ReturnType<typeof parseIraqDateRange>,
  filters?: { employee?: string; governorate?: string; shippingCompany?: string; product?: string }
) {
  const db = getDb();
  if (!db) return null;

  const ordersRef = db.collection('users').doc(targetUid).collection('orders');
  let snap: FirebaseFirestore.QuerySnapshot;

  if (dateRange.startDate && dateRange.endDate) {
    snap = await ordersRef
      .where('date', '>=', Timestamp.fromDate(dateRange.startDate))
      .where('date', '<=', Timestamp.fromDate(dateRange.endDate))
      .get();
  } else {
    snap = await ordersRef.orderBy('date', 'desc').limit(5000).get();
  }

  const empFilter = filters?.employee ? normalizeArabic(filters.employee) : '';
  const govFilter = filters?.governorate ? normalizeArabic(filters.governorate) : '';
  const compFilter = filters?.shippingCompany ? normalizeArabic(filters.shippingCompany) : '';
  const prodFilter = filters?.product ? normalizeArabic(filters.product) : '';

  let totalOrders = 0;
  let archivedOrders = 0;
  let totalItemsQty = 0;
  let totalRevenue = 0;

  let deliveredCount = 0;
  let deliveredAmount = 0;
  let deliveredQty = 0;

  let returnedCount = 0;
  let returnedAmount = 0;
  let returnedQty = 0;

  let cancelledCount = 0;
  let cancelledAmount = 0;
  let cancelledQty = 0;

  let shippedCount = 0;
  let shippedAmount = 0;
  let shippedQty = 0;

  let pendingCount = 0;
  let pendingAmount = 0;
  let postponedCount = 0;

  const statusBreakdown: Record<string, number> = {};
  const govCounts: Record<string, number> = {};
  const bookingEmpCounts: Record<string, { orders: number; revenue: number }> = {};
  const entryEmpCounts: Record<string, number> = {};
  const companyCounts: Record<string, number> = {};
  const productCounts: Record<string, { orders: number; qty: number }> = {};

  snap.forEach(doc => {
    const d = doc.data();

    // Exclude archived from main active counts (just like Orders List default tab)
    if (d.isArchived === true) {
      archivedOrders++;
      return;
    }

    // Optional entity filters
    if (empFilter) {
      const empStr = normalizeArabic(`${d.bookingEmployeeName || ''} ${d.employeeName || ''}`);
      if (!empStr.includes(empFilter)) return;
    }
    if (govFilter) {
      const govStr = normalizeArabic(d.governorate || '');
      if (!govStr.includes(govFilter)) return;
    }
    if (compFilter) {
      const compStr = normalizeArabic(d.shippingCompany || '');
      if (!compStr.includes(compFilter)) return;
    }
    const items: any[] = Array.isArray(d.items) ? d.items : [];
    if (prodFilter) {
      const hasProd = items.some(it =>
        normalizeArabic(`${it.name || ''} ${it.productName || ''}`).includes(prodFilter)
      );
      if (!hasProd) return;
    }

    totalOrders++;
    const statusKey = getStatusKey(d);
    const amount = Number(d.totalAmount || d.price || 0);
    const qty = items.reduce((s, it) => s + (Number(it.quantity) || 1), 0) || 1;

    totalRevenue += amount;
    totalItemsQty += qty;
    statusBreakdown[statusKey] = (statusBreakdown[statusKey] || 0) + 1;

    if (
      statusKey === 'delivered' ||
      statusKey === 'delivered_settled' ||
      statusKey === 'partial' ||
      statusKey === 'partial_settled'
    ) {
      deliveredCount++;
      deliveredAmount += amount;
      deliveredQty += qty;
    } else if (
      statusKey === 'returned_agent' ||
      statusKey === 'returned_warehouse' ||
      statusKey === 'returned'
    ) {
      returnedCount++;
      returnedAmount += amount;
      returnedQty += qty;
    } else if (statusKey === 'cancelled') {
      cancelledCount++;
      cancelledAmount += amount;
      cancelledQty += qty;
    } else if (statusKey === 'shipped') {
      shippedCount++;
      shippedAmount += amount;
      shippedQty += qty;
    } else if (statusKey === 'postponed' || statusKey === 'backordered') {
      postponedCount++;
    } else {
      pendingCount++;
      pendingAmount += amount;
    }

    const gov = d.governorate || 'غير محدد';
    govCounts[gov] = (govCounts[gov] || 0) + 1;

    const bEmp = d.bookingEmployeeName || d.employeeName || 'غير محدد';
    if (!bookingEmpCounts[bEmp]) bookingEmpCounts[bEmp] = { orders: 0, revenue: 0 };
    bookingEmpCounts[bEmp].orders += 1;
    bookingEmpCounts[bEmp].revenue += amount;

    if (d.employeeName) {
      entryEmpCounts[d.employeeName] = (entryEmpCounts[d.employeeName] || 0) + 1;
    }

    if (d.shippingCompany) {
      companyCounts[d.shippingCompany] = (companyCounts[d.shippingCompany] || 0) + 1;
    }

    const seenInOrder = new Set<string>();
    items.forEach(it => {
      const pName = it.name || it.productName || 'صنف غير مسمى';
      const pQty = Number(it.quantity) || 1;
      if (!productCounts[pName]) productCounts[pName] = { orders: 0, qty: 0 };
      productCounts[pName].qty += pQty;
      if (!seenInOrder.has(pName)) {
        productCounts[pName].orders += 1;
        seenInOrder.add(pName);
      }
    });
  });

  const inProgressCount = shippedCount + pendingCount + postponedCount;
  const completedBase = Math.max(0, totalOrders - inProgressCount);
  const deliveredPct = completedBase > 0 ? Number(((deliveredCount / completedBase) * 100).toFixed(1)) : 0;
  const returnedPct = completedBase > 0 ? Number(((returnedCount / completedBase) * 100).toFixed(1)) : 0;

  return {
    timeframeLabel: dateRange.label,
    dateWindowIraq: dateRange.startYmd
      ? `${dateRange.startYmd} إلى ${dateRange.endYmd} (بتوقيت بغداد UTC+3)`
      : 'كل الأوقات (آخر 5000 طلب)',
    appliedFilters: filters || {},
    totalOrders,
    archivedOrders,
    totalItemsQty,
    totalRevenue,
    breakdown: {
      delivered: { count: deliveredCount, qty: deliveredQty, amount: deliveredAmount, pctOfCompleted: deliveredPct },
      shipped: { count: shippedCount, qty: shippedQty, amount: shippedAmount },
      pendingWarehouse: { count: pendingCount, amount: pendingAmount },
      postponed: { count: postponedCount },
      returned: { count: returnedCount, qty: returnedQty, amount: returnedAmount, pctOfCompleted: returnedPct },
      cancelled: { count: cancelledCount, qty: cancelledQty, amount: cancelledAmount }
    },
    inProgressTotal: inProgressCount,
    rawStatuses: statusBreakdown,
    topGovernorates: Object.entries(govCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 7)
      .map(([name, orders]) => ({ name, orders })),
    topBookingEmployees: Object.entries(bookingEmpCounts)
      .sort((a, b) => b[1].orders - a[1].orders)
      .slice(0, 7)
      .map(([name, info]) => ({ name, orders: info.orders, revenue: info.revenue })),
    topEntryEmployees: Object.entries(entryEmpCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, orders]) => ({ name, orders })),
    shippingCompanies: Object.entries(companyCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 7)
      .map(([name, orders]) => ({ name, orders })),
    topProducts: Object.entries(productCounts)
      .sort((a, b) => b[1].qty - a[1].qty)
      .slice(0, 8)
      .map(([name, info]) => ({ name, orders: info.orders, qty: info.qty }))
  };
}

// 3. Low Stock Check
async function getLowStockProducts(targetUid: string, threshold: number = 10) {
  const db = getDb();
  if (!db) return [];

  const prodsSnap = await db.collection('users').doc(targetUid).collection('products').get();
  const lowStock: any[] = [];

  prodsSnap.forEach(doc => {
    const d = doc.data();
    let qty = 0;
    if (d.stock && typeof d.stock === 'object') {
      qty = Object.values(d.stock).reduce((s: number, st: any) => s + (Number(st?.quantity) || 0), 0);
    } else if (typeof d.quantity === 'number') {
      qty = d.quantity;
    }

    if (qty <= threshold) {
      lowStock.push({
        id: doc.id,
        name: d.name || 'بدون اسم',
        stock: qty,
        price: d.price || 0
      });
    }
  });

  return lowStock.sort((a, b) => a.stock - b.stock).slice(0, 15);
}

// 4. Customer Risk Check
async function checkCustomerRisk(targetUid: string, rawPhone: string) {
  const db = getDb();
  if (!db) return null;

  let digits = toEnglishDigits(rawPhone).replace(/\D/g, '');
  if (digits.startsWith('00964')) digits = '0' + digits.slice(5);
  else if (digits.startsWith('964')) digits = '0' + digits.slice(3);
  else if (digits.startsWith('7') && digits.length === 10) digits = '0' + digits;

  const ordersRef = db.collection('users').doc(targetUid).collection('orders');
  const snap = await ordersRef.where('customerPhone', '==', digits).get();

  let count = 0;
  let delivered = 0;
  let returns = 0;
  let inProgress = 0;
  let totalSpent = 0;
  let lastOrder: any = null;

  snap.forEach(doc => {
    const d = doc.data();
    count++;
    const st = getStatusKey(d);
    if (st === 'delivered' || st === 'delivered_settled' || st === 'partial' || st === 'partial_settled') {
      delivered++;
      totalSpent += Number(d.totalAmount || d.price || 0);
    } else if (st === 'returned_agent' || st === 'returned_warehouse' || st === 'cancelled') {
      returns++;
    } else {
      inProgress++;
    }
    lastOrder = d;
  });

  const finished = delivered + returns;
  return {
    phone: digits,
    orderCount: count,
    delivered,
    returns,
    inProgress,
    totalSpent,
    deliveryRate: finished > 0 ? Math.round((delivered / finished) * 100) : 0,
    hasRisk: returns > 0,
    lastCustomerName: lastOrder?.customerName || '',
    lastAddress: lastOrder ? `${lastOrder.governorate || ''} - ${lastOrder.region || ''}` : ''
  };
}

async function callSmartGemini(
  genAI: GoogleGenerativeAI,
  prompt: string,
  options?: { json?: boolean; systemInstruction?: string }
): Promise<{ text: string; model: string }> {
  for (const mName of SMART_MODELS) {
    try {
      const model = genAI.getGenerativeModel({
        model: mName,
        ...(options?.systemInstruction ? { systemInstruction: options.systemInstruction } : {}),
        ...(options?.json ? { generationConfig: { responseMimeType: 'application/json' } } : {})
      });
      const res = await model.generateContent(prompt);
      const txt = res.response.text();
      if (txt) return { text: txt, model: mName };
    } catch (err: any) {
      const msg = err?.message || String(err);
      console.warn(`Assistant model ${mName} failed:`, msg);
      if (msg.includes('402') || msg.includes('API_KEY_INVALID')) break;
    }
  }
  return { text: '', model: '' };
}

export async function POST(req: Request) {
  try {
    const { message, userId, history } = await req.json();

    if (!message || typeof message !== 'string' || !message.trim()) {
      return NextResponse.json({ ok: false, error: 'الرجاء كتابة سؤالك' }, { status: 400 });
    }

    const apiKey = (process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '');
    if (!apiKey) {
      return NextResponse.json({ ok: false, error: 'مفتاح Gemini API غير معرف في السيرفر' }, { status: 500 });
    }

    const genAI = new GoogleGenerativeAI(apiKey);
    const targetUid = userId && userId !== 'anonymous' && userId !== 'default_tenant' ? userId : FALLBACK_UID;

    const today = getIraqDateInfo(0);
    const yesterday = getIraqDateInfo(-1);
    const twoDaysAgo = getIraqDateInfo(-2);

    // Format last few turns of conversation history for follow-up context
    const recentHistory = Array.isArray(history)
      ? history
          .slice(-6)
          .map((h: any) => `${h.sender === 'user' ? 'المستخدم' : 'المساعد'}: ${String(h.text || '').slice(0, 350)}`)
          .join('\n')
      : '';

    // 1. Smart Iraqi-Dialect Intent & Date Classifier (using smart Gemini model)
    const intentPrompt = `
أنت محلل نوايا فائق الذكاء متخصص باللهجة العراقية وبنظام إدارة طلبات ومخازن التجارة الإلكترونية (منصة منسى).

التوقيت الحالي الدقيق في العراق (بغداد UTC+3):
- اليوم: ${today.weekday} ${today.ymd} (${today.dmy})
- البارحة / البارحه / أمس: ${yesterday.weekday} ${yesterday.ymd} (${yesterday.dmy})
- أول البارحة / قبل يومين: ${twoDaysAgo.weekday} ${twoDaysAgo.ymd} (${twoDaysAgo.dmy})

مفردات عراقية شائعة لازم تفهمها بدقة:
- "شكد طلعنه / طلعنا / شحنه / رحلنه / نزلنه / عدنه طلبات / بعنه / مبيعات / شغل" -> SALES_STATS
- "البارحه / البارحة / امس" -> timeframe: "yesterday", startDate: "${yesterday.ymd}", endDate: "${yesterday.ymd}"
- "اول البارحه / قبل يومين" -> timeframe: "day_before_yesterday", startDate: "${twoDaysAgo.ymd}", endDate: "${twoDaysAgo.ymd}"
- "اليوم / هاليوم" -> timeframe: "today", startDate: "${today.ymd}", endDate: "${today.ymd}"
- "قارن بين ... و ..." أو "البارحه أكثر لو أول البارحه" أو "اليوم والبارحه" -> COMPARE_STATS (مع تحديد فترتين)
- "وين طلب ... / شصار بطلب ... / دورلي على ..." -> SEARCH_ORDER
- "يا مواد خلصت / قربت تخلص / المخزن شبيه ناقص" -> LOW_STOCK
- "هذا الزبون ثقة / يرجع هواي / شكد عنده راجع + رقم" -> CUSTOMER_CHECK
- إذا كان السؤال متابعة لرسالة سابقة (مثل "زين واليوم؟" أو "ومنو أكثر موظف بيهم؟") فافهم القصد من سجل المحادثة!

سجل المحادثة السابقة (إن وجد):
${recentHistory || 'لا يوجد'}

رسالة المستخدم الحالية:
"${message}"

أرجع JSON صالح فقط بهذا الشكل:
{
  "action": "SALES_STATS" | "COMPARE_STATS" | "SEARCH_ORDER" | "LOW_STOCK" | "CUSTOMER_CHECK" | "GENERAL_CHAT",
  "timeframe": "today" | "yesterday" | "day_before_yesterday" | "this_week" | "last_week" | "this_month" | "last_month" | "custom" | "all",
  "startDate": "YYYY-MM-DD أو فارغ",
  "endDate": "YYYY-MM-DD أو فارغ",
  "compareStartDate": "YYYY-MM-DD للفترة الثانية عند المقارنة فقط",
  "compareEndDate": "YYYY-MM-DD للفترة الثانية عند المقارنة فقط",
  "query": "رقم هاتف أو اسم زبون أو رقم شحنة للبحث",
  "filters": {
    "employee": "اسم الموظف إذا ذكره المستخدم مثل حساني أو ابرار وإلا فارغ",
    "governorate": "اسم المحافظة إذا ذكرها المستخدم مثل بغداد أو البصرة وإلا فارغ",
    "shippingCompany": "اسم شركة الشحن إذا ذكرها مثل الليث أو البرق وإلا فارغ",
    "product": "اسم منتج محدد إذا سأل عنه وإلا فارغ"
  }
}
`;

    let intent: any = {
      action: 'GENERAL_CHAT',
      timeframe: 'today',
      startDate: '',
      endDate: '',
      query: '',
      filters: {}
    };

    try {
      const intentResult = await callSmartGemini(genAI, intentPrompt, { json: true });
      if (intentResult.text) {
        const cleanedJson = intentResult.text.replace(/```json/gi, '').replace(/```/g, '').trim();
        intent = JSON.parse(cleanedJson);
      }
    } catch (e) {
      console.warn('Intent parse fallback:', e);
      // Local Iraqi fallback if JSON parsing fails
      const norm = normalizeArabic(message);
      if (/شكد|كم|مبيعات|طلب|طلع|شحن|راجع|واصل|ارباح|بارحه|اليوم|امس|موظف/.test(norm)) {
        intent.action = 'SALES_STATS';
      }
    }

    // 2. Retrieve exact real-time Firestore data based on intent
    let serverContext: any = null;
    if (intent.action === 'SEARCH_ORDER') {
      serverContext = await searchOrders(targetUid, intent.query || message);
    } else if (intent.action === 'COMPARE_STATS') {
      const range1 = parseIraqDateRange(message, intent.startDate, intent.endDate, intent.timeframe);
      const range2 =
        intent.compareStartDate && /^\d{4}-\d{2}-\d{2}$/.test(intent.compareStartDate)
          ? makeIraqRange(
              intent.compareStartDate,
              intent.compareEndDate && /^\d{4}-\d{2}-\d{2}$/.test(intent.compareEndDate)
                ? intent.compareEndDate
                : intent.compareStartDate,
              `فترة المقارنة (${formatDMY(intent.compareStartDate)})`
            )
          : makeIraqRange(yesterday.ymd, yesterday.ymd, `البارحة (${yesterday.weekday} ${yesterday.dmy})`);

      const [stats1, stats2] = await Promise.all([
        getSalesStats(targetUid, range1, intent.filters),
        getSalesStats(targetUid, range2, intent.filters)
      ]);
      serverContext = { period1: stats1, period2: stats2 };
    } else if (intent.action === 'SALES_STATS') {
      const dateRange = parseIraqDateRange(message, intent.startDate, intent.endDate, intent.timeframe);
      serverContext = await getSalesStats(targetUid, dateRange, intent.filters);
    } else if (intent.action === 'LOW_STOCK') {
      serverContext = await getLowStockProducts(targetUid, 10);
    } else if (intent.action === 'CUSTOMER_CHECK') {
      const phoneDigits = toEnglishDigits(message).replace(/\D/g, '');
      serverContext = await checkCustomerRisk(targetUid, phoneDigits || intent.query || message);
    }

    // 3. Generate smart, accurate, natural Iraqi Arabic answer
    const systemPrompt = `
أنت "المساعد الذكي لنظام منسى (Mansa AI)" — مساعد إدارة مبيعات ومخازن عراقي ذكي جداً ويفهم اللهجة العراقية بطلاقة (مثل: شكد طلعنه، شكد قبضنه، الراجع، قيد الانتظار، البيجات، الموظفات...).

قواعد صارمة لا يجوز كسرها أبداً:
1. التزم بنسبة 100% بالأرقام الحقيقية الموجودة في "البيانات الحقيقية من السيرفر" ولا تخترع أو تقدر أي رقم من عندك.
2. إذا سأل المستخدم عن إحصائيات يوم أو فترة (مثل "شكد طلعنه البارحه"):
   - ابدأ مباشرة بذكر **اسم الفترة والتاريخ الدقيق** (مثلاً: البارحة الخميس 03/12/2026).
   - اذكر الأرقام بوضوح ودقة: إجمالي الطلبات، إجمالي القطع، إجمالي المبلغ بالدينار العراقي، وتفصيل الحالات (المشحونة، الواصلة، قيد الانتظار بالمخزن، الراجعة، الملغاة).
   - إذا كان العدد 0، قل بصراحة وبوضوح أنه لا توجد طلبات مسجلة في هذا التاريخ.
   - اعرض أبرز الموظفين، المحافظات، شركات الشحن، والأصناف الأكثر طلباً بشكل مرتب ومختصر بدون حشو ممل.
3. تحدث بلهجة عراقية محترمة، ذكية، ومباشرة (مثل شريك عمل محترف)، واستخدم Markdown وإيموجيات مرتبة وفواصل للأرقام (مثل 3,692,000 د.ع).
4. لا تقل أبداً أن البيانات من "آخر 7 أيام" إذا كانت البيانات ليوم واحد، والتزم تماماً بـ timeframeLabel الموجود في البيانات.
`;

    const answerPrompt = `
سجل المحادثة السابقة:
${recentHistory || 'لا يوجد'}

سؤال المستخدم الحالي: "${message}"
الإجراء المكتشف: ${intent.action}

البيانات الحقيقية المباشرة من قاعدة بيانات السيرفر (بتوقيت العراق UTC+3):
${serverContext ? JSON.stringify(serverContext, null, 2) : 'لا توجد بيانات مطلوبة من السيرفر (محادثة عامة)'}

أجب المستخدم الآن بدقة وذكاء ووضوح:
`;

    const aiRes = await callSmartGemini(genAI, answerPrompt, { systemInstruction: systemPrompt });
    const reply =
      aiRes.text ||
      'عذراً يا غالي، حدث ضغط مؤقت في الاتصال بالذكاء الاصطناعي. جرب تدز سؤالك مرة ثانية بعد ثواني.';

    return NextResponse.json({
      ok: true,
      reply,
      action: intent.action,
      model: aiRes.model,
      hasData: Boolean(serverContext)
    });
  } catch (error: any) {
    console.error('Assistant API Error:', error);
    return NextResponse.json(
      {
        ok: false,
        error: error?.message || 'حدث خطأ في معالجة طلب المساعد الذكي'
      },
      { status: 500 }
    );
  }
}
