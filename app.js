const state = {
  config: null,
  health: null,
  scan: null,
  zones: [],
  lockedZones: [],
  history: [],
  lastLoaded: null,
  loading: false,
  liquidityOpen: false,
  zoneGuideOpen: false,
  fibDetailsOpen: false,
  lastFibAlarmSignature: '',
  timerHistory: [],
  live: null,
};

const $ = (id) => document.getElementById(id);
const content = $('content');
const errorBox = $('error');


function updateLiveClock() {
  const el = $('liveClock');
  if (!el) return;
  const now = new Date();
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  }).format(now);
  el.textContent = formatted;
}
updateLiveClock();
setInterval(updateLiveClock, 1000);


function sanitizeZoneReason(reason) {
  let text = String(reason || '');
  text = text.replace(/Active-zone memory:[\s\S]*?before removing this best active (?:demand|supply)\.\s*/gi, ' ');
  text = text.replace(/Waiting for 2 closed M5 candles (?:below|above) [\d.,-]+ before removing this best active (?:demand|supply)\.\s*/gi, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

function fmt(n, d = 2) {
  if (n === null || n === undefined || n === '') return '—';
  const x = Number(n);
  return Number.isFinite(x) ? x.toLocaleString(undefined, { maximumFractionDigits: d }) : '—';
}
function money(n) {
  if (n === null || n === undefined || n === '') return '—';
  const x = Number(n);
  return Number.isFinite(x) ? `$${fmt(x, 2)}` : '—';
}
function score(n) { return Number.isFinite(Number(n)) ? `${Math.round(Number(n))}/100` : '—'; }
function pct(n) { return `${Math.round(Number(n) || 0)}%`; }

function historyBucketKey(row) {
  // Display history is bucketed by the actual scan time first.
  // Older duplicate rows may have different scan_key values, so using scan_key first can still show duplicates.
  const d = new Date(row?.created_at || 0);
  if (!Number.isNaN(d.getTime())) {
    d.setUTCSeconds(0, 0);
    d.setUTCMinutes(Math.floor(d.getUTCMinutes() / 5) * 5);
    return d.toISOString();
  }
  if (row?.scan_key) return row.scan_key;
  return `${row?.created_at || ''}|${row?.price || ''}|${row?.verdict || ''}`;
}

function dedupeHistory(rows) {
  const seen = new Set();
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = historyBucketKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

function dt(v) {
  if (!v) return '—';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London',
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hour12: false,
    }).format(new Date(v));
  } catch { return '—'; }
}

function timeAgo(v) {
  if (!v) return 'Updated —';
  try {
    const then = new Date(v);
    const now = new Date();
    const diffMs = now - then;
    if (!Number.isFinite(diffMs)) return 'Updated —';
    const mins = Math.max(0, Math.round(diffMs / 60000));
    if (mins <= 0) return 'Updated just now';
    if (mins === 1) return 'Updated 1 min ago';
    if (mins < 60) return `Updated ${mins} mins ago`;
    const hrs = Math.round(mins / 60);
    if (hrs === 1) return 'Updated 1 hr ago';
    if (hrs < 24) return `Updated ${hrs} hrs ago`;
    const days = Math.round(hrs / 24);
    return days === 1 ? 'Updated 1 day ago' : `Updated ${days} days ago`;
  } catch { return 'Updated —'; }
}

function compactDurationSince(v) {
  if (!v) return '—';
  try {
    const then = new Date(v);
    const now = new Date();
    const diffMs = now - then;
    if (!Number.isFinite(diffMs)) return '—';
    const mins = Math.max(0, Math.round(diffMs / 60000));
    if (mins <= 0) return 'just now';
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    if (hrs < 24) return rem ? `${hrs}h ${rem}m` : `${hrs}h`;
    const days = Math.floor(hrs / 24);
    const remHrs = hrs % 24;
    return remHrs ? `${days}d ${remHrs}h` : `${days}d`;
  } catch { return '—'; }
}
function levelStabilityText(changedAt) {
  const compact = compactDurationSince(changedAt);
  if (compact === '—') return 'timing pending';
  if (compact === 'just now') return 'changed just now';
  return `unchanged ${compact}`;
}
function titleCaseDirection(v) {
  const s = String(v || '').toLowerCase();
  if (s.includes('bear')) return 'Bearish';
  if (s.includes('bull')) return 'Bullish';
  return 'Neutral';
}


function sameLevel(a, b, tolerance = 0.02) {
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  return Math.abs(x - y) <= tolerance;
}
function levelChangedAtFromHistory(currentValue, fieldName, fallbackTime) {
  const rows = Array.isArray(state.timerHistory) && state.timerHistory.length
    ? state.timerHistory
    : (Array.isArray(state.history) ? state.history : []);
  if (!Number.isFinite(Number(currentValue)) || !rows.length) return fallbackTime || null;

  let changedAt = fallbackTime || null;
  let sawComparableRow = false;
  for (const row of rows) {
    if (!row || !(fieldName in row)) continue;
    sawComparableRow = true;
    if (sameLevel(row[fieldName], currentValue)) {
      changedAt = row.created_at || changedAt;
    } else {
      break;
    }
  }
  return sawComparableRow ? changedAt : (fallbackTime || null);
}

function dist(n) {
  if (n === null || n === undefined || n === '') return '—';
  const x = Number(n);
  return Number.isFinite(x) ? `$${fmt(Math.abs(x), 2)} away` : '—';
}
function esc(v) { return String(v ?? '').replace(/[&<>'"]/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', "'":'&#39;', '"':'&quot;' }[ch])); }
function badgeClass(v) {
  const s = String(v || '').toLowerCase();
  if (s.includes('wait') || s.includes('watch') || s.includes('hunt') || s.includes('neutral') || s.includes('mixed') || s.includes('not ready') || s.includes('context weak') || s.includes('target too close')) return 'warn';
  if (s.includes('bear') || s.includes('sell') || s.includes('supply') || s === 'false') return 'bad';
  if (s.includes('bull') || s.includes('buy') || s.includes('demand') || s === 'true') return 'good';
  return 'neutral';
}
function marketDirection(scan = {}, mtf = {}, execution = {}) {
  const ctx = execution?.context || {};
  const rawBias = String(ctx.mtfBias || mtf.bias || scan.mtf_bias || scan.market_state || '').toLowerCase();
  if (rawBias.includes('bear')) return 'bearish';
  if (rawBias.includes('bull')) return 'bullish';
  const bull = Number(ctx.bullPct ?? mtf.bullPct ?? scan.bull_score ?? 0);
  const bear = Number(ctx.bearPct ?? mtf.bearPct ?? scan.bear_score ?? 0);
  if (bear >= 60 && bear > bull + 10) return 'bearish';
  if (bull >= 60 && bull > bear + 10) return 'bullish';
  const broad = String(scan.raw?.broad_machine_verdict || scan.verdict || '').toLowerCase();
  if (broad.includes('sell') || broad.includes('bear')) return 'bearish';
  if (broad.includes('buy') || broad.includes('bull')) return 'bullish';
  return 'neutral';
}
function smartMoneyTargetMatchesBias(target, direction) {
  if (!target) return false;
  const dir = String(direction || '').toLowerCase();
  const side = String(target.side || '').toLowerCase();
  const objective = String(target.objective || '').toLowerCase();
  if (dir === 'bearish') return side === 'downside' || objective.includes('sell-side') || objective.includes('demand');
  if (dir === 'bullish') return side === 'upside' || objective.includes('buy-side') || objective.includes('supply');
  return true;
}
function smartMoneyNoTargetMessage(targets, direction) {
  const reason = targets?.no_primary_reason;
  if (reason) return reason;
  const dir = String(direction || '').toLowerCase();
  if (dir === 'bearish') return 'Bearish bias: no clean downside Smart Money Target on this scan. Do not treat buy-side liquidity above price as the sell target. Wait for retest or fresh sell-side liquidity.';
  if (dir === 'bullish') return 'Bullish bias: no clean upside Smart Money Target on this scan. Do not treat sell-side liquidity below price as the buy target. Wait for retest or fresh buy-side liquidity.';
  return 'No clear Smart Money Target yet. The machine needs a fresh scan with clean directional liquidity.';
}
function confidenceClass(n, direction) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 'neutral';
  const dir = String(direction || '').toLowerCase();
  if (x >= 85) {
    if (dir === 'bearish') return 'bad flash';
    if (dir === 'bullish') return 'good flash';
    return 'warn';
  }
  if (x >= 70) {
    if (dir === 'bearish') return 'bad';
    if (dir === 'bullish') return 'good';
    return 'warn';
  }
  if (x >= 60) return 'warn';
  return 'neutral';
}
function executionTone(execution, verdict) {
  const status = String(execution?.status || '').toLowerCase();
  const direction = String(execution?.direction || '').toLowerCase();
  const s = String(verdict || '').toLowerCase();
  if (status === 'ready' || s.includes('m5 buy ready') || s.includes('m5 sell ready')) {
    if (direction === 'sell' || s.includes('sell')) return 'bad';
    if (direction === 'buy' || s.includes('buy')) return 'good';
    return 'warn';
  }
  if (status === 'watch' || status === 'setup building' || status === 'wait') return 'warn';
  if (s.includes('wait') || s.includes('watch') || s.includes('target too close') || s.includes('pullback') || s.includes('context weak') || s.includes('not ready') || s.includes('break watch') || s.includes('retest watch')) return 'warn';
  return badgeClass(verdict);
}
function cleanTraderMessage(scan, execution, broadVerdict, zoneContext = null) {
  if (!scan || !Object.keys(scan).length) return 'No update yet. The board will fill automatically as soon as the next market read is ready.';
  const ctx = execution?.context || {};
  const bias = String(ctx.mtfBias || scan.mtf_bias || scan.market_state || '').toLowerCase();
  const focusLine = zoneContext?.focusText
    ? `Best active zone focus: ${zoneContext.focusText}.`
    : (execution?.nearest_zone_focus ? `Closest zone: ${String(execution.nearest_zone_focus.type || '').toUpperCase()} ${money(execution.nearest_zone_focus.low)} – ${money(execution.nearest_zone_focus.high)} (${execution.nearest_zone_focus.relation || 'focus'}).` : '');
  const action = zoneContext?.actionOverride || execution?.action || 'Wait for the next closed M5 candle.';
  const reason = zoneContext?.reasonOverride || execution?.reason || '';
  const biasLine = bias ? `Bias: ${bias.toUpperCase()}.` : (broadVerdict && broadVerdict !== '—' ? `Broad read: ${broadVerdict}.` : '');
  return [biasLine, focusLine, action, reason].filter(Boolean).join(' ');
}

