const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { MatchStateManager } = require('../../server/state');
const { YouTubeChatPoller, parseChatVote } = require('../../server/chat/youtubeChatPoller');

function mockJson(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  };
}

describe('YouTubeChatPoller (server/chat/youtubeChatPoller.js)', () => {
  it('strictly parses 1 and 2 votes and rejects spam/multi-digit numbers', () => {
    assert.equal(parseChatVote('1'), 'A');
    assert.equal(parseChatVote('  2  '), 'B');
    assert.equal(parseChatVote('12'), null);
    assert.equal(parseChatVote('100'), null);
    assert.equal(parseChatVote('11'), null);
    assert.equal(parseChatVote('vote 1'), null);
    assert.equal(parseChatVote(''), null);
    assert.equal(parseChatVote(null), null);
  });

  it('stays in standby when unconfigured and still supports simulateVote', async (t) => {
    let fetchCalled = false;
    const sm = new MatchStateManager();
    sm.resetPoll('Winner?', 'PAK (1)', 'IND (2)');

    const poller = new YouTubeChatPoller({
      stateManager: sm,
      env: {},
      fetchImpl: async () => { fetchCalled = true; return mockJson({}); }
    });
    t.after(() => poller.stop());

    poller.start();
    assert.equal(poller.getStatus().status, 'standby');
    assert.equal(fetchCalled, false);

    const res = poller.simulateVote('1', 'UC_SIM_1');
    assert.equal(res.accepted, true);
    assert.equal(sm.state.poll.optionA.votes, 1);
  });

  it('resolves activeLiveChatId, deduplicates per channelId, switches votes, and enforces minPollMs quota floor', async (t) => {
    const sm = new MatchStateManager();
    sm.resetPoll('Winner?', 'PAK (1)', 'IND (2)');
    const seenUrls = [];

    const fetchImpl = async (url) => {
      seenUrls.push(url);
      if (url.includes('/videos?')) {
        return mockJson({
          items: [{ liveStreamingDetails: { activeLiveChatId: 'CHAT_LIVE_99' } }]
        });
      }
      if (!url.includes('pageToken=')) {
        return mockJson({
          pollingIntervalMillis: 1500, // below minPollMs=5000 -> must clamp to 5000
          nextPageToken: 'PAGE_2',
          items: [
            { id: 'm1', snippet: { displayMessage: '1' }, authorDetails: { channelId: 'UC_A' } },
            { id: 'm2', snippet: { displayMessage: '1' }, authorDetails: { channelId: 'UC_A' } }, // duplicate spam
            { id: 'm3', snippet: { displayMessage: '12' }, authorDetails: { channelId: 'UC_B' } }, // invalid
            { id: 'm4', snippet: { displayMessage: ' 2 ' }, authorDetails: { channelId: 'UC_C' } }
          ]
        });
      }
      return mockJson({
        pollingIntervalMillis: 12000, // above minPollMs=5000 -> honor 12000
        nextPageToken: 'PAGE_3',
        items: [
          { id: 'm5', snippet: { displayMessage: '2' }, authorDetails: { channelId: 'UC_A' } } // UC_A switches 1 -> 2
        ]
      });
    };

    const poller = new YouTubeChatPoller({
      stateManager: sm,
      env: { YOUTUBE_API_KEY: 'yt-key', YOUTUBE_VIDEO_ID: 'vid-99', YOUTUBE_CHAT_MIN_POLL_MS: '5000' },
      fetchImpl
    });
    t.after(() => poller.stop());

    const r1 = await poller.pollOnce();
    assert.equal(r1.stopped, false);
    assert.equal(r1.nextDelayMs, 5000);
    assert.equal(sm.state.poll.optionA.votes, 1);
    assert.equal(sm.state.poll.optionB.votes, 1);
    assert.equal(sm.getPollUniqueVoterCount(), 2);

    const r2 = await poller.pollOnce();
    assert.equal(r2.stopped, false);
    assert.equal(r2.nextDelayMs, 12000);
    assert.ok(seenUrls.some((u) => u.includes('pageToken=PAGE_2')));
    assert.equal(sm.state.poll.optionA.votes, 0);
    assert.equal(sm.state.poll.optionB.votes, 2);
    assert.equal(sm.getPollUniqueVoterCount(), 2);
  });

  it('stops cleanly on offlineAt, liveChatEnded, and quotaExceeded', async (t) => {
    const sm = new MatchStateManager();

    // 1. offlineAt
    const p1 = new YouTubeChatPoller({
      stateManager: sm,
      config: { apiKey: 'k', liveChatId: 'c1' },
      fetchImpl: async () => mockJson({ offlineAt: '2026-11-29T15:00:00Z', items: [] })
    });
    t.after(() => p1.stop());
    const r1 = await p1.pollOnce();
    assert.equal(r1.stopped, true);
    assert.equal(r1.reason, 'offlineAt');
    assert.equal(p1.getStatus().status, 'paused');

    // 2. quotaExceeded
    const p2 = new YouTubeChatPoller({
      stateManager: sm,
      config: { apiKey: 'k', liveChatId: 'c2' },
      fetchImpl: async () => mockJson({ error: { errors: [{ reason: 'quotaExceeded' }] } }, 403)
    });
    t.after(() => p2.stop());
    const r2 = await p2.pollOnce();
    assert.equal(r2.stopped, true);
    assert.equal(r2.reason, 'quotaExceeded');
    assert.equal(p2.getStatus().status, 'paused');

    // 3. liveChatEnded
    const p3 = new YouTubeChatPoller({
      stateManager: sm,
      config: { apiKey: 'k', liveChatId: 'c3' },
      fetchImpl: async () => mockJson({ error: { errors: [{ reason: 'liveChatEnded' }] } }, 403)
    });
    t.after(() => p3.stop());
    const r3 = await p3.pollOnce();
    assert.equal(r3.stopped, true);
    assert.equal(r3.reason, 'liveChatEnded');
    assert.equal(p3.getStatus().status, 'paused');
  });
});
