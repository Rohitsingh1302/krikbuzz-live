const { after, before, describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  createGeminiScheduler,
  createGeminiService,
  moderateChatMessage,
  generateBallCommentary,
} = require('../services/gemini');

const BALL = {
  matchId: 'test-match',
  sequenceNumber: 14,
  innings: 1,
  overNumber: 3,
  ballNumber: 2,
  batter: 'Test Batter',
  bowler: 'Test Bowler',
  runs: 4,
  extras: 0,
  extraType: 'none',
  wickets: 0,
  wicketType: 'none',
  isLegalDelivery: true,
};

let originalFetch;
let originalApiKey;

function makeResponse(status, text, retryAfter = null) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return name.toLowerCase() === 'retry-after' ? retryAfter : null;
      },
    },
    json: async () => ({
      candidates: [{ content: { parts: [{ text }] } }],
    }),
  };
}

function commentaryJson(sequenceNumber, commentary = 'A batter hits a four.') {
  return JSON.stringify({
    commentaries: [{ sequenceNumber, commentary }],
  });
}

function createFastService(options = {}) {
  const scheduler = createGeminiScheduler({
    rateWindowMs: 60000,
    maxRequestsPerWindow: 1000,
    maxCommentaryRequestsPerWindow: 1000,
    maxConcurrent: 2,
    maxQueuedRequests: 32,
    ...options,
  });
  return {
    scheduler,
    service: createGeminiService(scheduler.schedule),
  };
}

