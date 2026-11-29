// BarcodeScanSound (barcode-input.js): the first scan after the speaker woke still sounds (it is
// delayed past the wake-up instead of being played into it), the output stays awake while scanning,
// the three sounds are distinct, and they go through the loud limited bus. Needs `node frontend/server.js` on :8080.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
let passed = 0;
const ok = (c, m) => { assert.ok(c, m); passed++; console.log('  ✓ ' + m); };

(async () => {
  const browser = await puppeteer.launch({ headless: true, args: ['--autoplay-policy=user-gesture-required'], executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('http://localhost:8080/version.json');
    await page.setContent('<input id="f" data-scan-input>');
    await page.evaluate(() => {
      window._log = [];
      const scheduled = new WeakMap(), setAt = AudioParam.prototype.setValueAtTime;
      AudioParam.prototype.setValueAtTime = function (v, t) { if (!scheduled.has(this)) scheduled.set(this, v); return setAt.call(this, v, t); };
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (when) { _log.push({ kind: 'osc', type: this.type, freq: scheduled.get(this.frequency) ?? this.frequency.value, when, now: this.context.currentTime }); return start.call(this, when); };
      const bstart = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...a) { _log.push({ kind: 'keep', loop: this.loop }); return bstart.apply(this, a); };
      const comp = AudioContext.prototype.createDynamicsCompressor;
      AudioContext.prototype.createDynamicsCompressor = function () { _log.push({ kind: 'limiter' }); return comp.call(this); };
    });
    await page.addScriptTag({ url: 'http://localhost:8080/barcode-input.js' });

    // First real key (a scanner key), then the result arrives ~80 ms later — the case that used to be silent.
    await page.focus('#f');
    await page.keyboard.press('KeyA');
    await new Promise(r => setTimeout(r, 80));
    await page.evaluate(() => BarcodeScanSound.play('success'));
    let oscs = await page.evaluate(() => _log.filter(e => e.kind === 'osc'));
    ok(oscs.length >= 2, 'first scan after waking plays its sound: ' + oscs.length + ' tones');
    ok(Math.min(...oscs.map(o => o.when)) - oscs[0].now >= 0.15, 'first sound is scheduled past the wake-up, not into it: +' + (Math.min(...oscs.map(o => o.when)) - oscs[0].now).toFixed(3) + 's');
    ok(await page.evaluate(() => _log.some(e => e.kind === 'keep' && e.loop)), 'an inaudible keep-alive holds the output awake while scanning');
    ok(await page.evaluate(() => _log.filter(e => e.kind === 'limiter').length === 1), 'sounds go through one limited (loud, unclipped) bus');
    ok(oscs.some(o => o.type === 'square') && oscs.some(o => o.freq > 1400), 'success = bright rising notes');

    // Once awake, the next sound starts right away.
    await new Promise(r => setTimeout(r, 400));
    await page.evaluate(() => { _log.length = 0; return BarcodeScanSound.play('duplicate'); });
    oscs = await page.evaluate(() => _log.filter(e => e.kind === 'osc'));
    ok(Math.min(...oscs.map(o => o.when)) - oscs[0].now < 0.06, 'an awake speaker plays the next scan at once');
    ok(oscs.length === 2 && oscs.every(o => o.freq === 660), 'already scanned = two equal beeps');
    ok(await page.evaluate(() => !_log.some(e => e.kind === 'keep')), 'keep-alive is not started twice');

    await page.evaluate(() => { _log.length = 0; return BarcodeScanSound.play('error'); });
    oscs = await page.evaluate(() => _log.filter(e => e.kind === 'osc'));
    ok(oscs.length === 2 && oscs.every(o => o.type === 'sawtooth' && o.freq < 300), 'refused scan = low buzz, distinct from the others');
    ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
    console.log(`PASS scan-sound-player (${passed})`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
