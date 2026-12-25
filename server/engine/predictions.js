const Match = require('../models/Match');
const Ball = require('../models/Ball');
const Prediction = require('../models/Prediction');
const { PREDICTION_BUCKETS } = require('../models/Prediction');

class PredictionError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'PredictionError';
    this.statusCode = statusCode;
  }
}

/**
 * Maps total runs scored in an over to one of the three prediction buckets.
 */
function getBucketForRuns(totalRuns) {
  if (totalRuns <= 5) return '0-5';
  if (totalRuns <= 10) return '6-10';
  return '11+';
}

/**
 * Awards 10 points for an exact bucket, 3 for an adjacent bucket, 0 otherwise.
 */
function calculatePredictionPoints(predictedBucket, actualBucket) {
  const predictedIdx = PREDICTION_BUCKETS.indexOf(predictedBucket);
  const actualIdx = PREDICTION_BUCKETS.indexOf(actualBucket);
  if (predictedIdx === -1 || actualIdx === -1) return 0;

  const distance = Math.abs(predictedIdx - actualIdx);
  if (distance === 0) return 10;
  if (distance === 1) return 3;
  return 0;
}

/**
 * Submits a fan prediction for a future or unstarted over.
 * Locks an over as soon as its first legal delivery is recorded (totalLegalBalls > over * 6).
 */
async function submitPrediction({ matchId, userId, innings, over, bucket }) {
  if (!Number.isInteger(innings) || (innings !== 1 && innings !== 2)) {
    throw new PredictionError('innings must be 1 or 2.', 400);
  }
  if (!Number.isInteger(over) || over < 0) {
    throw new PredictionError('over must be a non-negative integer.', 400);
  }
  if (typeof bucket !== 'string' || !PREDICTION_BUCKETS.includes(bucket.trim())) {
    throw new PredictionError(
      `bucket must be one of: ${PREDICTION_BUCKETS.join(', ')}.`,
      400
    );
  }

  const normalizedBucket = bucket.trim();
  const match = await Match.findById(matchId).lean();
  if (!match) {
    throw new PredictionError(`Match "${matchId}" not found.`, 404);
  }

  if (match.status === 'completed') {
    throw new PredictionError('Cannot submit predictions for a completed match.', 409);
  }

  if (innings < match.currentInnings) {
    throw new PredictionError('Target innings has already been completed.', 409);
  }

  // Lock once the first legal delivery of the target over has been recorded
  if (innings === match.currentInnings && match.totalLegalBalls > over * 6) {
    throw new PredictionError(
      `Predictions for over ${over} are locked because the over has already begun.`,
      409
    );
  }

  const cycle = match.cycle || 1;

  try {
    const created = await Prediction.create({
      matchId,
      userId,
      cycle,
      innings,
      over,
      predictedBucket: normalizedBucket,
    });

    return {
      id: String(created._id),
      matchId: created.matchId,
      userId: String(created.userId),
      cycle: created.cycle,
      innings: created.innings,
      over: created.over,
      bucket: created.predictedBucket,
      predictedBucket: created.predictedBucket,
      actualBucket: created.actualBucket,
      actualRuns: created.actualRuns,
      points: created.points,
      scored: created.scored,
      createdAt: created.createdAt,
    };
  } catch (err) {
    if (err && err.code === 11000) {
      throw new PredictionError(
        'You have already submitted a prediction for this over.',
        409
      );
    }
    throw err;
  }
}

/**
 * Scores all unscored predictions for a completed over using persisted Ball records.
 * Uses an atomic { _id, scored: false } filter so each prediction is scored at most once.
 */
async function scoreOverPredictions({ matchId, cycle, innings, over }) {
  const balls = await Ball.find({
    matchId,
    cycle,
    innings,
    overNumber: over,
  }).lean();

  const actualRuns = balls.reduce((sum, b) => sum + b.runs + b.extras, 0);
  const actualBucket = getBucketForRuns(actualRuns);

  const unscored = await Prediction.find({
    matchId,
    cycle,
    innings,
    over,
    scored: false,
  }).lean();

  let scoredCount = 0;
  for (const pred of unscored) {
    const points = calculatePredictionPoints(pred.predictedBucket, actualBucket);
    const updated = await Prediction.findOneAndUpdate(
      { _id: pred._id, scored: false },
      {
        $set: {
          actualBucket,
          actualRuns,
          points,
          scored: true,
          scoredAt: new Date(),
        },
      },
      { returnDocument: 'after' }
    );
    if (updated) {
      scoredCount += 1;
    }
  }

  return {
    scoredCount,
    actualRuns,
    actualBucket,
  };
}

async function getUserPredictions(matchId, userId) {
  const match = await Match.findById(matchId).lean();
  if (!match) {
    throw new PredictionError(`Match "${matchId}" not found.`, 404);
  }

  const predictions = await Prediction.find({ matchId, userId })
    .sort({ cycle: -1, innings: -1, over: -1, createdAt: -1 })
    .lean();

  return predictions.map((p) => ({
    id: String(p._id),
    matchId: p.matchId,
    userId: String(p.userId),
    cycle: p.cycle,
    innings: p.innings,
    over: p.over,
    bucket: p.predictedBucket,
    predictedBucket: p.predictedBucket,
    actualBucket: p.actualBucket,
    actualRuns: p.actualRuns,
    points: p.points,
    scored: p.scored,
    createdAt: p.createdAt,
  }));
}

/**
 * Computes the match leaderboard sorted by:
 * 1. Total points descending
 * 2. Exact predictions (10-pt hits) descending
 * 3. Deterministic tie-breaker (name ascending, then userId ascending)
 */
async function getMatchLeaderboard(matchId) {
  const match = await Match.findById(matchId).lean();
  if (!match) {
    throw new PredictionError(`Match "${matchId}" not found.`, 404);
  }

  const rows = await Prediction.aggregate([
    { $match: { matchId } },
    {
      $group: {
        _id: '$userId',
        totalPoints: { $sum: '$points' },
        predictionsCount: { $sum: 1 },
        exactPredictions: {
          $sum: { $cond: [{ $eq: ['$points', 10] }, 1, 0] },
        },
      },
    },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        as: 'user',
      },
    },
    {
      $unwind: {
        path: '$user',
        preserveNullAndEmptyArrays: false,
      },
    },
    {
      $project: {
        _id: 0,
        userId: { $toString: '$_id' },
        name: '$user.name',
        totalPoints: 1,
        predictionsCount: 1,
        exactPredictions: 1,
      },
    },
    {
      $sort: {
        totalPoints: -1,
        exactPredictions: -1,
        name: 1,
        userId: 1,
      },
    },
  ]);

  return rows;
}

module.exports = {
  PredictionError,
  getBucketForRuns,
  calculatePredictionPoints,
  submitPrediction,
  scoreOverPredictions,
  getUserPredictions,
  getMatchLeaderboard,
};
