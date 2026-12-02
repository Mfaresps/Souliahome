#!/usr/bin/env node
/**
 * Runs the whole Jest suite for the deploy pipeline (ci/run-tests.sh) and decides pass/fail.
 *
 * One rule on top of Jest: a suite that fails in the full run is run AGAIN, alone. A few suites (OCR, browser
 * pages) are slow under the load of a full run and can miss a timeout once while passing on their own — those
 * must not stop a deploy. A suite that fails twice is a real failure. When more than MAX_RETRY suites fail,
 * nothing is retried: that many failures is a real break, not timing.
 *
 * Exit code 0 = every suite passed (first run or the retry); 1 = at least one real failure.
 */
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_RETRY = 5;
const backendDir = path.resolve(__dirname, '..');
const jestBin = require.resolve('jest/bin/jest');

function runJest(args, outFile) {
  try { fs.unlinkSync(outFile); } catch (_) { /* not there yet */ }
  // --testTimeout: the build server is shared with the live site and slower than a developer machine; the default
  // 5 s also applies to beforeEach/afterAll hooks, where a browser spec opens Chromium. Explicit timeouts written in
  // a spec still apply, so a real hang still fails.
  const res = spawnSync(process.execPath, [jestBin, '--runInBand', '--forceExit', '--testTimeout=20000', '--json', `--outputFile=${outFile}`, ...args], {
    cwd: backendDir, stdio: 'inherit', env: process.env,
  });
  let report = null;
  try { report = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch (_) { /* Jest died before writing */ }
  if (!report && res.signal) console.error(`\n✗ Jest was killed by ${res.signal} (out of memory is the usual cause).`);
  return { code: res.status == null ? 1 : res.status, report };
}

const rel = file => path.relative(backendDir, file).split(path.sep).join('/');
const failedSuites = report => (report.testResults || []).filter(r => r.status === 'failed').map(r => r.name);

// Extra arguments go to the full run (e.g. `node scripts/ci-test.cjs unit/` to try the rule on a subset).
const fullOut = path.join(os.tmpdir(), 'jest-ci-full.json');
const full = runJest(process.argv.slice(2), fullOut);

if (!full.report) {
  console.error(`\n✗ Jest stopped before writing its report (exit ${full.code}).`);
  process.exit(full.code || 1);
}

const r = full.report;
console.log(`\nFull run: ${r.numPassedTestSuites} suites passed, ${r.numFailedTestSuites} failed, ${r.numPendingTestSuites} skipped · `
  + `${r.numPassedTests} tests passed, ${r.numFailedTests} failed.`);

const failed = failedSuites(r);
if (!failed.length) {
  if (full.code !== 0) {
    console.error(`✗ Jest exited with ${full.code} but reported no failed suite.`);
    process.exit(full.code);
  }
  console.log('✓ All tests passed.');
  process.exit(0);
}

if (failed.length > MAX_RETRY) {
  console.error(`\n✗ ${failed.length} suites failed — more than ${MAX_RETRY}, so this is a real break (no retry):`);
  failed.forEach(f => console.error('  - ' + rel(f)));
  process.exit(1);
}

console.log(`\nRetrying ${failed.length} failed suite(s) alone, to tell timing from a real failure:`);
const stillFailing = [];
const passedOnRetry = [];
failed.forEach((file, i) => {
  console.log(`\n── retry: ${rel(file)}`);
  const retry = runJest(['--runTestsByPath', file], path.join(os.tmpdir(), `jest-ci-retry-${i}.json`));
  const ok = retry.code === 0 && retry.report && retry.report.numFailedTestSuites === 0 && retry.report.numPassedTestSuites > 0;
  (ok ? passedOnRetry : stillFailing).push(rel(file));
});

if (passedOnRetry.length) {
  console.log('\nPassed when run alone (timing under load, not a defect):');
  passedOnRetry.forEach(f => console.log('  ~ ' + f));
}
if (stillFailing.length) {
  console.error('\n✗ Failed again — real failures:');
  stillFailing.forEach(f => console.error('  - ' + f));
  process.exit(1);
}
console.log('\n✓ All tests passed (after retry).');
process.exit(0);
