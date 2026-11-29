const {
  ProviderError,
  fetchJsonOrText,
  parseOvers,
  normalizeFormat,
  formatMaxOvers,
  makeShortName,
  makeTeamCode
} = require('./httpHelper');

function buildCricbuzzHeadshotUrl(faceImageId) {
  if (!faceImageId) return null;
  return `https://static.cricbuzz.com/a/img/v1/152x152/i1/c${encodeURIComponent(String(faceImageId))}/i.jpg`;
}

class RapidApiCricbuzzProvider {
  constructor({ env = process.env, fetchImpl = globalThis.fetch, config = {} } = {}) {
    this.name = 'rapidapi-cricbuzz';
    this.tier = 1;
    this.defaultPollIntervalMs = 1500;
    this.timeoutMs = Number(config.timeoutMs || 2000);
    this.fetchImpl = fetchImpl;
    this.apiKey = config.apiKey ?? env.RAPIDAPI_KEY ?? '';
    this.host = config.host ?? env.RAPIDAPI_CRICBUZZ_HOST ?? 'cricbuzz-cricket.p.rapidapi.com';
  }

  isConfigured() {
    return Boolean(this.apiKey);
  }

  configure(partial = {}) {
    if (partial.apiKey !== undefined || partial.rapidApiKey !== undefined) {
      this.apiKey = partial.apiKey ?? partial.rapidApiKey ?? '';
    }
    if (partial.host !== undefined || partial.rapidApiHost !== undefined) {
      this.host = partial.host ?? partial.rapidApiHost ?? 'cricbuzz-cricket.p.rapidapi.com';
    }
    if (partial.timeoutMs !== undefined) {
      this.timeoutMs = Math.max(500, Number(partial.timeoutMs));
    }
  }

  _headers() {
    if (!this.apiKey) {
      throw new ProviderError({
        provider: this.name,
        code: 'AUTH_FAILED',
        httpStatus: 401,
        retryable: false,
        message: 'RapidAPI key not configured'
      });
    }
    return {
      'X-RapidAPI-Key': this.apiKey,
      'X-RapidAPI-Host': this.host
    };
  }

  _mapState(state) {
    const s = String(state || '').toLowerCase();
    if (s.includes('complete') || s.includes('abandon') || s.includes('result')) return 'completed';
    if (s.includes('preview') || s.includes('upcoming') || s.includes('scheduled')) return 'upcoming';
    return 'live';
  }

  async discoverLiveMatches() {
    const url = `https://${this.host}/matches/v1/live`;
    const { data } = await fetchJsonOrText(url, {
      fetchImpl: this.fetchImpl,
      headers: this._headers(),
      timeoutMs: this.timeoutMs,
      providerName: this.name
    });

    const matches = [];
    for (const typeBlock of Array.isArray(data?.typeMatches) ? data.typeMatches : []) {
      for (const seriesBlock of Array.isArray(typeBlock?.seriesMatches) ? typeBlock.seriesMatches : []) {
        const wrapper = seriesBlock?.seriesAdWrapper;
        if (!wrapper || !Array.isArray(wrapper.matches)) continue;
        for (const m of wrapper.matches) {
          const info = m?.matchInfo;
          if (!info || !info.matchId) continue;
          const team1 = {
            code: info.team1?.teamSName || makeTeamCode(info.team1?.teamName),
            name: info.team1?.teamName || 'Team 1'
          };
          const team2 = {
            code: info.team2?.teamSName || makeTeamCode(info.team2?.teamName),
            name: info.team2?.teamName || 'Team 2'
          };
          const startDateNum = Number(info.startDate || 0);
          const startTimeUtc = startDateNum > 0 ? new Date(startDateNum).toISOString() : null;
          const t1Inngs = m.matchScore?.team1Score?.inngs1;
          const scoreSummary = t1Inngs ? `${t1Inngs.runs ?? 0}/${t1Inngs.wickets ?? 0} (${t1Inngs.overs ?? 0})` : '';
          matches.push({
            id: String(info.matchId),
            provider: this.name,
            title: `${team1.name} vs ${team2.name}`,
            tournament: info.seriesName || wrapper.seriesName || 'Live Cricket',
            format: normalizeFormat(info.matchFormat),
            status: this._mapState(info.state),
            statusText: info.status || info.state || 'LIVE',
            startTimeUtc,
            venue: info.venueInfo?.ground || null,
            teams: [team1, team2],
            scoreSummary
          });
        }
      }
    }
    return matches;
  }

