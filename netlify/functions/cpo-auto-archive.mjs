export default async (_req, context) => {
  const siteUrl =
    context?.site?.url ||
    process.env.URL ||
    process.env.DEPLOY_PRIME_URL ||
    '';

  if (!siteUrl) {
    console.error('[cpo-auto-archive] Missing site URL');
    return;
  }

  const endpoint = `${siteUrl.replace(/\/$/, '')}/api/cron/cpo-alert`;
  try {
    const res = await fetch(endpoint, { method: 'GET' });
    const text = await res.text();
    console.log(`[cpo-auto-archive] ${res.status}:`, text.slice(0, 300));
  } catch (err) {
    console.error('[cpo-auto-archive] Request failed:', err);
  }
};

export const config = {
  schedule: '*/5 * * * *',
};
