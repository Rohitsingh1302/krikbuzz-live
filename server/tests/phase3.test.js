const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const WebSocket = require('ws');
const mongoose = require('mongoose');

const { app, ensureDemoMatch } = require('../server');
const { connectDB } = require('../config/db');
const { attachLiveWebSocketServer } = require('../ws/liveSocket');
const { recordDelivery } = require('../engine/matchEngine');
const { hashPassword, signAuthToken } = require('../utils/auth');
const User = require('../models/User');
const Match = require('../models/Match');
const Ball = require('../models/Ball');

const RUN_ID = Date.now();
const TEST_MATCH_ID = `test-match-${RUN_ID}`;
const FAN_EMAIL = `p3-fan-${RUN_ID}@test.krikbuzz.local`;
const ADMIN_EMAIL = `p3-admin-${RUN_ID}@test.krikbuzz.local`;

let httpServer;
let wss;
let baseUrl;
let wsBaseUrl;
let fanToken;
let adminToken;

async function startHttpAndWs() {
  httpServer = http.createServer(app);
  wss = attachLiveWebSocketServer(httpServer);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();
  baseUrl = `http://127.0.0.1:${port}`;
  wsBaseUrl = `ws://127.0.0.1:${port}/ws`;
}

async function stopHttpAndWs() {
  if (wss) {
    for (const client of wss.clients) {
      client.terminate();
    }
    await new Promise((resolve) => wss.close(resolve));
    wss = null;
  }
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
    httpServer = null;
  }
}

async function apiRequest(method, routePath, { body, token } = {}) {
  const res = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, json };
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    ws.on('message', (data) => {
      messages.push(JSON.parse(data.toString()));
    });
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
  });
}

function waitFor(predicate, timeoutMs = 3000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeoutMs) {
        return reject(new Error('Timed out waiting for condition'));
      }
      setTimeout(check, 15);
    };
    check();
  });
}

