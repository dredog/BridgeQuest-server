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
  if (range === 'yesterday') { const y = dayId(new Date(t.getTime() - 86400e3)); return [y, y]; }
  if (range === 'day') { const d = parseInt(n, 10); return Number.isInteger(d) && d >= 20200101 && d <= today ? [d, d] : [today, today]; }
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

/* ---------- MiniBridge Plus: which side gets the auction ----------
   A port of the app's own rules (openingBid / plusSetup in play/index.html) so the server can deal only boards that Plus can bid.
   play/tests/server-plus-check.js in the site repo compares this with the app's engine on thousands of deals - keep them in step. */
const lens = (cards) => { const L = { S: 0, H: 0, D: 0, C: 0 }; for (const c of cards) L[c[0]]++; return L; };
const isBalanced = (cards) => { const v = Object.values(lens(cards)); return !v.some((n) => n < 2) && v.filter((n) => n === 2).length <= 1; };
function isSemiBalancedOK(cards) {                 // 5-4-2-2 with a high card (A, K or Q) in both doubletons
  const l = lens(cards); if (Object.values(l).sort((a, b) => b - a).join('') !== '5422') return false;
  return SUITS.filter((s) => l[s] === 2).every((s) => cards.some((c) => c[0] === s && 'AKQ'.includes(c[1])));
}
const isNTShape = (cards) => isBalanced(cards) || isSemiBalancedOK(cards);
// 'P' (cannot open), a bid like '1S', or null (too strong for the camp's opening rules)
function openingBid(cards) {
  const p = hcp(cards), l = lens(cards);
  if (p < 12) return 'P';
  if (p > 21 && !(isBalanced(cards) && p >= 25 && p <= 27)) return null;
  if (l.S >= 5 && l.S >= l.H) return '1S';
  if (l.H >= 5) return '1H';
  if (isNTShape(cards)) { if (p >= 15 && p <= 17) return '1N'; if (p >= 20 && p <= 21) return '2N'; if (p >= 25 && p <= 27) return '3N'; }
  if (l.C > l.D) return '1C';
  if (l.D > l.C) return '1D';
  return l.D === 3 ? '1C' : '1D';
}
const nextSeatOf = (s) => SEATS[(SEATS.indexOf(s) + 1) % 4], sideOfSeat = (s) => (s === 'N' || s === 'S' ? 'NS' : 'EW'), partnerOfSeat = (s) => SEATS[(SEATS.indexOf(s) + 2) % 4];
function plusSetup(hands, dealer) {
  const h = {}, open = {};
  for (const s of SEATS) { h[s] = hcp(hands[s]); open[s] = openingBid(hands[s]); }
  if (SEATS.some((s) => open[s] === null)) return { redeal: true };
  const order = [dealer]; for (let i = 1; i < 4; i++) order.push(nextSeatOf(order[i - 1]));
  const openers = order.filter((s) => open[s] !== 'P');
  if (!openers.length) return { redeal: true };
  const ns = h.N + h.S, ew = h.E + h.W, contested = new Set(openers.map(sideOfSeat)).size === 2;
  const side = !contested ? sideOfSeat(openers[0]) : ns !== ew ? (ns > ew ? 'NS' : 'EW') : sideOfSeat(openers[0]);
  const opener = openers.find((s) => sideOfSeat(s) === side);
  return { hcp: h, side, opener, responder: partnerOfSeat(opener) };
}
// a random deal that MiniBridge Plus can bid (nobody too strong, somebody can open), for this dealer
function dealPlus(dealer, randInt = crypto.randomInt, onlySide = null) {
  for (;;) {
    const d = shuffledDeck(randInt), hands = { N: sortHand(d.slice(0, 13)), E: sortHand(d.slice(13, 26)), S: sortHand(d.slice(26, 39)), W: sortHand(d.slice(39)) };
    const su = plusSetup(hands, dealer);
    if (!su.redeal && (!onlySide || su.side === onlySide)) return hands;
  }
}
const dealerForBoard = (n) => SEATS[(n - 1) % 4];          // board 1 North, 2 East, 3 South, 4 West, then around again
/* Plus par: the best score the BIDDING side could get (either partner declaring, any contract) with every card face up.
   Returned from the bidding side's point of view: { side, declarer, contract, tricks, score }. */
function parPlus(dd, hands, dealer) {
  const st = plusSetup(hands, dealer); if (st.redeal || !dd) return null;
  const seats = st.side === 'NS' ? ['N', 'S'] : ['E', 'W'];
  let best = null;
  for (const seat of seats) {
    const t = dd[seat]; if (!t) return null;
    for (const strain of STRAINS) for (let level = 1; level <= 7; level++) {
      if (!Number.isInteger(t[strain])) return null;
      const score = miniScore({ level, strain }, t[strain]);
      if (!best || score > best.score) best = { side: st.side, declarer: seat, contract: level + strain, level, strain, tricks: t[strain], score };
    }
  }
  return best && Object.assign(best, { target: best.side === 'NS' ? best.score : -best.score });
}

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
  return Object.assign({ declarer, contract: best.level + best.strain, makes: t, target: best.score }, best);
}

