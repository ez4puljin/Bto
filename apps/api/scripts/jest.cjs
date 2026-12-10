'use strict';
// NestJS 12 and pg-boss 12 are ESM-only (ADR-0025). Jest >= 30.4 can require() them only when
// node:vm exposes SourceTextModule, i.e. with --experimental-vm-modules (same as the Nest 12 template).
// Spawned without a shell, so the spaces in the repository path are safe.
const { spawnSync } = require('node:child_process');

// An in-band run (the integrity suite) loads every suite's modules into this one process, and the
// vm modules of a finished suite are not freed: at 53 suites the run passed every test and then died
// at Node's default heap limit of about 4 GB (main, 2026-12-10). In-band runs get 8 GB; no suite
// or test is run differently, skipped or retried.
const inBand = process.argv.includes('--runInBand') || process.argv.includes('-i');

const result = spawnSync(
  process.execPath,
  [
    '--experimental-vm-modules',
    '--disable-warning=ExperimentalWarning',
    ...(inBand ? ['--max-old-space-size=8192'] : []),
    require.resolve('jest/bin/jest'),
    ...process.argv.slice(2),
  ],
  { stdio: 'inherit' },
);
process.exit(result.status ?? 1);
