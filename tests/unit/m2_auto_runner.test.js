const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { MatchStateManager } = require('../../server/state');
const { AutoRunner, scoreMatchPriority } = require('../../server/scheduler/autoRunner');

describe('AutoRunner & Priority Scoring (server/scheduler/autoRunner.js)', () => {
  it('scores live ICC PAK vs IND > PSL > PAK-A > domestic > upcoming', () => {
    const nowMs = Date.parse('2026-11-29T12:00:00Z');
    const iccPakInd = scoreMatchPriority(
      { id: '1', status: 'live', title: 'Pakistan vs India', tournament: 'ICC Champions Trophy Final', teams: [{ code: 'PAK', name: 'Pakistan' }, { code: 'IND', name: 'India' }] },
      undefined,
      { nowMs }
    );
    const pslLive = scoreMatchPriority(
      { id: '2', status: 'live', title: 'Lahore Qalandars vs Karachi Kings', tournament: 'PSL 2026', teams: [{ code: 'LQ', name: 'Lahore' }, { code: 'KK', name: 'Karachi' }] },
      undefined,
      { nowMs }
    );
    const pakALive = scoreMatchPriority(
      { id: '3', status: 'live', title: 'Pakistan A vs Sri Lanka A', tournament: 'Emerging Asia Cup', teams: [{ code: 'PAK-A', name: 'Pakistan A' }, { code: 'SL-A', name: 'Sri Lanka A' }] },
      undefined,
      { nowMs }
    );
    const domesticLive = scoreMatchPriority(
      { id: '4', status: 'live', title: 'County A vs County B', tournament: 'Domestic Cup', teams: [{ code: 'CA', name: 'County A' }, { code: 'CB', name: 'County B' }] },
      undefined,
      { nowMs }
    );
    const upcomingWarmup = scoreMatchPriority(
      { id: '5', status: 'upcoming', startTimeUtc: '2026-11-29T12:15:00Z', title: 'Pakistan vs Sri Lanka', tournament: 'Asia Cup', teams: [{ code: 'PAK', name: 'Pakistan' }, { code: 'SL', name: 'Sri Lanka' }] },
      undefined,
      { nowMs, preTossWarmupMin: 25 }
    );
    const upcomingFar = scoreMatchPriority(
      { id: '6', status: 'upcoming', startTimeUtc: '2026-11-29T16:00:00Z', title: 'Pakistan vs Sri Lanka', tournament: 'Asia Cup', teams: [{ code: 'PAK', name: 'Pakistan' }, { code: 'SL', name: 'Sri Lanka' }] },
      undefined,
      { nowMs, preTossWarmupMin: 25 }
    );

    assert.ok(iccPakInd > pslLive);
    assert.ok(pslLive > domesticLive);
    assert.ok(iccPakInd > pakALive);
    assert.ok(upcomingWarmup > upcomingFar);
  });

  it('prevents flapping via hysteresis margin and switches only on significantly higher priority', async (t) => {
    const sm = new MatchStateManager();
    let matches = [
      { id: 'psl-1', status: 'live', title: 'Lahore vs Karachi', tournament: 'PSL', teams: [{ code: 'LQ', name: 'Lahore' }, { code: 'KK', name: 'Karachi' }] },
      { id: 'psl-2', status: 'live', title: 'Multan vs Peshawar', tournament: 'PSL', teams: [{ code: 'MS', name: 'Multan' }, { code: 'PZ', name: 'Peshawar' }] }
    ];
    let switchedCount = 0;
    const feed = {
      discoverLiveMatches: async () => matches,
      setMatch: () => {}
    };
    const runner = new AutoRunner({
      stateManager: sm,
      feed,
      config: { hysteresisMargin: 15, autoStartStreams: true },
      onMatchSwitch: () => { switchedCount += 1; },
      onEnsureStreamsRunning: () => { throw new Error('callback error must be caught safely'); }
    });
    t.after(() => runner.stop());

    // Initial selection picks psl-1
    const r1 = await runner.scanNow();
    assert.equal(r1.switched, true);
    assert.equal(r1.activeMatchId, 'psl-1');
    assert.equal(switchedCount, 1);

    // Add slightly higher (+5) match -> hysteresis holds psl-1
    matches = [
      ...matches,
      { id: 'ipl-1', status: 'live', title: 'Mumbai vs Chennai', tournament: 'IPL', teams: [{ code: 'MI', name: 'Mumbai' }, { code: 'CSK', name: 'Chennai' }] }
    ];
    const r2 = await runner.scanNow();
    assert.equal(r2.switched, false);
    assert.equal(runner.activeMatchId, 'psl-1');

    // Add ICC PAK vs IND -> beats psl-1 by >15 -> switches cleanly
    matches = [
      ...matches,
      { id: 'icc-pak-ind', status: 'live', title: 'Pakistan vs India', tournament: 'ICC World Cup', teams: [{ code: 'PAK', name: 'Pakistan' }, { code: 'IND', name: 'India' }] }
    ];
    const r3 = await runner.scanNow();
    assert.equal(r3.switched, true);
    assert.equal(r3.activeMatchId, 'icc-pak-ind');
    assert.equal(switchedCount, 2);
  });

  it('respects manualLock and stays on preset when zero live matches exist', async (t) => {
    const sm = new MatchStateManager();
    let matches = [
      { id: 'icc-1', status: 'live', title: 'Pakistan vs India', tournament: 'ICC', teams: [{ code: 'PAK', name: 'Pakistan' }, { code: 'IND', name: 'India' }] }
    ];
    const feed = { discoverLiveMatches: async () => matches, setMatch: () => {} };
    const runner = new AutoRunner({ stateManager: sm, feed });
    t.after(() => runner.stop());

    runner.setManualLock(true);
    const locked = await runner.scanNow();
    assert.equal(locked.switched, false);
    assert.equal(locked.reason, 'manual_lock');
    assert.equal(locked.discoveredCount, 1);

    runner.setManualLock(false);
    matches = [];
    const empty = await runner.scanNow();
    assert.equal(empty.switched, false);
    assert.equal(empty.reason, 'no_live_matches');
    assert.equal(sm.state.id, 'pak-a-vs-sl-a-rising-stars-final');
  });
});
