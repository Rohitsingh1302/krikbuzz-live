function createCommentaryBatcher({
  generateBatch,
  onResult,
  onError = () => {},
  windowMs = 5100,
  maxBatchSize = 4,
  maxPendingBalls = 32,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (typeof generateBatch !== 'function' || typeof onResult !== 'function') {
    throw new TypeError('generateBatch and onResult must be functions.');
  }

  let pendingBalls = [];
  let pendingGroup = null;
  let flushTimer = null;
  let closed = false;

  function reportUnavailable(ball, error) {
    try {
      onResult({
        ball,
        unavailable: true,
        reason: 'Commentary is temporarily unavailable.',
      });
    } catch (callbackError) {
      onError(callbackError, [ball]);
    }
    if (error) onError(error, [ball]);
  }

  function flush() {
    if (flushTimer) {
      clearTimer(flushTimer);
      flushTimer = null;
    }
    if (pendingBalls.length === 0) return;

    const batch = pendingBalls;
    pendingBalls = [];
    pendingGroup = null;

    Promise.resolve()
      .then(() => generateBatch(batch))
      .then((results) => {
        if (!Array.isArray(results) || results.length !== batch.length) {
          throw new Error('Commentary batch did not return one result per ball.');
        }

        const bySequence = new Map();
        const expected = new Set(batch.map((ball) => ball.sequenceNumber));
        for (const result of results) {
          if (!result || !expected.has(result.sequenceNumber)
            || bySequence.has(result.sequenceNumber)
            || typeof result.commentary !== 'string'
            || !result.commentary.trim()) {
            throw new Error('Commentary batch returned invalid sequence mappings.');
          }
          bySequence.set(result.sequenceNumber, result.commentary);
        }

        return batch.map((ball) => ({
          ball,
          commentary: bySequence.get(ball.sequenceNumber),
        }))
      })
      .then((entries) => {
        for (const entry of entries) {
          try {
            onResult({ ...entry, unavailable: false })
          } catch (error) {
            onError(error, [entry.ball])
          }
        }
      })
      .catch((error) => {
        onError(error, batch)
        for (const ball of batch) reportUnavailable(ball)
      })
  }

  function enqueue(ball) {
    if (closed) {
      reportUnavailable(ball, new Error('Commentary batcher is closed.'));
      return false;
    }

    const group = `${ball.matchId}:${ball.cycle || 1}:${ball.innings}`;
    if (pendingBalls.length > 0 && group !== pendingGroup) flush();

    if (pendingBalls.length >= maxPendingBalls) {
      const error = new Error('Commentary queue is full.');
      reportUnavailable(ball, error);
      return false;
    }

    pendingGroup = group;
    pendingBalls.push(ball);
    if (pendingBalls.length >= maxBatchSize) {
      flush();
    } else if (!flushTimer) {
      flushTimer = setTimer(flush, windowMs);
      if (typeof flushTimer.unref === 'function') flushTimer.unref();
    }
    return true;
  }

  function close() {
    if (closed) return;
    closed = true;
    if (flushTimer) {
      clearTimer(flushTimer);
      flushTimer = null;
    }
    for (const ball of pendingBalls) {
      reportUnavailable(ball);
    }
    pendingBalls = [];
    pendingGroup = null;
  }

  return {
    enqueue,
    flush,
    close,
    getState() {
      return {
        pendingBalls: pendingBalls.length,
        closed,
      };
    },
  };
}

module.exports = { createCommentaryBatcher };
