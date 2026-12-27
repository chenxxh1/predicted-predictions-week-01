// node/bot.mjs — Node 22, standard library only.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const START = Date.parse('2026-12-26T23:47:00Z');
const END = Date.parse('2027-01-02T23:47:00Z');
const REDEPLOY_START = Date.parse('2027-01-01T23:47:00Z');
const SETTLEMENT_BUFFER_MS = 12 * 60 * 60 * 1000;
const API = process.env.PREDICTED_API_URL || process.env.CT_API_URL || 'https://api.predicted.gg';
const GAMMA = 'https://gamma-api.polymarket.com';
const CLOB = 'https://clob.polymarket.com';
const KEY = process.env.CT_API_KEY;
const COMMIT = process.env.RACE_COMMIT8;
const DRY = process.env.DRY_RUN === '1';
const ONCE = process.env.ONCE === '1' || DRY;
const REDEPLOY = process.env.ALLOW_POST_WINDOW === '1';
const STATE_PATH = resolve(process.env.BOT_STATE_PATH || '.race-bot/state.json');
const LOCK_PATH = `${STATE_PATH}.lock`;
const POLL_SECONDS = Number(process.env.POLL_INTERVAL_SEC || 300);

const POLICY = Object.freeze({
  initialEquity: 100000,
  minAsk: 0.985,
  maxAsk: 0.9995,
  redeployMaxAsk: 0.996,
  maxSpread: 0.0021,
  stopBid: 0.85,
  maxPosition: 0.02,
  maxPortfolio: 0.25,
  maxTicket: 0.005,
  cashReserve: 0.72,
  bookFraction: 0.08,
  minQuantity: 5,
  quoteMaxAgeMs: 120000,
  maxOrdersPerCycle: 20,
});

// Explicit review universe, not an assertion that these events are safe.
// Prefixes refer to the exact reconstructed prediction instrument symbol.
const RULES = [
  ['WILL_JESUS_CHRIST_RETURN_BEFORE_2027_NO.', 'other'],
  ['XI_JINPING_OUT_BEFORE_2027_NO.', 'political'],
  ['WILL_VARIATIONAL_LAUNCH_A_TOKEN_BY_DECEMB_9D1915F1_NO.', 'corporate'],
  ['TRUMP_OUT_AS_PRESIDENT_BEFORE_2027_NO.', 'political'],
  ['STRAIT_OF_HORMUZ', 'geopolitical', 'NO'],
  ['WILL_THE_IRANIAN_REGIME_FALL', 'geopolitical', 'NO'],
  ['PUTIN_OUT_BEFORE_2027_346_NO.', 'political'],
  ['WILL_THE_US_INVADE_IRAN_BEFORE_2027_NO.', 'geopolitical'],
  ['CLARITY_ACT_SIGNED_INTO_LAW_IN_2026_NO.', 'legislation'],
  ['JENSEN_HUANG', 'corporate', 'NO'],
  ['WILL_NICOLS_MADURO_BE_THE_LEADER_OF_VENE_B71919E5_YES.', 'political'],
  ['RUSSIA_X_UKRAINE_CEASEFIRE_BY_DECEMBER_31_2026_NO.', 'geopolitical'],
  ['PETE_HEGSETH_OUT', 'political', 'NO'],
  ['WILL_AVENGERS_DOOMSDAY_BE_THE_TOP_GROSSIN_B4292221_NO.', 'postwindow'],
];

const GROUP_CAPS = Object.freeze({
  political: 0.08,
  geopolitical: 0.07,
  corporate: 0.04,
  legislation: 0.02,
  other: 0.02,
  postwindow: 0.02,
  unreviewed: 0,
});

class ApiError extends Error {
  constructor(status, payload) {
    super(`HTTP ${status}: ${String(payload?.code || 'request_failed')}`);
    this.status = status;
    this.code = String(payload?.code || '');
  }
}

function log(event, fields = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
}

