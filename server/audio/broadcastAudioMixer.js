const { execFile, spawn } = require('child_process');
const { PassThrough } = require('stream');
const { EventEmitter } = require('events');
const path = require('path');
const fs = require('fs');

const SUPPORTED_SFX = ['FOUR', 'SIX', 'WICKET'];
const SAMPLE_RATE = 48000;
const CHANNELS = 2;
const BYTES_PER_SAMPLE = 2; // s16le
const BYTES_PER_FRAME = CHANNELS * BYTES_PER_SAMPLE; // 4 bytes
const TICK_MS = 40;
const FRAMES_PER_TICK = Math.round((SAMPLE_RATE * TICK_MS) / 1000); // 1920 frames
const BYTES_PER_TICK = FRAMES_PER_TICK * BYTES_PER_FRAME; // 7680 bytes

function execFileAsync(bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { maxBuffer: 10 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        const msg = stderr ? `${err.message}: ${stderr.trim()}` : err.message;
        return reject(new Error(msg));
      }
      resolve({ stdout, stderr });
    });
  });
}

function readWavPcmSync(wavPath) {
  if (!fs.existsSync(wavPath)) return null;
  const buf = fs.readFileSync(wavPath);
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return null;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    offset += 8;
    if (chunkId === 'data') {
      const end = Math.min(buf.length, offset + chunkSize);
      const usableLen = Math.floor((end - offset) / BYTES_PER_FRAME) * BYTES_PER_FRAME;
      return buf.subarray(offset, offset + usableLen);
    }
    offset += chunkSize + (chunkSize % 2);
  }
  return null;
}

function decodeAudioToPcm(filePath) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel', 'error',
        '-i', filePath,
        '-f', 's16le',
        '-ar', String(SAMPLE_RATE),
        '-ac', String(CHANNELS),
        'pipe:1'
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const chunks = [];
    let errText = '';
    proc.stdout.on('data', (chunk) => chunks.push(chunk));
    proc.stderr.on('data', (chunk) => { errText += chunk.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(`FFmpeg PCM decode failed (code ${code}): ${errText.trim()}`));
      }
      const raw = Buffer.concat(chunks);
      const usableLen = Math.floor(raw.length / BYTES_PER_FRAME) * BYTES_PER_FRAME;
      resolve(raw.subarray(0, usableLen));
    });
  });
}

class BroadcastAudioMixer extends EventEmitter {
  constructor(options = {}) {
    super();
    this.targetLufs = Number(options.targetLufs ?? process.env.AUDIO_TARGET_LUFS ?? -16);
    this.truePeak = Number(options.truePeak ?? process.env.AUDIO_TRUE_PEAK ?? -1.5);
    this.ambienceVolume = Number(options.ambienceVolume ?? process.env.AMBIENCE_VOLUME ?? 0.14);
    this.sfxVolume = Number(options.sfxVolume ?? process.env.SFX_VOLUME ?? 0.55);
    this.assetsDir = options.assetsDir || path.join(__dirname, '..', '..', 'assets', 'audio');
    this.sampleRate = SAMPLE_RATE;
    this.channels = CHANNELS;

    this.assetPaths = {
      ambience: path.join(this.assetsDir, 'stadium_ambience.wav'),
      FOUR: path.join(this.assetsDir, 'sfx_four.wav'),
      SIX: path.join(this.assetsDir, 'sfx_six.wav'),
      WICKET: path.join(this.assetsDir, 'sfx_wicket.wav')
    };

    this.pcmCache = {
      ambience: null,
      FOUR: null,
      SIX: null,
      WICKET: null
    };

    this.assetsReady = false;
    this.liveStreams = new Set();
    this.pumpTimer = null;
    this.ambienceOffset = 0;
    this.ttsQueue = [];
    this.activeTts = null;
    this.activeSfxLayers = [];
    this.duckGain = 1.0;

    this.lastSfx = null;
    this.lastTtsAt = null;
    this.totalTtsPlayed = 0;
    this.totalSfxTriggered = 0;

    this._tryLoadCachedWavPcmSync();
  }

