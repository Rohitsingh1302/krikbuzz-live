const mongoose = require('mongoose');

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
      trim: true,
    },
    actualBucket: {
      type: String,
      default: null,
      trim: true,
    },
    points: {
      type: Number,
      min: 0,
      default: 0,
    },
  },
  {
    timestamps: true,
  }
);

// Allow only one prediction per user, match, innings, and over
predictionSchema.index(
  { userId: 1, matchId: 1, innings: 1, over: 1 },
  { unique: true }
);

module.exports = mongoose.model('Prediction', predictionSchema);
