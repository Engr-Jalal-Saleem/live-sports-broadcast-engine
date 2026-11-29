class HybridCricketFeed {
  constructor(stateManager) {
    this.stateManager = stateManager;
    this.simTimer = null;
    this.apiTimer = null;
    this.pollIntervalMs = Number(process.env.CRICKET_POLL_INTERVAL_MS || 15000);
    this.apiKey = process.env.CRICKET_API_KEY || '';
    this.matchId = process.env.CRICKET_MATCH_ID || '';
    this.provider = process.env.CRICKET_API_PROVIDER || 'none';
    this.lastApiStatus = 'idle';
  }

  getStatus() {
    return {
      mode: this.stateManager.uiState.feedMode,
      provider: this.provider,
      hasApiKey: Boolean(this.apiKey),
      matchId: this.matchId,
      lastApiStatus: this.lastApiStatus,
      simulatorRunning: Boolean(this.simTimer),
      apiPollerRunning: Boolean(this.apiTimer)
    };
  }

  configureApi({ provider, apiKey, matchId, pollIntervalMs }) {
    if (provider) this.provider = provider;
    if (apiKey !== undefined) this.apiKey = apiKey;
    if (matchId !== undefined) this.matchId = matchId;
    if (pollIntervalMs) this.pollIntervalMs = Math.max(5000, Number(pollIntervalMs));
    if (this.stateManager.uiState.feedMode === 'api') {
      this.startApiPoller();
    }
    return this.getStatus();
  }

  setMode(mode) {
    this.stopAll();
    this.stateManager.setFeedMode(mode);
    if (mode === 'simulator') {
      this.startSimulator();
    } else if (mode === 'api') {
      this.startApiPoller();
    }
    return this.getStatus();
  }

  stopAll() {
    if (this.simTimer) {
      clearInterval(this.simTimer);
      this.simTimer = null;
    }
    if (this.apiTimer) {
      clearInterval(this.apiTimer);
      this.apiTimer = null;
    }
  }

  startSimulator() {
    this.stopAll();
    // Weighted realistic ODI/T20 ball distribution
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
      this.stateManager.recordBall(outcome);
      // Simulate organic live chat poll votes every ball
      if (Math.random() > 0.3) {
        this.stateManager.votePoll(Math.random() > 0.42 ? 'A' : 'B', Math.floor(Math.random() * 6) + 1);
      }
    }, 6500);
  }

  startApiPoller() {
    this.stopAll();
    if (!this.apiKey || !this.matchId) {
      this.lastApiStatus = 'missing_credentials_fallback_manual';
      return;
    }
    this.pollOnce();
    this.apiTimer = setInterval(() => this.pollOnce(), this.pollIntervalMs);
  }

  async pollOnce() {
    if (!this.apiKey || !this.matchId) return;
    try {
      let url = '';
      if (this.provider === 'cricketdata') {
        url = `https://api.cricapi.com/v1/match_info?apikey=${encodeURIComponent(this.apiKey)}&id=${encodeURIComponent(this.matchId)}`;
      } else {
        this.lastApiStatus = `unsupported_provider:${this.provider}`;
        return;
      }

      const res = await fetch(url);
      if (!res.ok) {
        this.lastApiStatus = `http_${res.status}`;
        return;
      }
      const json = await res.json();
      if (json && json.data && Array.isArray(json.data.score) && json.data.score.length > 0) {
        const latest = json.data.score[json.data.score.length - 1];
        const oversRaw = Number(latest.o || 0);
        const wholeOvers = Math.floor(oversRaw);
        const ballsInOver = Math.round((oversRaw - wholeOvers) * 10);
        this.stateManager.applyExternalScoreSync({
          runs: Number(latest.r || 0),
          wickets: Number(latest.w || 0),
          overs: wholeOvers,
          ballsInOver: Math.min(5, Math.max(0, ballsInOver)),
          status: json.data.status || this.stateManager.state.status
        });
        this.lastApiStatus = `synced_${new Date().toISOString()}`;
      } else {
        this.lastApiStatus = 'no_score_payload';
      }
    } catch (err) {
      this.lastApiStatus = `error:${err.message}`;
    }
  }
}

module.exports = { HybridCricketFeed };