  async fetchMatchState(matchId) {
    const url = `https://${this.host}/mcenter/v1/${encodeURIComponent(matchId)}/miniscorecard`;
    const { data, latencyMs } = await fetchJsonOrText(url, {
      fetchImpl: this.fetchImpl,
      headers: this._headers(),
      timeoutMs: this.timeoutMs,
      providerName: this.name
    });

    const mini = data?.miniscore || data || {};
    const header = data?.matchHeader || {};
    const batTeamScore = mini.batTeam || {};
    const runs = Number(batTeamScore.teamScore ?? 0);
    const wickets = Number(batTeamScore.teamWkts ?? 0);
    const { overs, ballsInOver } = parseOvers(mini.overs ?? 0);

    const batters = [];
    if (mini.batsmanStriker?.batName) {
      const b = mini.batsmanStriker;
      batters.push({
        id: String(b.batId || 'cb-bat-1'),
        name: b.batName,
        shortName: makeShortName(b.batName),
        runs: Number(b.batRuns || 0),
        balls: Number(b.batBalls || 0),
        fours: Number(b.batFours || 0),
        sixes: Number(b.batSixes || 0),
        onStrike: true,
        headshotUrl: buildCricbuzzHeadshotUrl(b.faceImageId)
      });
    }
    if (mini.batsmanNonStriker?.batName) {
      const b = mini.batsmanNonStriker;
      batters.push({
        id: String(b.batId || 'cb-bat-2'),
        name: b.batName,
        shortName: makeShortName(b.batName),
        runs: Number(b.batRuns || 0),
        balls: Number(b.batBalls || 0),
        fours: Number(b.batFours || 0),
        sixes: Number(b.batSixes || 0),
        onStrike: false,
        headshotUrl: buildCricbuzzHeadshotUrl(b.faceImageId)
      });
    }

    let bowler = null;
    if (mini.bowlerStriker?.bowlName) {
      const bw = mini.bowlerStriker;
      const bOv = parseOvers(bw.bowlOvs || 0);
      bowler = {
        id: String(bw.bowlId || 'cb-bowl-1'),
        name: bw.bowlName,
        shortName: makeShortName(bw.bowlName),
        overs: bOv.overs,
        balls: bOv.ballsInOver,
        maidens: Number(bw.bowlMaidens || 0),
        runs: Number(bw.bowlRuns || 0),
        wickets: Number(bw.bowlWkts || 0),
        headshotUrl: buildCricbuzzHeadshotUrl(bw.faceImageId)
      };
    }

    let currentOverBalls;
    if (typeof mini.recentOvsStats === 'string' && mini.recentOvsStats.trim()) {
      const segments = mini.recentOvsStats.split('|').map((s) => s.trim()).filter(Boolean);
      const lastSeg = segments[segments.length - 1] || '';
      const tokens = lastSeg.split(/\s+/).filter((t) => t && t !== '...');
      if (tokens.length > 0) currentOverBalls = tokens;
    }

    const format = normalizeFormat(header.matchFormat);
    const team1 = header.team1 || {};
    const team2 = header.team2 || {};

    return {
      matchId: String(matchId),
      provider: this.name,
      source: this.name,
      latencyMs,
      fetchedAt: new Date().toISOString(),
      tournament: header.seriesName || undefined,
      format,
      maxOvers: formatMaxOvers(format),
      status: mini.status || header.status || 'LIVE',
      innings: Number(mini.inningsId || 1),
      target: mini.target ? Number(mini.target) : null,
      teams: {
        batting: {
          code: team1.shortName || makeTeamCode(team1.name || 'Batting'),
          name: team1.name || 'Batting Team',
          runs,
          wickets,
          overs,
          ballsInOver
        },
        bowling: {
          code: team2.shortName || makeTeamCode(team2.name || 'Bowling'),
          name: team2.name || 'Bowling Team',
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
      bowler,
      currentOverBalls
    };
  }
}

module.exports = { RapidApiCricbuzzProvider, buildCricbuzzHeadshotUrl };
