const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const WebSocket = require('ws');
const mongoose = require('mongoose');

const { app, ensureDemoMatch } = require('../server');
const { connectDB } = require('../config/db');
const { attachLiveWebSocketServer } = require('../ws/liveSocket');
const { hashPassword, signAuthToken } = require('../utils/auth');
const User = require('../models/User');
const Match = require('../models/Match');
const Ball = require('../models/Ball');
const ChatMessage = require('../models/ChatMessage');

const RUN_ID = Date.now();
const MATCH_ID = `phase5-match-${RUN_ID}`;
const EMPTY_MATCH_ID = `phase5-empty-match-${RUN_ID}`;
const FAN_EMAIL = `p5-fan-${RUN_ID}@test.krikbuzz.local`;
const MODERATION_FAN_EMAIL = `p5-mod-fan-${RUN_ID}@test.krikbuzz.local`;
const RATE_FAN_EMAIL = `p5-rate-fan-${RUN_ID}@test.krikbuzz.local`;
const ADMIN_EMAIL = `p5-admin-${RUN_ID}@test.krikbuzz.local`;

let httpServer;
let wss;
let baseUrl;
let wsBaseUrl;
let fanToken;
let moderationFanToken;
let rateFanToken;
let rateFanId;
let adminToken;
let originalFetch;
let originalGeminiApiKey;
let geminiResponder;
let geminiRequests;
let geminiHttpResponder;

async function apiRequest(method, routePath, { body, token } = {}) {
  const response = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, json: await response.json() };
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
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