function normalizeZone(z = null) {
  if (!z) return null;
  const low = Number(z.low);
  const high = Number(z.high);
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  return { ...z, low: Math.min(low, high), high: Math.max(low, high), type: String(z.type || '').toLowerCase() };
}

function zoneRelation(price, zone) {
  const p = Number(price);
  const z = normalizeZone(zone);
  if (!Number.isFinite(p) || !z) return { relation: 'unknown', distance: Infinity };
  if (p >= z.low && p <= z.high) return { relation: 'inside', distance: 0 };
  if (p < z.low) return { relation: 'above', distance: z.low - p }; // zone is above price
  return { relation: 'below', distance: p - z.high }; // zone is below price
}

function activeZoneContext(price, bestDemand, bestSupply, execution = {}) {
  const demand = normalizeZone(bestDemand);
  const supply = normalizeZone(bestSupply);
  const p = Number(price);
  const demandRel = zoneRelation(p, demand);
  const supplyRel = zoneRelation(p, supply);
  const currentAction = String(execution?.action || '').toLowerCase();
  const currentVerdict = String(execution?.verdict || '').toLowerCase();
  const sellContext = currentAction.includes('sell') || currentVerdict.includes('sell');
  const buyContext = currentAction.includes('buy') || currentVerdict.includes('buy');

  if (demand && demandRel.relation === 'inside') {
    return {
      priceLocation: 'inside best active demand',
      focusText: `DEMAND ${money(demand.low)} – ${money(demand.high)} / inside best active demand`,
      actionOverride: sellContext
        ? 'Do not sell yet. Price is inside best active demand. Wait for demand to fail with two proper M5 closes below it, or wait for bullish rejection if demand holds.'
        : null,
      reasonOverride: sellContext
        ? 'Best active demand has priority over locked-zone text. Selling directly into active demand is lower quality.'
        : null,
    };
  }

  if (supply && supplyRel.relation === 'inside') {
    return {
      priceLocation: 'inside best active supply',
      focusText: `SUPPLY ${money(supply.low)} – ${money(supply.high)} / inside best active supply`,
      actionOverride: buyContext
        ? 'Do not buy yet. Price is inside best active supply. Wait for supply to fail with two proper M5 closes above it, or wait for bearish rejection if supply holds.'
        : null,
      reasonOverride: buyContext
        ? 'Best active supply has priority over locked-zone text. Buying directly into active supply is lower quality.'
        : null,
    };
  }

  const candidates = [
    demand ? { zone: demand, rel: demandRel, label: 'DEMAND' } : null,
    supply ? { zone: supply, rel: supplyRel, label: 'SUPPLY' } : null,
  ].filter(Boolean).sort((a, b) => a.rel.distance - b.rel.distance);
  const closest = candidates[0];
  if (closest) {
    const relationText = closest.rel.relation === 'below' ? 'closest below' : closest.rel.relation === 'above' ? 'closest above' : closest.rel.relation;
    return {
      priceLocation: demand && supply ? 'between best active zones' : `near best active ${String(closest.zone.type || closest.label).toLowerCase()}`,
      focusText: `${closest.label} ${money(closest.zone.low)} – ${money(closest.zone.high)} / ${relationText}`,
      actionOverride: null,
      reasonOverride: null,
    };
  }

  return {
    priceLocation: execution?.price_location || '—',
    focusText: null,
    actionOverride: null,
    reasonOverride: null,
  };
}

function copilotCommand(execution = {}, verdict = '') {
  const direct = String(execution?.copilot_command || '').trim().toUpperCase();
  if (direct) return direct.replace(/VALID/g, '').replace(/\s+/g, ' ').trim();
  const text = `${verdict || ''} ${execution?.action || ''} ${execution?.reason || ''}`.toLowerCase();
  const direction = String(execution?.direction || '').toLowerCase();
  const status = String(execution?.status || '').toLowerCase();
  if (status === 'ready' && direction === 'sell') return 'SELL NOW';
  if (status === 'ready' && direction === 'buy') return 'BUY NOW';
  if (text.includes('do not chase') || text.includes('target too close')) return 'DO NOT CHASE';
  if (status === 'setup building' && direction === 'sell') return 'SELL SETUP FORMING';
  if (status === 'setup building' && direction === 'buy') return 'BUY SETUP FORMING';
  if (text.includes('retest') || text.includes('break watch') || status === 'watch') return 'GET READY';
  return 'WAIT';
}

function commandTone(command, execution = {}) {
  const cmd = String(command || '').toUpperCase();
  const direction = String(execution?.direction || '').toLowerCase();
  if (cmd === 'SELL NOW' || (cmd.includes('SELL') && direction === 'sell')) return 'bad';
  if (cmd === 'BUY NOW' || (cmd.includes('BUY') && direction === 'buy')) return 'good';
  if (cmd === 'DO NOT CHASE' || cmd === 'GET READY' || cmd.includes('FORMING') || cmd === 'WAIT') return 'warn';
  return 'neutral';
}

