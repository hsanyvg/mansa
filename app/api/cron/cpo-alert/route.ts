import { NextResponse } from 'next/server';
import { adminDb } from '../../../../lib/firebaseAdmin';

export const dynamic = 'force-dynamic';

const BAGHDAD_OFFSET_MS = 3 * 60 * 60 * 1000;

function getBaghdadDayInfo(nowMs: number) {
  const baghdadNow = new Date(nowMs + BAGHDAD_OFFSET_MS);
  const year = baghdadNow.getUTCFullYear();
  const month = baghdadNow.getUTCMonth() + 1;
  const day = baghdadNow.getUTCDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  const yearMonth = `${year}-${pad(month)}`;
  const todayStr = `${yearMonth}-${pad(day)}`;

  // Baghdad midnight in UTC ms
  const dayStartMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0) - BAGHDAD_OFFSET_MS;
  const dayEndMs = Date.UTC(year, month - 1, day, 23, 59, 59, 999) - BAGHDAD_OFFSET_MS;
  const timeStr = `${pad(baghdadNow.getUTCHours())}:${pad(baghdadNow.getUTCMinutes())}`;
  const dateDisplay = `${day}/${month}/${year}`;

  return { yearMonth, todayStr, dayStartMs, dayEndMs, timeStr, dateDisplay };
}

function parseOrderDateMs(order: any): number | null {
  const candidates = [order.date, order.createdAt, order.addDate, order.rawCreatedAt];
  for (const val of candidates) {
    if (!val) continue;
    if (typeof val?.toDate === 'function') {
      const d = val.toDate();
      if (!isNaN(d.getTime())) return d.getTime();
    }
    if (typeof val === 'object' && typeof val._seconds === 'number') {
      return val._seconds * 1000;
    }
    if (typeof val === 'object' && typeof val.seconds === 'number') {
      return val.seconds * 1000;
    }
    if (val instanceof Date && !isNaN(val.getTime())) {
      return val.getTime();
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        const [y, m, d] = trimmed.split('-').map(Number);
        return Date.UTC(y, m - 1, d, 12, 0, 0, 0) - BAGHDAD_OFFSET_MS;
      }
      const parsed = new Date(trimmed);
      if (!isNaN(parsed.getTime())) return parsed.getTime();
    }
    if (typeof val === 'number' && !isNaN(val)) {
      return val;
    }
  }
  return null;
}

function extractMessagesCount(actions: any[] | undefined): number {
  if (!Array.isArray(actions)) return 0;
  const priorityTypes = [
    'onsite_conversion.messaging_conversation_started_7d',
    'onsite_conversion.total_messaging_connection',
    'onsite_conversion.messaging_first_reply',
  ];
  for (const actionType of priorityTypes) {
    const found = actions.find((a: any) => a?.action_type === actionType);
    if (found && found.value !== undefined) {
      return parseInt(String(found.value), 10) || 0;
    }
  }
  return 0;
}

