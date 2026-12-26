const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const gemini = require('../services/gemini');

const router = express.Router();

router.get('/ai/commentary/quota', requireAuth, requireRole('admin'), (req, res) => {
  return res.status(200).json({
    success: true,
    circuit: gemini.getQuotaCircuitState(),
  });
});

router.post('/ai/commentary/quota/reset', requireAuth, requireRole('admin'), (req, res) => {
  return res.status(200).json({
    success: true,
    circuit: gemini.resetQuotaCircuit(),
  });
});

module.exports = router;
