const mongoose = require('mongoose');
const ChatMessage = require('../models/ChatMessage');
const Match = require('../models/Match');

const DEFAULT_CHAT_WINDOW_MS = 10000;
const DEFAULT_CHAT_MESSAGE_LIMIT = 60;
const DEFAULT_DUPLICATE_MESSAGE_LIMIT = 4;
const CHAT_REPLAY_PAGE_SIZE = 200;
const INITIAL_CHAT_HISTORY_SIZE = 100;
const messageHistoryByUser = new Map();

class ChatError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'ChatError';
    this.statusCode = statusCode;
  }
}

function readPositiveInteger(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return value;
}

function getChatProtectionConfig() {
  return {
    windowMs: readPositiveInteger('CHAT_RATE_WINDOW_MS', DEFAULT_CHAT_WINDOW_MS),
    messageLimit: readPositiveInteger(
      'CHAT_MAX_MESSAGES_PER_WINDOW',
      DEFAULT_CHAT_MESSAGE_LIMIT
    ),
    duplicateLimit: readPositiveInteger(
      'CHAT_MAX_IDENTICAL_MESSAGES_PER_WINDOW',
      DEFAULT_DUPLICATE_MESSAGE_LIMIT
    ),
  };
}

const chatProtectionConfig = getChatProtectionConfig();

function normalizeChatText(text) {
  if (typeof text !== 'string') {
    throw new ChatError('text must be a non-empty string of at most 500 characters.');
  }

  const normalized = text.trim();
  if (
    !normalized ||
    normalized.length > 500 ||
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(normalized)
  ) {
    throw new ChatError('text must be a non-empty string of at most 500 characters.');
  }
  return normalized;
}

function normalizeClientMessageId(clientMessageId) {
  if (clientMessageId === undefined) return null;
  if (
    typeof clientMessageId !== 'string' ||
    clientMessageId.length > 100 ||
    !/^[A-Za-z0-9._:-]+$/.test(clientMessageId)
  ) {
    throw new ChatError('clientMessageId must contain 1-100 safe characters.');
  }
  return clientMessageId;
}

function consumeChatRateLimit(userId, text, now = Date.now()) {
  const { windowMs, messageLimit, duplicateLimit } = chatProtectionConfig;
  const key = String(userId);
  const recent = (messageHistoryByUser.get(key) || []).filter(
    (entry) => now - entry.timestamp < windowMs
  );
  const identicalCount = recent.reduce(
    (count, entry) => count + (entry.text === text ? 1 : 0),
    0
  );

  if (recent.length >= messageLimit || identicalCount >= duplicateLimit) {
    messageHistoryByUser.set(key, recent);
    return false;
  }

  recent.push({ timestamp: now, text });
  messageHistoryByUser.set(key, recent);
  return true;
}

const rateLimitCleanup = setInterval(() => {
  const cutoff = Date.now() - chatProtectionConfig.windowMs;
  for (const [userId, messages] of messageHistoryByUser) {
    const recent = messages.filter((entry) => entry.timestamp > cutoff);
    if (recent.length) {
      messageHistoryByUser.set(userId, recent);
    } else {
      messageHistoryByUser.delete(userId);
    }
  }
}, 60000);
if (typeof rateLimitCleanup.unref === 'function') {
  rateLimitCleanup.unref();
}

function toPublicMessage(saved, fallbackUserName) {
  const populatedUser = saved.userId && typeof saved.userId === 'object'
    ? saved.userId
    : null;
  return {
    id: String(saved._id),
    matchId: saved.matchId,
    userId: String(populatedUser?._id || saved.userId),
    userName: populatedUser?.name || fallbackUserName || 'Former fan',
    text: saved.text,
    createdAt: new Date(saved.createdAt).toISOString(),
  };
}

async function findExistingMessage({ matchId, userId, clientMessageId }) {
  if (!clientMessageId) return null;
  return ChatMessage.findOne({ matchId, userId, clientMessageId })
    .populate('userId', 'name')
    .lean();
}

async function createChatMessage({ matchId, user, text, clientMessageId }) {
  const normalizedText = normalizeChatText(text);
  const normalizedClientMessageId = normalizeClientMessageId(clientMessageId);
  if (!user?.id || user.role !== 'fan') {
    throw new ChatError('Only authenticated fans can send chat messages.', 403);
  }

  const match = await Match.findById(matchId).select('_id');
  if (!match) {
    throw new ChatError(`Match "${matchId}" not found.`, 404);
  }

  const userId = String(user.id);
  const existing = await findExistingMessage({
    matchId,
    userId,
    clientMessageId: normalizedClientMessageId,
  });
  if (existing) {
    return {
      message: toPublicMessage(existing, user.name),
      created: false,
    };
  }

  if (!consumeChatRateLimit(userId, normalizedText)) {
    throw new ChatError(
      'Please slow down or avoid sending the same message repeatedly.',
      429
    );
  }

  try {
    const saved = await ChatMessage.create({
      matchId,
      userId,
      text: normalizedText,
      ...(normalizedClientMessageId
        ? { clientMessageId: normalizedClientMessageId }
        : {}),
    });
    return {
      message: toPublicMessage(saved, user.name),
      created: true,
    };
  } catch (err) {
    if (err?.code !== 11000 || !normalizedClientMessageId) throw err;
    const duplicate = await findExistingMessage({
      matchId,
      userId,
      clientMessageId: normalizedClientMessageId,
    });
    if (!duplicate) throw err;
    return {
      message: toPublicMessage(duplicate, user.name),
      created: false,
    };
  }
}

function isValidChatCursor(cursor) {
  return cursor
    && typeof cursor.id === 'string'
    && /^[a-f\d]{24}$/i.test(cursor.id)
    && mongoose.Types.ObjectId.isValid(cursor.id)
    && cursor.createdAt instanceof Date
    && !Number.isNaN(cursor.createdAt.getTime());
}

async function getChatMessagesAfter(matchId, cursor, limit = CHAT_REPLAY_PAGE_SIZE) {
  if (!isValidChatCursor(cursor)) {
    throw new ChatError('Invalid chat replay cursor.');
  }

  const messages = await ChatMessage.find({
    matchId,
    $or: [
      { createdAt: { $gt: cursor.createdAt } },
      {
        createdAt: cursor.createdAt,
        _id: { $gt: new mongoose.Types.ObjectId(cursor.id) },
      },
    ],
  })
    .populate('userId', 'name')
    .sort({ createdAt: 1, _id: 1 })
    .limit(limit)
    .lean();
  return messages.map((message) => toPublicMessage(message));
}

async function getRecentChatMessages(matchId) {
  const messages = await ChatMessage.find({ matchId })
    .populate('userId', 'name')
    .sort({ createdAt: -1, _id: -1 })
    .limit(INITIAL_CHAT_HISTORY_SIZE)
    .lean();
  return messages.reverse().map((message) => toPublicMessage(message));
}

module.exports = {
  CHAT_REPLAY_PAGE_SIZE,
  ChatError,
  createChatMessage,
  getChatMessagesAfter,
  getRecentChatMessages,
  isValidChatCursor,
  normalizeChatText,
};
