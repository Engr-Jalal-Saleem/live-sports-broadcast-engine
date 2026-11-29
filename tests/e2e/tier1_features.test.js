'use strict';

const fs = require('fs');
const path = require('path');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  REPO_ROOT,
  startServer,
  api,
  connectWs,
  probeMedia,
  readPngDimensions,
  resolveRepoPath,
  containsUrduScript
} = require('./helpers/harness');

describe('Tier 1 — Core Feature Contracts (Happy Path)', () => {
  let server;

  before(async () => {
    server = await startServer();
  });

  after(async () => {
    if (server) await server.stop();
  });

  it('1. GET /api/health returns ok:true with all subsystem status blocks', async () => {
    const res = await api(server.baseUrl, 'GET', '/api/health');
    assert.equal(res.status, 200, `Expected 200 from /api/health, got ${res.status}: ${res.text}`);
    assert.ok(res.json && typeof res.json === 'object', 'Expected JSON object from /api/health');
    assert.equal(res.json.ok, true);
    assert.equal(typeof res.json.uptimeSec, 'number');
    assert.ok(res.json.uptimeSec >= 0);
    for (const key of ['provider', 'scheduler', 'audio', 'rtmp', 'chat', 'kpi']) {
      assert.ok(
        res.json[key] !== undefined && res.json[key] !== null,
        `Expected /api/health to include "${key}" status block`
      );
    }
  });

  it('2. HTML views (/ -> 302 /operator, /operator, /broadcast/16x9, /broadcast/9x16) serve valid HTML', async () => {
    const rootRes = await api(server.baseUrl, 'GET', '/', undefined, { redirect: 'manual' });
    assert.equal(rootRes.status, 302, `Expected 302 redirect on /, got ${rootRes.status}`);
    assert.equal(rootRes.headers.get('location'), '/operator');

    for (const route of ['/operator', '/broadcast/16x9', '/broadcast/9x16']) {
      const res = await api(server.baseUrl, 'GET', route);
      assert.equal(res.status, 200, `Expected 200 on ${route}, got ${res.status}`);
      assert.match(res.text, /<!DOCTYPE html>/i, `${route} should return HTML document`);
    }
  });

  it('3. Initial state & POST /api/preset/reset match canonical PAK-A vs SL-A preset', async () => {
    const resetRes = await api(server.baseUrl, 'POST', '/api/preset/reset');
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.json?.ok, true);

    const stateRes = await api(server.baseUrl, 'GET', '/api/state');
    assert.equal(stateRes.status, 200);
    const snap = stateRes.json;
    assert.ok(snap && snap.match, 'Expected match object in /api/state');
    assert.equal(snap.match.teams.batting.code, 'PAK-A');
    assert.equal(snap.match.teams.bowling.code, 'SL-A');
    assert.equal(snap.match.teams.batting.runs, 144);
    assert.equal(snap.match.teams.batting.wickets, 3);
    assert.equal(snap.match.derived.oversText, '32.2');
    const wp = snap.match.derived.winProbability;
    assert.equal(wp.batting + wp.bowling, 100, 'Win probabilities must sum to 100');
  });

  it('4. Ball scoring (4, 6, W, WD, NB), swap-strike, and undo update match state accurately', async () => {
    await api(server.baseUrl, 'POST', '/api/preset/reset');

    const fourRes = await api(server.baseUrl, 'POST', '/api/ball', { runs: 4 });
    assert.equal(fourRes.status, 200);
    assert.equal(fourRes.json?.ok, true);
    assert.equal(fourRes.json.state.match.teams.batting.runs, 148);
    assert.equal(fourRes.json.state.match.derived.oversText, '32.3');
    assert.equal(fourRes.json.result?.stinger?.type, 'FOUR');

    const sixRes = await api(server.baseUrl, 'POST', '/api/ball', { runs: 6 });
    assert.equal(sixRes.status, 200);
    assert.equal(sixRes.json.state.match.teams.batting.runs, 154);
    assert.equal(sixRes.json.result?.stinger?.type, 'SIX');

    const wdRes = await api(server.baseUrl, 'POST', '/api/ball', { runs: 0, extra: 'WD' });
    assert.equal(wdRes.status, 200);
    assert.equal(wdRes.json.state.match.teams.batting.runs, 155);
    assert.equal(wdRes.json.state.match.derived.oversText, '32.4', 'Wide should not consume a legal ball');

    const nbRes = await api(server.baseUrl, 'POST', '/api/ball', { runs: 1, extra: 'NB' });
    assert.equal(nbRes.status, 200);
    assert.equal(nbRes.json.state.match.teams.batting.runs, 157);
    assert.equal(nbRes.json.state.match.derived.oversText, '32.4', 'No-ball should not consume a legal ball');

    const wRes = await api(server.baseUrl, 'POST', '/api/ball', { runs: 0, isWicket: true });
    assert.equal(wRes.status, 200);
    assert.equal(wRes.json.state.match.teams.batting.wickets, 4);
    assert.equal(wRes.json.result?.stinger?.type, 'WICKET');

    const beforeSwap = wRes.json.state.match.batters.find((b) => b.onStrike)?.name;
    const swapRes = await api(server.baseUrl, 'POST', '/api/swap-strike');
    assert.equal(swapRes.status, 200);
    assert.equal(swapRes.json?.ok, true);
    const afterSwapState = (await api(server.baseUrl, 'GET', '/api/state')).json;
    const afterSwap = afterSwapState.match.batters.find((b) => b.onStrike)?.name;
    assert.notEqual(afterSwap, beforeSwap, 'Swap strike should toggle the striker');

    const undoRes = await api(server.baseUrl, 'POST', '/api/undo');
    assert.equal(undoRes.status, 200);
    assert.equal(undoRes.json?.ok, true);
    assert.equal(undoRes.json.state.match.teams.batting.wickets, 3, 'Undo should revert the wicket');
  });

  it('5. WebSocket /ws sends initial state and broadcasts live updates on POST /api/ball', async () => {
    await api(server.baseUrl, 'POST', '/api/preset/reset');
    const wsClient = await connectWs(server.wsUrl);
    try {
      assert.ok(wsClient.initialState?.match, 'Initial WebSocket state must include match');
      assert.equal(wsClient.initialState.match.teams.batting.runs, 144);

      const nextMsgPromise = wsClient.waitForMessage(
        (m) => m?.type === 'state' && m?.data?.match?.teams?.batting?.runs === 150,
        5000
      );
      const ballRes = await api(server.baseUrl, 'POST', '/api/ball', { runs: 6 });
      assert.equal(ballRes.status, 200);

      const pushed = await nextMsgPromise;
      assert.equal(pushed.data.match.teams.batting.runs, 150);
    } finally {
      await wsClient.close();
    }
  });

  it('6. Multi-provider feed status & mode switching (/api/feed/*)', async () => {
    const statusRes = await api(server.baseUrl, 'GET', '/api/feed/status');
    assert.equal(statusRes.status, 200, `Expected 200 from /api/feed/status, got ${statusRes.status}`);
    assert.ok(statusRes.json && typeof statusRes.json === 'object');

    const modeRes = await api(server.baseUrl, 'POST', '/api/feed/mode', { mode: 'manual' });
    assert.equal(modeRes.status, 200);
    assert.equal(modeRes.json?.ok, true);

    const cfgRes = await api(server.baseUrl, 'POST', '/api/feed/configure', {
      provider: 'public',
      pollIntervalMs: 3000
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.json?.ok, true);
  });

  it('7. Zero-touch Auto-Runner scheduler status, toggle, lock, and scan (/api/scheduler/*)', async () => {
    const statusRes = await api(server.baseUrl, 'GET', '/api/scheduler/status');
    assert.equal(statusRes.status, 200, `Expected 200 from /api/scheduler/status, got ${statusRes.status}`);
    assert.ok(statusRes.json && typeof statusRes.json === 'object');

    const toggleRes = await api(server.baseUrl, 'POST', '/api/scheduler/toggle', { enabled: true });
    assert.equal(toggleRes.status, 200);
    assert.equal(toggleRes.json?.ok, true);

    const lockRes = await api(server.baseUrl, 'POST', '/api/scheduler/lock', { manualLock: true });
    assert.equal(lockRes.status, 200);
    assert.equal(lockRes.json?.ok, true);

    const scanRes = await api(server.baseUrl, 'POST', '/api/scheduler/scan');
    assert.equal(scanRes.status, 200);
    assert.equal(scanRes.json?.ok, true);

    // Restore unlock so subsequent tests start cleanly
    await api(server.baseUrl, 'POST', '/api/scheduler/lock', { manualLock: false });
  });

  it('8. YouTube Live Chat Auto-Poll standby & simulated 1/2 votes (/api/chat/*)', async () => {
    await api(server.baseUrl, 'POST', '/api/preset/reset');

    const statusRes = await api(server.baseUrl, 'GET', '/api/chat/status');
    assert.equal(statusRes.status, 200, `Expected 200 from /api/chat/status, got ${statusRes.status}`);
    const chatStatus = statusRes.json?.status || statusRes.json?.chat?.status;
    assert.equal(chatStatus, 'standby', `Expected standby when YOUTUBE_API_KEY is blank, got ${chatStatus}`);

    const beforePoll = (await api(server.baseUrl, 'GET', '/api/state')).json.match.poll;

    const vote1 = await api(server.baseUrl, 'POST', '/api/chat/simulate-vote', {
      message: '1',
      channelId: 'e2e-tier1-user-a'
    });
    assert.equal(vote1.status, 200);
    assert.equal(vote1.json?.ok, true);

    const vote2 = await api(server.baseUrl, 'POST', '/api/chat/simulate-vote', {
      message: '2',
      channelId: 'e2e-tier1-user-b'
    });
    assert.equal(vote2.status, 200);
    assert.equal(vote2.json?.ok, true);

    const afterPoll = (await api(server.baseUrl, 'GET', '/api/state')).json.match.poll;
    assert.equal(afterPoll.optionA.votes, beforePoll.optionA.votes + 1);
    assert.equal(afterPoll.optionB.votes, beforePoll.optionB.votes + 1);
  });

  it('9. Bilingual commentary & broadcast audio bus (/api/audio/*, /api/commentary/language)', async () => {
    const audioStatus = await api(server.baseUrl, 'GET', '/api/audio/status');
    assert.equal(audioStatus.status, 200, `Expected 200 from /api/audio/status, got ${audioStatus.status}`);
    assert.ok(audioStatus.json && typeof audioStatus.json === 'object');

    const langRes = await api(server.baseUrl, 'POST', '/api/commentary/language', { language: 'bilingual' });
    assert.equal(langRes.status, 200);
    assert.equal(langRes.json?.ok, true);

    const sfxRes = await api(server.baseUrl, 'POST', '/api/audio/sfx', { type: 'SIX' });
    assert.equal(sfxRes.status, 200);
    assert.equal(sfxRes.json?.ok, true);

    const ttsRes = await api(
      server.baseUrl,
      'POST',
      '/api/audio/test-tts',
      { language: 'ur', event: 'SIX' },
      { timeoutMs: 25000 }
    );
    assert.equal(ttsRes.status, 200, `Expected 200 from /api/audio/test-tts, got ${ttsRes.status}`);
    assert.equal(ttsRes.json?.ok, true);
    const urText =
      ttsRes.json?.ur ||
      ttsRes.json?.textUr ||
      ttsRes.json?.commentary?.ur ||
      ttsRes.json?.text ||
      '';
    assert.ok(
      containsUrduScript(urText),
      `Expected pure Urdu Unicode script in test-tts response, got: ${JSON.stringify(ttsRes.json)}`
    );
  });

  it('10. RTMP status, standby start with blank keys, and clean stop (/api/rtmp/*)', async () => {
    const statusRes = await api(server.baseUrl, 'GET', '/api/rtmp/status');
    assert.equal(statusRes.status, 200, `Expected 200 from /api/rtmp/status, got ${statusRes.status}`);
    const bodyStr = JSON.stringify(statusRes.json).toLowerCase();
    assert.ok(
      bodyStr.includes('standby') || statusRes.json?.active === false || statusRes.json?.ok === true,
      `Expected standby/idle RTMP status when keys are blank, got: ${statusRes.text}`
    );

    const startRes = await api(server.baseUrl, 'POST', '/api/rtmp/start', { profile: 'landscape', targets: [] });
    assert.ok(startRes.status >= 200 && startRes.status < 500, 'Blank-key RTMP start must not 500');

    const stopRes = await api(server.baseUrl, 'POST', '/api/rtmp/stop', { profile: 'landscape' });
    assert.equal(stopRes.status, 200);
  });

  it('11. Live SEO metadata generation enforces TikTok <=32 chars, No Match Video disclaimer & pure Urdu', async () => {
    await api(server.baseUrl, 'POST', '/api/preset/reset');

    const genRes = await api(server.baseUrl, 'POST', '/api/seo/generate');
    assert.equal(genRes.status, 200, `Expected 200 from /api/seo/generate, got ${genRes.status}`);
    assert.equal(genRes.json?.ok, true);

    const curRes = await api(server.baseUrl, 'GET', '/api/seo/current');
    assert.equal(curRes.status, 200);
    const seo = curRes.json?.seo || curRes.json;
    assert.ok(seo && typeof seo === 'object');

    const tiktokTitle =
      seo.tiktok?.title || seo.tiktok?.en?.title || seo.platforms?.tiktok?.title || '';
    assert.ok(tiktokTitle.length > 0, `Expected non-empty TikTok title in ${JSON.stringify(seo)}`);
    assert.ok(
      tiktokTitle.length <= 32,
      `TikTok title must be <= 32 chars, got (${tiktokTitle.length}): "${tiktokTitle}"`
    );

    const fullSeoStr = JSON.stringify(seo);
    assert.match(
      fullSeoStr,
      /no match video/i,
      'SEO metadata must include mandatory "No Match Video" copyright disclaimer'
    );
    assert.ok(
      containsUrduScript(fullSeoStr),
      'SEO metadata must contain pure Pakistani Urdu Unicode script'
    );
  });

  it('12. Programmatic thumbnail generation creates real 1280x720 PNG files on disk', async () => {
    const genRes = await api(server.baseUrl, 'POST', '/api/thumbnails/generate', {}, { timeoutMs: 30000 });
    assert.equal(genRes.status, 200, `Expected 200 from /api/thumbnails/generate, got ${genRes.status}`);
    assert.equal(genRes.json?.ok, true);

    const listRes = await api(server.baseUrl, 'GET', '/api/thumbnails/list');
    assert.equal(listRes.status, 200);
    const items = listRes.json?.thumbnails || listRes.json?.files || listRes.json?.items || [];
    assert.ok(Array.isArray(items) && items.length > 0, 'Expected at least one generated thumbnail');

    const firstPath = typeof items[0] === 'string' ? items[0] : items[0].path || items[0].filePath || items[0].file;
    const resolved = resolveRepoPath(firstPath);
    assert.ok(fs.existsSync(resolved), `Generated thumbnail file not found on disk: ${resolved}`);
    const dims = readPngDimensions(resolved);
    assert.ok(
      (dims.width === 1280 && dims.height === 720) || (dims.width === 1080 && dims.height === 1920),
      `Unexpected thumbnail dimensions ${dims.width}x${dims.height} for ${resolved}`
    );
    assert.ok(dims.sizeBytes > 4096, `Thumbnail PNG appears too small (${dims.sizeBytes} bytes)`);
  });

  it('13. Auto-highlight 9:16 clipper generates 1080x1920 <=55s MP4 + SRT + manifest', async () => {
    const clipRes = await api(
      server.baseUrl,
      'POST',
      '/api/highlights/clip',
      { eventType: 'SIX', durationSec: 4 },
      { timeoutMs: 30000 }
    );
    assert.equal(clipRes.status, 200, `Expected 200 from /api/highlights/clip, got ${clipRes.status}`);
    assert.equal(clipRes.json?.ok, true);

    const listRes = await api(server.baseUrl, 'GET', '/api/highlights/list');
    assert.equal(listRes.status, 200);
    const clips = listRes.json?.clips || listRes.json?.highlights || listRes.json?.items || [];
    assert.ok(Array.isArray(clips) && clips.length > 0, 'Expected at least one highlight clip');

    const latest = clips[clips.length - 1];
    const videoPath = resolveRepoPath(latest.videoPath || latest.mp4Path || latest.filePath || latest.path);
    assert.ok(fs.existsSync(videoPath), `Highlight MP4 not found on disk: ${videoPath}`);

    const probe = await probeMedia(videoPath);
    assert.ok(probe.videoStream, 'Highlight clip must contain a video stream');
    assert.equal(probe.videoStream.width, 1080);
    assert.equal(probe.videoStream.height, 1920);
    assert.ok(probe.durationSec > 0 && probe.durationSec <= 55, `Clip duration must be <=55s, got ${probe.durationSec}s`);

    const srtPath = latest.srtPath
      ? resolveRepoPath(latest.srtPath)
      : videoPath.replace(/\.mp4$/i, '.en_US.srt');
    const fallbackSrtPath = videoPath.replace(/\.mp4$/i, '.srt');
    assert.ok(
      fs.existsSync(srtPath) || fs.existsSync(fallbackSrtPath),
      `Expected subtitle file (.en_US.srt or .srt) alongside ${videoPath}`
    );

    const manifestPath = path.join(REPO_ROOT, 'highlights', 'clip_manifest.json');
    assert.ok(fs.existsSync(manifestPath), `Expected highlights/clip_manifest.json at ${manifestPath}`);
  });

  it('14. KPI tracker persists to local data/kpi_log.jsonl and handles blank GOOGLE_SHEETS_ID cleanly', async () => {
    const statusRes = await api(server.baseUrl, 'GET', '/api/kpi/status');
    assert.equal(statusRes.status, 200, `Expected 200 from /api/kpi/status, got ${statusRes.status}`);

    const syncRes = await api(server.baseUrl, 'POST', '/api/kpi/sync', { event: 'e2e_tier1_check' });
    assert.equal(syncRes.status, 200, `Expected 200 from /api/kpi/sync, got ${syncRes.status}`);
    assert.equal(syncRes.json?.ok, true);

    const kpiLogPath = path.join(REPO_ROOT, 'data', 'kpi_log.jsonl');
    assert.ok(fs.existsSync(kpiLogPath), `Expected local KPI mirror at ${kpiLogPath}`);
    const content = fs.readFileSync(kpiLogPath, 'utf8').trim();
    assert.ok(content.length > 0, 'data/kpi_log.jsonl should contain at least one JSONL record');
  });
});