async function archiveForUser(uid: string, force: boolean) {
  if (!adminDb) return { uid, status: 'skipped', reason: 'adminDb unavailable' };

  const userRef = adminDb.collection('users').doc(uid);
  const settingsRef = userRef.collection('alerts_settings').doc('cpo_alerts');
  const settingsSnap = await settingsRef.get();

  if (!settingsSnap.exists) {
    return { uid, status: 'skipped', reason: 'no settings' };
  }

  const settings = settingsSnap.data() || {};
  if (!force && !settings.isActive) {
    return { uid, status: 'skipped', reason: 'disabled' };
  }

  const intervalMinutes = Math.max(1, Number(settings.intervalMinutes) || 30);
  const intervalMs = intervalMinutes * 60 * 1000;
  const nowMs = Date.now();

  let nextArchiveAtMs: number | null = null;
  if (typeof settings.nextArchiveAt === 'number' && !isNaN(settings.nextArchiveAt)) {
    nextArchiveAtMs = settings.nextArchiveAt;
  } else if (typeof settings.nextArchiveAt?.toDate === 'function') {
    nextArchiveAtMs = settings.nextArchiveAt.toDate().getTime();
  }

  // Not due yet (allow 25s tolerance for cron jitter)
  if (!force && nextArchiveAtMs && nowMs < nextArchiveAtMs - 25_000) {
    return {
      uid,
      status: 'not_due',
      remainingSeconds: Math.round((nextArchiveAtMs - nowMs) / 1000),
    };
  }

  // Prevent concurrent duplicate runs by advancing nextArchiveAt immediately
  const nextTarget = nowMs + intervalMs;
  await settingsRef.set(
    {
      nextArchiveAt: nextTarget,
      lastAutoArchiveAt: new Date(nowMs),
    },
    { merge: true }
  );

  // 1. Fetch active Meta API accounts
  const metaAccsSnap = await userRef.collection('meta_api_accounts').get();
  const activeAccs = metaAccsSnap.docs
    .map((d) => ({ id: d.id, ...(d.data() as any) }))
    .filter((a) => a.isActive !== false && a.accessToken && a.adAccountId);

  if (activeAccs.length === 0) {
    return { uid, status: 'skipped', reason: 'no active Meta accounts' };
  }

  // 2. Fetch categories, pages, products, composite_products
  const [categoriesSnap, pagesSnap, productsSnap, compProductsSnap, ordersSnap] = await Promise.all([
    userRef.collection('categories').get(),
    userRef.collection('pages_stores').get(),
    userRef.collection('products').get(),
    userRef.collection('composite_products').get(),
    userRef.collection('orders').get(),
  ]);

  const categoriesDb = categoriesSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
  const pagesDb = pagesSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));

  const groupedTrackedMap = new Map<string, { trackingCode: string; productIds: string[]; productNames: string[] }>();

  productsSnap.forEach((docSnap) => {
    const data = docSnap.data() as any;
    const pNameClean = data.name?.trim().toLowerCase();
    if (pNameClean) {
      const isPageName = pagesDb.some((page) => page.name?.trim().toLowerCase() === pNameClean);
      const isMainCatName = categoriesDb.some((cat) => cat.name?.trim().toLowerCase() === pNameClean);
      const isSubCatName = categoriesDb.some((cat) =>
        cat.subcategories?.some((sub: any) => sub.name?.trim().toLowerCase() === pNameClean)
      );
      if (isPageName || isMainCatName || isSubCatName) return;
    }
    const tCode = data.trackingCode?.trim();
    if (tCode) {
      const key = tCode.toLowerCase();
      if (!groupedTrackedMap.has(key)) {
        groupedTrackedMap.set(key, { trackingCode: tCode, productIds: [], productNames: [] });
      }
      const group = groupedTrackedMap.get(key)!;
      group.productIds.push(docSnap.id);
      group.productNames.push(data.name);
    }
  });

  compProductsSnap.forEach((docSnap) => {
    const data = docSnap.data() as any;
    const tCode = data.trackingCode?.trim();
    if (tCode) {
      const key = tCode.toLowerCase();
      if (!groupedTrackedMap.has(key)) {
        groupedTrackedMap.set(key, { trackingCode: tCode, productIds: [], productNames: [] });
      }
      const group = groupedTrackedMap.get(key)!;
      group.productIds.push(docSnap.id);
      group.productNames.push(data.name);
    }
  });

  const trackedProducts = Array.from(groupedTrackedMap.values()).sort(
    (a, b) => b.trackingCode.length - a.trackingCode.length
  );

  if (trackedProducts.length === 0) {
    return { uid, status: 'skipped', reason: 'no tracked products' };
  }

  // 3. Filter today's orders (Baghdad timezone)
  const { yearMonth, todayStr, dayStartMs, dayEndMs, timeStr, dateDisplay } = getBaghdadDayInfo(nowMs);
  const validOrdersCountByProduct = new Map<string, Set<string>>();
  const deliveredOrdersCountByProduct = new Map<string, Set<string>>();

  ordersSnap.forEach((docSnap) => {
    const order = { id: docSnap.id, ...(docSnap.data() as any) };
    const orderMs = parseOrderDateMs(order);
    if (orderMs === null) return;

    if (orderMs >= dayStartMs && orderMs <= dayEndMs) {
      const status = order.status || 'pending';
      const isCancelledOrReturned = ['cancelled', 'returned'].includes(status);
      const isDelivered = status === 'delivered' || status === 'partial';
      const isValid = !isCancelledOrReturned;

      if (Array.isArray(order.items)) {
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

  // 4. Fetch Meta campaign insights (spend + messages) for today
  const allCampaignsByAccount = await Promise.all(
    activeAccs.map(async (account: any) => {
      try {
        const formattedAdAccountId = String(account.adAccountId).startsWith('act_')
          ? account.adAccountId
          : `act_${account.adAccountId}`;
        const timeRangeQuery = `&time_range={'since':'${todayStr}','until':'${todayStr}'}`;
        const url = `https://graph.facebook.com/v19.0/${formattedAdAccountId}/insights?level=campaign&fields=campaign_name,campaign_id,spend,actions&limit=500${timeRangeQuery}&access_token=${account.accessToken}`;
        const res = await fetch(url);
        const data = await res.json();
        if (data.error) {
          return { accountName: account.name, campaigns: [], error: data.error.message };
        }
        const campaigns = (data.data || []).map((insight: any) => ({
          campaign_id: insight.campaign_id,
          campaign_name: insight.campaign_name,
          spend: parseFloat(insight.spend || '0'),
          messages: extractMessagesCount(insight.actions),
        }));
        return { accountName: account.name, campaigns, error: null };
      } catch (err: any) {
        return { accountName: account.name, campaigns: [], error: err.message };
      }
    })
  );

  // 5. Match campaigns to tracked products
  const finalReport: any[] = [];
  const matchedCampaignsByAccount = new Map<string, Set<string>>();
  allCampaignsByAccount.forEach((acc) => {
    matchedCampaignsByAccount.set(acc.accountName, new Set<string>());
  });

  trackedProducts.forEach((product) => {
    const tCode = product.trackingCode.toLowerCase();
    const matchedOrderIds = new Set<string>();
    const matchedDeliveredOrderIds = new Set<string>();

    product.productIds.forEach((prodId) => {
      const vOrders = validOrdersCountByProduct.get(prodId);
      if (vOrders) vOrders.forEach((id) => matchedOrderIds.add(id));
      const dOrders = deliveredOrdersCountByProduct.get(prodId);
      if (dOrders) dOrders.forEach((id) => matchedDeliveredOrderIds.add(id));
    });

    const validOrders = matchedOrderIds.size;
    const deliveredOrders = matchedDeliveredOrderIds.size;

    allCampaignsByAccount.forEach((accData) => {
      const matchedSet = matchedCampaignsByAccount.get(accData.accountName)!;
      const matched = accData.campaigns.filter((c: any) => {
        const campaignKey = c.campaign_id || c.id;
        if (matchedSet.has(campaignKey)) return false;
        const cName = (c.campaign_name || '').toLowerCase();
        const isMatch = cName.includes(tCode) || cName.includes(`[${tCode}]`);
        if (isMatch) matchedSet.add(campaignKey);
        return isMatch;
      });

      const totalSpend = matched.reduce((sum: number, c: any) => sum + (Number(c.spend) || 0), 0);
      const totalMessages = matched.reduce((sum: number, c: any) => sum + (Number(c.messages) || 0), 0);

      if (matched.length > 0 || totalSpend > 0) {
        const cpa = validOrders > 0 ? totalSpend / validOrders : totalSpend > 0 ? -1 : 0;
        const netCpo = deliveredOrders > 0 ? totalSpend / deliveredOrders : totalSpend > 0 ? -1 : 0;

        finalReport.push({
          productId: product.trackingCode,
          productName: product.productNames.join(' + '),
          accountName: accData.accountName,
          trackingCode: product.trackingCode,
          matchedCampaigns: matched.length,
          messages: totalMessages,
          totalSpend,
          validOrdersCount: validOrders,
          deliveredOrdersCount: deliveredOrders,
          cpa,
          netCpo,
        });
      }
    });
  });

  finalReport.sort((a, b) => b.totalSpend - a.totalSpend);

  let reportText = `📊 *تحديث تقارير التكلفة (CPO) اليومية (أرشفة تلقائية بالخلفية)*\n📅 التاريخ: ${dateDisplay}\n⏰ الوقت: ${timeStr}\n\n`;
  if (finalReport.length > 0) {
    finalReport.forEach((row) => {
      const formattedSpend = row.totalSpend.toFixed(2) + '$';
      const formattedCpa = row.cpa === -1 ? '∞' : row.cpa.toFixed(2) + '$';
      const msgs = row.messages || 0;
      const msgsPerOrder =
        row.validOrdersCount > 0 && msgs > 0 ? Number((msgs / row.validOrdersCount).toFixed(1)) : null;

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

    await userRef.collection('reports_archive').add({
      month: yearMonth,
      day: todayStr,
      timestamp: new Date(nowMs),
      data: finalReport,
      summaryText: reportText,
      isAuto: true,
      source: 'server_cron',
    });
  }

  return {
    uid,
    status: 'archived',
    rows: finalReport.length,
    nextArchiveAt: nextTarget,
  };
}

export async function GET(request: Request) {
  try {
    if (!adminDb) {
      return NextResponse.json({ error: 'Firebase Admin DB is not initialized.' }, { status: 500 });
    }

    const { searchParams } = new URL(request.url);
    const force = searchParams.get('force') === 'true';
    const targetUid = searchParams.get('uid');

    let userIds: string[] = [];
    if (targetUid) {
      userIds = [targetUid];
    } else {
      const userDocRefs = await adminDb.collection('users').listDocuments();
      userIds = userDocRefs.map((ref) => ref.id);
    }

    const results = [];
    for (const uid of userIds) {
      try {
        const res = await archiveForUser(uid, force);
        results.push(res);
      } catch (err: any) {
        console.error(`Auto-archive failed for user ${uid}:`, err);
        results.push({ uid, status: 'error', error: err.message });
      }
    }

    return NextResponse.json({ success: true, checkedUsers: userIds.length, results }, { status: 200 });
  } catch (error: any) {
    console.error('Cron Error:', error);
    return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
  }
}
