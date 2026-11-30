const { scoreMatchPriority } = require('../scheduler/autoRunner');

const TEAM_BRANDING = {
  PAK: { flag: '/flags/pk.png', primary: '#047857', secondary: '#064e3b' },
  PAKISTAN: { flag: '/flags/pk.png', primary: '#047857', secondary: '#064e3b' },
  PAKA: { flag: '/flags/pk.png', primary: '#047857', secondary: '#064e3b' },
  IND: { flag: '/flags/in.png', primary: '#1d4ed8', secondary: '#1e3a8a' },
  INDIA: { flag: '/flags/in.png', primary: '#1d4ed8', secondary: '#1e3a8a' },
  SL: { flag: '/flags/lk.png', primary: '#1e40af', secondary: '#172554' },
  SLA: { flag: '/flags/lk.png', primary: '#1e40af', secondary: '#172554' },
  LANKA: { flag: '/flags/lk.png', primary: '#1e40af', secondary: '#172554' },
  AUS: { flag: '/flags/au.png', primary: '#ca8a04', secondary: '#854d0e' },
  AUSTRALIA: { flag: '/flags/au.png', primary: '#ca8a04', secondary: '#854d0e' },
  ENG: { flag: '/flags/gb.png', primary: '#dc2626', secondary: '#991b1b' },
  ENGLAND: { flag: '/flags/gb.png', primary: '#dc2626', secondary: '#991b1b' },
  NZ: { flag: '/flags/nz.png', primary: '#111827', secondary: '#030712' },
  ZEALAND: { flag: '/flags/nz.png', primary: '#111827', secondary: '#030712' },
  SA: { flag: '/flags/za.png', primary: '#15803d', secondary: '#14532d' },
  RSA: { flag: '/flags/za.png', primary: '#15803d', secondary: '#14532d' },
  SOUTH: { flag: '/flags/za.png', primary: '#15803d', secondary: '#14532d' },
  BAN: { flag: '/flags/bd.png', primary: '#047857', secondary: '#064e3b' },
  BANGLADESH: { flag: '/flags/bd.png', primary: '#047857', secondary: '#064e3b' },
  AFG: { flag: '/flags/af.png', primary: '#1d4ed8', secondary: '#1e3a8a' },
  AFGHANISTAN: { flag: '/flags/af.png', primary: '#1d4ed8', secondary: '#1e3a8a' },
  WI: { flag: '/flags/jm.png', primary: '#881337', secondary: '#4c0519' },
  WEST: { flag: '/flags/jm.png', primary: '#881337', secondary: '#4c0519' },
  IRE: { flag: '/flags/ie.png', primary: '#16a34a', secondary: '#14532d' },
  IRELAND: { flag: '/flags/ie.png', primary: '#16a34a', secondary: '#14532d' },
  ZIM: { flag: '/flags/zw.png', primary: '#b91c1c', secondary: '#7f1d1d' },
  ZIMBABWE: { flag: '/flags/zw.png', primary: '#b91c1c', secondary: '#7f1d1d' },
  NED: { flag: '/flags/nl.png', primary: '#ea580c', secondary: '#9a3412' },
  NETHERLANDS: { flag: '/flags/nl.png', primary: '#ea580c', secondary: '#9a3412' },
  USA: { flag: '/flags/us.png', primary: '#1e3a8a', secondary: '#172554' },
  UAE: { flag: '/flags/ae.png', primary: '#0f766e', secondary: '#134e4a' },
  OMA: { flag: '/flags/om.png', primary: '#dc2626', secondary: '#7f1d1d' },
  OMAN: { flag: '/flags/om.png', primary: '#dc2626', secondary: '#7f1d1d' },
  NEP: { flag: '/flags/np.png', primary: '#1d4ed8', secondary: '#1e3a8a' },
  NEPAL: { flag: '/flags/np.png', primary: '#1d4ed8', secondary: '#1e3a8a' },
  NAM: { flag: '/flags/na.png', primary: '#1e40af', secondary: '#172554' },
  CAN: { flag: '/flags/ca.png', primary: '#dc2626', secondary: '#991b1b' },
  HK: { flag: '/flags/hk.png', primary: '#b91c1c', secondary: '#7f1d1d' }
};

const FALLBACK_PALETTE = [
  { primary: '#047857', secondary: '#064e3b' },
  { primary: '#1d4ed8', secondary: '#172554' },
  { primary: '#b91c1c', secondary: '#7f1d1d' },
  { primary: '#7c3aed', secondary: '#4c1d95' },
  { primary: '#c2410c', secondary: '#7c2d12' },
  { primary: '#0e7490', secondary: '#164e63' }
];

