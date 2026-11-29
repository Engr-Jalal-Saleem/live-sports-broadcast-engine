const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { EntitySportProvider } = require('../../server/feeds/providers/entitySport');
const { SportMonksProvider } = require('../../server/feeds/providers/sportMonks');
const { RapidApiCricbuzzProvider } = require('../../server/feeds/providers/rapidApiCricbuzz');
const { CricketDataProvider } = require('../../server/feeds/providers/cricketData');
const { PublicMatchCenterProvider, parseEspnRssXml } = require('../../server/feeds/providers/publicMatchCenter');

function mockJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

function mockTextResponse(text, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
    json: async () => JSON.parse(text)
  };
}

describe('EntitySportProvider', () => {
  it('supports dynamic access_key/secret_key auth with token caching and normalizes live state', async () => {
    let authCalls = 0;
    const fetchImpl = async (url, opts) => {
      if (url.includes('/v2/auth/')) {
        authCalls += 1;
        assert.equal(opts.method, 'POST');
        return mockJsonResponse({
          status: 'ok',
          response: { token: 'dyn-token-123', expires: Math.floor(Date.now() / 1000) + 7200 }
        });
      }
      if (url.includes('/v2/matches/?')) {
        assert.ok(url.includes('token=dyn-token-123'));
        return mockJsonResponse({
          status: 'ok',
          response: {
            items: [
              {
                match_id: 55101,
                title: 'Pakistan vs India',
                competition: { title: 'ICC Champions Trophy' },
                format_str: 'ODI',
                status: 3,
                status_note: 'PAK 188/2 (31.4 ov)',
                teama: { short_name: 'PAK', name: 'Pakistan', scores_full: '188/2 (31.4 ov)' },
                teamb: { short_name: 'IND', name: 'India' }
              }
            ]
          }
        });
      }
      if (url.includes('/v2/matches/55101/live')) {
        return mockJsonResponse({
          status: 'ok',
          response: {
            format_str: 'ODI',
            status_note: 'LIVE • 1ST INNINGS',
            live_score: { runs: 192, wickets: 2, overs: 31.5 },
            team_batting: { short_name: 'PAK', name: 'Pakistan' },
            team_bowling: { short_name: 'IND', name: 'India' },
            batsmen: [
              { batsman_id: 10, name: 'Babar Azam', runs: 78, balls_faced: 84, fours: 8, sixes: 1, striker: 1, thumb_url: 'https://es.img/babar.png' }
            ],
            bowlers: [
              { bowler_id: 20, name: 'Jasprit Bumrah', overs: '6.5', maidens: 1, runs_conceded: 29, wickets: 1 }
            ],
            commentaries: [{ over: 31, ball: 5, run: 4, commentary: 'Cracking cover drive for four!' }]
          }
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const p = new EntitySportProvider({
      env: { ENTITYSPORT_ACCESS_KEY: 'ak', ENTITYSPORT_SECRET_KEY: 'sk' },
      fetchImpl
    });
    assert.equal(p.isConfigured(), true);

    const matches = await p.discoverLiveMatches();
    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, '55101');
    assert.equal(matches[0].status, 'live');

    const patch = await p.fetchMatchState('55101');
    assert.equal(authCalls, 1, 'Token should be cached across calls');
    assert.equal(patch.runs, 192);
    assert.equal(patch.overs, 31);
    assert.equal(patch.ballsInOver, 5);
    assert.equal(patch.batters[0].headshotUrl, 'https://es.img/babar.png');
    assert.equal(patch.lastBall.runs, 4);
  });

  it('throws AUTH_FAILED ProviderError on HTTP 401', async () => {
    const p = new EntitySportProvider({
      env: { ENTITYSPORT_TOKEN: 'bad-token' },
      fetchImpl: async () => mockJsonResponse({ status: 'unauthorized' }, 401)
    });
    await assert.rejects(
      () => p.discoverLiveMatches(),
      (err) => err.code === 'AUTH_FAILED' && err.httpStatus === 401 && err.retryable === false
    );
  });
});

describe('SportMonksProvider', () => {
  it('extracts image_path headshots from lineup/batting/bowling and classifies HTTP 429', async () => {
    const fetchImpl = async (url) => {
      if (url.includes('/fixtures/9901')) {
        return mockJsonResponse({
          data: {
            id: 9901,
            type: 'T20',
            status: '1st Innings',
            league: { name: 'Pakistan Super League' },
            localteam: { id: 1, code: 'LQ', name: 'Lahore Qalandars' },
            visitorteam: { id: 2, code: 'KK', name: 'Karachi Kings' },
            runs: [{ team_id: 1, score: 112, wickets: 2, overs: 12.3, inning: 1 }],
            lineup: [
              { id: 101, fullname: 'Fakhar Zaman', image_path: 'https://sm.cdn/fakhar.png' },
              { id: 202, fullname: 'Hasan Ali', image_path: 'https://sm.cdn/hasan.png' }
            ],
            batting: [
              { player_id: 101, active: true, score: 54, ball: 32, four_x: 5, six_x: 3 }
            ],
            bowling: [
              { player_id: 202, active: true, overs: 2.3, medians: 0, runs: 22, wickets: 1 }
            ],
            balls: [{ ball: 12.3, score: { runs: 6, is_wicket: false } }]
          }
        });
      }
      return mockJsonResponse({ message: 'Too Many Requests' }, 429);
    };

    const p = new SportMonksProvider({ env: { SPORTMONKS_API_TOKEN: 'sm-tok' }, fetchImpl });
    const patch = await p.fetchMatchState('9901');
    assert.equal(patch.runs, 112);
    assert.equal(patch.overs, 12);
    assert.equal(patch.ballsInOver, 3);
    assert.equal(patch.batters[0].headshotUrl, 'https://sm.cdn/fakhar.png');
    assert.equal(patch.bowler.headshotUrl, 'https://sm.cdn/hasan.png');
    assert.equal(patch.lastBall.runs, 6);

    await assert.rejects(
      () => p.discoverLiveMatches(),
      (err) => err.code === 'RATE_LIMITED' && err.httpStatus === 429 && err.retryable === true
    );
  });
});

describe('RapidApiCricbuzzProvider', () => {
  it('sends RapidAPI headers, flattens nested live matches, and constructs faceImageId headshots', async () => {
    let seenHeaders = null;
    const fetchImpl = async (url, opts) => {
      seenHeaders = opts.headers;
      if (url.includes('/matches/v1/live')) {
        return mockJsonResponse({
          typeMatches: [
            {
              seriesMatches: [
                { adDetail: { name: 'Sponsor' } },
                {
                  seriesAdWrapper: {
                    seriesName: 'Asia Cup',
                    matches: [
                      {
                        matchInfo: {
                          matchId: 77889,
                          seriesName: 'Asia Cup',
                          matchFormat: 'T20',
                          state: 'In Progress',
                          status: 'PAK opt to bat',
                          team1: { teamSName: 'PAK', teamName: 'Pakistan' },
                          team2: { teamSName: 'SL', teamName: 'Sri Lanka' }
                        }
                      }
                    ]
                  }
                }
              ]
            }
          ]
        });
      }
      return mockJsonResponse({
        matchHeader: { seriesName: 'Asia Cup', matchFormat: 'T20', team1: { shortName: 'PAK', name: 'Pakistan' }, team2: { shortName: 'SL', name: 'Sri Lanka' } },
        miniscore: {
          batTeam: { teamScore: 84, teamWkts: 1 },
          overs: 9.4,
          batsmanStriker: { batId: 1, batName: 'Mohammad Rizwan', batRuns: 41, batBalls: 30, batFours: 4, batSixes: 1, faceImageId: 244975 },
          bowlerStriker: { bowlId: 2, bowlName: 'Wanindu Hasaranga', bowlOvs: '2.4', bowlRuns: 18, bowlWkts: 1, faceImageId: 170751 },
          recentOvsStats: '... | 1 0 4 6'
        }
      });
    };

    const p = new RapidApiCricbuzzProvider({ env: { RAPIDAPI_KEY: 'rkey-1' }, fetchImpl });
    const list = await p.discoverLiveMatches();
    assert.equal(seenHeaders['X-RapidAPI-Key'], 'rkey-1');
    assert.equal(seenHeaders['X-RapidAPI-Host'], 'cricbuzz-cricket.p.rapidapi.com');
    assert.equal(list.length, 1);
    assert.equal(list[0].id, '77889');

    const patch = await p.fetchMatchState('77889');
    assert.equal(patch.runs, 84);
    assert.equal(patch.overs, 9);
    assert.equal(patch.ballsInOver, 4);
    assert.equal(patch.batters[0].headshotUrl, 'https://static.cricbuzz.com/a/img/v1/152x152/i1/c244975/i.jpg');
    assert.deepEqual(patch.currentOverBalls, ['1', '0', '4', '6']);
  });
});

describe('CricketDataProvider', () => {
  it('supports CRICKETDATA_API_KEY and classifies status=failure errors', async () => {
    const p = new CricketDataProvider({
      env: { CRICKETDATA_API_KEY: 'cd-key' },
      fetchImpl: async (url) => {
        if (url.includes('currentMatches')) {
          return mockJsonResponse({ status: 'failure', reason: 'API hits limit exceeded' });
        }
        return mockJsonResponse({
          status: 'success',
          data: {
            id: 'cd-1',
            name: 'Pakistan vs Sri Lanka',
            matchType: 'odi',
            status: 'Pakistan batting',
            teams: ['Pakistan', 'Sri Lanka'],
            teamInfo: [{ shortname: 'PAK' }, { shortname: 'SL' }],
            score: [{ r: 155, w: 3, o: 28.4 }]
          }
        });
      }
    });

    await assert.rejects(
      () => p.discoverLiveMatches(),
      (err) => err.code === 'RATE_LIMITED' && err.httpStatus === 429
    );

    const patch = await p.fetchMatchState('cd-1');
    assert.equal(patch.runs, 155);
    assert.equal(patch.overs, 28);
    assert.equal(patch.ballsInOver, 4);
  });
});

describe('PublicMatchCenterProvider', () => {
  const sampleRss = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0"><channel>
    <item>
      <title>Pakistan 164/3 (31.2 ov) * v Sri Lanka</title>
      <link>https://www.espncricinfo.com/ci/engine/match/1428910.html</link>
      <description>Pakistan 164/3 * v Sri Lanka</description>
      <guid>https://www.espncricinfo.com/ci/engine/match/1428910.html</guid>
    </item>
    <item>
      <title>Australia 250 v England 251/4</title>
      <link>https://www.espncricinfo.com/ci/engine/match/1428911.html</link>
      <description>England won by 6 wickets</description>
      <guid>1428911</guid>
    </item>
  </channel></rss>`;

  it('parses ESPNcricinfo RSS XML accurately', () => {
    const parsed = parseEspnRssXml(sampleRss);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].id, '1428910');
    assert.equal(parsed[0].status, 'live');
    assert.equal(parsed[0]._parsed.batting.runs, 164);
    assert.equal(parsed[0]._parsed.batting.overs, 31);
    assert.equal(parsed[0]._parsed.batting.ballsInOver, 2);
    assert.equal(parsed[1].status, 'completed');
  });

  it('falls back gracefully from 403 public JSON to RSS XML within <=2.5s timeout', async () => {
    const p = new PublicMatchCenterProvider({
      fetchImpl: async (url) => {
        if (url.includes('hs-consumer-api')) {
          return mockTextResponse('Akamai 403 Forbidden', 403);
        }
        return mockTextResponse(sampleRss, 200);
      }
    });

    assert.ok(p.timeoutMs <= 2500);
    const patch = await p.fetchMatchState('1428910');
    assert.equal(patch.provider, 'public');
    assert.equal(patch.runs, 164);
    assert.equal(patch.wickets, 3);
    assert.equal(patch.overs, 31);
    assert.equal(patch.ballsInOver, 2);
  });
});