function numeric(value, name, { zero = false } = {}) {
  if (value === null || value === undefined || value === '') {
    throw new Error(`Missing ${name}`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || (zero ? n < 0 : n <= 0)) {
    throw new Error(`Invalid ${name}`);
  }
  return n;
}

function floorDecimal(value, places) {
  const scale = 10 ** places;
  return (Math.floor(value * scale) / scale).toFixed(places);
}

function groupFor(symbol) {
  for (const [prefix, group, side] of RULES) {
    if (symbol.startsWith(prefix) &&
        (!side || symbol.endsWith(`_${side}.POLYMARKET`))) return group;
  }
  return 'unreviewed';
}

// Kept exactly as supplied.
function contractSymbol(slug, side, token) {
  const suffix = `_${side}.POLYMARKET`;
  let name = slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  const room = 64 - suffix.length;
  if (name.length > room) {
    const hash = createHash('sha256').update(`${name}:${token}`).digest('hex').slice(0, 8).toUpperCase();
    name = `${name.slice(0, room - 9).replace(/_$/, '')}_${hash}`;
  }
  return name + suffix;
}

async function request(url, { method = 'GET', body, authenticated = false } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (authenticated) headers.Authorization = `Bearer ${KEY}`;
  // No automatic retries, especially for order POSTs.
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
    redirect: 'error',
  });
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    if (!response.ok) throw new ApiError(response.status, {});
    throw new Error('Expected JSON response');
  }
  if (!response.ok) throw new ApiError(response.status, payload);
  return payload;
}

function api(path, options = {}) {
  return request(new URL(path, API), { ...options, authenticated: true });
}

async function paginated(path) {
  const items = [];
  const seen = new Set();
  let cursor;
  for (let page = 0; page < 100; page++) {
    const url = new URL(path, API);
    if (cursor) url.searchParams.set('cursor', cursor);
    const result = await request(url, { authenticated: true });
    if (!Array.isArray(result?.items)) throw new Error('Invalid paginated response');
    items.push(...result.items);
    if (!result.has_more) return items;
    cursor = result.next_cursor;
    if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) {
      throw new Error('Missing or repeated pagination cursor');
    }
    seen.add(cursor);
  }
  throw new Error('Pagination safety limit reached');
}

async function instruments() {
  const rows = await paginated(
    '/v1/instruments?asset_class=prediction&resolution_status=open&limit=500',
  );
  const result = new Map();
  for (const row of rows) {
    if (typeof row.symbol !== 'string' ||
        !row.symbol.endsWith('.POLYMARKET') ||
        (row.asset_class !== undefined && row.asset_class !== 'prediction')) {
      throw new Error('Unexpected instrument in prediction universe');
    }
    result.set(row.symbol, row);
  }
  return result;
}

async function snapshot() {
  const [account, positions] = await Promise.all([
    api('/v1/account'),
    paginated('/v1/positions'),
  ]);
  const equity = numeric(account.equity, 'account equity');
  const cash = numeric(account.cash, 'account cash', { zero: true });
  const holdings = new Map();
  for (const position of positions) {
    if (position.qty === null || position.qty === undefined || position.qty === '') {
      throw new Error('Position missing quantity');
    }
    const qty = Number(position.qty);
    if (!Number.isFinite(qty)) throw new Error('Invalid position quantity');
    if (qty === 0) continue;
    if (qty < 0 ||
        typeof position.symbol !== 'string' ||
        !position.symbol.endsWith('.POLYMARKET') ||
        (position.asset_class !== undefined && position.asset_class !== 'prediction')) {
      throw new Error('Unexpected short or non-prediction holding; refusing to trade');
    }
    holdings.set(position.symbol, (holdings.get(position.symbol) || 0) + qty);
  }
  return { equity, cash, holdings };
}

