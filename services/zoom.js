const crypto = require('crypto');

const ZOOM_CLIENT_ID = process.env.ZOOM_CLIENT_ID || '';
const ZOOM_CLIENT_SECRET = process.env.ZOOM_CLIENT_SECRET || '';
const ZOOM_ACCOUNT_ID = process.env.ZOOM_ACCOUNT_ID || '';
const ZOOM_WEBHOOK_SECRET = process.env.ZOOM_WEBHOOK_SECRET || '';

const keySet = () => Boolean(ZOOM_CLIENT_ID && ZOOM_CLIENT_SECRET && ZOOM_ACCOUNT_ID);
const creds = { clientId: ZOOM_CLIENT_ID, clientSecret: ZOOM_CLIENT_SECRET, accountId: ZOOM_ACCOUNT_ID };

let tokenCache = { accessToken: null, expiresAt: 0 };

async function getAccessToken() {
  if (tokenCache.accessToken && Date.now() < tokenCache.expiresAt - 60000) {
    return tokenCache.accessToken;
  }

  const basic = Buffer.from(`${ZOOM_CLIENT_ID}:${ZOOM_CLIENT_SECRET}`).toString('base64');
  const params = new URLSearchParams({
    grant_type: 'account_credentials',
    account_id: ZOOM_ACCOUNT_ID,
  });

  const res = await fetch('https://zoom.us/oauth/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });

  const json = await res.json();
  if (!res.ok) throw new Error(`Zoom OAuth error: ${json.error || res.status}`);

  tokenCache = {
    accessToken: json.access_token,
    expiresAt: Date.now() + (json.expires_in || 3600) * 1000,
  };
  return json.access_token;
}

async function listRecordings({ from, to, daysBack } = {}) {
  const token = await getAccessToken();
  const d = new Date();
  const df = (d) => d.toISOString().slice(0, 10);
  const fromDate = from || df(new Date(d.getTime() - (daysBack || 7) * 86400000));
  const toDate = to || df(d);

  const url = `https://api.zoom.us/v2/users/me/recordings?from=${fromDate}&to=${toDate}&page_size=300`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const json = await res.json();
  if (!res.ok) throw new Error(`Zoom API error: ${json.message || res.status}`);
  return json.meetings || [];
}

async function downloadTranscript(downloadUrl) {
  const token = await getAccessToken();
  const res = await fetch(downloadUrl, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Download failed: ${res.status}`);
  return res.text();
}

function verifyWebhook(body, signature) {
  if (!ZOOM_WEBHOOK_SECRET) return false;
  const expected = crypto
    .createHmac('sha256', ZOOM_WEBHOOK_SECRET)
    .update(body)
    .digest('hex');
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

function handleVerificationRequest(body) {
  if (body.event === 'endpoint.url_validation' && body.payload?.plainToken) {
    const hash = crypto
      .createHmac('sha256', ZOOM_WEBHOOK_SECRET)
      .update(body.payload.plainToken)
      .digest('hex');
    return { plainTextToken: hash };
  }
  return null;
}

module.exports = {
  keySet,
  creds,
  getAccessToken,
  listRecordings,
  downloadTranscript,
  verifyWebhook,
  handleVerificationRequest,
};