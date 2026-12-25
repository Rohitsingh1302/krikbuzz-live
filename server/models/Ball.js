const mongoose = require('mongoose');

const ballSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      ref: 'Match',
      required: [true, 'matchId is required'],
      index: true,
    },
    innings: {
      type: Number,
      required: [true, 'innings is required'],
      min: 1,
      max: 2,
    },
    sequenceNumber: {
      type: Number,
      required: [true, 'sequenceNumber is required'],
      min: 1,
    },
    overNumber: {
      type: Number,
      required: [true, 'overNumber is required'],
      min: 0,
    },
    ballNumber: {
      type: Number,
      required: [true, 'ballNumber is required'],
      min: 0,
      max: 6,
    },
    batter: {
      type: String,
      required: [true, 'batter is required'],
      trim: true,
    },
    bowler: {
      type: String,
      required: [true, 'bowler is required'],
      trim: true,
    },
    runs: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    extras: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    wickets: {
      type: Number,
      required: true,
      min: 0,
      max: 1,
      default: 0,
    },
    isLegalDelivery: {
      type: Boolean,
      required: true,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

// Prevent duplicate deliveries for the same match, innings, and sequence number
ballSchema.index(
  { matchId: 1, innings: 1, sequenceNumber: 1 },
  { unique: true }
);

module.exports = mongoose.model('Ball', ballSchema);
