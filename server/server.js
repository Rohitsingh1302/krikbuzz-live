const path = require('path');
const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

// Load environment variables from the root .env file (next to .env.example).
// Using path.resolve ensures this works no matter which folder you start Node from.
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const { connectDB } = require('./config/db');

// Load all Mongoose models so schemas and indexes are registered at startup
require('./models/User');
const Match = require('./models/Match');
require('./models/Ball');
require('./models/Prediction');
require('./models/ChatMessage');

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

// Connect to MongoDB, ensure the demo match exists, then start the HTTP server
async function startServer() {
  try {
    await connectDB();
    await ensureDemoMatch();

    app.listen(PORT, () => {
      console.log(`Krikbuzz Live backend server is listening on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('Server failed to start. Fix the error above and try again.');
    process.exit(1);
  }
}

startServer();
