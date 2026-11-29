const { EntitySportProvider } = require('./providers/entitySport');
const { SportMonksProvider } = require('./providers/sportMonks');
const { RapidApiCricbuzzProvider } = require('./providers/rapidApiCricbuzz');
const { CricketDataProvider } = require('./providers/cricketData');
const { PublicMatchCenterProvider } = require('./providers/publicMatchCenter');
const { CricbuzzWebProvider } = require('./providers/cricbuzzWeb');

const AUTO_ORDER = ['entitysport', 'sportmonks', 'rapidapi-cricbuzz', 'cricketdata', 'cricbuzz-web', 'public'];
const VALID_MODES = ['manual', 'simulator', 'api', 'auto', 'live', 'public'];

class HybridCricketFeed {
  constructor(stateManager, options = {}) {
    this.stateManager = stateManager;
    this.env = options.env || process.env;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.nowFn = options.nowFn || (() => Date.now());
    this.circuitBreakerMs = Number(options.circuitBreakerMs ?? 60_000);
    this.simulatorIntervalMs = Number(options.simulatorIntervalMs ?? 6500);

    this.simTimer = null;
    this.apiTimer = null;
    this.pollingActive = false;

    this.pollIntervalMs = Math.max(1000, Number(this.env.CRICKET_POLL_INTERVAL_MS || 1500));
    this.publicPollIntervalMs = Math.max(2000, Number(this.env.PUBLIC_POLL_INTERVAL_MS || 3000));
    this.cricketDataPollIntervalMs = Math.max(5000, Number(this.env.CRICKETDATA_POLL_INTERVAL_MS || 15000));

    this.apiKey = this.env.CRICKETDATA_API_KEY || this.env.CRICKET_API_KEY || '';
    this.matchId = this.env.CRICKET_MATCH_ID || '';
    this.provider = String(this.env.CRICKET_API_PROVIDER || 'auto').toLowerCase();
    this.activeProvider = null;
    this.lastLatencyMs = null;
    this.fallbackReason = null;
    this.lastApiStatus = 'idle';

    this.providers = options.providers || {
      entitysport: new EntitySportProvider({ env: this.env, fetchImpl: this.fetchImpl }),
      sportmonks: new SportMonksProvider({ env: this.env, fetchImpl: this.fetchImpl }),
      'rapidapi-cricbuzz': new RapidApiCricbuzzProvider({ env: this.env, fetchImpl: this.fetchImpl }),
      cricketdata: new CricketDataProvider({ env: this.env, fetchImpl: this.fetchImpl }),
      'cricbuzz-web': new CricbuzzWebProvider({ env: this.env, fetchImpl: this.fetchImpl }),
      public: new PublicMatchCenterProvider({ env: this.env, fetchImpl: this.fetchImpl })
    };

    this.providerHealth = {};
    for (const name of Object.keys(this.providers)) {
      this.providerHealth[name] = {
        disabledAuth: false,
        circuitOpenUntil: 0,
        consecutiveFailures: 0,
        lastError: null,
        lastLatencyMs: null,
        lastSuccessAt: null
      };
    }
  }

  _getConfiguredProviderNames() {
    return AUTO_ORDER.filter((name) => this.providers[name]?.isConfigured?.());
  }

  _isProviderAvailable(name) {
    const p = this.providers[name];
    const h = this.providerHealth[name];
    if (!p || !h) return false;
    if (!p.isConfigured()) return false;
    if (h.disabledAuth) return false;
    if (h.circuitOpenUntil && this.nowFn() < h.circuitOpenUntil) return false;
    return true;
  }

  getCandidateProviders() {
    const mode = this.stateManager?.uiState?.feedMode;
    if (mode === 'public') {
      return this._isProviderAvailable('public') ? ['public'] : [];
    }

    const order = [];
    if (
      this.provider &&
      this.provider !== 'auto' &&
      this.provider !== 'none' &&
      this.provider !== 'simulator' &&
      this.provider !== 'manual' &&
      this.providers[this.provider]
    ) {
      order.push(this.provider);
    }
    for (const name of AUTO_ORDER) {
      if (!order.includes(name)) order.push(name);
    }
    return order.filter((name) => this._isProviderAvailable(name));
  }

  selectActiveProvider() {
    const candidates = this.getCandidateProviders();
    return candidates.length > 0 ? candidates[0] : null;
  }

