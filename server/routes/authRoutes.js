const express = require('express');
const User = require('../models/User');
const { requireAuth, requireRole } = require('../middleware/auth');
const {
  normalizeEmail,
  isValidEmail,
  validatePassword,
  hashPassword,
  comparePassword,
  formatSafeUser,
  signAuthToken,
} = require('../utils/auth');

const router = express.Router();

// POST /api/auth/signup — Public registration (always assigns the "fan" role)
router.post('/signup', async (req, res) => {
  try {
    const { name, email, password } = req.body || {};

    if (
      typeof name !== 'string' ||
      !name.trim() ||
      typeof email !== 'string' ||
      !email.trim() ||
      typeof password !== 'string' ||
      password.length === 0
    ) {
      return res.status(400).json({
        success: false,
        message: 'Name, email, and password are required.',
      });
    }

    const trimmedName = name.trim();
    const normalizedEmail = normalizeEmail(email);

    if (!isValidEmail(normalizedEmail)) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid email address.',
      });
    }

    const passwordError = validatePassword(password);
    if (passwordError) {
      return res.status(400).json({
        success: false,
        message: passwordError,
      });
    }

    const existingUser = await User.findOne({ email: normalizedEmail });
    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email already exists.',
      });
    }

    const passwordHash = await hashPassword(password);

    // Explicitly enforce "fan" role regardless of any role field sent by the client
    const user = await User.create({
      name: trimmedName,
      email: normalizedEmail,
      passwordHash,
      role: 'fan',
    });

    const token = signAuthToken(user);

    return res.status(201).json({
      success: true,
      message: 'Signup successful',
      token,
      user: formatSafeUser(user),
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email already exists.',
      });
    }

    if (err && err.name === 'ValidationError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid signup data.',
      });
    }

    console.error('Signup error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Unable to complete signup. Please try again later.',
    });
  }
});

// POST /api/auth/login — Authenticate user and issue a signed JWT
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (
      typeof email !== 'string' ||
      !email.trim() ||
      typeof password !== 'string' ||
      password.length === 0
    ) {
      return res.status(400).json({
        success: false,
        message: 'Email and password are required.',
      });
    }

    const normalizedEmail = normalizeEmail(email);
    const user = await User.findOne({ email: normalizedEmail });

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.',
      });
    }

    // Reject passwords exceeding bcrypt's 72-byte limit instead of truncating
    if (Buffer.byteLength(password, 'utf8') > 72) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.',
      });
    }

    const isMatch = await comparePassword(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.',
      });
    }

    const token = signAuthToken(user);

    return res.status(200).json({
      success: true,
      message: 'Login successful',
      token,
      user: formatSafeUser(user),
    });
  } catch (err) {
    console.error('Login error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Unable to complete login. Please try again later.',
    });
  }
});

// GET /api/auth/me — Return the currently authenticated user's safe profile
router.get('/me', requireAuth, (req, res) => {
  return res.status(200).json({
    success: true,
    user: req.user,
  });
});

// GET /api/auth/admin-test — Admin-only verification endpoint
router.get('/admin-test', requireAuth, requireRole('admin'), (req, res) => {
  return res.status(200).json({
    success: true,
    message: 'Admin access granted',
    user: req.user,
  });
});

module.exports = router;