  _tryLoadCachedWavPcmSync() {
    let allPresent = true;
    for (const [key, filePath] of Object.entries(this.assetPaths)) {
      const pcm = readWavPcmSync(filePath);
      if (pcm && pcm.length > 0) {
        this.pcmCache[key] = pcm;
      } else {
        allPresent = false;
      }
    }
    this.assetsReady = allPresent;
  }

  async ensureAudioAssets() {
    fs.mkdirSync(this.assetsDir, { recursive: true });

    const jobs = [
      {
        key: 'ambience',
        outPath: this.assetPaths.ambience,
        args: [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-f', 'lavfi', '-i', 'anoisesrc=color=pink:sample_rate=48000:duration=12:amplitude=0.35',
          '-f', 'lavfi', '-i', 'anoisesrc=color=brown:sample_rate=48000:duration=12:amplitude=0.35',
          '-filter_complex',
          '[0:a]highpass=f=180,lowpass=f=2200,bandpass=f=650:width_type=h:w=900,tremolo=f=0.35:d=0.25,volume=0.55[mid];' +
          '[1:a]lowpass=f=320,volume=0.45[low];' +
          '[mid][low]amix=inputs=2:duration=first:normalize=0,aformat=sample_rates=48000:channel_layouts=stereo,afade=t=in:st=0:d=0.4,afade=t=out:st=11.6:d=0.4,alimiter=limit=0.7[out]',
          '-map', '[out]', '-c:a', 'pcm_s16le', this.assetPaths.ambience
        ]
      },
      {
        key: 'FOUR',
        outPath: this.assetPaths.FOUR,
        args: [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-f', 'lavfi', '-i', 'anoisesrc=color=pink:sample_rate=48000:duration=2.2:amplitude=0.7',
          '-f', 'lavfi', '-i', 'sine=frequency=523.25:sample_rate=48000:duration=0.35',
          '-filter_complex',
          '[0:a]highpass=f=350,lowpass=f=4200,afade=t=in:st=0:d=0.18,afade=t=out:st=1.4:d=0.8,volume=0.75[roar];' +
          '[1:a]afade=t=in:st=0:d=0.02,afade=t=out:st=0.15:d=0.2,volume=0.18[chime];' +
          '[roar][chime]amix=inputs=2:duration=first:normalize=0,aformat=sample_rates=48000:channel_layouts=stereo,alimiter=limit=0.85[out]',
          '-map', '[out]', '-c:a', 'pcm_s16le', this.assetPaths.FOUR
        ]
      },
      {
        key: 'SIX',
        outPath: this.assetPaths.SIX,
        args: [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-f', 'lavfi', '-i', 'anoisesrc=color=pink:sample_rate=48000:duration=3.2:amplitude=0.85',
          '-f', 'lavfi', '-i', 'anoisesrc=color=white:sample_rate=48000:duration=3.2:amplitude=0.35',
          '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.6',
          '-f', 'lavfi', '-i', 'sine=frequency=659.25:sample_rate=48000:duration=0.6',
          '-filter_complex',
          '[0:a]highpass=f=220,lowpass=f=4800,afade=t=in:st=0:d=0.12,afade=t=out:st=2.2:d=1.0,volume=0.85[roar1];' +
          '[1:a]bandpass=f=1800:width_type=h:w=1600,afade=t=in:st=0.05:d=0.15,afade=t=out:st=2.0:d=1.2,volume=0.35[clap];' +
          '[2:a][3:a]amix=inputs=2:duration=first:normalize=0,afade=t=in:st=0:d=0.03,afade=t=out:st=0.3:d=0.3,volume=0.18[horn];' +
          '[roar1][clap][horn]amix=inputs=3:duration=first:normalize=0,aformat=sample_rates=48000:channel_layouts=stereo,alimiter=limit=0.89[out]',
          '-map', '[out]', '-c:a', 'pcm_s16le', this.assetPaths.SIX
        ]
      },
      {
        key: 'WICKET',
        outPath: this.assetPaths.WICKET,
        args: [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-f', 'lavfi', '-i', 'anoisesrc=color=pink:sample_rate=48000:duration=3.0:amplitude=0.8',
          '-f', 'lavfi', '-i', 'sine=frequency=190:sample_rate=48000:duration=0.22',
          '-f', 'lavfi', '-i', 'sine=frequency=135:sample_rate=48000:duration=0.28',
          '-filter_complex',
          '[0:a]highpass=f=250,lowpass=f=3600,afade=t=in:st=0.15:d=0.2,afade=t=out:st=2.0:d=1.0,volume=0.8[crowd];' +
          '[1:a][2:a]amix=inputs=2:duration=longest:normalize=0,afade=t=in:st=0:d=0.01,afade=t=out:st=0.05:d=0.22,volume=0.55[stump];' +
          '[crowd][stump]amix=inputs=2:duration=first:normalize=0,aformat=sample_rates=48000:channel_layouts=stereo,alimiter=limit=0.89[out]',
          '-map', '[out]', '-c:a', 'pcm_s16le', this.assetPaths.WICKET
        ]
      }
    ];

    for (const job of jobs) {
      const exists = fs.existsSync(job.outPath) && fs.statSync(job.outPath).size > 1000;
      if (!exists) {
        await execFileAsync('ffmpeg', job.args, { timeout: 20000 });
      }
      this.pcmCache[job.key] = readWavPcmSync(job.outPath);
    }

    this.assetsReady = Object.values(this.pcmCache).every((b) => b && b.length > 0);
    return { ...this.assetPaths };
  }

