const express = require('express');

const VALID_FEED_MODES = new Set(['auto', 'live', 'api', 'public', 'simulator', 'manual']);

function createDataAndSchedulerRouter({ stateManager, feed, autoRunner, chatPoller } = {}) {
  const router = express.Router();

  // === Feed Routes ===
  router.get('/api/feed/status', (_req, res) => {
    if (!feed) {
      return res.status(503).json({ ok: false, error: 'Feed service unavailable' });
    }
    try {
      return res.json({
        ok: true,
        feed: feed.getStatus(),
        providerMeta: stateManager?.providerMeta ? { ...stateManager.providerMeta } : null
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  router.post('/api/feed/mode', async (req, res) => {
    if (!feed) {
      return res.status(503).json({ ok: false, error: 'Feed service unavailable' });
    }
    const mode = req.body?.mode;
    if (typeof mode !== 'string' || !VALID_FEED_MODES.has(mode)) {
      return res.status(400).json({
        ok: false,
        error: `Invalid mode. Expected one of: ${Array.from(VALID_FEED_MODES).join(', ')}`
      });
    }
    try {
      const status = await feed.setMode(mode);
      return res.json({ ok: true, feed: status });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  router.post('/api/feed/configure', async (req, res) => {
    if (!feed) {
      return res.status(503).json({ ok: false, error: 'Feed service unavailable' });
    }
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ ok: false, error: 'Configuration payload must be a JSON object' });
    }
    try {
      const fn = typeof feed.configure === 'function' ? feed.configure.bind(feed) : feed.configureApi.bind(feed);
      const status = await fn(req.body);
      return res.json({ ok: true, feed: status });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  // === Scheduler Routes ===
  router.get('/api/scheduler/status', (_req, res) => {
    if (!autoRunner) {
      return res.status(503).json({ ok: false, error: 'Scheduler service unavailable' });
    }
    try {
      return res.json({
        ok: true,
        scheduler: autoRunner.getStatus(),
        schedulerMeta: stateManager?.schedulerMeta ? { ...stateManager.schedulerMeta } : null
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  router.post('/api/scheduler/toggle', async (req, res) => {
    if (!autoRunner) {
      return res.status(503).json({ ok: false, error: 'Scheduler service unavailable' });
    }
    try {
      const body = req.body || {};
      const next = typeof body.enabled === 'boolean' ? body.enabled : !autoRunner.getStatus().enabled;
      const status = await autoRunner.setEnabled(next);
      return res.json({ ok: true, enabled: next, scheduler: status });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  router.post('/api/scheduler/lock', async (req, res) => {
    if (!autoRunner && !stateManager) {
      return res.status(503).json({ ok: false, error: 'Scheduler and state services unavailable' });
    }
    try {
      const body = req.body || {};
      const raw = body.locked !== undefined ? body.locked : body.manualLock;
      const currentLocked = autoRunner
        ? Boolean(autoRunner.getStatus().manualLock)
        : Boolean(stateManager?.schedulerMeta?.manualLock);
      const next = typeof raw === 'boolean' ? raw : !currentLocked;

      let status = null;
      if (autoRunner && typeof autoRunner.setManualLock === 'function') {
        status = await autoRunner.setManualLock(next);
      }
      if (stateManager && typeof stateManager.setManualLock === 'function') {
        stateManager.setManualLock(next);
      }
      return res.json({ ok: true, locked: next, scheduler: status });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  router.post('/api/scheduler/scan', async (_req, res) => {
    if (!autoRunner) {
      return res.status(503).json({ ok: false, error: 'Scheduler service unavailable' });
    }
    try {
      const scanFn = typeof autoRunner.scanNow === 'function'
        ? autoRunner.scanNow.bind(autoRunner)
        : typeof autoRunner.scanOnce === 'function'
          ? autoRunner.scanOnce.bind(autoRunner)
          : autoRunner.scan.bind(autoRunner);
      const result = await scanFn();
      return res.json({ ok: true, result, scheduler: autoRunner.getStatus() });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  // === Chat Poller Routes ===
  router.get('/api/chat/status', (_req, res) => {
    if (!chatPoller) {
      return res.status(503).json({ ok: false, error: 'Chat poller service unavailable' });
    }
    try {
      return res.json({
        ok: true,
        chat: chatPoller.getStatus(),
        chatPollMeta: stateManager?.chatPollMeta ? { ...stateManager.chatPollMeta } : null,
        poll: stateManager?.state?.poll || null
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  router.post('/api/chat/configure', async (req, res) => {
    if (!chatPoller) {
      return res.status(503).json({ ok: false, error: 'Chat poller service unavailable' });
    }
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ ok: false, error: 'Configuration payload must be a JSON object' });
    }
    try {
      const status = await chatPoller.configure(req.body);
      return res.json({ ok: true, chat: status });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  router.post('/api/chat/simulate-vote', async (req, res) => {
    if (!chatPoller && !stateManager) {
      return res.status(503).json({ ok: false, error: 'Chat poller and state services unavailable' });
    }
    try {
      const body = req.body || {};
      const hasOption = body.option !== undefined && body.option !== null && String(body.option).trim() !== '';
      const hasText = typeof body.message === 'string' || typeof body.text === 'string';
      if (!hasOption && !hasText) {
        return res.status(400).json({ ok: false, error: 'Must provide a valid option (1/2/A/B) or message/text' });
      }

      let result;
      if (hasText && chatPoller && typeof chatPoller.processMessage === 'function') {
        result = chatPoller.processMessage({
          text: body.text ?? body.message,
          channelId: body.channelId || body.voterId || body.author || null
        });
      } else if (chatPoller && typeof chatPoller.simulateVote === 'function') {
        result = chatPoller.simulateVote(body);
      } else {
        result = stateManager.votePoll(body.option, body.voterId || body.channelId || 1);
      }

      if (result && (result.reason === 'invalid_option' || result.reason === 'invalid_vote' || result.reason === 'not_a_vote')) {
        return res.status(400).json({
          ok: false,
          error: `Vote rejected: ${result.reason}`,
          result
        });
      }

      return res.json({
        ok: true,
        result,
        poll: stateManager?.state?.poll || null,
        chat: chatPoller?.getStatus?.() || null
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  return router;
}

module.exports = { createDataAndSchedulerRouter };