describe('Phase 5 — Fan Chat and AI', () => {
  before(async () => {
    await connectDB();
    await ensureDemoMatch();
    originalFetch = globalThis.fetch;
    originalGeminiApiKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'unit-test-key';
    geminiRequests = [];
    geminiHttpResponder = null;
    geminiResponder = async (prompt, systemInstruction) => {
      if (systemInstruction.includes('Moderate a fan message')) {
        return JSON.stringify({ allowed: !prompt.toLowerCase().includes('abusive') });
      }
      return 'A grounded line from this delivery.';
    };
    globalThis.fetch = async (url, options) => {
      if (String(url).startsWith('https://generativelanguage.googleapis.com/')) {
        const requestBody = JSON.parse(options.body);
        const prompt = requestBody.contents[0].parts[0].text;
        const systemInstruction = requestBody.systemInstruction.parts[0].text;
        geminiRequests.push({ url: String(url), systemInstruction });
        if (geminiHttpResponder) {
          return geminiHttpResponder({ url, options, requestBody });
        }
        const text = await geminiResponder(prompt, systemInstruction);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text }] } }],
          }),
        };
      }
      return originalFetch(url, options);
    };

    const passwordHash = await hashPassword('Phase5Pass123!');
    const [fan, moderationFan, rateFan, admin] = await Promise.all([
      User.create({
        name: 'Phase 5 Fan',
        email: FAN_EMAIL,
        passwordHash,
        role: 'fan',
      }),
      User.create({
        name: 'Moderation Fan',
        email: MODERATION_FAN_EMAIL,
        passwordHash,
        role: 'fan',
      }),
      User.create({
        name: 'Rate Limit Fan',
        email: RATE_FAN_EMAIL,
        passwordHash,
        role: 'fan',
      }),
      User.create({
        name: 'Phase 5 Admin',
        email: ADMIN_EMAIL,
        passwordHash,
        role: 'admin',
      }),
    ]);
    fanToken = signAuthToken(fan);
    moderationFanToken = signAuthToken(moderationFan);
    rateFanToken = signAuthToken(rateFan);
    rateFanId = String(rateFan._id);
    adminToken = signAuthToken(admin);

    await Match.create({
      _id: MATCH_ID,
      name: 'Phase 5 Test Match',
      teams: { teamA: 'Falcons', teamB: 'Tigers' },
      status: 'live',
    });
    await Match.create({
      _id: EMPTY_MATCH_ID,
      name: 'Empty Phase 5 Test Match',
      teams: { teamA: 'Falcons', teamB: 'Tigers' },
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
    if (wss) {
      for (const client of wss.clients) client.terminate();
      await new Promise((resolve) => wss.close(resolve));
    }
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    await ChatMessage.deleteMany({ matchId: MATCH_ID });
    await Ball.deleteMany({ matchId: MATCH_ID });
    await Match.deleteOne({ _id: MATCH_ID });
    await Match.deleteOne({ _id: EMPTY_MATCH_ID });
    await User.deleteMany({
      email: {
        $in: [FAN_EMAIL, MODERATION_FAN_EMAIL, RATE_FAN_EMAIL, ADMIN_EMAIL],
      },
    });
    globalThis.fetch = originalFetch;
    if (originalGeminiApiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = originalGeminiApiKey;
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  it('requires authenticated fan access for chat', async () => {
    const unauthenticated = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
      body: { text: 'Hello fans' },
    });
    assert.equal(unauthenticated.status, 401);

    const adminAttempt = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
      token: adminToken,
      body: { text: 'Hello fans' },
    });
    assert.equal(adminAttempt.status, 403);
  });

  it('persists approved fan messages in MongoDB', async () => {
    const result = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
      token: fanToken,
      body: { text: 'Go Falcons!' },
    });
    assert.equal(result.status, 201);
    assert.equal(result.json.message.text, 'Go Falcons!');

    const saved = await ChatMessage.findById(result.json.message.id).lean();
    assert.equal(saved.matchId, MATCH_ID);
    assert.equal(String(saved.userId), result.json.message.userId);
    assert.equal(saved.text, 'Go Falcons!');
    assert.equal(saved.moderationStatus, 'approved');
  });

  it('limits each user to five chat messages per ten seconds', async () => {
    for (let i = 0; i < 5; i += 1) {
      const result = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
        token: rateFanToken,
        body: { text: `Rate test ${i}` },
      });
      assert.equal(result.status, 201);
    }

    const limited = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
      token: rateFanToken,
      body: { text: 'One too many' },
    });
    assert.equal(limited.status, 429);
    assert.equal(await ChatMessage.countDocuments({ userId: rateFanId }), 5);
  });

  it('uses Gemini moderation and rejects abusive messages with HTTP 422', async () => {
    const result = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
      token: moderationFanToken,
      body: { text: 'This is abusive content' },
    });
    assert.equal(result.status, 422);
    assert.equal(
      await ChatMessage.countDocuments({
        matchId: MATCH_ID,
        text: 'This is abusive content',
      }),
      0
    );
  });

  it('broadcasts persisted chat messages to fans subscribed to the match', async () => {
    const { ws, messages } = await connectWs(
      `${wsBaseUrl}?token=${fanToken}&matchId=${MATCH_ID}&since=0`
    );
    await waitFor(() => messages.some((message) => message.type === 'replay_complete'));

    const result = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
      token: fanToken,
      body: { text: 'Live from the stands' },
    });
    assert.equal(result.status, 201);
    await waitFor(() =>
      messages.some(
        (message) =>
          message.type === 'chat_message' &&
          message.id === result.json.message.id
      )
    );
    ws.close();
  });

  it('returns factual answers derived from stored ball and match records', async () => {
    await Ball.create([
      {
        matchId: MATCH_ID,
        innings: 1,
        cycle: 1,
        sequenceNumber: 1,
        overNumber: 0,
        ballNumber: 1,
        batter: 'A. Batter',
        bowler: 'B. Bowler',
        runs: 4,
      },
      {
        matchId: MATCH_ID,
        innings: 1,
        cycle: 1,
        sequenceNumber: 2,
        overNumber: 0,
        ballNumber: 2,
        batter: 'B. Batter',
        bowler: 'B. Bowler',
        runs: 6,
        wickets: 1,
        wicketType: 'bowled',
      },
    ]);
    await Match.updateOne(
      { _id: MATCH_ID },
      {
        $set: {
          currentScore: 10,
          wickets: 1,
          currentOver: 0.2,
          totalLegalBalls: 2,
          lastSequenceNumber: 2,
        },
      }
    );

    const topScorer = await apiRequest('POST', `/api/matches/${MATCH_ID}/ask`, {
      body: { question: 'Who is the top scorer?' },
    });
    assert.match(topScorer.json.answer, /B\. Batter.*6 batter runs/);

    const totalRuns = await apiRequest('POST', `/api/matches/${MATCH_ID}/ask`, {
      body: { question: 'What are the total runs?' },
    });
    assert.deepEqual(totalRuns.json, { answer: 'Total runs in this match cycle: 10.' });

    const currentScore = await apiRequest('POST', `/api/matches/${MATCH_ID}/ask`, {
      body: { question: 'What is the current score?' },
    });
    assert.deepEqual(currentScore.json, {
      answer: 'Current innings score: 10/1 in 0.2 overs.',
    });

    const wickets = await apiRequest('POST', `/api/matches/${MATCH_ID}/ask`, {
      body: { question: 'How many wickets?' },
    });
    assert.deepEqual(wickets.json, { answer: 'Current innings wickets: 1.' });
  });

  it('clearly refuses questions unsupported by stored match data', async () => {
    const result = await apiRequest('POST', `/api/matches/${MATCH_ID}/ask`, {
      body: { question: 'What will the weather be tomorrow?' },
    });
    assert.deepEqual(result.json, {
      answer: 'That information is not available from the stored match data.',
    });
  });

  it('handles empty match data without inventing statistics', async () => {
    const topScorer = await apiRequest('POST', `/api/matches/${EMPTY_MATCH_ID}/ask`, {
      body: { question: 'Who is the top scorer?' },
    });
    assert.deepEqual(topScorer.json, {
      answer: 'That information is not available from the stored match data.',
    });

    const totalRuns = await apiRequest('POST', `/api/matches/${EMPTY_MATCH_ID}/ask`, {
      body: { question: 'What are the total runs?' },
    });
    assert.deepEqual(totalRuns.json, {
      answer: 'Total runs in this match cycle: 0.',
    });

    const currentScore = await apiRequest('POST', `/api/matches/${EMPTY_MATCH_ID}/ask`, {
      body: { question: 'What is the current score?' },
    });
    assert.deepEqual(currentScore.json, {
      answer: 'Current innings score: 0/0 in 0 overs.',
    });
  });

  it('does not wait for AI commentary before persisting or broadcasting a ball', async () => {
    let releaseCommentary;
    let commentaryStarted = false;
    const regularResponder = geminiResponder;
    geminiResponder = (prompt, systemInstruction) => {
      if (systemInstruction.includes('Write exactly one concise cricket commentary line')) {
        commentaryStarted = true;
        return new Promise((resolve) => {
          releaseCommentary = resolve;
        });
      }
      return regularResponder(prompt, systemInstruction);
    };

    const { ws, messages } = await connectWs(
      `${wsBaseUrl}?token=${fanToken}&matchId=${MATCH_ID}&since=2`
    );
    await waitFor(() => messages.some((message) => message.type === 'replay_complete'));

    const result = await Promise.race([
      apiRequest('POST', `/api/matches/${MATCH_ID}/deliveries`, {
        token: adminToken,
        body: { batter: 'C. Batter', bowler: 'D. Bowler', runs: 4 },
      }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Delivery waited for AI commentary')), 1000)
      ),
    ]);
    assert.equal(result.status, 201);
    await waitFor(() => messages.some((message) => message.type === 'ball' && message.seq === 3));
    await waitFor(() => commentaryStarted);
    assert.equal(messages.some((message) => message.type === 'commentary'), false);

    releaseCommentary('C. Batter drives for four.');
    await waitFor(() =>
      messages.some(
        (message) =>
          message.type === 'commentary' &&
          message.sequenceNumber === 3 &&
          message.text === 'C. Batter drives for four.'
      )
    );
    geminiResponder = regularResponder;
    ws.close();
  });

  it('uses gemini-3.5-flash-lite for both moderation and commentary', () => {
    const expectedEndpoint =
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent';
    const moderationRequest = geminiRequests.find((request) =>
      request.systemInstruction.includes('Moderate a fan message')
    );
    const commentaryRequest = geminiRequests.find((request) =>
      request.systemInstruction.includes('Write exactly one concise cricket commentary line')
    );

    assert.equal(moderationRequest?.url, expectedEndpoint);
    assert.equal(commentaryRequest?.url, expectedEndpoint);
  });

  it('retries commentary after provider failures and reports unavailable output', async () => {
    let attempts = 0;
    geminiHttpResponder = async () => {
      attempts += 1;
      return {
        ok: false,
        status: 503,
        headers: { get: () => null },
      };
    };

    const { ws, messages } = await connectWs(
      `${wsBaseUrl}?token=${fanToken}&matchId=${MATCH_ID}&since=3`
    );
    try {
      await waitFor(() => messages.some((message) => message.type === 'replay_complete'));
      const result = await Promise.race([
        apiRequest('POST', `/api/matches/${MATCH_ID}/deliveries`, {
          token: adminToken,
          body: { batter: 'D. Batter', bowler: 'E. Bowler', runs: 1 },
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Delivery waited for Gemini retry')), 1000)
        ),
      ]);

      assert.equal(result.status, 201);
      await waitFor(() =>
        messages.some((message) => message.type === 'ball' && message.seq === 4)
      );
      await waitFor(() =>
        messages.some(
          (message) =>
            message.type === 'commentary_unavailable' &&
            message.sequenceNumber === 4
        )
      );
      assert.equal(attempts, 3);
      assert.equal(
        messages.some(
          (message) => message.type === 'commentary' && message.sequenceNumber === 4
        ),
        false
      );
    } finally {
      geminiHttpResponder = null;
      ws.close();
    }
  });

  it('fails closed when Gemini moderation cannot be configured', async () => {
    process.env.GEMINI_API_KEY = '';
    const result = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
      token: moderationFanToken,
      body: { text: 'This should not be accepted without moderation' },
    });
    assert.equal(result.status, 503);
    assert.match(result.json.message, /GEMINI_API_KEY/);
    process.env.GEMINI_API_KEY = 'unit-test-key';
  });

  it('fails closed on repeated moderation HTTP 429 without saving or broadcasting', async () => {
    let attempts = 0;
    geminiHttpResponder = async () => {
      attempts += 1;
      return {
        ok: false,
        status: 429,
        headers: { get: () => null },
      };
    };

    const { ws, messages } = await connectWs(
      `${wsBaseUrl}?token=${moderationFanToken}&matchId=${MATCH_ID}&since=4`
    );
    try {
      await waitFor(() => messages.some((message) => message.type === 'replay_complete'));
      const result = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
        token: moderationFanToken,
        body: { text: 'This must not pass without moderation' },
      });

      assert.equal(result.status, 503);
      assert.equal(attempts, 3);
      assert.equal(
        await ChatMessage.countDocuments({
          matchId: MATCH_ID,
          text: 'This must not pass without moderation',
        }),
        0
      );
      assert.equal(
        messages.some(
          (message) =>
            message.type === 'chat_message' &&
            message.text === 'This must not pass without moderation'
        ),
        false
      );
    } finally {
      geminiHttpResponder = null;
      ws.close();
    }
  });
});
