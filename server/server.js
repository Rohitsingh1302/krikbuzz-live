const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

// Load environment variables from the root .env file (next to .env.example).
// Using path.resolve ensures this works no matter which folder you start Node from.
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const { connectDB } = require('./config/db');
const { getJwtConfig } = require('./config/jwt');

// Load all Mongoose models so schemas and indexes are registered at startup
require('./models/User');
const Match = require('./models/Match');
require('./models/Ball');
const Prediction = require('./models/Prediction');
require('./models/ChatMessage');

const authRoutes = require('./routes/authRoutes');
const adminRoutes = require('./routes/adminRoutes');
const matchRoutes = require('./routes/matchRoutes');
const { attachLiveWebSocketServer } = require('./ws/liveSocket');
const { startDemoSimulator, stopAllSimulators } = require('./engine/simulator');

// Create the Express application
const app = express();

// Enable CORS so the React/Vite frontend can make requests to this backend
app.use(cors());

// Parse incoming JSON request bodies into req.body
app.use(express.json());

// Choose the port from environment variables, falling back to 5000 for local development
const PORT = process.env.PORT || 5000;

// Health-check route to verify the backend server is up and responding
app.get('/api/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

// Phase 2 authentication routes
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);

// Phase 3 live match routes
app.use('/api/matches', matchRoutes);

// Handle malformed JSON request bodies without leaking stack traces
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      success: false,
      message: 'Invalid JSON request body.',
    });
  }
  return next(err);
});

// Fallback error handler (never exposes stack traces or internal details)
app.use((err, req, res, next) => {
  console.error('Unhandled server error:', err.message);
  return res.status(500).json({
    success: false,
    message: 'Internal server error.',
  });
});

// Ensure one demo match with ID "demo" exists without creating duplicates on restart
async function ensureDemoMatch() {
  const demoMatch = await Match.findOneAndUpdate(
    { _id: 'demo' },
    {
      $setOnInsert: {
        _id: 'demo',
        name: 'Krikbuzz Demo Match',
        teams: {
          teamA: 'Mumbai Strikers',
          teamB: 'Bangalore Challengers',
        },
        status: 'upcoming',
        currentInnings: 1,
        currentOver: 0,
        currentScore: 0,
        wickets: 0,
        totalLegalBalls: 0,
        lastSequenceNumber: 0,
      },
    },
    {
      upsert: true,
      returnDocument: 'after',
      setDefaultsOnInsert: true,
    }
  );

  console.log(`Demo match ready (id: ${demoMatch._id}).`);
}

// Validate config, connect to MongoDB, ensure demo match exists, then start listening
async function startServer({ enableDemoSimulator = true, demoIntervalMs } = {}) {
  try {
    getJwtConfig();
    await connectDB();
    await Prediction.syncIndexes();
    await ensureDemoMatch();

    const httpServer = http.createServer(app);
    const wss = attachLiveWebSocketServer(httpServer);

    httpServer.on('close', () => {
      stopAllSimulators();
    });

    if (enableDemoSimulator) {
      await startDemoSimulator(demoIntervalMs);
    }

    const shutdown = async () => {
      await stopAllSimulators();
      wss.close();
      httpServer.close(() => {
        process.exit(0);
      });
    };

    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);

    return await new Promise((resolve) => {
      httpServer.listen(PORT, () => {
        console.log(`Krikbuzz Live backend server is listening on http://localhost:${PORT}`);
        resolve(httpServer);
      });
    });
  } catch (err) {
    stopAllSimulators();
    console.error('Server failed to start:', err.message);
    process.exit(1);
  }
}

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer, ensureDemoMatch };
