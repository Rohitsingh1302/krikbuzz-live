const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

require('dotenv').config({
  path: path.resolve(__dirname, '../../.env'),
  quiet: true,
});

const { moderateChatMessage, generateBallCommentary } = require('../services/gemini');

const runLiveGeminiTests = process.env.RUN_GEMINI_INTEGRATION === '1';

describe(
  'Live Gemini integration (real API requests)',
  { skip: !runLiveGeminiTests },
  () => {
    it('moderates a normal message as allowed and abusive text as disallowed', async () => {
      assert.equal(await moderateChatMessage('The match has been exciting so far.'), true);
      assert.equal(
        await moderateChatMessage('You are an idiot. Shut up.'),
        false
      );
    });

    it('generates commentary from actual supplied ball fields', async () => {
      const commentary = await generateBallCommentary({
        overNumber: 3,
        ballNumber: 2,
        batter: 'Integration Batter',
        bowler: 'Integration Bowler',
        runs: 4,
        extras: 0,
        extraType: 'none',
        wickets: 0,
        wicketType: 'none',
      });

      assert.equal(typeof commentary, 'string');
      assert.ok(commentary.length > 0);
      assert.ok(commentary.length <= 180);
      assert.equal(commentary.includes('\n'), false);
    });
  }
);