function resolveTeamBranding(team = {}) {
  const tokens = `${team.code || ''} ${team.name || ''}`
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  for (const tok of tokens) {
    if (TEAM_BRANDING[tok]) {
      return {
        flagUrl: TEAM_BRANDING[tok].flag,
        primaryColor: team.primaryColor || TEAM_BRANDING[tok].primary,
        secondaryColor: team.secondaryColor || TEAM_BRANDING[tok].secondary
      };
    }
  }
  let h = 0;
  const seed = String(team.name || team.code || 'TEAM');
  for (let i = 0; i < seed.length; i += 1) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  const pal = FALLBACK_PALETTE[h % FALLBACK_PALETTE.length];
  return {
    flagUrl: null,
    primaryColor: team.primaryColor || pal.primary,
    secondaryColor: team.secondaryColor || pal.secondary
  };
}

class MatchManager {
  constructor({
    stateManager,
    feed,
    autoRunner,
    chatPoller = null,
    publishingPackager = null,
    sheetsTracker = null
  } = {}) {
    this.stateManager = stateManager;
    this.feed = feed;
    this.autoRunner = autoRunner;
    this.chatPoller = chatPoller;
    this.publishingPackager = publishingPackager;
    this.sheetsTracker = sheetsTracker;
    this.cachedMatches = [];
    this.lastFetchedAt = null;
  }

  async listAvailableMatches() {
    const discovered = await this.feed.discoverLiveMatches();
    const tokens = this.autoRunner?.priorityTokens || [];
    const enriched = discovered.map((m) => {
      const priority = scoreMatchPriority(m, tokens);
      const teams = (m.teams || []).map((t) => ({
        ...t,
        ...resolveTeamBranding(t)
      }));
      return { ...m, priority, teams };
    });

    enriched.sort((a, b) => {
      const rank = (s) => (s === 'live' ? 2 : s === 'upcoming' ? 1 : 0);
      if (rank(b.status) !== rank(a.status)) return rank(b.status) - rank(a.status);
      return b.priority - a.priority;
    });

    this.cachedMatches = enriched;
    this.lastFetchedAt = new Date().toISOString();
    return enriched;
  }

  async selectLiveMatch(matchId, { lock = true, overrides = {} } = {}) {
    if (!matchId) throw new Error('matchId is required');
    let list = this.cachedMatches;
    let summary = list.find((m) => String(m.id) === String(matchId));
    if (!summary) {
      list = await this.listAvailableMatches();
      summary = list.find((m) => String(m.id) === String(matchId));
    }

    const fallbackSummary = summary || {
      id: String(matchId),
      title: `Match ${matchId}`,
      tournament: overrides.tournament || 'LIVE CRICKET',
      format: overrides.format || 'T20',
      status: 'live',
      teams: [
        { code: overrides.battingTeam?.code || 'TMA', name: overrides.battingTeam?.name || 'Team A' },
        { code: overrides.bowlingTeam?.code || 'TMB', name: overrides.bowlingTeam?.name || 'Team B' }
      ]
    };

    if (this.autoRunner) {
      this.autoRunner.setManualLock(false);
      if (lock) this.autoRunner.setEnabled(false);
      this.autoRunner.activeMatchId = String(matchId);
    }

    this.stateManager.switchMatchMetadata(fallbackSummary, {
      priority: fallbackSummary.priority ?? 100,
      source: 'match_manager'
    });

    // Apply team branding colors automatically
    const batBrand = resolveTeamBranding(this.stateManager.state.teams.batting);
    const bowlBrand = resolveTeamBranding(this.stateManager.state.teams.bowling);
    this.stateManager.state.teams.batting.primaryColor = batBrand.primaryColor;
    this.stateManager.state.teams.batting.secondaryColor = batBrand.secondaryColor;
    this.stateManager.state.teams.bowling.primaryColor = bowlBrand.primaryColor;
    this.stateManager.state.teams.bowling.secondaryColor = bowlBrand.secondaryColor;

    this.feed.setMatch(String(matchId));
    if (['manual', 'simulator'].includes(this.feed.getStatus().mode)) {
      this.feed.setMode('auto');
    } else {
      await this.feed.pollOnce().catch(() => {});
    }

    if (overrides && Object.keys(overrides).length > 0) {
      this.updateMatchParams(overrides);
    } else {
      this.stateManager.emitState();
    }

    if (this.publishingPackager) {
      this.publishingPackager.generateMatchPackage(this.stateManager.state).catch(() => {});
    }
    if (this.sheetsTracker) {
      this.sheetsTracker.logSchedule({
        matchId: String(matchId),
        title: fallbackSummary.title,
        tournament: this.stateManager.state.tournament,
        format: this.stateManager.state.format,
        status: fallbackSummary.status,
        priority: fallbackSummary.priority ?? 100,
        provider: fallbackSummary.provider || 'cricbuzz-web',
        autoSelected: !lock
      }).catch(() => {});
    }

    return {
      ok: true,
      matchId: String(matchId),
      manualLock: Boolean(lock),
      snapshot: this.stateManager.getSnapshot()
    };
  }

