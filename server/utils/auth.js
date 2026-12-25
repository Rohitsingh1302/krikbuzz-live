const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getJwtConfig } = require('../config/jwt');

const BCRYPT_SALT_ROUNDS = 12;
const BCRYPT_MAX_BYTES = 72;
const MIN_PASSWORD_LENGTH = 8;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(email) {
  return String(email).trim().toLowerCase();
}

function isValidEmail(email) {
  return typeof email === 'string' && EMAIL_REGEX.test(normalizeEmail(email));
}

/**
 * Validates password strength and bcrypt's 72-byte UTF-8 input limit.
 * Returns null if valid, or a user-facing error message if invalid.
 */
function validatePassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return 'Password is required.';
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
  }
  if (Buffer.byteLength(password, 'utf8') > BCRYPT_MAX_BYTES) {
    return `Password must not exceed ${BCRYPT_MAX_BYTES} bytes.`;
  }
  return null;
}

async function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
}

async function comparePassword(password, passwordHash) {
  return bcrypt.compare(password, passwordHash);
}

/**
 * Strips sensitive fields such as passwordHash before returning a user object.
 */
function formatSafeUser(userDoc) {
  return {
    id: String(userDoc._id),
    name: userDoc.name,
    email: userDoc.email,
    role: userDoc.role,
  };
}

function signAuthToken(userDoc) {
  const { secret, algorithm, expiresIn } = getJwtConfig();
  return jwt.sign({ sub: String(userDoc._id) }, secret, {
    algorithm,
    expiresIn,
  });
}

module.exports = {
  BCRYPT_MAX_BYTES,
  MIN_PASSWORD_LENGTH,
  normalizeEmail,
  isValidEmail,
  validatePassword,
  hashPassword,
  comparePassword,
  formatSafeUser,
  signAuthToken,
};
