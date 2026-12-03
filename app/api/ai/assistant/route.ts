import { NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { adminDb } from '../../../../lib/firebaseAdmin';
import { Timestamp } from 'firebase-admin/firestore';

// Default tenant with active production data
const FALLBACK_UID = 'guAXkcygceeBkpwtFdf1n8O3dRX2';

function getDb() {
  return adminDb;
}

// Helper: Parse exact date range from natural Arabic message or timeframe
function parseDateRange(msg: string, timeframe?: string) {
  // 1. Check for specific date in DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = msg.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmyMatch) {
    const day = dmyMatch[1].padStart(2, '0');
    const month = dmyMatch[2].padStart(2, '0');
    const year = dmyMatch[3];
    return {
      startDate: new Date(`${year}-${month}-${day}T00:00:00.000Z`),
      endDate: new Date(`${year}-${month}-${day}T23:59:59.999Z`),
      label: `يوم ${day}/${month}/${year}`
    };
  }

  // 2. Check for YYYY-MM-DD
  const ymdMatch = msg.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (ymdMatch) {
    const year = ymdMatch[1];
    const month = ymdMatch[2].padStart(2, '0');
    const day = ymdMatch[3].padStart(2, '0');
    return {
      startDate: new Date(`${year}-${month}-${day}T00:00:00.000Z`),
      endDate: new Date(`${year}-${month}-${day}T23:59:59.999Z`),
      label: `يوم ${day}/${month}/${year}`
    };
  }

  const now = new Date();
  if (msg.includes('البارحة') || msg.includes('امس') || msg.includes('أمس') || timeframe === 'yesterday') {
    const yest = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const yestStr = yest.toISOString().split('T')[0];
    return {
      startDate: new Date(`${yestStr}T00:00:00.000Z`),
      endDate: new Date(`${yestStr}T23:59:59.999Z`),
      label: 'البارحة (أمس)'
    };
  }

  if (msg.includes('هذا الاسبوع') || msg.includes('هذا الأسبوع') || timeframe === 'this_week') {
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    return {
      startDate: weekAgo,
      endDate: now,
      label: 'هذا الأسبوع (آخر 7 أيام)'
    };
  }

  if (msg.includes('هذا الشهر') || timeframe === 'this_month') {
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    return {
      startDate: new Date(`${year}-${month}-01T00:00:00.000Z`),
      endDate: now,
      label: `هذا الشهر (${month}/${year})`
    };
  }

  if (msg.includes('كل الاوقات') || msg.includes('كل الطلبات') || timeframe === 'all') {
    return {
      startDate: null,
      endDate: null,
      label: 'كل الأوقات'
    };
  }

  // If asking about general "اليوم" or default
  const todayStr = now.toISOString().split('T')[0];
  return {
    startDate: new Date(`${todayStr}T00:00:00.000Z`),
    endDate: new Date(`${todayStr}T23:59:59.999Z`),
    label: 'اليوم'
  };
}

// 1. Search Orders
async function searchOrders(targetUid: string, query: string) {
  const db = getDb();
  if (!db) return [];

  const cleanQ = query.trim().toLowerCase();
  const ordersRef = db.collection('users').doc(targetUid).collection('orders');

  // Try exact phone match
  const snapPhone = await ordersRef.where('customerPhone', '==', cleanQ).limit(5).get();
  if (!snapPhone.empty) {
    return snapPhone.docs.map(d => ({ id: d.id, ...d.data() }));
  }

  // Try shipment number match
  const snapShip = await ordersRef.where('shipmentNumber', '==', cleanQ).limit(5).get();
  if (!snapShip.empty) {
    return snapShip.docs.map(d => ({ id: d.id, ...d.data() }));
  }

  // Scan recent orders in memory
  const recentSnap = await ordersRef.orderBy('date', 'desc').limit(300).get();
  const matches: any[] = [];

  for (const doc of recentSnap.docs) {
    const d = doc.data();
    if (
      (d.customerName && d.customerName.toLowerCase().includes(cleanQ)) ||
      (d.customerPhone && d.customerPhone.includes(cleanQ)) ||
      (d.governorate && d.governorate.toLowerCase().includes(cleanQ)) ||
      (d.region && d.region.toLowerCase().includes(cleanQ)) ||
      (d.shipmentNumber && String(d.shipmentNumber).includes(cleanQ)) ||
      (d.shipmentId && String(d.shipmentId).includes(cleanQ))
    ) {
      matches.push({ id: doc.id, ...d });
      if (matches.length >= 5) break;
    }
  }

  return matches;
}

