const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const WebSocket = require('ws');
const mongoose = require('mongoose');

const { app, ensureDemoMatch } = require('../server');
const { connectDB } = require('../config/db');
const { attachLiveWebSocketServer } = require('../ws/liveSocket');
const { recordDelivery, advanceDemoCycle } = require('../engine/matchEngine');
const { scoreOverPredictions } = require('../engine/predictions');
const { hashPassword, signAuthToken } = require('../utils/auth');
const User = require('../models/User');
const Match = require('../models/Match');
const Ball = require('../models/Ball');
const Prediction = require('../models/Prediction');

const RUN_ID = Date.now();
const PRED_MATCH_ID = `pred-match-${RUN_ID}`;
const FAN1_EMAIL = `p4-fan1-${RUN_ID}@test.krikbuzz.local`;
const FAN2_EMAIL = `p4-fan2-${RUN_ID}@test.krikbuzz.local`;
const FAN3_EMAIL = `p4-fan3-${RUN_ID}@test.krikbuzz.local`;
const ADMIN_EMAIL = `p4-admin-${RUN_ID}@test.krikbuzz.local`;

let httpServer;
let wss;
let baseUrl;
let wsBaseUrl;
let fan1Token;
let fan2Token;
let fan3Token;
let adminToken;
let fan1Id;
let fan2Id;
let fan3Id;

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

function waitFor(predicate, timeoutMs = 4000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeoutMs) {
        return reject(new Error('Timed out waiting for condition'));
      }
      setTimeout(tick, 20);
    };
    tick();
  });
}

