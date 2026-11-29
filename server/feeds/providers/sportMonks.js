const {
  ProviderError,
  fetchJsonOrText,
  parseOvers,
  normalizeFormat,
  formatMaxOvers,
  makeShortName,
  makeTeamCode
} = require('./httpHelper');

const BASE_URL = 'https://cricket.sportmonks.com/api/v2.0';

class SportMonksProvider {
  constructor({ env = process.env, fetchImpl = globalThis.fetch, config = {} } = {}) {
    this.name = 'sportmonks';
    this.tier = 1;
    this.defaultPollIntervalMs = 1500;
    this.timeoutMs = Number(config.timeoutMs || 2000);
    this.fetchImpl = fetchImpl;
    this.apiToken = config.apiToken ?? env.SPORTMONKS_API_TOKEN ?? '';
  }

  isConfigured() {
    return Boolean(this.apiToken);
  }

  configure(partial = {}) {
    if (partial.apiToken !== undefined || partial.sportMonksToken !== undefined) {
      this.apiToken = partial.apiToken ?? partial.sportMonksToken ?? '';
    }
    if (partial.timeoutMs !== undefined) {
      this.timeoutMs = Math.max(500, Number(partial.timeoutMs));
    }
  }

  _requireToken() {
    if (!this.apiToken) {
      throw new ProviderError({
        provider: this.name,
        code: 'AUTH_FAILED',
        httpStatus: 401,
        retryable: false,
        message: 'SportMonks API token not configured'
      });
    }
    return this.apiToken;
  }

  _mapStatus(rawStatus) {
    const s = String(rawStatus || '').toLowerCase();
    if (s.includes('finished') || s.includes('aban') || s.includes('canc')) return 'completed';
    if (s === 'ns' || s.includes('not started') || s.includes('upcoming')) return 'upcoming';
    return 'live';
  }

  async discoverLiveMatches() {
    const token = this._requireToken();
    const url = `${BASE_URL}/livescores?api_token=${encodeURIComponent(token)}&include=localteam,visitorteam,league,runs`;
    const { data } = await fetchJsonOrText(url, {
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      providerName: this.name
    });

    const fixtures = Array.isArray(data?.data) ? data.data : [];
    return fixtures.map((f) => {
      const local = {
        code: f.localteam?.code || makeTeamCode(f.localteam?.name),
        name: f.localteam?.name || 'Local Team'
      };
      const visitor = {
        code: f.visitorteam?.code || makeTeamCode(f.visitorteam?.name),
        name: f.visitorteam?.name || 'Visitor Team'
      };
      const latestRun = Array.isArray(f.runs) && f.runs.length > 0 ? f.runs[f.runs.length - 1] : null;
      return {
        id: String(f.id),
        provider: this.name,
        title: `${local.name} vs ${visitor.name}`,
        tournament: f.league?.name || f.round || 'Live Cricket',
        format: normalizeFormat(f.type),
        status: this._mapStatus(f.status),
        statusText: f.note || f.status || 'LIVE',
        startTimeUtc: f.starting_at || null,
        venue: f.venue?.name || null,
        teams: [local, visitor],
        scoreSummary: latestRun ? `${latestRun.score}/${latestRun.wickets} (${latestRun.overs})` : ''
      };
    });
  }

