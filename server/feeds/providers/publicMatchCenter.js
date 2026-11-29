const {
  ProviderError,
  fetchJsonOrText,
  parseOvers,
  normalizeFormat,
  formatMaxOvers,
  makeShortName,
  makeTeamCode
} = require('./httpHelper');

const DEFAULT_RSS_URL = 'https://static.cricinfo.com/rss/livescores.xml';
const DEFAULT_MATCH_JSON_TEMPLATE = 'https://hs-consumer-api.espncricinfo.com/v1/pages/match/details?lang=en&matchId={matchId}';
const ESPN_IMAGE_CDN = 'https://img1.hscicdn.com/image/upload/f_auto,t_ds_square_w_320/lsci';

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function extractTag(block, tagName) {
  const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = block.match(re);
  if (!m) return '';
  return decodeXmlEntities(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'));
}

function parseTeamScoreSegment(segment) {
  const clean = String(segment || '').trim();
  const isBatting = clean.includes('*');
  const scoreMatch = clean.match(/(\d+)(?:\/(\d+))?(?:\s*\(([\d.]+)\s*ov\))?/i);
  let teamName = clean;
  let runs = 0;
  let wickets = 0;
  let overs = 0;
  let ballsInOver = 0;
  let hasScore = false;

  if (scoreMatch && scoreMatch.index !== undefined) {
    hasScore = true;
    teamName = clean.slice(0, scoreMatch.index).replace(/\*/g, '').trim();
    runs = Number(scoreMatch[1] || 0);
    wickets = scoreMatch[2] !== undefined ? Number(scoreMatch[2]) : 0;
    if (scoreMatch[3]) {
      const ov = parseOvers(scoreMatch[3]);
      overs = ov.overs;
      ballsInOver = ov.ballsInOver;
    }
  } else {
    teamName = clean.replace(/\*/g, '').trim();
  }

  return {
    name: teamName || 'Team',
    code: makeTeamCode(teamName || 'Team'),
    runs,
    wickets,
    overs,
    ballsInOver,
    isBatting,
    hasScore
  };
}

function parseEspnRssXml(xmlString) {
  const xml = String(xmlString || '');
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  const results = [];

  for (let i = 0; i < itemMatches.length; i += 1) {
    const block = itemMatches[i];
    const title = extractTag(block, 'title');
    if (!title) continue;
    const link = extractTag(block, 'link');
    const description = extractTag(block, 'description') || title;
    const guid = extractTag(block, 'guid') || link;

    const idMatch = `${guid} ${link}`.match(/(\d{5,9})/);
    const id = idMatch ? idMatch[1] : `rss-${i + 1}`;

    const parts = title.split(/\s+v\s+|\s+vs\.?\s+/i);
    const segA = parseTeamScoreSegment(parts[0] || title);
    const segB = parseTeamScoreSegment(parts[1] || 'Opponent');

    const lower = `${title} ${description}`.toLowerCase();
    let status = 'upcoming';
    if (/\bwon by\b|\bmatch drawn\b|\bmatch tied\b|\bno result\b|\babandoned\b/i.test(lower)) {
      status = 'completed';
    } else if (title.includes('*') || segA.hasScore || segB.hasScore) {
      status = 'live';
    }

    const activeSide = segB.isBatting ? segB : segA;
    const otherSide = segB.isBatting ? segA : segB;

    results.push({
      id,
      provider: 'public',
      title: `${segA.name} vs ${segB.name}`,
      tournament: 'Live Cricket',
      format: normalizeFormat(description),
      status,
      statusText: description,
      startTimeUtc: null,
      venue: null,
      teams: [
        { code: segA.code, name: segA.name },
        { code: segB.code, name: segB.name }
      ],
      scoreSummary: activeSide.hasScore
        ? `${activeSide.code} ${activeSide.runs}/${activeSide.wickets}${activeSide.overs || activeSide.ballsInOver ? ` (${activeSide.overs}.${activeSide.ballsInOver})` : ''}`
        : '',
      _parsed: {
        batting: activeSide,
        bowling: otherSide
      }
    });
  }

  return results;
}

class PublicMatchCenterProvider {
  constructor({ env = process.env, fetchImpl = globalThis.fetch, config = {} } = {}) {
    this.name = 'public';
    this.tier = 3;
    this.defaultPollIntervalMs = Number(config.pollIntervalMs || env.PUBLIC_POLL_INTERVAL_MS || 3000);
    this.timeoutMs = Math.min(2500, Number(config.timeoutMs || 2500));
    this.fetchImpl = fetchImpl;
    this.rssUrl = config.rssUrl || env.PUBLIC_CRICKET_RSS_URL || DEFAULT_RSS_URL;
    this.matchJsonTemplate = config.matchJsonTemplate || env.PUBLIC_MATCH_JSON_URL || DEFAULT_MATCH_JSON_TEMPLATE;
  }

  isConfigured() {
    return true;
  }

  configure(partial = {}) {
    if (partial.rssUrl) this.rssUrl = partial.rssUrl;
    if (partial.matchJsonTemplate) this.matchJsonTemplate = partial.matchJsonTemplate;
    if (partial.timeoutMs !== undefined) {
      this.timeoutMs = Math.min(2500, Math.max(300, Number(partial.timeoutMs)));
    }
  }

  _headers() {
    return {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'application/json, application/xml, text/xml, */*'
    };
  }

  async discoverLiveMatches() {
    const { data: xml } = await fetchJsonOrText(this.rssUrl, {
      fetchImpl: this.fetchImpl,
      headers: this._headers(),
      timeoutMs: this.timeoutMs,
      responseType: 'text',
      providerName: this.name
    });
    return parseEspnRssXml(xml).map(({ _parsed, ...summary }) => summary);
  }

  async _fetchPublicJson(matchId) {
    const url = this.matchJsonTemplate.replace('{matchId}', encodeURIComponent(String(matchId)));
    const { data, latencyMs } = await fetchJsonOrText(url, {
      fetchImpl: this.fetchImpl,
      headers: this._headers(),
      timeoutMs: this.timeoutMs,
      responseType: 'json',
      providerName: this.name
    });

    const match = data?.match || {};
    const support = data?.supportInfo || {};
    const livePerf = support.livePerformance || data?.livePerformance || {};
    const scoreStr = match.teams?.[0]?.score || '';
    const scoreInfo = match.teams?.[0]?.scoreInfo || '';
    const scoreMatch = String(scoreStr).match(/(\d+)(?:\/(\d+))?/);
    const ovMatch = String(scoreInfo).match(/([\d.]+)\s*ov/i);
    const runs = scoreMatch ? Number(scoreMatch[1]) : Number(livePerf.runs || 0);
    const wickets = scoreMatch && scoreMatch[2] !== undefined ? Number(scoreMatch[2]) : Number(livePerf.wickets || 0);
    const { overs, ballsInOver } = parseOvers(ovMatch ? ovMatch[1] : livePerf.overs || 0);

    const buildImg = (p) => {
      const imgUrl = p?.player?.image?.url || p?.image?.url || p?.headshotUrl || null;
      if (!imgUrl) return null;
      return imgUrl.startsWith('http') ? imgUrl : `${ESPN_IMAGE_CDN}${imgUrl}`;
    };

    const batters = (Array.isArray(livePerf.batsmen) ? livePerf.batsmen : []).slice(0, 2).map((b, idx) => {
      const name = b.player?.longName || b.player?.name || b.name || `Batter ${idx + 1}`;
      return {
        id: String(b.player?.id || b.id || `pub-bat-${idx + 1}`),
        name,
        shortName: makeShortName(name),
        runs: Number(b.runs || 0),
        balls: Number(b.balls || 0),
        fours: Number(b.fours || 0),
        sixes: Number(b.sixes || 0),
        onStrike: idx === 0,
        headshotUrl: buildImg(b)
      };
    });

    const bowlerRaw = Array.isArray(livePerf.bowlers) && livePerf.bowlers.length > 0 ? livePerf.bowlers[0] : null;
    let bowler = null;
    if (bowlerRaw) {
      const name = bowlerRaw.player?.longName || bowlerRaw.player?.name || bowlerRaw.name || 'Bowler';
      const bOv = parseOvers(bowlerRaw.overs || 0);
      bowler = {
        id: String(bowlerRaw.player?.id || bowlerRaw.id || 'pub-bowl-1'),
        name,
        shortName: makeShortName(name),
        overs: bOv.overs,
        balls: bOv.ballsInOver,
        maidens: Number(bowlerRaw.maidens || 0),
        runs: Number(bowlerRaw.conceded ?? bowlerRaw.runs ?? 0),
        wickets: Number(bowlerRaw.wickets || 0),
        headshotUrl: buildImg(bowlerRaw)
      };
    }

    const format = normalizeFormat(match.format);
    const t0 = match.teams?.[0]?.team || {};
    const t1 = match.teams?.[1]?.team || {};

    return {
      matchId: String(matchId),
      provider: this.name,
      source: this.name,
      latencyMs,
      fetchedAt: new Date().toISOString(),
      tournament: match.series?.longName || match.series?.name || undefined,
      venue: match.ground?.name || undefined,
      format,
      maxOvers: formatMaxOvers(format),
      status: match.statusText || 'LIVE',
      teams: {
        batting: {
          code: t0.abbreviation || makeTeamCode(t0.longName || 'Batting'),
          name: t0.longName || t0.name || 'Batting Team',
          runs,
          wickets,
          overs,
          ballsInOver
        },
        bowling: {
          code: t1.abbreviation || makeTeamCode(t1.longName || 'Bowling'),
          name: t1.longName || t1.name || 'Bowling Team',
          runs: 0,
          wickets: 0,
          overs: 0,
          ballsInOver: 0
        }
      },
      runs,
      wickets,
      overs,
      ballsInOver,
      batters: batters.length > 0 ? batters : undefined,
      bowler
    };
  }

  async fetchMatchState(matchId) {
    // 1. Try public match-center JSON (rich data + headshots) with strict <=2.5s timeout
    try {
      return await this._fetchPublicJson(matchId);
    } catch (_) {
      // Fall back gracefully to lightweight public RSS XML
    }

    const { data: xml, latencyMs } = await fetchJsonOrText(this.rssUrl, {
      fetchImpl: this.fetchImpl,
      headers: this._headers(),
      timeoutMs: this.timeoutMs,
      responseType: 'text',
      providerName: this.name
    });

    const parsed = parseEspnRssXml(xml);
    const item = parsed.find((m) => String(m.id) === String(matchId)) || parsed.find((m) => m.status === 'live') || parsed[0];
    if (!item) {
      throw new ProviderError({
        provider: this.name,
        code: 'NO_MATCH_FOUND',
        retryable: true,
        message: `Public RSS did not contain match ${matchId}`
      });
    }

    const bat = item._parsed.batting;
    const bowl = item._parsed.bowling;
    return {
      matchId: String(item.id),
      provider: this.name,
      source: this.name,
      latencyMs,
      fetchedAt: new Date().toISOString(),
      format: item.format,
      maxOvers: formatMaxOvers(item.format),
      status: item.statusText || 'LIVE',
      teams: {
        batting: {
          code: bat.code,
          name: bat.name,
          runs: bat.runs,
          wickets: bat.wickets,
          overs: bat.overs,
          ballsInOver: bat.ballsInOver
        },
        bowling: {
          code: bowl.code,
          name: bowl.name,
          runs: bowl.runs,
          wickets: bowl.wickets,
          overs: bowl.overs,
          ballsInOver: bowl.ballsInOver
        }
      },
      runs: bat.runs,
      wickets: bat.wickets,
      overs: bat.overs,
      ballsInOver: bat.ballsInOver
    };
  }
}

module.exports = { PublicMatchCenterProvider, parseEspnRssXml };