async function findContracts(universe) {
  const found = new Map();
  for (let offset = 0; offset < 2000; offset += 100) {
    const url = new URL('/markets', GAMMA);
    for (const [key, value] of Object.entries({
      active: 'true',
      closed: 'false',
      order: 'volume24hr',
      ascending: 'false',
      limit: '100',
      offset: String(offset),
    })) url.searchParams.set(key, value);
    const markets = await request(url);
    if (!Array.isArray(markets)) throw new Error('Invalid Gamma markets response');
    for (const market of markets) {
      if (typeof market.slug !== 'string') continue;
      let tokens;
      try {
        tokens = typeof market.clobTokenIds === 'string'
          ? JSON.parse(market.clobTokenIds)
          : market.clobTokenIds;
      } catch {
        continue;
      }
      if (!Array.isArray(tokens) || tokens.length !== 2) continue;
      const end = Date.parse(market.endDate);
      if (!Number.isFinite(end)) continue;
      for (const [index, side] of ['YES', 'NO'].entries()) {
        const token = String(tokens[index]);
        const symbol = contractSymbol(market.slug, side, token);
        if (!universe.has(symbol)) continue;
        const prior = found.get(symbol);
        if (prior && prior.token !== token) {
          throw new Error(`Ambiguous contract mapping: ${symbol}`);
        }
        found.set(symbol, {
          symbol, token, end, slug: market.slug, group: groupFor(symbol),
        });
      }
    }
    if (markets.length < 100 || found.size === universe.size) break;
  }
  log('mapping', { instruments: universe.size, mapped: found.size });
  return found;
}

function levels(raw, descending) {
  if (!Array.isArray(raw)) return [];
  const merged = new Map();
  for (const level of raw) {
    const price = Number(level.price);
    const size = Number(level.size);
    if (!Number.isFinite(price) || !Number.isFinite(size) ||
        price <= 0 || price >= 1 || size <= 0) continue;
    merged.set(price, (merged.get(price) || 0) + size);
  }
  return [...merged].map(([price, size]) => ({ price, size }))
    .sort((a, b) => descending ? b.price - a.price : a.price - b.price);
}

function bookTimestamp(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
  return Date.parse(raw);
}

async function fetchBooks(tokens) {
  const result = new Map();
  const unique = [...new Set(tokens)];
  for (let offset = 0; offset < unique.length; offset += 50) {
    const rows = await request(`${CLOB}/books`, {
      method: 'POST',
      body: unique.slice(offset, offset + 50).map(token_id => ({ token_id })),
    });
    if (!Array.isArray(rows)) throw new Error('Invalid CLOB books response');
    for (const row of rows) {
      const now = Date.now();
      const timestamp = bookTimestamp(row.timestamp);
      if (timestamp !== undefined &&
          (!Number.isFinite(timestamp) ||
           now - timestamp > POLICY.quoteMaxAgeMs ||
           timestamp > now + 30000)) continue;
      const bids = levels(row.bids, true);
      const asks = levels(row.asks, false);
      if (bids.length && asks.length && bids[0].price > asks[0].price) continue;
      result.set(String(row.asset_id), {
        bid: bids[0], ask: asks[0], fetchedAt: now,
      });
    }
  }
  return result;
}

function entryEligible(contract, book, now = Date.now()) {
  if (!book?.bid || !book?.ask ||
      now - book.fetchedAt > POLICY.quoteMaxAgeMs ||
      contract.group === 'unreviewed' ||
      contract.end <= now ||
      book.ask.price < POLICY.minAsk ||
      book.ask.price > POLICY.maxAsk ||
      book.ask.price - book.bid.price > POLICY.maxSpread) return false;

  if (contract.group === 'postwindow') {
    return REDEPLOY &&
      now >= REDEPLOY_START &&
      contract.end > END &&
      contract.end <= END + 7 * 86400000 &&
      book.ask.price <= POLICY.redeployMaxAsk;
  }
  return contract.end <= END - SETTLEMENT_BUFFER_MS;
}

function emptyState() {
  return {
    version: 1,
    race: 'predicted-predictions-week-01',
    seq: '0',
    floors: {},
    pending: null,
    submitted: 0,
    confirmedFilledResponses: 0,
  };
}

