#!/usr/bin/env node
'use strict';
// «بصمة الأرقام» — reads the figures every screen shows (reports per month, dashboard, inventory,
// vault balances, supplier balances) through the running API, exactly as the pages do, and writes
// them to a JSON file. A second run after a change is compared with the first: any figure that
// moved without being intended stops the change.
//
//   node scripts/number-fingerprint.cjs take    --api http://127.0.0.1:4000 --out <file.json> [--env backend/.env]
//   node scripts/number-fingerprint.cjs compare <before.json> <after.json>
//
// READ-ONLY: only GET requests. The admin token is signed locally from JWT_SECRET in the env file
// (never printed) for an active admin found in the database named by MONGODB_URI (read-only lookup).
// Never run `take` against the live server: it has its own secret and the lookup needs the DB.
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const localRequire = createRequire(path.resolve(__dirname, '../backend/package.json'));
const { MongoClient } = localRequire('mongodb');
const jwt = localRequire('jsonwebtoken');

const VOLATILE = /^(createdAt|updatedAt|generatedAt|cachedAt|computedAt|timestamp|asOf|now|lastSeenAt|lastLogin|lastSyncAt|checkedAt)$/;

function arg(name, def) { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; }
function readEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/); if (!m) continue;
    out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}
function normalize(v) {
  if (Array.isArray(v)) return v.map(normalize);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) { if (VOLATILE.test(k)) continue; o[k] = normalize(v[k]); }
    return o;
  }
  if (typeof v === 'number') return Math.round(v * 100) / 100;
  return v;
}
function flatten(v, prefix = '', out = {}) {
  if (Array.isArray(v)) v.forEach((x, i) => flatten(x, `${prefix}[${i}]`, out));
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) flatten(v[k], prefix ? `${prefix}.${k}` : k, out);
  else out[prefix] = v;
  return out;
}
function monthsBetween(firstYm, today) {
  const out = []; let [y, m] = firstYm.split('-').map(Number);
  const [ty, tm] = [today.getFullYear(), today.getMonth() + 1];
  while (y < ty || (y === ty && m <= tm)) {
    const last = new Date(y, m, 0).getDate();
    out.push({ ym: `${y}-${String(m).padStart(2, '0')}`, from: `${y}-${String(m).padStart(2, '0')}-01`, to: `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}` });
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

async function take() {
  const api = (arg('--api', 'http://127.0.0.1:4000')).replace(/\/$/, '');
  const out = arg('--out'); if (!out) throw new Error('--out <file.json> required');
  const env = readEnv(path.resolve(arg('--env', path.join(__dirname, '../backend/.env'))));
  if (!env.JWT_SECRET || !env.MONGODB_URI) throw new Error('env file needs JWT_SECRET and MONGODB_URI');
  if (/soulia\.store|admin\./i.test(api)) throw new Error('never against the live server');

  const client = await MongoClient.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
  let admin, firstYm;
  try {
    const db = client.db();
    admin = await db.collection('users').findOne({ role: 'admin', isActive: { $ne: false } }, { projection: { _id: 1, username: 1 } });
    if (!admin) throw new Error('no active admin account');
    const first = await db.collection('transactions').find({}, { projection: { date: 1 } }).sort({ date: 1 }).limit(1).next();
    firstYm = String(first?.date || '2025-01').slice(0, 7);
  } finally { await client.close(); }
  const token = jwt.sign({ sub: String(admin._id), username: admin.username }, env.JWT_SECRET, { expiresIn: '30m' });

  const get = async route => {
    const r = await fetch(api + '/api' + route, { headers: { authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error(`${route} → ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json();
  };
  const months = monthsBetween(firstYm, new Date());
  const fp = { takenAt: new Date().toISOString(), api, admin: admin.username, firstMonth: firstYm, sections: {} };

  process.stdout.write(`reports (${months.length} months) `);
  fp.sections.reportsByMonth = {};
  for (const mo of months) { fp.sections.reportsByMonth[mo.ym] = normalize(await get(`/transactions/reports?from=${mo.from}&to=${mo.to}`)); process.stdout.write('.'); }
  fp.sections.reportsAllTime = normalize(await get(`/transactions/reports?from=${months[0].from}&to=${months.at(-1).to}`));
  console.log(' ok');

  console.log('dashboard, inventory, breakdown, vault, suppliers');
  fp.sections.dashboard = normalize(await get('/transactions/dashboard'));
  const inv = await get('/transactions/inventory');
  fp.sections.inventory = normalize((Array.isArray(inv) ? inv : []).map(r => ({ id: String(r._id || r.id || ''), code: r.code, name: r.name, current: r.current, opening: r.openingBalance ?? r.opening, buyPrice: r.buyPrice, avgCost: r.avgCost, sellPrice: r.sellPrice, status: r.status })).sort((a, b) => String(a.code).localeCompare(String(b.code))));
  fp.sections.inventoryBreakdown = normalize(await get('/transactions/inventory/breakdown'));
  const settings = await get('/settings');
  fp.sections.vaultBalances = normalize(Object.fromEntries(Object.entries(settings).filter(([k, v]) => /^vault(Balance|Cash|Vodafone|Instapay|Bank)$/.test(k) && typeof v === 'number')));
  fp.sections.vaultStatistics = normalize(await get('/vault/statistics'));
  fp.sections.supplierBalances = normalize(await get('/supplier-ledger/balances'));

  process.stdout.write('vault log per month ');
  fp.sections.vaultLogByMonth = {};
  for (const mo of months) {
    const rows = await get(`/vault?from=${mo.from}&to=${mo.to}`);
    const list = Array.isArray(rows) ? rows : (rows.entries || rows.data || []);
    const bySource = {};
    for (const e of list) { const k = `${e.source || '?'}|${e.status || '?'}`; bySource[k] = bySource[k] || { count: 0, amount: 0 }; bySource[k].count++; bySource[k].amount += Number(e.amount) || 0; }
    fp.sections.vaultLogByMonth[mo.ym] = normalize({ count: list.length, bySource });
    process.stdout.write('.');
  }
  console.log(' ok');

  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(fp, null, 1));
  const leaves = Object.keys(flatten(fp.sections)).length;
  console.log(`written ${out} — ${leaves} figures, ${months.length} months (${firstYm} → ${months.at(-1).ym})`);
}

function compare(aFile, bFile) {
  const a = flatten(JSON.parse(fs.readFileSync(aFile, 'utf8')).sections);
  const b = flatten(JSON.parse(fs.readFileSync(bFile, 'utf8')).sections);
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const changed = [], added = [], removed = [];
  for (const k of keys) {
    if (!(k in a)) added.push(k); else if (!(k in b)) removed.push(k);
    else if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) changed.push([k, a[k], b[k]]);
  }
  const show = (list, fmt, cap = 60) => { list.slice(0, cap).forEach(x => console.log('  ' + fmt(x))); if (list.length > cap) console.log(`  … ${list.length - cap} more`); };
  console.log(`figures: before ${Object.keys(a).length} · after ${Object.keys(b).length}`);
  if (changed.length) { console.log(`\nCHANGED (${changed.length}):`); show(changed, ([k, x, y]) => `${k}: ${JSON.stringify(x)} → ${JSON.stringify(y)}`); }
  if (added.length) { console.log(`\nADDED (${added.length}):`); show(added, k => `${k} = ${JSON.stringify(b[k])}`); }
  if (removed.length) { console.log(`\nREMOVED (${removed.length}):`); show(removed, k => `${k} (was ${JSON.stringify(a[k])})`); }
  const same = !changed.length && !added.length && !removed.length;
  console.log(same ? '\nIDENTICAL — every figure matches.' : `\nDIFFERENT — ${changed.length} changed, ${added.length} added, ${removed.length} removed.`);
  process.exitCode = same ? 0 : 1;
}

const mode = process.argv[2];
if (mode === 'take') take().catch(e => { console.error('FAILED:', e.message); process.exitCode = 1; });
else if (mode === 'compare' && process.argv[3] && process.argv[4]) compare(process.argv[3], process.argv[4]);
else { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 12).join('\n')); process.exitCode = 2; }
