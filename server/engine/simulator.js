const {
  startMatch,
  recordDelivery,
  advanceDemoCycle,
  getMatchScoreboard,
} = require('./matchEngine');

const DEFAULT_SIMULATOR_INTERVAL_MS = 2500;

const BATTERS = ['R. Sharma', 'V. Kohli', 'S. Gill', 'S. Yadav', 'H. Pandya'];
const BOWLERS = ['J. Bumrah', 'M. Siraj', 'R. Jadeja', 'K. Yadav', 'A. Singh'];

// Weighted realistic cricket delivery outcomes
const OUTCOMES = [
  { extraType: 'none', runs: 0, extras: 0, wickets: 0 },
  { extraType: 'none', runs: 0, extras: 0, wickets: 0 },
  { extraType: 'none', runs: 1, extras: 0, wickets: 0 },
  { extraType: 'none', runs: 1, extras: 0, wickets: 0 },
  { extraType: 'none', runs: 2, extras: 0, wickets: 0 },
  { extraType: 'none', runs: 3, extras: 0, wickets: 0 },
  { extraType: 'none', runs: 4, extras: 0, wickets: 0 },
  { extraType: 'none', runs: 6, extras: 0, wickets: 0 },
  { extraType: 'wide', runs: 0, extras: 1, wickets: 0 },
  { extraType: 'noball', runs: 1, extras: 1, wickets: 0 },
  { extraType: 'bye', runs: 0, extras: 1, wickets: 0 },
  { extraType: 'legbye', runs: 0, extras: 1, wickets: 0 },
  { extraType: 'none', runs: 0, extras: 0, wickets: 1, wicketType: 'caught' },
];

const activeSimulators = new Map();

function pickRandom(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function buildRandomDeliveryInput() {
  const template = pickRandom(OUTCOMES);
  return {
    batter: pickRandom(BATTERS),
    bowler: pickRandom(BOWLERS),
    ...template,
  };
}

async function simulateSingleDelivery(matchId) {
  const input = buildRandomDeliveryInput();
  return recordDelivery(matchId, input);
}

function startSimulator(matchId, intervalMs = 1500, { autoAdvanceOnComplete = false } = {}) {
  if (activeSimulators.has(matchId)) {
    return false;
  }

  const entry = {
    timer: null,
    stopped: false,
    inFlight: null,
  };

  const runTick = async () => {
    if (entry.stopped) return;
    try {
      let scoreboard = await getMatchScoreboard(matchId);
      if (entry.stopped) return;

      const isInningsDone =
        scoreboard.status === 'completed' ||
        scoreboard.wickets >= 10 ||
        scoreboard.totalLegalBalls >= 120;

      if (isInningsDone) {
        if (autoAdvanceOnComplete) {
          scoreboard = await advanceDemoCycle(matchId);
        } else {
          stopSimulator(matchId);
          return;
        }
      }

      if (entry.stopped || scoreboard.status !== 'live') {
        if (scoreboard.status !== 'live') {
          stopSimulator(matchId);
        }
        return;
      }

      const result = await simulateSingleDelivery(matchId);
      if (result.scoreboard.status === 'completed' && !autoAdvanceOnComplete) {
        stopSimulator(matchId);
      }
    } catch (err) {
      if (!entry.stopped) {
        console.error(`Simulator error for match "${matchId}":`, err.message);
      }
      stopSimulator(matchId);
    }
  };

  const timer = setInterval(() => {
    if (entry.stopped || entry.inFlight) return;
    entry.inFlight = runTick().finally(() => {
      entry.inFlight = null;
    });
  }, intervalMs);

  // Do not keep Node process alive solely for simulator interval
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  entry.timer = timer;
  activeSimulators.set(matchId, entry);
  return true;
}

function stopSimulator(matchId) {
  const entry = activeSimulators.get(matchId);
  if (!entry) {
    return false;
  }
  entry.stopped = true;
  clearInterval(entry.timer);
  activeSimulators.delete(matchId);
  return true;
}

function stopAllSimulators() {
  const pending = [];
  for (const [matchId, entry] of activeSimulators.entries()) {
    entry.stopped = true;
    clearInterval(entry.timer);
    if (entry.inFlight) {
      pending.push(entry.inFlight);
    }
    activeSimulators.delete(matchId);
  }
  return Promise.allSettled(pending);
}

function isSimulatorRunning(matchId) {
  return activeSimulators.has(matchId);
}

/**
 * Starts the always-live simulator for the "demo" match after DB startup.
 * Preserves existing balls and sequence numbers across restarts, avoids duplicate loops,
 * and never generates balls if the match is already completed.
 */
async function startDemoSimulator(intervalMs = DEFAULT_SIMULATOR_INTERVAL_MS) {
  if (activeSimulators.has('demo')) {
    return false;
  }

  const scoreboard = await getMatchScoreboard('demo');
  if (scoreboard.status === 'completed') {
    await advanceDemoCycle('demo');
  } else if (scoreboard.status === 'upcoming') {
    await startMatch('demo');
  }

  const started = startSimulator('demo', intervalMs, { autoAdvanceOnComplete: true });
  if (started) {
    console.log(`Demo match simulator started (interval: ${intervalMs}ms).`);
  }
  return started;
}

module.exports = {
  DEFAULT_SIMULATOR_INTERVAL_MS,
  buildRandomDeliveryInput,
  simulateSingleDelivery,
  startSimulator,
  stopSimulator,
  stopAllSimulators,
  isSimulatorRunning,
  startDemoSimulator,
};
