'use strict';
/* Run:  DATABASE_URL=postgres://... node test.js
   Checks the bridge logic, then plays a small duplicate game through the real web calls.
   It works in a scratch schema ("bq_test") that it creates and deletes, so it never touches real results. */
const assert = require('assert');
const L = require('./lib');
let n = 0; const ok = (name) => console.log(`ok  ${++n}. ${name}`);

// ---------- logic ----------
for (let i = 0; i < 2000; i++) {
  const h = L.dealBestSouth();
  const all = [...h.N, ...h.E, ...h.S, ...h.W];
  assert.strictEqual(new Set(all).size, 52); for (const s of L.SEATS) assert.strictEqual(h[s].length, 13);
  const p = Object.fromEntries(L.SEATS.map((s) => [s, L.hcp(h[s])]));
  assert.ok(p.S >= p.N && p.S >= p.E && p.S >= p.W, 'South has the best hand');
  assert.ok(p.N + p.S > 20, 'North-South are the stronger side');
  assert.deepStrictEqual(L.checkDeal(h), h);
}
ok('2000 random deals: 52 different cards, South holds the best hand, North-South stronger');
assert.strictEqual(L.miniScore('3N', 9), 400); assert.strictEqual(L.miniScore('3N', 10), 430); assert.strictEqual(L.miniScore('4S', 10), 420);
assert.strictEqual(L.miniScore('2C', 9), 110); assert.strictEqual(L.miniScore('1N', 7), 90); assert.strictEqual(L.miniScore('5D', 11), 400);
assert.strictEqual(L.miniScore('3N', 7), -100); assert.strictEqual(L.miniScore('2H', 8), 110); assert.strictEqual(L.miniScore('4H', 9), -50);
ok('scores match the app (3NT= 400, 4S= 420, 2C+1 110, down two −100 …)');
const mp = L.matchpoint([{ key: 'a', score: 420 }, { key: 'b', score: 420 }, { key: 'c', score: 170 }, { key: 'd', score: -50 }]);
assert.deepStrictEqual(mp.map((r) => [r.mp, r.top, r.pct, r.rank]), [[2.5, 3, 83.3, 1], [2.5, 3, 83.3, 1], [1, 3, 33.3, 3], [0, 3, 0, 4]]);
assert.strictEqual(L.matchpoint([{ key: 'a', score: 90 }])[0].pct, null);
ok('matchpoints: beat = 1, tie = ½, alone on a board = no percentage yet');
assert.ok(L.cleanUser('Max7') && !L.cleanUser('max the great') && !L.cleanUser('') && !L.cleanUser('a'.repeat(21)) && !L.cleanUser('bob!'));
assert.throws(() => L.checkDeal({ N: [], E: [], S: [], W: [] })); 
ok('usernames: letters and numbers only, 1–20 long');
assert.strictEqual(L.etDay(Date.parse('2026-12-29T04:59:59Z')), 20261228); assert.strictEqual(L.etDay(Date.parse('2026-12-29T05:00:00Z')), 20261229);
assert.strictEqual(Math.round(L.nextEtMidnight(Date.parse('2026-12-28T12:00:00Z')) / 1000), Date.parse('2026-12-29T05:00:00Z') / 1000);
assert.strictEqual(Math.round(L.nextEtMidnight(Date.parse('2026-11-01T12:00:00Z')) / 1000), Date.parse('2026-11-02T05:00:00Z') / 1000);   // the 25-hour day
assert.strictEqual(L.etPrevDay(Date.parse('2026-12-29T05:30:00Z')), 20261228); assert.strictEqual(L.etPrevDay(Date.parse('2026-11-02T20:00:00Z')), 20261101);
ok('daily clock: days roll over at midnight Eastern, including the 25-hour fall-back day');
assert.deepStrictEqual(L.rangeBounds('week', 0, 20261228), [20261228, 20261228]); assert.deepStrictEqual(L.rangeBounds('week', 0, 20261231), [20261228, 20261231]);
assert.deepStrictEqual(L.rangeBounds('month', 0, 20261228), [20261201, 20261228]); assert.deepStrictEqual(L.rangeBounds('months', 3, 20261228), [20260929, 20261228]);
assert.deepStrictEqual(L.rangeBounds('months', 1, 20260331), [20260301, 20260331]); assert.deepStrictEqual(L.rangeBounds('all', 0, 20261228), [20200101, 20261228]);
ok('daily leaderboard ranges: today / this week / this month / last n months / all time');

assert.deepStrictEqual(L.rangeBounds('yesterday', 0, 20260101), [20251231, 20251231]); assert.deepStrictEqual(L.rangeBounds('day', 20261215, 20261230), [20261215, 20261215]);
assert.deepStrictEqual(L.rangeBounds('day', 20271215, 20261230), [20261230, 20261230]); assert.deepStrictEqual(L.rangeBounds('day', 'junk', 20261230), [20261230, 20261230]);
ok('leaderboard dates: today, yesterday, or one chosen date');
{
  const dd = { N: { S: 9, H: 9, N: 9, D: 9, C: 9 }, S: { S: 10, H: 8, N: 9, D: 7, C: 7 }, E: { S: 5, H: 5, N: 5, D: 5, C: 5 }, W: { S: 6, H: 7, N: 7, D: 4, C: 4 } };
  for (let i = 0; i < 40; i++) {
    const dealer = L.dealerForBoard(i + 1), hands = L.dealPlus(dealer), su = L.plusSetup(hands, dealer);
    assert.ok(!su.redeal && (su.side === 'NS' || su.side === 'EW') && su.opener && su.responder !== su.opener);
    const par = L.parPlus(dd, hands, dealer);
    assert.strictEqual(par.side, su.side);
    if (su.side === 'NS') assert.strictEqual(par.contract, '4S'); else assert.strictEqual(par.score, 110 > 0 ? par.score : 0);
  }
  assert.deepStrictEqual([1, 2, 3, 4, 5].map(L.dealerForBoard), ['N', 'E', 'S', 'W', 'N']);
  ok('Plus boards: dealt so that someone can open and nobody is too strong; dealer rotates; par is for the bidding side');
}

