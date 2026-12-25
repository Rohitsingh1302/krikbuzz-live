const { after, before, describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { generateBallCommentary } = require('../services/gemini');

const BALL = {
  overNumber: 3,
  ballNumber: 2,
  batter: 'Test Batter',
  bowler: 'Test Bowler',
  runs: 4,
  extras: 0,
  extraType: 'none',
  wickets: 0,
  wicketType: 'none',
};

let originalFetch;
let originalApiKey;

function makeResponse(status, text = 'A batter hits a four.', retryAfter = null) {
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

  it('retries HTTP 429 and 503 responses with bounded backoff', async () => {
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts += 1;
      if (attempts === 1) return makeResponse(429, '', '0.01');
      if (attempts === 2) return makeResponse(503);
      return makeResponse(200);
    };

    const commentary = await generateBallCommentary(BALL);
    assert.equal(commentary, 'A batter hits a four.');
    assert.equal(attempts, 3);
  });

  it('retries network failures and eventually returns successful commentary', async () => {
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('simulated network failure');
      return makeResponse(200, 'A batter finds the boundary.');
    };

    assert.equal(
      await generateBallCommentary(BALL),
      'A batter finds the boundary.'
    );
    assert.equal(attempts, 2);
  });

  it('retries timed-out requests without exposing the underlying error', async () => {
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts += 1;
      if (attempts === 1) {
        const timeoutError = new Error('internal timeout details');
        timeoutError.name = 'TimeoutError';
        throw timeoutError;
      }
      return makeResponse(200, 'A batter defends the delivery.');
    };

    assert.equal(
      await generateBallCommentary(BALL),
      'A batter defends the delivery.'
    );
    assert.equal(attempts, 2);
  });

  it('stops after the configured retry limit when the provider keeps returning 503', async () => {
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts += 1;
      return makeResponse(503);
    };

    await assert.rejects(
      generateBallCommentary(BALL),
      (err) => err.message === 'Gemini request failed with HTTP 503.' && err.retryable
    );
    assert.equal(attempts, 3);
  });

  it('sends only allowlisted ball data for commentary generation', async () => {
    let requestUrl;
    let requestBody;
    globalThis.fetch = async (url, options) => {
      requestUrl = String(url);
      requestBody = JSON.parse(options.body);
      return makeResponse(200);
    };

    await generateBallCommentary({
      ...BALL,
      scoreboard: { currentScore: 999 },
      untrustedExtra: 'not ball data',
    });

    assert.match(requestUrl, /gemini-3\.5-flash-lite:generateContent$/);
    const prompt = requestBody.contents[0].parts[0].text;
    assert.match(prompt, /Test Batter/);
    assert.doesNotMatch(prompt, /scoreboard|999|untrustedExtra/);
  });

  it('bounds concurrent requests and rejects jobs beyond its finite queue', async () => {
    let active = 0;
    let maxActive = 0;
    globalThis.fetch = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return makeResponse(200);
    };

    const results = await Promise.allSettled(
      Array.from({ length: 40 }, () => generateBallCommentary(BALL))
    );
    const rejected = results.filter((result) => result.status === 'rejected');

    assert.equal(maxActive, 2);
    assert.equal(rejected.length, 6);
    assert.ok(rejected.every((result) => result.reason.message === 'Gemini request queue is full.'));
    assert.equal(results.length - rejected.length, 34);
  });
});
