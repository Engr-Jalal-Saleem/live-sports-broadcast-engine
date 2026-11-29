const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { MatchStateManager } = require('../../server/state');
const { HybridCricketFeed, CricketFeed } = require('../../server/feeds/cricketFeed');
const { ProviderError } = require('../../server/feeds/providers/httpHelper');

function makeStubProvider(name, { configured = true, matchStateFn, discoverFn } = {}) {
  return {
    name,
    isConfigured: () => configured,
    configure: () => {},
    discoverLiveMatches: discoverFn || (async () => [{ id: `${name}-m1`, status: 'live', title: 'PAK vs IND', teams: [] }]),
    fetchMatchState: matchStateFn || (async (matchId) => ({
      matchId,
      provider: name,
      source: name,
      latencyMs: 42,
      runs: 150,
      wickets: 3,
      overs: 32,
      ballsInOver: 3,
      status: 'LIVE'
    }))
  };
}

describe('HybridCricketFeed (server/feeds/cricketFeed.js)', () => {
  it('exports CricketFeed alias and cascades in exact AUTO_ORDER', async (t) => {
    assert.equal(CricketFeed, HybridCricketFeed);
    const sm = new MatchStateManager();
    const feed = new HybridCricketFeed(sm, {
      env: { CRICKET_API_PROVIDER: 'auto', CRICKET_MATCH_ID: 'm-1' },
      providers: {
        entitysport: makeStubProvider('entitysport', { configured: false }),
        sportmonks: makeStubProvider('sportmonks', { configured: true }),
        'rapidapi-cricbuzz': makeStubProvider('rapidapi-cricbuzz', { configured: true }),
        cricketdata: makeStubProvider('cricketdata', { configured: true }),
        public: makeStubProvider('public', { configured: true })
      }
    });
    t.after(() => feed.stopAll());

    const res = await feed.pollOnce();
    assert.equal(res.ok, true);
    assert.equal(res.provider, 'sportmonks');
    assert.equal(sm.providerMeta.activeProvider, 'sportmonks');
    assert.equal(sm.providerMeta.latencyMs, 42);
  });

  it('opens 60s circuit breaker on HTTP 429 and re-enables provider after cooldown', async (t) => {
    let now = 1_000_000;
    let entityShouldFail = true;
    const sm = new MatchStateManager();

    const feed = new HybridCricketFeed(sm, {
      env: { CRICKET_API_PROVIDER: 'auto', CRICKET_MATCH_ID: 'm-1' },
      nowFn: () => now,
      circuitBreakerMs: 60_000,
      providers: {
        entitysport: makeStubProvider('entitysport', {
          matchStateFn: async (id) => {
            if (entityShouldFail) {
              throw new ProviderError({ provider: 'entitysport', code: 'RATE_LIMITED', httpStatus: 429, retryable: true, message: '429' });
            }
            return { matchId: id, provider: 'entitysport', latencyMs: 18, runs: 156, wickets: 3, overs: 32, ballsInOver: 4 };
          }
        }),
        sportmonks: makeStubProvider('sportmonks'),
        'rapidapi-cricbuzz': makeStubProvider('rapidapi-cricbuzz', { configured: false }),
        cricketdata: makeStubProvider('cricketdata', { configured: false }),
        public: makeStubProvider('public')
      }
    });
    t.after(() => feed.stopAll());

    // First poll: entitysport 429 -> seamlessly promotes sportmonks
    const r1 = await feed.pollOnce();
    assert.equal(r1.ok, true);
    assert.equal(r1.provider, 'sportmonks');
    assert.equal(feed.getStatus().providerHealth.entitysport.circuitOpen, true);

    // 30s later: entitysport still in cooldown
    now += 30_000;
    entityShouldFail = false;
    const r2 = await feed.pollOnce();
    assert.equal(r2.provider, 'sportmonks');

    // 61s after failure: entitysport circuit closes and resumes primary role
    now += 31_000;
    const r3 = await feed.pollOnce();
    assert.equal(r3.ok, true);
    assert.equal(r3.provider, 'entitysport');
    assert.equal(feed.getStatus().providerHealth.entitysport.circuitOpen, false);
  });

  it('permanently disables provider on HTTP 401 auth failure and promotes next tier', async (t) => {
    const sm = new MatchStateManager();
    const feed = new HybridCricketFeed(sm, {
      env: { CRICKET_API_PROVIDER: 'auto', CRICKET_MATCH_ID: 'm-1' },
      providers: {
        entitysport: makeStubProvider('entitysport', {
          matchStateFn: async () => {
            throw new ProviderError({ provider: 'entitysport', code: 'AUTH_FAILED', httpStatus: 401, retryable: false, message: '401' });
          }
        }),
        sportmonks: makeStubProvider('sportmonks'),
        'rapidapi-cricbuzz': makeStubProvider('rapidapi-cricbuzz', { configured: false }),
        cricketdata: makeStubProvider('cricketdata', { configured: false }),
        public: makeStubProvider('public')
      }
    });
    t.after(() => feed.stopAll());

    const r1 = await feed.pollOnce();
    assert.equal(r1.provider, 'sportmonks');
    assert.equal(feed.getStatus().providerHealth.entitysport.disabledAuth, true);
  });

  it('falls back gracefully to simulator/preset when all keys are blank and public fails', async (t) => {
    const sm = new MatchStateManager();
    const feed = new HybridCricketFeed(sm, {
      env: { CRICKET_API_PROVIDER: 'auto', CRICKET_MATCH_ID: 'm-1' },
      providers: {
        entitysport: makeStubProvider('entitysport', { configured: false }),
        sportmonks: makeStubProvider('sportmonks', { configured: false }),
        'rapidapi-cricbuzz': makeStubProvider('rapidapi-cricbuzz', { configured: false }),
        cricketdata: makeStubProvider('cricketdata', { configured: false }),
        public: makeStubProvider('public', {
          matchStateFn: async () => {
            throw new ProviderError({ provider: 'public', code: 'CDN_BLOCKED', httpStatus: 403, retryable: true, message: '403' });
          }
        })
      }
    });
    t.after(() => feed.stopAll());

    const r = await feed.pollOnce();
    assert.equal(r.ok, false);
    assert.equal(r.fallback, 'simulator');
    assert.ok(sm.providerMeta.fallbackReason.includes('public:CDN_BLOCKED'));
    assert.equal(sm.providerMeta.activeProvider, 'simulator');
  });

  it('respects 0ms manual override precedence over stale API poll', async (t) => {
    const sm = new MatchStateManager(null, { manualOverrideHoldMs: 30_000 });
    const feed = new HybridCricketFeed(sm, {
      env: { CRICKET_API_PROVIDER: 'auto', CRICKET_MATCH_ID: 'm-1' },
      providers: {
        entitysport: makeStubProvider('entitysport', {
          matchStateFn: async () => ({
            matchId: 'm-1',
            provider: 'entitysport',
            latencyMs: 25,
            runs: 145,
            wickets: 3,
            overs: 32,
            ballsInOver: 3
          })
        }),
        sportmonks: makeStubProvider('sportmonks', { configured: false }),
        'rapidapi-cricbuzz': makeStubProvider('rapidapi-cricbuzz', { configured: false }),
        cricketdata: makeStubProvider('cricketdata', { configured: false }),
        public: makeStubProvider('public', { configured: false })
      }
    });
    t.after(() => feed.stopAll());

    // Operator hits 6 -> 150 at 32.3
    sm.recordBall({ runs: 6 }, { source: 'manual' });
    assert.equal(sm.state.teams.batting.runs, 150);

    // Stale poll at 32.3 with 145 runs must NOT clobber 150
    const res = await feed.pollOnce();
    assert.equal(res.ok, true);
    assert.equal(res.syncResult.applied, false);
    assert.equal(sm.state.teams.batting.runs, 150);
  });
});
