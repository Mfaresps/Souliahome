import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startConfirmationPolling, CONFIRMATION_ENDPOINT } from './src/confirmation-polling.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
function harness(responses) {
  const timers = new Map(), reports = [], requests = [];
  let nextId = 0, tokens = 0;
  const request = async (...args) => {
    requests.push(args);
    const item = responses.shift();
    if (item instanceof Error) throw item;
    if (typeof item === 'function') return item(...args);
    return { ok: true, status: 200, json: async () => item };
  };
  const stop = startConfirmationPolling({ orderId: 'gid://shopify/Order/111', getToken: async () => `token-${++tokens}`,
    now: () => 0,
    onStatus: value => reports.push(value), request,
    schedule: (callback, delay) => { const id = ++nextId; timers.set(id, { callback, delay }); return id; },
    cancel: id => timers.delete(id),
  });
  async function advance(delay) {
    const timer = [...timers].find(([, value]) => value.delay === delay);
    assert.ok(timer, `Expected ${delay}ms timer`);
    timers.delete(timer[0]); timer[1].callback(); await settle();
  }
  return { stop, timers, reports, requests, advance, tokens: () => tokens };
}

test('polls pending status every seven seconds and continues checking confirmed orders for cancellation', async () => {
  const h = harness([{ state: 'pending', canOpenInstapay: false }, { state: 'confirmed', canOpenInstapay: true }, { state: 'cancelled', canOpenInstapay: false }]);
  await settle(); assert.deepEqual(h.reports.at(-1), { state: 'pending', canOpenInstapay: false });
  await h.advance(7000); assert.equal(h.reports.at(-1).canOpenInstapay, true);
  await h.advance(7000); assert.equal(h.reports.at(-1).state, 'cancelled'); assert.equal(h.timers.size, 0);
  assert.equal(h.tokens(), 3);
  assert.equal(h.requests[0][0], `${CONFIRMATION_ENDPOINT}?orderId=gid%3A%2F%2Fshopify%2FOrder%2F111`);
  assert.equal(h.requests[1][1].headers.Authorization, 'Bearer token-2');
  assert.equal(h.requests[0][1].cache, 'no-store'); h.stop();
});
test('relocks after network failure and recovers without retaining a positive cached result', async () => {
  const h = harness([{ state: 'confirmed', canOpenInstapay: true }, new Error('Offline'), { state: 'pending', canOpenInstapay: false }]);
  await settle(); await h.advance(7000);
  assert.deepEqual(h.reports.at(-1), { state: 'unavailable', canOpenInstapay: false });
  await h.advance(7000); assert.equal(h.reports.at(-1).state, 'pending'); h.stop();
});
test('times out hung requests without overlapping requests and aborts on cleanup', async () => {
  let signal;
  const h = harness([(_url, options) => { signal = options.signal; return new Promise(() => {}); }]);
  await settle(); assert.equal(h.requests.length, 1); await h.advance(5000);
  assert.equal(signal.aborted, true); assert.equal(h.reports.at(-1).canOpenInstapay, false);
  h.stop(); assert.equal(h.timers.size, 0);
});
test('stops on unauthorized guests without attempting OTP or disclosing order information', async () => {
  const h = harness([() => ({ status: 403, ok: false })]); await settle();
  assert.deepEqual(h.reports.at(-1), { state: 'authorization_required', canOpenInstapay: false });
  assert.equal(h.timers.size, 0); h.stop();
});
test('retries expired session tokens with a fresh token', async () => {
  const h = harness([() => ({ status: 401, ok: false }), { state: 'confirmed', canOpenInstapay: true }]);
  await settle(); assert.equal(h.reports.at(-1).state, 'unavailable');
  await h.advance(7000); assert.equal(h.tokens(), 2); assert.equal(h.reports.at(-1).canOpenInstapay, true); h.stop();
});
test('never unlocks on malformed or contradictory responses', async () => {
  for (const result of [null, {}, { state: 'paid', canOpenInstapay: true }, { state: 'pending', canOpenInstapay: true }, { state: 'confirmed', canOpenInstapay: false }]) {
    const h = harness([result]); await settle(); assert.equal(h.reports.at(-1).state, 'unavailable');
    assert.equal(h.reports.at(-1).canOpenInstapay, false); h.stop();
  }
});
test('ignores late responses after navigation/unmount', async () => {
  let resolve;
  const h = harness([() => new Promise(r => { resolve = r; })]); await settle(); h.stop();
  resolve({ status: 200, ok: true, json: async () => ({ state: 'confirmed', canOpenInstapay: true }) });
  await settle(); assert.equal(h.reports.length, 1); assert.equal(h.timers.size, 0);
});
test('a timed out session-token lookup cannot initiate a late request', async () => {
  const timers = new Map(); let resolveToken, requests = 0, next = 0;
  const stop = startConfirmationPolling({ orderId: '111', getToken: () => new Promise(resolve => { resolveToken = resolve; }),
    request: async () => { requests++; throw new Error('Unexpected late request'); }, onStatus: () => {},
    schedule: (callback, delay) => { const id = ++next; timers.set(id, { callback, delay }); return id; }, cancel: id => timers.delete(id) });
  const timeout = [...timers.values()].find(t => t.delay === 5000); timeout.callback(); await settle();
  resolveToken('late-token'); await settle(); assert.equal(requests, 0); stop();
});
test('deducts request latency from the next interval to keep a seven-second cadence', async () => {
  const delays = []; let clock = 0;
  const stop = startConfirmationPolling({ orderId: '111', getToken: async () => 'token', now: () => clock,
    onStatus: () => {}, request: async () => { clock = 4000; return { ok: true, status: 200, json: async () => ({ state: 'pending', canOpenInstapay: false }) }; },
    schedule: (_callback, delay) => { delays.push(delay); return delays.length; }, cancel: () => {} });
  await settle(); assert.deepEqual(delays, [5000, 3000]); stop();
});
