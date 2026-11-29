const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const FLAG_MAP = {
  PAK: 'pk', PAKISTAN: 'pk',
  SL: 'lk', SRI: 'lk', LANKA: 'lk', SLA: 'lk',
  IND: 'in', INDIA: 'in',
  AUS: 'au', AUSTRALIA: 'au',
  ENG: 'gb', ENGLAND: 'gb',
  SA: 'za', SOUTH: 'za', RSA: 'za',
  NZ: 'nz', ZEALAND: 'nz',
  BAN: 'bd', BANGLADESH: 'bd',
  AFG: 'af', AFGHANISTAN: 'af'
};

function findFlagFile(team, publicDir) {
  if (!team) return null;
  const hay = `${team.code || ''} ${team.name || ''}`.toUpperCase().split(/[\s-]+/);
  for (const tok of hay) {
    const code = FLAG_MAP[tok];
    if (code) {
      const p = path.join(publicDir, 'flags', `${code}.png`);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function fileToDataUri(filePath, mime = 'image/png') {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const buf = fs.readFileSync(filePath);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function slugify(str) {
  return String(str || 'match')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'match';
}

function generateSeoMetadata(match) {
  const bat = match?.teams?.batting || { name: 'Team A', code: 'TMA', runs: 0, wickets: 0 };
  const bowl = match?.teams?.bowling || { name: 'Team B', code: 'TMB', runs: 0, wickets: 0 };
  const tournament = match?.tournament || 'Live International Cricket';
  const venue = match?.venue || 'International Cricket Stadium';
  const format = match?.format || 'T20';
  const dateStr = new Date().toISOString().slice(0, 10);

  const matchup = `${bat.name} vs ${bowl.name}`;
  const codes = `${bat.code} vs ${bowl.code}`;

  const youtubeTitleEn = `${matchup} Live Match Today | ${codes} ${format} Live Score & Commentary | ${tournament}`.slice(0, 98);
  const youtubeTitleUr = `${bat.name} بمقابلہ ${bowl.name} لائیو میچ | براہِ راست اسکور اور اردو کمنٹری | ${tournament}`.slice(0, 98);

  const tags = [
    `${bat.name} vs ${bowl.name} live`,
    `${codes} live match today`,
    `${bat.name} vs ${bowl.name} live score`,
    `${tournament} live`,
    'live cricket match today',
    'cricket live score and commentary',
    'urdu cricket commentary live',
    `${bat.name} cricket live`,
    `${bowl.name} cricket live`,
    'ball by ball live cricket'
  ];

  const hashtags = [
    `#${bat.code.replace(/[^A-Z0-9]/gi, '')}vs${bowl.code.replace(/[^A-Z0-9]/gi, '')}`,
    '#LiveCricket',
    '#CricketLive',
    `#${format}Live`,
    '#UrduCommentary',
    '#CricketScore'
  ];

  const youtubeDescription = [
    `LIVE: ${matchup} — ${tournament} (${format}) from ${venue}.`,
    `Real-time ball-by-ball score, live win probability, over-by-over tracker, and bilingual English + Pakistani Urdu commentary.`,
    '',
    `براہِ راست کوریج: ${bat.name} بمقابلہ ${bowl.name} — ${tournament}۔ تازہ ترین اسکور، بال بائی بال اپڈیٹس اور اردو کمنٹری کے لیے چینل کو سبسکرائب کریں!`,
    '',
    `LIVE CHAT POLL: Type 1 for ${bat.name} or 2 for ${bowl.name} to update the live on-screen poll bar!`,
    '',
    `Match Date: ${dateStr}`,
    `Venue: ${venue}`,
    '',
    hashtags.join(' ')
  ].join('\n');

  const facebookDescription = `🔴 LIVE NOW: ${matchup} (${tournament})! Ball-by-ball live score, Urdu + English commentary, and live viewer poll — comment 1 for ${bat.name} or 2 for ${bowl.name}! ${hashtags.slice(0, 4).join(' ')}`;

  const tiktokTitle = `🔴 LIVE: ${codes} ${format} Score & Urdu Commentary! Vote 1 or 2! #LiveCricket #${bat.code}vs${bowl.code}`.slice(0, 140);

  return {
    generatedAt: new Date().toISOString(),
    matchId: String(match?.id || slugify(matchup)),
    matchup,
    codes,
    tournament,
    venue,
    format,
    youtube: {
      titleEn: youtubeTitleEn,
      titleUr: youtubeTitleUr,
      description: youtubeDescription,
      tags,
      hashtags,
      pinnedComment: `🏏 WHO WINS TODAY? Type 1 for ${bat.name} or 2 for ${bowl.name} — your vote updates the live scoreboard poll automatically!`
    },
    facebook: {
      title: `${matchup} LIVE | ${codes} Score & Commentary`,
      description: facebookDescription,
      hashtags: hashtags.slice(0, 5)
    },
    tiktok: {
      title: tiktokTitle,
      hashtags: ['#LiveCricket', '#CricketLive', '#UrduCommentary', `#${bat.code.replace(/[^A-Z0-9]/gi, '')}vs${bowl.code.replace(/[^A-Z0-9]/gi, '')}`]
    }
  };
}

function buildThumbnailHtml(match, publicDir) {
  const bat = match?.teams?.batting || { name: 'Team A', code: 'TMA', primaryColor: '#059669' };
  const bowl = match?.teams?.bowling || { name: 'Team B', code: 'TMB', primaryColor: '#1d4ed8' };
  const tournament = String(match?.tournament || 'LIVE CRICKET MATCH').slice(0, 46);
  const stadiumUri = fileToDataUri(path.join(publicDir, 'img', 'stadium.jpg'), 'image/jpeg') || '';
  const flagA = fileToDataUri(findFlagFile(bat, publicDir), 'image/png');
  const flagB = fileToDataUri(findFlagFile(bowl, publicDir), 'image/png');

  const renderFlag = (uri, team) => uri
    ? `<img class="flag" src="${uri}" />`
    : `<div class="flag fb" style="background:${team.primaryColor || '#059669'}">${(team.code || 'TM').slice(0, 3)}</div>`;

  return `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
body{width:1280px;height:720px;overflow:hidden;font-family:'Rajdhani','Inter','Noto Sans',sans-serif;background:#04120a;color:#fff;position:relative}
.bg{position:absolute;inset:0;background:url('${stadiumUri}') center/cover;filter:brightness(.48) contrast(1.15)}
.grad{position:absolute;inset:0;background:linear-gradient(115deg,rgba(4,120,87,.72) 0%,rgba(0,0,0,.35) 50%,rgba(29,78,216,.72) 100%)}
.top{position:absolute;top:24px;left:36px;right:36px;display:flex;align-items:center;justify-content:space-between}
.live{background:#dc2626;color:#fff;font-size:38px;font-weight:900;padding:8px 28px;border-radius:12px;letter-spacing:3px;box-shadow:0 6px 24px #dc262699;border:3px solid #fff}
.tour{background:#000c;color:#facc15;font-size:30px;font-weight:800;padding:10px 24px;border-radius:12px;border:2px solid #facc15aa;text-transform:uppercase;letter-spacing:1.5px}
.center{position:absolute;top:150px;left:40px;right:40px;display:flex;align-items:center;justify-content:space-between}
.side{width:460px;text-align:center}
.flag{width:270px;height:270px;border-radius:50%;object-fit:cover;border:10px solid #fff;box-shadow:0 14px 40px #000c;margin:0 auto;display:block;background:#fff}
.flag.fb{display:flex;align-items:center;justify-content:center;font-size:84px;font-weight:900}
.tname{margin-top:16px;font-size:58px;font-weight:900;text-transform:uppercase;text-shadow:0 5px 14px #000;letter-spacing:1px}
.vs{width:170px;height:170px;border-radius:50%;background:radial-gradient(circle,#facc15,#d97706);color:#111;font-size:78px;font-weight:900;display:flex;align-items:center;justify-content:center;border:8px solid #fff;box-shadow:0 0 40px #facc15aa}
.bar{position:absolute;left:0;right:0;bottom:0;height:112px;background:linear-gradient(90deg,#050505,#111827,#050505);border-top:5px solid #facc15;display:flex;align-items:center;justify-content:space-between;padding:0 36px;gap:24px}
.bar .en{font-size:34px;font-weight:900;color:#fff;letter-spacing:1px;text-transform:uppercase;white-space:nowrap}
.bar .en b{color:#facc15}
.bar .ur{font-family:'Noto Nastaliq Urdu',serif;direction:rtl;font-size:32px;color:#fde047;line-height:1.9;white-space:nowrap}
</style></head><body>
<div class="bg"></div><div class="grad"></div>
<div class="top"><div class="live">● LIVE MATCH</div><div class="tour">${tournament}</div></div>
<div class="center">
  <div class="side">${renderFlag(flagA, bat)}<div class="tname">${bat.name}</div></div>
  <div class="vs">VS</div>
  <div class="side">${renderFlag(flagB, bowl)}<div class="tname">${bowl.name}</div></div>
</div>
<div class="bar">
  <div class="en"><b>BALL-BY-BALL</b> LIVE SCORE &amp; COMMENTARY</div>
  <div class="ur">براہِ راست اسکور اور اردو کمنٹری</div>
</div>
</body></html>`;
}

class PublishingPackager {
  constructor({ rootDir = path.join(__dirname, '..', '..'), chromeBin = 'google-chrome' } = {}) {
    this.rootDir = rootDir;
    this.publicDir = path.join(rootDir, 'public');
    this.thumbDir = path.join(this.publicDir, 'thumbnails');
    this.seoDir = path.join(rootDir, 'data', 'seo');
    this.chromeBin = chromeBin;
    this.lastPackage = null;
  }

  _ensureDirs() {
    fs.mkdirSync(this.thumbDir, { recursive: true });
    fs.mkdirSync(this.seoDir, { recursive: true });
  }

  generateSeo(match) {
    this._ensureDirs();
    const seo = generateSeoMetadata(match);
    const slug = slugify(`${seo.codes}-${seo.matchId}`);
    const seoPath = path.join(this.seoDir, `${slug}.json`);
    fs.writeFileSync(seoPath, JSON.stringify(seo, null, 2));
    return { ...seo, seoPath };
  }

  async generateThumbnail(match) {
    this._ensureDirs();
    const bat = match?.teams?.batting || { code: 'TMA' };
    const bowl = match?.teams?.bowling || { code: 'TMB' };
    const slug = slugify(`${bat.code}-vs-${bowl.code}-${match?.id || 'live'}`);
    const htmlPath = path.join(this.seoDir, `${slug}-thumb.html`);
    const pngPath = path.join(this.thumbDir, `${slug}.png`);

    fs.writeFileSync(htmlPath, buildThumbnailHtml(match, this.publicDir));

    await new Promise((resolve, reject) => {
      execFile(
        this.chromeBin,
        [
          '--headless=new',
          '--no-sandbox',
          '--disable-gpu',
          '--hide-scrollbars',
          '--window-size=1280,720',
          `--screenshot=${pngPath}`,
          `file://${htmlPath}`
        ],
        { timeout: 15000 },
        (err) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });

    const bytes = fs.existsSync(pngPath) ? fs.statSync(pngPath).size : 0;
    return {
      ok: bytes > 0,
      filePath: pngPath,
      url: `/thumbnails/${slug}.png`,
      width: 1280,
      height: 720,
      bytes,
      generatedAt: new Date().toISOString()
    };
  }

  async generateMatchPackage(match) {
    const seo = this.generateSeo(match);
    let thumbnail = null;
    try {
      thumbnail = await this.generateThumbnail(match);
    } catch (err) {
      thumbnail = { ok: false, error: err.message };
    }
    this.lastPackage = { seo, thumbnail };
    return this.lastPackage;
  }

  getStatus() {
    return {
      lastPackage: this.lastPackage,
      thumbDir: this.thumbDir,
      seoDir: this.seoDir
    };
  }
}

module.exports = { PublishingPackager, generateSeoMetadata, buildThumbnailHtml };
