const {
  ProviderError,
  fetchJsonOrText,
  parseOvers,
  normalizeFormat,
  formatMaxOvers,
  makeShortName,
  makeTeamCode
} = require('./httpHelper');

const BASE_URL = 'https://restapi.entitysport.com/v2';

class EntitySportProvider {
  constructor({ env = process.env, fetchImpl = globalThis.fetch, config = {} } = {}) {
    this.name = 'entitysport';
    this.tier = 1;
    this.defaultPollIntervalMs = 1500;
    this.timeoutMs = Number(config.timeoutMs || 2000);
    this.fetchImpl = fetchImpl;
    this.token = config.token ?? env.ENTITYSPORT_TOKEN ?? '';
    this.accessKey = config.accessKey ?? env.ENTITYSPORT_ACCESS_KEY ?? '';
    this.secretKey = config.secretKey ?? env.ENTITYSPORT_SECRET_KEY ?? '';
    this.cachedToken = null;
    this.tokenExpiresAt = 0;
  }

  isConfigured() {
    return Boolean(this.token || (this.accessKey && this.secretKey));
  }

  configure(partial = {}) {
    if (partial.token !== undefined || partial.entitySportToken !== undefined) {
      this.token = partial.token ?? partial.entitySportToken ?? '';
      this.cachedToken = null;
      this.tokenExpiresAt = 0;
    }
    if (partial.accessKey !== undefined || partial.entitySportAccessKey !== undefined) {
      this.accessKey = partial.accessKey ?? partial.entitySportAccessKey ?? '';
      this.cachedToken = null;
      this.tokenExpiresAt = 0;
    }
    if (partial.secretKey !== undefined || partial.entitySportSecretKey !== undefined) {
      this.secretKey = partial.secretKey ?? partial.entitySportSecretKey ?? '';
      this.cachedToken = null;
      this.tokenExpiresAt = 0;
    }
    if (partial.timeoutMs !== undefined) {
      this.timeoutMs = Math.max(500, Number(partial.timeoutMs));
    }
  }

