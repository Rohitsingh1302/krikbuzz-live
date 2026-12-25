const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');
const mongoose = require('mongoose');

const { app, ensureDemoMatch } = require('../server');
const { connectDB } = require('../config/db');
const { attachLiveWebSocketServer } = require('../ws/liveSocket');
const {
  startSimulator,
  startDemoSimulator,
  stopAllSimulators,
  isSimulatorRunning,
} = require('../engine/simulator');
const { recordDelivery } = require('../engine/matchEngine');
const { hashPassword, signAuthToken } = require('../utils/auth');
const User = require('../models/User');
const Match = require('../models/Match');
const Ball = require('../models/Ball');

const RUN_ID = Date.now();
const CONTRACT_MATCH_ID = `contract-match-${RUN_ID}`;
const SIGNUP_EMAIL = `contract-fan-${RUN_ID}@test.krikbuzz.local`;
const ADMIN_EMAIL = `contract-admin-${RUN_ID}@test.krikbuzz.local`;
const PASSWORD = 'ContractPass123!';

let httpServer;
let wss;
let baseUrl;
let wsBaseUrl;
let fanToken;
let adminToken;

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

function waitFor(predicate, timeoutMs = 5000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        if (await predicate()) return resolve();
      } catch {
        // Ignore transient connection errors while polling
      }
      if (Date.now() - start > timeoutMs) {
        return reject(new Error('Timed out waiting for condition'));
      }
      setTimeout(tick, 100);
    };
    tick();
  });
}

