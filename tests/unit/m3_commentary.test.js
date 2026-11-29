const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const {
  AICommentaryEngine,
  TEMPLATES,
  URDU_SCRIPT_REGEX,
  containsRomanUrdu,
  containsDevanagari
} = require('../../server/commentary/aiCommentary');

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {}
  }
});

describe('M3 AICommentaryEngine — Pakistani Urdu Purity & Backward Compatibility', () => {
  it('enforces pure Pakistani Urdu script across all TEMPLATES.ur entries (zero Roman Urdu, zero Devanagari)', () => {
    const urKeys = Object.keys(TEMPLATES.ur);
    assert.ok(urKeys.includes('FINAL_OVER'), 'TEMPLATES.ur must include FINAL_OVER');
    assert.ok(Object.keys(TEMPLATES.en).includes('FINAL_OVER'), 'TEMPLATES.en must include FINAL_OVER');

    for (const key of urKeys) {
      const lines = TEMPLATES.ur[key];
      assert.ok(Array.isArray(lines) && lines.length > 0, `TEMPLATES.ur[${key}] must be non-empty`);
      for (const line of lines) {
        assert.ok(URDU_SCRIPT_REGEX.test(line), `TEMPLATES.ur[${key}] must contain Urdu script: ${line}`);
        assert.equal(containsRomanUrdu(line), false, `TEMPLATES.ur[${key}] must NOT contain Roman Urdu: ${line}`);
        assert.equal(containsDevanagari(line), false, `TEMPLATES.ur[${key}] must NOT contain Devanagari: ${line}`);
        // Strip {placeholders} and confirm no Latin words remain
        const withoutPlaceholders = line.replace(/\{[a-zA-Z0-9_]+\}/g, '');
        assert.equal(/[A-Za-z]{2,}/.test(withoutPlaceholders), false, `Unexpected Latin characters in UR template [${key}]: ${line}`);
      }
    }
  });

  it('defaults to ur-PK-AsadNeural and en-GB-RyanNeural and rejects hi-IN voices', () => {
    const engine = new AICommentaryEngine({ audioDir: makeTempDir('lsbe-comm-'), ttsEngine: 'browser' });
    assert.equal(engine.urVoice, 'ur-PK-AsadNeural');
    assert.equal(engine.enVoice, 'en-GB-RyanNeural');

    const hiGuard = new AICommentaryEngine({
      audioDir: makeTempDir('lsbe-comm-hi-'),
      urVoice: 'hi-IN-MadhurNeural',
      ttsEngine: 'browser'
    });
    assert.equal(hiGuard.urVoice, 'ur-PK-AsadNeural');
  });

  it('supports bilingual, ur, en, sfx_only modes and null-safe interpolation synchronously', () => {
    const engine = new AICommentaryEngine({
      audioDir: makeTempDir('lsbe-comm-sync-'),
      ttsEngine: 'browser',
      language: 'bilingual'
    });

    const c1 = engine.generate('6', {});
    assert.equal(c1.eventKey, '6');
    assert.equal(c1.language, 'en');
    assert.equal(c1.priority, 'high');
    assert.equal(c1.en.includes('undefined'), false);
    assert.equal(c1.ur.includes('undefined'), false);

    const c2 = engine.generate('FINAL_OVER', { batter: 'بابر اعظم', bowler: 'شاہین', team: 'PAK', score: '178/4' });
    assert.equal(c2.eventKey, 'FINAL_OVER');
    assert.equal(c2.language, 'ur');
    assert.equal(c2.priority, 'high');
    assert.ok(URDU_SCRIPT_REGEX.test(c2.spokenText));

    assert.equal(engine.setLanguage('sfx_only'), 'sfx_only');
    const c3 = engine.generate('4', { batter: 'Rizwan' });
    assert.equal(c3.spokenText, '');

    assert.equal(engine.setLanguage('invalid_lang'), 'sfx_only');
    assert.equal(engine.setLanguage('ur'), 'ur');
    const status = engine.getStatus();
    assert.equal(status.language, 'ur');
    assert.equal(status.urVoice, 'ur-PK-AsadNeural');
  });

  it('handles edge-tts CLI errors gracefully with retry and never crashes', async () => {
    let calls = 0;
    const failingExec = (_bin, _args, _opts, cb) => {
      calls += 1;
      cb(new Error('Simulated network failure'), '', 'network down');
    };

    const engine = new AICommentaryEngine({
      audioDir: makeTempDir('lsbe-comm-err-'),
      ttsEngine: 'edge-tts',
      maxRetries: 1,
      retryDelayMs: 25,
      execFileFn: failingExec
    });

    const comm = engine.generate('6', { batter: 'Fakhar' });
    assert.ok(comm.pendingAudio instanceof Promise);
    const res = await comm.pendingAudio;
    assert.equal(res, null);
    assert.equal(calls, 2); // initial + 1 retry
    assert.ok(engine.getStatus().lastError.includes('Simulated network failure'));
  });
});

describe('M3 AICommentaryEngine — Live edge-tts Synthesis & AudioMixer Dispatch', () => {
  it('synthesizes real Pakistani Urdu (ur-PK-AsadNeural) and British English (en-GB-RyanNeural) MP3s and emits audioReady + enqueues to mixer', async () => {
    const audioDir = makeTempDir('lsbe-comm-live-');
    const enqueued = [];
    const mockMixer = {
      enqueueTTS(item) {
        enqueued.push(item);
      }
    };

    const engine = new AICommentaryEngine({
      audioDir,
      ttsEngine: 'edge-tts',
      language: 'ur',
      audioMixer: mockMixer
    });

    const events = [];
    engine.on('audioReady', (ev) => events.push(ev));

    // 1. Pakistani Urdu via generate()
    const urComm = engine.generate('6', {
      batter: 'بابر اعظم',
      bowler: 'حسارنگا',
      team: 'پاکستان',
      score: '165/3'
    });
    assert.ok(urComm.pendingAudio instanceof Promise);
    const urUrl = await urComm.pendingAudio;
    assert.ok(urUrl && urUrl.startsWith('/audio/generated/'));
    assert.ok(fs.existsSync(urComm.audioPath));
    assert.ok(fs.statSync(urComm.audioPath).size > 2000, 'Urdu MP3 must be > 2000 bytes');

    // Verify valid MP3 with ffprobe
    const urProbe = JSON.parse(
      execFileSync('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_streams', urComm.audioPath], {
        encoding: 'utf8'
      })
    );
    assert.equal(urProbe.streams[0].codec_name, 'mp3');

    // 2. British English via synthesizeText()
    const enRes = await engine.synthesizeText('Massive six over long on! What a strike!', 'en', { enqueue: true });
    assert.equal(enRes.ok, true);
    assert.equal(enRes.voice, 'en-GB-RyanNeural');
    assert.ok(fs.existsSync(enRes.audioPath));
    assert.ok(fs.statSync(enRes.audioPath).size > 2000, 'English MP3 must be > 2000 bytes');

    assert.equal(events.length, 2);
    assert.equal(events[0].voice, 'ur-PK-AsadNeural');
    assert.equal(events[1].voice, 'en-GB-RyanNeural');
    assert.equal(enqueued.length, 2);
    assert.equal(engine.getStatus().totalSynthesized, 2);
  });
});
