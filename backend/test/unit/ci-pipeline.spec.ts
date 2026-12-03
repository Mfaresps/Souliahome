/**
 * The deploy pipelines must run the test suite BEFORE Deploy, and the test step must never reach the live
 * database. Reads the shipped pipeline files and ci/run-tests.sh.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';

export {};

const root = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

function stage(src: string, name: string): string {
  const start = src.indexOf(`stage('${name}')`);
  expect(start).toBeGreaterThan(-1);
  const next = src.indexOf("stage('", start + 1);
  return src.slice(start, next === -1 ? undefined : next);
}

describe('deploy pipelines run the tests first', () => {
  it.each(['Jenkinsfile', 'Jenkins.deploy.groovy'])('%s: Tests runs ci/run-tests.sh before Deploy, on every branch', file => {
    const src = read(file);
    expect(src.indexOf("stage('Tests')")).toBeGreaterThan(-1);
    expect(src.indexOf("stage('Tests')")).toBeLessThan(src.indexOf("stage('Deploy')"));
    const tests = stage(src, 'Tests');
    expect(tests).toContain('sh ci/run-tests.sh');
    expect(tests).not.toContain('when {');
    // The emergency skip exists, is off by default, and says so in the log.
    expect(src).toContain("booleanParam(name: 'SKIP_TESTS', defaultValue: false");
    expect(tests).toContain('SKIP_TESTS: deploying WITHOUT running the tests');
  });
});

describe('ci/Jenkins.tests.groovy tests a branch and deploys nothing', () => {
  const src = read('ci/Jenkins.tests.groovy');
  it('runs the tests in its own clone, never in the live copy', () => {
    expect(src).toContain('sh ci/run-tests.sh');
    expect(src).toContain('git clone');
    expect(src).not.toContain("stage('Deploy')");
    expect(src).not.toMatch(/docker compose|docker-compose/);
    expect(src).not.toMatch(/cd \/opt\/Souliahome/);
    expect(src).not.toMatch(/reset --hard|git (fetch|pull|checkout)/);
  });
});

describe('ci/run-tests.sh never reaches the live database', () => {
  const sh = read('ci/run-tests.sh');
  const code = sh.split('\n').filter(l => !l.trim().startsWith('#')).join('\n');
  it('publishes no port and never names the live container or volume', () => {
    expect(code).not.toMatch(/\s(-p|--publish)\s/);
    expect(code).not.toContain('soulia-mongodb');
    expect(code).not.toContain('mongo-data');
    expect(code).not.toMatch(/MONGODB_URI/);
  });
  it('tests only committed files and always cleans up', () => {
    expect(sh).toContain('git archive --format=tar HEAD');
    expect(sh).toMatch(/trap cleanup EXIT/);
    expect(sh).toContain('docker rm -fv');
  });
  it('runs Jest behind an init process (Chromium helpers would pile up as zombies under Node as PID 1)', () => {
    expect(code).toMatch(/docker run --rm --init /);
  });
  it('a stray promise from an ended browser suite cannot kill the whole run', () => {
    expect(read('ci/backend-test.Dockerfile')).toMatch(/NODE_OPTIONS="[^"]*--unhandled-rejections=warn/);
  });
  it('is stored with LF line endings (a CRLF shell script fails on Linux)', () => {
    expect(sh).not.toContain('\r');
  });
});
