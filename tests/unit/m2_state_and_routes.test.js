const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('http');

const { MatchStateManager } = require('../../server/state');
const { HybridCricketFeed } = require('../../server/feeds/cricketFeed');
const { AutoRunner } = require('../../server/scheduler/autoRunner');
const { YouTubeChatPoller } = require('../../server/chat/youtubeChatPoller');
const { createDataAndSchedulerRouter } = require('../../server/routes/dataAndScheduler');

describe('MatchStateManager (server/state.js)', () => {
  it('loads v1.0 preset with null commentaryEngine and preserves EventEmitter.prototype.listeners', () => {
    const sm = new MatchStateManager();
    const snap = sm.getSnapshot();

    assert.equal(snap.match.id, 'pak-a-vs-sl-a-rising-stars-final');
    assert.equal(snap.match.teams.batting.code, 'PAK-A');
    assert.equal(snap.match.teams.batting.runs, 144);
    assert.equal(snap.match.batters[0].headshotUrl, null);
    assert.equal(snap.match.bowler.headshotUrl, null);
    assert.ok(snap.providerMeta);
    assert.ok(snap.schedulerMeta);
    assert.ok(snap.chatPollMeta);
    assert.equal(snap.lastBallEvent, null);
    assert.equal(typeof sm.listeners, 'function');

    let subCount = 0;
    let onCount = 0;
    const unsub = sm.subscribe(() => { subCount += 1; });
    sm.on('state', () => { onCount += 1; });
    assert.equal(sm.listeners('state').length, 2);

    sm.setStage('analytics');
    assert.equal(subCount, 1);
    assert.equal(onCount, 1);

    unsub();
    sm.setStage('pitch');
    assert.equal(subCount, 1);
    assert.equal(onCount, 2);
  });

  it('emits ball & state events and accurately tracks isFinalOver across all 6 balls of final over', () => {
    const sm = new MatchStateManager();
    sm.switchMatch({
      id: 't20-final-over-test',
      format: 'T20',
      maxOvers: 20,
      teams: {
        batting: { code: 'PAK', name: 'Pakistan', runs: 165, wickets: 4, overs: 18, ballsInOver: 5 },
        bowling: { code: 'IND', name: 'India' }
      }
    });

    const ballEvents = [];
    sm.on('ball', (ev) => ballEvents.push(ev));

    // Ball 18.6 -> transitions to 19.0 (NOT final over)
    sm.recordBall({ runs: 1 });
    assert.equal(ballEvents[0].isFinalOver, false);
    assert.equal(sm.state.teams.batting.overs, 19);
    assert.equal(sm.state.teams.batting.ballsInOver, 0);

    // Balls 19.1 through 19.6 -> ALL 6 deliveries must have isFinalOver === true
    for (let i = 0; i < 6; i += 1) {
      const res = sm.recordBall({ runs: i === 5 ? 6 : 1 });
      assert.equal(res.lastBallEvent.isFinalOver, true, `Delivery ${i + 1} of final over must have isFinalOver=true`);
    }
    assert.equal(sm.state.teams.batting.overs, 20);
    assert.equal(sm.state.teams.batting.ballsInOver, 0);
    assert.equal(sm.lastBallEvent.isSix, true);
    assert.equal(sm.lastBallEvent.isFinalOver, true);
  });

  it('enforces 0ms manual override hold and manualLock over external score sync', () => {
    const sm = new MatchStateManager(null, { manualOverrideHoldMs: 30_000 });
    const startRuns = sm.state.teams.batting.runs; // 144 at 32.2

    // Operator presses '6' -> 150 at 32.3
    sm.recordBall({ runs: 6 }, { source: 'manual' });
    assert.equal(sm.state.teams.batting.runs, startRuns + 6);
    assert.equal(sm.state.teams.batting.ballsInOver, 3);

    // Stale external sync (same ball count 32.3, lower runs) -> blocked by hold
    const staleRes = sm.applyExternalScoreSync({ runs: 145, wickets: 3, overs: 32, ballsInOver: 3 });
    assert.equal(staleRes.applied, false);
    assert.equal(staleRes.reason, 'manual_override_hold');
    assert.equal(sm.state.teams.batting.runs, startRuns + 6);

    // Newer external sync (strictly higher legal balls 32.4) -> overtakes hold
    const freshRes = sm.applyExternalScoreSync({
      runs: 154,
      wickets: 3,
      overs: 32,
      ballsInOver: 4,
      batters: [{ id: 'bat-1', name: 'Abdul Samad', runs: 43, balls: 43, headshotUrl: 'https://img.test/samad.jpg' }],
      bowler: { id: 'bowl-1', name: 'Nipun Dhananjaya', headshotUrl: 'https://img.test/nipun.jpg' }
    });
    assert.equal(freshRes.applied, true);
    assert.equal(freshRes.ballDetected, true);
    assert.equal(freshRes.lastBallEvent.isFour, true);
    assert.equal(sm.state.batters[0].headshotUrl, 'https://img.test/samad.jpg');
    assert.equal(sm.state.bowler.headshotUrl, 'https://img.test/nipun.jpg');

    // Manual lock blocks even higher ball counts
    sm.setManualLock(true);
    const lockedRes = sm.applyExternalScoreSync({ runs: 160, wickets: 3, overs: 33, ballsInOver: 0 });
    assert.equal(lockedRes.applied, false);
    assert.equal(lockedRes.reason, 'manual_locked');
  });

  it('deduplicates per-voter poll votes, supports vote switching, preserves legacy numeric counts, and resets cleanly', () => {
    const sm = new MatchStateManager();
    sm.resetPoll('Who wins?', 'PAK (1)', 'IND (2)');

    const voteEvents = [];
    sm.on('pollVote', (ev) => voteEvents.push(ev));

    const r1 = sm.votePoll('1', 'UC_USER_1');
    assert.equal(r1.accepted, true);
    assert.equal(sm.state.poll.optionA.votes, 1);

    // Duplicate vote from same user ignored
    const r2 = sm.votePoll('1', 'UC_USER_1');
    assert.equal(r2.accepted, false);
    assert.equal(r2.deduplicated, true);
    assert.equal(sm.state.poll.optionA.votes, 1);

    // Switching vote from 1 -> 2 decrements A and increments B
    const r3 = sm.votePoll('2', 'UC_USER_1');
    assert.equal(r3.accepted, true);
    assert.equal(r3.changed, true);
    assert.equal(sm.state.poll.optionA.votes, 0);
    assert.equal(sm.state.poll.optionB.votes, 1);
    assert.equal(sm.getPollUniqueVoterCount(), 1);

    // Legacy v1.0 numeric count boost
    const r4 = sm.votePoll('A', 25);
    assert.equal(r4.accepted, true);
    assert.equal(sm.state.poll.optionA.votes, 25);

    // Reset clears votes and voter map
    sm.resetPoll();
    assert.equal(sm.state.poll.optionA.votes, 0);
    assert.equal(sm.state.poll.optionB.votes, 0);
    assert.equal(sm.getPollUniqueVoterCount(), 0);
    const r5 = sm.votePoll('1', 'UC_USER_1');
    assert.equal(r5.accepted, true);
    assert.equal(voteEvents.length, 4);
  });

  it('switches matches cleanly and emits matchSwitch', () => {
    const sm = new MatchStateManager();
    let switchedPayload = null;
    sm.on('matchSwitch', (p) => { switchedPayload = p; });

    sm.switchMatch({
      id: 'pak-vs-ind-ct-final',
      format: 'ODI',
      tournament: 'ICC CHAMPIONS TROPHY',
      teams: { batting: { code: 'PAK', name: 'Pakistan' }, bowling: { code: 'IND', name: 'India' } }
    }, { priority: 220 });

    assert.ok(switchedPayload);
    assert.equal(switchedPayload.previousMatchId, 'pak-a-vs-sl-a-rising-stars-final');
    assert.equal(sm.state.id, 'pak-vs-ind-ct-final');
    assert.equal(sm.schedulerMeta.activeMatchId, 'pak-vs-ind-ct-final');
    assert.equal(sm.schedulerMeta.activeMatchPriority, 220);
  });
});

