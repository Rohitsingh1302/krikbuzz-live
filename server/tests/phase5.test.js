const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const WebSocket = require('ws');
const mongoose = require('mongoose');

const { app, ensureDemoMatch } = require('../server');
const { connectDB } = require('../config/db');
const { attachLiveWebSocketServer } = require('../ws/liveSocket');
const { hashPassword, signAuthToken } = require('../utils/auth');
const { createGeminiScheduler, createGeminiService } = require('../services/gemini');
const gemini = require('../services/gemini');
const User = require('../models/User');
const Match = require('../models/Match');
const Ball = require('../models/Ball');
const ChatMessage = require('../models/ChatMessage');

const RUN_ID = Date.now();
const MATCH_ID = `phase5-match-${RUN_ID}`;
const EMPTY_MATCH_ID = `phase5-empty-match-${RUN_ID}`;
const OTHER_MATCH_ID = `phase5-other-match-${RUN_ID}`;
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
let adminToken;
let originalFetch;
let originalGeminiApiKey;
let geminiResponder;
let geminiRequests;
let geminiHttpResponder;
let originalGenerateBallCommentaries;
let testGeminiScheduler;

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

function makeCommentaryResponse(prompt, commentary) {
  const records = JSON.parse(prompt.slice('Ball records: '.length));
  return JSON.stringify({
    commentaries: records.map((record) => ({
      sequenceNumber: record.sequenceNumber,
      commentary,
    })),
  });
}

