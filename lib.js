'use strict';
/* Bridge Quest duplicate server — the bridge logic (no database, no web server in this file).
   Cards are two characters, suit then rank, exactly as the app writes them: 'SA', 'HT', 'D4', 'C2'. */
const crypto = require('crypto');

const SUITS = ['S', 'H', 'D', 'C'];
const RANKS = 'AKQJT98765432';
const SEATS = ['N', 'E', 'S', 'W'];
const HCP = { A: 4, K: 3, Q: 2, J: 1 };

const hcp = (cards) => cards.reduce((n, c) => n + (HCP[c[1]] || 0), 0);
const sortHand = (cards) => cards.slice().sort((a, b) => SUITS.indexOf(a[0]) - SUITS.indexOf(b[0]) || RANKS.indexOf(a[1]) - RANKS.indexOf(b[1]));

function shuffledDeck(randInt = crypto.randomInt) {
  const d = [];
  SUITS.forEach((s) => RANKS.split('').forEach((r) => d.push(s + r)));
  for (let i = d.length - 1; i > 0; i--) { const j = randInt(i + 1); [d[i], d[j]] = [d[j], d[i]]; }
  return d;
}

/* A random deal, turned so the human (South) holds the best hand:
   South has the most high-card points at the table, and North-South have more than East-West.
   That makes South the declarer under the app's MiniBridge rule.  Deals that can't be turned that way are redealt. */
function dealBestSouth(randInt = crypto.randomInt) {
  for (;;) {
    const d = shuffledDeck(randInt);
    const h = [0, 1, 2, 3].map((i) => d.slice(i * 13, i * 13 + 13));          // four hands, clockwise
    const p = h.map(hcp), max = Math.max(...p);
    const s = [0, 1, 2, 3].find((i) => p[i] === max && p[i] + p[(i + 2) % 4] > 20);
    if (s === undefined) continue;
    // hand s becomes South; clockwise after South come West, North, East
    return { N: sortHand(h[(s + 2) % 4]), E: sortHand(h[(s + 3) % 4]), S: sortHand(h[s]), W: sortHand(h[(s + 1) % 4]) };
  }
}

/* Check a deal someone typed in: four hands of 13, all 52 cards exactly once.  Returns the tidied deal or throws. */
function checkDeal(hands) {
  if (!hands || typeof hands !== 'object') throw new Error('hands must be an object with N, E, S and W');
  const out = {}, seen = new Set();
  for (const seat of SEATS) {
    const cards = hands[seat];
    if (!Array.isArray(cards) || cards.length !== 13) throw new Error(`${seat} must have exactly 13 cards`);
    for (const c of cards) {
      if (typeof c !== 'string' || c.length !== 2 || !SUITS.includes(c[0]) || !RANKS.includes(c[1])) throw new Error(`"${c}" is not a card (use suit then rank, like SA or HT)`);
      if (seen.has(c)) throw new Error(`${c} appears twice`);
      seen.add(c);
    }
    out[seat] = sortHand(cards);
  }
  return out;
}

/* MiniBridge score from declarer's side, the same sums as the app's miniScore():
   made → trick points + 300 for game (100+ trick points bid) or 50 for a part score; down → minus 50 a trick. */
function parseContract(contract) {
  const m = /^([1-7])([CDHSN])$/.exec(String(contract || ''));
  return m ? { level: +m[1], strain: m[2] } : null;
}
function miniScore(contract, tricks) {
  const c = typeof contract === 'string' ? parseContract(contract) : contract;
  const need = c.level + 6;
  if (tricks < need) return -50 * (need - tricks);
  const per = 'DC'.includes(c.strain) ? 20 : 30;
  const bid = c.strain === 'N' ? 40 + 30 * (c.level - 1) : per * c.level;
  return bid + (tricks - need) * per + (bid >= 100 ? 300 : 50);
}

/* Matchpoints on one board.  results = [{ key, score, ... }].
   You get 1 point for every other player you beat and half a point for every one you tie.
   top = the most anyone could get (players − 1).  pct is null until at least two people have played. */
function matchpoint(results) {
  const n = results.length, top = n - 1;
  return results.map((r) => {
    let mp = 0, better = 0;
    for (const o of results) {
      if (o === r) continue;
      if (o.score < r.score) mp += 1; else if (o.score === r.score) mp += 0.5; else better++;
    }
    return Object.assign({}, r, { mp, top, pct: top > 0 ? Math.round((mp / top) * 1000) / 10 : null, rank: better + 1, players: n });
  });
}
/* Running tally over many boards: total matchpoints out of the total available. */
function tally(rows) {
  const t = { boards: rows.length, compared: 0, mp: 0, top: 0, pct: null };
  for (const r of rows) if (r.top > 0) { t.compared++; t.mp += r.mp; t.top += r.top; }
  if (t.top > 0) t.pct = Math.round((t.mp / t.top) * 1000) / 10;
  return t;
}

/* The challenge clock: closed once `now` (ms) has reached the closing time (an ISO string).  A closing time that cannot be read
   counts as OPEN, so a typo can never lock people out by accident. */
function xmasIsClosed(now, closeAt) { const t = Date.parse(closeAt); return Number.isFinite(t) && now >= t; }
/* Average of a player's per-board percentages (boards nobody else played yet are left out). */
function avgPct(rows) { const p = rows.filter((r) => r.pct !== null && r.pct !== undefined).map((r) => r.pct); return p.length ? Math.round((p.reduce((a, b) => a + b, 0) / p.length) * 10) / 10 : null; }

