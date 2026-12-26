const { WebSocketServer, WebSocket } = require('ws');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const { getJwtConfig } = require('../config/jwt');
const { formatSafeUser } = require('../utils/auth');
const {
  getDeliveriesSince,
  onDelivery,
  onLeaderboardUpdate,
  onChatMessage,
  onCommentary,
  emitCommentary,
} = require('../engine/matchEngine');
const gemini = require('../services/gemini');
const { createCommentaryBatcher } = require('../services/commentaryBatcher');
const {
  CHAT_REPLAY_PAGE_SIZE,
  getChatMessagesAfter,
  getRecentChatMessages,
  isValidChatCursor,
} = require('../services/matchChat');

const MAX_BUFFERED_BYTES = 1024 * 1024; // 1 MB backpressure guard for slow clients
const HEARTBEAT_INTERVAL_MS = 30000;
const MAX_BUFFERED_CHAT_MESSAGES = 1000;

function safeSend(client, payloadOrObj) {
  const { ws } = client;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
    return false;
  }

  try {
    const payload =
      typeof payloadOrObj === 'string' ? payloadOrObj : JSON.stringify(payloadOrObj);
    ws.send(payload);
    return true;
  } catch (err) {
    return false;
  }
}

function extractToken(req, urlObj) {
  const queryToken = urlObj.searchParams.get('token');
  if (queryToken && queryToken.trim()) {
    return queryToken.trim();
  }

  const authHeader = req.headers.authorization;
  if (authHeader && typeof authHeader === 'string') {
    const parts = authHeader.split(' ');
    if (parts.length === 2 && parts[0] === 'Bearer' && parts[1].trim()) {
      return parts[1].trim();
    }
  }

  return null;
}

async function authenticateSocket(req, urlObj) {
  const token = extractToken(req, urlObj);
  if (!token) {
    throw new Error('Authentication required. Missing JWT token.');
  }

  const { secret, algorithm } = getJwtConfig();
  let decoded;
  try {
    decoded = jwt.verify(token, secret, { algorithms: [algorithm] });
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      throw new Error('Token has expired.');
    }
    throw new Error('Invalid authentication token.');
  }

  const userId = decoded && decoded.sub;
  if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
    throw new Error('Invalid authentication token.');
  }

  const user = await User.findById(userId).select('-passwordHash');
  if (!user) {
    throw new Error('User account no longer exists.');
  }

  return formatSafeUser(user);
}

function parseSubscriptionParams(rawMatchId, rawInnings, rawLastSeq) {
  const matchId = typeof rawMatchId === 'string' ? rawMatchId.trim() : '';
  if (!matchId) {
    throw new Error('matchId is required.');
  }

  let innings = null;
  if (rawInnings !== undefined && rawInnings !== null && rawInnings !== '') {
    const parsedInnings = Number(rawInnings);
    if (!Number.isInteger(parsedInnings) || (parsedInnings !== 1 && parsedInnings !== 2)) {
      throw new Error('innings must be 1 or 2.');
    }
    innings = parsedInnings;
  }

  let lastSeq = 0;
  if (rawLastSeq !== undefined && rawLastSeq !== null && rawLastSeq !== '') {
    const parsedSeq = Number(rawLastSeq);
    if (!Number.isInteger(parsedSeq) || parsedSeq < 0) {
      throw new Error('lastSeq must be a non-negative integer.');
    }
    lastSeq = parsedSeq;
  }

  return { matchId, innings, lastSeq };
}

function parseChatCursor(rawId, rawCreatedAt) {
  if ((rawId === undefined || rawId === null || rawId === '')
    && (rawCreatedAt === undefined || rawCreatedAt === null || rawCreatedAt === '')) {
    return null;
  }

  const cursor = {
    id: typeof rawId === 'string' ? rawId : '',
    createdAt: new Date(rawCreatedAt),
  };
  if (!isValidChatCursor(cursor)) {
    throw new Error('chatSinceId and chatSinceAt must identify a valid chat message.');
  }
  return cursor;
}

function compareChatMessages(left, right) {
  const timeDifference = Date.parse(left.createdAt) - Date.parse(right.createdAt);
  return timeDifference || String(left.id).localeCompare(String(right.id));
}

