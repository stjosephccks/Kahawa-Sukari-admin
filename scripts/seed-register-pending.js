/**
 * Load hard-copy register ticks for zaka numbers that have NO member in the
 * system into registerpendingticks, so they are highlighted on the Zaka
 * Register page until the member is registered (or the ticks are dismissed).
 *
 *   node scripts/seed-register-pending.js list.json            # test run
 *   node scripts/seed-register-pending.js list.json --apply    # write
 *
 * list.json: [{ zakaNumber: "0077", year: 2025, month: "October", book: 1, page: 2 }, ...]
 * Existing entries are never changed (insert-only), so re-running is safe.
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const { MongoClient } = require('mongodb');

const [, , listFile, flag] = process.argv;
const APPLY = flag === '--apply';
const strip = (z) => String(z).trim().replace(/^0+/, '') || '0';

(async () => {
  if (!listFile) throw new Error('Usage: node scripts/seed-register-pending.js <list.json> [--apply]');
  const list = JSON.parse(fs.readFileSync(listFile, 'utf8'));
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  try {
    const db = client.db();
    const col = db.collection('registerpendingticks');
    const members = new Set((await db.collection('zakas').find({}, { projection: { zakaNumber: 1 } }).toArray()).map(m => strip(m.zakaNumber)));

    const hasMember = list.filter(t => members.has(strip(t.zakaNumber)));
    const todo = list.filter(t => !members.has(strip(t.zakaNumber)));
    console.log(`${list.length} ticks for ${new Set(list.map(t => t.zakaNumber)).size} numbers`);
    if (hasMember.length) console.log(`Skipped ${hasMember.length}: number now has a member (${[...new Set(hasMember.map(t => t.zakaNumber))].join(', ')}) - backdate those instead`);
    console.log(`To load: ${todo.length} ticks for ${new Set(todo.map(t => t.zakaNumber)).size} numbers`);
    if (!APPLY) { console.log('TEST RUN - nothing written. Add --apply.'); return; }

    await col.createIndex({ zakaNumber: 1, year: 1, month: 1 }, { unique: true });
    await col.createIndex({ status: 1 });
    const now = new Date();
    const r = await col.bulkWrite(todo.map(t => ({
      updateOne: {
        filter: { zakaNumber: t.zakaNumber, year: t.year, month: t.month },
        update: { $setOnInsert: { zakaNumber: t.zakaNumber, year: t.year, month: t.month, book: t.book, page: t.page, status: 'pending', createdAt: now, updatedAt: now } },
        upsert: true
      }
    })));
    console.log(`Loaded ${r.upsertedCount} new (${todo.length - r.upsertedCount} were already there).`);
  } finally {
    await client.close();
  }
})().catch(e => { console.error(e.message || e); process.exit(1); });
