const ChatMessage = require('../models/ChatMessage');
const Match = require('../models/Match');
const { moderateChatMessage } = require('./gemini');

const CHAT_WINDOW_MS = 10000;
const CHAT_MESSAGE_LIMIT = 5;
const messageTimesByUser = new Map();

class ChatError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'ChatError';
    this.statusCode = statusCode;
  }
}

function consumeChatRateLimit(userId, now = Date.now()) {
  const key = String(userId);
  const recent = (messageTimesByUser.get(key) || []).filter(
    (timestamp) => now - timestamp < CHAT_WINDOW_MS
  );
  if (recent.length >= CHAT_MESSAGE_LIMIT) {
    messageTimesByUser.set(key, recent);
    return false;
  }

  recent.push(now);
  messageTimesByUser.set(key, recent);
  return true;
}

const rateLimitCleanup = setInterval(() => {
  const cutoff = Date.now() - CHAT_WINDOW_MS;
  for (const [userId, timestamps] of messageTimesByUser) {
    const recent = timestamps.filter((timestamp) => timestamp > cutoff);
    if (recent.length) {
      messageTimesByUser.set(userId, recent);
    } else {
      messageTimesByUser.delete(userId);
    }
  }
}, 60000);
if (typeof rateLimitCleanup.unref === 'function') {
  rateLimitCleanup.unref();
}

async function createChatMessage({ matchId, user, text }) {
  const match = await Match.findById(matchId).select('_id');
  if (!match) {
    throw new ChatError(`Match "${matchId}" not found.`, 404);
  }

  if (!consumeChatRateLimit(user.id)) {
    throw new ChatError('Chat rate limit exceeded. Try again shortly.', 429);
  }

  let allowed;
  try {
    allowed = await moderateChatMessage(text);
  } catch (err) {
    console.error('Chat moderation failed:', err.message);
    throw new ChatError(
      err.message === 'GEMINI_API_KEY is not configured.'
        ? 'AI moderation is unavailable. Configure GEMINI_API_KEY in the root .env file.'
        : 'AI moderation is temporarily unavailable. Please try again.',
      503
    );
  }

  if (!allowed) {
    throw new ChatError('Message rejected by AI moderation.', 422);
  }

  const saved = await ChatMessage.create({
    matchId,
    userId: user.id,
    text,
    moderationStatus: 'approved',
  });

  return {
    id: String(saved._id),
    matchId: saved.matchId,
    userId: String(saved.userId),
    userName: user.name,
    text: saved.text,
    createdAt: saved.createdAt,
  };
}

module.exports = {
  ChatError,
  createChatMessage,
};