// 2. Accurate Sales Statistics with Exact Date Filtering
async function getSalesStats(targetUid: string, userMessage: string, timeframe?: string) {
  const db = getDb();
  if (!db) return null;

  const dateRange = parseDateRange(userMessage, timeframe);
  const ordersRef = db.collection('users').doc(targetUid).collection('orders');

  let snap: FirebaseFirestore.QuerySnapshot;

  if (dateRange.startDate && dateRange.endDate) {
    snap = await ordersRef
      .where('date', '>=', Timestamp.fromDate(dateRange.startDate))
      .where('date', '<=', Timestamp.fromDate(dateRange.endDate))
      .get();
  } else {
    snap = await ordersRef.orderBy('date', 'desc').limit(500).get();
  }

  let totalOrders = 0;
  let totalRevenue = 0;
  let delivered = 0;
  let shipped = 0;
  let backordered = 0;
  let returned = 0;
  let pending = 0;
  const statusDetails: Record<string, number> = {};
  const govCounts: Record<string, number> = {};
  const empCounts: Record<string, number> = {};

  snap.forEach(doc => {
    const d = doc.data();
    totalOrders++;
    const status = (d.status || 'unknown').toLowerCase();
    statusDetails[status] = (statusDetails[status] || 0) + 1;
    totalRevenue += (Number(d.totalAmount) || 0);

    if (status === 'delivered') {
      delivered++;
    } else if (status === 'shipped') {
      shipped++;
    } else if (status === 'backordered') {
      backordered++;
    } else if (status === 'returned' || status === 'cancelled') {
      returned++;
    } else {
      pending++;
    }

    const gov = d.governorate || 'غير محدد';
    govCounts[gov] = (govCounts[gov] || 0) + 1;

    const emp = d.bookingEmployeeName || d.employeeName || 'غير محدد';
    empCounts[emp] = (empCounts[emp] || 0) + 1;
  });

  return {
    timeframeLabel: dateRange.label,
    totalOrders,
    totalRevenue,
    delivered,
    shipped,
    backordered,
    returned,
    pending,
    statusDetails,
    topGovernorates: Object.entries(govCounts).sort((a,b) => b[1] - a[1]).slice(0, 5),
    topBookingEmployees: Object.entries(empCounts).sort((a,b) => b[1] - a[1]).slice(0, 5)
  };
}

// 3. Low Stock Check
async function getLowStockProducts(targetUid: string, threshold: number = 5) {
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

  return lowStock.sort((a,b) => a.stock - b.stock).slice(0, 10);
}

// 4. Customer Risk Check
async function checkCustomerRisk(targetUid: string, phone: string) {
  const db = getDb();
  if (!db) return null;

  const cleanPhone = phone.trim();
  const ordersRef = db.collection('users').doc(targetUid).collection('orders');
  const snap = await ordersRef.where('customerPhone', '==', cleanPhone).get();

  let count = 0;
  let delivered = 0;
  let returns = 0;
  let lastOrder: any = null;

  snap.forEach(doc => {
    const d = doc.data();
    count++;
    if (d.status === 'delivered') delivered++;
    if (d.status === 'returned' || d.status === 'cancelled') returns++;
    lastOrder = d;
  });

  return {
    phone: cleanPhone,
    orderCount: count,
    delivered,
    returns,
    deliveryRate: count > 0 ? Math.round((delivered / count) * 100) : 0,
    hasRisk: returns > 0,
    lastAddress: lastOrder ? `${lastOrder.governorate || ''} - ${lastOrder.region || ''}` : ''
  };
}

