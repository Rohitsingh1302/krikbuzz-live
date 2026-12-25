const mongoose = require('mongoose');
const Match = require('../models/Match');
const Ball = require('../models/Ball');
const {
  computeDeliveryOutcome,
  formatOversNumber,
  buildScoreboard,
} = require('./scoring');

const MAX_WICKETS = 10;
const MAX_LEGAL_BALLS_T20 = 120; // 20 overs

// Per-match in-process async queue so concurrent writes for the same match serialize cleanly
const matchQueues = new Map();

function withMatchLock(matchId, task) {
  const prev = matchQueues.get(matchId) || Promise.resolve();
  const next = prev.then(task, task);

  // Clean up reference once settled if no newer task replaced it
  const cleanup = next.finally(() => {
    if (matchQueues.get(matchId) === cleanup) {
      matchQueues.delete(matchId);
    }
  });

  matchQueues.set(matchId, cleanup);
  return next;
}

// Registered listeners notified AFTER a delivery is committed to MongoDB
const deliveryListeners = new Set();

function onDelivery(listener) {
  deliveryListeners.add(listener);
  return () => deliveryListeners.delete(listener);
}

function emitDelivery(event) {
  for (const listener of deliveryListeners) {
    try {
      listener(event);
    } catch (err) {
      // A failed broadcast/listener must never corrupt persisted match state
      console.error('Delivery listener error:', err.message);
    }
  }
}

class MatchEngineError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'MatchEngineError';
    this.statusCode = statusCode;
  }
}

/**
 * Transitions a match to "live" status (unless already completed).
 */
async function startMatch(matchId) {
  return withMatchLock(matchId, async () => {
    const match = await Match.findById(matchId);
    if (!match) {
      throw new MatchEngineError(`Match "${matchId}" not found.`, 404);
    }
    if (match.status === 'completed') {
      throw new MatchEngineError(`Match "${matchId}" is already completed.`, 400);
    }

    if (match.status !== 'live') {
      match.status = 'live';
      await match.save();
    }

    return buildScoreboard(match);
  });
}

/**
 * Pauses a live match (sets status back to "upcoming" if currently "live").
 */
async function pauseMatch(matchId) {
  return withMatchLock(matchId, async () => {
    const match = await Match.findById(matchId);
    if (!match) {
      throw new MatchEngineError(`Match "${matchId}" not found.`, 404);
    }
    if (match.status === 'completed') {
      throw new MatchEngineError(`Match "${matchId}" is already completed.`, 400);
    }

    if (match.status === 'live') {
      match.status = 'upcoming';
      await match.save();
    }

    return buildScoreboard(match);
  });
}

/**
 * Records a single delivery atomically using a per-match lock and MongoDB transaction.
 * Persists Ball and updates Match before broadcasting to WebSocket listeners.
 */
async function recordDelivery(matchId, rawInput) {
  if (!matchId || typeof matchId !== 'string') {
    throw new MatchEngineError('Invalid matchId.', 400);
  }

  let outcome;
  try {
    outcome = computeDeliveryOutcome(rawInput);
  } catch (err) {
    throw new MatchEngineError(err.message, 400);
  }

  const result = await withMatchLock(matchId, async () => {
    const session = await mongoose.startSession();
    let committedBall = null;
    let committedMatch = null;

    try {
      await session.withTransaction(async () => {
        const match = await Match.findById(matchId).session(session);
        if (!match) {
          throw new MatchEngineError(`Match "${matchId}" not found.`, 404);
        }
        if (match.status !== 'live') {
          throw new MatchEngineError(
            `Match "${matchId}" is not live (status: ${match.status}).`,
            400
          );
        }
        if (match.wickets >= MAX_WICKETS || match.totalLegalBalls >= MAX_LEGAL_BALLS_T20) {
          throw new MatchEngineError(
            `Match "${matchId}" has already reached the end of innings.`,
            400
          );
        }

        const prevSeq = match.lastSequenceNumber;
        const nextSeq = prevSeq + 1;
        const prevLegalBalls = match.totalLegalBalls;

        const overNumber = Math.floor(prevLegalBalls / 6);
        const ballNumber = outcome.isLegalDelivery
          ? (prevLegalBalls % 6) + 1
          : prevLegalBalls % 6;

        const newLegalBalls = outcome.isLegalDelivery
          ? prevLegalBalls + 1
          : prevLegalBalls;
        const newOver = formatOversNumber(newLegalBalls);
        const newScore = match.currentScore + outcome.totalRuns;
        const newWickets = Math.min(MAX_WICKETS, match.wickets + outcome.wickets);
        const newStatus =
          newWickets >= MAX_WICKETS || newLegalBalls >= MAX_LEGAL_BALLS_T20
            ? 'completed'
            : 'live';

        const [createdBall] = await Ball.create(
          [
            {
              matchId,
              innings: match.currentInnings,
              sequenceNumber: nextSeq,
              overNumber,
              ballNumber,
              batter: outcome.batter,
              bowler: outcome.bowler,
              runs: outcome.runs,
              extras: outcome.extras,
              extraType: outcome.extraType,
              bowlerRuns: outcome.bowlerRuns,
              wickets: outcome.wickets,
              wicketType: outcome.wicketType,
              isLegalDelivery: outcome.isLegalDelivery,
            },
          ],
          { session }
        );

        const updatedMatch = await Match.findOneAndUpdate(
          { _id: matchId, lastSequenceNumber: prevSeq },
          {
            $set: {
              currentOver: newOver,
              currentScore: newScore,
              wickets: newWickets,
              totalLegalBalls: newLegalBalls,
              lastSequenceNumber: nextSeq,
              status: newStatus,
            },
          },
          { session, returnDocument: 'after' }
        );

        if (!updatedMatch) {
          throw new MatchEngineError(
            'Concurrent match state conflict detected. Please retry.',
            409
          );
        }

        committedBall = createdBall.toObject();
        committedMatch = updatedMatch;
      });
    } catch (err) {
      if (err && err.code === 11000) {
        throw new MatchEngineError(
          'Duplicate sequence number detected. Delivery rejected.',
          409
        );
      }
      throw err;
    } finally {
      await session.endSession();
    }

    return {
      ball: committedBall,
      scoreboard: buildScoreboard(committedMatch),
    };
  });

  // Broadcast ONLY after MongoDB transaction has committed successfully
  const event = {
    type: 'ball_live',
    matchId: result.ball.matchId,
    innings: result.ball.innings,
    sequenceNumber: result.ball.sequenceNumber,
    ball: result.ball,
    scoreboard: result.scoreboard,
  };
  emitDelivery(event);

  return result;
}

async function getMatchScoreboard(matchId) {
  const match = await Match.findById(matchId).lean();
  if (!match) {
    throw new MatchEngineError(`Match "${matchId}" not found.`, 404);
  }
  return buildScoreboard(match);
}

async function getDeliveriesSince(matchId, innings, lastSeq = 0) {
  const match = await Match.findById(matchId).lean();
  if (!match) {
    throw new MatchEngineError(`Match "${matchId}" not found.`, 404);
  }

  const balls = await Ball.find({
    matchId,
    innings,
    sequenceNumber: { $gt: lastSeq },
  })
    .sort({ sequenceNumber: 1 })
    .lean();

  return {
    balls,
    scoreboard: buildScoreboard(match),
  };
}

module.exports = {
  MatchEngineError,
  startMatch,
  pauseMatch,
  recordDelivery,
  getMatchScoreboard,
  getDeliveriesSince,
  onDelivery,
};