  async ensureAssets() {
    return this.ensureAudioAssets();
  }

  buildBroadcastFilterComplex({
    hasTts = true,
    hasSfx = false,
    ambienceVolume = this.ambienceVolume,
    sfxVolume = this.sfxVolume,
    targetLufs = this.targetLufs,
    truePeak = this.truePeak,
    ttsOffsetMs = 400,
    sfxOffsetMs = 150
  } = {}) {
    const ambVol = Number(ambienceVolume);
    const sfxVol = Number(sfxVolume);
    const lufs = Number(targetLufs);
    const tp = Number(truePeak);
    const ttsDelay = Math.max(0, Math.round(Number(ttsOffsetMs)));
    const sfxDelay = Math.max(0, Math.round(Number(sfxOffsetMs)));

    if (hasTts && hasSfx) {
      return [
        `[0:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=${ambVol}[amb]`,
        `[1:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${ttsDelay}|${ttsDelay},apad,asplit=2[vo][sc]`,
        `[2:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${sfxDelay}|${sfxDelay},volume=${sfxVol},apad[sfx]`,
        `[amb][sc]sidechaincompress=threshold=0.04:ratio=8:attack=20:release=400[duck]`,
        `[vo][duck][sfx]amix=inputs=3:duration=first:normalize=0,loudnorm=I=${lufs}:TP=${tp}:LRA=11[aout]`
      ].join(';');
    }

    if (hasTts && !hasSfx) {
      return [
        `[0:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=${ambVol}[amb]`,
        `[1:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${ttsDelay}|${ttsDelay},apad,asplit=2[vo][sc]`,
        `[amb][sc]sidechaincompress=threshold=0.04:ratio=8:attack=20:release=400[duck]`,
        `[vo][duck]amix=inputs=2:duration=first:normalize=0,loudnorm=I=${lufs}:TP=${tp}:LRA=11[aout]`
      ].join(';');
    }

    if (!hasTts && hasSfx) {
      return [
        `[0:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=${ambVol}[amb]`,
        `[1:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${sfxDelay}|${sfxDelay},volume=${sfxVol},apad[sfx]`,
        `[amb][sfx]amix=inputs=2:duration=first:normalize=0,loudnorm=I=${lufs}:TP=${tp}:LRA=11[aout]`
      ].join(';');
    }

    return `[0:a]aformat=sample_rates=48000:channel_layouts=stereo,loudnorm=I=${lufs}:TP=${tp}:LRA=11[aout]`;
  }