function livePriceValue(scan = {}, live = null) {
  const candidates = [
    live?.price,
    live?.last_price,
    live?.bid,
    live?.mid,
    live?.close,
    scan.raw?.live_reference_price,
    scan.raw?.decision_price,
    scan.price,
  ];
  for (const v of candidates) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function liveUpdatedAt(scan = {}, live = null) {
  return live?.updated_at || live?.created_at || live?.timestamp || scan.raw?.generated_at || scan.created_at || null;
}

function liveStatusText(scan = {}, live = null) {
  const liveAt = liveUpdatedAt(scan, live);
  const hasWs = !!live && Number.isFinite(Number(livePriceValue(scan, live)));
  if (!hasWs) return 'M5 fallback';
  try {
    const age = Date.now() - new Date(liveAt).getTime();
    if (Number.isFinite(age) && age <= 15000) return 'LIVE';
    if (Number.isFinite(age) && age <= 60000) return 'slow live';
  } catch (_) {}
  return 'stale live';
}

function priceMoveArrow(live = null) {
  const p = Number(live?.price ?? live?.last_price ?? live?.bid ?? live?.mid);
  const prev = Number(live?.previous_price ?? live?.prev_price ?? live?.last_close);
  if (!Number.isFinite(p) || !Number.isFinite(prev) || sameLevel(p, prev, 0.01)) return '•';
  return p > prev ? '▲' : '▼';
}


function liveDirectionText(live = null) {
  const p = Number(live?.price ?? live?.last_price ?? live?.bid ?? live?.mid);
  const prev = Number(live?.previous_price ?? live?.prev_price ?? live?.last_close);
  if (!Number.isFinite(p) || !Number.isFinite(prev) || sameLevel(p, prev, 0.01)) return 'flat';
  return p > prev ? 'rising' : 'falling';
}

function zoneRangeText(z) {
  const n = normalizeZone(z);
  return n ? `${money(n.low)} – ${money(n.high)}` : '—';
}

function zoneStatus(z) {
  const raw = `${z?.status || ''} ${z?.lock_status || ''}`.toLowerCase();
  if (raw.includes('broken') || raw.includes('failed')) return 'broken';
  if (raw.includes('pierced') || raw.includes('breach')) return 'pierced';
  if (raw.includes('inactive') || raw.includes('expired')) return 'inactive';
  return 'active';
}

function closestZoneOfType(zones = [], type = '', price = null) {
  const p = Number(price);
  const wanted = String(type || '').toLowerCase();
  const cleaned = (Array.isArray(zones) ? zones : [])
    .map(normalizeZone)
    .filter(z => z && z.type === wanted);
  if (!cleaned.length) return null;
  if (!Number.isFinite(p)) return cleaned.sort((a, b) => Number(b.score || 0) - Number(a.score || 0))[0];
  return cleaned
    .map(z => ({ z, rel: zoneRelation(p, z) }))
    .sort((a, b) => a.rel.distance - b.rel.distance || Number(b.z.score || 0) - Number(a.z.score || 0))[0].z;
}

function zoneLiveRelation(price, z, label = 'Zone') {
  const n = normalizeZone(z);
  const p = Number(price);
  if (!n || !Number.isFinite(p)) return 'not available';
  const status = zoneStatus(n);
  const rel = zoneRelation(p, n).relation;
  if (rel === 'inside') {
    if (status === 'broken') return `inside broken ${label} — reclaim attempt`;
    if (status === 'pierced') return `inside pierced ${label}`;
    return `inside ${label}`;
  }
  if (label === 'Demand') {
    if (rel === 'below') return status === 'broken' ? 'below broken Demand — waiting retest' : 'below Demand — danger / possible break';
    return status === 'broken' ? 'above broken Demand' : 'below price / support area';
  }
  if (label === 'Supply') {
    if (rel === 'above') return status === 'broken' ? 'above broken Supply — waiting retest' : 'above Supply — danger / possible break';
    return status === 'broken' ? 'below broken Supply' : 'above price / resistance area';
  }
  return rel;
}

function zoneNearness(price, z) {
  const n = normalizeZone(z);
  const p = Number(price);
  if (!n || !Number.isFinite(p)) return 'unknown';
  const rel = zoneRelation(p, n);
  if (rel.relation === 'inside') return 'inside';
  // XAUUSD M5 execution: keep the live co-pilot sensitive enough to warn before the zone.
  if (rel.distance <= 2) return 'very close';
  if (rel.distance <= 5) return 'close';
  if (rel.distance <= 10) return 'approaching';
  return 'away';
}

function liveZoneCommand({ scan = {}, execution = {}, baseCommand = '', live = null, closestDemand = null, closestSupply = null }) {
  const livePrice = livePriceValue(scan, live);
  const dir = liveDirectionText(live);
  const bias = String(execution?.context?.mtfBias || scan.mtf_bias || scan.market_state || '').toLowerCase();
  const demand = normalizeZone(closestDemand);
  const supply = normalizeZone(closestSupply);
  const demandRel = zoneRelation(livePrice, demand);
  const supplyRel = zoneRelation(livePrice, supply);
  const demandStatus = zoneStatus(demand);
  const supplyStatus = zoneStatus(supply);
  const demandNear = zoneNearness(livePrice, demand);
  const supplyNear = zoneNearness(livePrice, supply);
  const base = String(baseCommand || 'WAIT').toUpperCase();

  if (!Number.isFinite(Number(livePrice))) return base || 'WAIT';

  if (bias.includes('bear')) {
    if (demand && demandStatus === 'broken' && demandRel.relation === 'below') {
      return dir === 'rising' ? 'GET READY' : 'DO NOT CHASE';
    }
    if (demand && demandRel.relation === 'inside' && demandStatus !== 'broken') return 'WAIT';
    if (supply && supplyRel.relation === 'inside') return 'SELL SETUP FORMING';
    if (supply && dir === 'rising' && ['very close','close','approaching'].includes(supplyNear)) return 'GET READY';
    if (demand && dir === 'falling' && ['very close','close'].includes(demandNear)) return 'WAIT';
  }

  if (bias.includes('bull')) {
    if (supply && supplyStatus === 'broken' && supplyRel.relation === 'above') {
      return dir === 'falling' ? 'GET READY' : 'DO NOT CHASE';
    }
    if (supply && supplyRel.relation === 'inside' && supplyStatus !== 'broken') return 'WAIT';
    if (demand && demandRel.relation === 'inside') return 'BUY SETUP FORMING';
    if (demand && dir === 'falling' && ['very close','close','approaching'].includes(demandNear)) return 'GET READY';
    if (supply && dir === 'rising' && ['very close','close'].includes(supplyNear)) return 'WAIT';
  }

  return base || 'WAIT';
}

function liveTraderCommentary({ scan = {}, execution = {}, command = '', live = null, closestDemand = null, closestSupply = null }) {
  const livePrice = livePriceValue(scan, live);
  const dir = liveDirectionText(live);
  const bias = String(execution?.context?.mtfBias || scan.mtf_bias || scan.market_state || '').toLowerCase();
  const demand = normalizeZone(closestDemand);
  const supply = normalizeZone(closestSupply);
  const demandRel = zoneRelation(livePrice, demand);
  const supplyRel = zoneRelation(livePrice, supply);
  const demandStatus = zoneStatus(demand);
  const supplyStatus = zoneStatus(supply);
  const demandNear = zoneNearness(livePrice, demand);
  const supplyNear = zoneNearness(livePrice, supply);
  const cmd = String(command || '').toUpperCase();

  if (!Number.isFinite(Number(livePrice))) return 'WAIT — live price is not connected yet. Use the confirmed M5 read only until WebSocket is live.';

  if (bias.includes('bear')) {
    if (demand && demandStatus === 'broken' && demandRel.relation === 'below') {
      if (dir === 'rising') return 'GET READY — price is pulling back toward the underside of broken Demand. This is the retest area. Wait for rejection from underneath.';
      return 'DO NOT CHASE — price is still below broken Demand and moving away from the clean entry. Let it pull back to the underside of Demand.';
    }
    if (demand && demandRel.relation === 'inside' && demandStatus !== 'broken') return 'WAIT — price is testing Demand. Do not sell straight into Demand. Let Demand either hold or properly fail.';
    if (demand && dir === 'falling' && ['very close','close','approaching'].includes(demandNear)) return 'WAIT — price is heading down toward closest Demand. Sellers have control, but Demand is the next reaction area. Do not sell into it late.';
    if (supply && supplyRel.relation === 'inside') return 'SELL SETUP FORMING — price is inside closest Supply in bearish bias. Wait for rejection; if it fails to hold, the sell idea builds.';
    if (supply && dir === 'rising' && ['very close','close','approaching'].includes(supplyNear)) return 'GET READY — price is lifting toward closest Supply. That is the sell-watch area. Do not sell early; wait for rejection.';
  }

  if (bias.includes('bull')) {
    if (supply && supplyStatus === 'broken' && supplyRel.relation === 'above') {
      if (dir === 'falling') return 'GET READY — price is pulling back toward the top side of broken Supply. This is the buy retest area. Wait for rejection from above.';
      return 'DO NOT CHASE — price is above broken Supply and moving away from the clean entry. Let it pull back to the top side of Supply.';
    }
    if (supply && supplyRel.relation === 'inside' && supplyStatus !== 'broken') return 'WAIT — price is testing Supply. Do not buy straight into Supply. Let Supply either hold or properly fail.';
    if (supply && dir === 'rising' && ['very close','close','approaching'].includes(supplyNear)) return 'WAIT — price is heading up toward closest Supply. Buyers have control, but Supply is the next reaction area. Do not buy into it late.';
    if (demand && demandRel.relation === 'inside') return 'BUY SETUP FORMING — price is inside closest Demand in bullish bias. Wait for rejection; if it holds, the buy idea builds.';
    if (demand && dir === 'falling' && ['very close','close','approaching'].includes(demandNear)) return 'GET READY — price is dropping toward closest Demand. That is the buy-watch area. Do not buy early; wait for rejection.';
  }

  if (cmd === 'DO NOT CHASE') return 'DO NOT CHASE — live price is away from the clean zone. Wait for price to come back to a working zone.';
  if (dir === 'rising' && supply) return 'WAIT — price is lifting toward closest Supply. Let it travel to the zone before making a decision.';
  if (dir === 'falling' && demand) return 'WAIT — price is dropping toward closest Demand. Let it travel to the zone before making a decision.';
  return 'WAIT — price is between working zones. Closest Demand and closest Supply are mapped; wait until one of them is tested.';
}

function zoneNameFromLocation(location = '') {
  const s = String(location || '').toLowerCase();
  if (s.includes('demand')) return 'Demand';
  if (s.includes('supply')) return 'Supply';
  if (s.includes('golden')) return 'Golden Zone';
  if (s.includes('premium') || s.includes('red')) return 'Red / Premium Zone';
  return 'the active zone';
}

function liveCopilotMessage({ scan = {}, execution = {}, command = '', zoneContext = null, live = null, closestDemand = null, closestSupply = null }) {
  return liveTraderCommentary({ scan, execution, command, live, closestDemand, closestSupply });
}

function liveCopilotHtml({ scan = {}, execution = {}, command = '', zoneContext = null, live = null, closestDemand = null, closestSupply = null, tone = 'warn' }) {
  const livePrice = livePriceValue(scan, live);
  const status = liveStatusText(scan, live);
  const tick = liveUpdatedAt(scan, live);
  const liveCommand = liveZoneCommand({ scan, execution, baseCommand: command, live, closestDemand, closestSupply });
  const message = liveCopilotMessage({ scan, execution, command: liveCommand, zoneContext, live, closestDemand, closestSupply });
  const arrow = priceMoveArrow(live);
  return `
    <section class="card wideCard liveCopilotCard ${tone}">
      <div class="sectionHead">
        <h2>🗣️ Live Co-Pilot</h2>
        <span class="balancePill ${tone}">${esc(liveCommand || 'WAIT')}</span>
      </div>
      <div class="liveCopilotGrid">
        <div class="liveCommandBox">
          <span>Co-pilot command</span>
          <b class="${tone}">${esc(liveCommand || 'WAIT')}</b>
          <p>${esc(message)}</p>
        </div>
        <div>
          <span>Live WebSocket price</span>
          <b>${livePrice != null ? `${esc(arrow)} ${money(livePrice)}` : '—'}</b>
          <small>Status: ${esc(status)} • Last tick: ${esc(tick ? timeAgo(tick) : '—')}</small>
        </div>
        <div>
          <span>Closest Demand</span>
          <b>${closestDemand ? zoneRangeText(closestDemand) : '—'}</b>
          <small>${esc(zoneLiveRelation(livePrice, closestDemand, 'Demand'))}</small>
        </div>
        <div>
          <span>Closest Supply</span>
          <b>${closestSupply ? zoneRangeText(closestSupply) : '—'}</b>
          <small>${esc(zoneLiveRelation(livePrice, closestSupply, 'Supply'))}</small>
        </div>
        <div>
          <span>Confirmation rule</span>
          <b>M5 + 22s</b>
          <small>Live co-pilot guides. M5 confirms structure.</small>
        </div>
      </div>
    </section>`;
}

function setError(message) {
  if (!message) { errorBox.classList.add('hidden'); errorBox.textContent = ''; return; }
  errorBox.textContent = message;
  errorBox.classList.remove('hidden');
}

async function getJson(url, options = {}) {
  const res = await fetch(url, { cache: 'no-store', ...options });
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }
  if (!res.ok) throw new Error(data?.error || data?.message || text || `Request failed: ${res.status}`);
  return data;
}

