const express = require('express');

function createMatchManagerRouter({ matchManager, stateManager, autoRunner, chatPoller } = {}) {
  const router = express.Router();

  router.get('/api/manager/matches', async (_req, res) => {
    try {
      const matches = await matchManager.listAvailableMatches();
      res.json({
        ok: true,
        count: matches.length,
        activeMatchId: stateManager?.state?.id || null,
        manualLock: Boolean(autoRunner?.manualLock),
        priorityTokens: autoRunner?.priorityTokens || [],
        youtubeVideoId: chatPoller?.videoId || '',
        matches
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  router.post('/api/manager/select', async (req, res) => {
    try {
      const { matchId, lock = true, overrides = {} } = req.body || {};
      if (!matchId) return res.status(400).json({ ok: false, error: 'matchId is required' });
      const result = await matchManager.selectLiveMatch(matchId, { lock, overrides });
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  router.post('/api/manager/params', (req, res) => {
    try {
      const result = matchManager.updateMatchParams(req.body || {});
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  router.post('/api/manager/custom-match', (req, res) => {
    try {
      const result = matchManager.createCustomMatch(req.body || {});
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  router.post('/api/manager/autonomous', async (_req, res) => {
    try {
      const result = await matchManager.releaseToAutonomous();
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  return router;
}

module.exports = { createMatchManagerRouter };
