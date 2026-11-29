#!/usr/bin/env node
require('dotenv').config();
const { AICommentaryEngine } = require('../commentary/aiCommentary');
const { BroadcastAudioMixer } = require('../audio/broadcastAudioMixer');
const { CloudRTMPStreamer } = require('./rtmpStreamer');

function parseArgs(argv) {
  const args = {
    dryRun: false,
    status: false,
    once: false,
    profile: 'both',
    layout: 'landscape',
    duration: 6,
    output: null
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dry-run') {
      args.dryRun = true;
    } else if (token === '--status') {
      args.status = true;
    } else if (token === '--once') {
      args.once = true;
    } else if (token === '--profile' && argv[i + 1]) {
      args.profile = argv[++i];
    } else if (token === '--layout' && argv[i + 1]) {
      args.layout = argv[++i];
    } else if (token === '--duration' && argv[i + 1]) {
      args.duration = Number(argv[++i]) || 6;
    } else if (token === '--output' && argv[i + 1]) {
      args.output = argv[++i];
    }
  }
  return args;
}

function maskTargets(targets) {
  return (targets || []).map((t) => ({
    platform: t.platform,
    url: t.url,
    keyConfigured: Boolean(t.key && String(t.key).trim().length > 0),
    keyMasked: t.key ? '***REDACTED***' : null
  }));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const port = Number(process.env.PORT || 4040);

  const audioMixer = new BroadcastAudioMixer();
  const commentary = new AICommentaryEngine({ audioMixer });
  const streamer = new CloudRTMPStreamer(port, { audioMixer, commentary });

  const shutdown = (signal) => {
    try {
      streamer.stopAll();
      audioMixer.stopLiveBus();
    } catch (_) {}
    if (signal) {
      console.log(JSON.stringify({ ok: true, event: 'shutdown', signal }));
    }
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  if (opts.status) {
    const landscapeTargets = maskTargets(streamer.resolveEnvTargets('landscape'));
    const verticalTargets = maskTargets(streamer.resolveEnvTargets('vertical'));
    console.log(JSON.stringify({
      ok: true,
      port,
      targets: {
        landscape: landscapeTargets,
        vertical: verticalTargets
      },
      rtmp: streamer.getStatus(),
      audio: audioMixer.getStatus()
    }, null, 2));
    return;
  }

  if (opts.dryRun) {
    const result = await streamer.runDryRun({
      outputPath: opts.output || undefined,
      durationSec: opts.duration,
      layout: opts.layout,
      includeTtsText: true,
      language: 'ur',
      sfxEvent: 'SIX'
    });
    console.log(JSON.stringify(result, null, 2));
    audioMixer.stopLiveBus();
    process.exit(result.ok ? 0 : 1);
  }

  await audioMixer.ensureAudioAssets();

  const profiles = opts.profile === 'both' ? ['landscape', 'vertical'] : [opts.profile];
  for (const profile of profiles) {
    if (profile !== 'landscape' && profile !== 'vertical') {
      console.error(JSON.stringify({ ok: false, error: `Invalid profile: ${profile}` }));
      process.exit(1);
    }
    streamer.startStream(profile);
  }

  const status = streamer.getStatus();
  console.log(JSON.stringify({ ok: true, event: 'started', rtmp: status }, null, 2));

  const anyActive = status.landscape.active || status.vertical.active;
  if (opts.once || !anyActive) {
    audioMixer.stopLiveBus();
    return;
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err && err.message ? err.message : String(err) }));
  process.exit(1);
});
