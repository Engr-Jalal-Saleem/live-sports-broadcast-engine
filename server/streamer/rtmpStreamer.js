const { spawn, execFile } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { BroadcastAudioMixer } = require('../audio/broadcastAudioMixer');
const { AICommentaryEngine } = require('../commentary/aiCommentary');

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

function redactStreamKeys(text, targets = []) {
  if (!text) return text;
  let safe = String(text);
  const secrets = new Set();
  for (const t of targets || []) {
    if (t && t.key && String(t.key).trim().length > 0) {
      secrets.add(String(t.key).trim());
    }
  }
  for (const envKey of ['YOUTUBE_STREAM_KEY', 'FACEBOOK_STREAM_KEY', 'TIKTOK_STREAM_KEY']) {
    const val = process.env[envKey];
    if (val && val.trim().length > 0) {
      secrets.add(val.trim());
    }
  }
  for (const secret of secrets) {
    safe = safe.split(secret).join('***REDACTED***');
  }
  return safe;
}

function computeBackoffMs(attempt, baseMs = 3000, maxMs = 30000) {
  const safeAttempt = Math.max(0, Number(attempt) || 0);
  return Math.min(maxMs, baseMs * Math.pow(2, Math.min(safeAttempt, 5)));
}

function parseVolumedetect(stderr) {
  const meanMatch = /mean_volume:\s*([-\d.]+)\s*dB/i.exec(stderr || '');
  const maxMatch = /max_volume:\s*([-\d.]+)\s*dB/i.exec(stderr || '');
  return {
    meanVolumeDb: meanMatch ? Number(meanMatch[1]) : null,
    maxVolumeDb: maxMatch ? Number(maxMatch[1]) : null
  };
}

function parseLoudnormJson(stderr) {
  const match = /\{[\s\S]*"input_i"[\s\S]*\}/.exec(stderr || '');
  if (!match) return { integratedLufs: null, truePeakDbtp: null, lra: null };
  try {
    const parsed = JSON.parse(match[0]);
    return {
      integratedLufs: parsed.input_i !== undefined ? Number(parsed.input_i) : null,
      truePeakDbtp: parsed.input_tp !== undefined ? Number(parsed.input_tp) : null,
      lra: parsed.input_lra !== undefined ? Number(parsed.input_lra) : null
    };
  } catch (_) {
    return { integratedLufs: null, truePeakDbtp: null, lra: null };
  }
}

function createSlotState() {
  return {
    active: false,
    status: 'stopped',
    pid: null,
    targets: [],
    startedAt: null,
    lastError: null,
    logs: [],
    proc: null,
    audioStream: null,
    reconnectCount: 0,
    consecutiveFailures: 0,
    nextReconnectMs: null,
    fps: 0,
    frames: 0,
    lastProgressAt: null,
    manualStop: false,
    reconnectTimer: null,
    watchdogTimer: null
  };
}

/**
 * 24/7 Cloud Headless RTMP Multi-Streamer with FFmpeg Health Watchdog
 * Streams 16:9 (YouTube + Facebook Live via tee muxer) and 9:16 (TikTok Live)
 * with real BroadcastAudioMixer (-16 LUFS) live PCM audio input.
 */
class CloudRTMPStreamer {
  constructor(port = Number(process.env.PORT || 4040), options = {}) {
    this.port = port;
    this.audioMixer = options.audioMixer || null;
    this.commentary = options.commentary || null;
    this.checkIntervalMs = Number(options.checkIntervalMs ?? process.env.WATCHDOG_CHECK_INTERVAL_MS ?? 10000);
    this.baseBackoffMs = Number(options.baseBackoffMs ?? 3000);
    this.maxBackoffMs = Number(options.maxBackoffMs ?? process.env.WATCHDOG_MAX_BACKOFF_MS ?? 30000);
    this.stallTimeoutMs = Number(options.stallTimeoutMs ?? 25000);
    this.spawnFn = options.spawnFn || spawn;
    this.execFileFn = options.execFileFn || execFileAsync;

    this.streams = {
      landscape: createSlotState(),
      vertical: createSlotState()
    };
  }

  setAudioMixer(mixer) {
    this.audioMixer = mixer || null;
    return this;
  }

  setCommentary(commentary) {
    this.commentary = commentary || null;
    return this;
  }

  computeBackoffMs(attempt) {
    return computeBackoffMs(attempt, this.baseBackoffMs, this.maxBackoffMs);
  }

