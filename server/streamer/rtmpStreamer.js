const { spawn } = require('child_process');

/**
 * 24/7 Cloud Headless RTMP Multi-Streamer
 * Streams the 16:9 broadcast to YouTube + Facebook Live AND the 9:16 broadcast to TikTok Live
 * using Xvfb + Chromium + FFmpeg on any Linux VPS/Docker container.
 */
class CloudRTMPStreamer {
  constructor(port) {
    this.port = port;
    this.streams = {
      landscape: {
        active: false,
        pid: null,
        targets: [],
        startedAt: null,
        lastError: null,
        logs: []
      },
      vertical: {
        active: false,
        pid: null,
        targets: [],
        startedAt: null,
        lastError: null,
        logs: []
      }
    };
  }

  getStatus() {
    return {
      landscape: {
        active: this.streams.landscape.active,
        targets: this.streams.landscape.targets.map((t) => t.platform),
        startedAt: this.streams.landscape.startedAt,
        lastError: this.streams.landscape.lastError
      },
      vertical: {
        active: this.streams.vertical.active,
        targets: this.streams.vertical.targets.map((t) => t.platform),
        startedAt: this.streams.vertical.startedAt,
        lastError: this.streams.vertical.lastError
      }
    };
  }

  buildFFmpegArgs({ display, width, height, fps, bitrate, rtmpOutputs }) {
    // Capture Xvfb virtual display + PulseAudio monitor (or silent anullsrc fallback if no pulse)
    const args = [
      '-f', 'x11grab',
      '-video_size', `${width}x${height}`,
      '-framerate', String(fps),
      '-i', `:${display}.0`,
      '-f', 'lavfi',
      '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-tune', 'zerolatency',
      '-b:v', bitrate,
      '-maxrate', bitrate,
      '-bufsize', '9000k',
      '-pix_fmt', 'yuv420p',
      '-g', String(fps * 2),
      '-c:a', 'aac',
      '-b:a', '128k',
      '-ar', '44100'
    ];

    if (rtmpOutputs.length === 1) {
      args.push('-f', 'flv', rtmpOutputs[0]);
    } else {
      // FFmpeg tee muxer for simultaneous multi-platform RTMP push (YouTube + Facebook)
      const teeSpec = rtmpOutputs.map((url) => `[f=flv:onfail=ignore]${url}`).join('|');
      args.push('-f', 'tee', '-map', '0:v', '-map', '1:a', teeSpec);
    }
    return args;
  }

  startStream(profile, targets) {
    // profile: 'landscape' (16:9 YouTube/FB) | 'vertical' (9:16 TikTok)
    const slot = this.streams[profile];
    if (!slot) throw new Error('Invalid profile');
    if (slot.active) return this.getStatus();

    const validTargets = (targets || []).filter((t) => t.url && t.key);
    if (!validTargets.length) {
      slot.lastError = 'No RTMP stream key configured for this profile.';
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

    const rtmpOutputs = validTargets.map((t) => `${t.url.replace(/\/$/, '')}/${t.key}`);
    const args = this.buildFFmpegArgs({ display, width, height, fps, bitrate, rtmpOutputs });

    try {
      const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      slot.active = true;
      slot.pid = proc.pid;
      slot.targets = validTargets;
      slot.startedAt = new Date().toISOString();
      slot.lastError = null;
      slot.proc = proc;

      proc.stderr.on('data', (chunk) => {
        const line = chunk.toString().trim();
        slot.logs.push(line);
        if (slot.logs.length > 30) slot.logs.shift();
      });

      proc.on('error', (err) => {
        slot.active = false;
        slot.lastError = `FFmpeg spawn error: ${err.message}. Run inside Docker/Linux VPS with Xvfb + FFmpeg installed.`;
      });

      proc.on('exit', (code) => {
        slot.active = false;
        slot.pid = null;
        if (code !== 0 && code !== null) {
          slot.lastError = `FFmpeg exited with code ${code}`;
        }
      });
    } catch (err) {
      slot.active = false;
      slot.lastError = err.message;
    }

    return this.getStatus();
  }

  stopStream(profile) {
    const slot = this.streams[profile];
    if (slot && slot.proc) {
      try {
        slot.proc.kill('SIGTERM');
      } catch (_) {}
      slot.proc = null;
    }
    if (slot) {
      slot.active = false;
      slot.pid = null;
    }
    return this.getStatus();
  }
}

module.exports = { CloudRTMPStreamer };
