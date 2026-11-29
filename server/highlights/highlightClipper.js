const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { EventEmitter } = require('events');

function execFileAsync(bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { maxBuffer: 8 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

function shouldClipBall(ballEvent) {
  if (!ballEvent || typeof ballEvent !== 'object') return false;
  if (ballEvent.isSix) return true;
  if (ballEvent.isWicket) return true;
  if (ballEvent.isFour && ballEvent.isFinalOver) return true;
  return false;
}

function formatSrtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = String(Math.floor(ms / 3600000)).padStart(2, '0');
  const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, '0');
  const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
  const r = String(ms % 1000).padStart(3, '0');
  return `${h}:${m}:${s},${r}`;
}

function buildSrtContent(enText, urText, durationSec = 8) {
  const mid = Math.max(3, Math.round((durationSec / 2) * 10) / 10);
  const lines = [
    '1',
    `${formatSrtTime(0.2)} --> ${formatSrtTime(mid)}`,
    String(enText || 'BIG MOMENT IN LIVE CRICKET!').trim(),
    ''
  ];
  if (urText) {
    lines.push(
      '2',
      `${formatSrtTime(mid + 0.1)} --> ${formatSrtTime(durationSec - 0.2)}`,
      String(urText).trim(),
      ''
    );
  }
  return lines.join('\n');
}

function buildClipCardHtml(ballEvent, match, publicDir) {
  const bat = match?.teams?.batting || { name: 'Team A', code: 'TMA', runs: 0, wickets: 0 };
  const bowl = match?.teams?.bowling || { name: 'Team B', code: 'TMB' };
  const stadiumPath = path.join(publicDir, 'img', 'stadium.jpg');
  const stadiumUri = fs.existsSync(stadiumPath)
    ? `data:image/jpeg;base64,${fs.readFileSync(stadiumPath).toString('base64')}`
    : '';
  const tag = ballEvent.isWicket
    ? 'WICKET!'
    : ballEvent.isSix
      ? 'MASSIVE SIX!'
      : ballEvent.isFour
        ? 'CRACKING FOUR!'
        : 'MATCH HIGHLIGHT';
  const accent = ballEvent.isWicket ? '#dc2626' : ballEvent.isSix ? '#f59e0b' : '#2563eb';
  const en = ballEvent.commentaryEn || `${bat.name} ${bat.runs}-${bat.wickets} vs ${bowl.name}`;
  const ur = ballEvent.commentaryUr || `شاندار لمحہ! ${bat.name} کا اسکور ${bat.runs}-${bat.wickets} ہو گیا!`;

  return `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
body{width:1080px;height:1920px;overflow:hidden;font-family:'Rajdhani','Inter','Noto Sans',sans-serif;background:#05130a;color:#fff;position:relative}
.bg{position:absolute;inset:0;background:url('${stadiumUri}') center/cover;filter:brightness(.42) contrast(1.1)}
.ov{position:absolute;inset:0;background:linear-gradient(180deg,rgba(4,20,12,.92) 0%,rgba(0,0,0,.25) 40%,rgba(4,12,24,.95) 100%)}
.top{position:absolute;top:90px;left:50px;right:50px;text-align:center}
.tour{font-size:38px;color:#fde047;font-weight:800;letter-spacing:2px;text-transform:uppercase}
.pill{display:inline-block;margin-top:34px;background:${accent};color:#fff;font-size:108px;font-weight:900;padding:20px 64px;border-radius:36px;border:8px solid #fff;box-shadow:0 16px 50px #000c;letter-spacing:4px}
.score{position:absolute;top:520px;left:60px;right:60px;background:rgba(6,78,59,.92);border:5px solid #fff4;border-radius:32px;padding:42px;text-align:center;box-shadow:0 20px 60px #000a}
.teams{font-size:52px;font-weight:800;color:#fde047;text-transform:uppercase}
.num{font-size:168px;font-weight:900;line-height:1;margin:10px 0;text-shadow:0 8px 18px #000}
.sub{font-size:40px;color:#e2e8f0;font-weight:700}
.comm{position:absolute;bottom:230px;left:54px;right:54px;background:rgba(0,0,0,.82);border:3px solid #facc15aa;border-radius:26px;padding:34px 36px;text-align:center}
.comm .en{font-size:40px;font-weight:700;line-height:1.3;color:#fff}
.comm .ur{font-family:'Noto Nastaliq Urdu',serif;direction:rtl;unicode-bidi:plaintext;font-size:48px;line-height:2.0;color:#fde047;margin-top:18px}
.cta{position:absolute;bottom:90px;left:0;right:0;text-align:center;font-size:36px;font-weight:800;color:#fff;letter-spacing:2px}
.cta span{background:#dc2626;padding:10px 30px;border-radius:16px}
</style></head><body>
<div class="bg"></div><div class="ov"></div>
<div class="top"><div class="tour">${match?.tournament || 'LIVE CRICKET'}</div><div class="pill">${tag}</div></div>
<div class="score">
  <div class="teams">${bat.name} vs ${bowl.name}</div>
  <div class="num">${bat.runs}-${bat.wickets}</div>
  <div class="sub">${match?.derived?.oversText || `${bat.overs || 0}.${bat.ballsInOver || 0}`} OVERS • CRR ${match?.derived?.crr || '0.00'}</div>
</div>
<div class="comm"><div class="en">${en}</div><div class="ur">${ur}</div></div>
<div class="cta"><span>SUBSCRIBE FOR 24/7 LIVE CRICKET</span></div>
</body></html>`;
}