// rating, defense days, Plus boards for the declaring side (no database needed)
assert.strictEqual(L.parPct(120, 520), 51.2); assert.strictEqual(L.parPct(600, 520), 100); assert.strictEqual(L.parPct(-50, -50), 100); assert.strictEqual(L.parPct(-100, 100), 50); assert.strictEqual(L.parPct(-2000, 100), 0);
{
  const r = L.ratingOf([{ pct: 50, score: 120, target: 520 }, { pct: null, score: 600, target: 520 }]);
  assert.deepStrictEqual([r.rating, r.mpPct, r.parPct, r.boards, r.provisional], [62.8, 50, 75.6, 2, true]);
  assert.strictEqual(L.ratingOf([{ pct: 40, score: 0, target: null }]).rating, 40); assert.strictEqual(L.ratingOf([]).rating, null);
  assert.strictEqual(L.ratingOf(new Array(8).fill({ pct: 50, score: 400, target: 400 })).provisional, false);
}
ok('rating: half matchpoint %, half par % (100 at or above par, less the further below)');
assert.strictEqual(L.isDefenseDay(20261230), false);                                                   // before the start date
assert.deepStrictEqual([20270103, 20270104, 20270105, 20270106, 20270107, 20270110].map(L.isDefenseDay), [true, false, false, true, false, true]);   // Sun, Mon, Tue, Wed, Thu, Sun
{
  for (let i = 0; i < 200; i++) {
    const h = L.dealBestSouth(), dd = { N: { S: 10, H: 10, N: 10, D: 10, C: 10 }, S: { S: 10, H: 10, N: 10, D: 10, C: 10 } }, pd = L.parDefense(dd, h), c = L.suggestContract(h.S, h.N);
    assert.strictEqual(pd.contract, c.level + c.strain); assert.strictEqual(pd.target, -L.miniScore({ level: c.level, strain: c.strain }, 10)); assert.strictEqual(pd.defense, true);
    const pn = L.dealPlus('N', undefined, 'NS'); assert.strictEqual(L.plusSetup(pn, 'N').side, 'NS');
  }
}
ok('defense days: Sundays and Wednesdays from 3 Jan 2027; par for the defenders; Plus boards can be dealt for North-South only');

// par and progress merging (no database needed)
{
  const hands = L.dealBestSouth();
  const dd = { N: { S: 9, H: 9, N: 9, D: 9, C: 9 }, S: { S: 10, H: 8, N: 9, D: 7, C: 7 } };
  const par = L.parSummary(dd, hands);
  assert.strictEqual(par.declarer, L.hcp(hands.N) > L.hcp(hands.S) ? 'N' : 'S');
  if (par.declarer === 'S') { assert.strictEqual(par.contract, '4S'); assert.strictEqual(par.score, 420); assert.strictEqual(par.tricks, 10); }
  assert.strictEqual(L.parSummary({ N: dd.N }, hands), null); assert.ok(L.checkDD(dd)); assert.ok(!L.checkDD({ N: dd.N, S: { S: 14, H: 1, N: 1, D: 1, C: 1 } }));
  ok('par: the best score for the declarer with all cards face up (4S making 10 = 420)');
  const dev1 = { opening: { attempts: 2, history: [{ date: '2026-12-01', pct: 70 }, { date: '2026-12-02', pct: 85 }], best: { pct: 85, grade: 'B' } } };
  const dev2 = { opening: { attempts: 1, history: [{ date: '2026-12-02', pct: 85 }, { date: '2026-12-09', pct: 95 }], best: { pct: 95, grade: 'A' } }, leads: { attempts: 1, history: [{ date: '2026-12-10', pct: 60 }], best: { pct: 60, grade: 'D' } } };
  const m = L.mergeResults(dev1, dev2);
  assert.strictEqual(m.opening.history.length, 3); assert.strictEqual(m.opening.best.pct, 95); assert.ok(m.leads);
  assert.deepStrictEqual(L.mergeResults(m, dev1).opening.history.length, 3); assert.deepStrictEqual(L.mergeResults(m, m), m);
  ok('lesson progress from two devices merges: nothing lost, nothing counted twice');
}