function queryParam(name) {
  return new URLSearchParams(window.location.search).get(name) || '';
}
function accessHeaders() {
  const headers = {};
  const previewToken = queryParam('preview_token') || sessionStorage.getItem('xau_smm_preview_token') || '';
  const authToken = localStorage.getItem('xau_smm_auth_token') || '';
  const adminToken = localStorage.getItem('xau_smm_admin_token') || '';
  if (adminToken) headers['x-admin-token'] = adminToken;
  if (previewToken && !adminToken) {
    sessionStorage.setItem('xau_smm_preview_token', previewToken);
    headers['x-preview-token'] = previewToken;
  }
  if (authToken && !adminToken) headers.Authorization = `Bearer ${authToken}`;
  return headers;
}
function setLogoutVisible(visible) {
  const btn = document.getElementById('scannerLogoutBtn');
  if (!btn) return;
  btn.hidden = !visible;
  btn.style.display = visible ? '' : 'none';
}
function showLocked(message) {
  const msg = message || 'Your access is not active. Start the 7 Day Trial for £1 or login with an active account.';
  setLogoutVisible(false);
  setError('');
  content.innerHTML = `<section class="card lockedAccess"><h2>Scanner Locked</h2><p class="muted">${esc(msg)}</p><div class="actionRow"><a class="btn primary" href="trial.html">Start 7 Day Trial</a><a class="btn secondary" href="login.html">Login</a></div></section>`;
}
function logoutScannerSession() {
  localStorage.removeItem('xau_smm_auth_token');
  localStorage.removeItem('xau_smm_admin_token');
  sessionStorage.removeItem('xau_smm_preview_token');
  window.location.href = 'index.html?logout=1';
}
const scannerLogoutBtn = document.getElementById('scannerLogoutBtn');
if (scannerLogoutBtn) scannerLogoutBtn.addEventListener('click', logoutScannerSession);

async function supabaseRest(path) {
  const { supabaseUrl, supabaseAnonKey } = state.config || {};
  if (!supabaseUrl || !supabaseAnonKey) throw new Error('Dashboard setup is incomplete.');
  const url = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/${path}`;
  const res = await fetch(url, {
    cache: 'no-store',
    headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${supabaseAnonKey}`, 'Content-Type': 'application/json' },
  });
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }
  if (!res.ok) throw new Error(data?.message || data?.error || text || `Data request failed ${res.status}`);
  return data;
}

function metric(label, value, tone = 'neutral') {
  return `<div class="card metric"><div class="metricIcon ${tone}">●</div><span>${esc(label)}</span><h3 class="${tone}">${esc(value)}</h3></div>`;
}

function dxyVisualFromScan(scan, goldBias) {
  const saved = scan?.raw?.dxy_visual || null;
  if (saved && typeof saved === 'object') return saved;
  const gb = String(goldBias || 'neutral').toLowerCase();
  return {
    visual_only: true,
    status: 'WAITING',
    message: gb === 'neutral' ? 'No dollar read yet' : 'No dollar read yet',
    tone: 'neutral',
    dxy_direction: 'unknown',
    gold_bias: gb,
    subtitle: 'DXY-style confirmation',
  };
}
function dxyVisualCard(visual) {
  const tone = ['good', 'bad', 'warn', 'neutral'].includes(String(visual?.tone || '')) ? visual.tone : 'neutral';
  const status = visual?.status || 'WAITING';
  const message = visual?.message || 'No dollar read yet';
  const subtitle = visual?.subtitle || 'DXY-style confirmation';
  return `<div class="card dxyCard ${tone}">
    <div class="cardHead dxyHead">
      <span>💵</span>
      <div class="dxyTitleWrap"><span>Dollar Pressure</span><small>${esc(subtitle)}</small></div>
    </div>
    <h3 class="${tone}">${esc(status)}</h3>
    <p>${esc(message)}</p>
    <small class="dxyFoot">Visual confirmation only</small>
  </div>`;
}
function bar(label, value, tone) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  return `<div><div class="barLabel"><span>${esc(label)}</span><b>${Math.round(v)}%</b></div><div class="barTrack"><div class="barFill ${tone}" style="width:${v}%"></div></div></div>`;
}
function zoneCard(z, index) {
  const tone = z.type === 'demand' ? 'good' : 'bad';
  const inactive = z.status !== 'active' ? ' zoneMuted' : '';
  return `<article class="zone${inactive}">
    <div class="zoneTop"><span class="${tone}">#${index + 1} ${esc(String(z.type || '').toUpperCase())}</span><b class="${tone}">${score(z.score)}</b></div>
    <div class="priceRange">${money(z.low)} — ${money(z.high)}</div>
    <p>${esc(sanitizeZoneReason(z.reason || ''))}</p>
    <div class="chips">
      <small>${esc(z.reactions || 0)} reaction(s)</small>
      <small>${esc(z.successful_reactions || 0)} proven</small>
      <small>${esc(z.timeframe || '—')}</small>
      <small class="${badgeClass(z.status)}">${esc(z.status || 'active')}</small>
    </div>
  </article>`;
}

function tradingZoneCard(z, label) {
  const tone = z?.type === 'demand' ? 'good' : 'bad';
  if (!z) {
    return `<article class="tradingZone empty"><span>${esc(label)}</span><h3>Not locked yet</h3><p>This zone has not been locked yet. Check back after the next update.</p></article>`;
  }
  const broken = String(z.status || '').toLowerCase().includes('broken') || String(z.lock_status || '').toLowerCase().includes('broken');
  return `<article class="tradingZone ${tone} ${broken ? 'broken' : ''}">
    <div class="zoneTop"><span>${esc(label)}</span><b class="${broken ? 'warn' : tone}">${esc(broken ? 'BROKEN' : 'LOCKED')}</b></div>
    <div class="priceRange">${money(z.low)} — ${money(z.high)}</div>
    <div class="chips">
      <small>${esc(z.timeframe || '—')}</small>
      <small>${score(z.score)}</small>
      <small>locked ${dt(z.locked_at)}</small>
    </div>
    <p>${esc(z.lock_reason || 'Trader-facing plotting zone. Keep this on TradingView until it breaks or the machine replaces it.')}</p>
  </article>`;
}

function tfBox(row) {
  return `<div class="tfBox">
    <div class="tfTop"><b>${esc(row.timeframe)}</b><span class="${badgeClass(row.bias)}">${esc(row.bias)}</span></div>
    <div class="tfScore">${score(row.confidence)}</div>
    <p>${esc(row.reason || 'mixed conditions')}</p>
    <small>${esc(row.event || 'no structure break')} · ${esc(row.sweep || 'no sweep')}</small><small class="closedNote">Closed candle: ${esc(row.latest_closed_candle ? new Date(row.latest_closed_candle).toLocaleTimeString() : '—')}</small>
  </div>`;
}
function level(label, value) { return `<div><span>${esc(label)}</span><b>${value}</b></div>`; }
function levelWithMeta(label, value, meta = '', tone = 'neutral') {
  const metaHtml = meta ? `<small class="levelMeta ${tone}">${esc(meta)}</small>` : '';
  return `<div><span>${esc(label)}</span><b class="${tone}">${value}${metaHtml}</b></div>`;
}
function structureDirection(structure = {}, fallback = 'neutral') {
  const rawStructure = String(structure?.structure || '').toLowerCase();
  const event = String(structure?.event || '').toLowerCase();
  if (event.includes('bullish bos')) return 'bullish';
  if (event.includes('bearish bos')) return 'bearish';
  if (rawStructure.includes('bullish')) return 'bullish';
  if (rawStructure.includes('bearish')) return 'bearish';
  const fb = String(fallback || '').toLowerCase();
  if (fb.includes('bull')) return 'bullish';
  if (fb.includes('bear')) return 'bearish';
  return 'neutral';
}
function oppositeDirection(direction) {
  if (direction === 'bullish') return 'bearish';
  if (direction === 'bearish') return 'bullish';
  return 'neutral';
}
function structureRead(structure = {}, fallback = 'neutral') {
  if (structure?.structure_read) return String(structure.structure_read);
  const rawStructure = String(structure?.structure || '').toLowerCase();
  const event = String(structure?.event || '').toLowerCase();
  const dir = structureDirection(structure, fallback);
  if (event.includes('bullish choch')) return 'Bearish trend weakening — bullish CHoCH warning';
  if (event.includes('bearish choch')) return 'Bullish trend weakening — bearish CHoCH warning';
  if (event.includes('bullish bos')) return 'Bullish BOS confirmed';
  if (event.includes('bearish bos')) return 'Bearish BOS confirmed';
  if (dir === 'bullish' || rawStructure.includes('bullish')) return 'Bullish structure active';
  if (dir === 'bearish' || rawStructure.includes('bearish')) return 'Bearish structure active';
  return 'Range / structure rebuilding';
}
function structureTone(textOrDirection = '') {
  const s = String(textOrDirection || '').toLowerCase();
  if (s.includes('weakening') || s.includes('rebuilding') || s.includes('warning')) return 'warn';
  if (s.includes('bearish') || s === 'bearish') return 'bad';
  if (s.includes('bullish') || s === 'bullish') return 'good';
  return 'neutral';
}