class HighlightClipper extends EventEmitter {
  constructor({
    stateManager = null,
    rootDir = path.join(__dirname, '..', '..'),
    chromeBin = 'google-chrome',
    ffmpegBin = 'ffmpeg',
    enabled = true,
    onClipCreated = null
  } = {}) {
    super();
    this.stateManager = stateManager;
    this.rootDir = rootDir;
    this.publicDir = path.join(rootDir, 'public');
    this.highlightsDir = path.join(rootDir, 'highlights');
    this.assetsAudioDir = path.join(rootDir, 'assets', 'audio');
    this.chromeBin = chromeBin;
    this.ffmpegBin = ffmpegBin;
    this.enabled = Boolean(enabled);
    this.onClipCreated = typeof onClipCreated === 'function' ? onClipCreated : null;
    this.clips = [];
    this.rendering = false;

    if (this.stateManager && typeof this.stateManager.on === 'function') {
      this._onBall = (ballEvent, snapshot) => {
        if (!this.enabled || !shouldClipBall(ballEvent)) return;
        this.createHighlightClip(ballEvent, snapshot?.match || this.stateManager.state).catch(() => {});
      };
      this.stateManager.on('ball', this._onBall);
    }
  }

  _pickSfxPath(ballEvent) {
    const map = ballEvent?.isWicket
      ? 'sfx_wicket.wav'
      : ballEvent?.isSix
        ? 'sfx_six.wav'
        : ballEvent?.isFour
          ? 'sfx_four.wav'
          : 'stadium_ambience.wav';
    const candidate = path.join(this.assetsAudioDir, map);
    return fs.existsSync(candidate) ? candidate : null;
  }