/* MiniBridge contract helper - a port of suggestContract() in the app (declarer and dummy together: longest fit, then notrump; level from HCP).
   The server needs it for defense days, when the computer is declarer.  play/tests/server-plus-check.js compares it with the app on thousands of deals. */
function suggestContract(h1, h2) {
  const l1 = lens(h1), l2 = lens(h2), T = {}; for (const s of SUITS) T[s] = l1[s] + l2[s];
  const p = hcp(h1) + hcp(h2);
  const major = ['S', 'H'].filter((s) => T[s] >= 8).sort((a, b) => T[b] - T[a])[0], minor = ['D', 'C'].filter((s) => T[s] >= 8).sort((a, b) => T[b] - T[a])[0];
  const nt = SUITS.every((s) => l1[s] >= 2) && SUITS.every((s) => l2[s] >= 2);
  if (major) return { strain: major, level: p >= 33 ? 6 : p >= 25 ? 4 : p >= 23 ? 3 : 2, hcp: p };
  if (minor && (!nt || p < 25) && !(p >= 25 && p < 28)) return { strain: minor, level: p >= 33 ? 6 : p >= 28 ? 5 : p >= 23 ? 3 : 2, hcp: p };
  return { strain: 'N', level: p >= 33 ? 6 : p >= 25 ? 3 : p >= 23 ? 2 : 1, hcp: p };
}
/* DEFENSE DAYS: on Sundays and Wednesdays (from 3 January 2027) the Daily Challenge boards are played from the DEFENDERS' chair.  The player sits West
   and makes the opening lead against the computer's contract (declarer = the strong North-South hand, contract from suggestContract).
   A player's score is then the defenders' score (minus the declarer's), so higher is still better.  DEFENSE_DAYS (env, e.g. "0,3") is for tests. */
const DEFENSE_FROM = 20270103;
function isDefenseDay(season) {
  if (!(season >= DEFENSE_FROM || process.env.DEFENSE_FROM_TEST)) return false;
  const days = String(process.env.DEFENSE_DAYS || '0,3').split(',').map((x) => parseInt(x, 10));
  return days.includes(dayDate(season).getUTCDay());
}
// par for a defense board, from the defenders' side: the declarer's best defended result (West leads) with the computer's contract
function parDefense(dd, hands) {
  if (!dd || !hands) return null;
  const declarer = hcp(hands.N) > hcp(hands.S) ? 'N' : 'S', dummy = declarer === 'S' ? 'N' : 'S', t = dd[declarer];
  if (!t) return null;
  const c = suggestContract(hands[declarer], hands[dummy]); if (!Number.isInteger(t[c.strain])) return null;
  const declScore = miniScore({ level: c.level, strain: c.strain }, t[c.strain]);
  return { defense: true, declarer, contract: c.level + c.strain, level: c.level, strain: c.strain, tricks: t[c.strain], score: declScore, target: -declScore };
}

/* RATING: one number, 0-100, for how well a player does in the 4-board challenges.
     - matchpoint percentage on each board (compared with everyone who played it)
     - "par percentage" on each board: how close the score is to par (the best score with all cards face up):
           100 when you match or beat par, and 100 x (1 - points below par / (|par| + 300)) otherwise, never below 0
   rating = half of the average matchpoint % + half of the average par %.  (With no matchpoint comparison yet, par % alone.)
   It is marked provisional until the player has 8 boards. */
const RATING_MIN_BOARDS = 8;
function parPct(score, target) {
  if (!Number.isFinite(target) || !Number.isFinite(score)) return null;
  const gap = Math.max(0, target - score);
  return Math.round(Math.max(0, 1 - gap / (Math.abs(target) + 300)) * 1000) / 10;
}
function ratingOf(rows) {
  const mp = rows.map((r) => r.pct).filter((x) => x !== null && x !== undefined), pp = rows.map((r) => parPct(r.score, r.target)).filter((x) => x !== null);
  const avg = (a) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null);
  const mpPct = avg(mp), parAvg = avg(pp);
  const rating = mpPct !== null && parAvg !== null ? Math.round((mpPct * 0.5 + parAvg * 0.5) * 10) / 10 : parAvg !== null ? parAvg : mpPct;
  return { rating, boards: rows.length, mpPct, parPct: parAvg, provisional: rows.length < RATING_MIN_BOARDS };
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

module.exports = { suggestContract, isDefenseDay, parDefense, parPct, ratingOf, RATING_MIN_BOARDS, DEFENSE_FROM, parPlus, plusSetup, dealPlus, dealerForBoard, openingBid, parSummary, checkDD, mergeLesson, mergeResults, bigger, SUITS, RANKS, SEATS, hcp, sortHand, shuffledDeck, dealBestSouth, checkDeal, parseContract, miniScore, matchpoint, tally, cleanUser, xmasIsClosed, avgPct, etDay, nextEtMidnight, etPrevDay, rangeBounds, dayDate, dayId, mean };
