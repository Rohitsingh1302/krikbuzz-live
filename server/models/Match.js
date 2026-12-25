const mongoose = require('mongoose');

const matchSchema = new mongoose.Schema(
  {
    // String _id allows readable match IDs such as "demo"
    _id: {
      type: String,
      required: [true, 'Match ID is required'],
      trim: true,
    },
    name: {
      type: String,
      required: [true, 'Match name is required'],
      trim: true,
    },
    teams: {
      teamA: {
        type: String,
        required: [true, 'Team A is required'],
        trim: true,
      },
      teamB: {
        type: String,
        required: [true, 'Team B is required'],
        trim: true,
      },
    },
    status: {
      type: String,
      enum: ['upcoming', 'live', 'innings_break', 'completed'],
      default: 'upcoming',
    },
    currentInnings: {
      type: Number,
      min: 1,
      max: 2,
      default: 1,
    },
    cycle: {
      type: Number,
      min: 1,
      default: 1,
    },
    currentOver: {
      type: Number,
      min: 0,
      default: 0,
    },
    currentScore: {
      type: Number,
      min: 0,
      default: 0,
    },
    wickets: {
      type: Number,
      min: 0,
      max: 10,
      default: 0,
    },
    totalLegalBalls: {
      type: Number,
      min: 0,
      default: 0,
    },
    lastSequenceNumber: {
      type: Number,
      min: 0,
      default: 0,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model('Match', matchSchema);
