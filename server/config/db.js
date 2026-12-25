const path = require('path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

// Ensure environment variables are loaded from the root .env file,
// even if this module is imported directly outside server.js.
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

// Redact MongoDB connection strings if they ever appear in an error message.
function sanitizeErrorMessage(message) {
  if (!message || typeof message !== 'string') {
    return 'Unknown database error.';
  }
  return message.replace(/mongodb(\+srv)?:\/\/[^\s'"]+/gi, '[REDACTED_MONGODB_URI]');
}

let listenersRegistered = false;

function registerConnectionListeners() {
  if (listenersRegistered) return;
  listenersRegistered = true;

  mongoose.connection.on('error', (err) => {
    console.error('MongoDB runtime error:', sanitizeErrorMessage(err.message));
  });

  mongoose.connection.on('disconnected', () => {
    console.warn('MongoDB disconnected.');
  });
}

/**
 * Connects to MongoDB using process.env.MONGODB_URI.
 * Never logs credentials, passwords, or connection strings.
 */
async function connectDB() {
  const mongoUri = process.env.MONGODB_URI ? process.env.MONGODB_URI.trim() : '';

  if (!mongoUri || mongoUri === 'your_mongodb_connection_string_here') {
    const error = new Error(
      'MONGODB_URI is missing or still set to a placeholder in the root .env file.'
    );
    console.error('MongoDB connection error:', error.message);
    throw error;
  }

  if (!/^mongodb(\+srv)?:\/\//i.test(mongoUri)) {
    const error = new Error(
      'MONGODB_URI has an invalid format. It must start with "mongodb://" or "mongodb+srv://".'
    );
    console.error('MongoDB connection error:', error.message);
    throw error;
  }

  registerConnectionListeners();

  try {
    await mongoose.connect(mongoUri);
    console.log(
      `MongoDB connected successfully (database: ${mongoose.connection.name || 'default'}).`
    );
    return mongoose.connection;
  } catch (err) {
    const safeMessage = sanitizeErrorMessage(err.message);
    console.error(`MongoDB connection failed: ${safeMessage}`);

    // Provide beginner-friendly hints without exposing credentials.
    if (/auth|bad auth|authentication/i.test(safeMessage)) {
      console.error(
        'Hint: Check the database username and password in your root .env file.'
      );
    } else if (/ENOTFOUND|querySrv|ECONNREFUSED|timeout/i.test(safeMessage)) {
      console.error(
        'Hint: Verify your internet connection, cluster address, and MongoDB Atlas IP access list.'
      );
    }

    throw new Error(`MongoDB connection failed: ${safeMessage}`);
  }
}

module.exports = { connectDB };
