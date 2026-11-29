const express = require('express');
const { VALID_LANGUAGES } = require('../commentary/aiCommentary');
const { SUPPORTED_SFX } = require('../audio/broadcastAudioMixer');

const VALID_PROFILES = ['landscape', 'vertical'];
const VALID_LAYOUTS = ['landscape', 'vertical', '16x9', '9x16'];

function createStreamingAndAudioRouter({ stateManager, commentary, audioMixer, rtmpStreamer } = {}) {
  const router = express.Router();

  // --- RTMP Endpoints ---
  router.get('/api/rtmp/status', (_req, res) => {
    if (!rtmpStreamer) {
      return res.status(503).json({ ok: false, error: 'RTMP streamer not configured' });
    }
    return res.json({ ok: true, rtmp: rtmpStreamer.getStatus() });
  });

  router.post('/api/rtmp/start', (req, res) => {
    if (!rtmpStreamer) {
      return res.status(503).json({ ok: false, error: 'RTMP streamer not configured' });
    }
    const { profile = 'landscape', targets } = req.body || {};
    if (!VALID_PROFILES.includes(profile)) {
      return res.status(400).json({
        ok: false,
        error: `Invalid profile '${profile}'. Expected 'landscape' or 'vertical'.`
      });
    }
    if (targets !== undefined && !Array.isArray(targets)) {
      return res.status(400).json({ ok: false, error: 'targets must be an array when provided.' });
    }
    const status = rtmpStreamer.startStream(profile, targets);
    return res.json({ ok: true, rtmp: status });
  });

  router.post('/api/rtmp/stop', (req, res) => {
    if (!rtmpStreamer) {
      return res.status(503).json({ ok: false, error: 'RTMP streamer not configured' });
    }
    const { profile = 'landscape' } = req.body || {};
    if (profile === 'all') {
      const status = typeof rtmpStreamer.stopAll === 'function'
        ? rtmpStreamer.stopAll()
        : (rtmpStreamer.stopStream('landscape'), rtmpStreamer.stopStream('vertical'));
      return res.json({ ok: true, rtmp: status });
    }
    if (!VALID_PROFILES.includes(profile)) {
      return res.status(400).json({
        ok: false,
        error: `Invalid profile '${profile}'. Expected 'landscape', 'vertical', or 'all'.`
      });
    }
    const status = rtmpStreamer.stopStream(profile);
    return res.json({ ok: true, rtmp: status });
  });

  router.post('/api/rtmp/dry-run', async (req, res) => {
    if (!rtmpStreamer || typeof rtmpStreamer.runDryRun !== 'function') {
      return res.status(503).json({ ok: false, error: 'RTMP dry-run not configured' });
    }

    const {
      layout = 'landscape',
      durationSec = 6,
      includeTtsText = true,
      language = 'ur',
      sfxType,
      sfxEvent,
      outputPath
    } = req.body || {};

    if (!VALID_LAYOUTS.includes(layout)) {
      return res.status(400).json({
        ok: false,
        error: `Invalid layout '${layout}'. Expected one of ${VALID_LAYOUTS.join(', ')}.`
      });
    }

    const dur = Number(durationSec);
    if (!Number.isFinite(dur) || dur < 2 || dur > 30) {
      return res.status(400).json({
        ok: false,
        error: 'durationSec must be a number between 2 and 30.'
      });
    }

    if (language !== 'ur' && language !== 'en') {
      return res.status(400).json({
        ok: false,
        error: `Invalid language '${language}'. Expected 'ur' or 'en'.`
      });
    }

    const chosenSfx = sfxEvent !== undefined ? sfxEvent : sfxType;
    if (chosenSfx !== undefined && chosenSfx !== null) {
      const normalizedSfx = String(chosenSfx).trim().toUpperCase();
      if (!SUPPORTED_SFX.includes(normalizedSfx)) {
        return res.status(400).json({
          ok: false,
          error: `Unsupported SFX '${chosenSfx}'. Expected one of ${SUPPORTED_SFX.join(', ')}.`
        });
      }
    }

    try {
      const dryRun = await rtmpStreamer.runDryRun({
        outputPath,
        durationSec: dur,
        layout,
        includeTtsText,
        language,
        sfxEvent: chosenSfx !== undefined ? chosenSfx : 'SIX',
        audioMixer,
        commentary
      });
      return res.json({ ok: true, dryRun });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err && err.message ? err.message : 'Dry-run failed'
      });
    }
  });

  // --- Audio & TTS Endpoints ---
  router.get('/api/audio/status', (_req, res) => {
    return res.json({
      ok: true,
      audio: audioMixer && typeof audioMixer.getStatus === 'function' ? audioMixer.getStatus() : null,
      commentary: commentary && typeof commentary.getStatus === 'function' ? commentary.getStatus() : null
    });
  });

  router.post('/api/audio/test-tts', async (req, res) => {
    if (!commentary || typeof commentary.synthesizeText !== 'function') {
      return res.status(503).json({ ok: false, error: 'Commentary TTS engine not configured' });
    }

    const { text, language = 'ur', enqueue = true } = req.body || {};
    if (language !== 'ur' && language !== 'en') {
      return res.status(400).json({
        ok: false,
        error: `Invalid language '${language}'. Expected 'ur' or 'en'.`
      });
    }

    const finalText = typeof text === 'string' && text.trim()
      ? text.trim()
      : (language === 'ur'
        ? 'شاندار چھکا! پاکستان کا زبردست شاٹ!'
        : 'Cracking boundary! Brilliant timing through the covers!');

    try {
      const synthesis = await commentary.synthesizeText(finalText, language, {
        enqueue: Boolean(enqueue),
        priority: 'high'
      });
      return res.json({
        ok: true,
        synthesis,
        enqueued: Boolean(enqueue && audioMixer)
      });
    } catch (err) {
      return res.status(502).json({
        ok: false,
        error: err && err.message ? err.message : 'edge-tts synthesis failed'
      });
    }
  });

  router.post('/api/audio/sfx', (req, res) => {
    if (!audioMixer || typeof audioMixer.triggerSfx !== 'function') {
      return res.status(503).json({ ok: false, error: 'Audio mixer not configured' });
    }

    const rawType = req.body?.type || req.body?.sfx;
    const normalized = String(rawType || '').trim().toUpperCase();
    if (!SUPPORTED_SFX.includes(normalized)) {
      return res.status(400).json({
        ok: false,
        error: `Invalid SFX type '${rawType || ''}'. Expected one of ${SUPPORTED_SFX.join(', ')}.`
      });
    }

    audioMixer.triggerSfx(normalized);
    return res.json({
      ok: true,
      type: normalized,
      audio: audioMixer.getStatus()
    });
  });

  // --- Commentary Language Endpoint ---
  router.post('/api/commentary/language', (req, res) => {
    const language = req.body?.language;
    if (!VALID_LANGUAGES.includes(language)) {
      return res.status(400).json({
        ok: false,
        error: `Invalid commentary language '${language || ''}'. Expected one of ${VALID_LANGUAGES.join(', ')}.`
      });
    }

    if (stateManager && typeof stateManager.setCommentaryLanguage === 'function') {
      stateManager.setCommentaryLanguage(language);
    } else if (commentary && typeof commentary.setLanguage === 'function') {
      commentary.setLanguage(language);
    }

    return res.json({ ok: true, language });
  });

  return router;
}

module.exports = { createStreamingAndAudioRouter };
