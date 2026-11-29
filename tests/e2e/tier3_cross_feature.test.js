'use strict';

const fs = require('fs');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  startServer,
  api,
  connectWs,
  probeMedia,
  detectAudioVolume,
  resolveRepoPath,
  containsUrduScript
} = require('./helpers/harness');

describe('Tier 3 — Cross-Feature Workflows & Integration', () => {
  let server;

  before(async () => {
    server = await startServer();
  });

  after(async () => {
    if (server) await server.stop();
  });

  it('1. Manual override 6/W with scheduler manualLock triggers WS update, bilingual commentary, SFX, and highlight clip', async () => {
    await api(server.baseUrl, 'POST', '/api/preset/reset');

    const lockRes = await api(server.baseUrl, 'POST', '/api/scheduler/lock', { manualLock: true });
    assert.equal(lockRes.status, 200, `Expected 200 on /api/scheduler/lock, got ${lockRes.status}`);

    const wsClient = await connectWs(server.wsUrl);
    try {
      const wsPromise = wsClient.waitForMessage(
        (m) => m?.type === 'state' && m?.data?.match?.teams?.batting?.runs === 150,
        5000
      );

      const sixRes = await api(server.baseUrl, 'POST', '/api/ball', { runs: 6 });
      assert.equal(sixRes.status, 200);
      assert.equal(sixRes.json?.result?.stinger?.type, 'SIX');

      const wsMsg = await wsPromise;
      assert.equal(wsMsg.data.match.teams.batting.runs, 150);

      const urText =
        sixRes.json?.result?.commentary?.ur ||
        wsMsg.data.lastBallEvent?.commentaryUr ||
        wsMsg.data.commentary?.latest?.ur ||
        '';
      assert.ok(containsUrduScript(urText), `Expected Urdu script commentary on SIX, got "${urText}"`);

      const sfxRes = await api(server.baseUrl, 'POST', '/api/audio/sfx', { type: 'SIX' });
      assert.equal(sfxRes.status, 200);
      assert.equal(sfxRes.json?.ok, true);

      const clipRes = await api(
        server.baseUrl,
        'POST',
        '/api/highlights/clip',
        { eventType: 'SIX', durationSec: 4 },
        { timeoutMs: 30000 }
      );
      assert.equal(clipRes.status, 200);
      assert.equal(clipRes.json?.ok, true);

      const kpiRes = await api(server.baseUrl, 'POST', '/api/kpi/sync', { event: 'tier3_six_chain' });
      assert.equal(kpiRes.status, 200);
      assert.equal(kpiRes.json?.ok, true);
    } finally {
      await wsClient.close();
      await api(server.baseUrl, 'POST', '/api/scheduler/lock', { manualLock: false });
    }
  });

  it('2. Scheduler manualLock + scan preserves active match while SEO & thumbnails stay consistent with active teams', async () => {
    await api(server.baseUrl, 'POST', '/api/preset/reset');
    const beforeMatchId = (await api(server.baseUrl, 'GET', '/api/state')).json.match.id;

    const lockRes = await api(server.baseUrl, 'POST', '/api/scheduler/lock', { manualLock: true });
    assert.equal(lockRes.status, 200);

    const scanRes = await api(server.baseUrl, 'POST', '/api/scheduler/scan');
    assert.equal(scanRes.status, 200);

    const afterMatchId = (await api(server.baseUrl, 'GET', '/api/state')).json.match.id;
    assert.equal(afterMatchId, beforeMatchId, 'manualLock must prevent scheduler scan from overwriting active match');

    const seoRes = await api(server.baseUrl, 'POST', '/api/seo/generate');
    assert.equal(seoRes.status, 200);
    const seoText = JSON.stringify(seoRes.json);
    assert.match(seoText, /pakistan|pak-a/i, 'SEO output must reference active batting team');
    assert.match(seoText, /sri lanka|sl-a/i, 'SEO output must reference active bowling team');

    const thumbRes = await api(server.baseUrl, 'POST', '/api/thumbnails/generate', {}, { timeoutMs: 30000 });
    assert.equal(thumbRes.status, 200);
    assert.equal(thumbRes.json?.ok, true);

    await api(server.baseUrl, 'POST', '/api/scheduler/lock', { manualLock: false });
  });

  it('3. Live chat poll vote propagates simultaneously to multiple WebSocket clients (16:9 + 9:16 views)', async () => {
    await api(server.baseUrl, 'POST', '/api/preset/reset');
    const view16x9 = await connectWs(server.wsUrl);
    const view9x16 = await connectWs(server.wsUrl);
    try {
      const baseA = view16x9.initialState.match.poll.optionA.votes;
      const targetA = baseA + 1;

      const p1 = view16x9.waitForMessage(
        (m) => m?.type === 'state' && m?.data?.match?.poll?.optionA?.votes === targetA,
        5000
      );
      const p2 = view9x16.waitForMessage(
        (m) => m?.type === 'state' && m?.data?.match?.poll?.optionA?.votes === targetA,
        5000
      );

      const voteRes = await api(server.baseUrl, 'POST', '/api/chat/simulate-vote', {
        message: '1',
        channelId: 'e2e-tier3-sync-viewer'
      });
      assert.equal(voteRes.status, 200, `Expected 200 from /api/chat/simulate-vote, got ${voteRes.status}`);

      const [m1, m2] = await Promise.all([p1, p2]);
      assert.equal(m1.data.match.poll.optionA.votes, targetA);
      assert.equal(m2.data.match.poll.optionA.votes, targetA);
    } finally {
      await Promise.all([view16x9.close(), view9x16.close()]);
    }
  });

  it('4. RTMP dry-run produces real A/V FLV/MP4 with non-silent mixed audio verified by ffprobe & volumedetect', async () => {
    const dryRes = await api(
      server.baseUrl,
      'POST',
      '/api/rtmp/dry-run',
      { durationSec: 4, profile: 'landscape' },
      { timeoutMs: 45000 }
    );
    assert.equal(dryRes.status, 200, `Expected 200 from /api/rtmp/dry-run, got ${dryRes.status}: ${dryRes.text}`);
    assert.equal(dryRes.json?.ok, true);

    const outPath = resolveRepoPath(
      dryRes.json?.outputPath ||
        dryRes.json?.filePath ||
        dryRes.json?.file ||
        dryRes.json?.files?.[0] ||
        dryRes.json?.outputs?.[0]?.path
    );
    assert.ok(outPath && fs.existsSync(outPath), `Dry-run media file not found on disk: ${outPath}`);

    const probe = await probeMedia(outPath);
    assert.ok(probe.videoStream, 'Dry-run output must include an H.264 video stream');
    assert.equal(probe.videoStream.codec_name, 'h264');
    assert.ok(probe.audioStream, 'Dry-run output must include an AAC audio stream');
    assert.equal(probe.audioStream.codec_name, 'aac');

    const vol = await detectAudioVolume(outPath);
    assert.ok(vol.meanVolumeDb !== null, 'volumedetect must report mean_volume');
    assert.ok(
      vol.meanVolumeDb > -60,
      `Expected real mixed audio (mean_volume > -60 dB, not silent anullsrc), got ${vol.meanVolumeDb} dB`
    );
    assert.ok(
      vol.maxVolumeDb !== null && vol.maxVolumeDb <= 0.0,
      `Audio must not clip above 0 dB, got max_volume=${vol.maxVolumeDb} dB`
    );
  });
});