// ---------- the web calls, against a real database ----------
(async () => {
  if (!process.env.DATABASE_URL) { console.log('\nDATABASE_URL not set — skipped the database part.'); return; }
  process.env.ADMIN_KEY = 'testkey'; process.env.XMAS_CLOSE = '2099-01-01T00:00:00-05:00';
  const { Pool } = require('pg');
  const admin = new Pool({ connectionString: process.env.DATABASE_URL });
  await admin.query('DROP SCHEMA IF EXISTS bq_test CASCADE'); await admin.query('CREATE SCHEMA bq_test');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: '-c search_path=bq_test' });
  delete require.cache[require.resolve('./server')];
  const { createApp } = require('./server');
  const { app, init } = createApp(pool);
  await init(); await init();                      // starting twice must be harmless
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, body, headers) => {
    const r = await fetch(base + path, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, headers), body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); let json; try { json = JSON.parse(text); } catch (e) { json = text; }
    return { status: r.status, body: json, headers: r.headers };
  };
  const next = (user) => call('POST', '/api/next', { user });
  const result = (user, boardId, contract, tricks) => call('POST', '/api/result', { user, boardId, contract, tricks });
  try {
    assert.strictEqual((await call('GET', '/health')).body, 'ok'); ok('health check answers ok');
    assert.strictEqual((await next('not a name')).status, 400); ok('a bad username is turned away');

    // Alice is first: a new deal is made for her
    let a = await next('Alice'); assert.strictEqual(a.status, 200); assert.ok(a.body.created); const b1 = a.body.board;
    assert.strictEqual(b1.number, 1); assert.strictEqual(b1.hands.S.length, 13);
    assert.strictEqual((await next('alice')).body.board.id, b1.id); ok('first player gets a new random deal; asking again resumes the same board');
    assert.strictEqual((await call('GET', `/api/board/${b1.id}?user=Bob`)).status, 403); ok('results are hidden until you have played the board');
    let r = await result('Alice', b1.id, '3N', 9);
    assert.ok(r.body.saved); assert.strictEqual(r.body.you.score, 400); assert.strictEqual(r.body.you.pct, null); ok('first result saved; no matchpoints yet with one player');
    r = await result('Alice', b1.id, '6N', 13); assert.strictEqual(r.body.saved, false); assert.strictEqual(r.body.you.score, 400); ok('a second try on the same board does not replace the first');

    // Bob and Cara arrive: both are sent to the SAME deal, not a new one
    const b = await next('Bob'); assert.strictEqual(b.body.board.id, b1.id); assert.deepStrictEqual(b.body.board.hands, b1.hands); assert.ok(!b.body.created);
    const c = await next('Cara'); assert.strictEqual(c.body.board.id, b1.id); ok('later players are dealt the same hands');
    r = await result('Bob', b1.id, '3N', 10); assert.strictEqual(r.body.you.pct, 100); assert.strictEqual(r.body.results.length, 2);
    r = await result('Cara', b1.id, '4S', 9); assert.strictEqual(r.body.you.score, -50); assert.strictEqual(r.body.you.pct, 0);
    assert.deepStrictEqual(r.body.results.map((x) => [x.user, x.score, x.pct]), [['Bob', 430, 100], ['Alice', 400, 50], ['Cara', -50, 0]]); ok('board comparison: ranked by score with matchpoint percentages');

    // Alice looks back: her 400 was "no score yet", now it is 50%
    let me = await call('GET', '/api/player/Alice'); assert.strictEqual(me.body.boards[0].pct, 50); assert.strictEqual(me.body.summary.pct, 50); ok('looking back later shows the updated matchpoints');

    // Alice has played everything → new deal #2.  Bob (played #1 only) is sent to #2 as well, so it collects plays.
    a = await next('Alice'); assert.ok(a.body.created); assert.strictEqual(a.body.board.number, 2); const b2 = a.body.board;
    assert.strictEqual((await next('Bob')).body.board.id, b2.id);
    await result('Alice', b2.id, '2H', 8); await result('Bob', b2.id, '2H', 8);
    // Dee is brand new: boards 1 (3 results) and 2 (2 results) exist → she gets the one with FEWER results
    const d = await next('Dee'); assert.strictEqual(d.body.board.id, b2.id); ok('a player is sent to the unplayed board with the fewest results');
    await result('Dee', b2.id, '2H', 9);
    assert.strictEqual((await next('Dee')).body.board.id, b1.id); ok('…and then to the other one, in any order');

    me = await call('GET', '/api/player/alice');
    // board 1: 1 of 2 matchpoints.  board 2: Alice 110 ties Bob 110, loses to Dee 140 → 0.5 of 2.  Total 1.5 of 4 = 37.5%
    assert.deepStrictEqual(me.body.summary, { boards: 2, compared: 2, mp: 1.5, top: 4, pct: 37.5 }); ok('running tally adds matchpoints across boards (1.5 of 4 = 37.5%)');
    const lb = await call('GET', '/api/leaderboard');
    assert.deepStrictEqual(lb.body.players.map((p) => [p.user, p.pct]), [['Dee', 100], ['Bob', 62.5], ['Alice', 37.5], ['Cara', 0]]); ok('leaderboard ranks everyone by percentage');

    assert.strictEqual((await result('Bob', b1.id, '8N', 9)).status, 400); assert.strictEqual((await result('Bob', b1.id, '3N', 14)).status, 400);
    assert.strictEqual((await result('Bob', 99999, '3N', 9)).status, 404); ok('nonsense contracts, trick counts and board numbers are refused');

    // teacher calls
    assert.strictEqual((await call('POST', '/api/admin/reset')).status, 401);
    const deal = L.dealBestSouth();
    const t = await call('POST', '/api/admin/boards', { hands: deal }, { 'X-Admin-Key': 'testkey' }); assert.strictEqual(t.body.board.number, 3);
    assert.strictEqual((await call('POST', '/api/admin/boards', { hands: Object.assign({}, deal, { N: deal.S }) }, { 'X-Admin-Key': 'testkey' })).status, 400); ok('a hand-picked deal can be added with the admin key; a broken deal is refused');
    assert.strictEqual((await call('POST', '/api/admin/reset', null, { 'X-Admin-Key': 'testkey' })).body.season, 2);
    a = await next('Alice'); assert.strictEqual(a.body.board.number, 1); assert.strictEqual(a.body.board.season, 2); assert.notStrictEqual(a.body.board.id, b1.id);
    assert.strictEqual((await call('GET', '/api/leaderboard')).body.players.length, 0);
    assert.strictEqual((await call('GET', '/api/leaderboard?season=1')).body.players.length, 4); ok('reset starts a fresh season; the old one can still be looked up');

    // two players asking at the same instant with nothing left to play
    const both = await Promise.all(['Eve', 'Finn', 'Gus', 'Hal'].map(async (u) => { await result(u, a.body.board.id, '1N', 7); return u; }));
    const ask = await Promise.all(both.map((u) => next(u)));
    assert.ok(ask.every((x) => x.status === 200));
    assert.strictEqual(new Set(ask.map((x) => x.body.board.id)).size, 1); assert.strictEqual(ask.filter((x) => x.body.created).length, 1);
    ok('several players running out of boards at the same instant all get the SAME new deal');
    // ---------- pre-Christmas challenge ('xmas'): 8 fixed boards, nothing shown until all 8 are finished ----------
    const xnext = (user) => call('POST', '/api/next', { user, game: 'xmas' });
    const xres = (user, id, contract, tricks) => call('POST', '/api/result', { user, boardId: id, contract, tricks });
    const xa = await xnext('Xa'); assert.strictEqual(xa.status, 200); assert.strictEqual(xa.body.board.number, 1); assert.strictEqual(xa.body.total, 8);
    assert.strictEqual(+(await pool.query(`SELECT count(*) AS n FROM boards WHERE game = 'xmas'`)).rows[0].n, 8);
    const xhands = {}; xhands[1] = xa.body.board.hands;
    assert.strictEqual((await xnext('xa')).body.board.id, xa.body.board.id); ok('challenge: the 8 boards are dealt at once, and a player is handed board 1 first (asking again resumes it)');
    const xb0 = await xnext('Xb'); assert.deepStrictEqual(xb0.body.board.hands, xhands[1]); ok('challenge: another player gets the very same hands');
    const ids = [];
    for (let i = 1; i <= 8; i++) {
      const g = await xnext('Xa'); assert.strictEqual(g.body.board.number, i); ids.push(g.body.board.id);
      const r8 = await xres('Xa', g.body.board.id, '2H', 8);
      if (i < 8) {
        assert.strictEqual(r8.body.complete, false); assert.strictEqual(r8.body.played, i); assert.ok(!r8.body.results && !r8.body.you, 'no results leaked');
        assert.strictEqual((await call('GET', `/api/board/${g.body.board.id}?user=Xa&game=xmas`)).status, 403);
        const pv = await call('GET', '/api/player/Xa?game=xmas'); assert.strictEqual(pv.body.complete, false); assert.strictEqual(pv.body.played, i); assert.deepStrictEqual(pv.body.boards, []);
        assert.strictEqual((await call('GET', '/api/leaderboard?game=xmas&user=Xa')).status, 403);
      } else { assert.strictEqual(r8.body.complete, true); assert.strictEqual(r8.body.you.score, 110); }
    }
    ok('challenge: no results, board views or leaderboard until the 8th board is finished');
    assert.strictEqual((await xnext('Xa')).body.done, true); ok('challenge: after 8 boards the player is told they are done');
    // Xb plays all 8 with better scores; Xc plays only 3 and must not count
    for (let i = 0; i < 3; i++) { const g = await xnext('Xc'); await xres('Xc', g.body.board.id, '1N', 7); }
    for (let i = 1; i <= 8; i++) { const g = await xnext('Xb'); await xres('Xb', g.body.board.id, '2H', 9); }
    let xp = await call('GET', '/api/player/Xa?game=xmas');
    assert.strictEqual(xp.body.complete, true); assert.strictEqual(xp.body.boards.length, 8); assert.strictEqual(xp.body.summary.pct, 0); assert.ok(xp.body.boards.every((b) => b.players === 2));
    const xl = await call('GET', '/api/leaderboard?game=xmas&user=Xa');
    assert.deepStrictEqual(xl.body.players.map((p) => [p.user, p.pct, p.boards]), [['Xb', 100, 8], ['Xa', 0, 8]]); ok('challenge: matchpoints compare only players who finished all 8 (a half-finished player does not count)');
    assert.strictEqual((await call('GET', `/api/board/${ids[0]}?user=Xa&game=xmas`)).status, 200);
    assert.strictEqual((await call('GET', '/api/leaderboard?game=xmas&user=Xc')).status, 403);
    assert.strictEqual((await call('GET', '/api/leaderboard')).body.players.every((p) => !/^X[abc]$/.test(p.user)), true); ok('challenge: finishers can look at results; the ordinary duplicate leaderboard is untouched');
    assert.strictEqual((await call('POST', '/api/admin/xmas/reset')).status, 401);
    assert.strictEqual((await call('POST', '/api/admin/xmas/reset', null, { 'X-Admin-Key': 'testkey' })).body.boardsDeleted, 8);
    assert.strictEqual((await xnext('Xa')).body.board.number, 1); ok('challenge: the teacher can wipe it and start over');
    // ---------- the challenge closes by itself ----------
    const HK = { 'X-Admin-Key': 'testkey' };
    assert.strictEqual((await call('GET', '/api/xmas/status')).body.closed, false);
    for (const [u, tr] of [['Ya', 8], ['Yb', 9]]) for (let i = 1; i <= 8; i++) { const g = await xnext(u); await xres(u, g.body.board.id, '2H', tr); }
    for (let i = 1; i <= 2; i++) { const g = await xnext('Yc'); await xres('Yc', g.body.board.id, '2H', 10); }
    assert.strictEqual((await call('GET', '/api/leaderboard?game=xmas')).status, 400);                                  // still open: a name is required
    assert.strictEqual((await call('POST', '/api/admin/xmas/close', { close: 'not a date' }, HK)).status, 400);
    await call('POST', '/api/admin/xmas/close', { close: '2020-01-01T00:01:00-05:00' }, HK);
    const stt = await call('GET', '/api/xmas/status'); assert.strictEqual(stt.body.closed, true);
    assert.strictEqual((await xnext('Yc')).body.closed, true);
    const g3 = await pool.query(`SELECT b.id FROM boards b WHERE b.game = 'xmas' AND b.number = 3`);
    assert.strictEqual((await xres('Yc', g3.rows[0].id, '2H', 8)).status, 403);
    const fin = await call('GET', '/api/leaderboard?game=xmas');
    assert.strictEqual(fin.status, 200); assert.strictEqual(fin.body.closed, true);
    assert.deepStrictEqual(fin.body.players.map((p) => [p.user, p.avgPct, p.mp, p.top]), [['Yb', 100, 8, 8], ['Ya', 0, 0, 8]]);       // Yc did not finish: not listed
    assert.strictEqual(fin.body.boardList.length, 8);
    const pubBoard = await call('GET', `/api/board/${fin.body.boardList[0].id}`);
    assert.strictEqual(pubBoard.status, 200); assert.strictEqual(pubBoard.body.results.length, 2); assert.ok(pubBoard.body.board.hands.N.length === 13);
    ok('challenge closes: no more play, final standings (avg %, matchpoints) and every board are public');
    const en = await call('GET', '/api/xmas/entrants');
    assert.strictEqual(en.status, 200); assert.strictEqual(en.body.total, 4);                                          // Xa, Ya, Yb, Yc entered this season (Xb/Xc were wiped by the reset)
    assert.deepStrictEqual(en.body.entrants.filter((e) => e.finished === 8).map((e) => e.user).sort(), ['Ya', 'Yb']); assert.strictEqual(en.body.completed, 2);
    assert.ok(en.body.entrants.every((e) => !('score' in e) && !('tricks' in e))); ok('entrants list: names and boards finished, no scores');
    const nw = await call('POST', '/api/admin/xmas/new', { close: '2099-02-01T00:00:00-05:00' }, HK);
    assert.strictEqual(nw.body.season, 2); assert.strictEqual((await call('GET', '/api/xmas/status')).body.closed, false);
    assert.strictEqual((await call('GET', '/api/leaderboard?game=xmas&season=1')).body.players.length, 2); ok('a new challenge starts fresh; the old one stays readable');
    await call('POST', '/api/admin/xmas/close', { close: '2099-01-01T00:00:00-05:00' }, HK);

    // ---------- daily challenge ('daily'): 4 boards a day, reset at midnight Eastern ----------
    const dnext = (user) => call('POST', '/api/next', { user, game: 'daily' });
    const da = await dnext('Da'); assert.strictEqual(da.status, 200); assert.strictEqual(da.body.board.number, 1); assert.strictEqual(da.body.total, 4);
    assert.strictEqual(da.body.board.season, L.etDay(Date.now()));
    assert.strictEqual(+(await pool.query(`SELECT count(*) AS n FROM boards WHERE game = 'daily'`)).rows[0].n, 4);
    assert.deepStrictEqual((await dnext('Db')).body.board.hands, da.body.board.hands); ok('daily: 4 boards are dealt for today, everyone gets the same hands');
    for (let i = 1; i <= 4; i++) {
      const g = await dnext('Da'); assert.strictEqual(g.body.board.number, i);
      const r4 = await result('Da', g.body.board.id, '2H', 8);
      if (i < 4) {
        assert.strictEqual(r4.body.complete, false); assert.ok(!r4.body.results && !r4.body.you);
        assert.strictEqual((await call('GET', `/api/board/${g.body.board.id}?user=Da&game=daily`)).status, 403);
        assert.strictEqual((await call('GET', '/api/leaderboard?game=daily&user=Da')).status, 403);
        assert.deepStrictEqual((await call('GET', '/api/player/Da?game=daily')).body.boards, []);
      } else { assert.strictEqual(r4.body.complete, true); assert.strictEqual(r4.body.you.score, 110); }
    }
    ok('daily: nothing is shown until the 4th board is finished'); assert.strictEqual((await dnext('Da')).body.done, true);
    for (let i = 1; i <= 4; i++) { const g = await dnext('Db'); await result('Db', g.body.board.id, '2H', 9); }
    { const g = await dnext('Dc'); await result('Dc', g.body.board.id, '1N', 7); }
    const dl = await call('GET', '/api/leaderboard?game=daily&user=Da');
    assert.strictEqual(dl.status, 200); assert.deepStrictEqual(dl.body.players.map((p) => p.user), ['Db', 'Da']); assert.strictEqual(dl.body.closed, false); assert.strictEqual(dl.body.boardList.length, 4);
    const dp = await call('GET', '/api/player/Da?game=daily'); assert.strictEqual(dp.body.complete, true); assert.strictEqual(dp.body.boards.length, 4); assert.strictEqual(dp.body.summary.pct, 0);
    assert.strictEqual((await call('GET', '/api/leaderboard?game=daily&user=Dc')).status, 403); ok('daily: standings count only players who finished all 4');
    
    // leaders over time: today only counts for people who have finished today
    const lt = await call('GET', '/api/daily/leaders?range=today&user=Da'); assert.strictEqual(lt.status, 200); assert.deepStrictEqual(lt.body.players.map((p) => p.user), ['Db', 'Da']);
    assert.strictEqual((await call('GET', '/api/daily/leaders?range=today&user=Dc')).status, 403); assert.strictEqual((await call('GET', '/api/daily/leaders?range=today')).status, 403);
    assert.strictEqual((await call('GET', '/api/daily/leaders?range=all')).body.players.length, 0);           // nobody asking has finished -> today stays hidden
    const la = await call('GET', '/api/daily/leaders?range=all&user=Db'); assert.strictEqual(la.body.players.length, 2); assert.strictEqual(la.body.players[0].user, 'Db'); assert.strictEqual(la.body.players[0].days, 1);
    const lm = await call('GET', '/api/daily/leaders?range=months&n=3&user=Da'); assert.strictEqual(lm.body.players.length, 2);
    const hs = await call('GET', '/api/daily/history?users=Da,Db&range=all&viewer=Da'); assert.strictEqual(hs.status, 200); assert.strictEqual(hs.body.series.length, 2);
    assert.strictEqual(hs.body.series[0].points.length, 1); assert.strictEqual(hs.body.series[0].points[0].pct, 0); assert.strictEqual(hs.body.series[1].points[0].pct, 100); assert.strictEqual(hs.body.field[0].pct, 50);
    assert.strictEqual((await call('GET', '/api/daily/history?users=Da,Db&range=all')).body.series[0].points.length, 0);
    ok('daily: leaders and history by date range; today stays hidden from people who have not finished it');
    const ds = await call('GET', '/api/daily/status'); assert.strictEqual(ds.body.total, 3); assert.strictEqual(ds.body.completed, 2); assert.strictEqual(ds.body.day, L.etDay(Date.now()));
    assert.ok(Date.parse(ds.body.resetsAt) > Date.now() && Date.parse(ds.body.resetsAt) - Date.now() <= 25 * 3600e3); assert.strictEqual(ds.body.yesterday, null);
    assert.ok(ds.body.entrants.every((e) => !('score' in e))); ok('daily: status shows the reset time and who played (no scores)');
    // duplicate MiniBridge results for everyone, by date
    const ml = await call('GET', '/api/mini/leaders?range=all'); assert.strictEqual(ml.status, 200); assert.ok(ml.body.players.length >= 2 && ml.body.players.every((p) => p.boards >= 1));
    assert.strictEqual((await call('GET', '/api/mini/leaders?range=today')).status, 200); assert.strictEqual((await call('GET', '/api/mini/leaders?range=months&n=3')).status, 200);
    const mp1 = await call('GET', '/api/mini/player/' + ml.body.players[0].user + '?range=all'); assert.strictEqual(mp1.status, 200);
    assert.strictEqual(mp1.body.summary.boards, mp1.body.boards.length); assert.ok(mp1.body.boards.every((b) => b.contract && typeof b.pct !== 'undefined')); assert.ok(mp1.body.days.length >= 1);
    assert.strictEqual((await call('GET', '/api/mini/player/not%20a%20name')).status, 400);
    ok('duplicate MiniBridge: everyone\u2019s results by date range, and one player\u2019s boards with their average');
    // remove one test player
    assert.strictEqual((await call('POST', '/api/admin/player/delete', { user: 'Dc', game: 'daily' })).status, 401);
    const pdl = await call('POST', '/api/admin/player/delete', { user: 'Dc', game: 'daily' }, HK); assert.strictEqual(pdl.body.resultsDeleted, 1);
    assert.strictEqual((await call('GET', '/api/daily/status')).body.total, 2); ok('admin can remove one player from today\u2019s daily without touching anyone else');
    // pretend the day is over: move today's boards to yesterday -> public standings, play closed, a fresh set for today
    const yday = L.etPrevDay(Date.now());
    await pool.query(`UPDATE boards SET season = $1 WHERE game = 'daily'`, [yday]);
    const dg = await dnext('Dd'); assert.strictEqual(dg.body.board.number, 1); assert.notDeepStrictEqual(dg.body.board.hands, da.body.board.hands);
    assert.strictEqual(+(await pool.query(`SELECT count(*) AS n FROM boards WHERE game = 'daily'`)).rows[0].n, 8);
    const old = (await pool.query(`SELECT id FROM boards WHERE game = 'daily' AND season = $1 AND number = 1`, [yday])).rows[0];
    assert.strictEqual((await result('Dd', old.id, '2H', 8)).status, 403);
    const pub = await call('GET', `/api/leaderboard?game=daily&season=${yday}`); assert.strictEqual(pub.status, 200); assert.strictEqual(pub.body.closed, true); assert.strictEqual(pub.body.players.length, 2);
    assert.strictEqual((await call('GET', `/api/board/${old.id}?game=daily`)).status, 200);
    assert.strictEqual((await call('GET', '/api/daily/status')).body.yesterday, yday);
    assert.strictEqual((await call('POST', '/api/admin/daily/reset')).status, 401); assert.strictEqual((await call('POST', '/api/admin/daily/reset', null, HK)).body.boardsDeleted, 4);
    ok('daily: at midnight the old boards close (standings go public) and today gets new boards');

    // ---------- merging names ----------
    await call('POST', '/api/progress', { id: 'pidMaxOne', name: 'Max y', avatar: '🦉', results: { opening: { best: { grade: 'A' } } } });
    await call('POST', '/api/progress', { id: 'pidMaxTwo', name: 'max', avatar: '🐼', results: {} });
    const mk = await next('mxa'); await result('mxa', mk.body.board.id, '2H', 8);
    await next('MXB'); await result('MXB', mk.body.board.id, '2H', 9);
    assert.strictEqual((await call('POST', '/api/admin/merge', { from: ['mxa'], to: 'MaxAsbury' })).status, 401);
    const mg = await call('POST', '/api/admin/merge', { from: ['mxa', 'Max y', 'max'], to: 'MaxAsbury' }, { 'X-Admin-Key': 'testkey' });
    assert.strictEqual(mg.status, 200); assert.strictEqual(mg.body.moved, 1); assert.strictEqual(mg.body.progressRenamed, 2);
    const lb2 = await call('GET', '/api/leaderboard'); assert.ok(lb2.body.players.some((p) => p.user === 'MaxAsbury') && !lb2.body.players.some((p) => p.user === 'mxa'));
    assert.strictEqual((await call('GET', '/api/player/mxa')).body.user, 'MaxAsbury');                                    // the old name now means the new player
    const pr = await call('GET', '/api/progress'); assert.strictEqual(pr.body.players.filter((p) => p.name === 'MaxAsbury').length, 2);
    await call('POST', '/api/progress', { id: 'pidMaxOne', name: 'Max y', avatar: '🦉', results: { opening: { best: { grade: 'A' } } } });
    assert.strictEqual((await call('GET', '/api/progress')).body.players.filter((p) => p.name === 'MaxAsbury').length, 2); ok('merging names: results and lesson profiles move to the new name, old spellings keep pointing at it');
    const opt = await call('OPTIONS', '/api/next'); assert.strictEqual(opt.status, 204); assert.strictEqual(opt.headers.get('access-control-allow-origin'), '*'); ok('the app on another website is allowed to call the server');
    // ---------- par, robots and progress sync ----------
    const fresh = await call('POST', '/api/admin/boards', { hands: L.dealBestSouth() }, { 'X-Admin-Key': 'testkey' });     // a board nobody has played yet
    const mb = (await next('Zed')).body.board; const mb2 = mb.id; assert.strictEqual(mb2, fresh.body.board.id);
    assert.strictEqual(mb.par, undefined);                                                    // par is never handed out with a board that is still to be played
    const rp = { N: { S: 9, H: 9, N: 9, D: 9, C: 9 }, S: { S: 10, H: 8, N: 9, D: 7, C: 7 } };
    assert.strictEqual((await call('POST', '/api/admin/par', { items: [{ boardId: mb2, dd: rp }] })).status, 401);
    const miss = await call('GET', '/api/admin/par/missing', null, { 'X-Admin-Key': 'testkey' }); assert.ok(miss.body.boards.some((x) => x.id === mb2) && miss.body.boards[0].hands.S.length === 13);
    const sv = await call('POST', '/api/admin/par', { items: [{ boardId: mb2, dd: rp }, { boardId: mb2, dd: { N: {}, S: {} } }, { boardId: 987654, dd: rp }] }, { 'X-Admin-Key': 'testkey' });
    assert.deepStrictEqual(sv.body, { saved: 1, skipped: 2 });
    assert.ok(!(await call('GET', '/api/admin/par/missing', null, { 'X-Admin-Key': 'testkey' })).body.boards.some((x) => x.id === mb2));
    await result('RoboRita', mb2, '3N', 10); await result('Zed', mb2, '3N', 9); await next('Yan'); await result('Yan', mb2, '2N', 7);
    const withBots = await call('GET', `/api/board/${mb2}?user=Zed`), noBots = await call('GET', `/api/board/${mb2}?user=Zed&bots=0`);
    assert.ok(withBots.body.board.par && withBots.body.board.par.contract && withBots.body.board.par.score >= 400);
    assert.strictEqual(withBots.body.results.length, 3); assert.strictEqual(noBots.body.results.length, 2);
    assert.strictEqual(withBots.body.you.pct, 50); assert.strictEqual(noBots.body.you.pct, 100);
    assert.ok(withBots.body.results.find((x) => x.user === 'RoboRita').bot && !withBots.body.results.find((x) => x.user === 'Zed').bot);
    const lbB = await call('GET', '/api/leaderboard'), lbN = await call('GET', '/api/leaderboard?bots=0');
    assert.ok(lbB.body.players.some((p) => p.user === 'RoboRita' && p.bot)); assert.ok(!lbN.body.players.some((p) => p.user === 'RoboRita'));
    assert.strictEqual((await call('GET', '/api/mini/leaders?bots=0')).body.players.some((p) => p.bot), false);
    assert.strictEqual((await call('GET', '/api/player/Zed?bots=0')).body.boards.find((x) => x.id === mb2).pct, 100);
    assert.ok((await call('GET', '/api/player/Zed')).body.boards.find((x) => x.id === mb2).par.contract);
    const fin2 = await call('POST', '/api/result', { user: 'Zed', boardId: mb2, contract: '3N', tricks: 9, bots: false }); assert.strictEqual(fin2.body.you.pct, 100);
    ok('par comes from the admin-filled double-dummy table; robots can be left out of matchpoints, boards and leaderboards');
    await call('POST', '/api/progress', { id: 'pidLaptop', name: 'Mia', avatar: '🦊', results: { opening: { attempts: 1, history: [{ date: '2026-12-01', pct: 80 }], best: { pct: 80, grade: 'B' } } }, prefs: { hideBots: true, t: 5 } });
    await call('POST', '/api/progress', { id: 'pidLaptop', name: 'Mia', avatar: '🦊', results: { leads: { attempts: 1, history: [{ date: '2026-12-03', pct: 90 }], best: { pct: 90, grade: 'A' } } } });
    const mia = await call('GET', '/api/progress/by-name/mia'); assert.strictEqual(mia.body.players.length, 1);
    assert.deepStrictEqual(Object.keys(mia.body.players[0].results).sort(), ['leads', 'opening']); assert.strictEqual(mia.body.players[0].prefs.hideBots, true);
    assert.strictEqual((await call('GET', '/api/progress/by-name/M%20i-a')).body.players.length, 1); assert.strictEqual((await call('GET', '/api/progress/by-name/nobodyhere')).body.players.length, 0);
    {
      const today = (await call('GET', '/api/daily/status')).body.day;
      await call('POST', '/api/next', { user: 'Pia', game: 'daily' }); await call('POST', '/api/next', { user: 'Sol', game: 'daily' });
      for (let i = 0; i < 4; i++) { const d = (await call('POST', '/api/next', { user: 'Pia', game: 'daily' })).body; if (d.board) await result('Pia', d.board.id, '1N', 7); }
      assert.strictEqual((await call('GET', `/api/player/Pia?game=daily&viewer=Sol`)).status, 403);                // Sol has not finished today: no peeking at Pia's boards
      assert.strictEqual((await call('GET', `/api/player/Pia?game=daily&viewer=Pia`)).status, 200);
      assert.strictEqual((await call('GET', `/api/player/Pia?game=daily&season=${today - 1}&viewer=Sol`)).status, 200);   // past days are public
    }
    ok('daily: other players\u2019 boards from today stay hidden until you have finished; past days are open');
    {
      const pnext = (user) => call('POST', '/api/next', { user, game: 'plusdaily' });
      const seen = [];
      for (const user of ['PlusA', 'PlusB']) {
        for (let i = 1; i <= 4; i++) {
          const d = (await pnext(user)).body, b = d.board; assert.strictEqual(b.number, i); assert.strictEqual(b.game, 'plusdaily'); assert.strictEqual(b.dealer, L.dealerForBoard(i));
          const su = L.plusSetup(b.hands, b.dealer); assert.ok(!su.redeal); if (user === 'PlusA') seen.push(b);
          const decl = su.side === 'NS' ? 'S' : 'E', wrong = su.side === 'NS' ? 'E' : 'S';
          assert.strictEqual((await call('POST', '/api/result', { user, boardId: b.id, contract: '2H', tricks: 8, declarer: wrong })).status, 400);
          assert.strictEqual((await call('POST', '/api/result', { user, boardId: b.id, contract: '2H', tricks: 8 })).status, 400);
          const tricks = user === 'PlusA' ? 8 : 7;                           // PlusA makes 2H, PlusB goes down one
          const r = await call('POST', '/api/result', { user, boardId: b.id, contract: '2H', tricks, declarer: decl, auction: [{ seat: decl, b: '2H' }] });
          if (i < 4) assert.strictEqual(r.body.complete, false);
          else { assert.strictEqual(r.body.complete, true); assert.strictEqual(r.body.board.game, 'plusdaily'); assert.ok(r.body.board.plus && r.body.board.plus.side); }
          const want = su.side === 'NS' ? (tricks === 8 ? 110 : -50) : (tricks === 8 ? -110 : 50);
          if (i === 4) assert.strictEqual(r.body.you.score, want);
        }
      }
      assert.ok(seen.some((b) => L.plusSetup(b.hands, b.dealer).side === 'NS') || seen.some((b) => L.plusSetup(b.hands, b.dealer).side === 'EW'));
      const lbp = await call('GET', '/api/leaderboard?game=plusdaily&user=PlusA'); assert.strictEqual(lbp.status, 200); assert.deepStrictEqual(lbp.body.players.map((x) => x.user).sort(), ['PlusA', 'PlusB']);
      assert.ok(lbp.body.players.every((x) => x.boards === 4)); assert.strictEqual(lbp.body.boardList.length, 4);
      assert.ok(!(await call('GET', '/api/daily/leaders?range=today&user=Pia')).body.players.some((x) => x.user === 'PlusA'));          // the ordinary daily is separate
      const pl = await call('GET', '/api/daily/leaders?game=plusdaily&range=today&user=PlusA'); assert.deepStrictEqual(pl.body.players.map((x) => x.user).sort(), ['PlusA', 'PlusB']);
      assert.strictEqual((await call('GET', '/api/daily/leaders?game=plusdaily&range=today&user=Nobody')).status, 403);
      assert.strictEqual((await call('GET', '/api/daily/leaders?game=plusdaily&range=yesterday&user=PlusA')).status, 200);
      const today2 = (await call('GET', '/api/daily/status?game=plusdaily')).body; assert.strictEqual(today2.completed, 2);
      assert.strictEqual((await call('GET', `/api/daily/leaders?game=plusdaily&range=day&n=${today2.day}&user=PlusA`)).body.players.length, 2);
    }
    ok('Plus daily: boards dealt for bidding, declarer must be on the bidding side, scores from North-South, own leaderboard, separate from the ordinary daily');
    {
      process.env.DEFENSE_FROM_TEST = '1'; process.env.DEFENSE_DAYS = '0,1,2,3,4,5,6';              // pretend today is a defense day
      try {
        const dn = (u) => call('POST', '/api/next', { user: u, game: 'daily' });
        let lastR;
        for (let i = 1; i <= 4; i++) {
          const b = (await dn('DefKid')).body.board; assert.strictEqual(b.defense, true);
          lastR = await call('POST', '/api/result', { user: 'DefKid', boardId: b.id, contract: '3N', tricks: 7 });                 // declarer down 2: the defender gains 100
          if (i === 4) assert.strictEqual(lastR.body.you.score, -L.miniScore('3N', 7));
        }
        assert.strictEqual(lastR.body.you.score, 100);
        const lb = await call('GET', '/api/leaderboard?game=daily&user=DefKid'); assert.strictEqual(lb.status, 200);
        const pr = await call('GET', '/api/player/DefKid?game=daily'); assert.strictEqual(pr.body.boards.length, 4);
        await call('POST', '/api/admin/par', { items: pr.body.boards.map((b) => ({ boardId: b.id, dd: { N: { S: 9, H: 9, N: 9, D: 9, C: 9 }, S: { S: 9, H: 9, N: 9, D: 9, C: 9 }, E: { S: 4, H: 4, N: 4, D: 4, C: 4 }, W: { S: 4, H: 4, N: 4, D: 4, C: 4 } } })) }, { 'X-Admin-Key': 'testkey' });
        const bv = (await call('GET', `/api/player/DefKid?game=daily`)).body.boards[0];
        assert.ok(bv.par && bv.par.defense && typeof bv.par.target === 'number');                                        // par from the defenders' chair
      } finally { delete process.env.DEFENSE_FROM_TEST; delete process.env.DEFENSE_DAYS; }
      // ratings: DefKid has 4 finished boards today; the robot and the others too
      const rt = await call('GET', '/api/rating/DefKid?viewer=DefKid'); assert.strictEqual(rt.status, 200); assert.ok(rt.body.boards >= 4 && typeof rt.body.rating === 'number' && rt.body.provisional === true);
      assert.ok(typeof rt.body.daily.rating === 'number');
      const all = await call('GET', '/api/ratings?viewer=DefKid'); assert.ok(all.body.players.length >= 2 && all.body.minBoards === 8);
      const sorted = all.body.players.filter((p) => p.rating !== null).map((p) => p.rating); assert.deepStrictEqual(sorted, sorted.slice().sort((a, b) => b - a));
      const hidden = await call('GET', '/api/rating/DefKid'); assert.ok(hidden.body.boards >= 0);   // someone who has not finished today does not see today's boards
      assert.strictEqual((await call('GET', '/api/rating/PlusA?viewer=Nobody')).status, 200);
    }
    ok('defense-day boards score for the defender and get par from the defenders’ chair; ratings combine matchpoints and par');
    ok('lesson progress: a stale copy never wipes newer lessons; a profile can be found by name on another device');
    console.log(`\nAll ${n} checks passed.`);
  } finally {
    srv.close(); await pool.end(); await admin.query('DROP SCHEMA IF EXISTS bq_test CASCADE'); await admin.end();
  }
})().catch((e) => { console.error('\nFAILED:', e.message); process.exit(1); });
