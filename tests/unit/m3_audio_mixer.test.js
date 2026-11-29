const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const { BroadcastAudioMixer } = require('../../server/audio/broadcastAudioMixer');
const { AICommentaryEngine } = require('../../server/commentary/aiCommentary');

const tempFiles = [];
const activeMixers = [];

function trackTemp(p) {
  tempFiles.push(p);
  return p;
}

function measureVolumedetect(filePath) {
  const res = spawnSync('ffmpeg', ['-hide_banner', '-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'], {
    encoding: 'utf8'
  });
  const meanMatch = /mean_volume:\s*([-\d.]+)\s*dB/i.exec(res.stderr || '');
  const maxMatch = /max_volume:\s*([-\d.]+)\s*dB/i.exec(res.stderr || '');
  return {
    meanVolumeDb: meanMatch ? Number(meanMatch[1]) : null,
    maxVolumeDb: maxMatch ? Number(maxMatch[1]) : null
  };
}

function measureLoudnorm(filePath) {
  const res = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-i', filePath, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'],
    { encoding: 'utf8' }
  );
  const match = /\{[\s\S]*"input_i"[\s\S]*\}/.exec(res.stderr || '');
  assert.ok(match, `Expected loudnorm JSON in stderr: ${res.stderr}`);
  const parsed = JSON.parse(match[0]);
  return {
    inputI: Number(parsed.input_i),
    inputTp: Number(parsed.input_tp)
  };
}

after(() => {
  for (const m of activeMixers) {
    try {
      m.stop();
    } catch (_) {}
  }
  for (const p of tempFiles) {
    try {
      fs.rmSync(p, { recursive: true, force: true });
    } catch (_) {}
  }
});

