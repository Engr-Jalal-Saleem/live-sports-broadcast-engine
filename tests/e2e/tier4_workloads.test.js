'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  REPO_ROOT,
  startServer,
  api,
  connectWs,
  probeMedia,
  detectAudioVolume,
  measureLoudness,
  readPngDimensions,
  inspectPageWithChrome,
  resolveRepoPath,
  containsUrduScript
} = require('./helpers/harness');

describe('Tier 4 — Real-World Broadcast Workloads, Chrome RTL & Media QA', () => {
  let server;
  let tmpDir;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-live-sports-tier4-'));
    server = await startServer();
  });

  after(async () => {
    if (server) await server.stop();
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  });

  it('1. Full simulated multi-ball over + live chat votes with 5 concurrent WebSocket clients fan-out', async () => {
    await api(server.baseUrl, 'POST', '/api/preset/reset');

    const clients = await Promise.all(
      Array.from({ length: 5 }, () => connectWs(server.wsUrl))
    );

    try {
      const sequence = [
        { runs: 1 },
        { runs: 4 },
        { runs: 0, extra: 'WD' },
        { runs: 6 },
        { runs: 0, isWicket: true },
        { runs: 2 },
        { runs: 1, extra: 'NB' },
        { runs: 0 },
        { runs: 4 }
      ];
      // Starting at 144/3 (32.2):
      // +1 (32.3), +4 (32.4), +1 WD (32.4), +6 (32.5), W (33.0), +2 (33.1), +2 NB (33.1), +0 (33.2), +4 (33.3)
      // Total runs = 144 + 1 + 4 + 1 + 6 + 0 + 2 + 2 + 0 + 4 = 164, wickets = 4, overs = 33.3
      const expectedRuns = 164;
      const expectedWickets = 4;
      const expectedOvers = '33.3';

      const finalWaiters = clients.map((c) =>
        c.waitForMessage(
          (m) =>
            m?.type === 'state' &&
            m?.data?.match?.teams?.batting?.runs === expectedRuns &&
            m?.data?.match?.derived?.oversText === expectedOvers,
          10000
        )
      );

      for (const ball of sequence) {
        const res = await api(server.baseUrl, 'POST', '/api/ball', ball);
        assert.equal(res.status, 200);
      }

      // Interleave live chat votes
      const voteRes = await api(server.baseUrl, 'POST', '/api/chat/simulate-vote', {
        message: '1',
        channelId: 'tier4-fan-1'
      });
      assert.equal(voteRes.status, 200);

      const finalStates = await Promise.all(finalWaiters);
      for (const msg of finalStates) {
        assert.equal(msg.data.match.teams.batting.runs, expectedRuns);
        assert.equal(msg.data.match.teams.batting.wickets, expectedWickets);
        assert.equal(msg.data.match.derived.oversText, expectedOvers);
      }

      const state = (await api(server.baseUrl, 'GET', '/api/state')).json;
      const urCommentary =
        state.lastBallEvent?.commentaryUr || state.commentary?.latest?.ur || '';
      assert.ok(containsUrduScript(urCommentary), 'Latest commentary should include pure Urdu script');
    } finally {
      await Promise.all(clients.map((c) => c.close()));
    }
  });

  it('2. Headless Chrome CDP renders /broadcast/16x9 (1920x1080), /broadcast/9x16 (1080x1920) & /operator with Urdu RTL and zero JS errors', async () => {
    await api(server.baseUrl, 'POST', '/api/preset/reset');
    // Trigger a SIX so bilingual commentary & stinger are populated
    await api(server.baseUrl, 'POST', '/api/ball', { runs: 6 });

    const views = [
      { route: '/broadcast/16x9', width: 1920, height: 1080, requireUrduRtl: true },
      { route: '/broadcast/9x16', width: 1080, height: 1920, requireUrduRtl: true },
      { route: '/operator', width: 1440, height: 900, requireUrduRtl: false }
    ];

    for (const view of views) {
      const shotPath = path.join(
        tmpDir,
        `${view.route.replace(/[^a-z0-9]/gi, '_')}_${view.width}x${view.height}.png`
      );
      const report = await inspectPageWithChrome(`${server.baseUrl}${view.route}`, {
        width: view.width,
        height: view.height,
        screenshotPath: shotPath,
        waitMs: 2500
      });

      assert.equal(
        report.pageExceptions.length,
        0,
        `Uncaught JS exceptions on ${view.route}: ${JSON.stringify(report.pageExceptions)}`
      );
      assert.equal(
        report.consoleErrors.length,
        0,
        `Console errors on ${view.route}: ${JSON.stringify(report.consoleErrors)}`
      );

      assert.ok(report.screenshotDimensions, `Missing screenshot dimensions for ${view.route}`);
      assert.equal(report.screenshotDimensions.width, view.width);
      assert.equal(report.screenshotDimensions.height, view.height);
      assert.ok(
        report.screenshotDimensions.sizeBytes > 10240,
        `Screenshot for ${view.route} is suspiciously small (${report.screenshotDimensions.sizeBytes} bytes)`
      );

      if (view.requireUrduRtl) {
        assert.equal(report.dom.hasRtl, true, `${view.route} must render RTL Urdu elements (dir="rtl" / direction:rtl)`);
        assert.equal(report.dom.hasUrduText, true, `${view.route} must render visible pure Urdu Unicode characters`);
        const hasUrduFont =
          Boolean(report.dom.fontChecks?.nastaliq) ||
          Boolean(report.dom.fontChecks?.naskh) ||
          (report.dom.loadedFonts || []).some((f) => /noto\s*(nastaliq|naskh)/i.test(f));
        assert.equal(
          hasUrduFont,
          true,
          `${view.route} must have Noto Nastaliq Urdu or Noto Naskh Arabic font available (loaded: ${JSON.stringify(report.dom.loadedFonts)})`
        );
      }
    }
  });

  it('3. Programmatic thumbnail generator produces verified 1280x720 PNG assets', async () => {
    const genRes = await api(server.baseUrl, 'POST', '/api/thumbnails/generate', {}, { timeoutMs: 30000 });
    assert.equal(genRes.status, 200, `Expected 200 on /api/thumbnails/generate, got ${genRes.status}`);

    const listRes = await api(server.baseUrl, 'GET', '/api/thumbnails/list');
    assert.equal(listRes.status, 200);
    const thumbs = listRes.json?.thumbnails || listRes.json?.files || listRes.json?.items || [];
    assert.ok(Array.isArray(thumbs) && thumbs.length > 0, 'Expected generated thumbnails');

    let found1280x720 = false;
    for (const item of thumbs) {
      const p = resolveRepoPath(typeof item === 'string' ? item : item.path || item.filePath || item.file);
      assert.ok(fs.existsSync(p), `Thumbnail missing on disk: ${p}`);
      const dims = readPngDimensions(p);
      assert.ok(dims.sizeBytes > 5120, `Thumbnail PNG too small: ${dims.sizeBytes} bytes`);
      if (dims.width === 1280 && dims.height === 720) {
        found1280x720 = true;
      }
    }
    assert.equal(found1280x720, true, 'Expected at least one 1280x720 YouTube/Facebook Live thumbnail PNG');
  });

  it('4. Auto-highlight 9:16 clip meets 1080x1920 30fps H.264/AAC <=55s + .en_US.srt + clip_manifest.json spec', async () => {
    const clipRes = await api(
      server.baseUrl,
      'POST',
      '/api/highlights/clip',
      { eventType: 'SIX', durationSec: 5 },
      { timeoutMs: 35000 }
    );
    assert.equal(clipRes.status, 200, `Expected 200 on /api/highlights/clip, got ${clipRes.status}`);

    const clip = clipRes.json?.clip || clipRes.json;
    const videoPath = resolveRepoPath(clip.videoPath || clip.mp4Path || clip.filePath || clip.path);
    assert.ok(fs.existsSync(videoPath), `Highlight clip not found: ${videoPath}`);

    const probe = await probeMedia(videoPath);
    assert.ok(probe.videoStream, 'Highlight clip missing video stream');
    assert.equal(probe.videoStream.codec_name, 'h264');
    assert.equal(probe.videoStream.width, 1080);
    assert.equal(probe.videoStream.height, 1920);
    assert.ok(probe.fps >= 29 && probe.fps <= 31, `Expected ~30fps highlight clip, got ${probe.fps}`);
    assert.ok(probe.audioStream, 'Highlight clip missing audio stream');
    assert.equal(probe.audioStream.codec_name, 'aac');
    assert.ok(probe.durationSec >= 1 && probe.durationSec <= 55, `Duration must be <=55s, got ${probe.durationSec}s`);

    const srtPath = clip.srtPath ? resolveRepoPath(clip.srtPath) : videoPath.replace(/\.mp4$/i, '.en_US.srt');
    assert.ok(fs.existsSync(srtPath), `Expected .en_US.srt caption file at ${srtPath}`);
    const srtContent = fs.readFileSync(srtPath, 'utf8');
    assert.match(srtContent, /-->/, 'SRT file must contain valid timestamp cues');

    const manifestPath = path.join(REPO_ROOT, 'highlights', 'clip_manifest.json');
    assert.ok(fs.existsSync(manifestPath), `Expected clip_manifest.json at ${manifestPath}`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.ok(Array.isArray(manifest) || Array.isArray(manifest.clips), 'clip_manifest.json must contain clips array');
  });

  it('5. Live A/V RTMP dry-run FLV passes ffprobe 30fps H.264/AAC, volumedetect non-silent, and -16 LUFS loudness check', async () => {
    const dryRes = await api(
      server.baseUrl,
      'POST',
      '/api/rtmp/dry-run',
      { durationSec: 5, profile: 'landscape' },
      { timeoutMs: 45000 }
    );
    assert.equal(dryRes.status, 200, `Expected 200 on /api/rtmp/dry-run, got ${dryRes.status}: ${dryRes.text}`);

    const outPath = resolveRepoPath(
      dryRes.json?.outputPath ||
        dryRes.json?.filePath ||
        dryRes.json?.file ||
        dryRes.json?.files?.[0] ||
        dryRes.json?.outputs?.[0]?.path
    );
    assert.ok(outPath && fs.existsSync(outPath), `RTMP dry-run output file not found: ${outPath}`);

    const probe = await probeMedia(outPath);
    assert.ok(probe.videoStream, 'Dry-run must have video stream');
    assert.equal(probe.videoStream.codec_name, 'h264');
    assert.equal(probe.videoStream.pix_fmt, 'yuv420p');
    assert.ok(probe.fps >= 28 && probe.fps <= 32, `Expected CFR ~30fps, got ${probe.fps}`);

    assert.ok(probe.audioStream, 'Dry-run must have audio stream');
    assert.equal(probe.audioStream.codec_name, 'aac');
    assert.equal(String(probe.audioStream.sample_rate), '48000');
    assert.equal(Number(probe.audioStream.channels), 2);

    const vol = await detectAudioVolume(outPath);
    assert.ok(vol.meanVolumeDb !== null && vol.meanVolumeDb > -60, `Audio appears silent: mean=${vol.meanVolumeDb} dB`);
    assert.ok(vol.maxVolumeDb !== null && vol.maxVolumeDb <= 0.0, `Audio clips above 0 dB: max=${vol.maxVolumeDb} dB`);

    const lufs = await measureLoudness(outPath);
    assert.ok(Number.isFinite(lufs.inputI), `loudnorm failed to measure integrated LUFS: ${JSON.stringify(lufs)}`);
    assert.ok(
      lufs.inputI >= -26 && lufs.inputI <= -10,
      `Expected broadcast loudness near -16 LUFS (acceptable [-26, -10] for short sample), got ${lufs.inputI} LUFS`
    );
  });
});
