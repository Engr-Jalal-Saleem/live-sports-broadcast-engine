// Zero-key Cricbuzz web provider: reads the structured JSON that Cricbuzz embeds in its public
// live-scores and match pages. No API key, no manual input. Gives team scores, striker / non-striker,
// bowler, partnership, CRR/RRR, target, toss, venue, over-by-over balls and player headshots.
const { ProviderError, parseOvers, makeShortName, makeTeamCode } = require('./httpHelper');

const BASE = 'https://www.cricbuzz.com';
const IMG = 'https://static.cricbuzz.com/a/img/v1/152x152/i1/c';
const DEFAULT_FACE_IDS = new Set(['182026']); // Cricbuzz's generic silhouette

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// Cricbuzz ships its data as escaped JSON inside Next.js flight chunks; unescape then brace-match.
function unescapeFlight(html) {
  return String(html).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

function extractObject(text, key, from = 0) {
  const marker = `"${key}":{`;
  const i = text.indexOf(marker, from);
  if (i < 0) return null;
  const start = i + marker.length - 1;
  let depth = 0;
  let inStr = false;
  for (let k = start; k < text.length; k += 1) {
    const ch = text[k];
    if (inStr) {
      if (ch === '\\') k += 1;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try { return { value: JSON.parse(text.slice(start, k + 1)), end: k + 1 }; } catch (_) { return null; }
      }
    }
  }
  return null;
}

function extractAll(text, key) {
  const out = [];
  let from = 0;
  for (;;) {
    const r = extractObject(text, key, from);
    if (!r) break;
    out.push(r.value);
    from = r.end;
  }
  return out;
}

function mapState(state = '', status = '') {
  const s = `${state} ${status}`.toLowerCase();
  if (/complete|won by|match drawn|tied|no result|abandon/.test(s)) return 'completed';
  if (/preview|upcoming|scheduled|toss/.test(s) && !/in progress/.test(s)) return /toss/.test(s) ? 'live' : 'upcoming';
  return 'live'; // In Progress, Innings Break, Stumps, Lunch, Tea, Rain delay...
}

function faceUrl(id) {
  if (!id || DEFAULT_FACE_IDS.has(String(id))) return null;
  return `${IMG}${id}/i.jpg`;
}

// "...  | 1 0 W 0 0 0  | 1 0 0 1 0 L1" -> array of overs (each an array of ball labels)
function parseRecentOvers(str) {
  const segs = String(str || '').split('|').map((s) => s.trim()).filter((s) => s && s !== '...');
  return segs.map((seg) => seg.split(/\s+/).filter((t) => t && t !== '...').map(normBall));
}

function normBall(tok) {
  const t = String(tok);
  if (/^w$/i.test(t)) return 'W';
  const lb = t.match(/^(?:L|LB)(\d*)$/i);
  if (lb) return `${lb[1] || 1}lb`;
  const b = t.match(/^B(\d+)$/i);
  if (b) return `${b[1]}b`;
  const wd = t.match(/^(\d*)(?:wd|WD)$/);
  if (wd) return `${wd[1] || ''}Wd`;
  const nb = t.match(/^(\d*)(?:nb|NB)$/);
  if (nb) return `${nb[1] || ''}Nb`;
  return t;
}

class CricbuzzWebProvider {
  constructor({ env = process.env, fetchImpl = globalThis.fetch, config = {} } = {}) {
    this.name = 'cricbuzz-web';
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.enabled = (config.enabled ?? env.CRICBUZZ_WEB_ENABLED) !== 'false' && config.enabled !== false;
    this.timeoutMs = Number(config.timeoutMs ?? env.CRICBUZZ_WEB_TIMEOUT_MS ?? 6000);
    this.slugs = new Map();
  }

  isConfigured() { return this.enabled; }
  configure(partial = {}) { if (partial.enabled !== undefined) this.enabled = Boolean(partial.enabled); }