export async function POST(req: Request) {
  try {
    const { message, userId } = await req.json();

    if (!message || typeof message !== 'string' || !message.trim()) {
      return NextResponse.json({ ok: false, error: 'الرجاء كتابة سؤالك' }, { status: 400 });
    }

    const apiKey = (process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '');
    if (!apiKey) {
      return NextResponse.json({ ok: false, error: 'مفتاح Gemini API غير معرف في السيرفر' }, { status: 500 });
    }

    const genAI = new GoogleGenerativeAI(apiKey);
    const targetUid = userId && userId !== 'anonymous' && userId !== 'default_tenant' ? userId : FALLBACK_UID;

    // 1. Intent Detection
    const intentPrompt = `
أنت مصنف نوايا لنظام تجارة الكترونية ومخازن عراقي.
حلل سؤال المستخدم بدقة وحدد الإجراء المناسب:
1. SEARCH_ORDER: عندما يسأل المستخدم عن طلب معين، زبون، رقم هاتف، شحنة، اسم مشتري (مثال: وين طلب كرار؟ ابحث عن 07801234567، شصار بطلب 62178).
2. SALES_STATS: عندما يسأل عن المبيعات، الطلبات، الأرباح، نسبة الاستلام، نسبة الراجع، كم طلب بيوم معين (مثال: شكد عدنه طلبات يوم 27/11/2026، كم طلب اليوم، كم مبيعات البارحة).
3. LOW_STOCK: عندما يسأل عن المخزن، المواد الناقصة، بضاعة قربت تخلص.
4. CUSTOMER_CHECK: عندما يسأل هل الزبون ثقة، تاريخ رقم هاتف معين مع الراجع.
5. GENERAL_CHAT: تحية، شكر، سؤال عام.

أجب بصيغة JSON فقط:
{"action": "SEARCH_ORDER"|"SALES_STATS"|"LOW_STOCK"|"CUSTOMER_CHECK"|"GENERAL_CHAT", "query": "الكلمة أو الرقم المستخرج للبحث", "timeframe": "today"|"this_week"|"this_month"|"all"}

سؤال المستخدم: "${message}"
`;

    let intent = { action: 'GENERAL_CHAT', query: '', timeframe: 'today' };
    try {
      const intentModel = genAI.getGenerativeModel({ model: "gemini-flash-lite-latest" });
      const intentRes = await intentModel.generateContent(intentPrompt);
      const cleanedJson = intentRes.response.text().replace(/```json/g, '').replace(/```/g, '').trim();
      intent = JSON.parse(cleanedJson);
    } catch (e) {
      console.log('Intent parse fallback:', e);
    }

    // 2. Retrieve real server data based on intent
    let serverContext: any = null;
    if (intent.action === 'SEARCH_ORDER') {
      serverContext = await searchOrders(targetUid, intent.query || message);
    } else if (intent.action === 'SALES_STATS') {
      serverContext = await getSalesStats(targetUid, message, intent.timeframe);
    } else if (intent.action === 'LOW_STOCK') {
      serverContext = await getLowStockProducts(targetUid, 5);
    } else if (intent.action === 'CUSTOMER_CHECK') {
      const phoneDigits = message.replace(/[^0-9]/g, '');
      serverContext = await checkCustomerRisk(targetUid, phoneDigits || intent.query || message);
    }

    // 3. Generate natural Iraqi Arabic response using the live data
    const answerPrompt = `
أنت "المساعد الذكي لنظام مبيعات منسى (Mansa AI Copilot)".
تتحدث باللغة العربية مع نكهة لهجة عراقية مهذبة ومحترمة وعملية جداً (استخدم كلمات مثل: تدلل يا غالي، عاشت إيدك، تفاصيل الطلبات...).
استخدم التنسيق الجميل: Markdown، قوائم نقطية، إيموجيات معبرة، أرقام واضحة ومفصولة بفواصل.

سؤال المستخدم: "${message}"
الإجراء المكتشف: ${intent.action}
البيانات الحقيقية الدقيقة من قاعدة بيانات السيرفر:
${serverContext ? JSON.stringify(serverContext, null, 2) : 'لا توجد بيانات مسترجعة من السيرفر'}

قواعد مهمة جداً:
- التزم بنسبة 100% بالأرقام الموجودة في البيانات أعلاه ولا تخترع أرقاماً من عندك إطلاقاً.
- إذا كان السؤال عن يوم محدد، اذكر اسم اليوم والتاريخ بوضوح واذكر عدد الطلبات الدقيق والإجمالي المالي وحالات الطلبات (المشحونة، الواصلة، المؤجلة) وأبرز الموظفين والمحافظات.
- إذا كان السؤال بحثاً عن طلب ولم تجد نتائج، أبلغه بلطف واطلب منه التأكد من رقم الهاتف أو الاسم.

أجب المستخدم مباشرة:
`;

    let reply = '';
    const modelsToTry = ["gemini-flash-lite-latest", "gemini-flash-latest"];
    for (const mName of modelsToTry) {
      try {
        const model = genAI.getGenerativeModel({ model: mName });
        const res = await model.generateContent(answerPrompt);
        reply = res.response.text();
        if (reply) break;
      } catch (err: any) {
        console.warn(`Model ${mName} failed in assistant:`, err?.message);
      }
    }

    if (!reply) {
      reply = 'عذراً يا غالي، حدث ضغط مؤقت في الاتصال بالذكاء الاصطناعي. يرجى إعادة المحاولة بعد ثوانٍ.';
    }

    return NextResponse.json({
      ok: true,
      reply,
      action: intent.action,
      hasData: Boolean(serverContext)
    });

  } catch (error: any) {
    console.error('Assistant API Error:', error);
    return NextResponse.json({
      ok: false,
      error: error?.message || 'حدث خطأ في معالجة طلب المساعد الذكي'
    }, { status: 500 });
  }
}
