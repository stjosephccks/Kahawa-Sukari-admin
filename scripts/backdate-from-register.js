/**
 * Backdate zaka payments from the hard-copy register books (scanned and
 * reviewed in the Phase 1 workbook, sheet "TO BACKDATE").
 *
 *   node scripts/backdate-from-register.js list.json                # test run: shows what would be added, writes nothing
 *   node scripts/backdate-from-register.js list.json --apply        # adds the records
 *   node scripts/backdate-from-register.js --undo <batchId>         # removes everything one batch added
 *
 * list.json: [{ zakaNumber: "0694", year: 2025, month: "January", book: 1, page: 17 }, ...]
 *
 * Each record is saved as:
 *   paymentMethod 'register', amount null (the book has no amounts),
 *   paymentDate = 1st of the month paid for (East Africa Time),
 *   smsSent false (no SMS is sent; the weekly reminder only covers cash),
 *   importBatch = batch id (for undo), notes = book/page it came from.
 *
 * Safety:
 * - Skips a month the member already has ANY payment for (checked again right
 *   before writing, so nothing recorded meanwhile is duplicated).
 * - Skips numbers with no member, or more than one member with that number.
 * - Writes the full list of new records to an audit file BEFORE inserting.
 * - Refuses to run if zakapayments has a unique index that would clash with
 *   records that have no M-Pesa receipt.
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const args = process.argv.slice(2);
const UNDO = args[0] === '--undo';
const APPLY = args.includes('--apply');
const strip = (z) => String(z).trim().replace(/^0+/, '') || '0';
const variants = (z) => {
  const u = strip(z);
  return [...new Set([String(z).trim(), u, u.padStart(3, '0'), u.padStart(4, '0')])];
};

(async () => {
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db();
  const zp = db.collection('zakapayments');
  const zakas = db.collection('zakas');

  try {
    if (UNDO) {
      const batch = args[1];
      if (!batch) throw new Error('Usage: --undo <batchId>');
      const q = { importBatch: batch, paymentMethod: 'register' };
      const n = await zp.countDocuments(q);
      if (!args.includes('--yes')) {
        console.log(`${n} records in batch ${batch}. Re-run with --yes to remove them.`);
        return;
      }
      const r = await zp.deleteMany(q);
      console.log(`Removed ${r.deletedCount} records of batch ${batch}.`);
      return;
    }

    const listFile = args[0];
    if (!listFile) throw new Error('Usage: node scripts/backdate-from-register.js <list.json> [--apply]');
    const list = JSON.parse(fs.readFileSync(listFile, 'utf8'));

    const clash = (await zp.indexes()).find(i => i.unique && !i.sparse && i.key.mpesaReceipt);
    if (clash) throw new Error(`Unique index ${clash.name} on mpesaReceipt would reject records without a receipt. Stopping.`);

    // Validate the list
    const problems = [];
    for (const r of list) {
      if (!MONTHS.includes(r.month)) problems.push(`bad month ${JSON.stringify(r)}`);
      if (!Number.isInteger(r.year) || r.year < 2020) problems.push(`bad year ${JSON.stringify(r)}`);
      if (!/^\d+$/.test(String(r.zakaNumber).trim())) problems.push(`bad zaka number ${JSON.stringify(r)}`);
    }
    if (problems.length) throw new Error(`List has problems:\n${problems.slice(0, 20).join('\n')}`);

    // Members, by number without leading zeros
    const members = new Map();
    for (const m of await zakas.find({}, { projection: { zakaNumber: 1, fullName: 1 } }).toArray()) {
      const k = strip(m.zakaNumber);
      members.set(k, members.has(k) ? 'DUPLICATE' : m);
    }

    // Existing payments for the years in the list (any type)
    const years = [...new Set(list.map(r => r.year))];
    const existingKeys = async () => {
      const set = new Set();
      const cur = zp.find({ year: { $in: years } }, { projection: { zakaNumber: 1, zakaMember: 1, month: 1, year: 1 } });
      for await (const p of cur) {
        set.add(`${strip(p.zakaNumber)}|${p.year}|${p.month}`);
        if (p.zakaMember) set.add(`id:${p.zakaMember}|${p.year}|${p.month}`);
      }
      return set;
    };
    let existing = await existingKeys();

    const batch = `register-${new Date().toISOString().slice(0, 10)}-${Date.now().toString(36)}`;
    const now = new Date();
    const plan = [];
    const skipped = { alreadyPaid: [], noMember: [], duplicateMember: [], repeatedInList: [] };
    const seen = new Set();
    for (const r of list) {
      const k = strip(r.zakaNumber);
      const key = `${k}|${r.year}|${r.month}`;
      if (seen.has(key)) { skipped.repeatedInList.push(key); continue; }
      seen.add(key);
      const m = members.get(k);
      if (!m) { skipped.noMember.push(key); continue; }
      if (m === 'DUPLICATE') { skipped.duplicateMember.push(key); continue; }
      if (existing.has(key) || existing.has(`id:${m._id}|${r.year}|${r.month}`)) { skipped.alreadyPaid.push(key); continue; }
      const mi = MONTHS.indexOf(r.month);
      plan.push({
        zakaNumber: m.zakaNumber,
        zakaMember: m._id,
        month: r.month,
        year: r.year,
        amount: null,
        paymentMethod: 'register',
        // 1st of the month paid for, 00:00 East Africa Time
        paymentDate: new Date(Date.UTC(r.year, mi, 1) - 3 * 3600 * 1000),
        notes: `Backdated from hard-copy zaka register${r.book ? ` book ${r.book} page ${r.page}` : ''} (batch ${batch})`,
        recordedBy: 'Register import',
        smsSent: false,
        smsStatus: 'pending',
        importBatch: batch,
        createdAt: now,
        updatedAt: now
      });
    }

    const byYear = plan.reduce((a, p) => ({ ...a, [p.year]: (a[p.year] || 0) + 1 }), {});
    console.log(`List: ${list.length} member-months`);
    console.log(`To add: ${plan.length}  ${JSON.stringify(byYear)}  for ${new Set(plan.map(p => p.zakaNumber)).size} members`);
    for (const [why, keys] of Object.entries(skipped)) {
      if (keys.length) console.log(`Skipped (${why}): ${keys.length}  e.g. ${keys.slice(0, 8).join(', ')}`);
    }
    const sample = plan.filter(p => strip(p.zakaNumber) === '694');
    if (sample.length) console.log(`Example, zaka 0694: ${sample.map(p => `${p.month.slice(0, 3)} ${p.year}`).join(', ')}`);

    if (!APPLY) {
      console.log('\nTEST RUN - nothing was written. Add --apply to add these records.');
      return;
    }

    // Audit BEFORE writing
    const auditFile = path.join(path.dirname(path.resolve(listFile)), `${batch}-audit.json`);
    fs.writeFileSync(auditFile, JSON.stringify({ batch, createdAt: now, records: plan }, null, 1));

    // Re-check right before writing in case payments were recorded meanwhile
    existing = await existingKeys();
    const toInsert = plan.filter(p => !existing.has(`${strip(p.zakaNumber)}|${p.year}|${p.month}`) &&
      !existing.has(`id:${p.zakaMember}|${p.year}|${p.month}`));
    if (toInsert.length !== plan.length) console.log(`${plan.length - toInsert.length} recorded meanwhile - left out.`);

    let inserted = 0;
    for (let i = 0; i < toInsert.length; i += 500) {
      const r = await zp.insertMany(toInsert.slice(i, i + 500), { ordered: true });
      inserted += r.insertedCount;
      process.stdout.write(`\rInserted ${inserted}/${toInsert.length}`);
    }
    console.log(`\nDONE. Batch ${batch}: ${inserted} records added. Audit: ${auditFile}`);
    console.log(`To undo: node scripts/backdate-from-register.js --undo ${batch} --yes`);
  } finally {
    await client.close();
  }
})().catch(e => { console.error(e.message || e); process.exit(1); });