  async fetchMatchState(fixtureId) {
    const token = this._requireToken();
    const url = `${BASE_URL}/fixtures/${encodeURIComponent(fixtureId)}?api_token=${encodeURIComponent(token)}&include=localteam,visitorteam,league,runs,batting.batsman,bowling.bowler,lineup,balls`;
    const { data, latencyMs } = await fetchJsonOrText(url, {
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      providerName: this.name
    });

    const f = data?.data || {};
    const playerMap = new Map();
    for (const p of Array.isArray(f.lineup) ? f.lineup : []) {
      if (p?.id !== undefined) {
        playerMap.set(String(p.id), {
          fullname: p.fullname || `${p.firstname || ''} ${p.lastname || ''}`.trim(),
          image_path: p.image_path || null
        });
      }
    }

    const runsArr = Array.isArray(f.runs) ? f.runs : [];
    const latestRun = runsArr.length > 0 ? runsArr[runsArr.length - 1] : {};
    const { overs, ballsInOver } = parseOvers(latestRun.overs || 0);
    const runs = Number(latestRun.score || 0);
    const wickets = Number(latestRun.wickets || 0);

    const localTeam = f.localteam || {};
    const visitorTeam = f.visitorteam || {};
    const isLocalBatting = latestRun.team_id ? String(latestRun.team_id) === String(localTeam.id) : true;
    const batTeamRaw = isLocalBatting ? localTeam : visitorTeam;
    const bowlTeamRaw = isLocalBatting ? visitorTeam : localTeam;

    const battingArr = Array.isArray(f.batting) ? f.batting : [];
    let activeBatting = battingArr.filter((b) => b.active === true);
    if (activeBatting.length === 0) {
      activeBatting = battingArr.filter((b) => !b.wicket_id).slice(-2);
    }
    const batters = activeBatting.slice(0, 2).map((b, idx) => {
      const pid = String(b.player_id ?? b.batsman?.id ?? `sm-bat-${idx + 1}`);
      const lineupInfo = playerMap.get(pid);
      const name = b.batsman?.fullname || lineupInfo?.fullname || `Batter ${idx + 1}`;
      const headshotUrl = b.batsman?.image_path || lineupInfo?.image_path || null;
      return {
        id: pid,
        name,
        shortName: makeShortName(name),
        runs: Number(b.score ?? b.runs ?? 0),
        balls: Number(b.ball ?? b.balls ?? 0),
        fours: Number(b.four_x ?? b.fours ?? 0),
        sixes: Number(b.six_x ?? b.sixes ?? 0),
        onStrike: idx === 0,
        headshotUrl
      };
    });

    const bowlingArr = Array.isArray(f.bowling) ? f.bowling : [];
    const activeBowlerRaw = bowlingArr.find((b) => b.active === true) || bowlingArr[bowlingArr.length - 1] || null;
    let bowler = null;
    if (activeBowlerRaw) {
      const pid = String(activeBowlerRaw.player_id ?? activeBowlerRaw.bowler?.id ?? 'sm-bowl-1');
      const lineupInfo = playerMap.get(pid);
      const name = activeBowlerRaw.bowler?.fullname || lineupInfo?.fullname || 'Bowler';
      const headshotUrl = activeBowlerRaw.bowler?.image_path || lineupInfo?.image_path || null;
      const bOv = parseOvers(activeBowlerRaw.overs || 0);
      bowler = {
        id: pid,
        name,
        shortName: makeShortName(name),
        overs: bOv.overs,
        balls: bOv.ballsInOver,
        maidens: Number(activeBowlerRaw.medians ?? activeBowlerRaw.maidens ?? 0),
        runs: Number(activeBowlerRaw.runs || 0),
        wickets: Number(activeBowlerRaw.wickets || 0),
        headshotUrl
      };
    }

    let lastBall = null;
    const ballsArr = Array.isArray(f.balls) ? f.balls : [];
    const latestBall = ballsArr.length > 0 ? ballsArr[ballsArr.length - 1] : null;
    if (latestBall) {
      const sc = latestBall.score || {};
      const extra = sc.wide ? 'WD' : sc.noball ? 'NB' : sc.bye ? 'B' : sc.leg_bye ? 'LB' : null;
      lastBall = {
        runs: Number(sc.runs || 0),
        extra,
        isWicket: Boolean(sc.is_wicket),
        ballKey: latestBall.ball !== undefined ? String(latestBall.ball) : undefined
      };
    }

    const format = normalizeFormat(f.type);
    const innings = Number(latestRun.inning || runsArr.length || 1);
    const target = innings === 2 && runsArr.length >= 2 ? Number(runsArr[0].score || 0) + 1 : null;

    return {
      matchId: String(fixtureId),
      provider: this.name,
      source: this.name,
      latencyMs,
      fetchedAt: new Date().toISOString(),
      tournament: f.league?.name || undefined,
      venue: f.venue?.name || undefined,
      format,
      maxOvers: formatMaxOvers(format),
      status: f.note || f.status || 'LIVE',
      innings,
      target,
      teams: {
        batting: {
          code: batTeamRaw.code || makeTeamCode(batTeamRaw.name),
          name: batTeamRaw.name || 'Batting Team',
          runs,
          wickets,
          overs,
          ballsInOver
        },
        bowling: {
          code: bowlTeamRaw.code || makeTeamCode(bowlTeamRaw.name),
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

module.exports = { SportMonksProvider };