describe('M3 BroadcastAudioMixer — Procedural Assets, Ducking Filter Chain & -16 LUFS Mixing', () => {
  it('ensures all 4 procedural 48kHz stereo WAVs exist and are genuinely non-silent via volumedetect', async () => {
    const mixer = new BroadcastAudioMixer();
    activeMixers.push(mixer);
    const paths = await mixer.ensureAudioAssets();

    for (const [key, wavPath] of Object.entries(paths)) {
      assert.ok(fs.existsSync(wavPath), `Missing audio asset ${key}: ${wavPath}`);
      const probe = JSON.parse(
        execFileSync('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_streams', wavPath], {
          encoding: 'utf8'
        })
      );
      const stream = probe.streams[0];
      assert.equal(Number(stream.sample_rate), 48000, `${key} must be 48000 Hz`);
      assert.equal(Number(stream.channels), 2, `${key} must be stereo`);

      const vol = measureVolumedetect(wavPath);
      assert.ok(vol.meanVolumeDb !== null && vol.meanVolumeDb > -45, `${key} mean_volume (${vol.meanVolumeDb} dB) must be > -45 dB`);
      assert.ok(vol.maxVolumeDb !== null && vol.maxVolumeDb < 0, `${key} max_volume (${vol.maxVolumeDb} dB) must not clip`);
    }
  });

  it('builds the exact broadcast filter chain with sidechaincompress, normalize=0, and loudnorm(-16 LUFS / -1.5 dBTP)', () => {
    const mixer = new BroadcastAudioMixer();
    activeMixers.push(mixer);

    const fFull = mixer.buildBroadcastFilterComplex({ hasTts: true, hasSfx: true });
    assert.ok(fFull.includes('sidechaincompress=threshold=0.04:ratio=8:attack=20:release=400'));
    assert.ok(fFull.includes('amix=inputs=3:duration=first:normalize=0'));
    assert.ok(fFull.includes('loudnorm=I=-16:TP=-1.5:LRA=11'));
    assert.ok(fFull.includes('aformat=sample_rates=48000:channel_layouts=stereo'));

    const fTtsOnly = mixer.buildBroadcastFilterComplex({ hasTts: true, hasSfx: false });
    assert.ok(fTtsOnly.includes('sidechaincompress=threshold=0.04:ratio=8:attack=20:release=400'));
    assert.ok(fTtsOnly.includes('amix=inputs=2:duration=first:normalize=0'));
    assert.ok(fTtsOnly.includes('loudnorm=I=-16:TP=-1.5:LRA=11'));
  });

  it('mixSegmentToFile() mixes real Pakistani Urdu edge-tts + stadium ambience + SIX SFX at -16 LUFS with true peak <= -1.5 dBTP', async () => {
    const mixer = new BroadcastAudioMixer();
    activeMixers.push(mixer);
    const comm = new AICommentaryEngine({ audioDir: trackTemp(fs.mkdtempSync(path.join(os.tmpdir(), 'lsbe-mix-tts-'))) });

    const ttsOut = trackTemp(path.join(os.tmpdir(), `lsbe-mix-ur-${Date.now()}.mp3`));
    await comm.synthesizeText('شاندار چھکا! گیند باؤنڈری کے پار!', 'ur', { outputPath: ttsOut });

    const mixedOut = trackTemp(path.join(os.tmpdir(), `lsbe-mixed-${Date.now()}.wav`));
    const res = await mixer.mixSegmentToFile({
      outputPath: mixedOut,
      durationSec: 5,
      ttsFile: ttsOut,
      sfxEvent: 'SIX'
    });

    assert.equal(res.ok, true);
    assert.equal(res.hasTts, true);
    assert.equal(res.hasSfx, true);
    assert.equal(res.anullsrcUsed, false);
    assert.ok(fs.existsSync(mixedOut));

    const probe = JSON.parse(
      execFileSync('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_streams', mixedOut], { encoding: 'utf8' })
    );
    assert.equal(Number(probe.streams[0].sample_rate), 48000);
    assert.equal(Number(probe.streams[0].channels), 2);

    const vol = measureVolumedetect(mixedOut);
    assert.ok(vol.meanVolumeDb > -35, `Mixed mean_volume (${vol.meanVolumeDb} dB) must be > -35 dB`);
    assert.ok(vol.maxVolumeDb <= -1.0, `Mixed max_volume (${vol.maxVolumeDb} dB) must be <= -1.0 dB`);

    const loud = measureLoudnorm(mixedOut);
    assert.ok(loud.inputTp <= -1.5, `Mixed true peak (${loud.inputTp} dBTP) must be <= -1.5 dBTP`);
    assert.ok(loud.inputI > -22 && loud.inputI < -12, `Mixed integrated LUFS (${loud.inputI}) should be near -16 LUFS`);
  });

  it('createLiveAudioStream() emits continuous non-zero 48kHz stereo PCM, responds to triggerSfx, and stops cleanly', async () => {
    const mixer = new BroadcastAudioMixer();
    activeMixers.push(mixer);
    await mixer.ensureAudioAssets();

    const stream = mixer.createLiveAudioStream();
    mixer.triggerSfx('SIX');

    const chunks = [];
    let totalBytes = 0;

    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for live PCM chunks')), 2000);
      stream.on('data', (chunk) => {
        chunks.push(chunk);
        totalBytes += chunk.length;
        if (totalBytes >= 19200) {
          clearTimeout(timeout);
          resolve();
        }
      });
    });

    const combined = Buffer.concat(chunks);
    let maxAbsSample = 0;
    for (let i = 0; i < combined.length - 1; i += 2) {
      const sample = Math.abs(combined.readInt16LE(i));
      if (sample > maxAbsSample) maxAbsSample = sample;
    }

    assert.ok(totalBytes >= 19200, `Expected >= 19200 PCM bytes, got ${totalBytes}`);
    assert.ok(maxAbsSample > 50, `Expected non-silent live PCM samples, maxAbsSample=${maxAbsSample}`);
    assert.equal(mixer.getStatus().liveBusActive, true);
    assert.equal(mixer.getStatus().anullsrcUsed, false);

    assert.throws(() => mixer.triggerSfx('INVALID_SFX'), /Unsupported SFX/);

    mixer.stop();
    assert.equal(mixer.getStatus().liveBusActive, false);
    assert.equal(mixer.getStatus().activeStreams, 0);
  });
});
