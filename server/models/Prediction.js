const mongoose = require('mongoose');

const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'];

const predictionSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      ref: 'Match',
      required: [true, 'matchId is required'],
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
      index: true,
    },
    cycle: {
      type: Number,
      required: true,
      min: 1,
      default: 1,
    },
    innings: {
      type: Number,
      required: [true, 'innings is required'],
      min: 1,
      max: 2,
    },
    over: {
      type: Number,
      required: [true, 'over is required'],
      min: 0,
    },
    predictedBucket: {
      type: String,
      required: [true, 'predictedBucket is required'],
      enum: {
        values: PREDICTION_BUCKETS,
        message: 'predictedBucket must be one of: 0-5, 6-10, 11+',
      },
      trim: true,
    },
    actualBucket: {
      type: String,
      default: null,
      trim: true,
    },
    actualRuns: {
      type: Number,
      default: null,
      min: 0,
    },
    points: {
      type: Number,
      min: 0,
      default: 0,
    },
    scored: {
      type: Boolean,
      default: false,
    },
    scoredAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Allow only one prediction per user, match, cycle, innings, and over
predictionSchema.index(
  { userId: 1, matchId: 1, cycle: 1, innings: 1, over: 1 },
  { unique: true }
);

module.exports = mongoose.model('Prediction', predictionSchema);
module.exports.PREDICTION_BUCKETS = PREDICTION_BUCKETS;