  resolveEnvTargets(profile) {
    const targets = [];
    if (profile === 'landscape') {
      if (process.env.YOUTUBE_RTMP_URL && process.env.YOUTUBE_STREAM_KEY) {
        targets.push({
          platform: 'youtube',
          url: process.env.YOUTUBE_RTMP_URL.trim(),
          key: process.env.YOUTUBE_STREAM_KEY.trim()
        });
      }
      if (process.env.FACEBOOK_RTMP_URL && process.env.FACEBOOK_STREAM_KEY) {
        targets.push({
          platform: 'facebook',
          url: process.env.FACEBOOK_RTMP_URL.trim(),
          key: process.env.FACEBOOK_STREAM_KEY.trim()
        });
      }
    } else if (profile === 'vertical') {
      if (process.env.TIKTOK_RTMP_URL && process.env.TIKTOK_STREAM_KEY) {
        targets.push({
          platform: 'tiktok',
          url: process.env.TIKTOK_RTMP_URL.trim(),
          key: process.env.TIKTOK_STREAM_KEY.trim()
        });
      }
    }
    return targets;
  }

  _formatSlotStatus(slot) {
    const uptimeSec = slot.active && slot.startedAt
      ? Math.max(0, Math.round((Date.now() - Date.parse(slot.startedAt)) / 1000))
      : 0;

    return {
      active: slot.active,
      status: slot.status,
      pid: slot.pid,
      targets: slot.targets.map((t) => t.platform || 'rtmp'),
      startedAt: slot.startedAt,
      uptimeSec,
      fps: slot.fps,
      frames: slot.frames,
      reconnectCount: slot.reconnectCount,
      nextReconnectMs: slot.nextReconnectMs,
      lastError: slot.lastError ? redactStreamKeys(slot.lastError, slot.targets) : null,
      audioSource: 'broadcastAudioMixer',
      watchdogEnabled: true
    };
  }

  getStatus() {
    return {
      landscape: this._formatSlotStatus(this.streams.landscape),
      vertical: this._formatSlotStatus(this.streams.vertical)
    };
  }

  buildFFmpegArgs({
    display = 98,
    width = 1920,
    height = 1080,
    fps = 30,
    bitrate = '4500k',
    rtmpOutputs = [],
    audioInputMode = 'pipe',
    ambiencePath = null,
    targetLufs = Number(process.env.AUDIO_TARGET_LUFS || -16),
    truePeak = Number(process.env.AUDIO_TRUE_PEAK || -1.5)
  }) {
    const numericKbps = parseInt(String(bitrate), 10) || 4500;
    const bufsize = `${numericKbps * 2}k`;

    const args = [
      '-hide_banner',
      '-f', 'x11grab',
      '-video_size', `${width}x${height}`,
      '-framerate', String(fps),
      '-i', `:${display}.0`
    ];

    if (audioInputMode === 'ambience' && ambiencePath) {
      args.push('-stream_loop', '-1', '-i', ambiencePath);
    } else {
      args.push('-f', 's16le', '-ar', '48000', '-ac', '2', '-i', 'pipe:0');
    }

    args.push(
      '-af', `loudnorm=I=${targetLufs}:TP=${truePeak}:LRA=11`,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-tune', 'zerolatency',
      '-pix_fmt', 'yuv420p',
      '-vsync', 'cfr',
      '-r', String(fps),
      '-g', String(fps * 2),
      '-b:v', String(bitrate),
      '-maxrate', String(bitrate),
      '-bufsize', bufsize,
      '-c:a', 'aac',
      '-b:a', '192k',
      '-ar', '48000',
      '-ac', '2'
    );

    if (rtmpOutputs.length === 1) {
      args.push('-map', '0:v', '-map', '1:a', '-f', 'flv', rtmpOutputs[0]);
    } else if (rtmpOutputs.length > 1) {
      const teeSpec = rtmpOutputs.map((url) => `[f=flv:onfail=ignore]${url}`).join('|');
      args.push('-flags', '+global_header', '-map', '0:v', '-map', '1:a', '-f', 'tee', teeSpec);
    }

    return args;
  }

  _clearSlotTimers(slot) {
    if (slot.reconnectTimer) {
      clearTimeout(slot.reconnectTimer);
      slot.reconnectTimer = null;
    }
    if (slot.watchdogTimer) {
      clearInterval(slot.watchdogTimer);
      slot.watchdogTimer = null;
    }
  }