function isAfterChatCursor(message, client) {
  if (!client.lastChatMessageId || !client.lastChatCreatedAt) return true;
  return compareChatMessages(message, {
    id: client.lastChatMessageId,
    createdAt: client.lastChatCreatedAt,
  }) > 0;
}

function updateChatCursor(client, message) {
  client.lastChatMessageId = message.id;
  client.lastChatCreatedAt = message.createdAt;
}

/**
 * Attaches the live match WebSocket server to an existing HTTP server at /ws.
 */
function attachLiveWebSocketServer(httpServer) {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  const matchRooms = new Map(); // matchId -> Set<clientContext>
  let closed = false;
  const commentaryBatcher = createCommentaryBatcher({
    generateBatch: (balls) => gemini.generateBallCommentaries(balls),
    onResult: ({ ball, commentary, unavailable, reason }) => {
      if (unavailable) {
        emitCommentary({
          type: 'commentary_unavailable',
          matchId: ball.matchId,
          innings: ball.innings,
          sequenceNumber: ball.sequenceNumber,
          reason,
        });
        return;
      }

      emitCommentary({
        type: 'commentary',
        matchId: ball.matchId,
        innings: ball.innings,
        sequenceNumber: ball.sequenceNumber,
        text: commentary,
      });
    },
    onError: (err, batch) => {
      const diagnosticCategories = new Set([
        'batcher_closed',
        'configuration',
        'invalid_response',
        'provider_error',
        'provider_http_status',
        'provider_network_error',
        'quota_circuit_open',
        'quota_exhausted',
        'queue_expiry',
        'queue_overflow',
        'sequence_mismatch',
        'timeout',
      ]);
      const category = diagnosticCategories.has(err?.category)
        ? err.category
        : 'commentary_generation_failure';
      const diagnostic = {
        category,
        sequenceNumbers: (batch || [])
          .map((ball) => ball.sequenceNumber)
          .filter(Number.isInteger),
      };
      if (Number.isInteger(err?.httpStatus)) diagnostic.httpStatus = err.httpStatus;
      if (typeof err?.message === 'string') diagnostic.error = err.message;
      if (err?.causeName) diagnostic.causeName = err.causeName;
      if (err?.causeCode) diagnostic.causeCode = err.causeCode;
      console.error('Ball commentary batch failed:', JSON.stringify(diagnostic));
    },
  });

  function removeClientFromRoom(client) {
    if (!client.matchId) return;
    const room = matchRooms.get(client.matchId);
    if (!room) return;
    room.delete(client);
    if (room.size === 0) {
      matchRooms.delete(client.matchId);
    }
    client.matchId = null;
  }

  async function subscribeClient(
    client,
    rawMatchId,
    rawInnings,
    rawLastSeq,
    rawChatSinceId,
    rawChatSinceAt
  ) {
    let params;
    let chatCursor;
    try {
      params = parseSubscriptionParams(rawMatchId, rawInnings, rawLastSeq);
      chatCursor = parseChatCursor(rawChatSinceId, rawChatSinceAt);
    } catch (err) {
      safeSend(client, { type: 'error', message: err.message });
      return;
    }

    const { matchId, innings, lastSeq } = params;

    // Detach from any previous match room
    removeClientFromRoom(client);

    // Join room and enable buffering BEFORE querying MongoDB so no live event
    // committed during the replay query can be lost.
    client.matchId = matchId;
    client.innings = innings;
    client.replaying = true;
    client.buffer = [];
    client.chatBuffer = [];
    client.lastSentSeq = lastSeq;
    client.lastChatMessageId = chatCursor?.id || null;
    client.lastChatCreatedAt = chatCursor?.createdAt?.toISOString() || null;

    let room = matchRooms.get(matchId);
    if (!room) {
      room = new Set();
      matchRooms.set(matchId, room);
    }
    room.add(client);

    try {
      const { balls, scoreboard } = await getDeliveriesSince(matchId, innings, lastSeq);

      // Abort if client disconnected while replay query was in flight
      if (client.ws.readyState !== WebSocket.OPEN) {
        removeClientFromRoom(client);
        return;
      }

      // 1. Send all missed balls in strict ascending sequence order
      for (const ball of balls) {
        if (ball.sequenceNumber > client.lastSentSeq) {
          const ok = safeSend(client, {
            type: 'ball',
            seq: ball.sequenceNumber,
            matchId,
            innings: ball.innings,
            sequenceNumber: ball.sequenceNumber,
            replayed: true,
            ball,
            scoreboard,
          });
          if (!ok) {
            removeClientFromRoom(client);
            client.ws.terminate();
            return;
          }
          client.lastSentSeq = ball.sequenceNumber;
        }
      }

      if (client.user?.role === 'fan') {
        let chatMessages = chatCursor
          ? await getChatMessagesAfter(matchId, chatCursor)
          : await getRecentChatMessages(matchId);

        while (true) {
          for (const message of chatMessages) {
            if (!isAfterChatCursor(message, client)) continue;
            const ok = safeSend(client, {
              type: 'chat_message',
              ...message,
            });
            if (!ok) {
              removeClientFromRoom(client);
              client.ws.terminate();
              return;
            }
            updateChatCursor(client, message);
          }

          if (!chatCursor || chatMessages.length < CHAT_REPLAY_PAGE_SIZE) break;
          chatCursor = {
            id: client.lastChatMessageId,
            createdAt: new Date(client.lastChatCreatedAt),
          };
          chatMessages = await getChatMessagesAfter(matchId, chatCursor);
        }
      }

      // 2. Notify client that historical replay is finished
      safeSend(client, {
        type: 'replay_complete',
        matchId,
        innings,
        lastSeq: client.lastSentSeq,
        scoreboard,
      });

      // 3. Drain any live events that arrived while replay was running, deduplicating by sequenceNumber
      client.buffer.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
      for (const liveEvent of client.buffer) {
        if (
          (client.innings === null || liveEvent.innings === client.innings) &&
          liveEvent.sequenceNumber > client.lastSentSeq
        ) {
          const ok = safeSend(client, liveEvent);
          if (!ok) {
            removeClientFromRoom(client);
            client.ws.terminate();
            return;
          }
          client.lastSentSeq = liveEvent.sequenceNumber;
        }
      }

      client.chatBuffer.sort(compareChatMessages);
      for (const chatEvent of client.chatBuffer) {
        if (!isAfterChatCursor(chatEvent, client)) continue;
        const ok = safeSend(client, chatEvent);
        if (!ok) {
          removeClientFromRoom(client);
          client.ws.terminate();
          return;
        }
        updateChatCursor(client, chatEvent);
      }

      client.buffer = [];
      client.chatBuffer = [];
      client.replaying = false;
    } catch (err) {
      removeClientFromRoom(client);
      client.replaying = false;
      client.buffer = [];
      safeSend(client, {
        type: 'error',
        message: err.message || 'Failed to subscribe to match.',
      });
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.close(1011, 'Match replay failed.');
      }
    }
  }

  // Subscribe to matchEngine committed deliveries and fan out to connected clients
  const unsubscribeEngine = onDelivery((event) => {
    if (!closed) commentaryBatcher.enqueue(event.ball);

    const room = matchRooms.get(event.matchId);
    if (!room || room.size === 0) return;

    // Pre-serialize once for all non-replaying clients (scales efficiently to 50+ clients)
    const serialized = JSON.stringify(event);

    for (const client of Array.from(room)) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        removeClientFromRoom(client);
        continue;
      }

      if (client.innings !== null && client.innings !== event.innings) {
        continue;
      }

      if (client.replaying) {
        client.buffer.push(event);
        continue;
      }

      if (event.sequenceNumber <= client.lastSentSeq) {
        continue;
      }

      const ok = safeSend(client, serialized);
      if (ok) {
        client.lastSentSeq = event.sequenceNumber;
      } else {
        removeClientFromRoom(client);
        try {
          client.ws.terminate();
        } catch {
          // ignore
        }
      }
    }
  });

  // Broadcast leaderboard updates to live (non-replaying) clients in the match room
  const unsubscribeLeaderboard = onLeaderboardUpdate((event) => {
    const room = matchRooms.get(event.matchId);
    if (!room || room.size === 0) return;

    const serialized = JSON.stringify(event);
    for (const client of Array.from(room)) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        removeClientFromRoom(client);
        continue;
      }
      if (client.replaying) {
        continue;
      }
      const ok = safeSend(client, serialized);
      if (!ok) {
        removeClientFromRoom(client);
        try {
          client.ws.terminate();
        } catch {
          // ignore
        }
      }
    }
  });

  const unsubscribeChat = onChatMessage((event) => {
    const room = matchRooms.get(event.matchId);
    if (!room) return;

    const serialized = JSON.stringify(event);
    for (const client of Array.from(room)) {
      if (client.user?.role !== 'fan') continue;
      if (client.ws.readyState !== WebSocket.OPEN) {
        removeClientFromRoom(client);
        continue;
      }
      if (client.replaying) {
        if (client.chatBuffer.length >= MAX_BUFFERED_CHAT_MESSAGES) {
          removeClientFromRoom(client);
          client.ws.terminate();
          continue;
        }
        client.chatBuffer.push(event);
        continue;
      }
      if (!isAfterChatCursor(event, client)) continue;
      if (safeSend(client, serialized)) {
        updateChatCursor(client, event);
      } else {
        removeClientFromRoom(client);
        client.ws.terminate();
      }
    }
  });

  const unsubscribeCommentary = onCommentary((event) => {
    const room = matchRooms.get(event.matchId);
    if (!room) return;

    const serialized = JSON.stringify(event);
    for (const client of Array.from(room)) {
      if (client.ws.readyState === WebSocket.OPEN) {
        safeSend(client, serialized);
      }
    }
  });

  wss.on('connection', async (ws, req) => {
    const client = {
      ws,
      user: null,
      matchId: null,
      innings: 1,
      replaying: false,
      buffer: [],
      chatBuffer: [],
      lastSentSeq: 0,
      lastChatMessageId: null,
      lastChatCreatedAt: null,
      isAlive: true,
    };

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('close', () => {
      removeClientFromRoom(client);
    });

    ws.on('error', () => {
      removeClientFromRoom(client);
    });

    let urlObj;
    try {
      urlObj = new URL(req.url, 'http://localhost');
      client.user = await authenticateSocket(req, urlObj);
    } catch (err) {
      safeSend(client, { type: 'error', message: err.message });
      ws.close(4001, err.message);
      return;
    }

    safeSend(client, {
      type: 'connected',
      user: client.user,
    });

    // Support immediate subscription via URL query params (?matchId=demo&innings=1&since=0)
    const queryMatchId = urlObj.searchParams.get('matchId');
    if (queryMatchId !== null) {
      const querySince =
        urlObj.searchParams.get('since') !== null
          ? urlObj.searchParams.get('since')
          : urlObj.searchParams.get('lastSeq');
      await subscribeClient(
        client,
        queryMatchId,
        urlObj.searchParams.get('innings'),
        querySince,
        urlObj.searchParams.get('chatSinceId'),
        urlObj.searchParams.get('chatSinceAt')
      );
    }

    ws.on('message', async (rawData) => {
      let msg;
      try {
        msg = JSON.parse(rawData.toString());
      } catch {
        safeSend(client, { type: 'error', message: 'Invalid JSON message.' });
        return;
      }

      if (msg && msg.type === 'subscribe') {
        const msgSince = msg.since !== undefined ? msg.since : msg.lastSeq;
        await subscribeClient(
          client,
          msg.matchId,
          msg.innings,
          msgSince,
          msg.chatSinceId,
          msg.chatSinceAt
        );
      } else {
        safeSend(client, {
          type: 'error',
          message: 'Unsupported message type. Expected "subscribe".',
        });
      }
    });
  });

  // Periodic heartbeat to detect and clean up stale/broken connections
  const heartbeatTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      ws.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);

  if (typeof heartbeatTimer.unref === 'function') {
    heartbeatTimer.unref();
  }

  wss.on('close', () => {
    closed = true;
    commentaryBatcher.close();
    clearInterval(heartbeatTimer);
    unsubscribeEngine();
    unsubscribeLeaderboard();
    unsubscribeChat();
    unsubscribeCommentary();
    matchRooms.clear();
  });

  return wss;
}

module.exports = { attachLiveWebSocketServer };