  buildMixFilterComplex(opts = {}) {
    return this.buildBroadcastFilterComplex(opts);
  }

  resolveSfxPath(sfxType) {
    if (!sfxType) return null;
    const normalized = String(sfxType).trim().toUpperCase();
    if (!SUPPORTED_SFX.includes(normalized)) return null;
    return this.assetPaths[normalized];
  }

  async mixSegmentToFile({
    outputPath,
    durationSec = 6,
    ttsFile = null,
    ttsPath = null,
    sfxEvent = null,
    sfxType = null,
    sfxOffsetSec = 0.15,
    ttsOffsetSec = 0.4
  } = {}) {
    if (!outputPath) {
      throw new Error('outputPath is required for mixSegmentToFile');
    }

    await this.ensureAudioAssets();
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });

    const resolvedTts = ttsFile || ttsPath || null;
    const hasTts = Boolean(resolvedTts && fs.existsSync(resolvedTts));

    const requestedSfx = sfxEvent || sfxType || null;
    const resolvedSfxPath = this.resolveSfxPath(requestedSfx);
    const hasSfx = Boolean(resolvedSfxPath && fs.existsSync(resolvedSfxPath));

    const filterComplex = this.buildBroadcastFilterComplex({
      hasTts,
      hasSfx,
      ambienceVolume: Math.max(this.ambienceVolume, 0.2),
      sfxVolume: this.sfxVolume,
      targetLufs: this.targetLufs,
      truePeak: this.truePeak,
      ttsOffsetMs: Math.round(Number(ttsOffsetSec) * 1000),
      sfxOffsetMs: Math.round(Number(sfxOffsetSec) * 1000)
    });

    const args = [
      '-y',
      '-hide_banner',
      '-loglevel', 'error',
      '-stream_loop', '-1',
      '-i', this.assetPaths.ambience
    ];

    if (hasTts) {
      args.push('-i', resolvedTts);
    }
    if (hasSfx) {
      args.push('-i', resolvedSfxPath);
    }

    args.push(
      '-t', String(durationSec),
      '-filter_complex', filterComplex,
      '-map', '[aout]',
      '-c:a', 'pcm_s16le',
      '-ar', String(this.sampleRate),
      '-ac', String(this.channels),
      outputPath
    );

    await execFileAsync('ffmpeg', args, { timeout: 30000 });

    return {
      ok: true,
      outputPath,
      durationSec: Number(durationSec),
      hasTts,
      hasSfx,
      sfxType: hasSfx ? String(requestedSfx).toUpperCase() : null,
      targetLufs: this.targetLufs,
      truePeak: this.truePeak,
      anullsrcUsed: false
    };
  }

  enqueueTTS(item) {
    if (!item) return false;
    const filePath = item.audioPath || item.filePath;
    if (!filePath || !fs.existsSync(filePath)) return false;

    const priority = item.priority === 'high' ? 'high' : 'normal';
    const entry = {
      id: item.id || `tts-${Date.now()}`,
      filePath,
      priority,
      eventKey: item.eventKey || 'MANUAL',
      language: item.language || 'ur',
      pcm: null,
      offset: 0
    };

    if (priority === 'high') {
      // Drop queued normal filler so urgent wicket/six commentary plays immediately
      this.ttsQueue = this.ttsQueue.filter((q) => q.priority === 'high');
    }

    this.ttsQueue.push(entry);
    this.lastTtsAt = new Date().toISOString();

    decodeAudioToPcm(filePath)
      .then((pcm) => {
        entry.pcm = pcm;
        if (priority === 'high' && this.activeTts && this.activeTts.priority !== 'high') {
          // Preempt currently playing low-priority filler
          this.activeTts = null;
        }
        this.emit('ttsEnqueued', { id: entry.id, priority, bytes: pcm.length });
      })
      .catch(() => {
        this.ttsQueue = this.ttsQueue.filter((q) => q !== entry);
      });

    return true;
  }

  triggerSfx(type) {
    const normalized = String(type || '').trim().toUpperCase();
    if (!SUPPORTED_SFX.includes(normalized)) {
      throw new Error(`Unsupported SFX type: ${type}. Expected one of ${SUPPORTED_SFX.join(', ')}`);
    }

    if (!this.pcmCache[normalized]) {
      this._tryLoadCachedWavPcmSync();
    }

    const pcm = this.pcmCache[normalized];
    if (pcm && pcm.length > 0) {
      this.activeSfxLayers.push({ type: normalized, pcm, offset: 0 });
    }

    this.lastSfx = {
      type: normalized,
      triggeredAt: new Date().toISOString()
    };
    this.totalSfxTriggered += 1;
    this.emit('sfxTriggered', this.lastSfx);

    return { ok: true, type: normalized, queued: Boolean(pcm && pcm.length > 0) };
  }

  attachStateManager(stateManager) {
    if (!stateManager) return this;
    const handleBall = (ballEvent) => {
      if (!ballEvent) return;
      if (ballEvent.isWicket) {
        this.triggerSfx('WICKET');
      } else if (ballEvent.isSix || Number(ballEvent.runs) === 6) {
        this.triggerSfx('SIX');
      } else if (ballEvent.isFour || Number(ballEvent.runs) === 4) {
        this.triggerSfx('FOUR');
      }
    };

    if (typeof stateManager.on === 'function') {
      stateManager.on('ball', handleBall);
    }
    return this;
  }

  createLiveAudioStream() {
    if (!this.pcmCache.ambience) {
      this._tryLoadCachedWavPcmSync();
    }
    if (!this.pcmCache.ambience) {
      // Trigger async asset creation if WAVs were deleted at runtime
      this.ensureAudioAssets().catch(() => {});
    }

    const stream = new PassThrough({ highWaterMark: BYTES_PER_TICK * 8 });
    this.liveStreams.add(stream);

    const cleanup = () => {
      this.liveStreams.delete(stream);
      if (this.liveStreams.size === 0) {
        this._stopPump();
      }
    };

    stream.once('close', cleanup);
    stream.once('error', cleanup);
    stream.once('end', cleanup);

    this._startPump();
    return stream;
  }

  _startPump() {
    if (this.pumpTimer) return;
    this.pumpTimer = setInterval(() => {
      this._renderAndPushTick();
    }, TICK_MS);
    if (typeof this.pumpTimer.unref === 'function') {
      this.pumpTimer.unref();
    }
  }

  _stopPump() {
    if (this.pumpTimer) {
      clearInterval(this.pumpTimer);
      this.pumpTimer = null;
    }
  }

  _nextReadyTts() {
    if (this.activeTts && this.activeTts.pcm && this.activeTts.offset < this.activeTts.pcm.length) {
      return this.activeTts;
    }
    this.activeTts = null;
    const readyIdx = this.ttsQueue.findIndex((item) => item.pcm && item.pcm.length > 0);
    if (readyIdx !== -1) {
      this.activeTts = this.ttsQueue.splice(readyIdx, 1)[0];
      this.totalTtsPlayed += 1;
      return this.activeTts;
    }
    return null;
  }

  _renderAndPushTick() {
    if (this.liveStreams.size === 0) {
      this._stopPump();
      return;
    }

    const out = Buffer.alloc(BYTES_PER_TICK);
    const amb = this.pcmCache.ambience;
    const tts = this._nextReadyTts();
    const ttsActive = Boolean(tts);

    // Smooth ducking envelope: ~20ms attack down to 0.22, ~400ms release back to 1.0
    const targetDuck = ttsActive ? 0.22 : 1.0;
    const stepAlpha = ttsActive ? 0.65 : 0.12;
    this.duckGain += (targetDuck - this.duckGain) * stepAlpha;

    const ambGain = this.ambienceVolume * this.duckGain;
    const sfxGain = this.sfxVolume;

    for (let byteIdx = 0; byteIdx < BYTES_PER_TICK; byteIdx += 2) {
      let sample = 0;

      if (amb && amb.length >= 2) {
        sample += amb.readInt16LE(this.ambienceOffset) * ambGain;
        this.ambienceOffset += 2;
        if (this.ambienceOffset >= amb.length) {
          this.ambienceOffset = 0;
        }
      } else {
        // Ultra-low subtle ambient fallback only during first ms while WAV assets generate
        sample += ((Math.random() * 2 - 1) * 420) * ambGain;
      }

      if (tts && tts.offset + 2 <= tts.pcm.length) {
        sample += tts.pcm.readInt16LE(tts.offset) * 0.92;
        tts.offset += 2;
      }

      for (let i = 0; i < this.activeSfxLayers.length; i += 1) {
        const layer = this.activeSfxLayers[i];
        if (layer.offset + 2 <= layer.pcm.length) {
          sample += layer.pcm.readInt16LE(layer.offset) * sfxGain;
          layer.offset += 2;
        }
      }

      if (sample > 31000) sample = 31000;
      else if (sample < -31000) sample = -31000;

      out.writeInt16LE(Math.round(sample), byteIdx);
    }

    if (tts && tts.offset >= tts.pcm.length) {
      this.activeTts = null;
    }
    if (this.activeSfxLayers.length > 0) {
      this.activeSfxLayers = this.activeSfxLayers.filter((l) => l.offset < l.pcm.length);
    }

    for (const stream of Array.from(this.liveStreams)) {
      if (stream.destroyed || stream.writableEnded) {
        this.liveStreams.delete(stream);
        continue;
      }
      try {
        stream.write(out);
      } catch (_) {
        this.liveStreams.delete(stream);
      }
    }
  }

  stop() {
    this._stopPump();
    for (const stream of Array.from(this.liveStreams)) {
      try {
        stream.end();
        stream.destroy();
      } catch (_) {}
    }
    this.liveStreams.clear();
    this.ttsQueue = [];
    this.activeTts = null;
    this.activeSfxLayers = [];
    return this.getStatus();
  }

  stopLiveBus() {
    return this.stop();
  }

  getStatus() {
    return {
      ready: this.assetsReady,
      liveBusActive: Boolean(this.pumpTimer && this.liveStreams.size > 0),
      activeStreams: this.liveStreams.size,
      targetLufs: this.targetLufs,
      truePeak: this.truePeak,
      ambienceVolume: this.ambienceVolume,
      sfxVolume: this.sfxVolume,
      sampleRate: this.sampleRate,
      channels: this.channels,
      assetsReady: this.assetsReady,
      assets: {
        ambience: fs.existsSync(this.assetPaths.ambience),
        FOUR: fs.existsSync(this.assetPaths.FOUR),
        SIX: fs.existsSync(this.assetPaths.SIX),
        WICKET: fs.existsSync(this.assetPaths.WICKET)
      },
      queuedTtsCount: this.ttsQueue.length,
      activeTtsId: this.activeTts ? this.activeTts.id : null,
      activeSfxCount: this.activeSfxLayers.length,
      totalTtsPlayed: this.totalTtsPlayed,
      totalSfxTriggered: this.totalSfxTriggered,
      lastSfx: this.lastSfx,
      lastTtsAt: this.lastTtsAt,
      anullsrcUsed: false
    };
  }
}

module.exports = {
  BroadcastAudioMixer,
  SUPPORTED_SFX,
  SAMPLE_RATE,
  CHANNELS,
  BYTES_PER_TICK
};
