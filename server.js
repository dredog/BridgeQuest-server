'use strict';
/* Bridge Quest duplicate server.
   Everyone plays the same deals; results are compared by matchpoints.
   Needs two settings (Railway supplies both):  PORT  and  DATABASE_URL  (a Postgres database).
   Optional:  ADMIN_KEY  — a word of your choosing that unlocks the /api/admin calls. */
const express = require('express');
const { Pool } = require('pg');
const L = require('./lib');

const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const GAMES = ['mini', 'bridge', 'xmas', 'daily', 'plusdaily'];      // 'bridge' is reserved for the full game later
// 'xmas' = the pre-Christmas challenge: one fixed set of 8 random boards, the same for every player, always in order.
// Nobody sees any results (not even their own) until they have finished all 8.  It keeps its own season (1) so the
// teacher's /api/admin/reset for the ordinary duplicate game never touches it.
const XMAS_BOARDS = 8;
// The challenge closes by itself at this moment (12:01 am Eastern on Christmas morning); after that nobody can play and the final
// standings are public.  XMAS_CLOSE (an ISO time such as 2026-12-25T00:01:00-05:00) can override it; /api/admin/xmas/new sets the next one.
const XMAS_CLOSE_DEFAULT = process.env.XMAS_CLOSE || '2026-12-25T00:01:00-05:00';

// 'daily' = the Daily Challenge: 4 boards, the same for everyone, that start over every night at midnight Eastern.  Its "season" is the
// Eastern date as a number (20261228), so the reset needs no clock job: tomorrow's first player simply asks for tomorrow's boards.
// Like the xmas challenge, results stay hidden until you have finished all 4; once the day is over they are public.
const DAILY_BOARDS = 4;
// 'plusdaily' = the MiniBridge Plus Daily: the same 4-boards-a-day rules, but the contract comes from a bidding auction between ONE side
// (the side that can open - see L.plusSetup).  Boards are dealt only when Plus can bid them, and the dealer rotates N, E, S, W.
// Scores are always kept from North-South's point of view (a South player whose side is defending gets the defenders' points).
const RANGES = ['today', 'yesterday', 'day', 'week', 'month', 'months', 'all'];     // date ranges the leaderboards understand ('day' = one chosen date, in n)
const isDaily = (g) => g === 'daily' || g === 'plusdaily';

// Robot players.  Their results are real results, but everyone can switch them off for their own comparisons (?bots=0 on the
// read calls, bots:false in the body of /api/result): then matchpoints, percentages and rankings are worked out without them.
// Extra robot names can be added in the BOTS setting (comma separated).
const BOT_KEYS = new Set(['roborita'].concat(String(process.env.BOTS || '').toLowerCase().split(/[\s,]+/).filter(Boolean)));
const isBot = (key) => BOT_KEYS.has(String(key || '').toLowerCase());
const noBotsOf = (req) => (req.query && req.query.bots === '0') || (req.body && req.body.bots === false);

