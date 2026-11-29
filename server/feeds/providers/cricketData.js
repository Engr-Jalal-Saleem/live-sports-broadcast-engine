const {
  ProviderError,
  fetchJsonOrText,
  parseOvers,
  normalizeFormat,
  formatMaxOvers,
  makeTeamCode
} = require('./httpHelper');

const BASE_URL = 'https://api.cricapi.com/v1';

class CricketDataProvider {
  constructor({ env = process.env, fetchImpl = globalThis.fetch, config = {} } = {}) {
    this.name = 'cricketdata';
    this.tier = 2;
    this.defaultPollIntervalMs = Number(config.pollIntervalMs || env.CRICKETDATA_POLL_INTERVAL_MS || 15000);
    this.timeoutMs = Number(config.timeoutMs || 4000);
    this.fetchImpl = fetchImpl;
    this.apiKey = config.apiKey ?? env.CRICKETDATA_API_KEY ?? env.CRICKET_API_KEY ?? '';
  }

  isConfigured() {
    return Boolean(this.apiKey);
  }

  configure(partial = {}) {
    if (partial.apiKey !== undefined || partial.cricketDataKey !== undefined) {
      this.apiKey = partial.cricketDataKey ?? partial.apiKey ?? '';
    }
    if (partial.timeoutMs !== undefined) {
      this.timeoutMs = Math.max(500, Number(partial.timeoutMs));
    }
  }

  _requireKey() {
    if (!this.apiKey) {
      throw new ProviderError({
        provider: this.name,
        code: 'AUTH_FAILED',
        httpStatus: 401,
        retryable: false,
        message: 'CricketData API key not configured'
      });
    }
    return this.apiKey;
  }

  _assertSuccess(json) {
    if (!json || json.status !== 'success') {
      const reason = String(json?.reason || json?.message || 'API returned failure');
      if (/limit|exceeded|quota|hits/i.test(reason)) {
        throw new ProviderError({
          provider: this.name,
          code: 'RATE_LIMITED',
          httpStatus: 429,
          retryable: true,
          message: `CricketData rate limited: ${reason}`
        });
      }
      if (/invalid|blocked|key|unauth/i.test(reason)) {
        throw new ProviderError({
          provider: this.name,
          code: 'AUTH_FAILED',
          httpStatus: 401,
          retryable: false,
          message: `CricketData auth failed: ${reason}`
        });
      }
      throw new ProviderError({
        provider: this.name,
        code: 'API_ERROR',
        httpStatus: null,
        retryable: true,
        message: `CricketData error: ${reason}`
      });
    }
  }

  async discoverLiveMatches() {
    const key = this._requireKey();
    const url = `${BASE_URL}/currentMatches?apikey=${encodeURIComponent(key)}&offset=0`;
    const { data } = await fetchJsonOrText(url, {
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      providerName: this.name
    });
    this._assertSuccess(data);

    const rows = Array.isArray(data.data) ? data.data : [];
    return rows.map((m) => {
      const status = m.matchEnded ? 'completed' : m.matchStarted ? 'live' : 'upcoming';
      const teams = (Array.isArray(m.teams) ? m.teams : []).slice(0, 2).map((name, idx) => {
        const info = Array.isArray(m.teamInfo) ? m.teamInfo[idx] : null;
        return {
          code: info?.shortname || makeTeamCode(name),
          name
        };
      });
      const latest = Array.isArray(m.score) && m.score.length > 0 ? m.score[m.score.length - 1] : null;
      return {
        id: String(m.id),
        provider: this.name,
        title: m.name || teams.map((t) => t.name).join(' vs '),
        tournament: m.series_id ? m.name : 'Live Cricket',
        format: normalizeFormat(m.matchType),
        status,
        statusText: m.status || status.toUpperCase(),
        startTimeUtc: m.dateTimeGMT || null,
        venue: m.venue || null,
        teams,
        scoreSummary: latest ? `${latest.r ?? 0}/${latest.w ?? 0} (${latest.o ?? 0})` : ''
      };
    });
  }

  async fetchMatchState(matchId) {
    const key = this._requireKey();
    const url = `${BASE_URL}/match_info?apikey=${encodeURIComponent(key)}&id=${encodeURIComponent(matchId)}`;
    const { data, latencyMs } = await fetchJsonOrText(url, {
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      providerName: this.name
    });
    this._assertSuccess(data);

    const m = data.data || {};
    const scoreArr = Array.isArray(m.score) ? m.score : [];
    const latest = scoreArr.length > 0 ? scoreArr[scoreArr.length - 1] : {};
    const { overs, ballsInOver } = parseOvers(latest.o || 0);
    const runs = Number(latest.r || 0);
    const wickets = Number(latest.w || 0);
    const format = normalizeFormat(m.matchType);

    const teamNames = Array.isArray(m.teams) ? m.teams : ['Team 1', 'Team 2'];
    const teamInfos = Array.isArray(m.teamInfo) ? m.teamInfo : [];

    return {
      matchId: String(matchId),
      provider: this.name,
      source: this.name,
      latencyMs,
      fetchedAt: new Date().toISOString(),
      tournament: m.name || undefined,
      venue: m.venue || undefined,
      format,
      maxOvers: formatMaxOvers(format),
      status: m.status || 'LIVE',
      innings: scoreArr.length >= 2 ? 2 : 1,
      target: scoreArr.length >= 2 ? Number(scoreArr[0].r || 0) + 1 : null,
      teams: {
        batting: {
          code: teamInfos[0]?.shortname || makeTeamCode(teamNames[0]),
          name: teamNames[0] || 'Team 1',
          runs,
          wickets,
          overs,
          ballsInOver
        },
        bowling: {
          code: teamInfos[1]?.shortname || makeTeamCode(teamNames[1]),
          name: teamNames[1] || 'Team 2',
          runs: 0,
          wickets: 0,
          overs: 0,
          ballsInOver: 0
        }
      },
      runs,
      wickets,
      overs,
      ballsInOver
    };
  }
}

module.exports = { CricketDataProvider };