function numeric(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function addLiquidityPool(pools, { label, price, side, strength = 50, source = 'structure', reason = '', timeframe = '', zone = null }) {
  const p = numeric(price);
  if (p === null) return;
  pools.push({ label, price: p, side, strength, source, reason, timeframe, zone });
}
function liquiditySideLabel(side) {
  return side === 'above' ? 'buy-side liquidity above' : side === 'below' ? 'sell-side liquidity below' : 'liquidity';
}
function proximityTone(distance, pool) {
  const d = Number(distance);
  const strength = Number(pool?.strength || 0);
  if (!Number.isFinite(d)) return 'neutral';
  if (d <= 3 && strength >= 75) return 'bad flash';
  if (d <= 5 && strength >= 65) return 'warn flashSoft';
  if (d <= 8) return 'warn';
  return 'neutral';
}
function collectLiquidityPools(scan, zones, lockedZones, price) {
  const pools = [];
  const analyses = (Array.isArray(scan.raw?.analyses) ? scan.raw.analyses : []).filter(a => a?.timeframe !== ('M' + '1'));
  const targets = scan.smart_money_targets || {};
  addLiquidityPool(pools, { label: 'Previous Day High', price: scan.pdh, side: 'above', strength: 88, source: 'PDH', reason: 'Major buy-side liquidity above yesterday high.' });
  addLiquidityPool(pools, { label: 'Previous Day Low', price: scan.pdl, side: 'below', strength: 88, source: 'PDL', reason: 'Major sell-side liquidity below yesterday low.' });
  addLiquidityPool(pools, { label: 'Nearest Buy-Side Liquidity', price: scan.buy_side_liquidity, side: 'above', strength: 76, source: 'nearest pool', reason: 'Nearest detected upside stop pool from the scanner.' });
  addLiquidityPool(pools, { label: 'Nearest Sell-Side Liquidity', price: scan.sell_side_liquidity, side: 'below', strength: 76, source: 'nearest pool', reason: 'Nearest detected downside stop pool from the scanner.' });

  for (const t of Array.isArray(targets.upside) ? targets.upside : []) {
    addLiquidityPool(pools, { label: t.objective || `${t.timeframe || ''} Buy-Side`, price: t.price, side: 'above', strength: t.source === 'zone' ? 70 : 62 + Math.min(18, Number(t.touches || 1) * 5), source: t.source || 'target', reason: `Upside objective detected by ${t.timeframe || 'machine'} liquidity engine.`, timeframe: t.timeframe || '' });
  }
  for (const t of Array.isArray(targets.downside) ? targets.downside : []) {
    addLiquidityPool(pools, { label: t.objective || `${t.timeframe || ''} Sell-Side`, price: t.price, side: 'below', strength: t.source === 'zone' ? 70 : 62 + Math.min(18, Number(t.touches || 1) * 5), source: t.source || 'target', reason: `Downside objective detected by ${t.timeframe || 'machine'} liquidity engine.`, timeframe: t.timeframe || '' });
  }

  for (const a of analyses) {
    const tf = a.timeframe || '';
    if (a.liquidity?.buySide) addLiquidityPool(pools, { label: `${tf} ${a.liquidity.buySide.type || 'buy-side'}`, price: a.liquidity.buySide.price, side: 'above', strength: 60 + Math.min(25, Number(a.liquidity.buySide.touches || 1) * 7), source: a.liquidity.buySide.type || 'swing/equal high', timeframe: tf, reason: `${tf} buy-side liquidity: stops likely resting above this high.` });
    if (a.liquidity?.sellSide) addLiquidityPool(pools, { label: `${tf} ${a.liquidity.sellSide.type || 'sell-side'}`, price: a.liquidity.sellSide.price, side: 'below', strength: 60 + Math.min(25, Number(a.liquidity.sellSide.touches || 1) * 7), source: a.liquidity.sellSide.type || 'swing/equal low', timeframe: tf, reason: `${tf} sell-side liquidity: stops likely resting below this low.` });
  }

  for (const z of [...(zones || []), ...(lockedZones || [])]) {
    if (!z || String(z.status || z.lock_status || 'active').toLowerCase().includes('broken')) continue;
    const scoreBoost = Math.min(18, Math.max(0, Number(z.score || 50) - 50) / 2);
    if (z.type === 'demand') addLiquidityPool(pools, { label: `${z.timeframe || 'M5'} Liquidity Below Demand`, price: z.low, side: 'below', strength: 70 + scoreBoost, source: 'below demand', reason: 'Buyer stops normally sit below obvious demand/support.', timeframe: z.timeframe || '', zone: z });
    if (z.type === 'supply') addLiquidityPool(pools, { label: `${z.timeframe || 'M5'} Liquidity Above Supply`, price: z.high, side: 'above', strength: 70 + scoreBoost, source: 'above supply', reason: 'Seller stops normally sit above obvious supply/resistance.', timeframe: z.timeframe || '', zone: z });
  }

  const seen = new Set();
  return pools
    .filter(x => x.side === 'above' ? x.price > price : x.price < price)
    .map(x => ({ ...x, distance: Math.abs(x.price - price) }))
    .sort((a, b) => a.distance - b.distance || b.strength - a.strength)
    .filter(x => {
      const key = `${x.side}:${Math.round(x.price * 10) / 10}:${x.label}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
function liquidityScenario(scan, pool, direction, confidence) {
  if (!pool) return { title: 'No meaningful liquidity pool close enough', continuation: 0, rejection: 0, tone: 'neutral', text: 'The machine has no strong nearby liquidity level to judge from the latest scan.' };
  const dir = String(direction || 'neutral');
  const conf = Number(confidence || 0);
  const nearBoost = pool.distance <= 3 ? 12 : pool.distance <= 5 ? 8 : pool.distance <= 8 ? 4 : 0;
  const strengthBoost = Math.max(0, Math.min(15, (Number(pool.strength || 50) - 60) / 2));
  const sameDirection = (pool.side === 'above' && dir === 'bullish') || (pool.side === 'below' && dir === 'bearish');
  const oppositeDirection = (pool.side === 'above' && dir === 'bearish') || (pool.side === 'below' && dir === 'bullish');
  let continuation = 50;
  if (sameDirection) continuation += Math.min(28, (conf - 50) * 0.55) + nearBoost + strengthBoost;
  if (oppositeDirection) continuation -= Math.min(28, (conf - 50) * 0.50) + Math.max(0, strengthBoost - 3);
  if (dir === 'neutral') continuation += (pool.distance <= 5 ? -4 : 0);
  continuation = Math.max(15, Math.min(85, Math.round(continuation)));
  const rejection = 100 - continuation;
  const favoursContinuation = continuation > rejection + 8;
  const favoursRejection = rejection > continuation + 8;
  let title = 'Balanced: wait for confirmation';
  let tone = 'warn';
  if (favoursContinuation) { title = 'Continuation favoured'; tone = dir === 'bearish' ? 'bad' : 'good'; }
  if (favoursRejection) { title = 'Sweep/rejection favoured'; tone = 'warn'; }
  const text = favoursContinuation
    ? `${liquiditySideLabel(pool.side)} is close and institutional pressure is aligned with a push through it. Look for a clean break and hold, not a blind entry into the level.`
    : favoursRejection
      ? `${liquiditySideLabel(pool.side)} is close but institutional pressure is against continuation. Watch for a sweep, rejection candle, then confirmation back away from the pool.`
      : `Liquidity is close, but the confidence/direction mix is not strong enough. Let price show acceptance beyond the level or rejection back inside the range.`;
  return { title, continuation, rejection, tone, text };
}
function liquidityRow(pool, price) {
  const tone = proximityTone(pool.distance, pool);
  return `<article class="liqRow ${tone.includes('flash') ? 'liqFlash' : ''}">
    <div><b>${esc(pool.label)}</b><span>${esc(pool.reason || pool.source || '')}</span></div>
    <div class="liqPrice">${money(pool.price)}</div>
    <div><b class="${tone.replace(' flash','').replace(' flashSoft','')}">${dist(pool.distance)}</b><span>${esc(pool.side === 'above' ? 'Above price' : 'Below price')} · Strength ${score(pool.strength)}</span></div>
  </article>`;
}
function liquidityPanelHtml(scan, zones, lockedZones, direction, confidence) {
  const price = numeric(scan.raw?.live_reference_price ?? scan.raw?.decision_price ?? scan.price);
  if (price === null) return '<section class="card wideCard liquidityCard"><h2>🔍 Gold Liquidity Check</h2><p class="muted">No price available yet. Run a server scan first.</p></section>';
  const pools = collectLiquidityPools(scan, zones, lockedZones, price);
  const above = pools.filter(p => p.side === 'above').slice(0, 6);
  const below = pools.filter(p => p.side === 'below').slice(0, 6);
  const meaningful = pools.find(p => p.distance <= 5 && Number(p.strength || 0) >= 65) || pools[0] || null;
  const scenario = liquidityScenario(scan, meaningful, direction, confidence);
  const alertTone = meaningful ? proximityTone(meaningful.distance, meaningful) : 'neutral';
  return `<section class="card wideCard liquidityCard ${alertTone.includes('flash') ? 'liquidityAlert' : ''}">
    <div class="sectionHead">
      <h2>🔍 Gold Liquidity Check</h2>
      <span class="balancePill ${alertTone.replace(' flash','').replace(' flashSoft','')}">${meaningful ? `${esc(meaningful.label)} · ${dist(meaningful.distance)}` : 'No pool found'}</span>
    </div>
    <div class="liquidityDecision">
      <div>
        <span>Current price</span>
        <b>${money(price)}</b>
      </div>
      <div>
        <span>Institutional pressure</span>
        <b class="${confidenceClass(confidence, direction)}">${esc(String(direction || 'neutral').toUpperCase())} ${score(confidence)}</b>
      </div>
      <div>
        <span>Opinion</span>
        <b class="${scenario.tone}">${esc(scenario.title)}</b>
      </div>
      <div>
        <span>Scenario ranking</span>
        <b>${scenario.continuation}% continuation / ${scenario.rejection}% rejection</b>
      </div>
    </div>
    <p class="liquidityOpinion">${esc(scenario.text)}</p>
    <div class="liquiditySplit">
      <div><h3 class="bad">Buy-side liquidity above</h3>${above.length ? above.map(p => liquidityRow(p, price)).join('') : '<p class="muted emptyNote">No clear upside liquidity detected above price.</p>'}</div>
      <div><h3 class="good">Sell-side liquidity below</h3>${below.length ? below.map(p => liquidityRow(p, price)).join('') : '<p class="muted emptyNote">No clear downside liquidity detected below price.</p>'}</div>
    </div>
    <p class="muted">This is a separate on-demand read. It does not change the existing scanner verdict, zones, or confidence engine.</p>
  </section>`;
}

function fibReadFromScan(scan = {}) {
  const fib = scan?.raw?.fib_read || null;
  const m5 = fib?.reads?.M5 || { timeframe: 'M5', hint: 'Waiting', nearest: null };
  return {
    visual_only: true,
    timeframes: ['M5'],
    bias: fib?.bias || scan.mtf_bias || 'neutral',
    reads: { M5: m5 },
    level_meanings: {
      '61-65': 'Golden Zone — main pullback/retracement reaction area in the direction of bias only',
      '88': '88.6 Big Boys Reaction Area — deep pullback / trap area in the direction of bias only',
      ...(fib?.level_meanings || {}),
    },
    range_rule: fib?.range_rule || 'M5 only. Bias chooses the Fib direction: bullish = swing low to swing high, bearish = swing high to swing low.',
    bias_rule: fib?.bias_rule || 'Fib is bias-controlled. If bias is buy, sell Fib zones are ignored. If bias is sell, buy Fib zones are ignored.',
    rule: fib?.rule || 'M5 Fib only warns when price approaches the 61.8–65 Golden Zone or the 88.6 Big Boys Area that matches the active bias.',
    generated_at: fib?.generated_at || null,
  };
}

function fibZoneTone(key = '') {
  const k = String(key || '').toLowerCase();
  if (k.includes('61') || k.includes('65') || k.includes('golden')) return 'fibGold';
  if (k.includes('88') || k.includes('big boys')) return 'fibGold';
  return 'neutral';
}

function fibTone(read = {}) {
  const reaction = String(read?.reaction?.direction || '').toLowerCase();
  const expected = String(read?.expected_direction || read?.nearest?.expected_direction || '').toLowerCase();
  if (reaction === 'buy' || expected === 'buy') return reaction === 'buy' ? 'good' : fibZoneTone(read?.nearest?.key || read?.hint || '');
  if (reaction === 'sell' || expected === 'sell') return reaction === 'sell' ? 'bad' : fibZoneTone(read?.nearest?.key || read?.hint || '');
  return fibZoneTone(read?.nearest?.key || read?.hint || '');
}
function fibKeyName(key = '') {
  const k = String(key || '');
  if (k.includes('88')) return '88.6 Big Boys Area';
  if (k.includes('61') || k.includes('65')) return '61–65 Golden Zone';
  return k || 'Fib area';
}
function shortFibHint(read = {}) {
  const reaction = read?.reaction || {};
  const reactionDirection = String(reaction.direction || '').toLowerCase();
  const expected = String(read?.expected_direction || read?.nearest?.expected_direction || '').toLowerCase();
  const keyName = fibKeyName(read?.nearest?.key || '');
  if (reactionDirection === 'buy') return `BUY reaction · ${keyName}`.trim();
  if (reactionDirection === 'sell') return `SELL reaction · ${keyName}`.trim();
  if (read?.monitor_chart && read?.nearest?.key) return `${expected === 'sell' ? 'SELL' : expected === 'buy' ? 'BUY' : 'Bias'} zone near · ${keyName}`;
  if (read?.nearest?.key) return `Watching ${expected === 'sell' ? 'SELL' : expected === 'buy' ? 'BUY' : 'bias'} ${keyName}`;
  return read?.hint || 'Waiting';
}

function fibMiniRow(tf, read) {
  const tone = fibTone(read);
  return `<div class="fibMiniRow"><b>${esc(tf)}</b><span class="${tone}">${esc(shortFibHint(read))}</span></div>`;
}
function confidenceNumber(scan = {}) {
  const v = Number(scan.institutional_confidence ?? scan.confidence ?? 0);
  return Number.isFinite(v) ? v : 0;
}
function fibDumbProofState(scan = {}) {
  const fib = fibReadFromScan(scan);
  const read = fib.reads?.M5 || {};
  const mtf = scan.timeframe_agreement || {};
  const execution = scan.raw?.execution_setup || {};
  const bias = marketDirection(scan, mtf, execution);
  const expected = String(read?.expected_direction || read?.nearest?.expected_direction || (bias === 'bearish' ? 'sell' : bias === 'bullish' ? 'buy' : '')).toLowerCase();
  const isKeyZone = ['61-65', '88'].includes(String(read?.nearest?.key || ''));
  const reactionDir = String(read?.reaction?.direction || '').toLowerCase();

  if (isKeyZone && ((expected === 'buy' && reactionDir === 'buy') || (expected === 'sell' && reactionDir === 'sell'))) {
    const zoneName = fibKeyName(read.nearest?.key || '');
    return {
      state: expected === 'sell' ? 'supports_sell' : 'supports_buy',
      tone: expected === 'sell' ? 'bad' : 'good',
      flash: true,
      alarm: 'confirm',
      title: expected === 'sell' ? 'M5 FIB SELL REACTION' : 'M5 FIB BUY REACTION',
      message: `Reaction from ${zoneName} agrees with ${bias} bias`,
      best: read,
      bias,
    };
  }

  if (isKeyZone && (read?.monitor_chart || Number(read?.nearest?.distance ?? Infinity) <= Number(read?.monitor_distance ?? 1))) {
    const zoneName = fibKeyName(read.nearest?.key || '');
    return {
      state: 'monitor',
      tone: 'warn',
      flash: true,
      alarm: 'warning',
      title: expected === 'sell' ? 'M5 FIB SELL ZONE NEAR' : expected === 'buy' ? 'M5 FIB BUY ZONE NEAR' : 'M5 FIB ZONE NEAR',
      message: expected === 'sell' ? `Price near ${zoneName} — wait for bearish rejection` : expected === 'buy' ? `Price near ${zoneName} — wait for bullish rejection` : `Price near ${zoneName}`,
      best: read,
      bias,
    };
  }

  if (isKeyZone) {
    return {
      state: 'watch',
      tone: 'warn',
      flash: false,
      alarm: 'none',
      title: expected === 'sell' ? 'M5 FIB SELL WATCH' : expected === 'buy' ? 'M5 FIB BUY WATCH' : 'M5 FIB WATCH',
      message: `${expected === 'sell' ? 'Watching SELL' : expected === 'buy' ? 'Watching BUY' : 'Watching'} ${fibKeyName(read.nearest?.key || '')}`,
      best: read,
      bias,
    };
  }

  return {
    state: 'none',
    tone: 'neutral',
    flash: false,
    alarm: 'none',
    title: 'NO CLEAN M5 FIB READ',
    message: read?.hint || 'Waiting for clear M5 bias swing',
    best: read,
    bias,
  };
}

function fibReadCard(scan = {}) {
  const fib = fibReadFromScan(scan);
  const reads = fib.reads || {};
  const stateRead = fibDumbProofState(scan);
  const flashClass = stateRead.flash ? ' fibCardFlash' : '';
  return `<div class="card fibReadCard compactFibCard ${stateRead.tone}${flashClass}">
    <div class="cardHead fibHead"><span>📐</span><span>M5 Fib Read</span></div>
    <h3 class="${stateRead.tone}">${esc(stateRead.title)}</h3>
    <p class="fibDecisionText">${esc(stateRead.message)}</p>
    <div class="fibMiniGrid">${fibMiniRow('M5', reads.M5 || { timeframe: 'M5' })}</div>
    <button id="openFibDetails" class="miniButton fibOpenButton">Open Fib Details</button>
  </div>`;
}

function fibDetailsModalHtml() {
  if (!state.fibDetailsOpen) return '';
  const fib = fibReadFromScan(state.scan || {});
  const r = fib.reads?.M5 || {};
  const meanings = fib.level_meanings || {};
  return `<div class="fibOverlay" role="dialog" aria-modal="true" aria-label="Fib details">
    <div class="fibModal">
      <div class="guideTop">
        <div>
          <span class="guideEyebrow">Bias-controlled Fib read</span>
          <h2>M5 Fib Details</h2>
          <p>M5 only. Bias controls direction. If bias is buy, it only watches BUY Fib pullback zones. If bias is sell, it only watches SELL Fib retracement zones.</p>
        </div>
        <button id="closeFibDetails" class="guideClose" aria-label="Close Fib details">×</button>
      </div>
      <div class="fibLiveDetailGrid">
        <section class="fibLiveBox">
          <div class="fibLiveTop"><b>M5</b><span class="${fibTone(r)}">${esc(r.hint || 'Waiting')}</span></div>
          <div class="levels compact">
            ${level('Active bias', esc(r.bias || fib.bias || '—'))}
            ${level('Fib direction', esc(r.expected_direction ? String(r.expected_direction).toUpperCase() : '—'))}
            ${level('Nearest area', r.nearest?.label ? esc(r.nearest.label) : '—')}
            ${level('Nearest price', r.nearest?.price != null ? money(r.nearest.price) : '—')}
            ${level('Zone low', r.nearest?.low != null ? money(r.nearest.low) : '—')}
            ${level('Zone high', r.nearest?.high != null ? money(r.nearest.high) : '—')}
            ${level('Distance', r.nearest?.distance != null ? dist(r.nearest.distance) : '—')}
            ${level('Swing high', r.swing_high != null ? money(r.swing_high) : '—')}
            ${level('Swing low', r.swing_low != null ? money(r.swing_low) : '—')}
            ${level('Mode', esc(r.mode || 'waiting'))}
            ${level('Range rule', esc(r.range_rule || 'M5 bias-controlled impulse swing'))}
          </div>
        </section>
      </div>
      <div class="fibMeaningGrid fibMeaningGridSlim">
        <div><b>61–65</b><span>${esc(meanings['61-65'] || 'Golden Zone — main reaction area in the direction of bias')}</span></div>
        <div><b>88.6</b><span>${esc(meanings['88'] || '88.6 Big Boys Reaction Area — deep trap area in the direction of bias')}</span></div>
      </div>
      <p class="fibRule modalRule">${esc(fib.range_rule || 'M5 only. Bias chooses the Fib direction.')}<br>${esc(fib.bias_rule || 'Opposite-direction Fib zones are ignored.')}<br>${esc(fib.rule || 'Trade the reaction, not just the number.')}</p>
    </div>
  </div>`;
}

function zoneGuideModalHtml() {
  if (!state.zoneGuideOpen) return '';
  return `<div class="guideOverlay" role="dialog" aria-modal="true" aria-label="How to trade locked zones">
    <div class="guideModal">
      <div class="guideTop">
        <div>
          <span class="guideEyebrow">Static trader guide</span>
          <h2>How To Trade Locked Zones</h2>
          <p>Locked zones are not automatic buy or sell buttons. Wait for price to prove whether the zone is holding or breaking.</p>
        </div>
        <button id="closeZoneGuide" class="guideClose" aria-label="Close guide">×</button>
      </div>

      <div class="guideGoldenRule">
        <b>Simple rule:</b>
        <span>Touch is not enough. Wick is not enough. Reaction first. Confirmation second. Entry after.</span>
      </div>

      <div class="guideGrid">
        <section class="guideBlock demand">
          <h3>Locked Demand Zone</h3>
          <p class="guideMeaning">Demand is a buyer area. It can hold for a buy, or break for a sell.</p>

          <div class="guidePlan good">
            <h4>Demand holds = Buy plan</h4>
            <ol>
              <li>Price taps or sweeps into demand.</li>
              <li>Do not buy on first touch.</li>
              <li>Wait for a bullish M5 candle to close away from demand.</li>
              <li>The next M5 candle should hold above the reaction candle.</li>
              <li>Then look for a buy.</li>
            </ol>
            <p><b>TP:</b> Press <b>Check Liquidity</b> and look for buy-side liquidity or supply above price.</p>
          </div>

          <div class="guidePlan bad">
            <h4>Demand breaks = Sell plan</h4>
            <ol>
              <li>One M5 close below demand = warning.</li>
              <li>Two M5 closes below demand = demand likely broken.</li>
              <li>Do not sell the first drop.</li>
              <li>Wait for price to retest broken demand from underneath.</li>
              <li>If it rejects and closes bearish, look for a sell.</li>
            </ol>
            <p><b>TP:</b> Press <b>Check Liquidity</b> and look for sell-side liquidity or demand below price.</p>
          </div>
        </section>

        <section class="guideBlock supply">
          <h3>Locked Supply Zone</h3>
          <p class="guideMeaning">Supply is a seller area. It can hold for a sell, or break for a buy.</p>

          <div class="guidePlan bad">
            <h4>Supply holds = Sell plan</h4>
            <ol>
              <li>Price taps or sweeps into supply.</li>
              <li>Do not sell on first touch.</li>
              <li>Wait for a bearish M5 candle to close away from supply.</li>
              <li>The next M5 candle should hold below the reaction candle.</li>
              <li>Then look for a sell.</li>
            </ol>
            <p><b>TP:</b> Press <b>Check Liquidity</b> and look for sell-side liquidity or demand below price.</p>
          </div>

          <div class="guidePlan good">
            <h4>Supply breaks = Buy plan</h4>
            <ol>
              <li>One M5 close above supply = warning.</li>
              <li>Two M5 closes above supply = supply likely broken.</li>
              <li>Do not buy the first breakout.</li>
              <li>Wait for price to retest broken supply from above.</li>
              <li>If it holds and closes bullish, look for a buy.</li>
            </ol>
            <p><b>TP:</b> Press <b>Check Liquidity</b> and look for buy-side liquidity or supply above price.</p>
          </div>
        </section>
      </div>

      <div class="guideBottom">
        <b>TP rule:</b>
        <span>Buy target = liquidity above. Sell target = liquidity below. The first clean liquidity pool is usually the safest TP area.</span>
      </div>
    </div>
  </div>`;
}

function bindRenderButtons() {
  const liqBtn = $('liquidityCheck');
  if (liqBtn) liqBtn.addEventListener('click', () => { state.liquidityOpen = !state.liquidityOpen; render(); });

  const openGuide = $('openZoneGuide');
  if (openGuide) openGuide.addEventListener('click', () => { state.zoneGuideOpen = true; render(); });

  const closeGuide = $('closeZoneGuide');
  if (closeGuide) closeGuide.addEventListener('click', () => { state.zoneGuideOpen = false; render(); });

  const openFib = $('openFibDetails');
  if (openFib) openFib.addEventListener('click', () => { state.fibDetailsOpen = true; render(); });

  const closeFib = $('closeFibDetails');
  if (closeFib) closeFib.addEventListener('click', () => { state.fibDetailsOpen = false; render(); });

  const overlay = document.querySelector('.guideOverlay');
  if (overlay) overlay.addEventListener('click', (event) => {
    if (event.target === overlay) { state.zoneGuideOpen = false; render(); }
  });

  const fibOverlay = document.querySelector('.fibOverlay');
  if (fibOverlay) fibOverlay.addEventListener('click', (event) => {
    if (event.target === fibOverlay) { state.fibDetailsOpen = false; render(); }
  });
}

function playFibAlarm(type = 'warning') {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const pattern = type === 'confirm'
      ? [{ t: 0, f: 760, d: 0.18 }, { t: 0.24, f: 760, d: 0.18 }, { t: 0.48, f: 920, d: 0.22 }]
      : [{ t: 0, f: 520, d: 0.11 }, { t: 0.18, f: 520, d: 0.11 }];
    pattern.forEach(note => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.f, ctx.currentTime + note.t);
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + note.t);
      gain.gain.exponentialRampToValueAtTime(type === 'confirm' ? 0.11 : 0.055, ctx.currentTime + note.t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + note.t + note.d);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + note.t);
      osc.stop(ctx.currentTime + note.t + note.d + 0.04);
    });
    setTimeout(() => ctx.close && ctx.close(), 1300);
  } catch (_) {}
}
function handleFibAlarm(scan = {}) {
  if (!scan || !scan.raw?.fib_read) return;
  const read = fibDumbProofState(scan);
  if (!read.flash || read.alarm === 'none') return;
  const best = read.best || {};
  const zone = best.nearest?.key || '';
  const sig = `${scan.id || scan.created_at || ''}|${read.state}|${best.tf || ''}|${zone}|${read.message || ''}`;
  if (!sig || sig === state.lastFibAlarmSignature) return;
  state.lastFibAlarmSignature = sig;
  playFibAlarm(read.alarm || 'warning');
}

function render() {
  const scan = state.scan || {};
  const zones = state.zones || [];
  const lockedZones = state.lockedZones || [];
  const lockedDemand = lockedZones.find(z => z.type === 'demand') || scan.raw?.locked_trading_zones?.demand || null;
  const lockedSupply = lockedZones.find(z => z.type === 'supply') || scan.raw?.locked_trading_zones?.supply || null;
  const mtf = scan.timeframe_agreement || {};
  const rows = (Array.isArray(mtf.rows) ? mtf.rows : []).filter(row => row?.timeframe !== ('M' + '1'));
  const targets = scan.smart_money_targets || {};
  const primaryTarget = targets.primary || null;
  const sweep = scan.liquidity_sweep || null;
  const demandZones = zones.filter(z => z.type === 'demand').sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
  const supplyZones = zones.filter(z => z.type === 'supply').sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
  const activeDemand = demandZones.filter(z => z.status === 'active');
  const activeSupply = supplyZones.filter(z => z.status === 'active');
  const bestDemand = activeDemand[0] || demandZones[0];
  const bestSupply = activeSupply[0] || supplyZones[0];
  const execution = scan.raw?.execution_setup || {};
  const liveReferencePrice = livePriceValue(scan, state.live);
  const entryPriceForZone = liveReferencePrice ?? scan.raw?.live_reference_price ?? scan.raw?.decision_price ?? scan.price;
  const closestDemand = closestZoneOfType([...lockedZones, ...zones], 'demand', entryPriceForZone) || bestDemand;
  const closestSupply = closestZoneOfType([...lockedZones, ...zones], 'supply', entryPriceForZone) || bestSupply;
  const zoneContext = activeZoneContext(entryPriceForZone, closestDemand, closestSupply, execution);
  const focusText = zoneContext.focusText || '—';
  const broadVerdict = scan.raw?.broad_machine_verdict || scan.market_state || '—';
  const verdict = scan.verdict || execution.verdict || 'NO DATA YET';
  const command = copilotCommand(execution, verdict);
  const decisionPrice = scan.raw?.decision_price ?? scan.price;
  const health = state.health || {};
  const confidenceValue = scan.institutional_confidence ?? scan.confidence;
  const directionalBias = marketDirection(scan, mtf, execution);
  const displayedTarget = smartMoneyTargetMatchesBias(primaryTarget, directionalBias) ? primaryTarget : null;
  const confidenceTone = confidenceClass(confidenceValue, directionalBias);
  const setupTone = commandTone(command, execution) || executionTone(execution, verdict);
  const liveCommand = liveZoneCommand({ scan, execution, baseCommand: command, live: state.live, closestDemand, closestSupply });
  const liveTone = commandTone(liveCommand, execution) || setupTone;
  const dxyVisual = dxyVisualFromScan(scan, directionalBias);
  const analyses = (Array.isArray(scan.raw?.analyses) ? scan.raw.analyses : []).filter(a => a?.timeframe !== ('M' + '1'));
  const m5Analysis = analyses.find(a => a.timeframe === 'M5') || {};
  const m5Structure = scan.raw?.m5_structure_info || m5Analysis.structure || {};
  const bosChangedAt = levelChangedAtFromHistory(scan.m5_bos_level, 'm5_bos_level', scan.created_at);
  const chochChangedAt = levelChangedAtFromHistory(scan.m5_choch_level, 'm5_choch_level', scan.created_at);
  const activeStructureDirection = structureDirection(m5Structure, directionalBias);
  const bosDirection = String(m5Structure.bos_direction || '').toLowerCase() || (activeStructureDirection === 'neutral' ? directionalBias : activeStructureDirection);
  const chochDirection = String(m5Structure.choch_direction || '').toLowerCase() || oppositeDirection(bosDirection);
  const bosTone = structureTone(bosDirection);
  const chochTone = 'warn';
  const structureReadText = structureRead(m5Structure, directionalBias);
  const structureReadTone = structureTone(structureReadText);
  const bosLabel = m5Structure.bos_label || 'M5 BOS level';
  const chochLabel = m5Structure.choch_label || 'M5 CHoCH level';
  const bosMeta = `${bosLabel} • ${titleCaseDirection(bosDirection)} • ${levelStabilityText(bosChangedAt)}`;
  const chochMeta = `${chochLabel} • ${titleCaseDirection(chochDirection)} • ${levelStabilityText(chochChangedAt)}`;

  content.innerHTML = `
    <section class="hero">
      <div class="card verdictCard">
        <div class="cardHead"><span>🎯</span><span>M5 co-pilot command</span></div>
        <h2 class="${setupTone}">${esc(command)}</h2>
        <p><b>Confirmed M5 read:</b> ${esc(verdict)}</p>
        <p>${esc(cleanTraderMessage(scan, execution, broadVerdict, zoneContext))}</p>
      </div>
      ${metric('Institutional confidence', score(confidenceValue), confidenceTone)}
      ${metric('Last confirmed M5 price', money(decisionPrice))}
      ${metric('Live WebSocket price', liveReferencePrice != null ? money(liveReferencePrice) : '—')}
      ${metric('Invalidation', money(scan.invalidation_level))}
      ${dxyVisualCard(dxyVisual)}
      ${fibReadCard(scan)}
    </section>

    ${liveCopilotHtml({ scan, execution, command: liveCommand, zoneContext, live: state.live, closestDemand, closestSupply, tone: liveTone })}

    <section class="card wideCard traderCard">
      <div class="sectionHead"><h2>🧭 M5 Entry Instruction</h2><span class="balancePill ${setupTone}">${esc(command || execution.status || 'WAIT')}</span></div>
      <div class="traderGrid">
        <div><span>What to do now</span><b class="${setupTone}">${esc(execution.copilot_instruction || execution.action || 'Wait for the next scan / M5 candle close.')}</b></div>
        <div><span>Price location</span><b>${esc(zoneContext.priceLocation || execution.price_location || '—')}</b></div>
        <div><span>Nearest zone focus</span><b>${esc(focusText)}</b></div>
        <div><span>Target room</span><b>${execution.target_distance != null ? `${money(execution.target_distance)} / needs ${money(execution.target_room_required)}` : '—'}</b></div>
      </div>
    </section>


    <section class="card wideCard lockedTraderZones">
      <div class="sectionHead">
        <h2>📌 M5 Trading Zones To Plot</h2>
        <span class="balancePill">Locked until broken</span>
      </div>
      <div class="lockedZoneGrid">
        ${tradingZoneCard(lockedSupply, 'SELL ZONE / SUPPLY')}
        ${tradingZoneCard(lockedDemand, 'BUY ZONE / DEMAND')}
      </div>
    </section>

    <section class="card wideCard liquidityControlCard">
      <div class="sectionHead">
        <div>
          <h2>🔍 Gold Liquidity Radar</h2>
          <p class="muted">On-demand check only. This does not alter the existing scanner verdict or zones.</p>
        </div>
        <button id="liquidityCheck" class="liquidityButton">${state.liquidityOpen ? 'Hide liquidity check' : 'Check liquidity'}</button>
      </div>
      <p class="muted">Checks PDH/PDL, nearest buy-side/sell-side pools, MTF swing/equal highs/lows, and liquidity below demand / above supply. It then compares the nearest meaningful pool against institutional confidence.</p>
    </section>
    ${state.liquidityOpen ? liquidityPanelHtml(scan, zones, lockedZones, directionalBias, confidenceValue) : ''}

    <section class="grid three">
      <div class="card targetCard">
        <h2>🎯 Smart Money Target</h2>
        <div class="targetPrice">${displayedTarget ? money(displayedTarget.price) : '—'}</div>
        <p>${esc(displayedTarget ? (displayedTarget.reason || scan.target_reason || 'Directional target selected.') : smartMoneyNoTargetMessage(targets, directionalBias))}</p>
        <div class="chips"><small>${esc(displayedTarget?.objective || 'no directional target')}</small><small>${esc(displayedTarget?.target_mode || 'wait')}</small><small>${displayedTarget ? dist(displayedTarget.distance) : '—'}</small></div>
      </div>
      <div class="card">
        <h2>📡 Latest Sweep</h2>
        ${sweep ? `<div class="bigLabel ${badgeClass(sweep.direction)}">${esc(sweep.type)}</div><div class="levels compact">
          ${level('Timeframe', esc(sweep.timeframe))}
          ${level('Swept level', money(sweep.swept_level))}
          ${level('Direction', `<span class="${badgeClass(sweep.direction)}">${esc(sweep.direction)}</span>`)}
          ${level('Strength', score(sweep.strength))}
        </div>` : '<p class="muted">No recent liquidity sweep detected.</p>'}
      </div>
      <div class="card">
        <h2>📊 Agreement</h2>
        <div class="agreementBars">
          ${bar('Bull', mtf.bullPct || scan.bull_score || 0, 'good')}
          ${bar('Bear', mtf.bearPct || scan.bear_score || 0, 'bad')}
          ${bar('Neutral', mtf.neutralPct || 0, 'warn')}
        </div>
        <p class="muted">Weighted toward H1/H4 so lower-timeframe noise does not overrule real control.</p>
      </div>
    </section>

    <section class="card wideCard">
      <h2>⚡ Multi-Timeframe Agreement</h2>
      <div class="tfGrid">${rows.length ? rows.map(tfBox).join('') : '<p class="muted">No timeframe read available yet. Check back after the next update.</p>'}</div>
    </section>

    <section class="grid two">
      <div class="card">
        <div class="sectionHead"><h2>▰ Live Smart Money Zone Book</h2><span class="balancePill">Dynamic list · Demand ${demandZones.length} · Supply ${supplyZones.length}</span></div>
        <div class="zoneSplit">
          <div><div class="splitTitle good">▲ Demand zones</div>${demandZones.length ? demandZones.map(zoneCard).join('') : '<p class="muted emptyNote">No demand zones logged on this scan.</p>'}</div>
          <div><div class="splitTitle bad">▼ Supply zones</div>${supplyZones.length ? supplyZones.map(zoneCard).join('') : '<p class="muted emptyNote">No supply zones logged on this scan. If XAUUSD is above all recent swing highs, the machine targets buy-side liquidity rather than inventing fake supply.</p>'}</div>
        </div>
      </div>
      <div class="card">
        <h2>⚡ Structure & Liquidity</h2>
        <div class="levels">
          ${level('Locked buy zone', lockedDemand ? `${money(lockedDemand.low)}–${money(lockedDemand.high)}` : '—')}
          ${level('Locked sell zone', lockedSupply ? `${money(lockedSupply.low)}–${money(lockedSupply.high)}` : '—')}
          ${level('Best active demand', activeDemand[0] ? `${money(activeDemand[0].low)}–${money(activeDemand[0].high)}` : bestDemand ? `No active · ${money(bestDemand.low)}–${money(bestDemand.high)}` : '—')}
          ${level('Best active supply', activeSupply[0] ? `${money(activeSupply[0].low)}–${money(activeSupply[0].high)}` : bestSupply ? `No active · ${money(bestSupply.low)}–${money(bestSupply.high)}` : '—')}
          ${levelWithMeta('M5 BOS Confirmation', money(scan.m5_bos_level), bosMeta, bosTone)}
          ${levelWithMeta('M5 CHoCH Warning', money(scan.m5_choch_level), chochMeta, chochTone)}
          ${levelWithMeta('M5 Structure Read', esc(structureReadText), '', structureReadTone)}
          ${level('Previous day high', money(scan.pdh))}
          ${level('Previous day low', money(scan.pdl))}
          ${level('Nearest buy-side liquidity', money(scan.buy_side_liquidity))}
          ${level('Nearest sell-side liquidity', money(scan.sell_side_liquidity))}
        </div>
      </div>
    </section>

    <section class="card">
      <h2>📜 Recent Scan History</h2>
      <table><thead><tr><th>Time</th><th>Verdict</th><th>Bias</th><th>Confidence</th><th>Price</th></tr></thead><tbody>
        ${dedupeHistory(state.history).slice(0, 20).map(r => `<tr><td>${dt(r.created_at)}</td><td class="${executionTone({ status: '', direction: '' }, r.verdict)}">${esc(r.verdict)}</td><td>${esc(r.mtf_bias || r.market_state || '—')}</td><td>${score(r.institutional_confidence ?? r.confidence)}</td><td>${money(r.price)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No history yet.</td></tr>'}
      </tbody></table>
    </section>
  `;
  content.insertAdjacentHTML('beforeend', fibDetailsModalHtml());
  bindRenderButtons();
}

async function loadConfig() {
  state.config = await getJson('/.netlify/functions/config');
  state.health = await getJson('/.netlify/functions/health').catch(() => null);
}

async function loadData() {
  setError('');
  if (!state.config) await loadConfig();
  const headers = accessHeaders();
  const payload = await getJson('/.netlify/functions/scanner-data', { headers });
  if (!payload || payload.allowed === false) {
    showLocked(payload?.message);
    return;
  }
  setLogoutVisible(true);
  state.scan = payload.latest || null;
  state.zones = payload.zones || [];
  state.lockedZones = payload.lockedZones || [];
  state.history = payload.history || [];
  state.timerHistory = payload.timerHistory || [];
  state.live = payload.live || null;
  state.lastLoaded = new Date();
  render();
  handleFibAlarm(state.scan);
}

loadData().catch(e => {
  const message = e.message || '';
  if (/access|subscription|preview|locked|unauthor/i.test(message)) {
    showLocked(message);
  } else {
    setLogoutVisible(false);
    setError(message);
    content.innerHTML = '<section class="card"><h2>Dashboard not connected yet</h2><p class="muted">Check environment variables, run the Supabase paid schema, then trigger a scan.</p></section>';
  }
});

async function loadLiveOnly() {
  if (!state.scan) return;
  const headers = accessHeaders();
  const payload = await getJson('/.netlify/functions/live-xau-price', { headers });
  if (payload?.live) {
    const oldPrice = Number(state.live?.price);
    const newPrice = Number(payload.live.price);
    state.live = payload.live;
    // Re-render as the live price / closest-zone commentary moves. This is the live co-pilot layer.
    if (!Number.isFinite(oldPrice) || !sameLevel(oldPrice, newPrice, 0.01) || Date.now() % 5000 < 1100) render();
  }
}
setInterval(() => loadLiveOnly().catch(() => {}), 1000);
setInterval(() => loadData().catch(e => setError(e.message)), 10000);
