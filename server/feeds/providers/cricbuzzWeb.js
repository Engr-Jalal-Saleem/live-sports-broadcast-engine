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

function extractArray(text, key, from = 0) {
  const marker = `"${key}":[`;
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
    else if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(text.slice(start, k + 1)); } catch (_) { return null; }
      }
    }
  }
  return null;
}

class CricbuzzWebProvider {
  constructor({ env = process.env, fetchImpl = globalThis.fetch, config = {} } = {}) {
    this.name = 'cricbuzz-web';
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.enabled = (config.enabled ?? env.CRICBUZZ_WEB_ENABLED) !== 'false' && config.enabled !== false;
    this.timeoutMs = Number(config.timeoutMs ?? env.CRICBUZZ_WEB_TIMEOUT_MS ?? 6000);
    this.slugs = new Map();
    this.scorecardCache = new Map();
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

    // 1. Official Fetched Win Predictor directly from Cricbuzz JSON
    let officialWinProb = null;
    const rawWp = extractObject(text, 'winProbability')?.value;
    if (rawWp && rawWp.team1 && rawWp.team2) {
      const t1IsBat = Number(rawWp.team1.id) === Number(batTeamId);
      const batPct = Number(t1IsBat ? rawWp.team1.percent : rawWp.team2.percent);
      const bowlPct = Number(t1IsBat ? rawWp.team2.percent : rawWp.team1.percent);
      const drawPct = Number(rawWp.drawTiePercent || 0);
      if (Number.isFinite(batPct) && Number.isFinite(bowlPct)) {
        officialWinProb = {
          batting: batPct,
          bowling: bowlPct,
          drawTie: drawPct,
          battingName: (t1IsBat ? rawWp.team1.shortName : rawWp.team2.shortName) || batInfo?.shortName || 'BAT',
          bowlingName: (t1IsBat ? rawWp.team2.shortName : rawWp.team1.shortName) || bowlInfo?.shortName || 'BOWL',
          source: 'cricbuzz_official'
        };
      }
    }

    // 2. Real Over-by-Over History (Manhattan & Run-Rate Worm with real wickets!)
    const overHistory = [];
    const seenOvers = new Set();
    for (const sep of extractAll(text, 'overSeparator')) {
      if (!sep || typeof sep !== 'object') continue;
      const ovNum = Math.round(Number(sep.overNum || 0));
      if (!ovNum || seenOvers.has(ovNum)) continue;
      seenOvers.add(ovNum);
      const summary = String(sep.o_summary || '').trim();
      const ballsArr = summary ? summary.split(/\s+/).filter(Boolean) : [];
      const wktsInOver = ballsArr.filter((b) => /^W/i.test(b)).length;
      overHistory.push({
        over: ovNum,
        runs: Number(sep.runs ?? 0),
        score: Number(sep.score ?? 0),
        wickets: Number(sep.wickets ?? 0),
        wktsInOver,
        summary
      });
    }
    overHistory.sort((a, b) => a.over - b.over);

    // 3. Real Latest Performance (Last 5 overs / Last 10 overs)
    const latestPerformance = Array.isArray(mini.latestPerformance)
      ? mini.latestPerformance.map((p) => ({
        label: String(p.label || ''),
        runs: Number(p.runs || 0),
        wickets: Number(p.wkts ?? p.wickets ?? 0)
      }))
      : [];

    // 4. Other-end bowler
    const bw2 = mini.bowlerNonStriker;
    let otherBowler = null;
    if (bw2 && bw2.name) {
      const bo2 = parseOvers(bw2.overs);
      otherBowler = {
        id: `cb-${bw2.id}`,
        name: bw2.name,
        overs: bo2.overs,
        balls: bo2.ballsInOver,
        maidens: Number(bw2.maidens || 0),
        runs: Number(bw2.runs || 0),
        wickets: Number(bw2.wickets || 0),
        econ: Number(bw2.economy || 0).toFixed(2),
        headshotUrl: faceUrl(faces.get(String(bw2.id)))
      };
    }

    // 5. Real Upcoming Batters (from embedded batting squad, excluding active batters)
    const activeIds = new Set([striker?.id, non?.id].filter(Boolean).map(String));
    const nextBatters = [];
    const squadRe = /"id":(\d+),"name":"([^"]+)"[^{}]{0,260}?"teamId":(\d+)[^{}]{0,220}?"faceImageId":(\d+)/g;
    let sm;
    const seenNext = new Set();
    while ((sm = squadRe.exec(text))) {
      const [, pid, pname, tid, fid] = sm;
      if (Number(tid) === Number(batTeamId) && !activeIds.has(pid) && !seenNext.has(pid)) {
        seenNext.add(pid);
        nextBatters.push({
          id: `cb-${pid}`,
          name: pname,
          initials: pname.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase(),
          headshotUrl: faceUrl(fid)
        });
        if (nextBatters.length >= 4) break;
      }
    }

    // 6. Latest real ball-by-ball commentary + DRS/Third Umpire Review & Ball Speed detection
    let latestCommentaryEn = null;
    let reviewEvent = null;
    let ballSpeedKph = null;
    const commRe = /"commText":"((?:[^"\\]|\\.)*)"/g;
    let cm;
    let checked = 0;
    while ((cm = commRe.exec(text)) && checked < 6) {
      const cleaned = cm[1]
        .replace(/\\u003c[^\\]*?\\u003e/g, '')
        .replace(/<[^>]+>/g, '')
        .replace(/\\n/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned.length >= 20 && !/^1[0-9]:|^0[0-9]:|^2[0-3]:/.test(cleaned)) {
        if (!latestCommentaryEn) {
          latestCommentaryEn = cleaned.length > 165 ? `${cleaned.slice(0, 162)}...` : cleaned;
        }
        if (!ballSpeedKph) {
          const sp = cleaned.match(/(\d{2,3}(?:\.\d)?)\s*(?:kph|km\/h|kmph)/i);
          if (sp) ballSpeedKph = `${sp[1]} km/h`;
        }
        if (!reviewEvent && checked < 2 && /\b(third umpire|drs|udrs|review|referred upstairs|decision pending|run out check|stumping check)\b/i.test(cleaned)) {
          reviewEvent = {
            active: true,
            label: /third umpire|referred upstairs|run out|stumping/i.test(cleaned) ? 'THIRD UMPIRE REVIEW' : 'DRS REVIEW',
            detail: cleaned.slice(0, 110)
          };
        }
        checked += 1;
      }
    }

    // 7. DRS / UDRS remaining reviews metadata
    const udrs = mini.matchUdrs && typeof mini.matchUdrs === 'object'
      ? {
        team1Remaining: mini.matchUdrs.team1Remaining ?? null,
        team2Remaining: mini.matchUdrs.team2Remaining ?? null,
        active: Boolean(reviewEvent?.active)
      }
      : { team1Remaining: null, team2Remaining: null, active: Boolean(reviewEvent?.active) };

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
      nextBatters: nextBatters.length ? nextBatters : undefined,
      bowler,
      otherBowler,
      currentOver,
      previousOver,
      overHistory: overHistory.length ? overHistory : undefined,
      officialWinProb,
      latestPerformance,
      udrs,
      reviewEvent,
      ballSpeedKph,
      latestCommentaryEn,
      lastWicketText: mini.lastWicket || null,
      sourceUpdatedAt: mini.responseLastUpdated ? new Date(Number(mini.responseLastUpdated) * 1000).toISOString() : null,
      _balls: balls
    };

    // 8. Enrich with cached live scorecard (refreshed every 15s) for real Batting/Bowling tables, Partnerships, FoW, Team Hits & Worm curves
    try {
      const sc = await this._fetchScorecard(matchId, slug, mini.inningsId);
      if (sc) {
        patch.battingCard = sc.battingCard;
        patch.bowlingCard = sc.bowlingCard;
        patch.fallOfWickets = sc.fallOfWickets;
        patch.partnerships = sc.partnerships;
        patch.extrasDetail = sc.extrasDetail;
        patch.teamHits = sc.teamHits;
        patch.inningsCurves = sc.inningsCurves;
        // Enrich current batters with real dots & strikeRate from scorecard
        if (Array.isArray(patch.batters) && Array.isArray(sc.battingCard)) {
          patch.batters.forEach((b) => {
            const found = sc.battingCard.find((r) => r.name.toLowerCase() === String(b.name || '').toLowerCase());
            if (found) {
              b.dots = found.dots;
              b.mins = found.mins;
            }
          });
        }
        // Enrich current bowler with real maidens/dots from scorecard
        if (patch.bowler && Array.isArray(sc.bowlingCard)) {
          const foundB = sc.bowlingCard.find((r) => r.name.toLowerCase() === String(patch.bowler.name || '').toLowerCase());
          if (foundB) {
            patch.bowler.maidens = foundB.maidens;
            patch.bowler.dots = foundB.dots;
            patch.bowler.wides = foundB.wides;
            patch.bowler.noBalls = foundB.noBalls;
          }
        }
      }
    } catch (_) {}

    return patch;
  }

  async _fetchScorecard(matchId, slug, activeInningsId) {
    const key = String(matchId);
    const cached = this.scorecardCache.get(key);
    if (cached && Date.now() - cached.ts < 15000) return cached.data;

    const url = `${BASE}/live-cricket-scorecard/${matchId}${slug ? `/${slug}` : ''}`;
    const { html } = await this._get(url);
    const text = unescapeFlight(html);
    const cards = extractArray(text, 'scoreCard');
    if (!Array.isArray(cards) || !cards.length) return null;

    const active = cards.find((c) => Number(c.inningsId) === Number(activeInningsId)) || cards[cards.length - 1];
    const prev = cards.length >= 2 ? cards[cards.length - 2] : null;

    const rawBats = Object.values(active?.batTeamDetails?.batsmenData || {});
    const battingCard = rawBats
      .filter((b) => b && (Number(b.balls || 0) > 0 || b.outDesc === 'batting'))
      .map((b) => ({
        name: b.batShortName || b.batName || 'Batter',
        runs: Number(b.runs || 0),
        balls: Number(b.balls || 0),
        dots: Number(b.dots || 0),
        fours: Number(b.fours || 0),
        sixes: Number(b.sixes || 0),
        mins: Number(b.mins || 0),
        sr: Number(b.strikeRate || 0).toFixed(2),
        outDesc: String(b.outDesc || ''),
        isBatting: /batting/i.test(String(b.outDesc || ''))
      }));

    const rawBowls = Object.values(active?.bowlTeamDetails?.bowlersData || {});
    const bowlingCard = rawBowls
      .filter((b) => b && Number(b.overs || 0) > 0)
      .map((b) => ({
        name: b.bowlShortName || b.bowlName || 'Bowler',
        overs: String(b.overs ?? '0'),
        maidens: Number(b.maidens || 0),
        runs: Number(b.runs || 0),
        wickets: Number(b.wickets || 0),
        econ: Number(b.economy || 0).toFixed(2),
        dots: Number(b.dots || 0),
        wides: Number(b.wides || 0),
        noBalls: Number(b.no_balls || 0)
      }));

    const rawWkts = Object.values(active?.wicketsData || {});
    const fallOfWickets = rawWkts
      .sort((a, b) => Number(a.wktNbr || 0) - Number(b.wktNbr || 0))
      .map((w) => ({
        wktNbr: Number(w.wktNbr || 0),
        batName: w.batName || 'Batter',
        score: `${w.wktRuns ?? 0}/${w.wktNbr ?? 0}`,
        runs: Number(w.wktRuns || 0),
        over: Number(w.wktOver || 0)
      }));

    const rawParts = Object.values(active?.partnershipsData || {});
    const partnerships = rawParts.map((p) => ({
      bat1Name: p.bat1Name || 'Batter 1',
      bat1Runs: Number(p.bat1Runs || 0),
      bat1Fours: Number(p.bat1Boundaries || 0),
      bat1Sixes: Number(p.bat1Sixers || 0),
      bat2Name: p.bat2Name || 'Batter 2',
      bat2Runs: Number(p.bat2Runs || 0),
      bat2Fours: Number(p.bat2Boundaries || 0),
      bat2Sixes: Number(p.bat2Sixers || 0),
      totalRuns: Number(p.totalRuns || 0),
      totalBalls: Number(p.totalBalls || 0)
    }));

    const ex = active?.extrasData || {};
    const extrasDetail = {
      byes: Number(ex.byes || 0),
      legByes: Number(ex.legByes || 0),
      wides: Number(ex.wides || 0),
      noBalls: Number(ex.noBalls || 0),
      penalty: Number(ex.penalty || 0),
      total: Number(ex.total || 0)
    };

    const totalFours = battingCard.reduce((s, b) => s + b.fours, 0);
    const totalSixes = battingCard.reduce((s, b) => s + b.sixes, 0);
    const totalDots = battingCard.reduce((s, b) => s + b.dots, 0);
    const totalBallsFaced = battingCard.reduce((s, b) => s + b.balls, 0);
    const totalRunsScored = Number(active?.scoreDetails?.runs || battingCard.reduce((s, b) => s + b.runs, 0) + extrasDetail.total);
    const boundaryRuns = totalFours * 4 + totalSixes * 6;
    const teamHits = {
      totalFours,
      totalSixes,
      totalDots,
      totalBallsFaced,
      boundaryRuns,
      boundaryPct: totalRunsScored > 0 ? Number(((boundaryRuns / totalRunsScored) * 100).toFixed(1)) : 0,
      dotPct: totalBallsFaced > 0 ? Number(((totalDots / totalBallsFaced) * 100).toFixed(1)) : 0
    };

    const buildCurve = (inn) => {
      if (!inn) return null;
      const pts = [{ over: 0, runs: 0, wkt: false }];
      const wks = Object.values(inn.wicketsData || {}).sort((a, b) => Number(a.wktOver || 0) - Number(b.wktOver || 0));
      wks.forEach((w) => pts.push({ over: Number(w.wktOver || 0), runs: Number(w.wktRuns || 0), wkt: true }));
      const endOv = Number(inn.scoreDetails?.overs || 0);
      const endRuns = Number(inn.scoreDetails?.runs || 0);
      if (endOv > (pts[pts.length - 1]?.over || 0) || endRuns > (pts[pts.length - 1]?.runs || 0)) {
        pts.push({ over: endOv, runs: endRuns, wkt: false });
      }
      return {
        team: inn.batTeamDetails?.batTeamShortName || inn.batTeamDetails?.batTeamName || 'TEAM',
        inningsId: inn.inningsId,
        points: pts
      };
    };

    const data = {
      battingCard,
      bowlingCard,
      fallOfWickets,
      partnerships,
      extrasDetail,
      teamHits,
      inningsCurves: {
        current: buildCurve(active),
        previous: buildCurve(prev)
      }
    };
    this.scorecardCache.set(key, { ts: Date.now(), data });
    return data;
  }
}

module.exports = { CricbuzzWebProvider, extractObject, extractArray, extractAll, parseRecentOvers, unescapeFlight, mapState };
