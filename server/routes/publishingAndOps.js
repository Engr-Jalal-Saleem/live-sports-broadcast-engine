const express = require('express');

function createPublishingAndOpsRouter({
  stateManager,
  publishingPackager,
  highlightClipper,
  sheetsTracker,
  rtmpStreamer,
  audioMixer
} = {}) {
  const router = express.Router();

  router.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      uptimeSec: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      matchId: stateManager?.state?.id || null
    });
  });

  router.get('/api/publishing/status', (_req, res) => {
    res.json({ ok: true, publishing: publishingPackager.getStatus() });
  });

  router.post('/api/publishing/generate', async (_req, res) => {
    try {
      const pkg = await publishingPackager.generateMatchPackage(stateManager.state);
      res.json({ ok: true, package: pkg });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  router.get('/api/highlights/status', (_req, res) => {
    res.json({ ok: true, highlights: highlightClipper.getStatus() });
  });

  router.post('/api/highlights/clip-now', async (req, res) => {
    try {
      const eventType = String(req.body?.eventType || 'six').toLowerCase();
      const topComm = stateManager.commentaryFeed?.[0] || {};
      const ballEvent = stateManager.lastBallEvent || {
        id: `manual-clip-${Date.now()}`,
        isSix: eventType === 'six',
        isWicket: eventType === 'wicket',
        isFour: eventType === 'four',
        isFinalOver: false,
        commentaryEn: topComm.en || `${stateManager.state.teams.batting.name} ${stateManager.state.teams.batting.runs}-${stateManager.state.teams.batting.wickets}`,
        commentaryUr: topComm.ur || ''
      };
      const result = await highlightClipper.createHighlightClip(ballEvent, stateManager.state, {
        durationSec: Number(req.body?.durationSec || 6)
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  router.get('/api/sheets/status', (_req, res) => {
    res.json({ ok: true, sheets: sheetsTracker.getStatus() });
  });

  router.post('/api/sheets/sync-kpi', async (_req, res) => {
    try {
      const snap = stateManager.getSnapshot();
      const resSync = await sheetsTracker.logKpiSnapshot(
        snap,
        rtmpStreamer?.getStatus?.() || {},
        audioMixer?.getStatus?.() || {}
      );
      res.json({ ok: true, sync: resSync, sheets: sheetsTracker.getStatus() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  return router;
}

module.exports = { createPublishingAndOpsRouter };
