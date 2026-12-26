const mongoose = require('mongoose');

const chatMessageSchema = new mongoose.Schema(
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
    text: {
      type: String,
      required: [true, 'Message text is required'],
      trim: true,
      maxlength: [500, 'Message cannot exceed 500 characters'],
    },
    clientMessageId: {
      type: String,
      maxlength: 100,
    },
  },
  {
    timestamps: true,
  }
);

chatMessageSchema.index(
  { userId: 1, matchId: 1, clientMessageId: 1 },
  {
    unique: true,
    partialFilterExpression: { clientMessageId: { $type: 'string' } },
  }
);
chatMessageSchema.index({ matchId: 1, createdAt: 1, _id: 1 });

module.exports = mongoose.model('ChatMessage', chatMessageSchema);
