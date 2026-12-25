const { recordDelivery, getMatchScoreboard } = require('./matchEngine');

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

function startSimulator(matchId, intervalMs = 1500) {
  if (activeSimulators.has(matchId)) {
    return false;
  }

  let runningTick = false;
  const timer = setInterval(async () => {
    if (runningTick) return;
    runningTick = true;
    try {
      const scoreboard = await getMatchScoreboard(matchId);
      if (scoreboard.status !== 'live') {
        stopSimulator(matchId);
        return;
      }
      const result = await simulateSingleDelivery(matchId);
      if (result.scoreboard.status === 'completed') {
        stopSimulator(matchId);
      }
    } catch (err) {
      console.error(`Simulator error for match "${matchId}":`, err.message);
      stopSimulator(matchId);
    } finally {
      runningTick = false;
    }
  }, intervalMs);

  // Do not keep Node process alive solely for simulator interval
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  activeSimulators.set(matchId, timer);
  return true;
}

function stopSimulator(matchId) {
  const timer = activeSimulators.get(matchId);
  if (!timer) {
    return false;
  }
  clearInterval(timer);
  activeSimulators.delete(matchId);
  return true;
}

function isSimulatorRunning(matchId) {
  return activeSimulators.has(matchId);
}

module.exports = {
  buildRandomDeliveryInput,
  simulateSingleDelivery,
  startSimulator,
  stopSimulator,
  isSimulatorRunning,
};