describe('Phase 5 — Fan Chat and AI', () => {
  before(async () => {
    await connectDB();
    await ensureDemoMatch();
    originalFetch = globalThis.fetch;
    originalGeminiApiKey = process.env.GEMINI_API_KEY;
    originalGenerateBallCommentaries = gemini.generateBallCommentaries;
    testGeminiScheduler = createGeminiScheduler({
      rateWindowMs: 60000,
      maxRequestsPerWindow: 1000,
      maxCommentaryRequestsPerWindow: 1000,
      maxConcurrent: 2,
      maxConcurrentCommentary: 1,
      maxQueuedRequests: 32,
      quotaCooldownMs: 10000,
    });
    const testGemini = createGeminiService(testGeminiScheduler.schedule);
    gemini.generateBallCommentaries = testGemini.generateBallCommentaries;
    process.env.GEMINI_API_KEY = 'unit-test-key';
    geminiRequests = [];
    geminiHttpResponder = null;
    geminiResponder = async (prompt, systemInstruction) => {
      if (systemInstruction.includes('Moderate a fan message')) {
        return JSON.stringify({ allowed: !prompt.toLowerCase().includes('abusive') });
      }
      return makeCommentaryResponse(prompt, 'A grounded line from this delivery.');
    };
    globalThis.fetch = async (url, options) => {
      if (String(url).startsWith('https://generativelanguage.googleapis.com/')) {
        const requestBody = JSON.parse(options.body);
        const prompt = requestBody.contents[0].parts[0].text;
        const systemInstruction = requestBody.systemInstruction.parts[0].text;
        geminiRequests.push({ url: String(url), systemInstruction, startedAt: Date.now() });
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
        name: 'Rohit',
        email: FAN_EMAIL,
        passwordHash,
        role: 'fan',
      }),
      User.create({
        name: 'Mohit',
        email: MODERATION_FAN_EMAIL,
        passwordHash,
        role: 'fan',
      }),
      User.create({
        name: 'Asha',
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
    await Match.create({
      _id: OTHER_MATCH_ID,
      name: 'Other Phase 5 Test Match',
      teams: { teamA: 'Owls', teamB: 'Lions' },
      status: 'live',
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
    await ChatMessage.deleteMany({ matchId: OTHER_MATCH_ID });
    await Match.deleteOne({ _id: OTHER_MATCH_ID });
    await User.deleteMany({
      email: {
        $in: [FAN_EMAIL, MODERATION_FAN_EMAIL, RATE_FAN_EMAIL, ADMIN_EMAIL],
      },
    });
    globalThis.fetch = originalFetch;
    gemini.generateBallCommentaries = originalGenerateBallCommentaries;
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

  it('restricts quota inspection and reset to admins', async () => {
    const anonymousStatus = await apiRequest('GET', '/api/admin/ai/commentary/quota');
    assert.equal(anonymousStatus.status, 401);

    const fanStatus = await apiRequest('GET', '/api/admin/ai/commentary/quota', {
      token: fanToken,
    });
    assert.equal(fanStatus.status, 403);

    const adminStatus = await apiRequest('GET', '/api/admin/ai/commentary/quota', {
      token: adminToken,
    });
    assert.equal(adminStatus.status, 200);
    assert.equal(adminStatus.json.circuit.open, false);
    assert.equal(Object.prototype.hasOwnProperty.call(adminStatus.json.circuit, 'apiKey'), false);

    const fanReset = await apiRequest('POST', '/api/admin/ai/commentary/quota/reset', {
      token: fanToken,
    });
    assert.equal(fanReset.status, 403);

    const adminReset = await apiRequest('POST', '/api/admin/ai/commentary/quota/reset', {
      token: adminToken,
    });
    assert.equal(adminReset.status, 200);
    assert.equal(adminReset.json.circuit.open, false);
  });

  it('persists fan messages without marking them as AI moderated', async () => {
    const result = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
      token: fanToken,
      body: { text: 'Go Falcons!', clientMessageId: 'rohit-persist-1' },
    });
    assert.equal(result.status, 201);
    assert.equal(result.json.message.text, 'Go Falcons!');
    assert.equal(result.json.message.userName, 'Rohit');
    assert.equal(result.json.message.matchId, MATCH_ID);
    assert.ok(result.json.message.id);
    assert.ok(result.json.message.createdAt);

    const saved = await ChatMessage.findById(result.json.message.id).lean();
    assert.equal(saved.matchId, MATCH_ID);
    assert.equal(String(saved.userId), result.json.message.userId);
    assert.equal(saved.text, 'Go Falcons!');
    assert.equal(saved.moderationStatus, undefined);
  });

  it('delivers Rohit’s persisted message to three connected fans in the same match', async () => {
    const clients = await Promise.all([
      connectWs(`${wsBaseUrl}?token=${fanToken}&matchId=${MATCH_ID}&since=0`),
      connectWs(`${wsBaseUrl}?token=${moderationFanToken}&matchId=${MATCH_ID}&since=0`),
      connectWs(`${wsBaseUrl}?token=${rateFanToken}&matchId=${MATCH_ID}&since=0`),
    ]);
    try {
      await Promise.all(clients.map(({ messages }) =>
        waitFor(() => messages.some((message) => message.type === 'replay_complete'))
      ));
      const startedAt = Date.now();
      const result = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
        token: fanToken,
        body: { text: 'Rohit says hello to the stands', clientMessageId: 'rohit-live-1' },
      });
      assert.equal(result.status, 201);
      await Promise.all(clients.map(({ messages }) =>
        waitFor(() => messages.some((message) =>
          message.type === 'chat_message' && message.id === result.json.message.id
        ))
      ));
      assert.ok(Date.now() - startedAt < 1000, 'Live chat delivery should be prompt.');
      for (const { messages } of clients) {
        const received = messages.filter((message) =>
          message.type === 'chat_message' && message.id === result.json.message.id
        );
        assert.equal(received.length, 1);
        assert.equal(received[0].userName, 'Rohit');
        assert.equal(received[0].text, 'Rohit says hello to the stands');
        assert.equal(received[0].matchId, MATCH_ID);
        assert.ok(received[0].createdAt);
      }
      assert.equal(
        await ChatMessage.countDocuments({ _id: result.json.message.id }),
        1
      );
    } finally {
      clients.forEach(({ ws }) => ws.close());
    }
  });

  it('does not leak a message across match rooms', async () => {
    const sameMatch = await connectWs(
      `${wsBaseUrl}?token=${moderationFanToken}&matchId=${MATCH_ID}&since=0`
    );
    const otherMatch = await connectWs(
      `${wsBaseUrl}?token=${rateFanToken}&matchId=${OTHER_MATCH_ID}&since=0`
    );
    try {
      await Promise.all([
        waitFor(() => sameMatch.messages.some((message) => message.type === 'replay_complete')),
        waitFor(() => otherMatch.messages.some((message) => message.type === 'replay_complete')),
      ]);
      const result = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
        token: fanToken,
        body: { text: 'Only this match room', clientMessageId: 'rohit-room-1' },
      });
      assert.equal(result.status, 201);
      await waitFor(() => sameMatch.messages.some((message) =>
        message.type === 'chat_message' && message.id === result.json.message.id
      ));
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(otherMatch.messages.some((message) =>
        message.type === 'chat_message' && message.id === result.json.message.id
      ), false);
    } finally {
      sameMatch.ws.close();
      otherMatch.ws.close();
    }
  });

  it('replays messages sent while a fan was disconnected', async () => {
    const initial = await connectWs(
      `${wsBaseUrl}?token=${fanToken}&matchId=${MATCH_ID}&since=0`
    );
    await waitFor(() => initial.messages.some((message) => message.type === 'replay_complete'));
    const existing = initial.messages
      .filter((message) => message.type === 'chat_message')
      .at(-1);
    assert.ok(existing);
    initial.ws.close();
    await new Promise((resolve) => initial.ws.once('close', resolve));

    const sentWhileOffline = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
      token: moderationFanToken,
      body: { text: 'A message while Rohit reconnects', clientMessageId: 'mohit-offline-1' },
    });
    const reconnected = await connectWs(
      `${wsBaseUrl}?token=${fanToken}&matchId=${MATCH_ID}&since=0`
      + `&chatSinceId=${existing.id}&chatSinceAt=${encodeURIComponent(existing.createdAt)}`
    );
    try {
      await waitFor(() => reconnected.messages.some((message) =>
        message.type === 'chat_message' && message.id === sentWhileOffline.json.message.id
      ));
      assert.ok(reconnected.messages.findIndex((message) =>
        message.type === 'chat_message' && message.id === sentWhileOffline.json.message.id
      ) < reconnected.messages.findIndex((message) => message.type === 'replay_complete'));
    } finally {
      reconnected.ws.close();
    }
  });

  it('makes retries idempotent and emits a saved message only once', async () => {
    const recipient = await connectWs(
      `${wsBaseUrl}?token=${moderationFanToken}&matchId=${MATCH_ID}&since=0`
    );
    const clientMessageId = 'rohit-idempotent-1';
    try {
      await waitFor(() => recipient.messages.some((message) => message.type === 'replay_complete'));
      const body = { text: 'Retry the same saved message', clientMessageId };
      const first = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
        token: fanToken,
        body,
      });
      const retry = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
        token: fanToken,
        body,
      });
      assert.equal(first.status, 201);
      assert.equal(retry.status, 201);
      assert.equal(retry.json.message.id, first.json.message.id);
      await waitFor(() => recipient.messages.some((message) =>
        message.type === 'chat_message' && message.id === first.json.message.id
      ));
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(recipient.messages.filter((message) =>
        message.type === 'chat_message' && message.id === first.json.message.id
      ).length, 1);
      assert.equal(
        await ChatMessage.countDocuments({ matchId: MATCH_ID, clientMessageId }),
        1
      );
    } finally {
      recipient.ws.close();
    }
  });

  it('allows sustained normal chat and rejects duplicate-message flooding', async () => {
    const continuousResults = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
          token: rateFanToken,
          body: { text: `Normal continuous message ${index}` },
        })
      )
    );
    assert.ok(continuousResults.every((result) => result.status === 201));

    const duplicateResults = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
          token: moderationFanToken,
          body: { text: 'Repeated automated flood' },
        })
      )
    );
    assert.equal(duplicateResults.filter((result) => result.status === 201).length, 4);
    assert.equal(duplicateResults.filter((result) => result.status === 429).length, 1);
  });

  it('delivers messages when Gemini returns HTTP 429 or is unavailable', async () => {
    const beforeRequests = geminiRequests.length;
    geminiHttpResponder = async () => ({
      ok: false,
      status: 429,
      headers: { get: () => null },
    });
    const rateLimited = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
      token: fanToken,
      body: { text: 'Chat continues during Gemini 429', clientMessageId: 'chat-gemini-429' },
    });
    assert.equal(rateLimited.status, 201);

    geminiHttpResponder = null;
    process.env.GEMINI_API_KEY = '';
    const unavailable = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
      token: moderationFanToken,
      body: { text: 'Chat continues without Gemini', clientMessageId: 'chat-gemini-offline' },
    });
    process.env.GEMINI_API_KEY = 'unit-test-key';
    assert.equal(unavailable.status, 201);
    assert.equal(geminiRequests.length, beforeRequests);
  });

  it('rejects invalid text and client id payloads', async () => {
    const invalidText = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
      token: fanToken,
      body: { text: 'bad\u0000payload' },
    });
    const invalidClientId = await apiRequest('POST', `/api/matches/${MATCH_ID}/chat`, {
      token: fanToken,
      body: { text: 'Valid text', clientMessageId: 'contains spaces' },
    });
    assert.equal(invalidText.status, 400);
    assert.equal(invalidClientId.status, 400);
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
      if (systemInstruction.includes('Write one concise factual cricket commentary line')) {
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
    await waitFor(() => commentaryStarted, 15000);
    assert.equal(messages.some((message) => message.type === 'commentary'), false);

    releaseCommentary(makeCommentaryResponse(
      'Ball records: [{"sequenceNumber":3}]',
      'C. Batter drives for four.'
    ));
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

  it('keeps Gemini use limited to ball commentary', () => {
    const expectedEndpoint =
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent';
    const commentaryRequest = geminiRequests.find((request) =>
      request.systemInstruction.includes('Write one concise factual cricket commentary line')
    );

    assert.equal(commentaryRequest?.url, expectedEndpoint);
    assert.equal(geminiRequests.some((request) =>
      request.systemInstruction.includes('Moderate a fan message')
    ), false);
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
      await waitFor(
        () => messages.some(
          (message) =>
            message.type === 'commentary_unavailable' &&
            message.sequenceNumber === 4
        ),
        30000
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

  it('keeps persisted balls and WebSocket delivery working after a quota 429 opens the circuit', async () => {
    let attempts = 0;
    geminiHttpResponder = async () => {
      attempts += 1;
      return {
        ok: false,
        status: 429,
        headers: { get: () => null },
      };
    };

    const beforeMatch = await Match.findById(MATCH_ID).lean();
    const firstSequence = beforeMatch.lastSequenceNumber + 1;
    const { ws, messages } = await connectWs(
      `${wsBaseUrl}?token=${fanToken}&matchId=${MATCH_ID}&since=${beforeMatch.lastSequenceNumber}`
    );
    try {
      await waitFor(() => messages.some((message) => message.type === 'replay_complete'));
      const deliveries = await Promise.all(
        Array.from({ length: 4 }, (_, index) =>
          apiRequest('POST', `/api/matches/${MATCH_ID}/deliveries`, {
            token: adminToken,
            body: { batter: 'D. Batter', bowler: 'E. Bowler', runs: index + 1 },
          })
        )
      );
      assert.ok(deliveries.every((result) => result.status === 201));

      for (let offset = 0; offset < 4; offset += 1) {
        const sequenceNumber = firstSequence + offset;
        await waitFor(() => messages.some((message) =>
          message.type === 'ball' && message.sequenceNumber === sequenceNumber
        ));
        await waitFor(() => messages.some((message) =>
          message.type === 'commentary_unavailable'
          && message.sequenceNumber === sequenceNumber
        ));
      }
      assert.equal(attempts, 1);

      const fifthDelivery = await apiRequest('POST', `/api/matches/${MATCH_ID}/deliveries`, {
        token: adminToken,
        body: { batter: 'D. Batter', bowler: 'E. Bowler', runs: 1 },
      });
      assert.equal(fifthDelivery.status, 201);
      const fifthSequence = firstSequence + 4;
      await waitFor(() => messages.some((message) =>
        message.type === 'ball' && message.sequenceNumber === fifthSequence
      ));
      await waitFor(() => messages.some((message) =>
        message.type === 'commentary_unavailable'
        && message.sequenceNumber === fifthSequence
      ), 12000);
      assert.equal(attempts, 1);

      const savedBalls = await Ball.find({
        matchId: MATCH_ID,
        sequenceNumber: { $gte: firstSequence, $lte: fifthSequence },
      }).sort({ sequenceNumber: 1 }).lean();
      assert.equal(savedBalls.length, 5);
      assert.equal(savedBalls[4].sequenceNumber, fifthSequence);
      const currentMatch = await apiRequest('GET', `/api/matches/${MATCH_ID}`);
      assert.equal(currentMatch.json.scoreboard.lastSequenceNumber, fifthSequence);
      assert.equal(currentMatch.json.scoreboard.currentScore, beforeMatch.currentScore + 11);
    } finally {
      testGeminiScheduler.resetQuotaCircuit();
      geminiHttpResponder = null;
      ws.close();
    }
  });

});
