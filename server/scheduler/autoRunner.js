const DEFAULT_PRIORITY_TOKENS = ['PAK', 'IND', 'SL', 'PSL', 'IPL', 'ICC', 'ACC', 'ASIA CUP'];

function hasToken(haystack, token) {
  if (!token) return false;
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[^A-Z0-9])${escaped}(?:$|[^A-Z0-9])`, 'i');
  return re.test(haystack);
}

function scoreMatchPriority(match, priorityTokens = DEFAULT_PRIORITY_TOKENS, options = {}) {
  if (!match || typeof match !== 'object') return -1000;
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const preTossWarmupMin = Number(options.preTossWarmupMin ?? 25);

  const teamParts = (Array.isArray(match.teams) ? match.teams : []).flatMap((t) => [t?.code || '', t?.name || '']);
  const haystack = [match.title || '', match.tournament || '', match.statusText || '', ...teamParts]
    .join(' ')
    .toUpperCase();

  let score = 0;

  // 1. Status weight
  const status = String(match.status || '').toLowerCase();
  const startMs = match.startTimeUtc ? Date.parse(match.startTimeUtc) : NaN;
  const withinWarmup =
    status === 'upcoming' &&
    Number.isFinite(startMs) &&
    startMs - nowMs <= preTossWarmupMin * 60_000 &&
    startMs - nowMs >= -15 * 60_000;

  if (status === 'live') {
    score += 100;
  } else if (withinWarmup) {
    score += 70;
  } else if (status === 'upcoming') {
    score += 20;
  } else if (status === 'completed') {
    score -= 100;
  }

  // 2. Major tournament weights
  if (hasToken(haystack, 'ICC') || haystack.includes('WORLD CUP') || haystack.includes('CHAMPIONS TROPHY')) {
    score += 45;
  }
  if (hasToken(haystack, 'ACC') || haystack.includes('ASIA CUP')) {
    score += 40;
  }
  if (hasToken(haystack, 'PSL') || hasToken(haystack, 'IPL') || haystack.includes('PAKISTAN SUPER LEAGUE') || haystack.includes('INDIAN PREMIER LEAGUE')) {
    score += 30;
  }

  // 3. Priority team weights
  if (hasToken(haystack, 'PAK') || haystack.includes('PAKISTAN')) score += 25;
  if (hasToken(haystack, 'IND') || haystack.includes('INDIA')) score += 25;
  if (hasToken(haystack, 'SL') || haystack.includes('SRI LANKA')) score += 25;

  // 4. Additional custom priority tokens from env/config
  const builtIns = new Set(['PAK', 'IND', 'SL', 'PSL', 'IPL', 'ICC', 'ACC', 'ASIA CUP']);
  priorityTokens.forEach((rawToken, idx) => {
    const token = String(rawToken || '').trim().toUpperCase();
    if (!token || builtIns.has(token)) return;
    if (hasToken(haystack, token) || haystack.includes(token)) {
      score += Math.max(5, 20 - idx * 2);
    }
  });

  // 5. Knockout bonus
  if (hasToken(haystack, 'FINAL') || haystack.includes('SEMI-FINAL') || haystack.includes('SEMIFINAL')) {
    score += 15;
  }

  // 6. A-team / Emerging / Domestic penalty so senior internationals rank above A-team matches
  if (
    /\b[A-Z]{2,4}-A\b/.test(haystack) ||
    /\bPAKISTAN A\b|\bINDIA A\b|\bSRI LANKA A\b|\bEMERGING\b|\bRISING STARS\b|\bDOMESTIC\b/.test(haystack)
  ) {
    score -= 10;
  }

  return score;
}

class AutoRunner {
  constructor({
    stateManager,
    feed,
    config = {},
    env = process.env,
    onMatchSwitch = null,
    onEnsureStreamsRunning = null,
    onLogSchedule = null,
    nowFn = () => Date.now()
  } = {}) {
    this.stateManager = stateManager;
    this.feed = feed;
    this.env = env;
    this.nowFn = nowFn;

    this.onMatchSwitch = typeof onMatchSwitch === 'function' ? onMatchSwitch : null;
    this.onEnsureStreamsRunning = typeof onEnsureStreamsRunning === 'function' ? onEnsureStreamsRunning : null;
    this.onLogSchedule = typeof onLogSchedule === 'function' ? onLogSchedule : null;

    this.enabled = config.enabled !== undefined ? Boolean(config.enabled) : env.AUTO_RUN_ENABLED !== 'false';
    this.manualLock = Boolean(config.manualLock ?? false);
    this.autoStartStreams = config.autoStartStreams !== undefined
      ? Boolean(config.autoStartStreams)
      : env.AUTO_START_STREAMS === 'true';

    const rawTokens = config.priorityTokens || env.AUTO_SWITCH_PRIORITY || DEFAULT_PRIORITY_TOKENS.join(',');
    this.priorityTokens = Array.isArray(rawTokens)
      ? rawTokens.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
      : String(rawTokens).split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);

    this.preTossWarmupMin = Number(config.preTossWarmupMin ?? env.PRE_TOSS_WARMUP_MIN ?? 25);
    this.scanIntervalMs = Math.max(1000, Number(config.scanIntervalMs ?? env.SCHEDULER_SCAN_INTERVAL_MS ?? 30_000));
    this.hysteresisMargin = Number(config.hysteresisMargin ?? 15);

    this.activeMatchId = null;
    this.activeMatchPriority = 0;
    this.discoveredMatches = [];
    this.lastScanAt = null;
    this.lastDecision = 'idle';
    this.timer = null;
    this.running = false;
  }

  _isEligible(match, nowMs) {
    const status = String(match?.status || '').toLowerCase();
    if (status === 'live') return true;
    if (status === 'upcoming' && match.startTimeUtc) {
      const startMs = Date.parse(match.startTimeUtc);
      if (Number.isFinite(startMs)) {
        const diff = startMs - nowMs;
        return diff <= this.preTossWarmupMin * 60_000 && diff >= -15 * 60_000;
      }
    }
    return false;
  }

  _syncSchedulerMeta() {
    if (typeof this.stateManager?.setSchedulerMeta !== 'function') return;
    this.stateManager.setSchedulerMeta({
      enabled: this.enabled,
      activeMatchId: this.activeMatchId,
      activeMatchPriority: this.activeMatchPriority,
      discoveredCount: this.discoveredMatches.length,
      lastScanAt: this.lastScanAt,
      manualLock: this.manualLock
    });
  }

  async _safeCall(fn, ...args) {
    if (typeof fn !== 'function') return;
    try {
      await fn(...args);
    } catch (_) {}
  }

  start() {
    if (this.running) return this.getStatus();
    this.running = true;
    if (this.enabled) {
      this.scanNow().catch(() => {});
    }
    this.timer = setInterval(() => {
      if (this.enabled) {
        this.scanNow().catch(() => {});
      }
    }, this.scanIntervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    this._syncSchedulerMeta();
    return this.getStatus();
  }

  stop() {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    this._syncSchedulerMeta();
    return this.getStatus();
  }

  setManualLock(locked) {
    this.manualLock = Boolean(locked);
    if (typeof this.stateManager?.setManualLock === 'function') {
      this.stateManager.setManualLock(this.manualLock);
    } else {
      this._syncSchedulerMeta();
    }
    return this.getStatus();
  }

  getStatus() {
    return {
      enabled: this.enabled,
      running: this.running,
      manualLock: this.manualLock,
      activeMatchId: this.activeMatchId,
      activeMatchPriority: this.activeMatchPriority,
      discoveredCount: this.discoveredMatches.length,
      lastScanAt: this.lastScanAt,
      lastDecision: this.lastDecision,
      priorityTokens: [...this.priorityTokens],
      preTossWarmupMin: this.preTossWarmupMin,
      hysteresisMargin: this.hysteresisMargin,
      autoStartStreams: this.autoStartStreams,
      topMatches: this.discoveredMatches.slice(0, 5).map((m) => ({
        id: m.id,
        title: m.title,
        tournament: m.tournament,
        status: m.status,
        priorityScore: m.priorityScore
      }))
    };
  }

  async scanNow() {
    const nowMs = this.nowFn();
    let rawMatches = [];
    try {
      rawMatches = this.feed && typeof this.feed.discoverLiveMatches === 'function'
        ? await this.feed.discoverLiveMatches()
        : [];
    } catch (_) {
      rawMatches = [];
    }

    const scored = (Array.isArray(rawMatches) ? rawMatches : []).map((m) => ({
      ...m,
      priorityScore: scoreMatchPriority(m, this.priorityTokens, {
        nowMs,
        preTossWarmupMin: this.preTossWarmupMin
      }),
      eligible: this._isEligible(m, nowMs)
    }));

    scored.sort((a, b) => {
      if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
      const aLive = a.status === 'live' ? 1 : 0;
      const bLive = b.status === 'live' ? 1 : 0;
      if (bLive !== aLive) return bLive - aLive;
      const aStart = a.startTimeUtc ? Date.parse(a.startTimeUtc) : Number.MAX_SAFE_INTEGER;
      const bStart = b.startTimeUtc ? Date.parse(b.startTimeUtc) : Number.MAX_SAFE_INTEGER;
      if (aStart !== bStart) return aStart - bStart;
      return String(a.id).localeCompare(String(b.id));
    });

    this.discoveredMatches = scored;
    this.lastScanAt = new Date(nowMs).toISOString();

    if (this.manualLock) {
      this.lastDecision = 'manual_lock';
      this._syncSchedulerMeta();
      await this._safeCall(this.onLogSchedule, scored, null);
      return { switched: false, reason: 'manual_lock', discoveredCount: scored.length, activeMatchId: this.activeMatchId };
    }

    const eligible = scored.filter((m) => m.eligible);
    if (eligible.length === 0) {
      if (this.activeMatchId) {
        const finished = scored.find((m) => String(m.id) === String(this.activeMatchId) && m.status === 'completed');
        if (finished) {
          this.activeMatchId = null;
          this.activeMatchPriority = 0;
        }
      }
      this.lastDecision = 'no_live_matches';
      this._syncSchedulerMeta();
      await this._safeCall(this.onLogSchedule, scored, null);
      return { switched: false, reason: 'no_live_matches', discoveredCount: scored.length, activeMatchId: this.activeMatchId };
    }

    const top = eligible[0];
    const currentInEligible = this.activeMatchId
      ? eligible.find((m) => String(m.id) === String(this.activeMatchId))
      : null;

    if (currentInEligible) {
      this.activeMatchPriority = currentInEligible.priorityScore;
      if (String(top.id) === String(this.activeMatchId)) {
        this.lastDecision = 'stay_active';
        this._syncSchedulerMeta();
        await this._safeCall(this.onLogSchedule, scored, currentInEligible);
        return { switched: false, reason: 'already_active', discoveredCount: scored.length, activeMatchId: this.activeMatchId };
      }
      if (top.priorityScore < currentInEligible.priorityScore + this.hysteresisMargin) {
        this.lastDecision = 'hysteresis_hold';
        this._syncSchedulerMeta();
        await this._safeCall(this.onLogSchedule, scored, currentInEligible);
        return { switched: false, reason: 'hysteresis_hold', discoveredCount: scored.length, activeMatchId: this.activeMatchId };
      }
    }

    // Perform automatic match switch
    const previousMatchId = this.activeMatchId;
    this.activeMatchId = String(top.id);
    this.activeMatchPriority = top.priorityScore;
    this.lastDecision = previousMatchId ? 'switched_higher_priority' : 'selected_initial_match';

    if (typeof this.stateManager?.switchMatchMetadata === 'function') {
      this.stateManager.switchMatchMetadata(top, { priority: top.priorityScore, source: 'autoRunner' });
    }
    if (typeof this.feed?.setMatch === 'function') {
      this.feed.setMatch(top.id, top);
    }

    this._syncSchedulerMeta();
    await this._safeCall(this.onMatchSwitch, top, previousMatchId);
    if (this.autoStartStreams) {
      await this._safeCall(this.onEnsureStreamsRunning, top);
    }
    await this._safeCall(this.onLogSchedule, scored, top);

    return {
      switched: true,
      reason: this.lastDecision,
      previousMatchId,
      activeMatchId: this.activeMatchId,
      selectedMatch: top,
      discoveredCount: scored.length
    };
  }

  scanOnce() {
    return this.scanNow();
  }

  scan() {
    return this.scanNow();
  }
}

module.exports = {
  AutoRunner,
  AutoRunScheduler: AutoRunner,
  scoreMatchPriority
};
