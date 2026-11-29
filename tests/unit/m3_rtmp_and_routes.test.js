const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const { execFileSync } = require('child_process');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const express = require('express');

const { CloudRTMPStreamer, computeBackoffMs, redactStreamKeys } = require('../../server/streamer/rtmpStreamer');
const { BroadcastAudioMixer } = require('../../server/audio/broadcastAudioMixer');
const { AICommentaryEngine } = require('../../server/commentary/aiCommentary');
const { createStreamingAndAudioRouter } = require('../../server/routes/streamingAndAudio');

const tempPaths = [];
const streamersToStop = [];
const mixersToStop = [];

function trackTemp(p) {
  tempPaths.push(p);
  return p;
}

after(() => {
  for (const s of streamersToStop) {
    try { s.stopAll(); } catch (_) {}
  }
  for (const m of mixersToStop) {
    try { m.stop(); } catch (_) {}
  }
  for (const p of tempPaths) {
    try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) {}
  }
});

async function httpJson(baseUrl, method, urlPath, body) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const json = await res.json();
  return { status: res.status, json };
}

describe('M3 CloudRTMPStreamer — Zero anullsrc, Standby, Watchdog Backoff & Real FLV Dry-Run', () => {
  it('buildFFmpegArgs() contains ZERO anullsrc, enforces H.264 CFR + AAC 48kHz + loudnorm + tee muxer for dual targets', () => {
    const streamer = new CloudRTMPStreamer(4040);
    streamersToStop.push(streamer);

    const args = streamer.buildFFmpegArgs({
      display: 98,
      width: 1920,
      height: 1080,
      fps: 30,
      bitrate: '4500k',
      rtmpOutputs: ['rtmp://a.rtmp.youtube.com/live2/yt-key', 'rtmps://live-api-s.facebook.com:443/rtmp/fb-key']
    });

    const joined = args.join(' ');
    assert.equal(joined.includes('anullsrc'), false, 'buildFFmpegArgs must NEVER include anullsrc');
    assert.ok(joined.includes('-f s16le -ar 48000 -ac 2 -i pipe:0'));
    assert.ok(joined.includes('loudnorm=I=-16:TP=-1.5:LRA=11'));
    assert.ok(joined.includes('-c:v libx264'));
    assert.ok(joined.includes('-pix_fmt yuv420p'));
    assert.ok(joined.includes('-vsync cfr'));
    assert.ok(joined.includes('-r 30'));
    assert.ok(joined.includes('-g 60'));
    assert.ok(joined.includes('-c:a aac'));
    assert.ok(joined.includes('-b:a 192k'));
    assert.ok(joined.includes('-ar 48000'));
    assert.ok(joined.includes('-f tee'));
    assert.ok(joined.includes('[f=flv:onfail=ignore]'));
  });

  it('enters graceful standby when RTMP keys are empty and never spawns FFmpeg', () => {
    let spawned = false;
    const streamer = new CloudRTMPStreamer(4040, {
      spawnFn: () => {
        spawned = true;
        throw new Error('Should not spawn in standby');
      }
    });
    streamersToStop.push(streamer);

    const status = streamer.startStream('landscape', []);
    assert.equal(spawned, false);
    assert.equal(status.landscape.active, false);
    assert.equal(status.landscape.status, 'standby');
    assert.equal(status.landscape.audioSource, 'broadcastAudioMixer');
  });

  it('computes exponential backoff 3000 -> 6000 -> 12000 -> 24000 -> 30000 and redacts stream keys', () => {
    assert.equal(computeBackoffMs(0), 3000);
    assert.equal(computeBackoffMs(1), 6000);
    assert.equal(computeBackoffMs(2), 12000);
    assert.equal(computeBackoffMs(3), 24000);
    assert.equal(computeBackoffMs(4), 30000);
    assert.equal(computeBackoffMs(10), 30000);

    const safe = redactStreamKeys(
      'rtmp://a.rtmp.youtube.com/live2/SUPER_SECRET_KEY_123 failed',
      [{ platform: 'youtube', url: 'rtmp://a.rtmp.youtube.com/live2', key: 'SUPER_SECRET_KEY_123' }]
    );
    assert.equal(safe.includes('SUPER_SECRET_KEY_123'), false);
    assert.ok(safe.includes('***REDACTED***'));
  });

  it('watchdog parses stderr fps/frames, reconnects on unexpected exit, and cancels timers on stopStream()', async () => {
    let spawnCount = 0;
    const mockProcs = [];

    const mockSpawn = () => {
      spawnCount += 1;
      const proc = new EventEmitter();
      proc.pid = 9000 + spawnCount;
      proc.stdin = new PassThrough();
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.kill = () => {
        proc.emit('exit', 0);
      };
      mockProcs.push(proc);
      return proc;
    };

    const streamer = new CloudRTMPStreamer(4040, {
      spawnFn: mockSpawn,
      baseBackoffMs: 40,
      maxBackoffMs: 200,
      checkIntervalMs: 500
    });
    streamersToStop.push(streamer);

    streamer.startStream('landscape', [
      { platform: 'youtube', url: 'rtmp://a.rtmp.youtube.com/live2', key: 'SECRET_TEST_KEY' }
    ]);
    assert.equal(spawnCount, 1);

    // Emit progress line containing secret key to verify redaction + fps parsing
    mockProcs[0].stderr.emit('data', Buffer.from('frame=  120 fps= 30.0 bitrate=4500kbits/s SECRET_TEST_KEY'));
    const liveStatus = streamer.getStatus().landscape;
    assert.equal(liveStatus.status, 'live');
    assert.equal(liveStatus.fps, 30);
    assert.equal(liveStatus.frames, 120);
    assert.equal(streamer.streams.landscape.logs.join(' ').includes('SECRET_TEST_KEY'), false);

    // Simulate unexpected crash -> triggers reconnect
    mockProcs[0].emit('exit', 1);
    const reconnectingStatus = streamer.getStatus().landscape;
    assert.equal(reconnectingStatus.status, 'reconnecting');
    assert.equal(reconnectingStatus.reconnectCount, 1);
    assert.equal(reconnectingStatus.nextReconnectMs, 40);

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(spawnCount, 2, 'Watchdog should have respawned FFmpeg after backoff');

    streamer.stopStream('landscape');
    assert.equal(streamer.getStatus().landscape.status, 'stopped');
    assert.equal(streamer.streams.landscape.reconnectTimer, null);
  });

  it('runDryRun() renders a real 1920x1080 30fps H.264 + AAC 48kHz FLV verified by ffprobe & volumedetect', async () => {
    const mixer = new BroadcastAudioMixer();
    mixersToStop.push(mixer);
    const comm = new AICommentaryEngine({
      audioDir: trackTemp(fs.mkdtempSync(path.join(os.tmpdir(), 'lsbe-dry-tts-')))
    });
    const streamer = new CloudRTMPStreamer(4040, { audioMixer: mixer, commentary: comm });
    streamersToStop.push(streamer);

    const outFlv = trackTemp(path.join(os.tmpdir(), `lsbe-dry-16x9-${Date.now()}.flv`));
    const res = await streamer.runDryRun({
      outputPath: outFlv,
      durationSec: 3,
      layout: 'landscape',
      includeTtsText: true,
      language: 'ur',
      sfxEvent: 'SIX'
    });

    assert.equal(res.ok, true);
    assert.equal(res.width, 1920);
    assert.equal(res.height, 1080);
    assert.equal(res.fps, 30);
    assert.equal(res.videoCodec, 'h264');
    assert.equal(res.pixFmt, 'yuv420p');
    assert.equal(res.audioCodec, 'aac');
    assert.equal(res.audioSampleRate, 48000);
    assert.equal(res.audioChannels, 2);
    assert.equal(res.anullsrcUsed, false);
    assert.ok(res.meanVolumeDb > -45, `Dry-run mean_volume (${res.meanVolumeDb} dB) must be > -45 dB`);
    assert.ok(res.maxVolumeDb < 0, `Dry-run max_volume (${res.maxVolumeDb} dB) must be < 0 dB`);
    assert.ok(fs.existsSync(outFlv));
  });
});