  _destroySlotAudio(slot) {
    if (slot.audioStream) {
      try {
        slot.audioStream.unpipe();
        slot.audioStream.destroy();
      } catch (_) {}
      slot.audioStream = null;
    }
  }

  _startWatchdog(profile, slot) {
    if (slot.watchdogTimer) clearInterval(slot.watchdogTimer);
    slot.watchdogTimer = setInterval(() => {
      if (!slot.active || !slot.proc) return;
      const now = Date.now();
      const startedMs = slot.startedAt ? Date.parse(slot.startedAt) : now;
      if (now - startedMs >= 30000 && slot.consecutiveFailures > 0) {
        slot.consecutiveFailures = 0;
      }
      if (slot.lastProgressAt && (now - slot.lastProgressAt) > this.stallTimeoutMs) {
        slot.lastError = `Watchdog: FFmpeg stalled for >${Math.round(this.stallTimeoutMs / 1000)}s; restarting ${profile}`;
        try {
          slot.proc.kill('SIGTERM');
        } catch (_) {}
      }
    }, this.checkIntervalMs);
    if (typeof slot.watchdogTimer.unref === 'function') {
      slot.watchdogTimer.unref();
    }
  }

  _scheduleReconnect(profile, slot, targets) {
    if (slot.manualStop || !targets || targets.length === 0) return;
    if (slot.reconnectTimer) clearTimeout(slot.reconnectTimer);

    const delayMs = this.computeBackoffMs(slot.consecutiveFailures);
    slot.consecutiveFailures += 1;
    slot.reconnectCount += 1;
    slot.status = 'reconnecting';
    slot.nextReconnectMs = delayMs;

    slot.reconnectTimer = setTimeout(() => {
      slot.reconnectTimer = null;
      slot.nextReconnectMs = null;
      if (!slot.manualStop) {
        this.startStream(profile, targets);
      }
    }, delayMs);
  }