// state.problem is a plain-English reason the database is not usable yet (null once it is)
function createApp(pool, state = { problem: null }) {
  const q = (text, params) => pool.query(text, params);

  /* ---------- database ---------- */
  async function init() {
    await q(`CREATE TABLE IF NOT EXISTS meta (key text PRIMARY KEY, value text NOT NULL)`);
    await q(`INSERT INTO meta (key, value) VALUES ('season', '1') ON CONFLICT (key) DO NOTHING`);
    await q(`CREATE TABLE IF NOT EXISTS boards (
      id serial PRIMARY KEY,
      game text NOT NULL DEFAULT 'mini',
      season int NOT NULL,
      number int NOT NULL,
      hands jsonb NOT NULL,
      dealer text NOT NULL DEFAULT 'S',
      source text NOT NULL DEFAULT 'random',
      created_by text,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (game, season, number))`);
    // one row per player per board: made when they are handed the board, completed when they finish it
    await q(`CREATE TABLE IF NOT EXISTS plays (
      board_id int NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      user_key text NOT NULL,
      username text NOT NULL,
      started_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz,
      contract text,
      tricks int,
      score int,
      detail jsonb,
      PRIMARY KEY (board_id, user_key))`);
    await q(`CREATE INDEX IF NOT EXISTS plays_user ON plays (user_key)`);
    // name merges: everything typed as one of these names is treated as the target name (set with /api/admin/merge)
    // double-dummy trick counts for a board (worked out off-line by tools/par-fill.py, which needs the admin key); "par" comes from these
    await q(`CREATE TABLE IF NOT EXISTS board_par (
      board_id int PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
      dd jsonb NOT NULL,
      computed_at timestamptz NOT NULL DEFAULT now())`);
    await q(`CREATE TABLE IF NOT EXISTS aliases (key text PRIMARY KEY, name text NOT NULL)`);
    // lesson progress: one row per player profile (the app's own player id), holding that player's lesson results
    await q(`CREATE TABLE IF NOT EXISTS progress (
      player_id text PRIMARY KEY,
      name text NOT NULL,
      avatar text,
      data jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now())`);
  }
  const currentSeason = async () => +(await q(`SELECT value FROM meta WHERE key = 'season'`)).rows[0].value;
  async function seasonOf(req) {
    if (isDaily(req.query.game)) { const d = parseInt(req.query.season, 10); return Number.isInteger(d) && d > 20000101 ? d : L.etDay(Date.now()); }
    if (req.query.game === 'xmas') { const q2 = parseInt(req.query.season, 10); return Number.isInteger(q2) && q2 > 0 ? q2 : xmasSeason(); }
    const s = parseInt(req.query.season, 10);
    return Number.isInteger(s) && s > 0 ? s : currentSeason();
  }
  const aliasKey = (n) => String(n == null ? '' : n).toLowerCase().replace(/[^a-z0-9]/g, '');
  // a username as typed -> the player it really is (after any merges)
  async function resolveUser(raw) {
    const u = L.cleanUser(raw); if (!u) return null;
    const a = (await q(`SELECT name FROM aliases WHERE key = $1`, [aliasKey(u.name)])).rows[0];
    return a ? { name: a.name, key: a.name.toLowerCase() } : u;
  }
  const gameOf = (v) => (GAMES.includes(v) ? v : 'mini');
  // the board this player has not been given yet that has the fewest finished results (oldest first on a tie)
  const UNPLAYED = `SELECT b.*, (SELECT count(*) FROM plays f WHERE f.board_id = b.id AND f.finished_at IS NOT NULL) AS n
    FROM boards b WHERE b.game = $1 AND b.season = $2
      AND NOT EXISTS (SELECT 1 FROM plays p WHERE p.board_id = b.id AND p.user_key = $3)
    ORDER BY n ASC, b.number ASC LIMIT 1`;
  const boardOut = (b, plays) => Object.assign({ id: b.id, number: b.number, game: b.game, season: b.season, hands: b.hands, dealer: b.dealer, plays }, b.game === 'daily' && L.isDefenseDay(b.season) ? { defense: true } : {});

  async function newBoard(game, season, hands, source, createdBy) {
    for (let attempt = 0; attempt < 5; attempt++) {       // two players can ask for a new board at the same moment
      const n = (await q(`SELECT COALESCE(MAX(number), 0) + 1 AS n FROM boards WHERE game = $1 AND season = $2`, [game, season])).rows[0].n;
      try {
        return (await q(`INSERT INTO boards (game, season, number, hands, source, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
          [game, season, n, JSON.stringify(hands), source, createdBy])).rows[0];
      } catch (e) { if (e.code !== '23505') throw e; }
    }
    throw new Error('could not create a board, please try again');
  }

  /* everyone's finished results on a set of boards, with matchpoints worked out board by board */
  async function scored(where, params, opts) {
    const rows = (await q(`SELECT p.board_id, p.user_key, p.username, p.contract, p.tricks, p.score, p.finished_at, p.detail, b.number, b.game, b.season
      FROM plays p JOIN boards b ON b.id = p.board_id WHERE p.finished_at IS NOT NULL AND ${where}
      AND (b.game NOT IN ('xmas', 'daily', 'plusdaily')
        OR (b.game = 'xmas' AND p.user_key IN (SELECT x.user_key FROM plays x JOIN boards xb ON xb.id = x.board_id
          WHERE xb.game = 'xmas' AND xb.season = b.season AND x.finished_at IS NOT NULL GROUP BY x.user_key HAVING count(*) >= ${XMAS_BOARDS}))
        OR (b.game IN ('daily', 'plusdaily') AND p.user_key IN (SELECT x.user_key FROM plays x JOIN boards xb ON xb.id = x.board_id
          WHERE xb.game = b.game AND xb.season = b.season AND x.finished_at IS NOT NULL GROUP BY x.user_key HAVING count(*) >= ${DAILY_BOARDS})))
      ORDER BY p.finished_at`, params)).rows.filter((r) => !(opts && opts.noBots) || !isBot(r.user_key));
    const byBoard = new Map();
    for (const r of rows) { if (!byBoard.has(r.board_id)) byBoard.set(r.board_id, []); byBoard.get(r.board_id).push(r); }
    const out = [];
    for (const list of byBoard.values()) out.push(...L.matchpoint(list));
    return out;
  }
  const resultOut = (r, me) => ({ declarer: r.detail && r.detail.declarer ? r.detail.declarer : undefined, bot: isBot(r.user_key), user: r.username, contract: r.contract, tricks: r.tricks, score: r.score, mp: r.mp, top: r.top, pct: r.pct, rank: r.rank, you: r.user_key === me });
  // the par summary for a set of boards: Map(board id -> { contract, tricks, score, ... }); boards without a calculation are left out
  async function parMap(ids, hands) {
    const m = new Map(); if (!ids.length) return m;
    for (const r of (await q(`SELECT p.board_id, p.dd, b.hands, b.game, b.dealer, b.season FROM board_par p JOIN boards b ON b.id = p.board_id WHERE p.board_id = ANY($1)`, [ids])).rows) {
      const s = r.game === 'plusdaily' ? L.parPlus(r.dd, r.hands, r.dealer) : r.game === 'daily' && L.isDefenseDay(r.season) ? L.parDefense(r.dd, r.hands) : L.parSummary(r.dd, r.hands); if (s) m.set(r.board_id, s);
    }
    return m;
  }
  async function boardView(boardId, me, opts) {
    const b = (await q(`SELECT * FROM boards WHERE id = $1`, [boardId])).rows[0];
    if (!b) return null;
    const rs = (await scored(`p.board_id = $1`, [boardId], opts)).sort((x, y) => y.score - x.score || new Date(x.finished_at) - new Date(y.finished_at));
    const mine = rs.find((r) => r.user_key === me);
    const plus = b.game === 'plusdaily' ? L.plusSetup(b.hands, b.dealer) : null;
    return { board: Object.assign(boardOut(b, rs.length), { par: (await parMap([b.id])).get(b.id) || null }, plus && !plus.redeal ? { plus } : {}), results: rs.map((r) => resultOut(r, me)), you: mine ? resultOut(mine, me) : null };
  }
  const metaGet = async (k) => ((await q(`SELECT value FROM meta WHERE key = $1`, [k])).rows[0] || {}).value;
  const xmasSeason = async () => +(await metaGet('xmas_season')) || 1;
  const xmasCloseAt = async () => (await metaGet('xmas_close')) || XMAS_CLOSE_DEFAULT;
  const xmasClosed = async () => L.xmasIsClosed(Date.now(), await xmasCloseAt());
  const xmasFinished = async (key) => +(await q(`SELECT count(*) AS n FROM plays p JOIN boards b ON b.id = p.board_id
    WHERE b.game = 'xmas' AND b.season = $1 AND p.user_key = $2 AND p.finished_at IS NOT NULL`, [(await xmasSeason()), key])).rows[0].n;
  const dailyToday = () => L.etDay(Date.now());
  const dailyFinished = async (key, season, game = 'daily') => +(await q(`SELECT count(*) AS n FROM plays p JOIN boards b ON b.id = p.board_id
    WHERE b.game = $3 AND b.season = $1 AND p.user_key = $2 AND p.finished_at IS NOT NULL`, [season, key, game])).rows[0].n;
  async function playerView(u, game, season, opts) {
    if (isDaily(game)) {
      const played = await dailyFinished(u.key, season, game);
      if (played < DAILY_BOARDS) return { user: u.name, game, season, complete: false, closed: season < dailyToday(), played, total: DAILY_BOARDS, summary: null, boards: [] };
    }
    if (game === 'xmas') {
      const played = await xmasFinished(u.key);
      if (played < XMAS_BOARDS) return { user: u.name, game, season, complete: false, closed: await xmasClosed(), played, total: XMAS_BOARDS, summary: null, boards: [] };
    }
    const mine = await scored(`b.game = $1 AND b.season = $2 AND p.board_id IN (SELECT board_id FROM plays WHERE user_key = $3 AND finished_at IS NOT NULL)`, [game, season, u.key], opts);
    const rows = mine.filter((r) => r.user_key === u.key).sort((x, y) => new Date(y.finished_at) - new Date(x.finished_at));
    const pars = await parMap(rows.map((r) => r.board_id));
    return {
      user: rows.length ? rows[0].username : u.name, game, season, summary: L.tally(rows),
      ...(game === 'xmas' ? { complete: true, played: XMAS_BOARDS, total: XMAS_BOARDS } : isDaily(game) ? { complete: true, played: DAILY_BOARDS, total: DAILY_BOARDS } : {}),
      boards: rows.map((r) => ({ id: r.board_id, number: r.number, contract: r.contract, tricks: r.tricks, score: r.score, players: r.players, mp: r.mp, top: r.top, pct: r.pct, rank: r.rank, playedAt: r.finished_at, par: pars.get(r.board_id) || null })),
    };
  }

  /* ---------- web server ---------- */
  const app = express();
  app.use((req, res, next) => {                  // the app is served from another site (GitHub Pages), so allow it in
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Headers', 'Content-Type, X-Admin-Key');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: '300kb' }));
  const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
  const NAME_HELP = 'Pick a username of 1 to 20 letters and numbers (no spaces).';

  // Until the database is connected the server stays up and says what is wrong, instead of crashing.
  app.use((req, res, next) => {
    if (!state.problem) return next();
    if (req.path.startsWith('/api/')) return bad(res, 'The server is not ready: ' + state.problem, 503);
    res.status(503).type('text').send('NOT READY\n\n' + state.problem + '\n');
  });
  app.get('/', (req, res) => res.type('text').send('Bridge Quest duplicate server is running.'));
  app.get('/health', async (req, res) => { await q('SELECT 1'); res.type('text').send('ok'); });

  /* Hand a player their next board.
     1. A board they started but never finished comes back first.
     2. Otherwise the board they haven't played that has the FEWEST results so far — so every deal collects plays.
     3. If they have played everything, a brand-new random deal is made (and later players will be sent to it). */
  app.post('/api/next', async (req, res) => {
    const u = await resolveUser(req.body && req.body.user); if (!u) return bad(res, NAME_HELP);
    const game = gameOf(req.body.game);
    if (game === 'xmas') { if (await xmasClosed()) return res.json({ closed: true, closesAt: await xmasCloseAt() }); return xmasNext(u, res); }
    if (isDaily(game)) return dailyNext(u, res, game);
    const season = await currentSeason();
    const count = async (id) => +(await q(`SELECT count(*) AS n FROM plays WHERE board_id = $1 AND finished_at IS NOT NULL`, [id])).rows[0].n;
    let b = (await q(`SELECT b.* FROM boards b JOIN plays p ON p.board_id = b.id
      WHERE b.game = $1 AND b.season = $2 AND p.user_key = $3 AND p.finished_at IS NULL ORDER BY p.started_at LIMIT 1`, [game, season, u.key])).rows[0];
    const resumed = !!b;
    if (!b) {
      b = (await q(UNPLAYED, [game, season, u.key])).rows[0];
    }
    let created = false;
    if (!b) {
      if (game !== 'mini') return bad(res, 'There are no more boards to play in this game yet.', 404);
      // One at a time here: if several players run out of boards in the same instant, the first makes the new deal
      // and the rest are handed that same deal instead of each getting their own.
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(7412)');
        b = (await client.query(UNPLAYED, [game, season, u.key])).rows[0];
        if (!b) {
          const n = (await client.query(`SELECT COALESCE(MAX(number), 0) + 1 AS n FROM boards WHERE game = $1 AND season = $2`, [game, season])).rows[0].n;
          b = (await client.query(`INSERT INTO boards (game, season, number, hands, source, created_by) VALUES ($1, $2, $3, $4, 'random', $5) RETURNING *`,
            [game, season, n, JSON.stringify(L.dealBestSouth()), u.name])).rows[0];
          created = true;
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
    }
    await q(`INSERT INTO plays (board_id, user_key, username) VALUES ($1, $2, $3) ON CONFLICT (board_id, user_key) DO NOTHING`, [b.id, u.key, u.name]);
    res.json({ board: boardOut(b, await count(b.id)), resumed, created });
  });

  /* Pre-Christmas challenge: make the 8 boards (once, ever), then hand each player the next one in order. */
  async function xmasNext(u, res) {
    const have = async () => +(await q(`SELECT count(*) AS n FROM boards WHERE game = 'xmas' AND season = $1`, [(await xmasSeason())])).rows[0].n;
    if ((await have()) < XMAS_BOARDS) {
      const client = await pool.connect();                 // one at a time, so two first players don't both deal the set
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(7413)');
        const n = +(await client.query(`SELECT count(*) AS n FROM boards WHERE game = 'xmas' AND season = $1`, [(await xmasSeason())])).rows[0].n;
        for (let i = n + 1; i <= XMAS_BOARDS; i++) {
          await client.query(`INSERT INTO boards (game, season, number, hands, source, created_by) VALUES ('xmas', $1, $2, $3, 'random', $4)`,
            [(await xmasSeason()), i, JSON.stringify(L.dealBestSouth()), u.name]);
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
    }
    const played = await xmasFinished(u.key);
    if (played >= XMAS_BOARDS) return res.json({ done: true, played, total: XMAS_BOARDS });
    // the lowest-numbered board this player has not finished (one they started and left comes back the same way)
    const b = (await q(`SELECT b.* FROM boards b WHERE b.game = 'xmas' AND b.season = $1
      AND NOT EXISTS (SELECT 1 FROM plays p WHERE p.board_id = b.id AND p.user_key = $2 AND p.finished_at IS NOT NULL)
      ORDER BY b.number ASC LIMIT 1`, [(await xmasSeason()), u.key])).rows[0];
    await q(`INSERT INTO plays (board_id, user_key, username) VALUES ($1, $2, $3) ON CONFLICT (board_id, user_key) DO NOTHING`, [b.id, u.key, u.name]);
    res.json({ board: boardOut(b, null), played, total: XMAS_BOARDS, resumed: false });
  }

  /* Daily Challenge: make today's 4 boards (once), then hand each player the next one in order. */
  async function dailyNext(u, res, game = 'daily') {
    const season = dailyToday();
    const have = async () => +(await q(`SELECT count(*) AS n FROM boards WHERE game = $2 AND season = $1`, [season, game])).rows[0].n;
    if ((await have()) < DAILY_BOARDS) {
      const client = await pool.connect();                 // one at a time, so two early birds don't both deal the day's set
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(7414)');
        const n = +(await client.query(`SELECT count(*) AS n FROM boards WHERE game = $2 AND season = $1`, [season, game])).rows[0].n;
        for (let i = n + 1; i <= DAILY_BOARDS; i++) {
          const dealer = game === 'plusdaily' ? L.dealerForBoard(i) : 'S';          // Plus boards: North-South always have the auction (the player declares, for now)
          await client.query(`INSERT INTO boards (game, season, number, hands, dealer, source, created_by) VALUES ($6, $1, $2, $3, $5, 'random', $4)`,
            [season, i, JSON.stringify(game === 'plusdaily' ? L.dealPlus(dealer, undefined, 'NS') : L.dealBestSouth()), u.name, dealer, game]);
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
    }
    const played = await dailyFinished(u.key, season, game);
    if (played >= DAILY_BOARDS) return res.json({ done: true, played, total: DAILY_BOARDS, season });
    const b = (await q(`SELECT b.* FROM boards b WHERE b.game = $3 AND b.season = $1
      AND NOT EXISTS (SELECT 1 FROM plays p WHERE p.board_id = b.id AND p.user_key = $2 AND p.finished_at IS NOT NULL)
      ORDER BY b.number ASC LIMIT 1`, [season, u.key, game])).rows[0];
    await q(`INSERT INTO plays (board_id, user_key, username) VALUES ($1, $2, $3) ON CONFLICT (board_id, user_key) DO NOTHING`, [b.id, u.key, u.name]);
    res.json({ board: boardOut(b, null), played, total: DAILY_BOARDS, resumed: false });
  }

  /* Save a finished board.  The first result a player sends for a board is the one that counts. */
  app.post('/api/result', async (req, res) => {
    const body = req.body || {};
    const u = await resolveUser(body.user); if (!u) return bad(res, NAME_HELP);
    const boardId = parseInt(body.boardId, 10), tricks = parseInt(body.tricks, 10), c = L.parseContract(body.contract);
    if (!Number.isInteger(boardId)) return bad(res, 'boardId is missing.');
    if (!c) return bad(res, 'contract must look like 3N, 4S, 2C…');
    if (!Number.isInteger(tricks) || tricks < 0 || tricks > 13) return bad(res, 'tricks must be a number from 0 to 13.');
    const b = (await q(`SELECT id, game, season, hands, dealer FROM boards WHERE id = $1`, [boardId])).rows[0];
    if (!b) return bad(res, 'That board does not exist.', 404);
    if (b.game === 'xmas' && (await xmasClosed())) return bad(res, 'The challenge has closed. The final standings are posted.', 403);
    if (isDaily(b.game) && b.season < dailyToday()) return bad(res, 'That daily challenge ended at midnight. Come play today\u2019s boards!', 403);
    let score = L.miniScore(c, tricks), detail = body.detail == null ? null : JSON.stringify(body.detail);
    if (b.game === 'daily' && L.isDefenseDay(b.season)) score = -score;          // a defense-day board: the player defended, so the declarer's loss is the player's gain
    const contract = body.contract;
    if (b.game === 'plusdaily') {           // the declarer must be on the side that had the auction; the score is kept from North-South's point of view
      const setup = L.plusSetup(b.hands, b.dealer), d = String(body.declarer || '');
      if (!L.SEATS.includes(d) || setup.redeal || (d === 'N' || d === 'S' ? 'NS' : 'EW') !== setup.side) return bad(res, 'The declarer must be on the side that had the auction for this board.');
      if (setup.side === 'EW') score = -score;
      detail = JSON.stringify({ declarer: d, side: setup.side, auction: Array.isArray(body.auction) ? body.auction.slice(0, 40) : null, undo: body.detail && body.detail.undo ? body.detail.undo : null });
    }
    await q(`INSERT INTO plays (board_id, user_key, username) VALUES ($1, $2, $3) ON CONFLICT (board_id, user_key) DO NOTHING`, [boardId, u.key, u.name]);
    const done = await q(`UPDATE plays SET finished_at = now(), contract = $3, tricks = $4, score = $5, detail = $6, username = $7
      WHERE board_id = $1 AND user_key = $2 AND finished_at IS NULL`, [boardId, u.key, contract, tricks, score, detail, u.name]);
    if (b.game === 'xmas') {                          // the challenge shows nothing until all 8 are finished
      const played = await xmasFinished(u.key);
      if (played < XMAS_BOARDS) return res.json({ saved: done.rowCount === 1, game: 'xmas', complete: false, played, total: XMAS_BOARDS });
    }
    if (isDaily(b.game)) {                            // the daily challenge also shows nothing until all 4 are finished
      const played = await dailyFinished(u.key, b.season, b.game);
      if (played < DAILY_BOARDS) return res.json({ saved: done.rowCount === 1, game: b.game, complete: false, played, total: DAILY_BOARDS });
    }
    const view = await boardView(boardId, u.key, { noBots: noBotsOf(req) });
    const season = view.board.season, game = view.board.game;
    res.json(Object.assign({ saved: done.rowCount === 1, summary: (await playerView(u, game, season, { noBots: noBotsOf(req) })).summary, ...(game === 'xmas' ? { complete: true, played: XMAS_BOARDS, total: XMAS_BOARDS } : isDaily(game) ? { complete: true, played: DAILY_BOARDS, total: DAILY_BOARDS } : {}) }, view));
  });

  /* Everyone's results on one board — only once you have played it yourself. */
  app.get('/api/board/:id', async (req, res) => {
    const u = await resolveUser(req.query.user);
    const view = await boardView(parseInt(req.params.id, 10) || 0, u ? u.key : '', { noBots: noBotsOf(req) });
    if (!view) return bad(res, 'That board does not exist.', 404);
    if (view.board.game === 'xmas') {                 // the challenge: open to everyone once it has closed; before that, only to finishers
      if (!(await xmasClosed()) && (!u || (await xmasFinished(u.key)) < XMAS_BOARDS)) return bad(res, 'Finish all 8 boards of the challenge to see the results.', 403);
      return res.json(view);
    }
    if (isDaily(view.board.game)) {                   // today's boards: only to finishers; once the day is over, to everyone
      if (view.board.season >= dailyToday() && (!u || (await dailyFinished(u.key, view.board.season, view.board.game)) < DAILY_BOARDS)) return bad(res, 'Finish all 4 boards of today\u2019s challenge to see the results.', 403);
      return res.json(view);
    }
    if (!u) return bad(res, NAME_HELP);
    if (!view.you) return bad(res, 'Play this board first — then you can see how everyone else did.', 403);
    res.json(view);
  });

  /* A player's own page: every board they have played, with today's matchpoints, plus the running tally.
     Matchpoints are worked out fresh each time, so they move as more people play the same boards. */
  app.get('/api/player/:user', async (req, res) => {
    const u = await resolveUser(req.params.user); if (!u) return bad(res, NAME_HELP);
    const game = gameOf(req.query.game), season = await seasonOf(req);
    // looking at someone ELSE's boards from today (?viewer=you): only once you have finished today's boards yourself
    if (isDaily(game) && season >= dailyToday() && req.query.viewer) {
      const v = await resolveUser(req.query.viewer);
      if (v && v.key !== u.key && (await dailyFinished(v.key, season, game)) < DAILY_BOARDS) return bad(res, 'Finish all 4 boards of today\u2019s challenge to see other players\u2019 boards.', 403);
    }
    res.json(await playerView(u, game, season, { noBots: noBotsOf(req) }));
  });

  /* Everyone, ranked by matchpoint percentage. */
  app.get('/api/leaderboard', async (req, res) => {
    const game = gameOf(req.query.game), season = await seasonOf(req);
    const closed = game === 'xmas' && (await xmasClosed());
    if (game === 'xmas' && !closed && season === (await xmasSeason())) {      // while it is open, only people who have finished may look
      const u = await resolveUser(req.query.user); if (!u) return bad(res, NAME_HELP);
      const played = await xmasFinished(u.key);
      if (played < XMAS_BOARDS) return bad(res, 'Finish all 8 boards of the challenge to see the leaderboard.', 403);
    }
    if (isDaily(game) && season >= dailyToday()) {            // today is still going: only people who have finished may look
      const u = await resolveUser(req.query.user); if (!u) return bad(res, NAME_HELP);
      if ((await dailyFinished(u.key, season, game)) < DAILY_BOARDS) return bad(res, 'Finish all 4 boards of today\u2019s challenge to see the standings.', 403);
    }
    const rows = await scored(`b.game = $1 AND b.season = $2`, [game, season], { noBots: noBotsOf(req) });
    const by = new Map();
    for (const r of rows) { if (!by.has(r.user_key)) by.set(r.user_key, { user: r.username, key: r.user_key, rows: [] }); const e = by.get(r.user_key); e.rows.push(r); e.user = r.username; }
    const players = [...by.values()].map((e) => Object.assign({ user: e.user, bot: isBot(e.key) }, L.tally(e.rows), { avgPct: L.avgPct(e.rows) }))
      .sort((a, b) => (b.pct === null ? -1 : b.pct) - (a.pct === null ? -1 : a.pct) || b.boards - a.boards || a.user.localeCompare(b.user));
    const out = { game, season, boards: new Set(rows.map((r) => r.board_id)).size, players };
    if (game === 'xmas') {
      out.closed = closed; out.closesAt = await xmasCloseAt();
      out.boardList = (await q(`SELECT id, number FROM boards WHERE game = 'xmas' AND season = $1 ORDER BY number`, [season])).rows;
    }
    if (isDaily(game)) {
      out.closed = season < dailyToday(); out.boardList = (await q(`SELECT id, number FROM boards WHERE game = $2 AND season = $1 ORDER BY number`, [season, game])).rows;
    }
    res.json(out);
  });

  /* Who has entered the challenge: every player who has been handed a board, with how many boards they have finished.
     Names and counts only — no scores — so it is safe to show to everyone. */
  app.get('/api/xmas/entrants', async (req, res) => {
    const season = await seasonOf({ query: Object.assign({}, req.query, { game: 'xmas' }) });
    const rows = (await q(`SELECT p.user_key, max(p.username) AS username, count(p.finished_at) AS finished, min(p.started_at) AS first_at,
        max(COALESCE(p.finished_at, p.started_at)) AS last_at
      FROM plays p JOIN boards b ON b.id = p.board_id WHERE b.game = 'xmas' AND b.season = $1
      GROUP BY p.user_key ORDER BY count(p.finished_at) DESC, max(COALESCE(p.finished_at, p.started_at)) DESC`, [season])).rows;
    const entrants = rows.map((r) => ({ user: r.username, finished: +r.finished, startedAt: r.first_at, lastActive: r.last_at }));
    res.json({ season, total: entrants.length, completed: entrants.filter((e) => e.finished >= XMAS_BOARDS).length, boards: XMAS_BOARDS, closed: await xmasClosed(), entrants });
  });

  /* Duplicate MiniBridge results for everyone, filterable by date.  A board's percentage is always worked out against everyone who
     played that board (whenever they played it); the date filter only picks which of a player's results to show and average. */
  async function miniRows(req) {
    const now = Date.now(), today = L.etDay(now), range = RANGES.includes(req.query.range) ? req.query.range : 'all';
    const [from, to] = L.rangeBounds(range, req.query.n, today);
    const all = await scored(`b.game = 'mini'`, [], { noBots: noBotsOf(req) });
    const rows = all.map((r) => Object.assign({}, r, { day: L.etDay(new Date(r.finished_at).getTime()) })).filter((r) => r.day >= from && r.day <= to);
    return { range, from, to, rows };
  }
  const dayAvgs = (rows) => { const m = new Map(); for (const r of rows) if (r.pct !== null && r.pct !== undefined) { if (!m.has(r.day)) m.set(r.day, []); m.get(r.day).push(r.pct); } return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([day, p]) => ({ day, pct: L.mean(p), boards: p.length })); };
  app.get('/api/mini/leaders', async (req, res) => {
    const r = await miniRows(req), by = new Map();
    for (const x of r.rows) { if (!by.has(x.user_key)) by.set(x.user_key, { user: x.username, key: x.user_key, rows: [] }); const e = by.get(x.user_key); e.user = x.username; e.rows.push(x); }
    const players = [...by.values()].map((e) => { const t = L.tally(e.rows); return { user: e.user, bot: isBot(e.key), boards: e.rows.length, compared: t.compared, avgPct: L.avgPct(e.rows), mp: t.mp, top: t.top, lastDay: Math.max(...e.rows.map((x) => x.day)) }; })
      .sort((a, b) => (b.avgPct === null ? -1 : b.avgPct) - (a.avgPct === null ? -1 : a.avgPct) || b.boards - a.boards || a.user.localeCompare(b.user));
    res.json({ range: r.range, from: r.from, to: r.to, boards: new Set(r.rows.map((x) => x.board_id)).size, players });
  });
  app.get('/api/mini/player/:user', async (req, res) => {
    const u = await resolveUser(req.params.user); if (!u) return bad(res, NAME_HELP);
    const r = await miniRows(req), mine = r.rows.filter((x) => x.user_key === u.key).sort((a, b) => new Date(b.finished_at) - new Date(a.finished_at));
    const t = L.tally(mine);
    res.json({ user: mine.length ? mine[0].username : u.name, range: r.range, from: r.from, to: r.to, summary: { boards: mine.length, compared: t.compared, avgPct: L.avgPct(mine), mp: t.mp, top: t.top, pct: t.pct },
      days: dayAvgs(mine), field: dayAvgs(r.rows),
      boards: mine.map((x) => ({ id: x.board_id, number: x.number, day: x.day, finishedAt: x.finished_at, contract: x.contract, tricks: x.tricks, score: x.score, players: x.players, mp: x.mp, top: x.top, pct: x.pct, rank: x.rank })) });
  });

  /* Daily results over time.  A "day result" is a player's average board percentage on one day (only days where they finished all 4
     boards and at least one other player did too).  Today's boards are only included when the person asking has finished today. */
  async function dailyRange(req) {
    const now = Date.now(), today = L.etDay(now), range = RANGES.includes(req.query.range) ? req.query.range : 'week', game = isDaily(req.query.game) ? req.query.game : 'daily';
    const [from, to] = L.rangeBounds(range, req.query.n, today);
    const viewer = await resolveUser(req.query.viewer || req.query.user);
    const viewerDone = !!viewer && (await dailyFinished(viewer.key, today, game)) >= DAILY_BOARDS;
    const hi = to >= today && !viewerDone ? L.etPrevDay(now) : to;
    const rows = from <= hi ? await scored(`b.game = $3 AND b.season BETWEEN $1 AND $2`, [from, hi, game], { noBots: noBotsOf(req) }) : [];
    const days = new Map();                                   // day -> user_key -> { user, pcts[], mp, top }
    for (const r of rows) {
      if (!days.has(r.season)) days.set(r.season, new Map());
      const d = days.get(r.season); if (!d.has(r.user_key)) d.set(r.user_key, { user: r.username, pcts: [], mp: 0, top: 0 });
      const e = d.get(r.user_key); e.user = r.username; e.mp += r.mp; e.top += r.top; if (r.pct !== null && r.pct !== undefined) e.pcts.push(r.pct);
    }
    // one result per player per day; days nobody could be compared on are left out
    const byDay = new Map();
    for (const [day, m] of days) {
      const list = [...m.entries()].map(([key, e]) => ({ key, bot: isBot(key), user: e.user, pct: L.mean(e.pcts), mp: e.mp, top: e.top })).filter((x) => x.pct !== null);
      list.forEach((x) => { x.rank = list.filter((o) => o.pct > x.pct).length + 1; x.players = list.length; });
      if (list.length) byDay.set(day, list);
    }
    return { range, game, from, to: hi, today, includesToday: hi >= today, viewerDone, byDay };
  }
  app.get('/api/daily/leaders', async (req, res) => {
    const r = await dailyRange(req);
    if (r.from >= r.today && !r.includesToday) return bad(res, 'Finish all 4 boards of today\u2019s challenge to see the standings.', 403);
    const by = new Map();
    for (const [day, list] of [...r.byDay.entries()].sort((a, b) => a[0] - b[0])) for (const x of list) {
      if (!by.has(x.key)) by.set(x.key, { user: x.user, bot: x.bot, days: [], mp: 0, top: 0 });
      const e = by.get(x.key); e.user = x.user; e.days.push({ day, pct: x.pct }); e.mp += x.mp; e.top += x.top;
    }
    const players = [...by.values()].map((e) => ({ user: e.user, bot: e.bot, days: e.days.length, avgPct: L.mean(e.days.map((d) => d.pct)), bestPct: Math.max(...e.days.map((d) => d.pct)),
      bestDay: e.days.reduce((a, b) => (b.pct > a.pct ? b : a)).day, lastDay: e.days[e.days.length - 1].day, mp: e.mp, top: e.top }))
      .sort((a, b) => b.avgPct - a.avgPct || b.days - a.days || a.user.localeCompare(b.user));
    res.json({ range: r.range, from: r.from, to: r.to, includesToday: r.includesToday, days: r.byDay.size, players });
  });
  /* Chart data: for up to 4 players, their percentage on each day, plus the field average each day (everyone who finished that day). */
  app.get('/api/daily/history', async (req, res) => {
    const names = String(req.query.users || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 4);
    const keys = []; for (const n of names) { const u = await resolveUser(n); if (u) keys.push(u); }
    const r = await dailyRange(req);
    const days = [...r.byDay.keys()].sort((a, b) => a - b);
    const field = days.map((day) => ({ day, pct: L.mean(r.byDay.get(day).map((x) => x.pct)), players: r.byDay.get(day).length }));
    const series = keys.map((u) => ({ user: u.name, points: days.map((day) => { const x = r.byDay.get(day).find((y) => y.key === u.key); return x ? { day, pct: x.pct, rank: x.rank, players: x.players, mp: x.mp, top: x.top } : null; }).filter(Boolean) }));
    series.forEach((s) => { const x = keys.find((k) => k.name === s.user); const hit = [...r.byDay.values()].flat().find((y) => y.key === x.key); if (hit) s.user = hit.user; });
    res.json({ range: r.range, from: r.from, to: r.to, includesToday: r.includesToday, field, series });
  });

  /* The Daily Challenge: today's id, when it resets, yesterday's id, and who has played today (names and counts only — no scores). */
  app.get('/api/daily/status', async (req, res) => {
    const now = Date.now(), today = L.etDay(now), game = isDaily(req.query.game) ? req.query.game : 'daily';
    const rows = (await q(`SELECT p.user_key, max(p.username) AS username, count(p.finished_at) AS finished
      FROM plays p JOIN boards b ON b.id = p.board_id WHERE b.game = $2 AND b.season = $1 GROUP BY p.user_key
      ORDER BY count(p.finished_at) DESC, max(COALESCE(p.finished_at, p.started_at)) DESC`, [today, game])).rows;
    const entrants = rows.map((r) => ({ user: r.username, bot: isBot(r.user_key), finished: +r.finished }));
    const y = L.etPrevDay(now), yb = +(await q(`SELECT count(*) AS n FROM boards WHERE game = $2 AND season = $1`, [y, game])).rows[0].n;
    res.json({ defense: game === 'daily' && L.isDefenseDay(today), day: today, boards: DAILY_BOARDS, resetsAt: new Date(Math.round(L.nextEtMidnight(now) / 1000) * 1000).toISOString(), now: new Date(now).toISOString(),
      yesterday: yb ? y : null, total: entrants.length, completed: entrants.filter((e) => e.finished >= DAILY_BOARDS).length, entrants });
  });

  /* Ratings (see L.ratingOf for the formula): every finished board of the 4-board challenges (Daily and Plus Daily) counts, with the matchpoint
     percentage worked out the same way as everywhere else.  Today's boards only count for someone who has finished that challenge today, so nobody's
     live results leak.  ?bots=0 leaves the robot out of the matchpoints. */
  async function ratingData(req) {
    const today = dailyToday(), viewer = await resolveUser(req.query.viewer || req.query.user), done = {};
    for (const g of ['daily', 'plusdaily']) done[g] = !!viewer && (await dailyFinished(viewer.key, today, g)) >= DAILY_BOARDS;
    const all = await scored(`b.game IN ('daily', 'plusdaily')`, [], { noBots: noBotsOf(req) });
    const rows = all.filter((r) => r.season < today || done[r.game]);
    const pars = await parMap([...new Set(rows.map((r) => r.board_id))]), by = new Map();
    for (const r of rows) {
      if (!by.has(r.user_key)) by.set(r.user_key, { user: r.username, key: r.user_key, rows: [] });
      const e = by.get(r.user_key); e.user = r.username;
      const par = pars.get(r.board_id); e.rows.push({ pct: r.pct, score: r.score, target: par ? par.target : null, game: r.game });
    }
    return by;
  }
  const ratingOut = (e) => Object.assign({ user: e.user, bot: isBot(e.key) }, L.ratingOf(e.rows), { daily: L.ratingOf(e.rows.filter((x) => x.game === 'daily')), plusdaily: L.ratingOf(e.rows.filter((x) => x.game === 'plusdaily')) });
  app.get('/api/rating/:user', async (req, res) => {
    const u = await resolveUser(req.params.user); if (!u) return bad(res, NAME_HELP);
    const e = (await ratingData(req)).get(u.key);
    res.json(e ? ratingOut(e) : Object.assign({ user: u.name, bot: isBot(u.key) }, L.ratingOf([]), { daily: L.ratingOf([]), plusdaily: L.ratingOf([]) }));
  });
  app.get('/api/ratings', async (req, res) => {
    const players = [...(await ratingData(req)).values()].map(ratingOut)
      .sort((a, b) => (b.rating === null ? -1 : b.rating) - (a.rating === null ? -1 : a.rating) || b.boards - a.boards || a.user.localeCompare(b.user));
    res.json({ minBoards: L.RATING_MIN_BOARDS, players });
  });

  /* The challenge clock: open or closed, when it closes, and which round this is. */
  app.get('/api/xmas/status', async (req, res) => {
    res.json({ closed: await xmasClosed(), closesAt: await xmasCloseAt(), season: await xmasSeason(), boards: XMAS_BOARDS, now: new Date().toISOString() });
  });

  /* ---------- lesson progress (the tutorial part of the app) ----------
     The app sends a player's whole lesson record each time they finish a lesson; the newest copy replaces the old one. */
  app.post('/api/progress', async (req, res) => {
    const b = req.body || {};
    const al = b.name ? (await q(`SELECT name FROM aliases WHERE key = $1`, [aliasKey(b.name)])).rows[0] : null;
    if (al) b.name = al.name;
    const id = String(b.id || ''), name = String(b.name || '').trim().slice(0, 40), avatar = String(b.avatar || '').slice(0, 16);
    if (!/^[A-Za-z0-9_-]{4,40}$/.test(id)) return bad(res, 'id is missing or not valid.');
    if (!name) return bad(res, 'name is missing.');
    if (!b.results || typeof b.results !== 'object' || Array.isArray(b.results)) return bad(res, 'results must be an object.');
    // a copy from an out-of-date device must never wipe out lessons another device already sent: results are MERGED with what is stored
    const old = (await q(`SELECT data FROM progress WHERE player_id = $1`, [id])).rows[0], od = (old && old.data) || {};
    const prefs = b.prefs && typeof b.prefs === 'object' && !Array.isArray(b.prefs) ? b.prefs : null;
    const data = JSON.stringify({
      results: L.mergeResults(od.results, b.results),
      mini: L.bigger(od.mini, b.mini && typeof b.mini === 'object' ? b.mini : null),
      prefs: prefs && (!od.prefs || (prefs.t || 0) >= (od.prefs.t || 0)) ? prefs : od.prefs || null,
    });
    await q(`INSERT INTO progress (player_id, name, avatar, data) VALUES ($1, $2, $3, $4)
      ON CONFLICT (player_id) DO UPDATE SET name = EXCLUDED.name, avatar = EXCLUDED.avatar, data = EXCLUDED.data, updated_at = now()`, [id, name, avatar, data]);
    res.json({ saved: true });
  });
  const progressOut = (r) => ({ id: r.player_id, name: r.name, avatar: r.avatar, results: r.data.results || {}, mini: r.data.mini || null, prefs: r.data.prefs || null, updatedAt: r.updated_at });
  // everyone's lesson progress, most recently active first
  app.get('/api/progress', async (req, res) => {
    const rows = (await q(`SELECT player_id, name, avatar, data, updated_at FROM progress ORDER BY updated_at DESC LIMIT 2000`)).rows;
    res.json({ players: rows.map(progressOut) });
  });
  // one player's lesson progress, found by name (capital letters, spaces and punctuation don't matter) - for signing in on another device.
  // A name that was typed in several ways, or on several devices, gives several records; the app combines them.
  app.get('/api/progress/by-name/:name', async (req, res) => {
    let key = aliasKey(req.params.name); if (!key) return bad(res, 'name is missing.');
    const al = (await q(`SELECT name FROM aliases WHERE key = $1`, [key])).rows[0]; if (al) key = aliasKey(al.name);
    const rows = (await q(`SELECT player_id, name, avatar, data, updated_at FROM progress WHERE regexp_replace(lower(name), '[^a-z0-9]', '', 'g') = $1 ORDER BY updated_at DESC LIMIT 50`, [key])).rows;
    res.json({ players: rows.map(progressOut) });
  });

  /* ---------- teacher-only calls (need the ADMIN_KEY setting) ---------- */
  const admin = (req, res, next) => (ADMIN_KEY && req.get('X-Admin-Key') === ADMIN_KEY ? next() : bad(res, 'Admin key missing or wrong.', 401));
  // start a fresh set of boards; the old season's boards and results are kept and can still be looked at with ?season=
  app.post('/api/admin/reset', admin, async (req, res) => {
    const season = (await currentSeason()) + 1;
    await q(`UPDATE meta SET value = $1 WHERE key = 'season'`, [String(season)]);
    res.json({ season });
  });
  // wipe the pre-Christmas challenge (its boards and every result) so the next player to ask gets 8 fresh boards.
  // Use it after you have tested the challenge yourself, before you tell families about it.
  app.post('/api/admin/xmas/reset', admin, async (req, res) => {
    const r = await q(`DELETE FROM boards WHERE game = 'xmas' AND season = $1`, [await xmasSeason()]);
    res.json({ boardsDeleted: r.rowCount });
  });
  /* Combine several names into one player, in the duplicate/challenge results AND the lesson list.
       POST /api/admin/merge  { "from": ["max", "Max y"], "to": "MaxAsbury" }
     Boards they both played keep the TARGET's result.  The old names also become aliases, so a phone that still types the old name
     lands on the new one. */
  app.post('/api/admin/merge', admin, async (req, res) => {
    const b = req.body || {}, to = L.cleanUser(b.to);
    if (!to) return bad(res, 'to must be 1-20 letters and numbers.');
    const from = [...new Set((Array.isArray(b.from) ? b.from : []).map(aliasKey).filter((k) => k && k !== aliasKey(to.name)))];
    if (!from.length) return bad(res, 'from must list at least one other name.');
    const client = await pool.connect(); const out = { to: to.name, moved: 0, droppedDuplicates: 0, progressRenamed: 0 };
    try {
      await client.query('BEGIN');
      await client.query(`INSERT INTO aliases (key, name) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name`, [aliasKey(to.name), to.name]);
      for (const k of from) await client.query(`INSERT INTO aliases (key, name) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name`, [k, to.name]);
      // anything that was an alias for one of the old names now points at the new name
      await client.query(`UPDATE aliases SET name = $1 WHERE key = ANY($2) OR name = ANY($3)`, [to.name, from, from]);
      out.droppedDuplicates = (await client.query(`DELETE FROM plays p WHERE p.user_key = ANY($1) AND EXISTS (SELECT 1 FROM plays t WHERE t.board_id = p.board_id AND t.user_key = $2)`, [from, to.key])).rowCount;
      out.moved = (await client.query(`UPDATE plays SET user_key = $1, username = $2 WHERE user_key = ANY($3)`, [to.key, to.name, from])).rowCount;
      await client.query(`UPDATE plays SET username = $1 WHERE user_key = $2`, [to.name, to.key]);
      out.progressRenamed = (await client.query(`UPDATE progress SET name = $1 WHERE regexp_replace(lower(name), '[^a-z0-9]', '', 'g') = ANY($2)`, [to.name, [...from, aliasKey(to.name)]])).rowCount;
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
    res.json(out);
  });
  // forget all name merges: old spellings stop redirecting.  Nothing is deleted — every result stays under the name it was merged into.
  app.post('/api/admin/aliases/clear', admin, async (req, res) => {
    res.json({ cleared: (await q(`DELETE FROM aliases`)).rowCount });
  });
  /* Double-dummy "par" for boards.  tools/par-fill.py asks for the boards that have none yet, works them out with a real double-dummy
     solver, and sends the trick counts back.  dd = { N: {S,H,N,D,C}, S: {S,H,N,D,C} } = tricks North / South take as declarer. */
  app.get('/api/admin/par/missing', admin, async (req, res) => {
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const rows = (await q(`SELECT b.id, b.game, b.season, b.number, b.hands FROM boards b LEFT JOIN board_par p ON p.board_id = b.id
      WHERE p.board_id IS NULL ORDER BY b.created_at DESC LIMIT $1`, [limit])).rows;
    res.json({ boards: rows });
  });
  app.post('/api/admin/par', admin, async (req, res) => {
    const items = Array.isArray(req.body && req.body.items) ? req.body.items : [];
    let saved = 0, skipped = 0;
    for (const it of items) {
      const id = parseInt(it && it.boardId, 10);
      if (!Number.isInteger(id) || !L.checkDD(it.dd)) { skipped++; continue; }
      const r = await q(`INSERT INTO board_par (board_id, dd) SELECT id, $2 FROM boards WHERE id = $1
        ON CONFLICT (board_id) DO UPDATE SET dd = EXCLUDED.dd, computed_at = now()`, [id, JSON.stringify(it.dd)]);
      if (r.rowCount) saved++; else skipped++;
    }
    res.json({ saved, skipped });
  });
  // remove ONE player's results (for test players): POST /api/admin/player/delete { "user": "ZZTestDaily", "game": "daily" }
  // daily -> only today's boards (or { "season": 20261228 }); mini -> every duplicate board; xmas -> the current challenge.
  app.post('/api/admin/player/delete', admin, async (req, res) => {
    const b = req.body || {}, u = L.cleanUser(b.user); if (!u) return bad(res, 'user must be 1-20 letters and numbers.');
    const game = gameOf(b.game), season = b.season ? parseInt(b.season, 10) : isDaily(game) ? dailyToday() : game === 'xmas' ? await xmasSeason() : null;
    const r = season === null ? await q(`DELETE FROM plays WHERE user_key = $1 AND board_id IN (SELECT id FROM boards WHERE game = $2)`, [u.key, game])
      : await q(`DELETE FROM plays WHERE user_key = $1 AND board_id IN (SELECT id FROM boards WHERE game = $2 AND season = $3)`, [u.key, game, season]);
    res.json({ user: u.name, game, season, resultsDeleted: r.rowCount });
  });
  // wipe TODAY's daily boards and results (for after you have tested it yourself)
  app.post('/api/admin/daily/reset', admin, async (req, res) => {
    const r = await q(`DELETE FROM boards WHERE game = $2 AND season = $1`, [dailyToday(), isDaily(req.body && req.body.game) ? req.body.game : 'daily']);
    res.json({ boardsDeleted: r.rowCount });
  });
  // start the NEXT challenge: a fresh set of 8 boards (dealt when the first player asks) that closes at the given time.
  // The old challenge's boards and results are kept: GET /api/leaderboard?game=xmas&season=1
  app.post('/api/admin/xmas/new', admin, async (req, res) => {
    const close = String((req.body && req.body.close) || ''); if (!Number.isFinite(Date.parse(close))) return bad(res, 'close must be a date and time such as 2027-01-02T00:01:00-05:00');
    const season = (await xmasSeason()) + 1;
    await q(`INSERT INTO meta (key, value) VALUES ('xmas_season', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [String(season)]);
    await q(`INSERT INTO meta (key, value) VALUES ('xmas_close', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [close]);
    res.json({ season, closesAt: close });
  });
  // change when the CURRENT challenge closes
  app.post('/api/admin/xmas/close', admin, async (req, res) => {
    const close = String((req.body && req.body.close) || ''); if (!Number.isFinite(Date.parse(close))) return bad(res, 'close must be a date and time such as 2026-12-25T00:01:00-05:00');
    await q(`INSERT INTO meta (key, value) VALUES ('xmas_close', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [close]);
    res.json({ closesAt: close });
  });
  // remove one player from the lesson-progress list (for test entries); the id comes from GET /api/progress
  app.post('/api/admin/progress/delete', admin, async (req, res) => {
    const r = await q(`DELETE FROM progress WHERE player_id = $1`, [String((req.body && req.body.id) || '')]);
    res.json({ deleted: r.rowCount });
  });
  // add a deal you chose yourself (for targeted practice or the full bridge game later)
  app.post('/api/admin/boards', admin, async (req, res) => {
    let hands; try { hands = L.checkDeal(req.body && req.body.hands); } catch (e) { return bad(res, e.message); }
    const b = await newBoard(gameOf(req.body.game), await currentSeason(), hands, 'targeted', 'admin');
    res.json({ board: boardOut(b, 0) });
  });

  app.use((req, res) => bad(res, 'Not found.', 404));
  app.use((err, req, res, next) => {             // eslint-disable-line no-unused-vars
    if (err && err.type === 'entity.parse.failed') return bad(res, 'That was not valid JSON.');
    console.error(err);
    bad(res, 'Something went wrong on the server.', 500);
  });
  return { app, init };
}

/* Turn a database error into something a person can act on (and never print the password). */
function explain(url, e) {
  const msg = (e && e.message) || String(e), code = e && e.code;
  let host = '';
  try { host = new URL(url).hostname; } catch (x) { /* not a web-style address at all */ }
  if (!url) return 'DATABASE_URL is not set.\nIn Railway: click this server service -> Variables -> New Variable -> Add Reference -> choose DATABASE_URL from your Postgres service. (Add it on the SERVER service, not on the database.)';
  if (url.includes('${{') || !/^postgres(ql)?:\/\//.test(url)) return 'DATABASE_URL is set, but it is not a database address (it starts with "' + url.slice(0, 12) + '...").\nThe reference probably did not resolve. In Railway: delete the DATABASE_URL variable on this service and add it again with Add Reference, picking DATABASE_URL from the Postgres service in the list.';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'Cannot find the database server "' + host + '".\nThe Postgres service must be in the SAME Railway project and environment as this server. If it is, this usually clears by itself within a minute of a deploy.';
  if (code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || /timeout/i.test(msg)) return 'The database server "' + host + '" is not answering yet. Check the Postgres service is running (green) in Railway.';
  if (code === '28P01' || code === '28000') return 'The database refused the password. In Railway: delete the DATABASE_URL variable on this service and add it again with Add Reference.';
  if (code === '3D000') return 'The database named in DATABASE_URL does not exist. Re-add DATABASE_URL with Add Reference from the Postgres service.';
  return 'Database problem: ' + msg;
}

if (require.main === module) {
  const url = (process.env.DATABASE_URL || '').trim();
  const state = { problem: 'Connecting to the database...' };
  const usable = /^postgres(ql)?:\/\//.test(url) && !url.includes('${{');
  const pool = new Pool(usable ? { connectionString: url, connectionTimeoutMillis: 10000 } : { host: '127.0.0.1', port: 1, connectionTimeoutMillis: 1000 });
  pool.on('error', (e) => console.error('Database connection dropped (it will reconnect):', e.message));   // without this, a dropped connection would crash the server
  process.on('unhandledRejection', (e) => console.error('Unexpected error:', e && e.message ? e.message : e));
  const { app, init } = createApp(pool, state);
  app.listen(PORT, '0.0.0.0', () => console.log(`Bridge Quest duplicate server listening on port ${PORT}`));
  // Keep trying to reach the database.  The server answers /health with the reason while it waits.
  (async () => {
    let last = '';
    for (let attempt = 1; ; attempt++) {
      try {
        if (!usable) throw new Error('bad DATABASE_URL');
        await init();
        state.problem = null;
        console.log('Database ready. Everything is working.');
        return;
      } catch (e) {
        state.problem = explain(url, e);
        if (state.problem !== last || attempt % 12 === 0) console.error(`NOT READY (try ${attempt}): ${state.problem}`);
        last = state.problem;
        if (!usable) return;                        // nothing will change until the variable is fixed and the service redeploys
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  })();
}

module.exports = { createApp, explain };