  _effectivePollIntervalMs(providerName) {
    if (providerName === 'public') return this.publicPollIntervalMs;
    if (providerName === 'cricketdata') return this.cricketDataPollIntervalMs;
    return this.pollIntervalMs;
  }

  _recordProviderSuccess(name, latencyMs) {
    const h = this.providerHealth[name];
    if (!h) return;
    h.consecutiveFailures = 0;
    h.circuitOpenUntil = 0;
    h.lastError = null;
    h.lastLatencyMs = typeof latencyMs === 'number' ? latencyMs : 0;
    h.lastSuccessAt = new Date(this.nowFn()).toISOString();
    this.activeProvider = name;
    this.lastLatencyMs = h.lastLatencyMs;
    this.fallbackReason = null;
  }

  _recordProviderFailure(name, err) {
    const h = this.providerHealth[name];
    if (!h) return;
    h.consecutiveFailures += 1;
    h.lastError = err?.message || String(err);
    const code = err?.code || '';
    const httpStatus = err?.httpStatus || null;

    if (code === 'AUTH_FAILED' || ((httpStatus === 401 || httpStatus === 403) && name !== 'public')) {
      h.disabledAuth = true;
    } else {
      h.circuitOpenUntil = this.nowFn() + this.circuitBreakerMs;
    }
  }

  _syncProviderMeta(overrides = {}) {
    if (typeof this.stateManager?.setProviderMeta !== 'function') return;
    const uiMode = this.stateManager.uiState?.feedMode || 'manual';
    const metaMode = uiMode === 'api' || uiMode === 'auto' ? 'live' : uiMode;
    this.stateManager.setProviderMeta({
      activeProvider: this.activeProvider || (uiMode === 'simulator' ? 'simulator' : 'preset'),
      latencyMs: this.lastLatencyMs ?? 0,
      lastUpdatedAt: new Date(this.nowFn()).toISOString(),
      fallbackReason: this.fallbackReason,
      mode: metaMode,
      ...overrides
    });
  }

  getStatus() {
    const now = this.nowFn();
    const healthSummary = {};
    for (const [name, h] of Object.entries(this.providerHealth)) {
      healthSummary[name] = {
        configured: Boolean(this.providers[name]?.isConfigured?.()),
        disabledAuth: h.disabledAuth,
        circuitOpen: Boolean(h.circuitOpenUntil && now < h.circuitOpenUntil),
        consecutiveFailures: h.consecutiveFailures,
        lastError: h.lastError,
        lastLatencyMs: h.lastLatencyMs,
        lastSuccessAt: h.lastSuccessAt
      };
    }

    const configuredProviders = this._getConfiguredProviderNames();
    const hasPaidKey = configuredProviders.some((p) => p !== 'public');
    return {
      mode: this.stateManager?.uiState?.feedMode || 'manual',
      provider: this.provider,
      activeProvider: this.activeProvider || this.selectActiveProvider() || 'simulator',
      hasApiKey: Boolean(this.apiKey || hasPaidKey),
      matchId: this.matchId,
      lastApiStatus: this.lastApiStatus,
      latencyMs: this.lastLatencyMs,
      fallbackReason: this.fallbackReason,
      pollIntervalMs: this._effectivePollIntervalMs(this.activeProvider || this.selectActiveProvider()),
      simulatorRunning: Boolean(this.simTimer),
      apiPollerRunning: Boolean(this.pollingActive || this.apiTimer),
      configuredProviders,
      providerHealth: healthSummary
    };
  }

