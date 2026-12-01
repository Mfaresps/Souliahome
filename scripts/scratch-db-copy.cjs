#!/usr/bin/env node
'use strict';
// Copies a local database into a scratch database ON THE SAME MongoDB server (server-side $merge,
// indexes recreated), so the compiled API can be started against it for checks that must never
// touch the working copy. Refuses any target not named soulia_scratch_* and any non-loopback server.
//
//   node scripts/scratch-db-copy.cjs <sourceUri> <targetDbName>     e.g.
//   node scripts/scratch-db-copy.cjs "mongodb://127.0.0.1:27018/soulia?replicaSet=souliaDev" soulia_scratch_fp
const path = require('node:path');
const { createRequire } = require('node:module');
const { MongoClient } = createRequire(path.resolve(__dirname, '../backend/package.json'))('mongodb');

(async () => {
  const [sourceUri, target] = process.argv.slice(2);
  if (!sourceUri || !target) throw new Error('usage: scratch-db-copy.cjs <sourceUri> <targetDbName>');
  if (!/^soulia_scratch_[a-z0-9_]+$/.test(target)) throw new Error('target must be named soulia_scratch_<name>');
  const u = new URL(sourceUri);
  if (!['127.0.0.1', 'localhost'].includes(u.hostname) || u.username) throw new Error('loopback, unauthenticated source only');
  const client = await MongoClient.connect(sourceUri, { serverSelectionTimeoutMS: 8000 });
  try {
    const src = client.db(), dst = client.db(target);
    if (src.databaseName === target) throw new Error('source and target are the same database');
    await dst.dropDatabase();
    const cols = (await src.listCollections({}, { nameOnly: true }).toArray()).filter(c => c.type === 'collection' && !c.name.startsWith('system.')).map(c => c.name).sort();
    let docs = 0;
    for (const name of cols) {
      await src.collection(name).aggregate([{ $match: {} }, { $merge: { into: { db: target, coll: name }, whenMatched: 'fail', whenNotMatched: 'insert' } }]).toArray();
      const n = await dst.collection(name).countDocuments(); docs += n;
      const idx = (await src.collection(name).listIndexes().toArray()).filter(i => i.name !== '_id_').map(({ v, ns, ...spec }) => spec);
      if (idx.length) await dst.collection(name).createIndexes(idx.map(({ key, ...opts }) => ({ key, ...opts })));
      process.stdout.write(`${name} ${n}\n`);
    }
    console.log(`copied ${cols.length} collections, ${docs} documents → ${target}`);
  } finally { await client.close(); }
})().catch(e => { console.error('FAILED:', e.message); process.exitCode = 1; });
