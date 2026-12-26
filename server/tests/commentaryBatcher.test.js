const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { createCommentaryBatcher } = require('../services/commentaryBatcher');

function makeBall(sequenceNumber, overrides = {}) {
  return {
    matchId: 'batch-test',
    cycle: 1,
    innings: 1,
    sequenceNumber,
    overNumber: 0,
    ballNumber: sequenceNumber,
    batter: 'Batter',
    bowler: 'Bowler',
    runs: 1,
    extras: 0,
    ...overrides,
  };
}

function resultsPromise(count) {
  const results = [];
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return {
    results,
    promise,
    onResult(result) {
      results.push(result);
      if (results.length === count) resolve(results);
    },
  };
}

describe('commentary batching', () => {
  it('batches persisted balls and maps reordered results to their sequence numbers', async () => {
    const observed = resultsPromise(3);
    let submittedBatch;
    const batcher = createCommentaryBatcher({
      windowMs: 1000,
      maxBatchSize: 3,
      generateBatch: async (balls) => {
        submittedBatch = balls;
        return balls.slice().reverse().map((ball) => ({
          sequenceNumber: ball.sequenceNumber,
          commentary: `Commentary for ${ball.sequenceNumber}`,
        }));
      },
      onResult: observed.onResult,
    });

    batcher.enqueue(makeBall(7));
    batcher.enqueue(makeBall(8));
    batcher.enqueue(makeBall(9));
    const results = await observed.promise;

    assert.deepEqual(submittedBatch.map((ball) => ball.sequenceNumber), [7, 8, 9]);
    assert.deepEqual(
      results.map((result) => [result.ball.sequenceNumber, result.commentary]),
      [
        [7, 'Commentary for 7'],
        [8, 'Commentary for 8'],
        [9, 'Commentary for 9'],
      ]
    );
    assert.ok(results.every((result) => !result.unavailable));
    batcher.close();
  });

  it('keeps different match/innings groups in separate Gemini batches', async () => {
    const observed = resultsPromise(2);
    const batches = [];
    const batcher = createCommentaryBatcher({
      windowMs: 1000,
      generateBatch: async (balls) => {
        batches.push(balls);
        return balls.map((ball) => ({
          sequenceNumber: ball.sequenceNumber,
          commentary: `Commentary ${ball.sequenceNumber}`,
        }));
      },
      onResult: observed.onResult,
    });

    batcher.enqueue(makeBall(1));
    batcher.enqueue(makeBall(2, { innings: 2 }));
    await observed.promise;

    assert.equal(batches.length, 2);
    assert.deepEqual(batches.map((batch) => batch.map((ball) => ball.innings)), [[1], [2]]);
    batcher.close();
  });

  it('reports each ball unavailable when the provider fails', async () => {
    const observed = resultsPromise(2);
    const errors = [];
    const batcher = createCommentaryBatcher({
      windowMs: 1000,
      maxBatchSize: 2,
      generateBatch: async () => {
        const error = new Error('Gemini request failed with HTTP 503.');
        error.category = 'provider_http_status';
        error.httpStatus = 503;
        throw error;
      },
      onResult: observed.onResult,
      onError: (error, batch) => errors.push({
        category: error.category,
        httpStatus: error.httpStatus,
        sequenceNumbers: batch.map((ball) => ball.sequenceNumber),
      }),
    });

    batcher.enqueue(makeBall(3));
    batcher.enqueue(makeBall(4));
    const results = await observed.promise;

    assert.deepEqual(results.map((result) => result.ball.sequenceNumber), [3, 4]);
    assert.ok(results.every((result) =>
      result.unavailable && result.reason === 'Commentary is temporarily unavailable.'
    ));
    assert.deepEqual(errors, [{
      category: 'provider_http_status',
      httpStatus: 503,
      sequenceNumbers: [3, 4],
    }]);
    batcher.close();
  });

  it('uses the default 8-second batch window', () => {
    let scheduledDelay;
    const batcher = createCommentaryBatcher({
      generateBatch: async () => [],
      onResult: () => {},
      setTimer: (_callback, delay) => {
        scheduledDelay = delay;
        return { unref() {} };
      },
      clearTimer: () => {},
    });

    batcher.enqueue(makeBall(12));
    assert.equal(scheduledDelay, 8000);
    batcher.close();
  });

  it('bounds unflushed commentary and reports overflow instead of retaining it', async () => {
    const observed = resultsPromise(2);
    const errors = [];
    const batcher = createCommentaryBatcher({
      windowMs: 1000,
      maxBatchSize: 4,
      maxPendingBalls: 1,
      generateBatch: async (balls) => balls.map((ball) => ({
        sequenceNumber: ball.sequenceNumber,
        commentary: 'A line based on the ball.',
      })),
      onResult: observed.onResult,
      onError: (error, batch) => errors.push({
        category: error.category,
        sequenceNumbers: batch.map((ball) => ball.sequenceNumber),
      }),
    });

    assert.equal(batcher.enqueue(makeBall(5)), true);
    assert.equal(batcher.enqueue(makeBall(6)), false);
    assert.equal(batcher.getState().pendingBalls, 1);
    batcher.flush();
    const results = await observed.promise;

    assert.equal(results.find((result) => result.ball.sequenceNumber === 6).unavailable, true);
    assert.equal(results.find((result) => result.ball.sequenceNumber === 5).unavailable, false);
    assert.deepEqual(errors, [{
      category: 'queue_overflow',
      sequenceNumbers: [6],
    }]);
    batcher.close();
  });

  it('reports buffered balls unavailable when closed before the batch flushes', () => {
    const results = [];
    let generated = false;
    const batcher = createCommentaryBatcher({
      generateBatch: async () => {
        generated = true;
        return [];
      },
      onResult: (result) => results.push(result),
    });

    batcher.enqueue(makeBall(10));
    batcher.enqueue(makeBall(11));
    batcher.close();

    assert.equal(generated, false);
    assert.deepEqual(results.map((result) => result.ball.sequenceNumber), [10, 11]);
    assert.ok(results.every((result) => result.unavailable));
    assert.equal(batcher.getState().pendingBalls, 0);
  });
});
