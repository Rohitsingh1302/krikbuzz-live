const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const execFileAsync = promisify(execFile);

const { app, ensureDemoMatch } = require('../server');
const { connectDB } = require('../config/db');
const { getJwtConfig } = require('../config/jwt');
const User = require('../models/User');
const Match = require('../models/Match');
const Ball = require('../models/Ball');
const Prediction = require('../models/Prediction');
const ChatMessage = require('../models/ChatMessage');

const RUN_ID = Date.now();
const FAN_EMAIL = `fan-${RUN_ID}@test.krikbuzz.local`;
const ADMIN_ATTEMPT_EMAIL = `admin-attempt-${RUN_ID}@test.krikbuzz.local`;
const DELETED_USER_EMAIL = `deleted-${RUN_ID}@test.krikbuzz.local`;
const SEED_ADMIN_EMAIL = `seed-admin-${RUN_ID}@test.krikbuzz.local`;
const VALID_PASSWORD = 'StrongPassword123!';

let server;
let baseUrl;
let fanToken;
let fanUserId;

async function request(method, routePath, { body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }

  return { status: res.status, text, json };
}

describe('Phase 2 — Authentication & Role-Based Authorization', () => {
  before(async () => {
    await connectDB();
    await ensureDemoMatch();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    // Clean up only the test users created by this test run
    await User.deleteMany({
      email: {
        $in: [FAN_EMAIL, ADMIN_ATTEMPT_EMAIL, DELETED_USER_EMAIL, SEED_ADMIN_EMAIL],
      },
    });
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  it('Phase 1 check: GET /api/health returns exactly {"status":"ok"}', async () => {
    const res = await request('GET', '/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { status: 'ok' });
  });

  it('Phase 1 check: Models, unique indexes, and demo match remain intact', async () => {
    const demo = await Match.findById('demo').lean();
    assert.ok(demo, 'Demo match should exist');
    assert.equal(demo._id, 'demo');

    const userIndexes = await User.collection.indexes();
    assert.ok(userIndexes.some((i) => i.key.email === 1 && i.unique === true));

    const ballIndexes = await Ball.collection.indexes();
    assert.ok(
      ballIndexes.some(
        (i) =>
          i.key.matchId === 1 &&
          i.key.innings === 1 &&
          i.key.sequenceNumber === 1 &&
          i.unique === true
      )
    );

    const predIndexes = await Prediction.collection.indexes();
    assert.ok(
      predIndexes.some(
        (i) =>
          i.key.userId === 1 &&
          i.key.matchId === 1 &&
          i.key.innings === 1 &&
          i.key.over === 1 &&
          i.unique === true
      )
    );

    assert.ok(ChatMessage.modelName === 'ChatMessage');
  });

  it('Security check: getJwtConfig fails securely when JWT_SECRET is missing or placeholder', () => {
    const original = process.env.JWT_SECRET;
    try {
      process.env.JWT_SECRET = '';
      assert.throws(() => getJwtConfig(), /JWT_SECRET/);
      process.env.JWT_SECRET = 'your_jwt_secret_here';
      assert.throws(() => getJwtConfig(), /JWT_SECRET/);
    } finally {
      process.env.JWT_SECRET = original;
    }
  });

  it('Test 1: Successful fan signup returns HTTP 201 without passwordHash', async () => {
    const res = await request('POST', '/api/auth/signup', {
      body: {
        name: '  Test Fan  ',
        email: `  ${FAN_EMAIL.toUpperCase()}  `,
        password: VALID_PASSWORD,
      },
    });

    assert.equal(res.status, 201);
    assert.equal(res.json.success, true);
    assert.equal(res.json.user.name, 'Test Fan');
    assert.equal(res.json.user.email, FAN_EMAIL);
    assert.equal(res.json.user.role, 'fan');
    assert.equal(res.json.user.passwordHash, undefined);
    fanUserId = res.json.user.id;
  });

  it('Test 2: Duplicate signup returns HTTP 409', async () => {
    const res = await request('POST', '/api/auth/signup', {
      body: {
        name: 'Duplicate Fan',
        email: FAN_EMAIL.toUpperCase(),
        password: VALID_PASSWORD,
      },
    });

    assert.equal(res.status, 409);
    assert.equal(res.json.success, false);
  });

  it('Test 11: Signup attempting "role": "admin" still creates account as fan', async () => {
    const res = await request('POST', '/api/auth/signup', {
      body: {
        name: 'Sneaky User',
        email: ADMIN_ATTEMPT_EMAIL,
        password: VALID_PASSWORD,
        role: 'admin',
      },
    });

    assert.equal(res.status, 201);
    assert.equal(res.json.user.role, 'fan');

    const dbUser = await User.findById(res.json.user.id).lean();
    assert.equal(dbUser.role, 'fan');
  });

  it('Validation: Invalid email, missing fields, short password, and >72-byte password return HTTP 400', async () => {
    const invalidEmail = await request('POST', '/api/auth/signup', {
      body: { name: 'A', email: 'not-an-email', password: VALID_PASSWORD },
    });
    assert.equal(invalidEmail.status, 400);

    const missingFields = await request('POST', '/api/auth/signup', {
      body: { email: 'x@example.com' },
    });
    assert.equal(missingFields.status, 400);

    const shortPw = await request('POST', '/api/auth/signup', {
      body: { name: 'A', email: 'short@test.krikbuzz.local', password: '1234567' },
    });
    assert.equal(shortPw.status, 400);

    const longAsciiPw = await request('POST', '/api/auth/signup', {
      body: {
        name: 'A',
        email: 'long@test.krikbuzz.local',
        password: 'a'.repeat(73),
      },
    });
    assert.equal(longAsciiPw.status, 400);

    // 25 4-byte emoji = 25 characters, 100 UTF-8 bytes (> 72 bytes)
    const longUtf8Pw = await request('POST', '/api/auth/signup', {
      body: {
        name: 'A',
        email: 'utf8@test.krikbuzz.local',
        password: '🏏'.repeat(25),
      },
    });
    assert.equal(longUtf8Pw.status, 400);
  });

  it('Test 3: Successful login returns HTTP 200 with JWT and safe user', async () => {
    const res = await request('POST', '/api/auth/login', {
      body: {
        email: `  ${FAN_EMAIL.toUpperCase()}  `,
        password: VALID_PASSWORD,
      },
    });

    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
    assert.ok(typeof res.json.token === 'string' && res.json.token.split('.').length === 3);
    assert.equal(res.json.user.id, fanUserId);
    assert.equal(res.json.user.email, FAN_EMAIL);
    assert.equal(res.json.user.role, 'fan');
    assert.equal(res.json.user.passwordHash, undefined);
    fanToken = res.json.token;
  });

  it('Test 4: Incorrect password returns HTTP 401', async () => {
    const res = await request('POST', '/api/auth/login', {
      body: { email: FAN_EMAIL, password: 'WrongPassword123!' },
    });
    assert.equal(res.status, 401);
    assert.equal(res.json.success, false);
  });

  it('Test 5: Missing token returns HTTP 401', async () => {
    const res = await request('GET', '/api/auth/me');
    assert.equal(res.status, 401);
    assert.equal(res.json.success, false);
  });

  it('Test 6: Invalid token returns HTTP 401', async () => {
    const res1 = await request('GET', '/api/auth/me', {
      headers: { Authorization: 'Bearer invalid.jwt.token' },
    });
    assert.equal(res1.status, 401);

    const { secret } = getJwtConfig();
    const wrongAlgToken = jwt.sign({ sub: fanUserId }, secret, {
      algorithm: 'HS512',
      expiresIn: '1h',
    });
    const res2 = await request('GET', '/api/auth/me', {
      headers: { Authorization: `Bearer ${wrongAlgToken}` },
    });
    assert.equal(res2.status, 401);
  });

  it('Test 7: Expired token returns HTTP 401', async () => {
    const { secret, algorithm } = getJwtConfig();
    const expiredToken = jwt.sign({ sub: fanUserId }, secret, {
      algorithm,
      expiresIn: -10,
    });
    const res = await request('GET', '/api/auth/me', {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    assert.equal(res.status, 401);
  });

  it('Test 8: Fan accesses /api/auth/me returns HTTP 200 without passwordHash', async () => {
    const res = await request('GET', '/api/auth/me', {
      headers: { Authorization: `Bearer ${fanToken}` },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
    assert.equal(res.json.user.email, FAN_EMAIL);
    assert.equal(res.json.user.role, 'fan');
    assert.equal(res.json.user.passwordHash, undefined);
  });

  it('Test 9: Fan accesses admin-only route returns HTTP 403', async () => {
    const res = await request('GET', '/api/auth/admin-test', {
      headers: { Authorization: `Bearer ${fanToken}` },
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.success, false);
  });

  it('Deleted user attempting to use an existing token returns HTTP 401', async () => {
    const signupRes = await request('POST', '/api/auth/signup', {
      body: {
        name: 'Temp User',
        email: DELETED_USER_EMAIL,
        password: VALID_PASSWORD,
      },
    });
    assert.equal(signupRes.status, 201);

    const loginRes = await request('POST', '/api/auth/login', {
      body: { email: DELETED_USER_EMAIL, password: VALID_PASSWORD },
    });
    assert.equal(loginRes.status, 200);

    await User.deleteOne({ _id: signupRes.json.user.id });

    const meRes = await request('GET', '/api/auth/me', {
      headers: { Authorization: `Bearer ${loginRes.json.token}` },
    });
    assert.equal(meRes.status, 401);
  });

  it('Test 10 & Admin Provisioning: seedAdmin is idempotent and admin accesses admin-only route (HTTP 200)', async () => {
    const seedScript = path.resolve(__dirname, '../scripts/seedAdmin.js');
    const env = {
      ...process.env,
      ADMIN_NAME: 'Test Provisioned Admin',
      ADMIN_EMAIL: SEED_ADMIN_EMAIL,
      ADMIN_PASSWORD: VALID_PASSWORD,
    };

    // First run creates admin
    const run1 = await execFileAsync(process.execPath, [seedScript], { env });
    assert.match(run1.stdout, /Admin account created successfully/);
    assert.equal(run1.stdout.includes(VALID_PASSWORD), false);

    // Second run is idempotent and does not overwrite or fail
    const run2 = await execFileAsync(process.execPath, [seedScript], { env });
    assert.match(run2.stdout, /Admin account already exists/);
    assert.equal(run2.stdout.includes(VALID_PASSWORD), false);

    // Login as seeded admin
    const loginRes = await request('POST', '/api/auth/login', {
      body: { email: SEED_ADMIN_EMAIL, password: VALID_PASSWORD },
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.json.user.role, 'admin');
    assert.equal(loginRes.json.user.passwordHash, undefined);

    // Access admin-only route
    const adminRes = await request('GET', '/api/auth/admin-test', {
      headers: { Authorization: `Bearer ${loginRes.json.token}` },
    });
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.json.success, true);
    assert.equal(adminRes.json.user.role, 'admin');
  });
});