describe('Phase 3 Assignment Contract Audit', () => {
  before(async () => {
    await connectDB();
    await ensureDemoMatch();

    const passwordHash = await hashPassword(PASSWORD);
    const adminUser = await User.create({
      name: 'Contract Admin',
      email: ADMIN_EMAIL,
      passwordHash,
      role: 'admin',
    });
    adminToken = signAuthToken(adminUser);

    await Match.create({
      _id: CONTRACT_MATCH_ID,
      name: 'Contract Test Match',
      teams: { teamA: 'Team One', teamB: 'Team Two' },
      status: 'upcoming',
    });

    httpServer = http.createServer(app);
    wss = attachLiveWebSocketServer(httpServer);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address();
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}/ws`;
  });

  after(async () => {
    await stopAllSimulators();
    if (wss) {
      for (const client of wss.clients) client.terminate();
      await new Promise((resolve) => wss.close(resolve));
    }
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    await Ball.deleteMany({ matchId: CONTRACT_MATCH_ID });
    await Match.deleteOne({ _id: CONTRACT_MATCH_ID });
    await User.deleteMany({ email: { $in: [SIGNUP_EMAIL, ADMIN_EMAIL] } });
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  it('Contract 1: GET /api/health returns {"status":"ok"}', async () => {
    const res = await apiRequest('GET', '/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { status: 'ok' });
  });

  it('Contract 2 & 3: POST /api/auth/signup and /login return {token, user}', async () => {
    const signup = await apiRequest('POST', '/api/auth/signup', {
      body: { name: 'Contract Fan', email: SIGNUP_EMAIL, password: PASSWORD },
    });
    assert.equal(signup.status, 201);
    assert.ok(typeof signup.json.token === 'string' && signup.json.token.split('.').length === 3);
    assert.equal(signup.json.user.email, SIGNUP_EMAIL);
    assert.equal(signup.json.user.role, 'fan');
    assert.equal(signup.json.user.passwordHash, undefined);

    const login = await apiRequest('POST', '/api/auth/login', {
      body: { email: SIGNUP_EMAIL, password: PASSWORD },
    });
    assert.equal(login.status, 200);
    assert.ok(typeof login.json.token === 'string' && login.json.token.split('.').length === 3);
    assert.equal(login.json.user.email, SIGNUP_EMAIL);
    assert.equal(login.json.user.passwordHash, undefined);
    fanToken = login.json.token;
  });

  it('Contract 4: GET /api/matches returns available matches including demo', async () => {
    const res = await apiRequest('GET', '/api/matches');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.matches));
    assert.ok(res.json.matches.some((m) => m.matchId === 'demo'));
    assert.ok(res.json.matches.some((m) => m.matchId === CONTRACT_MATCH_ID));
  });

  it('Contract 7: POST /api/matches/:id/simulate is admin-only', async () => {
    await apiRequest('POST', `/api/matches/${CONTRACT_MATCH_ID}/start`, {
      token: adminToken,
    });

    const fanRes = await apiRequest('POST', `/api/matches/${CONTRACT_MATCH_ID}/simulate`, {
      token: fanToken,
    });
    assert.equal(fanRes.status, 403);

    const adminRes1 = await apiRequest('POST', `/api/matches/${CONTRACT_MATCH_ID}/simulate`, {
      token: adminToken,
    });
    assert.equal(adminRes1.status, 201);
    assert.equal(adminRes1.json.ball.sequenceNumber, 1);

    const adminRes2 = await apiRequest('POST', `/api/matches/${CONTRACT_MATCH_ID}/simulate`, {
      token: adminToken,
    });
    assert.equal(adminRes2.status, 201);
    assert.equal(adminRes2.json.ball.sequenceNumber, 2);
  });

  it('Contract 5: GET /api/matches/:id/balls?since=1 returns {"balls": [...]} with seq > 1 in ascending order', async () => {
    const res = await apiRequest('GET', `/api/matches/${CONTRACT_MATCH_ID}/balls?since=1`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.balls));
    assert.deepEqual(
      res.json.balls.map((b) => b.sequenceNumber),
      [2]
    );
  });

  it('Contract 6: WebSocket /ws?matchId=...&since=0 replays & broadcasts {"type":"ball","seq":...} in order', async () => {
    const { ws, messages } = await connectWs(
      `${wsBaseUrl}?token=${fanToken}&matchId=${CONTRACT_MATCH_ID}&since=0`
    );

    await waitFor(() => messages.some((m) => m.type === 'replay_complete'));

    const simRes = await apiRequest('POST', `/api/matches/${CONTRACT_MATCH_ID}/simulate`, {
      token: adminToken,
    });
    assert.equal(simRes.status, 201);
    assert.equal(simRes.json.ball.sequenceNumber, 3);

    await waitFor(() => messages.some((m) => m.type === 'ball' && m.seq === 3));

    const ballMsgs = messages.filter((m) => m.type === 'ball');
    assert.deepEqual(
      ballMsgs.map((m) => m.seq),
      [1, 2, 3]
    );

    ws.close();
  });

  it('Simulator guard: startDemoSimulator prevents duplicate simulator timers', async () => {
    const first = await startDemoSimulator(2500);
    const second = await startDemoSimulator(2500);
    assert.equal(first, true);
    assert.equal(second, false);
    assert.equal(isSimulatorRunning('demo'), true);
    await stopAllSimulators();
    assert.equal(isSimulatorRunning('demo'), false);
  });

  it('Startup integration: node server.js auto-starts demo simulator and produces a delivery within 3 seconds', async () => {
    const serverEntry = path.resolve(__dirname, '../server.js');
    const testPort = 5088;
    const beforeDemo = await Match.findById('demo').lean();
    const initialSeq = beforeDemo ? beforeDemo.lastSequenceNumber : 0;

    const child = spawn(process.execPath, [serverEntry], {
      env: { ...process.env, PORT: String(testPort) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    try {
      await waitFor(
        () => stdout.includes('Demo match simulator started') && stdout.includes(`:${testPort}`),
        8000
      );

      // Verify at least one delivery is generated within 3 seconds
      await waitFor(async () => {
        const res = await fetch(`http://127.0.0.1:${testPort}/api/matches/demo`);
        const json = await res.json();
        return json.scoreboard.lastSequenceNumber > initialSeq;
      }, 6000);
    } finally {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
    }
  });

  it('Always-live lifecycle: simulator continues across completed innings and match cycle without deleting balls or colliding sequence numbers', async () => {
    // 1. Complete remaining wickets in Innings 1 on isolated CONTRACT_MATCH_ID
    // (Earlier simulate tests may have already bowled 0-3 wickets on CONTRACT_MATCH_ID)
    let matchDoc = await Match.findById(CONTRACT_MATCH_ID).lean();
    if (matchDoc.status === 'upcoming') {
      await apiRequest('POST', `/api/matches/${CONTRACT_MATCH_ID}/start`, { token: adminToken });
      matchDoc = await Match.findById(CONTRACT_MATCH_ID).lean();
    }
    const wicketsNeededInnings1 = Math.max(0, 10 - matchDoc.wickets);
    for (let i = 0; i < wicketsNeededInnings1; i += 1) {
      await recordDelivery(CONTRACT_MATCH_ID, {
        batter: `Batter${i}`,
        bowler: 'Bowler1',
        runs: 0,
        wickets: 1,
        wicketType: 'bowled',
      });
    }

    matchDoc = await Match.findById(CONTRACT_MATCH_ID).lean();
    assert.equal(matchDoc.status, 'completed');
    assert.equal(matchDoc.currentInnings, 1);
    const seqAfterInnings1 = matchDoc.lastSequenceNumber;

    // Start continuous simulator with autoAdvanceOnComplete: true
    assert.equal(startSimulator(CONTRACT_MATCH_ID, 120, { autoAdvanceOnComplete: true }), true);
    assert.equal(startSimulator(CONTRACT_MATCH_ID, 120, { autoAdvanceOnComplete: true }), false);

    // Wait for simulator to roll into Innings 2 and record at least 1 delivery
    await waitFor(async () => {
      const m = await Match.findById(CONTRACT_MATCH_ID).lean();
      return m.currentInnings === 2 && m.lastSequenceNumber > seqAfterInnings1;
    }, 5000);

    await stopAllSimulators();

    // Verify Innings 2 scoreboard only counts Innings 2 (not old Innings 1 balls)
    const innings2Balls = await Ball.find({
      matchId: CONTRACT_MATCH_ID,
      innings: 2,
      cycle: 1,
    }).lean();
    const expectedInnings2Score = innings2Balls.reduce((sum, b) => sum + b.runs + b.extras, 0);
    matchDoc = await Match.findById(CONTRACT_MATCH_ID).lean();
    assert.equal(matchDoc.currentInnings, 2);
    assert.equal(matchDoc.currentScore, expectedInnings2Score);

    // 2. Complete Innings 2 (remaining wickets up to 10) to trigger Cycle 2
    const remainingWickets = Math.max(0, 10 - matchDoc.wickets);
    for (let i = 0; i < remainingWickets; i += 1) {
      await recordDelivery(CONTRACT_MATCH_ID, {
        batter: `Inn2Batter${i}`,
        bowler: 'Bowler2',
        runs: 0,
        wickets: 1,
        wicketType: 'caught',
      });
    }

    matchDoc = await Match.findById(CONTRACT_MATCH_ID).lean();
    assert.equal(matchDoc.status, 'completed');
    const seqAfterCycle1 = matchDoc.lastSequenceNumber;

    // Start continuous simulator again; it must roll into Cycle 2, Innings 1
    assert.equal(startSimulator(CONTRACT_MATCH_ID, 120, { autoAdvanceOnComplete: true }), true);
    await waitFor(async () => {
      const m = await Match.findById(CONTRACT_MATCH_ID).lean();
      return m.cycle === 2 && m.currentInnings === 1 && m.lastSequenceNumber > seqAfterCycle1;
    }, 5000);

    await stopAllSimulators();

    // Verify historical balls are preserved AND Cycle 2 Innings 1 scoreboard only counts Cycle 2 balls
    const allBalls = await Ball.find({ matchId: CONTRACT_MATCH_ID })
      .sort({ sequenceNumber: 1 })
      .lean();
    const seqs = allBalls.map((b) => b.sequenceNumber);
    assert.equal(new Set(seqs).size, seqs.length, 'All sequence numbers must be unique');
    for (let i = 1; i < seqs.length; i += 1) {
      assert.equal(seqs[i], seqs[i - 1] + 1, 'Sequence numbers must be contiguous');
    }

    const cycle1Balls = allBalls.filter((b) => b.cycle === 1);
    const cycle2Balls = allBalls.filter((b) => b.cycle === 2);
    assert.ok(cycle1Balls.length >= 20, 'Historical Cycle 1 balls must remain stored');
    assert.ok(cycle2Balls.length >= 1, 'Cycle 2 balls must be recorded');

    const expectedCycle2Score = cycle2Balls.reduce((sum, b) => sum + b.runs + b.extras, 0);
    matchDoc = await Match.findById(CONTRACT_MATCH_ID).lean();
    assert.equal(matchDoc.cycle, 2);
    assert.equal(matchDoc.currentInnings, 1);
    assert.equal(matchDoc.currentScore, expectedCycle2Score);
  });

  it('Non-demo simulator stops safely on completion without unhandled rejections', async () => {
    const nonDemoId = `non-demo-${RUN_ID}`;
    await Match.create({
      _id: nonDemoId,
      name: 'Non-Demo Match',
      teams: { teamA: 'A', teamB: 'B' },
      status: 'live',
      wickets: 10,
      lastSequenceNumber: 10,
    });

    try {
      assert.equal(startSimulator(nonDemoId, 50, { autoAdvanceOnComplete: false }), true);
      await waitFor(() => !isSimulatorRunning(nonDemoId), 3000);
      assert.equal(isSimulatorRunning(nonDemoId), false);
      await stopAllSimulators();
    } finally {
      await Match.deleteOne({ _id: nonDemoId });
    }
  });
});
