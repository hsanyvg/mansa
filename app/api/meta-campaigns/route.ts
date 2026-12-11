import { NextResponse } from 'next/server';

export async function POST(request: Request) {
  try {
    const { accessToken, adAccountId, since, until } = await request.json();

    if (!accessToken || !adAccountId) {
      return NextResponse.json({ error: 'Missing accessToken or adAccountId' }, { status: 400 });
    }

    // Determine the time_range query parameter
    let timeRangeQuery = '';
    if (since && until) {
      timeRangeQuery = `&time_range={'since':'${since}','until':'${until}'}`;
    } else {
      timeRangeQuery = `&date_preset=maximum`;
    }

    // Fetch campaigns and their insights
    // We use insights level to get the spend
    // Facebook API endpoint: 
    // GET /act_{adAccountId}/campaigns?fields=name,insights{spend}&limit=500
    // Format the adAccountId to ensure it starts with act_
    const formattedAdAccountId = adAccountId.startsWith('act_') ? adAccountId : `act_${adAccountId}`;

    const insightsUrl = `https://graph.facebook.com/v19.0/${formattedAdAccountId}/insights?level=campaign&fields=campaign_name,campaign_id,spend,actions&limit=500${timeRangeQuery}&access_token=${accessToken}`;
    const statusUrl = `https://graph.facebook.com/v19.0/${formattedAdAccountId}/campaigns?fields=id,status,effective_status&limit=500&access_token=${accessToken}`;

    const [insightsRes, statusRes] = await Promise.all([
      fetch(insightsUrl),
      fetch(statusUrl).catch(() => null),
    ]);
    const data = await insightsRes.json();

    if (data.error) {
      console.error('Meta API Error:', data.error);
      return NextResponse.json({ error: data.error.message }, { status: 400 });
    }

    // Build map of campaign_id -> effective_status (ACTIVE, PAUSED, ARCHIVED, etc.)
    const statusMap = new Map<string, string>();
    if (statusRes && statusRes.ok) {
      try {
        let statusJson = await statusRes.json();
        let pageCount = 0;
        while (statusJson && Array.isArray(statusJson.data) && pageCount < 4) {
          for (const c of statusJson.data) {
            if (c?.id) {
              statusMap.set(String(c.id), String(c.effective_status || c.status || 'UNKNOWN').toUpperCase());
            }
          }
          pageCount++;
          const nextUrl = statusJson.paging?.next;
          if (!nextUrl || pageCount >= 4) break;
          const nextRes = await fetch(nextUrl).catch(() => null);
          if (!nextRes || !nextRes.ok) break;
          statusJson = await nextRes.json();
        }
      } catch (e) {
        console.warn('Could not parse campaign statuses:', e);
      }
    }

    const extractMessagesCount = (actions: any[] | undefined): number => {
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
    };

    // data.data contains an array of campaign insights
    const campaigns = (data.data || []).map((insight: any) => {
      const effectiveStatus = statusMap.get(String(insight.campaign_id)) || 'UNKNOWN';
      return {
        campaign_id: insight.campaign_id,
        campaign_name: insight.campaign_name,
        spend: parseFloat(insight.spend || '0'),
        messages: extractMessagesCount(insight.actions),
        effective_status: effectiveStatus,
        isActive: effectiveStatus === 'ACTIVE',
      };
    });

    // Pagination (if more than 500 campaigns) - keeping it simple for now, usually 500 is enough for active insights
    
    return NextResponse.json({ campaigns });
  } catch (error: any) {
    console.error('Error fetching meta campaigns:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