  configureApi(cfg = {}) {
    const {
      provider,
      apiKey,
      matchId,
      pollIntervalMs,
      publicPollIntervalMs,
      entitySportToken,
      entitySportAccessKey,
      entitySportSecretKey,
      sportMonksToken,
      rapidApiKey,
      rapidApiHost,
      cricketDataKey
    } = cfg || {};

    if (provider) this.provider = String(provider).toLowerCase();
    if (apiKey !== undefined) {
      this.apiKey = apiKey;
      // Route generic apiKey to the selected provider or cricketdata
      if (this.provider === 'entitysport') {
        this.providers.entitysport?.configure({ token: apiKey });
        this.providerHealth.entitysport.disabledAuth = false;
        this.providerHealth.entitysport.circuitOpenUntil = 0;
      } else if (this.provider === 'sportmonks') {
        this.providers.sportmonks?.configure({ apiToken: apiKey });
        this.providerHealth.sportmonks.disabledAuth = false;
        this.providerHealth.sportmonks.circuitOpenUntil = 0;
      } else if (this.provider === 'rapidapi-cricbuzz') {
        this.providers['rapidapi-cricbuzz']?.configure({ apiKey });
        this.providerHealth['rapidapi-cricbuzz'].disabledAuth = false;
        this.providerHealth['rapidapi-cricbuzz'].circuitOpenUntil = 0;
      } else {
        this.providers.cricketdata?.configure({ apiKey });
        this.providerHealth.cricketdata.disabledAuth = false;
        this.providerHealth.cricketdata.circuitOpenUntil = 0;
      }
    }

    if (entitySportToken !== undefined || entitySportAccessKey !== undefined || entitySportSecretKey !== undefined) {
      this.providers.entitysport?.configure({
        token: entitySportToken,
        accessKey: entitySportAccessKey,
        secretKey: entitySportSecretKey
      });
      this.providerHealth.entitysport.disabledAuth = false;
      this.providerHealth.entitysport.circuitOpenUntil = 0;
    }
    if (sportMonksToken !== undefined) {
      this.providers.sportmonks?.configure({ apiToken: sportMonksToken });
      this.providerHealth.sportmonks.disabledAuth = false;
      this.providerHealth.sportmonks.circuitOpenUntil = 0;
    }
    if (rapidApiKey !== undefined || rapidApiHost !== undefined) {
      this.providers['rapidapi-cricbuzz']?.configure({ apiKey: rapidApiKey, host: rapidApiHost });
      this.providerHealth['rapidapi-cricbuzz'].disabledAuth = false;
      this.providerHealth['rapidapi-cricbuzz'].circuitOpenUntil = 0;
    }
    if (cricketDataKey !== undefined) {
      this.apiKey = cricketDataKey;
      this.providers.cricketdata?.configure({ apiKey: cricketDataKey });
      this.providerHealth.cricketdata.disabledAuth = false;
      this.providerHealth.cricketdata.circuitOpenUntil = 0;
    }

    if (matchId !== undefined) this.matchId = String(matchId);
    if (pollIntervalMs !== undefined && Number(pollIntervalMs) > 0) {
      this.pollIntervalMs = Math.max(1000, Number(pollIntervalMs));
    }
    if (publicPollIntervalMs !== undefined && Number(publicPollIntervalMs) > 0) {
      this.publicPollIntervalMs = Math.max(2000, Number(publicPollIntervalMs));
    }

    const currentMode = this.stateManager?.uiState?.feedMode;
    if (['api', 'auto', 'live', 'public'].includes(currentMode)) {
      this.startApiPoller();
    }
    return this.getStatus();
  }

  configure(cfg = {}) {
    return this.configureApi(cfg);
  }

  setMatch(matchId, _meta = {}) {
    this.matchId = matchId ? String(matchId) : '';
    if (this.pollingActive) {
      this.pollOnce().catch(() => {});
    }
    return this.getStatus();
  }

  setMode(mode) {
    if (!VALID_MODES.includes(mode)) {
      throw new Error(`Invalid feed mode: ${mode}`);
    }
    this.stopAll();
    this.stateManager.setFeedMode(mode);
    if (mode === 'simulator') {
      this.activeProvider = 'simulator';
      this.startSimulator();
      this._syncProviderMeta({ activeProvider: 'simulator', mode: 'simulator' });
    } else if (mode === 'api' || mode === 'auto' || mode === 'live' || mode === 'public') {
      this.startApiPoller();
    } else {
      this.activeProvider = 'manual';
      this._syncProviderMeta({ activeProvider: 'manual', mode: 'manual' });
    }
    return this.getStatus();
  }

  start() {
    const mode = this.stateManager?.uiState?.feedMode || 'manual';
    if (mode === 'simulator') {
      this.startSimulator();
    } else if (['api', 'auto', 'live', 'public'].includes(mode)) {
      this.startApiPoller();
    }
    return this.getStatus();
  }

  stop() {
    this.stopAll();
  }

  stopAll() {
    this.pollingActive = false;
    if (this.simTimer) {
      clearInterval(this.simTimer);
      this.simTimer = null;
    }
    if (this.apiTimer) {
      clearTimeout(this.apiTimer);
      this.apiTimer = null;
    }
  }