describe('Phase 3 — Live Match Engine & Realtime WebSocket System', () => {
  before(async () => {
    await connectDB();
    await ensureDemoMatch();

    const passwordHash = await hashPassword('Phase3Pass123!');
    const fanUser = await User.create({
      name: 'Phase 3 Fan',
      email: FAN_EMAIL,
      passwordHash,
      role: 'fan',
    });
    const adminUser = await User.create({
      name: 'Phase 3 Admin',
      email: ADMIN_EMAIL,
      passwordHash,
      role: 'admin',
    });

    fanToken = signAuthToken(fanUser);
    adminToken = signAuthToken(adminUser);

    await Match.create({
      _id: TEST_MATCH_ID,
      name: 'Phase 3 Test Match',
      teams: { teamA: 'Alpha XI', teamB: 'Beta XI' },
      status: 'upcoming',
    });

    await startHttpAndWs();
  });

  after(async () => {
    await stopHttpAndWs();
    await Ball.deleteMany({ matchId: TEST_MATCH_ID });
    await Match.deleteOne({ _id: TEST_MATCH_ID });
    await User.deleteMany({ email: { $in: [FAN_EMAIL, ADMIN_EMAIL] } });
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  it('Test 15: Fans cannot start, pause, or record official deliveries (HTTP 403)', async () => {
    const startRes = await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/start`, {
      token: fanToken,
    });
    assert.equal(startRes.status, 403);

    const deliveryRes = await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/deliveries`, {
      token: fanToken,
      body: { batter: 'A', bowler: 'B', runs: 4 },
    });
    assert.equal(deliveryRes.status, 403);

    const simRes = await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/simulate-ball`, {
      token: fanToken,
    });
    assert.equal(simRes.status, 403);
  });

  it('Tests 1, 4, 5, 6, 7, 8: Correct scoring, wides, no-balls, byes, leg-byes, wickets, overs & run rate', async () => {
    // Admin starts the match
    const startRes = await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/start`, {
      token: adminToken,
    });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.json.scoreboard.status, 'live');

    // Seq 1: Dot ball (legal #1) -> score 0, overs 0.1
    const d1 = await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/deliveries`, {
      token: adminToken,
      body: { batter: 'Kohli', bowler: 'Bumrah', runs: 0, sequenceNumber: 999 }, // client seq must be ignored
    });
    assert.equal(d1.status, 201);
    assert.equal(d1.json.ball.sequenceNumber, 1);
    assert.equal(d1.json.ball.isLegalDelivery, true);
    assert.equal(d1.json.scoreboard.currentScore, 0);
    assert.equal(d1.json.scoreboard.totalLegalBalls, 1);
    assert.equal(d1.json.scoreboard.oversDisplay, '0.1');

    // Seq 2: Four (legal #2) -> score 4, overs 0.2
    const d2 = await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/deliveries`, {
      token: adminToken,
      body: { batter: 'Kohli', bowler: 'Bumrah', runs: 4 },
    });
    assert.equal(d2.json.ball.sequenceNumber, 2);
    assert.equal(d2.json.ball.bowlerRuns, 4);
    assert.equal(d2.json.scoreboard.currentScore, 4);
    assert.equal(d2.json.scoreboard.totalLegalBalls, 2);

    // Seq 3: Wide (1 extra, NOT legal) -> score 5, legalBalls stays 2, bowlerRuns 1
    const d3 = await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/deliveries`, {
      token: adminToken,
      body: { batter: 'Kohli', bowler: 'Bumrah', extraType: 'wide', extras: 1 },
    });
    assert.equal(d3.json.ball.sequenceNumber, 3);
    assert.equal(d3.json.ball.isLegalDelivery, false);
    assert.equal(d3.json.ball.runs, 0);
    assert.equal(d3.json.ball.extras, 1);
    assert.equal(d3.json.ball.bowlerRuns, 1);
    assert.equal(d3.json.scoreboard.currentScore, 5);
    assert.equal(d3.json.scoreboard.totalLegalBalls, 2);
    assert.equal(d3.json.scoreboard.oversDisplay, '0.2');

    // Seq 4: No-ball + 4 off bat (NOT legal) -> score 10, legalBalls stays 2, batter 4, bowlerRuns 5
    const d4 = await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/deliveries`, {
      token: adminToken,
      body: { batter: 'Kohli', bowler: 'Bumrah', extraType: 'noball', runs: 4, extras: 1 },
    });
    assert.equal(d4.json.ball.sequenceNumber, 4);
    assert.equal(d4.json.ball.isLegalDelivery, false);
    assert.equal(d4.json.ball.runs, 4);
    assert.equal(d4.json.ball.extras, 1);
    assert.equal(d4.json.ball.bowlerRuns, 5);
    assert.equal(d4.json.scoreboard.currentScore, 10);
    assert.equal(d4.json.scoreboard.totalLegalBalls, 2);

    // Seq 5: Leg-bye (2 extras, IS legal #3) -> score 12, bowlerRuns 0, legalBalls 3
    const d5 = await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/deliveries`, {
      token: adminToken,
      body: { batter: 'Kohli', bowler: 'Bumrah', extraType: 'legbye', extras: 2 },
    });
    assert.equal(d5.json.ball.isLegalDelivery, true);
    assert.equal(d5.json.ball.bowlerRuns, 0);
    assert.equal(d5.json.scoreboard.currentScore, 12);
    assert.equal(d5.json.scoreboard.totalLegalBalls, 3);

    // Seq 6: Wicket (0 runs, legal #4) -> wickets 1, legalBalls 4
    const d6 = await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/deliveries`, {
      token: adminToken,
      body: { batter: 'Kohli', bowler: 'Bumrah', runs: 0, wickets: 1, wicketType: 'bowled' },
    });
    assert.equal(d6.json.scoreboard.wickets, 1);
    assert.equal(d6.json.scoreboard.totalLegalBalls, 4);

    // Seq 7 & 8: Single + Six (legal #5 & #6 -> 1.0 over, score 19, runRate 19.00)
    await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/deliveries`, {
      token: adminToken,
      body: { batter: 'Gill', bowler: 'Bumrah', runs: 1 },
    });
    const d8 = await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/deliveries`, {
      token: adminToken,
      body: { batter: 'Sharma', bowler: 'Bumrah', runs: 6 },
    });
    assert.equal(d8.json.scoreboard.totalLegalBalls, 6);
    assert.equal(d8.json.scoreboard.oversDisplay, '1.0');
    assert.equal(d8.json.scoreboard.currentOver, 1);
    assert.equal(d8.json.scoreboard.currentScore, 19);
    assert.equal(d8.json.scoreboard.runRate, 19);

    // Seq 9: Bye (1 extra, legal #7 -> 1.1 overs, score 20, bowlerRuns 0)
    const d9 = await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/deliveries`, {
      token: adminToken,
      body: { batter: 'Sharma', bowler: 'Siraj', extraType: 'bye', extras: 1 },
    });
    assert.equal(d9.json.ball.sequenceNumber, 9);
    assert.equal(d9.json.ball.bowlerRuns, 0);
    assert.equal(d9.json.scoreboard.totalLegalBalls, 7);
    assert.equal(d9.json.scoreboard.oversDisplay, '1.1');
    assert.equal(d9.json.scoreboard.currentOver, 1.1);
    assert.equal(d9.json.scoreboard.currentScore, 20);
  });

  it('Tests 2 & 3: Concurrent deliveries produce monotonic sequence numbers and DB rejects duplicates', async () => {
    // Fire 5 concurrent deliveries
    const results = await Promise.all(
      [1, 2, 1, 0, 2].map((runs) =>
        recordDelivery(TEST_MATCH_ID, { batter: 'Sharma', bowler: 'Siraj', runs })
      )
    );
    const seqs = results.map((r) => r.ball.sequenceNumber).sort((a, b) => a - b);
    assert.deepEqual(seqs, [10, 11, 12, 13, 14]);

    // Attempt to insert duplicate sequence number directly into Ball collection
    await assert.rejects(
      Ball.create({
        matchId: TEST_MATCH_ID,
        innings: 1,
        sequenceNumber: 1,
        overNumber: 0,
        ballNumber: 1,
        batter: 'Dup',
        bowler: 'Dup',
        runs: 0,
      }),
      (err) => err.code === 11000
    );
  });

  it('Test 9: Scoreboard and balls persist across server restart', async () => {
    const beforeRestart = await apiRequest('GET', `/api/matches/${TEST_MATCH_ID}`);
    assert.equal(beforeRestart.json.scoreboard.lastSequenceNumber, 14);

    await stopHttpAndWs();
    await startHttpAndWs();

    const afterRestart = await apiRequest('GET', `/api/matches/${TEST_MATCH_ID}`);
    assert.equal(afterRestart.status, 200);
    assert.equal(afterRestart.json.scoreboard.lastSequenceNumber, 14);
    assert.equal(afterRestart.json.scoreboard.currentScore, beforeRestart.json.scoreboard.currentScore);
    assert.equal(afterRestart.json.scoreboard.totalLegalBalls, beforeRestart.json.scoreboard.totalLegalBalls);

    const ballsRes = await apiRequest('GET', `/api/matches/${TEST_MATCH_ID}/balls?innings=1&sinceSeq=0`);
    assert.equal(ballsRes.json.balls.length, 14);
  });

  it('Test 10: WebSocket rejects unauthenticated connections and accepts valid JWT', async () => {
    const rejectedClose = await new Promise((resolve) => {
      const ws = new WebSocket(`${wsBaseUrl}?matchId=${TEST_MATCH_ID}`);
      ws.on('close', (code) => resolve(code));
    });
    assert.equal(rejectedClose, 4001);

    const { ws, messages } = await connectWs(`${wsBaseUrl}?token=${fanToken}`);
    await waitFor(() => messages.some((m) => m.type === 'connected'));
    assert.equal(messages[0].type, 'connected');
    assert.equal(messages[0].user.role, 'fan');
    ws.close();
  });

  it('Test 11: Delivery broadcasts to 50 connected fan clients within 1 second', async () => {
    const CLIENT_COUNT = 50;
    const clients = await Promise.all(
      Array.from({ length: CLIENT_COUNT }, () =>
        connectWs(`${wsBaseUrl}?token=${fanToken}&matchId=${TEST_MATCH_ID}&innings=1&lastSeq=14`)
      )
    );

    await Promise.all(
      clients.map(({ messages }) =>
        waitFor(() => messages.some((m) => m.type === 'replay_complete'))
      )
    );

    const startTime = Date.now();
    const res = await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/deliveries`, {
      token: adminToken,
      body: { batter: 'Sharma', bowler: 'Siraj', runs: 4 },
    });
    assert.equal(res.status, 201);
    assert.equal(res.json.ball.sequenceNumber, 15);

    await Promise.all(
      clients.map(({ messages }) =>
        waitFor(() => messages.some((m) => m.type === 'ball_live' && m.sequenceNumber === 15))
      )
    );
    const elapsedMs = Date.now() - startTime;
    assert.ok(elapsedMs < 1000, `Expected broadcast < 1000ms, got ${elapsedMs}ms`);

    for (const { ws } of clients) {
      ws.close();
    }
  });

  it('Tests 12, 13, 14: Reconnection replays missed balls in ascending order with zero gaps or duplicates into live stream', async () => {
    // Client last saw sequence 10; balls 11..15 are missed.
    // Reconnect and immediately trigger seq 16 & 17 right after subscribing.
    const { ws, messages } = await connectWs(
      `${wsBaseUrl}?token=${fanToken}&matchId=${TEST_MATCH_ID}&innings=1&lastSeq=10`
    );

    // Wait until replay completes, then also trigger 2 live balls
    await waitFor(() => messages.some((m) => m.type === 'replay_complete'));

    await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/deliveries`, {
      token: adminToken,
      body: { batter: 'Sharma', bowler: 'Siraj', runs: 1 },
    });
    await apiRequest('POST', `/api/matches/${TEST_MATCH_ID}/deliveries`, {
      token: adminToken,
      body: { batter: 'Gill', bowler: 'Siraj', runs: 2 },
    });

    await waitFor(() => messages.some((m) => m.sequenceNumber === 17));

    const ballEvents = messages.filter(
      (m) => m.type === 'ball_replay' || m.type === 'ball_live'
    );
    const receivedSeqs = ballEvents.map((m) => m.sequenceNumber);

    // Must be strictly [11, 12, 13, 14, 15, 16, 17] — no gaps, no duplicates, replay before live
    assert.deepEqual(receivedSeqs, [11, 12, 13, 14, 15, 16, 17]);

    const firstLiveIdx = messages.findIndex((m) => m.type === 'ball_live');
    const replayCompleteIdx = messages.findIndex((m) => m.type === 'replay_complete');
    assert.ok(replayCompleteIdx !== -1 && replayCompleteIdx < firstLiveIdx);

    ws.close();
  });
});
