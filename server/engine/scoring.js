const EXTRA_TYPES = ['none', 'wide', 'noball', 'bye', 'legbye'];
const WICKET_TYPES = ['none', 'bowled', 'caught', 'lbw', 'run_out', 'stumped', 'hit_wicket'];

function isNonNegativeInt(val) {
  return Number.isInteger(val) && val >= 0;
}

/**
 * Validates and computes cricket scoring fields for a single delivery.
 * Distinguishes batter runs, extras, bowler-conceded runs, and legal deliveries.
 */
function computeDeliveryOutcome(input) {
  if (!input || typeof input !== 'object') {
    throw new Error('Delivery payload must be an object.');
  }

  const batter = typeof input.batter === 'string' ? input.batter.trim() : '';
  const bowler = typeof input.bowler === 'string' ? input.bowler.trim() : '';
  if (!batter || !bowler) {
    throw new Error('Batter and bowler names are required.');
  }

  const extraType = input.extraType === undefined ? 'none' : input.extraType;
  if (!EXTRA_TYPES.includes(extraType)) {
    throw new Error(`Invalid extraType. Must be one of: ${EXTRA_TYPES.join(', ')}.`);
  }

  const runs = input.runs === undefined ? 0 : input.runs;
  if (!isNonNegativeInt(runs) || runs > 6) {
    throw new Error('runs must be an integer between 0 and 6.');
  }

  let extras = input.extras === undefined ? 0 : input.extras;
  if (!isNonNegativeInt(extras)) {
    throw new Error('extras must be a non-negative integer.');
  }

  const wickets = input.wickets === undefined ? 0 : input.wickets;
  if (wickets !== 0 && wickets !== 1) {
    throw new Error('wickets must be 0 or 1.');
  }

  let wicketType = input.wicketType === undefined ? 'none' : input.wicketType;
  if (!WICKET_TYPES.includes(wicketType)) {
    throw new Error(`Invalid wicketType. Must be one of: ${WICKET_TYPES.join(', ')}.`);
  }
  if (wickets === 0) {
    wicketType = 'none';
  } else if (wicketType === 'none') {
    wicketType = 'caught';
  }

  let isLegalDelivery = true;
  let batterRuns = runs;
  let bowlerRuns = 0;

  switch (extraType) {
    case 'none':
      if (extras !== 0) {
        throw new Error('extras must be 0 when extraType is "none".');
      }
      isLegalDelivery = true;
      batterRuns = runs;
      bowlerRuns = runs;
      break;

    case 'wide':
      if (runs !== 0) {
        throw new Error('Batter runs must be 0 on a wide delivery.');
      }
      // A wide always awards at least 1 extra run
      extras = extras >= 1 ? extras : 1;
      isLegalDelivery = false;
      batterRuns = 0;
      bowlerRuns = extras;
      break;

    case 'noball':
      // A no-ball always awards at least 1 penalty run; batter may also score off the bat
      extras = extras >= 1 ? extras : 1;
      isLegalDelivery = false;
      batterRuns = runs;
      bowlerRuns = runs + extras;
      break;

    case 'bye':
    case 'legbye':
      if (runs !== 0) {
        throw new Error(`Batter runs must be 0 on a ${extraType} delivery.`);
      }
      if (extras < 1) {
        throw new Error(`extras must be at least 1 for a ${extraType} delivery.`);
      }
      isLegalDelivery = true;
      batterRuns = 0;
      // Byes and leg-byes are NOT charged to the bowler
      bowlerRuns = 0;
      break;
  }

  const totalRuns = batterRuns + extras;

  return {
    batter,
    bowler,
    runs: batterRuns,
    extras,
    extraType,
    bowlerRuns,
    wickets,
    wicketType,
    isLegalDelivery,
    totalRuns,
  };
}

/**
 * Formats legal balls into cricket over notation (e.g. 7 legal balls -> 1.1).
 */
function formatOversNumber(totalLegalBalls) {
  const completedOvers = Math.floor(totalLegalBalls / 6);
  const ballsInOver = totalLegalBalls % 6;
  return Number(`${completedOvers}.${ballsInOver}`);
}

function formatOversString(totalLegalBalls) {
  const completedOvers = Math.floor(totalLegalBalls / 6);
  const ballsInOver = totalLegalBalls % 6;
  return `${completedOvers}.${ballsInOver}`;
}

/**
 * Computes current run rate (runs per 6 legal balls), rounded to 2 decimals.
 */
function calculateRunRate(totalScore, totalLegalBalls) {
  if (!totalLegalBalls || totalLegalBalls <= 0) {
    return 0;
  }
  return Number(((totalScore / totalLegalBalls) * 6).toFixed(2));
}

function buildScoreboard(matchDoc) {
  return {
    matchId: matchDoc._id,
    name: matchDoc.name,
    teams: matchDoc.teams,
    status: matchDoc.status,
    cycle: matchDoc.cycle || 1,
    currentInnings: matchDoc.currentInnings,
    currentOver: matchDoc.currentOver,
    oversDisplay: formatOversString(matchDoc.totalLegalBalls),
    currentScore: matchDoc.currentScore,
    wickets: matchDoc.wickets,
    totalLegalBalls: matchDoc.totalLegalBalls,
    lastSequenceNumber: matchDoc.lastSequenceNumber,
    runRate: calculateRunRate(matchDoc.currentScore, matchDoc.totalLegalBalls),
  };
}

module.exports = {
  EXTRA_TYPES,
  WICKET_TYPES,
  computeDeliveryOutcome,
  formatOversNumber,
  formatOversString,
  calculateRunRate,
  buildScoreboard,
};
