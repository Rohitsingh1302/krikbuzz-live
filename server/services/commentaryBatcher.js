function createCommentaryBatcher({
  generateBatch,
  onResult,
  onError = () => {},
  windowMs = 8000,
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

  function createBatchError(message, category) {
    const error = new Error(message);
    error.category = category;
    return error;
  }

  function reportUnavailable(ball, error, notifyError = true) {
    try {
      onResult({
        ball,
        unavailable: true,
        reason: error?.category === 'quota_exhausted'
          || error?.category === 'quota_circuit_open'
          ? 'AI commentary is paused during the quota cooldown.'
          : 'Commentary is temporarily unavailable.',
      });
    } catch (callbackError) {
      onError(callbackError, [ball]);
    }
    if (error && notifyError) onError(error, [ball]);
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
          throw createBatchError(
            'Commentary batch did not return one result per ball.',
            'invalid_response'
          );
        }

        const bySequence = new Map();
        const expected = new Set(batch.map((ball) => ball.sequenceNumber));
        for (const result of results) {
          if (!result || !expected.has(result.sequenceNumber)
            || bySequence.has(result.sequenceNumber)) {
            throw createBatchError(
              'Commentary batch returned invalid sequence mappings.',
              'sequence_mismatch'
            );
          }
          if (typeof result.commentary !== 'string' || !result.commentary.trim()) {
            throw createBatchError(
              'Commentary batch returned an empty or invalid commentary line.',
              'invalid_response'
            );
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
            reportUnavailable(entry.ball)
          }
        }
      })
      .catch((error) => {
        onError(error, batch)
        for (const ball of batch) reportUnavailable(ball, error, false)
      })
  }

  function enqueue(ball) {
    if (closed) {
      reportUnavailable(
        ball,
        createBatchError('Commentary batcher is closed.', 'batcher_closed')
      );
      return false;
    }

    const group = `${ball.matchId}:${ball.cycle || 1}:${ball.innings}`;
    if (pendingBalls.length > 0 && group !== pendingGroup) flush();

    if (pendingBalls.length >= maxPendingBalls) {
      const error = createBatchError('Commentary queue is full.', 'queue_overflow');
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