/* The DAILY challenge runs on Eastern-time calendar days.  A "day id" is the date as a number, e.g. 20261228. */
const ET = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
function etDay(ms) { return +ET.format(new Date(ms)).replace(/-/g, ''); }
// first moment (ms, to the minute) that belongs to a different Eastern day than `ms` — i.e. the coming midnight
function nextEtMidnight(ms) {
  const d = etDay(ms); let lo = ms, hi = ms + 26 * 3600e3;          // etDay(lo) === d, etDay(hi) !== d
  while (hi - lo > 1000) { const mid = Math.floor((lo + hi) / 2); if (etDay(mid) === d) lo = mid; else hi = mid; }
  return hi;
}
// the day id of the Eastern day before the one containing `ms`
function etPrevDay(ms) { const d = etDay(ms); let lo = ms - 26 * 3600e3, hi = ms; while (hi - lo > 1000) { const mid = Math.floor((lo + hi) / 2); if (etDay(mid) === d) hi = mid; else lo = mid; } return etDay(lo); }

/* Date ranges for the daily leaderboards.  Days are ids like 20261228 (Eastern dates); everything here is plain calendar arithmetic.
   range: 'today' | 'week' (Monday to today) | 'month' (the 1st to today) | 'months' (the last n months, rolling) | 'all'.  Returns [from, to] day ids. */
const dayDate = (id) => new Date(Date.UTC(Math.floor(id / 10000), Math.floor(id / 100) % 100 - 1, id % 100));
const dayId = (d) => d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
function rangeBounds(range, n, today) {
  const t = dayDate(today);
  if (range === 'week') { const back = (t.getUTCDay() + 6) % 7; return [dayId(new Date(t.getTime() - back * 86400e3)), today]; }
  if (range === 'month') return [Math.floor(today / 100) * 100 + 1, today];
  if (range === 'months') {
    const k = Math.min(60, Math.max(1, parseInt(n, 10) || 1)), f = new Date(t.getTime());
    f.setUTCDate(1); f.setUTCMonth(f.getUTCMonth() - k); f.setUTCDate(Math.min(t.getUTCDate(), new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() + 1, 0)).getUTCDate()));
    return [dayId(new Date(f.getTime() + 86400e3)), today];            // "last 3 months" = the 3 months ending today
  }
  if (range === 'all') return [20200101, today];
  return [today, today];
}
const mean = (a) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null);

/* "Par" for a MiniBridge board: the best score the declarer's side could get if all four hands were face up and everyone played
   perfectly (double-dummy).  `dd` holds the exact trick counts, worked out by tools/par-fill.py:
   dd = { N: {N,S,H,D,C}, S: {N,S,H,D,C} }  -> the tricks North (or South) takes as declarer in each strain, West/East leading.
   The declarer is the North/South hand with more high-card points (South when level) - the same rule the app uses. */
const STRAINS = ['S', 'H', 'N', 'D', 'C'];
function parSummary(dd, hands) {
  if (!dd || !hands || !dd.N || !dd.S) return null;
  const declarer = hcp(hands.N) > hcp(hands.S) ? 'N' : 'S', t = dd[declarer];
  if (!t) return null;
  let best = null;
  for (const st of STRAINS) for (let level = 1; level <= 7; level++) {
    if (!Number.isInteger(t[st])) return null;
    const score = miniScore({ level, strain: st }, t[st]);
    if (!best || score > best.score) best = { level, strain: st, tricks: t[st], score };      // ties keep the lower, earlier one
  }
  return Object.assign({ declarer, contract: best.level + best.strain, makes: t }, best);
}
function checkDD(dd) {
  const ok = (r) => r && STRAINS.every((s) => Number.isInteger(r[s]) && r[s] >= 0 && r[s] <= 13);
  return !!dd && ok(dd.N) && ok(dd.S);
}

/* Lesson progress from two devices (or two saves) combined: nothing is ever lost.
   Per lesson: history entries are joined (the same entry is kept once), the best result is the better of the two. */
function mergeLesson(x, y) {
  if (!x) return y; if (!y) return x;
  const seen = new Set(), history = [];
  for (const h of (x.history || []).concat(y.history || [])) { const k = h.date + '|' + h.pct + '|' + (h.secs || ''); if (!seen.has(k)) { seen.add(k); history.push(h); } }
  history.sort((a, b) => new Date(a.date) - new Date(b.date));
  let best = x.best || y.best;
  for (const b of [x.best, y.best]) if (b && best && b !== best) { if (b.pct > best.pct || (b.pct === best.pct && b.challenge && !best.challenge)) best = b; else if (b.challenge && !best.challenge) best = Object.assign({}, best, { challenge: true }); }
  return Object.assign({}, x, y, { attempts: Math.max(x.attempts || 0, y.attempts || 0, history.length), history, best });
}
function mergeResults(a, b) {
  const out = {};
  for (const k of new Set(Object.keys(a || {}).concat(Object.keys(b || {})))) { const m = mergeLesson((a || {})[k], (b || {})[k]); if (m) out[k] = m; }
  return out;
}
const bigger = (a, b) => (a && b ? ((b.hands || 0) > (a.hands || 0) ? b : a) : a || b || null);

const USER_RE = /^[A-Za-z0-9]{1,20}$/;
function cleanUser(name) {
  const s = String(name == null ? '' : name).trim();
  return USER_RE.test(s) ? { name: s, key: s.toLowerCase() } : null;
}

module.exports = { parSummary, checkDD, mergeLesson, mergeResults, bigger, SUITS, RANKS, SEATS, hcp, sortHand, shuffledDeck, dealBestSouth, checkDeal, parseContract, miniScore, matchpoint, tally, cleanUser, xmasIsClosed, avgPct, etDay, nextEtMidnight, etPrevDay, rangeBounds, dayDate, dayId, mean };