  async createHighlightClip(ballEvent, match, { durationSec = 6 } = {}) {
    if (this.rendering) {
      return { ok: false, skipped: true, reason: 'render_in_progress' };
    }
    this.rendering = true;
    try {
      const matchId = String(match?.id || 'live').replace(/[^a-zA-Z0-9_-]/g, '_');
      const outDir = path.join(this.highlightsDir, matchId);
      fs.mkdirSync(outDir, { recursive: true });

      const eventTag = ballEvent?.isWicket ? 'wicket' : ballEvent?.isSix ? 'six' : ballEvent?.isFour ? 'four' : 'moment';
      const stamp = Date.now();
      const baseName = `clip-${eventTag}-${stamp}`;
      const htmlPath = path.join(outDir, `${baseName}.html`);
      const pngPath = path.join(outDir, `${baseName}.png`);
      const mp4Path = path.join(outDir, `${baseName}.mp4`);
      const srtPath = path.join(outDir, `${baseName}.srt`);
      const metaPath = path.join(outDir, `${baseName}.meta.json`);

      fs.writeFileSync(htmlPath, buildClipCardHtml(ballEvent, match, this.publicDir));
      await execFileAsync(
        this.chromeBin,
        [
          '--headless=new',
          '--no-sandbox',
          '--disable-gpu',
          '--hide-scrollbars',
          '--window-size=1080,1920',
          `--screenshot=${pngPath}`,
          `file://${htmlPath}`
        ],
        { timeout: 15000 }
      );

      const sfxPath = this._pickSfxPath(ballEvent);
      const ambPath = path.join(this.assetsAudioDir, 'stadium_ambience.wav');
      const audioSrc = sfxPath || (fs.existsSync(ambPath) ? ambPath : null);

      const ffArgs = [
        '-y',
        '-loop', '1',
        '-t', String(durationSec),
        '-i', pngPath
      ];

      if (audioSrc) {
        ffArgs.push('-stream_loop', '-1', '-t', String(durationSec), '-i', audioSrc);
        ffArgs.push('-af', 'loudnorm=I=-16:TP=-1.5:LRA=11');
      } else {
        ffArgs.push('-f', 'lavfi', '-t', String(durationSec), '-i', 'sine=frequency=220:sample_rate=48000');
      }

      ffArgs.push(
        '-vf', 'scale=1080:1920,format=yuv420p',
        '-r', '30',
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-ar', '48000',
        '-b:a', '128k',
        '-shortest',
        '-movflags', '+faststart',
        mp4Path
      );

      await execFileAsync(this.ffmpegBin, ffArgs, { timeout: 30000 });

      const srt = buildSrtContent(ballEvent?.commentaryEn, ballEvent?.commentaryUr, durationSec);
      fs.writeFileSync(srtPath, srt);

      const bat = match?.teams?.batting || { name: 'Team A', code: 'TMA', runs: 0, wickets: 0 };
      const bowl = match?.teams?.bowling || { name: 'Team B', code: 'TMB' };
      const clipRecord = {
        id: baseName,
        matchId,
        eventTag,
        title: `${eventTag.toUpperCase()}! ${bat.name} ${bat.runs}-${bat.wickets} vs ${bowl.name} #Shorts #LiveCricket`,
        description: `${ballEvent?.commentaryEn || ''}\n\n${ballEvent?.commentaryUr || ''}\n\n#Shorts #LiveCricket #CricketReels #${bat.code}vs${bowl.code}`,
        platforms: ['youtube_shorts', 'facebook_reels', 'instagram_reels'],
        mp4Path,
        srtPath,
        pngPath,
        metaPath,
        bytes: fs.existsSync(mp4Path) ? fs.statSync(mp4Path).size : 0,
        durationSec,
        aspectRatio: '9:16',
        resolution: '1080x1920',
        createdAt: new Date().toISOString()
      };

      fs.writeFileSync(metaPath, JSON.stringify(clipRecord, null, 2));
      this.clips.unshift(clipRecord);
      if (this.clips.length > 50) this.clips.pop();

      this.emit('clip', clipRecord);
      if (this.onClipCreated) {
        try { await this.onClipCreated(clipRecord); } catch (_) {}
      }
      return { ok: true, clip: clipRecord };
    } finally {
      this.rendering = false;
    }
  }

  listClips() {
    return this.clips;
  }

  getStatus() {
    return {
      enabled: this.enabled,
      rendering: this.rendering,
      clipCount: this.clips.length,
      highlightsDir: this.highlightsDir,
      recentClips: this.clips.slice(0, 10)
    };
  }
}

module.exports = { HighlightClipper, shouldClipBall, buildSrtContent, formatSrtTime };