  startStream(profile, targets) {
    const slot = this.streams[profile];
    if (!slot) throw new Error('Invalid profile');
    if (slot.active) return this.getStatus();

    this._clearSlotTimers(slot);
    slot.manualStop = false;
    slot.nextReconnectMs = null;

    const rawTargets = Array.isArray(targets) ? targets : this.resolveEnvTargets(profile);
    const validTargets = rawTargets.filter(
      (t) => t && typeof t.url === 'string' && t.url.trim() && typeof t.key === 'string' && t.key.trim()
    );

    if (!validTargets.length) {
      slot.active = false;
      slot.pid = null;
      slot.targets = [];
      slot.status = 'standby';
      slot.lastError = 'Standby: No RTMP stream key configured for this profile.';
      return this.getStatus();
    }

    const isVertical = profile === 'vertical';
    const width = isVertical ? 1080 : 1920;
    const height = isVertical ? 1920 : 1080;
    const display = isVertical ? 99 : 98;
    const fps = Number(process.env.STREAM_FPS || 30);
    const bitrate = isVertical
      ? process.env.STREAM_BITRATE_9X16 || '3500k'
      : process.env.STREAM_BITRATE_16X9 || '4500k';

    const rtmpOutputs = validTargets.map((t) => `${t.url.trim().replace(/\/$/, '')}/${t.key.trim()}`);
    const usePipeAudio = Boolean(this.audioMixer);
    const ambienceFallback = this.audioMixer?.assetPaths?.ambience || path.join(__dirname, '..', '..', 'assets', 'audio', 'stadium_ambience.wav');
    const audioInputMode = usePipeAudio ? 'pipe' : (fs.existsSync(ambienceFallback) ? 'ambience' : 'pipe');

    const args = this.buildFFmpegArgs({
      display,
      width,
      height,
      fps,
      bitrate,
      rtmpOutputs,
      audioInputMode,
      ambiencePath: audioInputMode === 'ambience' ? ambienceFallback : null
    });

    try {
      const proc = this.spawnFn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] });
      slot.active = true;
      slot.status = 'starting';
      slot.pid = proc.pid || null;
      slot.targets = validTargets;
      slot.startedAt = new Date().toISOString();
      slot.lastProgressAt = Date.now();
      slot.lastError = null;
      slot.fps = 0;
      slot.frames = 0;
      slot.proc = proc;

      if (audioInputMode === 'pipe' && this.audioMixer && proc.stdin) {
        const liveAudio = this.audioMixer.createLiveAudioStream();
        slot.audioStream = liveAudio;
        proc.stdin.on('error', () => {});
        liveAudio.pipe(proc.stdin);
      }

      if (proc.stderr && typeof proc.stderr.on === 'function') {
        proc.stderr.on('data', (chunk) => {
          const line = redactStreamKeys(chunk.toString().trim(), validTargets);
          if (!line) return;
          slot.logs.push(line);
          if (slot.logs.length > 30) slot.logs.shift();

          const frameMatch = /frame=\s*(\d+)/.exec(line);
          const fpsMatch = /fps=\s*([\d.]+)/.exec(line);
          if (frameMatch) {
            slot.frames = Number(frameMatch[1]);
            slot.lastProgressAt = Date.now();
            slot.status = 'live';
          }
          if (fpsMatch) {
            slot.fps = Number(fpsMatch[1]);
          }
        });
      }

      this._startWatchdog(profile, slot);

      proc.on('error', (err) => {
        slot.active = false;
        slot.pid = null;
        slot.status = 'error';
        slot.lastError = redactStreamKeys(
          `FFmpeg spawn error: ${err.message}. Run inside Docker/Linux VPS with Xvfb + FFmpeg installed.`,
          validTargets
        );
        this._clearSlotTimers(slot);
        this._destroySlotAudio(slot);
        if (!slot.manualStop) {
          this._scheduleReconnect(profile, slot, validTargets);
        }
      });

      proc.on('exit', (code) => {
        slot.active = false;
        slot.pid = null;
        slot.proc = null;
        this._clearSlotTimers(slot);
        this._destroySlotAudio(slot);

        if (slot.manualStop) {
          slot.status = 'stopped';
          return;
        }

        if (code !== 0 && code !== null) {
          slot.lastError = `FFmpeg exited with code ${code}`;
        }
        this._scheduleReconnect(profile, slot, validTargets);
      });
    } catch (err) {
      slot.active = false;
      slot.pid = null;
      slot.status = 'error';
      slot.lastError = redactStreamKeys(err.message, validTargets);
    }

    return this.getStatus();
  }

  stopStream(profile) {
    const slot = this.streams[profile];
    if (!slot) throw new Error('Invalid profile');

    slot.manualStop = true;
    slot.nextReconnectMs = null;
    this._clearSlotTimers(slot);
    this._destroySlotAudio(slot);

    if (slot.proc) {
      try {
        slot.proc.kill('SIGTERM');
      } catch (_) {}
      slot.proc = null;
    }

    slot.active = false;
    slot.pid = null;
    slot.status = 'stopped';
    slot.fps = 0;
    return this.getStatus();
  }

  stopAll() {
    this.stopStream('landscape');
    this.stopStream('vertical');
    return this.getStatus();
  }

  async runDryRun({
    outputPath,
    durationSec = 6,
    layout = 'landscape',
    includeTtsText = true,
    language = 'ur',
    sfxEvent,
    sfxType,
    audioMixer,
    commentary
  } = {}) {
    const isVertical = layout === 'vertical' || layout === '9x16';
    const normalizedLayout = isVertical ? 'vertical' : 'landscape';
    const width = isVertical ? 1080 : 1920;
    const height = isVertical ? 1920 : 1080;
    const fps = Number(process.env.STREAM_FPS || 30);
    const bitrate = isVertical
      ? process.env.STREAM_BITRATE_9X16 || '3500k'
      : process.env.STREAM_BITRATE_16X9 || '4500k';
    const numericKbps = parseInt(String(bitrate), 10) || 4500;
    const bufsize = `${numericKbps * 2}k`;
    const dur = Math.max(2, Math.min(30, Number(durationSec) || 6));

    const resolvedOutput = outputPath || path.join(os.tmpdir(), `lsbe-dry-run-${normalizedLayout}-${Date.now()}.flv`);
    fs.mkdirSync(path.dirname(resolvedOutput), { recursive: true });

    const mixer = audioMixer || this.audioMixer || new BroadcastAudioMixer();
    const comm = commentary || this.commentary || new AICommentaryEngine();

    await mixer.ensureAudioAssets();

    const stamp = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const tempTtsPath = path.join(os.tmpdir(), `lsbe-dry-tts-${stamp}.mp3`);
    const tempAudioWav = path.join(os.tmpdir(), `lsbe-dry-mix-${stamp}.wav`);

    let ttsPath = null;
    let ttsUsed = false;
    const resolvedSfx = sfxEvent !== undefined ? sfxEvent : (sfxType !== undefined ? sfxType : 'SIX');

    try {
      if (includeTtsText) {
        const lang = language === 'en' ? 'en' : 'ur';
        const ttsText = typeof includeTtsText === 'string' && includeTtsText.trim()
          ? includeTtsText.trim()
          : (lang === 'ur'
            ? 'زبردست چھکا! پاکستان کا شاندار شاٹ، اسٹیڈیم گونج اٹھا!'
            : 'Massive six over long on! The stadium erupts!');
        try {
          await comm.synthesizeText(ttsText, lang, { outputPath: tempTtsPath, enqueue: false });
          if (fs.existsSync(tempTtsPath) && fs.statSync(tempTtsPath).size > 100) {
            ttsPath = tempTtsPath;
            ttsUsed = true;
          }
        } catch (_) {
          ttsUsed = false;
        }
      }

      await mixer.mixSegmentToFile({
        outputPath: tempAudioWav,
        durationSec: dur,
        ttsFile: ttsPath,
        sfxEvent: resolvedSfx
      });

      await this.execFileFn(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel', 'error',
          '-f', 'lavfi',
          '-i', `testsrc2=size=${width}x${height}:rate=${fps}:duration=${dur}`,
          '-i', tempAudioWav,
          '-t', String(dur),
          '-c:v', 'libx264',
          '-preset', 'veryfast',
          '-tune', 'zerolatency',
          '-pix_fmt', 'yuv420p',
          '-vsync', 'cfr',
          '-r', String(fps),
          '-g', String(fps * 2),
          '-b:v', bitrate,
          '-maxrate', bitrate,
          '-bufsize', bufsize,
          '-c:a', 'aac',
          '-b:a', '192k',
          '-ar', '48000',
          '-ac', '2',
          '-map', '0:v:0',
          '-map', '1:a:0',
          '-shortest',
          '-f', 'flv',
          resolvedOutput
        ],
        { timeout: 45000 }
      );

      const probeRes = await this.execFileFn(
        'ffprobe',
        ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', resolvedOutput],
        { timeout: 15000 }
      );
      const probe = JSON.parse(probeRes.stdout || '{}');
      const vStream = (probe.streams || []).find((s) => s.codec_type === 'video') || {};
      const aStream = (probe.streams || []).find((s) => s.codec_type === 'audio') || {};

      const volRes = await this.execFileFn(
        'ffmpeg',
        ['-hide_banner', '-i', resolvedOutput, '-af', 'volumedetect', '-f', 'null', '-'],
        { timeout: 15000 }
      );
      const vol = parseVolumedetect(volRes.stderr);

      const loudRes = await this.execFileFn(
        'ffmpeg',
        ['-hide_banner', '-i', resolvedOutput, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'],
        { timeout: 15000 }
      );
      const loud = parseLoudnormJson(loudRes.stderr);

      const fpsNum = vStream.r_frame_rate && vStream.r_frame_rate.includes('/')
        ? Number(vStream.r_frame_rate.split('/')[0]) / Number(vStream.r_frame_rate.split('/')[1])
        : Number(vStream.r_frame_rate || fps);

      return {
        ok: true,
        outputPath: resolvedOutput,
        layout: normalizedLayout,
        width: Number(vStream.width || width),
        height: Number(vStream.height || height),
        fps: Math.round(fpsNum),
        pixFmt: vStream.pix_fmt || null,
        videoCodec: vStream.codec_name || null,
        audioCodec: aStream.codec_name || null,
        audioSampleRate: Number(aStream.sample_rate || 0),
        audioChannels: Number(aStream.channels || 0),
        durationSec: Number(probe.format?.duration || dur),
        meanVolumeDb: vol.meanVolumeDb,
        maxVolumeDb: vol.maxVolumeDb,
        integratedLufs: loud.integratedLufs,
        truePeakDbtp: loud.truePeakDbtp,
        ttsUsed,
        sfxType: resolvedSfx ? String(resolvedSfx).toUpperCase() : null,
        anullsrcUsed: false
      };
    } finally {
      for (const tmp of [tempTtsPath, tempAudioWav]) {
        try {
          if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        } catch (_) {}
      }
    }
  }
}

module.exports = {
  CloudRTMPStreamer,
  redactStreamKeys,
  computeBackoffMs
};
