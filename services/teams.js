const TEAMS_TENANT_ID = process.env.TEAMS_TENANT_ID || '';
const TEAMS_CLIENT_ID = process.env.TEAMS_CLIENT_ID || '';
const TEAMS_CLIENT_SECRET = process.env.TEAMS_CLIENT_SECRET || '';
const TEAMS_USER_ID = process.env.TEAMS_USER_ID || '';

const keySet = () =>
  Boolean(TEAMS_TENANT_ID && TEAMS_CLIENT_ID && TEAMS_CLIENT_SECRET && TEAMS_USER_ID);

const creds = {
  tenantId: TEAMS_TENANT_ID,
  clientId: TEAMS_CLIENT_ID,
  userId: TEAMS_USER_ID,
};

let tokenCache = { accessToken: null, expiresAt: 0 };

async function getAccessToken() {
  if (tokenCache.accessToken && Date.now() < tokenCache.expiresAt - 60000) {
    return tokenCache.accessToken;
  }
  const params = new URLSearchParams({
    client_id: TEAMS_CLIENT_ID,
    client_secret: TEAMS_CLIENT_SECRET,
    scope: 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  });
  const res = await fetch(
    `https://login.microsoftonline.com/${TEAMS_TENANT_ID}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    }
  );
  const json = await res.json();
  if (!res.ok) throw new Error(`Microsoft OAuth error: ${json.error_description || res.status}`);
  tokenCache = {
    accessToken: json.access_token,
    expiresAt: Date.now() + (json.expires_in || 3600) * 1000,
  };
  return json.access_token;
}

async function listOnlineMeetings() {
  const token = await getAccessToken();
  const res = await fetch(
    `https://graph.microsoft.com/v1.0/users/${TEAMS_USER_ID}/onlineMeetings?$select=id,joinWebUrl,subject,startDateTime,endDateTime&$top=50&$orderby=startDateTime desc`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const json = await res.json();
  if (!res.ok) throw new Error(`Graph error: ${json.error?.message || res.status}`);
  return json.value || [];
}

async function listTranscripts(meetingId) {
  const token = await getAccessToken();
  const res = await fetch(
    `https://graph.microsoft.com/v1.0/users/${TEAMS_USER_ID}/onlineMeetings/${meetingId}/transcripts?$select=id,createdDateTime,transcriptContentUrl,meetingId`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const json = await res.json();
  if (!res.ok) {
    // Some tenants throw on missing permission/transcripts; treat as empty
    if (res.status === 403 || res.status === 404) return [];
    throw new Error(`Graph transcripts error: ${json.error?.message || res.status}`);
  }
  return json.value || [];
}

async function fetchTranscriptContent(meetingId, transcriptId) {
  const token = await getAccessToken();
  const res = await fetch(
    `https://graph.microsoft.com/v1.0/users/${TEAMS_USER_ID}/onlineMeetings/${meetingId}/transcripts/${transcriptId}/content`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) throw new Error(`Graph transcript content error: ${res.status}`);
  return res.text();
}

module.exports = {
  keySet,
  creds,
  getAccessToken,
  listOnlineMeetings,
  listTranscripts,
  fetchTranscriptContent,
};