describe('Gemini request reliability', () => {
  before(() => {
    originalFetch = globalThis.fetch;
    originalApiKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'unit-test-key';
  });

  after(() => {
    globalThis.fetch = originalFetch;
    if (originalApiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = originalApiKey;
    }
  });

  it('retries transient HTTP 502 and 503 responses with bounded backoff', async () => {
    const { service } = createFastService();
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts += 1;
      if (attempts === 1) return makeResponse(503, '');
      if (attempts === 2) return makeResponse(502, '');
      return makeResponse(200, commentaryJson(BALL.sequenceNumber));
    };

    const commentary = await service.generateBallCommentary(BALL);
    assert.equal(commentary, 'A batter hits a four.');
    assert.equal(attempts, 3);
  });

  it('opens the project Gemini circuit on HTTP 429 without retrying or submitting queued work', async () => {
    const circuitEvents = [];
    const { service, scheduler } = createFastService({
      quotaCooldownMs: 60000,
      onQuotaCircuitEvent: (event) => circuitEvents.push(event),
    });
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts += 1;
      return makeResponse(429, '');
    };

    await assert.rejects(
      service.generateBallCommentary(BALL),
      (error) => error.category === 'quota_exhausted' && error.httpStatus === 429
    );
    assert.equal(attempts, 1);
    const circuitState = scheduler.getQuotaCircuitState();
    assert.equal(circuitState.open, true);
    assert.equal(circuitState.reason, 'provider_http_429');
    assert.equal(circuitState.cooldownMs, 60000);
    assert.ok(circuitState.remainingMs > 0 && circuitState.remainingMs <= 60000);

    await assert.rejects(
      service.generateBallCommentary({ ...BALL, sequenceNumber: 15 }),
      (error) => error.category === 'quota_circuit_open'
    );
    let moderationRequestStarted = false;
    await assert.rejects(
      scheduler.schedule(() => {
        moderationRequestStarted = true;
      }, { priority: 'moderation' }),
      (error) => error.category === 'quota_circuit_open'
    );
    assert.equal(moderationRequestStarted, false);
    assert.equal(attempts, 1);
    assert.equal(circuitEvents[0].reason, 'provider_http_429');
    assert.equal(circuitEvents[0].httpStatus, 429);
  });

  it('recovers after cooldown and supports an explicit circuit reset', async () => {
    let clock = 0;
    let returnQuotaError = true;
    let attempts = 0;
    const circuitEvents = [];
    const scheduler = createGeminiScheduler({
      quotaCooldownMs: 1000,
      onQuotaCircuitEvent: (event) => circuitEvents.push(event),
      now: () => clock,
      setTimer: (callback, delay) => ({
        callback,
        delay,
        unref() {},
      }),
      clearTimer: () => {},
    });
    const service = createGeminiService(scheduler.schedule);
    globalThis.fetch = async () => {
      attempts += 1;
      return returnQuotaError
        ? makeResponse(429, '')
        : makeResponse(200, commentaryJson(BALL.sequenceNumber));
    };

    await assert.rejects(
      service.generateBallCommentary(BALL),
      (error) => error.category === 'quota_exhausted'
    );
    await assert.rejects(
      service.generateBallCommentary(BALL),
      (error) => error.category === 'quota_circuit_open'
    );
    assert.equal(attempts, 1);

    clock += 1000;
    assert.equal(scheduler.getQuotaCircuitState().open, false);
    returnQuotaError = false;
    assert.equal(await service.generateBallCommentary(BALL), 'A batter hits a four.');
    assert.equal(attempts, 2);

    returnQuotaError = true;
    await assert.rejects(
      service.generateBallCommentary(BALL),
      (error) => error.category === 'quota_exhausted'
    );
    assert.equal(scheduler.getQuotaCircuitState().open, true);

    returnQuotaError = false;
    assert.equal(scheduler.resetQuotaCircuit().open, false);
    assert.equal(await service.generateBallCommentary(BALL), 'A batter hits a four.');
    assert.equal(attempts, 4);
    assert.deepEqual(
      circuitEvents.filter((event) => event.state === 'closed').map((event) => event.reason),
      ['cooldown_elapsed', 'manual_reset']
    );
  });

  it('retries network failures and eventually returns successful commentary', async () => {
    const { service } = createFastService();
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('simulated network failure');
      return makeResponse(200, commentaryJson(BALL.sequenceNumber, 'A batter finds the boundary.'));
    };

    assert.equal(
      await service.generateBallCommentary(BALL),
      'A batter finds the boundary.'
    );
    assert.equal(attempts, 2);
  });

  it('retries timed-out requests without exposing the underlying error', async () => {
    const { service } = createFastService();
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts += 1;
      if (attempts === 1) {
        const timeoutError = new Error('internal timeout details');
        timeoutError.name = 'TimeoutError';
        throw timeoutError;
      }
      return makeResponse(200, commentaryJson(BALL.sequenceNumber, 'A batter defends the delivery.'));
    };

    assert.equal(
      await service.generateBallCommentary(BALL),
      'A batter defends the delivery.'
    );
    assert.equal(attempts, 2);
  });

  it('classifies an exhausted provider timeout', async () => {
    const { service } = createFastService();
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts += 1;
      const timeoutError = new Error('simulated timeout');
      timeoutError.name = 'TimeoutError';
      throw timeoutError;
    };

    await assert.rejects(
      service.generateBallCommentary(BALL),
      (error) => error.category === 'timeout' && error.causeName === 'TimeoutError'
    );
    assert.equal(attempts, 3);
  });

  it('classifies malformed provider output as invalid response', async () => {
    const { service } = createFastService();
    globalThis.fetch = async () => makeResponse(200, 'not json');

    await assert.rejects(
      service.generateBallCommentary(BALL),
      (error) => error.category === 'invalid_response'
        && /invalid response/.test(error.message)
    );
  });

  it('stops after the configured retry limit when the provider keeps returning 503', async () => {
    const { service } = createFastService();
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts += 1;
      return makeResponse(503, '');
    };

    await assert.rejects(
      service.generateBallCommentary(BALL),
      (err) => err.message === 'Gemini request failed with HTTP 503.'
        && err.retryable
        && err.category === 'provider_http_status'
        && err.httpStatus === 503
    );
    assert.equal(attempts, 3);
  });

  it('sends only allowlisted ball data and requires sequence-matched lines', async () => {
    const { service } = createFastService();
    let requestUrl;
    let requestBody;
    globalThis.fetch = async (url, options) => {
      requestUrl = String(url);
      requestBody = JSON.parse(options.body);
      return makeResponse(200, commentaryJson(BALL.sequenceNumber));
    };

    await service.generateBallCommentary({
      ...BALL,
      scoreboard: { currentScore: 999 },
      untrustedExtra: 'not ball data',
    });

    assert.match(requestUrl, /gemini-3\.5-flash-lite:generateContent$/);
    const prompt = requestBody.contents[0].parts[0].text;
    assert.match(prompt, /Test Batter/);
    assert.match(prompt, /sequenceNumber/);
    assert.doesNotMatch(prompt, /scoreboard|999|untrustedExtra/);

    globalThis.fetch = async () => makeResponse(200, commentaryJson(BALL.sequenceNumber + 1));
    await assert.rejects(
      service.generateBallCommentary(BALL),
      (err) => /invalid sequence mappings/.test(err.message)
        && err.category === 'sequence_mismatch'
    );
  });

  it('enforces a shared rolling RPM budget across moderation and commentary', async () => {
    const scheduler = createGeminiScheduler({
      rateWindowMs: 120,
      maxRequestsPerWindow: 2,
      maxCommentaryRequestsPerWindow: 1,
      maxConcurrent: 2,
      maxConcurrentCommentary: 1,
      maxQueuedRequests: 8,
    });
    const service = createGeminiService(scheduler.schedule);
    const startTimes = [];
    globalThis.fetch = async (_url, options) => {
      startTimes.push(Date.now());
      const request = JSON.parse(options.body);
      const instruction = request.systemInstruction.parts[0].text;
      if (instruction.includes('Moderate a fan message')) {
        return makeResponse(200, JSON.stringify({ allowed: true }));
      }
      const prompt = request.contents[0].parts[0].text;
      const records = JSON.parse(prompt.slice('Ball records: '.length));
      return makeResponse(200, JSON.stringify({
        commentaries: records.map((record) => ({
          sequenceNumber: record.sequenceNumber,
          commentary: `Ball ${record.sequenceNumber}.`,
        })),
      }));
    };

    await Promise.all([
      service.generateBallCommentary(BALL),
      service.moderateChatMessage('First fan message'),
      service.generateBallCommentary({ ...BALL, sequenceNumber: 15 }),
      service.moderateChatMessage('Second fan message'),
    ]);

    assert.equal(startTimes.length, 4);
    assert.ok(startTimes[2] - startTimes[0] >= 100);
    assert.ok(startTimes[3] - startTimes[1] >= 100);
    assert.equal(scheduler.getState().requestsInWindow, 2);
  });

  it('keeps the production rolling budget below 15 RPM and reserves commentary capacity', async () => {
    let clock = 0;
    let timers = [];
    const setTimer = (callback, delay) => {
      const timer = { callback, at: clock + delay, active: true, unref() {} };
      timers.push(timer);
      return timer;
    };
    const clearTimer = (timer) => {
      timer.active = false;
    };
    const advanceTo = async (target) => {
      while (true) {
        const nextTimer = timers
          .filter((timer) => timer.active)
          .sort((a, b) => a.at - b.at)[0];
        if (!nextTimer || nextTimer.at > target) break;
        clock = nextTimer.at;
        nextTimer.active = false;
        nextTimer.callback();
        await new Promise((resolve) => setImmediate(resolve));
      }
      clock = target;
    };
    const makeScheduler = () => createGeminiScheduler({
      now: () => clock,
      setTimer,
      clearTimer,
      moderationQueueTimeoutMs: 120000,
      commentaryQueueTimeoutMs: 120000,
    });

    const moderationStarts = [];
    const moderationScheduler = makeScheduler();
    const moderationJobs = Array.from({ length: 11 }, () =>
      moderationScheduler.schedule(() => moderationStarts.push(clock), {
        priority: 'moderation',
      })
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(moderationStarts.length, 10);
    await advanceTo(60000);
    await Promise.all(moderationJobs);
    assert.equal(moderationStarts[10], 60000);

    clock = 0;
    timers = [];
    const commentaryStarts = [];
    const commentaryScheduler = makeScheduler();
    const commentaryJobs = Array.from({ length: 9 }, () =>
      commentaryScheduler.schedule(() => commentaryStarts.push(clock), {
        priority: 'commentary',
      })
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(commentaryStarts.length, 8);
    await advanceTo(60000);
    await Promise.all(commentaryJobs);
    assert.equal(commentaryStarts[8], 60000);
  });

  it('counts each provider retry against the shared rolling RPM budget', async () => {
    const scheduler = createGeminiScheduler({
      rateWindowMs: 80,
      maxRequestsPerWindow: 1,
      maxCommentaryRequestsPerWindow: 1,
      maxConcurrent: 1,
      maxQueuedRequests: 2,
    });
    const service = createGeminiService(scheduler.schedule);
    const startTimes = [];
    let attempts = 0;
    globalThis.fetch = async () => {
      startTimes.push(Date.now());
      attempts += 1;
      return attempts === 1
        ? makeResponse(503, '', '0')
        : makeResponse(200, commentaryJson(BALL.sequenceNumber));
    };

    await service.generateBallCommentary(BALL);

    assert.equal(attempts, 2);
    assert.ok(startTimes[1] - startTimes[0] >= 60);
  });

  it('prioritizes moderation over queued commentary, including during active commentary', async () => {
    const scheduler = createGeminiScheduler({
      rateWindowMs: 60000,
      maxRequestsPerWindow: 100,
      maxCommentaryRequestsPerWindow: 100,
      maxConcurrent: 2,
      maxConcurrentCommentary: 1,
      maxQueuedRequests: 4,
    });
    const started = [];
    let releaseCommentary;
    const activeCommentary = scheduler.schedule(() => {
      started.push('active-commentary');
      return new Promise((resolve) => {
        releaseCommentary = resolve;
      });
    }, { priority: 'commentary' });

    await new Promise((resolve) => setImmediate(resolve));
    const queuedCommentary = scheduler.schedule(() => {
      started.push('queued-commentary');
    }, { priority: 'commentary' });
    const moderation = scheduler.schedule(() => {
      started.push('moderation');
    }, { priority: 'moderation' });

    await moderation;
    assert.deepEqual(started, ['active-commentary', 'moderation']);
    releaseCommentary();
    await Promise.all([activeCommentary, queuedCommentary]);
    assert.deepEqual(started, ['active-commentary', 'moderation', 'queued-commentary']);
  });

  it('starts simultaneous moderation requests from two fans without commentary occupancy', async () => {
    const { service, scheduler } = createFastService({ maxConcurrent: 2 });
    const startTimes = [];
    globalThis.fetch = async () => {
      startTimes.push(Date.now());
      await new Promise((resolve) => setTimeout(resolve, 5));
      return makeResponse(200, JSON.stringify({ allowed: true }));
    };

    const moderationResults = await Promise.all([
      service.moderateChatMessage('Fan one'),
      service.moderateChatMessage('Fan two'),
    ]);

    assert.deepEqual(moderationResults, [true, true]);
    assert.equal(startTimes.length, 2);
    assert.ok(Math.abs(startTimes[1] - startTimes[0]) < 50);
    assert.equal(scheduler.getState().requestsInWindow, 2);
  });

  it('starts moderation promptly while a commentary request is already in flight', async () => {
    const { service } = createFastService({ maxConcurrent: 2 });
    let releaseCommentary;
    let commentaryStartedAt;
    let moderationStartedAt;
    globalThis.fetch = async (_url, options) => {
      const request = JSON.parse(options.body);
      const instruction = request.systemInstruction.parts[0].text;
      if (instruction.includes('Moderate a fan message')) {
        moderationStartedAt = Date.now();
        return makeResponse(200, JSON.stringify({ allowed: true }));
      }
      commentaryStartedAt = Date.now();
      return new Promise((resolve) => {
        releaseCommentary = () => resolve(makeResponse(200, commentaryJson(BALL.sequenceNumber)));
      });
    };

    const commentary = service.generateBallCommentary(BALL);
    while (!releaseCommentary) await new Promise((resolve) => setImmediate(resolve));
    const moderation = await service.moderateChatMessage('A fan message');
    assert.equal(moderation, true);
    assert.ok(moderationStartedAt - commentaryStartedAt < 100);
    releaseCommentary();
    assert.equal(await commentary, 'A batter hits a four.');
  });

  it('bounds commentary queue expiry and fails closed on moderation queue expiry', async () => {
    const scheduler = createGeminiScheduler({
      rateWindowMs: 60000,
      maxRequestsPerWindow: 100,
      maxCommentaryRequestsPerWindow: 100,
      maxConcurrent: 1,
      maxConcurrentCommentary: 1,
      maxQueuedRequests: 2,
      moderationQueueTimeoutMs: 15,
      commentaryQueueTimeoutMs: 15,
    });
    let releaseActive;
    const active = scheduler.schedule(() => new Promise((resolve) => {
      releaseActive = resolve;
    }), { priority: 'commentary' });
    await new Promise((resolve) => setImmediate(resolve));

    const expiredCommentary = scheduler.schedule(() => {}, { priority: 'commentary' });
    await assert.rejects(
      expiredCommentary,
      (error) => /expired while waiting/.test(error.message)
        && error.category === 'queue_expiry'
    );
    const expiredModeration = scheduler.schedule(() => {}, { priority: 'moderation' });
    await assert.rejects(expiredModeration, /expired while waiting/);

    releaseActive();
    await active;
  });

  it('rejects queued calls that exceed their queue wait timeout', async () => {
    const scheduler = createGeminiScheduler({
      rateWindowMs: 60000,
      maxRequestsPerWindow: 100,
      maxCommentaryRequestsPerWindow: 100,
      maxConcurrent: 1,
      maxQueuedRequests: 2,
      commentaryQueueTimeoutMs: 15,
    });
    let releaseActive;
    const active = scheduler.schedule(() => new Promise((resolve) => {
      releaseActive = resolve;
    }));
    await new Promise((resolve) => setImmediate(resolve));
    const expired = scheduler.schedule(() => {});
    await assert.rejects(
      expired,
      (error) => /expired while waiting/.test(error.message)
        && error.category === 'queue_expiry'
    );
    releaseActive();
    await active;
  });

  it('bounds concurrent requests and rejects jobs beyond its finite queue', async () => {
    const { service } = createFastService({ maxQueuedRequests: 32 });
    let active = 0;
    let maxActive = 0;
    globalThis.fetch = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return makeResponse(200, commentaryJson(BALL.sequenceNumber));
    };

    const results = await Promise.allSettled(
      Array.from({ length: 40 }, () => service.generateBallCommentary(BALL))
    );
    const rejected = results.filter((result) => result.status === 'rejected');

    assert.equal(maxActive, 1);
    assert.equal(rejected.length, 7);
    assert.ok(rejected.every((result) =>
      result.reason.message === 'Gemini request queue is full.'
      && result.reason.category === 'queue_overflow'
    ));
    assert.equal(results.length - rejected.length, 33);
  });
});