describe('Phase 4 — Predictions & Leaderboard', () => {
  before(async () => {
    await connectDB();
    await Prediction.syncIndexes();
    await ensureDemoMatch();

    const passwordHash = await hashPassword('Phase4Pass123!');
    const [fan1, fan2, fan3, admin] = await Promise.all([
      User.create({ name: 'Alice Fan', email: FAN1_EMAIL, passwordHash, role: 'fan' }),
      User.create({ name: 'Bob Fan', email: FAN2_EMAIL, passwordHash, role: 'fan' }),
      User.create({ name: 'Charlie Fan', email: FAN3_EMAIL, passwordHash, role: 'fan' }),
      User.create({ name: 'Phase4 Admin', email: ADMIN_EMAIL, passwordHash, role: 'admin' }),
    ]);

    fan1Id = String(fan1._id);
    fan2Id = String(fan2._id);
    fan3Id = String(fan3._id);
    fan1Token = signAuthToken(fan1);
    fan2Token = signAuthToken(fan2);
    fan3Token = signAuthToken(fan3);
    adminToken = signAuthToken(admin);

    await Match.create({
      _id: PRED_MATCH_ID,
      name: 'Phase 4 Prediction Match',
      teams: { teamA: 'Strikers', teamB: 'Titans' },
      status: 'live',
      cycle: 1,
      currentInnings: 1,
    });

    httpServer = http.createServer(app);
    wss = attachLiveWebSocketServer(httpServer);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address();
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}/ws`;
  });

  after(async () => {
    if (wss) {
      for (const client of wss.clients) client.terminate();
      await new Promise((resolve) => wss.close(resolve));
    }
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    await Prediction.deleteMany({ matchId: PRED_MATCH_ID });
    await Ball.deleteMany({ matchId: PRED_MATCH_ID });
    await Match.deleteOne({ _id: PRED_MATCH_ID });
    await User.deleteMany({
      email: { $in: [FAN1_EMAIL, FAN2_EMAIL, FAN3_EMAIL, ADMIN_EMAIL] },
    });
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  it('Auth & Validation: rejects unauthenticated (401), admin (403), invalid input (400), and missing match (404)', async () => {
    const unauth = await apiRequest('POST', `/api/matches/${PRED_MATCH_ID}/predictions`, {
      body: { innings: 1, over: 0, bucket: '6-10' },
    });
    assert.equal(unauth.status, 401);

    const adminAttempt = await apiRequest('POST', `/api/matches/${PRED_MATCH_ID}/predictions`, {
      token: adminToken,
      body: { innings: 1, over: 0, bucket: '6-10' },
    });
    assert.equal(adminAttempt.status, 403);

    const badBucket = await apiRequest('POST', `/api/matches/${PRED_MATCH_ID}/predictions`, {
      token: fan1Token,
      body: { innings: 1, over: 0, bucket: '100+' },
    });
    assert.equal(badBucket.status, 400);

    const badOver = await apiRequest('POST', `/api/matches/${PRED_MATCH_ID}/predictions`, {
      token: fan1Token,
      body: { innings: 1, over: -1, bucket: '0-5' },
    });
    assert.equal(badOver.status, 400);

    const badInnings = await apiRequest('POST', `/api/matches/${PRED_MATCH_ID}/predictions`, {
      token: fan1Token,
      body: { innings: 3, over: 0, bucket: '0-5' },
    });
    assert.equal(badInnings.status, 400);

    const missingMatch = await apiRequest('POST', '/api/matches/does-not-exist/predictions', {
      token: fan1Token,
      body: { innings: 1, over: 0, bucket: '0-5' },
    });
    assert.equal(missingMatch.status, 404);
  });

  it('Locking & Extras: wides/no-balls do not lock over 0; first legal ball locks over 0; duplicates return 409', async () => {
    // Bowl 1 wide and 1 no-ball (totalLegalBalls remains 0, team runs = 2)
    await recordDelivery(PRED_MATCH_ID, {
      batter: 'Batter1',
      bowler: 'Bowler1',
      extraType: 'wide',
      extras: 1,
    });
    await recordDelivery(PRED_MATCH_ID, {
      batter: 'Batter1',
      bowler: 'Bowler1',
      extraType: 'noball',
      runs: 0,
      extras: 1,
    });

    // Fan 1 predicts Over 0 -> must still succeed (201) because 0 legal balls bowled
    const fan1Pred = await apiRequest('POST', `/api/matches/${PRED_MATCH_ID}/predictions`, {
      token: fan1Token,
      body: { innings: 1, over: 0, bucket: '6-10' },
    });
    assert.equal(fan1Pred.status, 201);
    assert.equal(fan1Pred.json.prediction.bucket, '6-10');

    // Fan 1 duplicate prediction for Over 0 -> 409
    const dup = await apiRequest('POST', `/api/matches/${PRED_MATCH_ID}/predictions`, {
      token: fan1Token,
      body: { innings: 1, over: 0, bucket: '0-5' },
    });
    assert.equal(dup.status, 409);

    // Fan 2 & Fan 3 also predict Over 0 before first legal ball
    const fan2Pred = await apiRequest('POST', `/api/matches/${PRED_MATCH_ID}/predictions`, {
      token: fan2Token,
      body: { innings: 1, over: 0, bucket: '0-5' },
    });
    assert.equal(fan2Pred.status, 201);

    // Record first legal delivery of Over 0 -> locks Over 0
    await recordDelivery(PRED_MATCH_ID, {
      batter: 'Batter1',
      bowler: 'Bowler1',
      runs: 1,
    });

    // Fan 3 tries to predict Over 0 AFTER first legal delivery -> 409 locked
    const locked = await apiRequest('POST', `/api/matches/${PRED_MATCH_ID}/predictions`, {
      token: fan3Token,
      body: { innings: 1, over: 0, bucket: '11+' },
    });
    assert.equal(locked.status, 409);

    // Fan 3 CAN still predict Over 1 (which hasn't begun yet)
    const futureOver = await apiRequest('POST', `/api/matches/${PRED_MATCH_ID}/predictions`, {
      token: fan3Token,
      body: { innings: 1, over: 1, bucket: '11+' },
    });
    assert.equal(futureOver.status, 201);
  });

  it('Scoring, Exact-Once, Leaderboard & WebSocket: extras included in over runs, 10/3/0 points, WS leaderboard_update', async () => {
    // Connect WebSocket client to receive ball + leaderboard_update
    const { ws, messages } = await connectWs(
      `${wsBaseUrl}?token=${fan1Token}&matchId=${PRED_MATCH_ID}&since=0`
    );
    await waitFor(() => messages.some((m) => m.type === 'replay_complete'));

    // Over 0 currently has: wide(1) + noball(1) + legal1(1) = 3 runs, 1 legal ball.
    // Record legal balls 2..6 totaling 4 more runs -> Over 0 total = 7 runs -> bucket "6-10"
    await recordDelivery(PRED_MATCH_ID, { batter: 'Batter1', bowler: 'Bowler1', runs: 1 }); // legal 2 (total 4)
    await recordDelivery(PRED_MATCH_ID, { batter: 'Batter1', bowler: 'Bowler1', runs: 0 }); // legal 3 (total 4)
    await recordDelivery(PRED_MATCH_ID, { batter: 'Batter1', bowler: 'Bowler1', runs: 2 }); // legal 4 (total 6)
    await recordDelivery(PRED_MATCH_ID, {
      batter: 'Batter1',
      bowler: 'Bowler1',
      extraType: 'bye',
      extras: 1,
    }); // legal 5 (total 7)
    await recordDelivery(PRED_MATCH_ID, { batter: 'Batter1', bowler: 'Bowler1', runs: 0 }); // legal 6 -> Over 0 complete!

    await waitFor(() => messages.some((m) => m.type === 'leaderboard_update'));

    const lbEvent = messages.find((m) => m.type === 'leaderboard_update');
    assert.equal(lbEvent.matchId, PRED_MATCH_ID);
    assert.equal(lbEvent.over, 0);
    assert.equal(lbEvent.actualRuns, 7);
    assert.equal(lbEvent.actualBucket, '6-10');

    // Verify ball events still have type: "ball" and seq
    assert.ok(messages.some((m) => m.type === 'ball' && m.seq === 8));
    ws.close();

    // Verify Fan 1 got 10 pts (exact: 6-10), Fan 2 got 3 pts (adjacent: 0-5)
    const fan1Me = await apiRequest('GET', `/api/matches/${PRED_MATCH_ID}/predictions/me`, {
      token: fan1Token,
    });
    assert.equal(fan1Me.status, 200);
    assert.equal(fan1Me.json.predictions[0].points, 10);
    assert.equal(fan1Me.json.predictions[0].actualBucket, '6-10');
    assert.equal(fan1Me.json.predictions[0].actualRuns, 7);

    // Re-running scoreOverPredictions must NOT double-score
    const rescore = await scoreOverPredictions({
      matchId: PRED_MATCH_ID,
      cycle: 1,
      innings: 1,
      over: 0,
    });
    assert.equal(rescore.scoredCount, 0);

    // Complete Over 1 with 12 runs (actualBucket "11+"): Fan 3 predicted "11+" -> 10 pts
    for (let i = 0; i < 6; i += 1) {
      await recordDelivery(PRED_MATCH_ID, {
        batter: 'Batter1',
        bowler: 'Bowler2',
        runs: 2,
      });
    }

    // Fan 1 & Fan 2 also predict Over 2 (non-adjacent test: actual runs = 0 -> "0-5")
    // Fan 1 predicts "11+" -> 0 pts, Fan 2 predicts "0-5" -> 10 pts
    await apiRequest('POST', `/api/matches/${PRED_MATCH_ID}/predictions`, {
      token: fan1Token,
      body: { innings: 1, over: 2, bucket: '11+' },
    });
    await apiRequest('POST', `/api/matches/${PRED_MATCH_ID}/predictions`, {
      token: fan2Token,
      body: { innings: 1, over: 2, bucket: '0-5' },
    });

    for (let i = 0; i < 6; i += 1) {
      await recordDelivery(PRED_MATCH_ID, {
        batter: 'Batter1',
        bowler: 'Bowler1',
        runs: 0,
      });
    }

    // Leaderboard check:
    // Fan 2 (Bob): 3 + 10 = 13 pts, 2 predictions, 1 exact
    // Fan 1 (Alice): 10 + 0 = 10 pts, 2 predictions, 1 exact
    // Fan 3 (Charlie): 10 pts, 1 prediction, 1 exact -> tie with Alice on points & exact -> Alice before Charlie alphabetically
    const lbRes = await apiRequest('GET', `/api/matches/${PRED_MATCH_ID}/leaderboard`);
    assert.equal(lbRes.status, 200);
    const lb = lbRes.json.leaderboard;
    assert.equal(lb.length, 3);

    assert.equal(lb[0].userId, fan2Id);
    assert.equal(lb[0].name, 'Bob Fan');
    assert.equal(lb[0].totalPoints, 13);
    assert.equal(lb[0].predictionsCount, 2);
    assert.equal(lb[0].exactPredictions, 1);

    assert.equal(lb[1].userId, fan1Id);
    assert.equal(lb[1].totalPoints, 10);
    assert.equal(lb[1].exactPredictions, 1);

    assert.equal(lb[2].userId, fan3Id);
    assert.equal(lb[2].totalPoints, 10);
    assert.equal(lb[2].exactPredictions, 1);

    // Ensure no private fields (email, passwordHash, role) leak
    for (const row of lb) {
      assert.equal(row.email, undefined);
      assert.equal(row.passwordHash, undefined);
      assert.equal(row.role, undefined);
    }
  });

  it('Cycle isolation: Cycle 2 predictions do not collide with Cycle 1 and are scored strictly from Cycle 2 balls', async () => {
    // Advance match from Innings 1 -> Innings 2, then Innings 2 -> Cycle 2 Innings 1
    await advanceDemoCycle(PRED_MATCH_ID);
    await advanceDemoCycle(PRED_MATCH_ID);

    const matchAfterRoll = await Match.findById(PRED_MATCH_ID).lean();
    assert.equal(matchAfterRoll.cycle, 2);
    assert.equal(matchAfterRoll.currentInnings, 1);
    assert.equal(matchAfterRoll.totalLegalBalls, 0);

    // Fan 1 already predicted (innings: 1, over: 0) in Cycle 1.
    // Must be allowed to predict (innings: 1, over: 0) in Cycle 2!
    const cycle2Pred = await apiRequest('POST', `/api/matches/${PRED_MATCH_ID}/predictions`, {
      token: fan1Token,
      body: { innings: 1, over: 0, bucket: '0-5' },
    });
    assert.equal(cycle2Pred.status, 201);
    assert.equal(cycle2Pred.json.prediction.cycle, 2);

    // Bowl Cycle 2 Over 0 with 0 runs ("0-5"), even though Cycle 1 Over 0 had 7 runs ("6-10")
    for (let i = 0; i < 6; i += 1) {
      await recordDelivery(PRED_MATCH_ID, {
        batter: 'BatterC2',
        bowler: 'BowlerC2',
        runs: 0,
      });
    }

    const fan1Preds = await Prediction.find({ matchId: PRED_MATCH_ID, userId: fan1Id })
      .sort({ cycle: 1, over: 1 })
      .lean();
    const c1Over0 = fan1Preds.find((p) => p.cycle === 1 && p.over === 0);
    const c2Over0 = fan1Preds.find((p) => p.cycle === 2 && p.over === 0);

    assert.equal(c1Over0.actualBucket, '6-10');
    assert.equal(c1Over0.points, 10);

    assert.equal(c2Over0.actualBucket, '0-5');
    assert.equal(c2Over0.actualRuns, 0);
    assert.equal(c2Over0.points, 10);
  });
});
