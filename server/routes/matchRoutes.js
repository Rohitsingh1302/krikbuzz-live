const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const {
  MatchEngineError,
  startMatch,
  pauseMatch,
  recordDelivery,
  listMatches,
  getMatchScoreboard,
  getDeliveriesSince,
  emitChatMessage,
} = require('../engine/matchEngine');
const {
  simulateSingleDelivery,
  startSimulator,
  stopSimulator,
  isSimulatorRunning,
} = require('../engine/simulator');
const {
  PredictionError,
  submitPrediction,
  getUserPredictions,
  getMatchLeaderboard,
} = require('../engine/predictions');
const { ChatError, createChatMessage } = require('../services/matchChat');
const { AskMatchError, answerMatchQuestion } = require('../services/askMatch');

const router = express.Router();

function handleMatchError(res, err) {
  if (
    err instanceof MatchEngineError ||
    err instanceof PredictionError ||
    err instanceof ChatError ||
    err instanceof AskMatchError
  ) {
    return res.status(err.statusCode).json({
      success: false,
      message: err.message,
    });
  }
  console.error('Match route error:', err.message);
  return res.status(500).json({
    success: false,
    message: 'Match engine error.',
  });
}

// GET /api/matches — List all available matches (including "demo")
router.get('/', async (req, res) => {
  try {
    const matches = await listMatches();
    return res.status(200).json({
      success: true,
      matches,
    });
  } catch (err) {
    return handleMatchError(res, err);
  }
});

// GET /api/matches/:matchId — Inspect current scoreboard
router.get('/:matchId', async (req, res) => {
  try {
    const scoreboard = await getMatchScoreboard(req.params.matchId);
    return res.status(200).json({
      success: true,
      scoreboard,
      simulatorRunning: isSimulatorRunning(req.params.matchId),
    });
  } catch (err) {
    return handleMatchError(res, err);
  }
});

// GET /api/matches/:matchId/balls — Inspect persisted deliveries (optionally since a sequence number)
router.get('/:matchId/balls', async (req, res) => {
  try {
    const scoreboard = await getMatchScoreboard(req.params.matchId);
    const innings =
      req.query.innings !== undefined ? Number(req.query.innings) : scoreboard.currentInnings;
    const rawSince =
      req.query.since !== undefined ? req.query.since : req.query.sinceSeq;
    const sinceSeq = rawSince !== undefined ? Number(rawSince) : 0;

    if (!Number.isInteger(innings) || (innings !== 1 && innings !== 2)) {
      return res.status(400).json({
        success: false,
        message: 'innings must be 1 or 2.',
      });
    }
    if (!Number.isInteger(sinceSeq) || sinceSeq < 0) {
      return res.status(400).json({
        success: false,
        message: 'since must be a non-negative integer.',
      });
    }

    const { balls } = await getDeliveriesSince(req.params.matchId, innings, sinceSeq);
    return res.status(200).json({
      success: true,
      scoreboard,
      balls,
    });
  } catch (err) {
    return handleMatchError(res, err);
  }
});

// POST /api/matches/:matchId/chat — Fan-only moderated match chat
router.post('/:matchId/chat', requireAuth, requireRole('fan'), async (req, res) => {
  const { text } = req.body || {};
  if (typeof text !== 'string' || !text.trim() || text.trim().length > 500) {
    return res.status(400).json({
      success: false,
      message: 'text must be a non-empty string of at most 500 characters.',
    });
  }

  try {
    const message = await createChatMessage({
      matchId: req.params.matchId,
      user: req.user,
      text: text.trim(),
    });
    emitChatMessage({
      type: 'chat_message',
      ...message,
    });
    return res.status(201).json({
      success: true,
      message,
    });
  } catch (err) {
    return handleMatchError(res, err);
  }
});

// POST /api/matches/:matchId/ask — Answer factual questions from stored match data
router.post('/:matchId/ask', async (req, res) => {
  const { question } = req.body || {};
  if (
    typeof question !== 'string' ||
    !question.trim() ||
    question.trim().length > 1000
  ) {
    return res.status(400).json({
      success: false,
      message: 'question must be a non-empty string of at most 1000 characters.',
    });
  }

  try {
    const answer = await answerMatchQuestion(req.params.matchId, question.trim());
    return res.status(200).json({ answer });
  } catch (err) {
    return handleMatchError(res, err);
  }
});