  updateMatchParams(params = {}) {
    const st = this.stateManager.state;
    if (params.tournament) st.tournament = String(params.tournament).trim();
    if (params.venue) st.venue = String(params.venue).trim();
    if (params.format) {
      st.format = String(params.format).trim().toUpperCase();
      st.maxOvers = Number(params.maxOvers || (st.format === 'ODI' ? 50 : st.format === 'TEST' ? 90 : st.format === 'T10' ? 10 : 20));
    } else if (params.maxOvers) {
      st.maxOvers = Number(params.maxOvers);
    }
    if (params.toss !== undefined && params.toss !== '') st.toss = String(params.toss).trim();
    if (params.status !== undefined && params.status !== '') st.status = String(params.status).trim();

    if (params.battingTeam && typeof params.battingTeam === 'object') {
      if (params.battingTeam.name) st.teams.batting.name = String(params.battingTeam.name).trim();
      if (params.battingTeam.code) st.teams.batting.code = String(params.battingTeam.code).trim().toUpperCase();
      if (params.battingTeam.primaryColor) st.teams.batting.primaryColor = String(params.battingTeam.primaryColor).trim();
    }
    if (params.bowlingTeam && typeof params.bowlingTeam === 'object') {
      if (params.bowlingTeam.name) st.teams.bowling.name = String(params.bowlingTeam.name).trim();
      if (params.bowlingTeam.code) st.teams.bowling.code = String(params.bowlingTeam.code).trim().toUpperCase();
      if (params.bowlingTeam.primaryColor) st.teams.bowling.primaryColor = String(params.bowlingTeam.primaryColor).trim();
    }

    if (params.poll && typeof params.poll === 'object') {
      this.stateManager.updatePollQuestion(
        params.poll.question || st.poll.question,
        params.poll.labelA || st.poll.optionA.label,
        params.poll.labelB || st.poll.optionB.label
      );
    }

    if (params.ticker !== undefined) {
      const msgs = Array.isArray(params.ticker)
        ? params.ticker
        : String(params.ticker).split('|').map((s) => s.trim()).filter(Boolean);
      if (msgs.length > 0) this.stateManager.updateTicker(msgs);
    }

    if (params.priorityTokens !== undefined && this.autoRunner) {
      const toks = Array.isArray(params.priorityTokens)
        ? params.priorityTokens
        : String(params.priorityTokens).split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
      if (toks.length > 0) this.autoRunner.priorityTokens = toks;
    }

    if (params.youtubeVideoId !== undefined && this.chatPoller) {
      this.chatPoller.configure({ videoId: String(params.youtubeVideoId).trim() });
    }

    this.stateManager.recomputeDerived();
    this.stateManager.emitState();
    return { ok: true, state: this.stateManager.getSnapshot() };
  }

  createCustomMatch(params = {}) {
    const batName = String(params.battingTeam?.name || 'Team A').trim();
    const bowlName = String(params.bowlingTeam?.name || 'Team B').trim();
    const batCode = String(params.battingTeam?.code || batName.slice(0, 3)).toUpperCase();
    const bowlCode = String(params.bowlingTeam?.code || bowlName.slice(0, 3)).toUpperCase();
    const format = String(params.format || 'T20').toUpperCase();
    const maxOvers = Number(params.maxOvers || (format === 'ODI' ? 50 : format === 'TEST' ? 90 : format === 'T10' ? 10 : 20));
    const batBrand = resolveTeamBranding({ name: batName, code: batCode, primaryColor: params.battingTeam?.primaryColor });
    const bowlBrand = resolveTeamBranding({ name: bowlName, code: bowlCode, primaryColor: params.bowlingTeam?.primaryColor });

    if (this.autoRunner) this.autoRunner.setManualLock(true);
    this.feed.setMode('manual');

    this.stateManager.switchMatch({
      id: params.id || `custom-${Date.now()}`,
      format,
      maxOvers,
      tournament: String(params.tournament || `${batName} vs ${bowlName} Series`).toUpperCase(),
      venue: String(params.venue || 'International Cricket Stadium'),
      toss: String(params.toss || `${batName} OPTED TO BAT`).toUpperCase(),
      status: String(params.status || 'LIVE • 1ST INNINGS').toUpperCase(),
      teams: {
        batting: { code: batCode, name: batName, primaryColor: batBrand.primaryColor, secondaryColor: batBrand.secondaryColor },
        bowling: { code: bowlCode, name: bowlName, primaryColor: bowlBrand.primaryColor, secondaryColor: bowlBrand.secondaryColor }
      }
    });

    if (params.poll || params.ticker) {
      this.updateMatchParams({ poll: params.poll, ticker: params.ticker });
    }
    if (this.publishingPackager) {
      this.publishingPackager.generateMatchPackage(this.stateManager.state).catch(() => {});
    }
    return { ok: true, state: this.stateManager.getSnapshot() };
  }

  async releaseToAutonomous() {
    if (this.autoRunner) {
      this.autoRunner.setManualLock(false);
      this.autoRunner.setEnabled(true);
      this.feed.setMode('auto');
      await this.autoRunner.scanNow();
    }
    return {
      ok: true,
      scheduler: this.autoRunner?.getStatus?.() || null,
      state: this.stateManager.getSnapshot()
    };
  }
}

module.exports = { MatchManager, resolveTeamBranding, TEAM_BRANDING };