async function loadState() {
  let state;
  try {
    state = JSON.parse(await readFile(STATE_PATH, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return emptyState();
    throw error;
  }
  if (state.version !== 1 ||
      state.race !== 'predicted-predictions-week-01' ||
      !/^\d+$/.test(state.seq) ||
      !state.floors || typeof state.floors !== 'object' ||
      Array.isArray(state.floors) ||
      !Number.isSafeInteger(state.submitted) || state.submitted < 0 ||
      !Number.isSafeInteger(state.confirmedFilledResponses) ||
      state.confirmedFilledResponses < 0) {
    throw new Error('Invalid state file; refusing to reset risk accounting');
  }
  for (const [symbol, quantity] of Object.entries(state.floors)) {
    if (!symbol.endsWith('.POLYMARKET') ||
        !Number.isFinite(quantity) || quantity < 0) {
      throw new Error('Invalid state risk reservation');
    }
  }
  return state;
}

async function saveState(state) {
  if (DRY) return;
  const temporary = `${STATE_PATH}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, STATE_PATH);
}

function syncFloors(state, snap) {
  for (const [symbol, qty] of snap.holdings) {
    state.floors[symbol] = Math.max(state.floors[symbol] || 0, qty);
  }
}

function exposure(state) {
  let total = 0;
  const groups = {};
  for (const [symbol, qty] of Object.entries(state.floors)) {
    total += qty;
    const group = groupFor(symbol);
    groups[group] = (groups[group] || 0) + qty;
  }
  return { total, groups };
}

function nextId(state) {
  const clock = BigInt(Date.now()) * 1000n;
  const previous = BigInt(state.seq);
  const next = clock > previous ? clock : previous + 1n;
  state.seq = String(next);
  return `mf1.${COMMIT}.${next}`;
}

function minQty(instrument) {
  return Math.max(
    POLICY.minQuantity,
    instrument.min_qty === undefined
      ? POLICY.minQuantity
      : numeric(instrument.min_qty, 'instrument min_qty'),
  );
}

function tickValid(book, instrument) {
  if (instrument.price_increment === undefined) return true;
  const tick = numeric(instrument.price_increment, 'price_increment');
  return [book.bid, book.ask].filter(Boolean).every(level => {
    const ticks = level.price / tick;
    return Math.abs(ticks - Math.round(ticks)) < 1e-6;
  });
}

async function submit(state, instrument, body, reserveQuantity = 0) {
  if (Date.now() < START || Date.now() >= END) {
    log('outside_window', { symbol: body.symbol });
    return false;
  }
  if (state.pending) throw new Error('Unresolved order intent blocks further orders');
  if (!instrument ||
      instrument.symbol !== body.symbol ||
      !body.symbol.endsWith('.POLYMARKET') ||
      (instrument.asset_class !== undefined && instrument.asset_class !== 'prediction')) {
    throw new Error('Order failed prediction instrument gate');
  }

  const payload = {
    client_order_id: nextId(state),
    symbol: body.symbol,
    asset_class: 'prediction',
    side: body.side,
    type: 'market',
    time_in_force: 'gtc',
    ...(body.notional !== undefined ? { notional: body.notional } : { qty: body.qty }),
  };
  const previousFloor = state.floors[body.symbol] || 0;
  // Reserve before network I/O. A failed process cannot silently retry an intent.
  if (reserveQuantity > 0) {
    state.floors[body.symbol] = previousFloor + reserveQuantity;
  }
  if (DRY) {
    log('dry_run_order', { order: payload, reservedFaceValue: reserveQuantity });
    return true;
  }

  state.pending = { order: payload, createdAt: new Date().toISOString() };
  await saveState(state);
  let result;
  try {
    result = await api('/v1/orders', { method: 'POST', body: payload });
  } catch (error) {
    // These responses establish refusal. Timeouts, conflicts, rate limits,
    // server errors and malformed responses remain ambiguous: freeze.
    const refused = error instanceof ApiError &&
      [400, 401, 403, 404, 405, 422].includes(error.status);
    if (!refused) {
      log('ambiguous_order', {
        clientOrderId: payload.client_order_id,
        error: error.message,
      });
      throw new Error('Order outcome unknown; inspect journal and broker before resuming');
    }
    state.pending = null;
    state.floors[body.symbol] = previousFloor;
    await saveState(state);
    log('order_refused', {
      symbol: body.symbol,
      status: error.status,
      code: error.code,
    });
    if ([401, 403, 404, 405].includes(error.status)) throw error;
    // Includes volume_cap refusals: continue without shrinking and retrying.
    return false;
  }

  state.submitted += 1;
  // Market fills land asynchronously: the POST often answers "accepted"
  // and the order turns filled/partially_filled a moment later. Poll it.
  let status = String(result?.order?.status || '').toLowerCase();
  const orderId = result?.receipt?.order_id || result?.order?.id;
  for (let i = 0; i < 20 && !['filled','partially_filled','rejected','canceled','cancelled','expired'].includes(status) && orderId; i++) {
    await sleep(750);
    try {
      const fresh = await api(`/v1/orders/${encodeURIComponent(orderId)}`);
      status = String(fresh?.status || fresh?.order?.status || status).toLowerCase();
    } catch { /* keep polling */ }
  }
  const terminal = [
    'filled', 'partially_filled', 'rejected', 'canceled', 'cancelled', 'expired',
  ].includes(status);
  if (status === 'filled') state.confirmedFilledResponses += 1;
  if (terminal) state.pending = null;
  // Keep the full reservation even for terminal partial/canceled orders.
  // Returned quantities are not documented, so do not infer a release.
  await saveState(state);
  log('order_response', {
    symbol: body.symbol,
    side: body.side,
    clientOrderId: payload.client_order_id,
    orderId: result?.receipt?.order_id,
    status: status || 'unknown',
    terminal,
  });
  if (!terminal) {
    throw new Error('Nonterminal order blocks new orders pending operator reconciliation');
  }
  return true;
}

async function freshBook(contract) {
  return (await fetchBooks([contract.token])).get(contract.token);
}

async function cycle(state) {
  if (state.pending) {
    // Reconcile a prior intent by its client_order_id before trading.
    const cid = state.pending.order?.client_order_id;
    let cleared = false;
    if (cid) {
      try {
        const rows = await paginated(`/v1/orders?client_order_id=${encodeURIComponent(cid)}`);
        const found = rows.find(o => o.client_order_id === cid);
        if (found && ['filled','partially_filled','rejected','canceled','cancelled','expired'].includes(String(found.status).toLowerCase())) {
          log('pending_reconciled', { clientOrderId: cid, status: found.status });
          state.pending = null;
          cleared = true;
          await saveState(state);
        }
      } catch (e) { log('pending_reconcile_failed', { error: e.message }); }
    }
    if (!cleared) throw new Error('Unresolved journal intent; reconcile with broker before clearing pending');
  }
  if (Date.now() < START || Date.now() >= END) {
    log('outside_window');
    return;
  }

  const universe = await instruments();
  let snap = await snapshot();
  syncFloors(state, snap);
  await saveState(state);

  const contracts = await findContracts(universe);
  const reviewed = [...contracts.values()].filter(c => c.group !== 'unreviewed');
  const books = await fetchBooks(reviewed.map(c => c.token));
  let attempted = 0;

  // Exit checks precede entry checks. No shorting and no synthetic exposure.
  for (const contract of reviewed) {
    if (attempted >= POLICY.maxOrdersPerCycle || Date.now() >= END) break;
    if (!(snap.holdings.get(contract.symbol) > 0)) continue;
    const initial = books.get(contract.token);
    if (!initial?.bid || initial.bid.price >= POLICY.stopBid) continue;

    snap = await snapshot();
    syncFloors(state, snap);
    const book = await freshBook(contract);
    const instrument = universe.get(contract.symbol);
    if (!book?.bid || book.bid.price >= POLICY.stopBid ||
        !tickValid(book, instrument)) continue;
    const liveQty = snap.holdings.get(contract.symbol) || 0;
    const qty = floorDecimal(
      Math.min(liveQty, book.bid.size * POLICY.bookFraction),
      6,
    );
    if (Number(qty) < minQty(instrument)) {
      log('stop_unexecutable', { symbol: contract.symbol, liveQty });
      continue;
    }
    attempted += 1;
    await submit(state, instrument, {
      symbol: contract.symbol, side: 'sell', qty,
    });
    // Floors deliberately survive exits, preventing automatic re-entry.
  }

  const candidates = reviewed
    .filter(c => entryEligible(c, books.get(c.token)))
    .sort((a, b) => {
      const heldA = state.floors[a.symbol] || 0;
      const heldB = state.floors[b.symbol] || 0;
      return heldA - heldB ||
        a.end - b.end ||
        books.get(a.token).ask.price - books.get(b.token).ask.price ||
        a.symbol.localeCompare(b.symbol);
    });

  for (const contract of candidates) {
    if (attempted >= POLICY.maxOrdersPerCycle || Date.now() >= END) break;
    snap = await snapshot();
    syncFloors(state, snap);
    await saveState(state);

    const book = await freshBook(contract);
    const instrument = universe.get(contract.symbol);
    if (!entryEligible(contract, book) || !tickValid(book, instrument)) continue;

    const base = Math.min(POLICY.initialEquity, snap.equity);
    const risk = exposure(state);
    const existing = state.floors[contract.symbol] || 0;
    const groupExisting = risk.groups[contract.group] || 0;
    const faceBudget = Math.max(0, Math.min(
      base * POLICY.maxPosition - existing,
      base * POLICY.maxPortfolio - risk.total,
      base * GROUP_CAPS[contract.group] - groupExisting,
    ));
    const cashBudget = Math.max(0, snap.cash - base * POLICY.cashReserve);

    // Assuming execution remains >= minAsk, this bounds acquired shares.
    // Also use that floor for the displayed-depth constraint.
    const notional = floorDecimal(Math.max(0, Math.min(
      faceBudget * POLICY.minAsk,
      cashBudget,
      base * POLICY.maxTicket,
      book.ask.size * POLICY.bookFraction * POLICY.minAsk,
      base * 0.24, // Additional margin under the venue's 25% opening cap.
    )), 2);
    // At any valid binary price <= 1, dollars >= minQty buys >= minQty shares.
    if (Number(notional) < minQty(instrument)) continue;

    attempted += 1;
    await submit(state, instrument, {
      symbol: contract.symbol, side: 'buy', notional,
    }, Number(notional) / POLICY.minAsk);
  }

  const risk = exposure(state);
  log('cycle_complete', {
    dryRun: DRY,
    attempted,
    reservedFaceValue: Number(risk.total.toFixed(4)),
    submittedOrders: state.submitted,
    filledOrderResponses: state.confirmedFilledResponses,
    note: 'Filled order responses are not an authoritative competition fill count.',
  });
}

async function lockedCycle() {
  if (DRY) return cycle(await loadState());

  await mkdir(dirname(STATE_PATH), { recursive: true, mode: 0o700 });
  try {
    await mkdir(LOCK_PATH, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') {
      log('lock_exists', { lock: LOCK_PATH });
      throw new Error('Another run or stale lock exists; refusing concurrent trading');
    }
    throw error;
  }
  try {
    await writeFile(`${LOCK_PATH}/owner.json`, JSON.stringify({
      pid: process.pid, startedAt: new Date().toISOString(),
    }), { mode: 0o600 });
    return await cycle(await loadState());
  } finally {
    await rm(LOCK_PATH, { recursive: true, force: true });
  }
}

async function main() {
  if (!KEY) throw new Error('CT_API_KEY is required, including for authenticated dry runs');
  if (!/^[a-fA-F0-9]{8}$/.test(COMMIT || '')) {
    throw new Error('RACE_COMMIT8 must be exactly eight hexadecimal characters');
  }
  const baseUrl = new URL(API);
  if (baseUrl.protocol !== 'https:' || baseUrl.username || baseUrl.password) {
    throw new Error('PREDICTED_API_URL must be an HTTPS origin without credentials');
  }
  if (!Number.isFinite(POLL_SECONDS) || POLL_SECONDS < 30) {
    throw new Error('POLL_INTERVAL_SEC must be at least 30');
  }
  log('startup', {
    dryRun: DRY,
    once: ONCE,
    apiOrigin: baseUrl.origin,
    postWindowEnabled: REDEPLOY,
    statePath: STATE_PATH,
  });
  do {
    if (Date.now() >= END) {
      log('race_finished');
      return;
    }
    await lockedCycle();
    if (ONCE) return;
    await sleep(POLL_SECONDS * 1000);
  } while (true);
}

main().catch(error => {
  log('fatal', { error: error.message });
  process.exitCode = 1;
});