// POST /api/matches/:matchId/start — Admin only: start match (and optionally simulator)
router.post('/:matchId/start', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const scoreboard = await startMatch(req.params.matchId);
    const { startSimulator: shouldSimulate = false, intervalMs = 1500 } = req.body || {};

    let simulatorStarted = false;
    if (shouldSimulate) {
      const parsedInterval = Number(intervalMs);
      if (!Number.isInteger(parsedInterval) || parsedInterval < 100) {
        return res.status(400).json({
          success: false,
          message: 'intervalMs must be an integer >= 100.',
        });
      }
      simulatorStarted = startSimulator(req.params.matchId, parsedInterval);
    }

    return res.status(200).json({
      success: true,
      message: 'Match is now live.',
      scoreboard,
      simulatorRunning: isSimulatorRunning(req.params.matchId) || simulatorStarted,
    });
  } catch (err) {
    return handleMatchError(res, err);
  }
});

// POST /api/matches/:matchId/pause — Admin only: pause match and stop simulator
router.post('/:matchId/pause', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    stopSimulator(req.params.matchId);
    const scoreboard = await pauseMatch(req.params.matchId);
    return res.status(200).json({
      success: true,
      message: 'Match paused.',
      scoreboard,
      simulatorRunning: false,
    });
  } catch (err) {
    return handleMatchError(res, err);
  }
});

// POST /api/matches/:matchId/deliveries — Admin only: record an official ball delivery
router.post('/:matchId/deliveries', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    // Whitelist only delivery fields; never trust client-supplied score or sequenceNumber
    const { batter, bowler, runs, extras, extraType, wickets, wicketType } = req.body || {};
    const result = await recordDelivery(req.params.matchId, {
      batter,
      bowler,
      runs,
      extras,
      extraType,
      wickets,
      wicketType,
    });

    return res.status(201).json({
      success: true,
      ball: result.ball,
      scoreboard: result.scoreboard,
    });
  } catch (err) {
    return handleMatchError(res, err);
  }
});

// POST /api/matches/:matchId/simulate — Admin only: generate one server-side delivery
async function handleSimulateBall(req, res) {
  try {
    const result = await simulateSingleDelivery(req.params.matchId);
    return res.status(201).json({
      success: true,
      ball: result.ball,
      scoreboard: result.scoreboard,
    });
  } catch (err) {
    return handleMatchError(res, err);
  }
}

router.post('/:matchId/simulate', requireAuth, requireRole('admin'), handleSimulateBall);
router.post('/:matchId/simulate-ball', requireAuth, requireRole('admin'), handleSimulateBall);

// POST /api/matches/:matchId/predictions — Fan only: submit an over prediction
router.post('/:matchId/predictions', requireAuth, requireRole('fan'), async (req, res) => {
  try {
    const { innings, over, bucket } = req.body || {};
    const prediction = await submitPrediction({
      matchId: req.params.matchId,
      userId: req.user.id,
      innings,
      over,
      bucket,
    });

    return res.status(201).json({
      success: true,
      prediction,
    });
  } catch (err) {
    return handleMatchError(res, err);
  }
});

// GET /api/matches/:matchId/predictions/me — Authenticated user's predictions for this match
router.get('/:matchId/predictions/me', requireAuth, async (req, res) => {
  try {
    const predictions = await getUserPredictions(req.params.matchId, req.user.id);
    return res.status(200).json({
      success: true,
      predictions,
    });
  } catch (err) {
    return handleMatchError(res, err);
  }
});

// GET /api/matches/:matchId/leaderboard — Match prediction leaderboard
router.get('/:matchId/leaderboard', async (req, res) => {
  try {
    const leaderboard = await getMatchLeaderboard(req.params.matchId);
    return res.status(200).json({
      success: true,
      matchId: req.params.matchId,
      leaderboard,
    });
  } catch (err) {
    return handleMatchError(res, err);
  }
});

module.exports = router;