  async ensureToken() {
    if (this.token) return this.token;
    if (this.cachedToken && Date.now() < this.tokenExpiresAt - 60_000) {
      return this.cachedToken;
    }
    if (!this.accessKey || !this.secretKey) {
      throw new ProviderError({
        provider: this.name,
        code: 'AUTH_FAILED',
        httpStatus: 401,
        retryable: false,
        message: 'EntitySport credentials not configured'
      });
    }

    const { data } = await fetchJsonOrText(`${BASE_URL}/auth/`, {
      fetchImpl: this.fetchImpl,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_key: this.accessKey, secret_key: this.secretKey }),
      timeoutMs: this.timeoutMs,
      providerName: this.name
    });

    if (!data || data.status === 'unauthorized' || !data.response?.token) {
      throw new ProviderError({
        provider: this.name,
        code: 'AUTH_FAILED',
        httpStatus: 401,
        retryable: false,
        message: `EntitySport auth failed: ${data?.response || data?.status || 'no token'}`
      });
    }

    this.cachedToken = data.response.token;
    const expiresRaw = Number(data.response.expires || 0);
    this.tokenExpiresAt = expiresRaw > 1e11 ? expiresRaw : expiresRaw > 0 ? expiresRaw * 1000 : Date.now() + 12 * 3600_000;
    return this.cachedToken;
  }

  _checkApiPayload(data) {
    if (!data) {
      throw new ProviderError({
        provider: this.name,
        code: 'EMPTY_RESPONSE',
        retryable: true,
        message: 'EntitySport returned empty payload'
      });
    }
    if (data.status === 'unauthorized') {
      throw new ProviderError({
        provider: this.name,
        code: 'AUTH_FAILED',
        httpStatus: 401,
        retryable: false,
        message: 'EntitySport unauthorized token'
      });
    }
  }

  async discoverLiveMatches() {
    const token = await this.ensureToken();
    const url = `${BASE_URL}/matches/?token=${encodeURIComponent(token)}&status=3&per_page=25`;
    const { data } = await fetchJsonOrText(url, {
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      providerName: this.name
    });
    this._checkApiPayload(data);

    const items = Array.isArray(data.response?.items) ? data.response.items : [];
    return items.map((item) => {
      const statusNum = Number(item.status);
      const status = statusNum === 3 ? 'live' : statusNum === 2 ? 'completed' : 'upcoming';
      const format = normalizeFormat(item.format_str || item.format);
      const teamA = {
        code: item.teama?.short_name || makeTeamCode(item.teama?.name),
        name: item.teama?.name || 'Team A'
      };
      const teamB = {
        code: item.teamb?.short_name || makeTeamCode(item.teamb?.name),
        name: item.teamb?.name || 'Team B'
      };
      const startTimeUtc = item.timestamp_start
        ? new Date(Number(item.timestamp_start) * 1000).toISOString()
        : item.date_start || null;
      return {
        id: String(item.match_id),
        provider: this.name,
        title: item.title || `${teamA.name} vs ${teamB.name}`,
        tournament: item.competition?.title || 'Live Cricket',
        format,
        status,
        statusText: item.status_note || item.status_str || status.toUpperCase(),
        startTimeUtc,
        venue: item.venue?.name || null,
        teams: [teamA, teamB],
        scoreSummary: [item.teama?.scores_full, item.teamb?.scores_full].filter(Boolean).join(' vs ')
      };
    });
  }

  async fetchMatchState(matchId) {
    const token = await this.ensureToken();
    const url = `${BASE_URL}/matches/${encodeURIComponent(matchId)}/live?token=${encodeURIComponent(token)}`;
    const { data, latencyMs } = await fetchJsonOrText(url, {
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      providerName: this.name
    });
    this._checkApiPayload(data);

    const resp = data.response || {};
    const liveScore = resp.live_score || {};
    const { overs, ballsInOver } = parseOvers(liveScore.overs ?? resp.live_inning?.equations?.overs ?? 0);
    const runs = Number(liveScore.runs ?? resp.live_inning?.equations?.runs ?? 0);
    const wickets = Number(liveScore.wickets ?? resp.live_inning?.equations?.wickets ?? 0);
    const format = normalizeFormat(resp.format_str || resp.match_info?.format_str);

    const batTeamRaw = resp.team_batting || resp.teama || {};
    const bowlTeamRaw = resp.team_bowling || resp.teamb || {};

    const batters = (Array.isArray(resp.batsmen) ? resp.batsmen : []).slice(0, 2).map((b, idx) => ({
      id: String(b.batsman_id || b.id || `es-bat-${idx + 1}`),
      name: b.name || `Batter ${idx + 1}`,
      shortName: makeShortName(b.name || `Batter ${idx + 1}`),
      runs: Number(b.runs || 0),
      balls: Number(b.balls_faced ?? b.balls ?? 0),
      fours: Number(b.fours || 0),
      sixes: Number(b.sixes || 0),
      onStrike: b.striker !== undefined ? Boolean(Number(b.striker)) : b.on_strike !== undefined ? Boolean(b.on_strike) : idx === 0,
      headshotUrl: b.thumb_url || b.logo_url || null
    }));

    const bowlerRaw = Array.isArray(resp.bowlers) && resp.bowlers.length > 0 ? resp.bowlers[0] : null;
    let bowler = null;
    if (bowlerRaw) {
      const bOv = parseOvers(bowlerRaw.overs || 0);
      bowler = {
        id: String(bowlerRaw.bowler_id || bowlerRaw.id || 'es-bowl-1'),
        name: bowlerRaw.name || 'Bowler',
        shortName: makeShortName(bowlerRaw.name || 'Bowler'),
        overs: bOv.overs,
        balls: bOv.ballsInOver,
        maidens: Number(bowlerRaw.maidens || 0),
        runs: Number(bowlerRaw.runs_conceded ?? bowlerRaw.runs ?? 0),
        wickets: Number(bowlerRaw.wickets || 0),
        headshotUrl: bowlerRaw.thumb_url || bowlerRaw.logo_url || null
      };
    }

    let lastBall = null;
    const comms = Array.isArray(resp.commentaries) ? resp.commentaries : [];
    const latestComm = comms.length > 0 ? comms[comms.length - 1] : null;
    if (latestComm) {
      const extra = latestComm.wide ? 'WD' : latestComm.noball ? 'NB' : null;
      lastBall = {
        runs: Number(latestComm.run ?? latestComm.runs ?? 0),
        extra,
        isWicket: Boolean(latestComm.wicket || latestComm.event === 'wicket'),
        ballKey: latestComm.over !== undefined && latestComm.ball !== undefined ? `${latestComm.over}.${latestComm.ball}` : undefined,
        commentaryEn: latestComm.commentary || undefined
      };
    }

    return {
      matchId: String(matchId),
      provider: this.name,
      source: this.name,
      latencyMs,
      fetchedAt: new Date().toISOString(),
      tournament: resp.competition?.title || undefined,
      venue: resp.venue?.name || undefined,
      format,
      maxOvers: formatMaxOvers(format),
      status: resp.status_note || resp.status_str || 'LIVE',
      innings: Number(resp.live_inning_number || 1),
      target: liveScore.target ? Number(liveScore.target) : null,
      teams: {
        batting: {
          code: batTeamRaw.short_name || makeTeamCode(batTeamRaw.name),
          name: batTeamRaw.name || 'Batting Team',
          runs,
          wickets,
          overs,
          ballsInOver
        },
        bowling: {
          code: bowlTeamRaw.short_name || makeTeamCode(bowlTeamRaw.name),
          name: bowlTeamRaw.name || 'Bowling Team',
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
      lastBall
    };
  }
}

module.exports = { EntitySportProvider };
