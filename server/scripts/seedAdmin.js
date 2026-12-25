const path = require('path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

// Load environment variables from the root .env file
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const { connectDB } = require('../config/db');
const User = require('../models/User');
const {
  normalizeEmail,
  isValidEmail,
  validatePassword,
  hashPassword,
} = require('../utils/auth');

/**
 * Idempotent admin provisioning script.
 * Reads ADMIN_EMAIL, ADMIN_PASSWORD, and optional ADMIN_NAME from environment variables.
 * Never logs passwords or secrets. Safe to run multiple times.
 */
async function seedAdmin() {
  const adminName =
    process.env.ADMIN_NAME && process.env.ADMIN_NAME.trim()
      ? process.env.ADMIN_NAME.trim()
      : 'Krikbuzz Admin';
  const rawEmail = process.env.ADMIN_EMAIL ? process.env.ADMIN_EMAIL.trim() : '';
  const rawPassword = process.env.ADMIN_PASSWORD || '';

  if (!rawEmail || !rawPassword) {
    console.error(
      'Admin provisioning failed: ADMIN_EMAIL and ADMIN_PASSWORD must be set in the root .env file or environment.'
    );
    process.exitCode = 1;
    return;
  }

  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) {
    console.error('Admin provisioning failed: ADMIN_EMAIL is not a valid email address.');
    process.exitCode = 1;
    return;
  }

  const passwordError = validatePassword(rawPassword);
  if (passwordError) {
    console.error(`Admin provisioning failed: ${passwordError}`);
    process.exitCode = 1;
    return;
  }

  try {
    await connectDB();

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      if (existingUser.role === 'admin') {
        console.log(
          `Admin account already exists for ${existingUser.email}. No changes made.`
        );
      } else {
        console.error(
          `Cannot provision admin: ${existingUser.email} already exists with role "${existingUser.role}". Existing user was not modified.`
        );
        process.exitCode = 1;
      }
      return;
    }

    const passwordHash = await hashPassword(rawPassword);
    const adminUser = await User.create({
      name: adminName,
      email,
      passwordHash,
      role: 'admin',
    });

    console.log(`Admin account created successfully for ${adminUser.email}.`);
  } catch (err) {
    console.error('Admin provisioning error:', err.message);
    process.exitCode = 1;
  } finally {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }
}

seedAdmin();
