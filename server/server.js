const path = require('path');
const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

// Load environment variables from the root .env file (next to .env.example).
// Using path.resolve ensures this works no matter which folder you start Node from.
dotenv.config({ path: path.resolve(__dirname, '../.env') });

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
  res.status(200).json({
    status: 'ok',
    message: 'Krikbuzz Live backend is running!',
  });
});

// Start listening for incoming HTTP requests
app.listen(PORT, () => {
  console.log(`Krikbuzz Live backend server is listening on http://localhost:${PORT}`);
});
