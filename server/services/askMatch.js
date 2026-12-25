const Match = require('../models/Match');
const Ball = require('../models/Ball');

const UNKNOWN_ANSWER = 'That information is not available from the stored match data.';

class AskMatchError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'AskMatchError';
    this.statusCode = statusCode;
  }
}

async function answerMatchQuestion(matchId, question) {
  const match = await Match.findById(matchId).lean();
  if (!match) {
    throw new AskMatchError(`Match "${matchId}" not found.`, 404);
  }

  const normalizedQuestion = question.toLowerCase();
  const balls = await Ball.find({
    matchId,
    cycle: match.cycle || 1,
  }).lean();

  if (/top\s+(?:run[- ]?scorer|scorer|batter)|most\s+runs/.test(normalizedQuestion)) {
    if (!balls.length) {
      return UNKNOWN_ANSWER;
    }
    const runsByBatter = new Map();
    for (const ball of balls) {
      runsByBatter.set(ball.batter, (runsByBatter.get(ball.batter) || 0) + ball.runs);
    }
    const highestScore = Math.max(...runsByBatter.values());
    const topBatters = Array.from(runsByBatter)
      .filter(([, runs]) => runs === highestScore)
      .map(([batter]) => batter)
      .sort((a, b) => a.localeCompare(b));
    const names = topBatters.join(', ');
    return `${names} ${topBatters.length === 1 ? 'is' : 'are'} the top scorer${
      topBatters.length === 1 ? '' : 's'
    } with ${highestScore} batter runs in this match cycle.`;
  }

  if (/current\s+(?:score|total)|score\s+now|what(?:'s| is)\s+the\s+score/.test(normalizedQuestion)) {
    return `Current innings score: ${match.currentScore}/${match.wickets} in ${match.currentOver} overs.`;
  }

  if (
    /\btotal\s+runs?\b|\bhow\s+many\s+runs?\b|\bruns?\s+(?:scored|so\s+far)\b/.test(
      normalizedQuestion
    )
  ) {
    const totalRuns = balls.reduce((sum, ball) => sum + ball.runs + ball.extras, 0);
    return `Total runs in this match cycle: ${totalRuns}.`;
  }

  if (/\bwickets?\b/.test(normalizedQuestion)) {
    return `Current innings wickets: ${match.wickets}.`;
  }

  return UNKNOWN_ANSWER;
}

module.exports = {
  AskMatchError,
  UNKNOWN_ANSWER,
  answerMatchQuestion,
};
