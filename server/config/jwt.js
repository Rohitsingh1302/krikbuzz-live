const path = require('path');
const dotenv = require('dotenv');

// Ensure root .env is loaded even if this module is imported standalone
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const JWT_ALGORITHM = 'HS256';
const JWT_EXPIRES_IN = '24h';

/**
 * Validates and returns JWT configuration from environment variables.
 * Fails securely if JWT_SECRET is missing, empty, or still a placeholder.
 */
function getJwtConfig() {
  const secret = process.env.JWT_SECRET ? process.env.JWT_SECRET.trim() : '';

  if (!secret || secret === 'your_jwt_secret_here') {
    throw new Error(
      'JWT_SECRET is missing or still set to a placeholder in the root .env file.'
    );
  }

  return {
    secret,
    algorithm: JWT_ALGORITHM,
    expiresIn: JWT_EXPIRES_IN,
  };
}

module.exports = {
  JWT_ALGORITHM,
  JWT_EXPIRES_IN,
  getJwtConfig,
};
