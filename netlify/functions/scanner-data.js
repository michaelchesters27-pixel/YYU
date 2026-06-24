const { json, supabaseRequest, verifyUserFromBearer, activeAccessForEmail, validPreview, verifyAdminToken } = require('./_shared');


function sanitizeZoneReason(reason) {
  let text = String(reason || '');
  text = text.replace(/Active-zone memory:[\s\S]*?before removing this best active (?:demand|supply)\.\s*/gi, ' ');
  text = text.replace(/Waiting for 2 closed M5 candles (?:below|above) [\d.,-]+ before removing this best active (?:demand|supply)\.\s*/gi, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

function cleanZones(zones) {
  return Array.isArray(zones) ? zones.map(z => ({ ...z, reason: sanitizeZoneReason(z?.reason || '') })) : [];
}

async function readOptionalLiveState() {
  const symbol = encodeURIComponent('XAU/USD');
  const candidates = [
    `xau_live_price_state?select=*&symbol=eq.${symbol}&order=updated_at.desc&limit=1`,
    `xau_websocket_live_state?select=*&symbol=eq.${symbol}&order=updated_at.desc&limit=1`,
    `xau_live_state?select=*&symbol=eq.${symbol}&order=updated_at.desc&limit=1`,
  ];
  for (const path of candidates) {
    try {
      const rows = await supabaseRequest(path);
      if (Array.isArray(rows) && rows[0]) return rows[0];
    } catch (_) {}
  }
  return null;
}

async function isAllowed(event) {
  const adminToken = event.headers['x-admin-token'] || '';
  if (adminToken && verifyAdminToken(adminToken)) {
    return { ok: true, type: 'admin', email: 'admin' };
  }
  const previewToken = event.headers['x-preview-token'] || '';
  if (previewToken) {
    const preview = await validPreview(previewToken);
    if (preview) return { ok: true, type: 'preview', email: preview.email };
  }
  const user = await verifyUserFromBearer(event.headers.authorization || '');
  if (user?.email) {
    const sub = await activeAccessForEmail(user.email);
    if (sub) return { ok: true, type: 'subscriber', email: user.email };
    return { ok: false, message: 'Your subscription is not active. Start the 7 Day Trial for £1 to unlock the scanner.' };
  }
  return { ok: false, message: 'Access required. Start the 7 Day Trial for £1 or login with an active account.' };
}

exports.handler = async function (event) {
  try {
    const access = await isAllowed(event);
    if (!access.ok) return json(401, { allowed: false, message: access.message });
    const futureCutoff = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const cutoffFilter = `created_at=lte.${encodeURIComponent(futureCutoff)}`;
    const validScanFilter = `${cutoffFilter}&scan_key=not.is.null`;
    const latestRows = await supabaseRequest(`xau_smart_money_scans?select=*&${validScanFilter}&order=created_at.desc&limit=1`);
    const latest = Array.isArray(latestRows) ? latestRows[0] : null;
    let zones = [];
    let lockedZones = [];
    if (latest?.id) {
      zones = cleanZones(await supabaseRequest(`xau_smart_money_zones?select=*&scan_id=eq.${encodeURIComponent(latest.id)}&order=type.asc,score.desc&limit=16`));
      lockedZones = cleanZones(await supabaseRequest('xau_smart_money_trading_zones?select=*&order=type.asc').catch(() => []));
    }
    const history = await supabaseRequest(`xau_smart_money_scans?select=scan_key,created_at,verdict,mtf_bias,market_state,institutional_confidence,confidence,price&${validScanFilter}&order=created_at.desc&limit=240`);
    const timerHistory = await supabaseRequest(`xau_smart_money_scans?select=scan_key,created_at,m5_bos_level,m5_choch_level&${validScanFilter}&order=created_at.desc&limit=360`);
    const live = await readOptionalLiveState();
    return json(200, { allowed: true, access_type: access.type, latest, zones, lockedZones, history, timerHistory, live });
  } catch (err) {
    return json(500, { error: err.message || 'Scanner data failed.' });
  }
};