describe('M3 Express Router (server/routes/streamingAndAudio.js) & CLI Smoke Test', () => {
  it('serves all 8 M3 endpoints with proper validation and zero secret leakage', async () => {
    const mixer = new BroadcastAudioMixer();
    mixersToStop.push(mixer);
    await mixer.ensureAudioAssets();

    const comm = new AICommentaryEngine({
      audioDir: trackTemp(fs.mkdtempSync(path.join(os.tmpdir(), 'lsbe-route-tts-'))),
      audioMixer: mixer
    });
    const streamer = new CloudRTMPStreamer(4040, { audioMixer: mixer, commentary: comm });
    streamersToStop.push(streamer);

    const mockStateManager = {
      commentaryLanguage: 'bilingual',
      setCommentaryLanguage(lang) {
        this.commentaryLanguage = comm.setLanguage(lang);
      }
    };

    const app = express();
    app.use(express.json());
    app.use(createStreamingAndAudioRouter({
      stateManager: mockStateManager,
      commentary: comm,
      audioMixer: mixer,
      rtmpStreamer: streamer
    }));

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. GET /api/rtmp/status
      const rStatus = await httpJson(baseUrl, 'GET', '/api/rtmp/status');
      assert.equal(rStatus.status, 200);
      assert.equal(rStatus.json.ok, true);
      assert.equal(rStatus.json.rtmp.landscape.audioSource, 'broadcastAudioMixer');

      // 2. POST /api/rtmp/start (standby with empty targets + 400 on bad profile)
      const rStartBad = await httpJson(baseUrl, 'POST', '/api/rtmp/start', { profile: 'invalid' });
      assert.equal(rStartBad.status, 400);

      const rStart = await httpJson(baseUrl, 'POST', '/api/rtmp/start', { profile: 'landscape', targets: [] });
      assert.equal(rStart.status, 200);
      assert.equal(rStart.json.rtmp.landscape.status, 'standby');

      // 3. POST /api/rtmp/stop
      const rStop = await httpJson(baseUrl, 'POST', '/api/rtmp/stop', { profile: 'all' });
      assert.equal(rStop.status, 200);
      assert.equal(rStop.json.rtmp.landscape.status, 'stopped');

      // 4. POST /api/rtmp/dry-run (400 on bad layout, 200 on valid 9:16 dry-run)
      const rDryBad = await httpJson(baseUrl, 'POST', '/api/rtmp/dry-run', { layout: 'square' });
      assert.equal(rDryBad.status, 400);

      const dryOut = trackTemp(path.join(os.tmpdir(), `lsbe-route-dry-${Date.now()}.flv`));
      const rDry = await httpJson(baseUrl, 'POST', '/api/rtmp/dry-run', {
        layout: '9x16',
        durationSec: 2,
        includeTtsText: false,
        sfxType: 'FOUR',
        outputPath: dryOut
      });
      assert.equal(rDry.status, 200);
      assert.equal(rDry.json.dryRun.width, 1080);
      assert.equal(rDry.json.dryRun.height, 1920);
      assert.equal(rDry.json.dryRun.anullsrcUsed, false);

      // 5. GET /api/audio/status
      const aStatus = await httpJson(baseUrl, 'GET', '/api/audio/status');
      assert.equal(aStatus.status, 200);
      assert.equal(aStatus.json.audio.anullsrcUsed, false);
      assert.equal(aStatus.json.commentary.urVoice, 'ur-PK-AsadNeural');

      // 6. POST /api/audio/sfx (400 on invalid, 200 on WICKET)
      const sfxBad = await httpJson(baseUrl, 'POST', '/api/audio/sfx', { type: 'AIRHORN' });
      assert.equal(sfxBad.status, 400);

      const sfxOk = await httpJson(baseUrl, 'POST', '/api/audio/sfx', { type: 'WICKET' });
      assert.equal(sfxOk.status, 200);
      assert.equal(sfxOk.json.type, 'WICKET');

      // 7. POST /api/audio/test-tts (400 on bad lang, 200 on Urdu TTS)
      const ttsBad = await httpJson(baseUrl, 'POST', '/api/audio/test-tts', { language: 'hi' });
      assert.equal(ttsBad.status, 400);

      const ttsOk = await httpJson(baseUrl, 'POST', '/api/audio/test-tts', {
        text: 'شاندار چوکا!',
        language: 'ur',
        enqueue: false
      });
      assert.equal(ttsOk.status, 200);
      assert.equal(ttsOk.json.synthesis.voice, 'ur-PK-AsadNeural');
      assert.ok(ttsOk.json.synthesis.bytes > 2000);

      // 8. POST /api/commentary/language (400 on invalid, 200 on ur)
      const langBad = await httpJson(baseUrl, 'POST', '/api/commentary/language', { language: 'fr' });
      assert.equal(langBad.status, 400);

      const langOk = await httpJson(baseUrl, 'POST', '/api/commentary/language', { language: 'ur' });
      assert.equal(langOk.status, 200);
      assert.equal(langOk.json.language, 'ur');
      assert.equal(mockStateManager.commentaryLanguage, 'ur');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('server/streamer/cli.js --status runs cleanly and exits 0', () => {
    const cliPath = path.join(__dirname, '..', '..', 'server', 'streamer', 'cli.js');
    const out = execFileSync(process.execPath, [cliPath, '--status'], { encoding: 'utf8', timeout: 10000 });
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.audio.anullsrcUsed, false);
    assert.equal(parsed.rtmp.landscape.audioSource, 'broadcastAudioMixer');
  });
});
