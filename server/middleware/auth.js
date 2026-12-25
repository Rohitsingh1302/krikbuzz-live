const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const { getJwtConfig } = require('../config/jwt');
const { formatSafeUser } = require('../utils/auth');

/**
 * Verifies the Bearer JWT from the Authorization header, loads the current user
 * from MongoDB, and attaches safe user details (with the DB's current role) to req.user.
 */
async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || typeof authHeader !== 'string') {
      return res.status(401).json({
        success: false,
        message: 'Authentication required. Missing Authorization header.',
      });
    }

    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1].trim()) {
      return res.status(401).json({
        success: false,
        message: 'Invalid Authorization header format. Expected: Bearer <token>.',
      });
    }

    const token = parts[1].trim();
    const { secret, algorithm } = getJwtConfig();

    let decoded;
    try {
      decoded = jwt.verify(token, secret, { algorithms: [algorithm] });
    } catch (err) {
      if (err.name === 'TokenExpiredError') {
        return res.status(401).json({
          success: false,
          message: 'Token has expired. Please log in again.',
        });
      }
      return res.status(401).json({
        success: false,
        message: 'Invalid authentication token.',
      });
    }

    const userId = decoded && decoded.sub;
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(401).json({
        success: false,
        message: 'Invalid authentication token.',
      });
    }

    const user = await User.findById(userId).select('-passwordHash');
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'User account no longer exists.',
      });
    }

    req.user = formatSafeUser(user);
    return next();
  } catch (err) {
    console.error('Authentication middleware error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Authentication service error.',
    });
  }
}

/**
 * Restricts route access to authenticated users with one of the allowed roles.
 */
function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required.',
      });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Insufficient permissions.',
      });
    }

    return next();
  };
}

module.exports = {
  requireAuth,
  requireRole,
};