  async _get(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    const t0 = Date.now();
    try {
      const res = await this.fetchImpl(url, { headers: { 'user-agent': UA, accept: 'text/html', 'accept-language': 'en' }, signal: ctrl.signal, redirect: 'follow' });
      if (!res.ok) {
        throw new ProviderError({ provider: this.name, code: res.status === 429 ? 'RATE_LIMITED' : 'HTTP_ERROR', httpStatus: res.status, message: `Cricbuzz ${res.status}` });
      }
      return { html: await res.text(), latencyMs: Date.now() - t0 };
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError({ provider: this.name, code: err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK', message: err.message });
    } finally {
      clearTimeout(timer);
    }
  }

  async discoverLiveMatches() {
    const { html } = await this._get(`${BASE}/cricket-match/live-scores`);
    const text = unescapeFlight(html);
    const slugRe = /\/live-cricket-scores\/(\d+)\/([a-z0-9-]+)/g;
    let m;
    while ((m = slugRe.exec(html))) this.slugs.set(m[1], m[2]);

    const seen = new Set();
    const out = [];
    for (const mi of extractAll(text, 'matchInfo')) {
      if (!mi || !mi.matchId || seen.has(mi.matchId)) continue;
      seen.add(mi.matchId);
      const t1 = mi.team1 || {};
      const t2 = mi.team2 || {};
      out.push({
        id: String(mi.matchId),
        provider: this.name,
        title: `${t1.teamName} vs ${t2.teamName}`,
        tournament: `${mi.seriesName || ''} ${mi.matchDesc || ''}`.trim(),
        format: mi.matchFormat || 'T20',
        status: mapState(mi.state, mi.status),
        statusText: mi.status || mi.state || '',
        startTimeUtc: mi.startDate ? new Date(Number(mi.startDate)).toISOString() : null,
        venue: mi.venueInfo ? `${mi.venueInfo.ground || ''}${mi.venueInfo.city ? `, ${mi.venueInfo.city}` : ''}` : null,
        teams: [
          { code: t1.teamSName || makeTeamCode(t1.teamName || ''), name: t1.teamName },
          { code: t2.teamSName || makeTeamCode(t2.teamName || ''), name: t2.teamName }
        ]
      });
    }
    return out;
  }

  async fetchMatchState(matchId) {
    let slug = this.slugs.get(String(matchId));
    if (!slug) {
      await this.discoverLiveMatches();
      slug = this.slugs.get(String(matchId));
    }
    const url = `${BASE}/live-cricket-scores/${matchId}${slug ? `/${slug}` : ''}`;
    const { html, latencyMs } = await this._get(url);
    const text = unescapeFlight(html);

    const mini = extractObject(text, 'miniscore')?.value;
    const header = extractObject(text, 'matchHeader')?.value;
    if (!mini || !header) {
      throw new ProviderError({ provider: this.name, code: 'NO_MATCH_DATA', message: `No embedded match data for ${matchId}` });
    }

    // playerId -> headshot map from the squad data embedded on the page
    const faces = new Map();
    const faceRe = /"id":(\d+),"name":"[^"]*"[^{}]{0,300}?"faceImageId":(\d+)/g;
    let fm;
    while ((fm = faceRe.exec(text))) faces.set(fm[1], fm[2]);

    const batTeamId = mini.batTeam?.teamId;
    const isT1 = header.team1?.id === batTeamId;
    const batInfo = isT1 ? header.team1 : header.team2;
    const bowlInfo = isT1 ? header.team2 : header.team1;
    const innings = mini.matchScoreDetails?.inningsScoreList || [];
    const curInn = innings.find((i) => i.inningsId === mini.inningsId) || innings[innings.length - 1] || {};
    const otherInn = innings.filter((i) => i.batTeamId !== batTeamId).pop();

    const ov = parseOvers(mini.overs ?? curInn.overs ?? 0);
    const totalBalls = ov.overs * 6 + ov.ballsInOver;
    const balls = Number(curInn.ballNbr ?? totalBalls);

    const striker = mini.batsmanStriker;
    const non = mini.batsmanNonStriker;
    const bat = (p, onStrike) => p && p.name ? ({
      id: `cb-${p.id}`,
      name: p.name,
      runs: p.runs,
      balls: p.balls,
      fours: p.fours,
      sixes: p.sixes,
      onStrike,
      headshotUrl: faceUrl(faces.get(String(p.id)))
    }) : null;
    const batters = [bat(striker, true), bat(non, false)].filter(Boolean);

    const bw = mini.bowlerStriker;
    let bowler;
    if (bw && bw.name) {
      const bo = parseOvers(bw.overs);
      bowler = {
        id: `cb-${bw.id}`,
        name: bw.name,
        overs: bo.overs,
        balls: bo.ballsInOver,
        maidens: bw.maidens,
        runs: bw.runs,
        wickets: bw.wickets,
        headshotUrl: faceUrl(faces.get(String(bw.id)))
      };
    }

    // Over-by-over balls
    const recent = parseRecentOvers(mini.recentOvsStats);
    const latestOverNo = totalBalls > 0 ? Math.floor((totalBalls - 1) / 6) + 1 : 1;
    let currentOver;
    let previousOver;
    if (recent.length) {
      const cur = recent[recent.length - 1];
      const prev = recent.length > 1 ? recent[recent.length - 2] : [];
      const sum = (arr) => arr.reduce((a, b) => a + (parseInt(b, 10) || 0), 0);
      if (ov.ballsInOver === 0 && totalBalls > 0) {
        // over just completed: show it as "previous" and open a fresh current over
        previousOver = { number: latestOverNo, runs: sum(cur), balls: cur };
        currentOver = { number: latestOverNo + 1, runs: 0, balls: [] };
      } else {
        currentOver = { number: latestOverNo, runs: sum(cur), balls: cur };
        previousOver = { number: latestOverNo - 1, runs: sum(prev), balls: prev };
      }
    }

    const targetNum = mini.target ? Number(mini.target) : null;
    const toss = header.tossResults?.tossWinnerName
      ? `${header.tossResults.tossWinnerName} opted to ${/bat/i.test(header.tossResults.decision) ? 'bat' : 'bowl'}`.toUpperCase()
      : undefined;
    const statusText = String(header.status || mini.status || header.state || 'LIVE').toUpperCase();
    const venue = header.venue ? `${header.venue.name || ''}${header.venue.city ? `, ${header.venue.city}` : ''}` : undefined;

    // Extract latest real ball-by-ball commentary line if present in embedded flight JSON
    let latestCommentaryEn = null;
    const commRe = /"commText":"((?:[^"\\]|\\.)*)"/g;
    let cm;
    while ((cm = commRe.exec(text))) {
      const cleaned = cm[1]
        .replace(/\\u003c[^\\]*?\\u003e/g, '')
        .replace(/<[^>]+>/g, '')
        .replace(/\\n/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned.length >= 25 && !/^1[0-9]:|^0[0-9]:|^2[0-3]:/.test(cleaned)) {
        latestCommentaryEn = cleaned.length > 155 ? `${cleaned.slice(0, 152)}...` : cleaned;
        break;
      }
    }

    const patch = {
      matchId: String(matchId),
      provider: this.name,
      source: this.name,
      latencyMs,
      fetchedAt: new Date().toISOString(),
      tournament: `${header.seriesName || ''}${header.matchDescription ? ` • ${header.matchDescription}` : ''}`.toUpperCase(),
      venue,
      format: header.matchFormat,
      maxOvers: header.matchFormat === 'ODI' ? 50 : header.matchFormat === 'T20' ? 20 : header.matchFormat === 'T10' ? 10 : undefined,
      toss,
      status: statusText,
      innings: Math.min(2, Number(mini.inningsId) || 1),
      target: targetNum,
      teams: {
        batting: {
          code: batInfo?.shortName || makeTeamCode(batInfo?.name || ''),
          name: batInfo?.name,
          runs: mini.batTeam?.teamScore ?? curInn.score ?? 0,
          wickets: mini.batTeam?.teamWkts ?? curInn.wickets ?? 0,
          overs: ov.overs,
          ballsInOver: ov.ballsInOver
        },
        bowling: {
          code: bowlInfo?.shortName || makeTeamCode(bowlInfo?.name || ''),
          name: bowlInfo?.name,
          runs: otherInn?.score ?? 0,
          wickets: otherInn?.wickets ?? 0,
          ...(otherInn ? (() => { const o = parseOvers(otherInn.overs); return { overs: o.overs, ballsInOver: o.ballsInOver }; })() : { overs: 0, ballsInOver: 0 })
        }
      },
      runs: mini.batTeam?.teamScore ?? curInn.score ?? 0,
      wickets: mini.batTeam?.teamWkts ?? curInn.wickets ?? 0,
      overs: ov.overs,
      ballsInOver: ov.ballsInOver,
      partnership: mini.partnerShip ? { runs: mini.partnerShip.runs, balls: mini.partnerShip.balls } : undefined,
      batters: batters.length ? batters : undefined,
      bowler,
      currentOver,
      previousOver,
      latestCommentaryEn,
      lastWicketText: mini.lastWicket || null,
      sourceUpdatedAt: mini.responseLastUpdated ? new Date(Number(mini.responseLastUpdated) * 1000).toISOString() : null,
      _balls: balls
    };
    return patch;
  }
}

module.exports = { CricbuzzWebProvider, extractObject, extractAll, parseRecentOvers, unescapeFlight, mapState };
