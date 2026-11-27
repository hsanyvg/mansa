import { NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { adminDb } from '../../../../lib/firebaseAdmin';

// Default tenant with active production data
const FALLBACK_UID = 'guAXkcygceeBkpwtFdf1n8O3dRX2';

function getDb() {
  return adminDb;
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
  const recentSnap = await ordersRef.orderBy('date', 'desc').limit(200).get();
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

// 2. Sales Statistics
async function getSalesStats(targetUid: string, timeframe: string = 'today') {
  const db = getDb();
  if (!db) return null;

  const ordersRef = db.collection('users').doc(targetUid).collection('orders');
  const snap = await ordersRef.limit(500).get();

  let totalOrders = 0;
  let totalRevenue = 0;
  let delivered = 0;
  let returned = 0;
  let pending = 0;
  const govCounts: Record<string, number> = {};
  const empCounts: Record<string, number> = {};

  snap.forEach(doc => {
    const d = doc.data();
    totalOrders++;
    const status = (d.status || '').toLowerCase();

    if (status === 'delivered') {
      delivered++;
      totalRevenue += (Number(d.totalAmount) || 0);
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
    timeframe,
    sampleSize: totalOrders,
    delivered,
    returned,
    pending,
    totalRevenue,
    deliveryRate: (delivered + returned > 0) ? Math.round((delivered / (delivered + returned)) * 100) : 100,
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
    const { message, userId, conversationHistory } = await req.json();

    if (!message || typeof message !== 'string' || !message.trim()) {
      return NextResponse.json({ ok: false, error: 'الرجاء كتابة سؤالك' }, { status: 400 });
    }

    const apiKey = process.env.GEMINI_API_KEY;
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
2. SALES_STATS: عندما يسأل عن المبيعات، الأرباح، نسبة الاستلام، نسبة الراجع، كم طلب واصل، ملخص اليوم أو الأسبوع أو الشهر.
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
      serverContext = await getSalesStats(targetUid, intent.timeframe || 'today');
    } else if (intent.action === 'LOW_STOCK') {
      serverContext = await getLowStockProducts(targetUid, 5);
    } else if (intent.action === 'CUSTOMER_CHECK') {
      const phoneDigits = message.replace(/[^0-9]/g, '');
      serverContext = await checkCustomerRisk(targetUid, phoneDigits || intent.query || message);
    }

    // 3. Generate natural Iraqi Arabic response using the live data
    const answerPrompt = `
أنت "المساعد الذكي لنظام مبيعات منسى (Mansa AI Copilot)".
تتحدث باللغة العربية مع نكهة لهجة عراقية مهذبة ومحترمة وعملية جداً (استخدم كلمات مثل: تدلل يا غالي، عاشت إيدك، التفاصيل كالتالي...).
استخدم التنسيق الجميل: Markdown، قوائم نقطية، إيموجيات معبرة، أرقام واضحة ومفصولة بفواصل.

سؤال المستخدم: "${message}"
الإجراء المكتشف: ${intent.action}
البيانات الحقيقية المأخوذة مباشرة من سيرفر النظام:
${serverContext ? JSON.stringify(serverContext, null, 2) : 'لا توجد بيانات مسترجعة من السيرفر'}

إذا كان السؤال بحثاً عن طلب ولم تجد نتائج، أبلغه بلطف واطلب منه التأكد من رقم الهاتف أو الاسم.
إذا كان السؤال عن مبيعات، اذكر الأرقام بوضوح (المبيعات بالدينار، الواصل، الراجع، نسبة الاستلام).
إذا كان السؤال عن مخزن، أذكر المنتجات الناقصة ورصيدها.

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
