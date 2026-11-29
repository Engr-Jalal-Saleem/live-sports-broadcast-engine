#!/usr/bin/env node
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const TIER_FILES = {
  '1': 'tests/e2e/tier1_features.test.js',
  '2': 'tests/e2e/tier2_boundaries.test.js',
  '3': 'tests/e2e/tier3_cross_feature.test.js',
  '4': 'tests/e2e/tier4_workloads.test.js'
};

function parseTierArg(argv) {
  let tier = 'all';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--tier' && argv[i + 1]) {
      tier = String(argv[i + 1]).trim().toLowerCase();
      i += 1;
    } else if (arg.startsWith('--tier=')) {
      tier = arg.slice('--tier='.length).trim().toLowerCase();
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node tests/e2e/run_e2e.js [--tier <1|2|3|4|all>]');
      process.exit(0);
    }
  }
  return tier;
}

function main() {
  const tier = parseTierArg(process.argv.slice(2));
  let selectedFiles;

  if (tier === 'all') {
    selectedFiles = Object.values(TIER_FILES);
  } else if (TIER_FILES[tier]) {
    selectedFiles = [TIER_FILES[tier]];
  } else {
    console.error(`Invalid --tier value "${tier}". Expected 1, 2, 3, 4, or all.`);
    process.exit(2);
  }

  console.log(`\n=== Live Sports Broadcast Engine — Opaque-Box E2E Suite (tier=${tier}) ===`);
  console.log(`Files: ${selectedFiles.join(', ')}\n`);

  const startedAt = Date.now();
  const result = spawnSync(process.execPath, ['--test', ...selectedFiles], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: process.env
  });

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  const exitCode = typeof result.status === 'number' ? result.status : 1;

  console.log(`\n=== E2E Suite Finished (tier=${tier}, exit=${exitCode}, elapsed=${elapsedSec}s) ===`);
  process.exit(exitCode);
}

main();