  startSimulator() {
    this.stopAll();
    const outcomes = [
      { runs: 0, weight: 32 },
      { runs: 1, weight: 34 },
      { runs: 2, weight: 10 },
      { runs: 3, weight: 2 },
      { runs: 4, weight: 11 },
      { runs: 6, weight: 4 },
      { runs: 0, isWicket: true, weight: 3 },
      { runs: 0, extra: 'WD', weight: 3 },
      { runs: 1, extra: 'NB', weight: 1 }
    ];
    const totalWeight = outcomes.reduce((s, o) => s + o.weight, 0);

    const pickOutcome = () => {
      let r = Math.random() * totalWeight;
      for (const o of outcomes) {
        r -= o.weight;
        if (r <= 0) return o;
      }
      return outcomes[0];
    };

    this.simTimer = setInterval(() => {
      const outcome = pickOutcome();
      this.stateManager.recordBall(outcome, { source: 'simulator' });
      if (Math.random() > 0.3) {
        this.stateManager.votePoll(Math.random() > 0.42 ? 'A' : 'B', Math.floor(Math.random() * 6) + 1);
      }
    }, this.simulatorIntervalMs);
    if (typeof this.simTimer.unref === 'function') this.simTimer.unref();
  }

  startApiPoller() {
    this.stopAll();
    this.pollingActive = true;
    const tick = async () => {
      if (!this.pollingActive) return;
      await this.pollOnce();
      if (!this.pollingActive) return;
      const delay = this._effectivePollIntervalMs(this.activeProvider || this.selectActiveProvider());
      this.apiTimer = setTimeout(tick, delay);
      if (typeof this.apiTimer.unref === 'function') this.apiTimer.unref();
    };
    tick().catch(() => {});
  }

  async discoverLiveMatches() {
    const candidates = this.getCandidateProviders();
    for (const name of candidates) {
      const provider = this.providers[name];
      try {
        const start = this.nowFn();
        const matches = await provider.discoverLiveMatches();
        const latencyMs = Math.max(0, this.nowFn() - start);
        this._recordProviderSuccess(name, latencyMs);
        if (Array.isArray(matches) && matches.length > 0) {
          return matches;
        }
      } catch (err) {
        this._recordProviderFailure(name, err);
      }
    }
    return [];
  }

  async pollOnce() {
    const candidates = this.getCandidateProviders();
    const errors = [];

    for (const name of candidates) {
      const provider = this.providers[name];
      try {
        let targetMatchId = this.matchId;
        if (!targetMatchId) {
          const discovered = await provider.discoverLiveMatches();
          const live = discovered.find((m) => m.status === 'live') || discovered[0];
          if (!live) {
            errors.push(`${name}:no_live_matches`);
            continue;
          }
          targetMatchId = live.id;
          this.matchId = String(live.id);
        }

        const patch = await provider.fetchMatchState(targetMatchId);
        const latencyMs = typeof patch?.latencyMs === 'number' ? patch.latencyMs : 0;
        this._recordProviderSuccess(name, latencyMs);

        if (this.simTimer) { clearInterval(this.simTimer); this.simTimer = null; } // live data is authoritative: never mix with the simulator
        const syncResult = this.stateManager.applyExternalScoreSync(patch);
        this.lastApiStatus = syncResult?.applied
          ? `synced_${name}_${new Date(this.nowFn()).toISOString()}`
          : `held_${syncResult?.reason || 'skipped'}`;

        this._syncProviderMeta({
          activeProvider: name,
          latencyMs,
          fallbackReason: null,
          mode: name === 'public' ? 'public' : 'live'
        });

        return { ok: true, provider: name, patch, syncResult };
      } catch (err) {
        this._recordProviderFailure(name, err);
        errors.push(`${name}:${err?.code || err?.message || 'error'}`);
      }
    }

    // All providers failed: keep the last real data on air, never fabricate balls. Polling keeps retrying.
    this.fallbackReason = errors.length > 0 ? errors.join('; ') : 'no_configured_providers';
    this.lastApiStatus = `reconnecting:${this.fallbackReason}`;
    this._syncProviderMeta({ activeProvider: 'offline', fallbackReason: this.fallbackReason, mode: 'live' });
    return { ok: false, fallback: 'hold_last', fallbackReason: this.fallbackReason };
  }
}

module.exports = {
  HybridCricketFeed,
  CricketFeed: HybridCricketFeed,
  AUTO_ORDER
};