describe('Express Router (server/routes/dataAndScheduler.js)', () => {
  async function startTestServer(deps) {
    const app = express();
    app.use(express.json());
    app.use(createDataAndSchedulerRouter(deps));
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    return {
      baseUrl: `http://127.0.0.1:${port}`,
      close: () => new Promise((resolve) => server.close(resolve))
    };
  }

  it('serves all 10 M2 endpoints, validates inputs, and redacts secrets', async (t) => {
    const sm = new MatchStateManager();
    sm.resetPoll('Winner?', 'PAK (1)', 'IND (2)');
    const feed = new HybridCricketFeed(sm, {
      env: {},
      fetchImpl: async () => ({ ok: false, status: 403, text: async () => 'blocked' })
    });
    const autoRunner = new AutoRunner({ stateManager: sm, feed, env: { AUTO_RUN_ENABLED: 'true' } });
    const chatPoller = new YouTubeChatPoller({ stateManager: sm, env: {} });

    const srv = await startTestServer({ stateManager: sm, feed, autoRunner, chatPoller });
    t.after(async () => {
      feed.stopAll();
      autoRunner.stop();
      chatPoller.stop();
      await srv.close();
    });

    // 1. GET /api/feed/status
    let res = await fetch(`${srv.baseUrl}/api/feed/status`);
    assert.equal(res.status, 200);
    let body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(body.feed);

    // 2. POST /api/feed/mode (invalid -> 400, valid -> 200)
    res = await fetch(`${srv.baseUrl}/api/feed/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'bogus_mode' })
    });
    assert.equal(res.status, 400);

    res = await fetch(`${srv.baseUrl}/api/feed/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'manual' })
    });
    assert.equal(res.status, 200);

    // 3. POST /api/feed/configure (must not echo secret key)
    res = await fetch(`${srv.baseUrl}/api/feed/configure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'sportmonks', sportMonksToken: 'SUPER_SECRET_SM_TOKEN_123' })
    });
    assert.equal(res.status, 200);
    const cfgText = await res.text();
    assert.ok(!cfgText.includes('SUPER_SECRET_SM_TOKEN_123'), 'Response must never leak API tokens');

    // 4. GET /api/scheduler/status
    res = await fetch(`${srv.baseUrl}/api/scheduler/status`);
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.scheduler.enabled, true);

    // 5. POST /api/scheduler/toggle
    res = await fetch(`${srv.baseUrl}/api/scheduler/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.enabled, false);

    // 6. POST /api/scheduler/lock
    res = await fetch(`${srv.baseUrl}/api/scheduler/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locked: true })
    });
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.locked, true);
    assert.equal(sm.providerMeta.manualLocked, true);

    // 7. POST /api/scheduler/scan
    res = await fetch(`${srv.baseUrl}/api/scheduler/scan`, { method: 'POST' });
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.result.reason, 'manual_lock');

    // 8. GET /api/chat/status
    res = await fetch(`${srv.baseUrl}/api/chat/status`);
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.chat.status, 'standby');

    // 9. POST /api/chat/configure (must not echo apiKey)
    res = await fetch(`${srv.baseUrl}/api/chat/configure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: 'YT_SECRET_KEY_XYZ', videoId: 'vid123', enabled: false })
    });
    assert.equal(res.status, 200);
    const chatCfgText = await res.text();
    assert.ok(!chatCfgText.includes('YT_SECRET_KEY_XYZ'), 'Chat configure must never leak YouTube API key');

    // 10. POST /api/chat/simulate-vote (valid & invalid)
    res = await fetch(`${srv.baseUrl}/api/chat/simulate-vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '12', voterId: 'UC_BAD' })
    });
    assert.equal(res.status, 400);

    res = await fetch(`${srv.baseUrl}/api/chat/simulate-vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '1', voterId: 'UC_GOOD' })
    });
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.result.accepted, true);
    assert.equal(body.poll.optionA.votes, 1);
  });

  it('returns 503 when optional dependencies are not wired', async (t) => {
    const srv = await startTestServer({});
    t.after(() => srv.close());

    const r1 = await fetch(`${srv.baseUrl}/api/feed/status`);
    assert.equal(r1.status, 503);
    const r2 = await fetch(`${srv.baseUrl}/api/scheduler/status`);
    assert.equal(r2.status, 503);
    const r3 = await fetch(`${srv.baseUrl}/api/chat/status`);
    assert.equal(r3.status, 503);
  });
});
