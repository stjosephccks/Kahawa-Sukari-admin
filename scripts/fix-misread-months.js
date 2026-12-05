/**
 * One-off correction: re-file automatically recorded M-Pesa zaka payments that
 * were saved under the wrong month(s) (or member) because the old BillRef
 * parser misread names like John/Mary/Martha/Paul as months.
 *
 *   node scripts/fix-misread-months.js corrections.json            # dry run: shows changes, writes nothing
 *   node scripts/fix-misread-months.js corrections.json --apply    # makes the changes
 *
 * corrections.json: [{ transID, ref, zakaNumber, months[], year, total, expectSaved[], expectZaka, note?, reason? }]
 *
 * Safety:
 * - Each transaction is only changed if its current records still match
 *   exactly what was reviewed (expectZaka + expectSaved); otherwise skipped.
 * - Old records are written to an audit file before any change.
 * - Delete-old + insert-new runs in a MongoDB transaction per payment.
 * - No SMS is sent. Amount totals are preserved.
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');

const [, , listFile, flag] = process.argv;
const APPLY = flag === '--apply';
if (!listFile) {
  console.error('Usage: node scripts/fix-misread-months.js <corrections.json> [--apply]');
  process.exit(1);
}
const corrections = JSON.parse(fs.readFileSync(listFile, 'utf8'));
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const variants = (z) => {
  const s = String(z).trim(); const u = s.replace(/^0+/, '');
  return [...new Set([s, u, u.padStart(3, '0'), u.padStart(4, '0')])].filter(Boolean);
};
const today = new Date().toISOString().slice(0, 10);

(async () => {
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db();
  const zp = db.collection('zakapayments');
  const zakas = db.collection('zakas');

  const audit = [];
  const auditFile = path.join(path.dirname(path.resolve(listFile)), `corrections-audit-${Date.now()}.json`);
  const summary = { planned: 0, applied: 0, skipped: 0 };

  for (const c of corrections) {
    const old = await zp.find({
      $or: [{ mpesaReceipt: c.transID }, { mpesaReceipt: { $regex: `^${escapeRegex(c.transID)}-` } }]
    }).toArray();
    const savedNow = old.map(d => `${d.month} ${d.year}`).sort();
    const zakaNow = old[0] && old[0].zakaNumber;

    if (old.length === 0 || JSON.stringify(savedNow) !== JSON.stringify([...c.expectSaved].sort()) || String(zakaNow) !== String(c.expectZaka)) {
      console.log(`SKIP ${c.transID}: records changed since review (now: zaka ${zakaNow}, ${savedNow.join(', ') || 'none'})`);
      summary.skipped++;
      continue;
    }

    const member = await zakas.findOne({ zakaNumber: { $in: variants(c.zakaNumber) } });
    if (!member) {
      console.log(`SKIP ${c.transID}: zaka member ${c.zakaNumber} not found`);
      summary.skipped++;
      continue;
    }

    // Split the total over the months; the last month absorbs any rounding cent
    const per = Math.floor((c.total / c.months.length) * 100) / 100;
    const amounts = c.months.map((_, i) =>
      i === c.months.length - 1 ? Math.round((c.total - per * (c.months.length - 1)) * 100) / 100 : per);

    const base = old.sort((a, b) => a.createdAt - b.createdAt)[0];
    const was = `zaka ${zakaNow}: ${savedNow.join(', ')}`;
    const newDocs = c.months.map((m, i) => {
      const { _id, month, year, amount, mpesaReceipt, notes, zakaNumber, zakaMember, ...rest } = base;
      return {
        ...rest,
        zakaNumber: member.zakaNumber,
        zakaMember: member._id,
        month: m,
        year: c.year,
        amount: amounts[i],
        mpesaReceipt: c.months.length > 1 ? `${c.transID}-${m.substring(0, 3)}` : c.transID,
        notes: `${notes || ''} | Corrected ${today}: was recorded as ${was} (${c.reason || `reference "${c.ref}" misread`})`.replace(/^ \| /, ''),
        updatedAt: new Date()
      };
    });

    summary.planned++;
    console.log(`${APPLY ? 'FIX ' : 'PLAN'} ${c.transID} "${c.ref}"\n     was: ${was} (KES ${old.map(d => d.amount).join(' + ')})` +
      `\n     now: zaka ${member.zakaNumber} ${member.fullName}: ${newDocs.map(d => `${d.month} ${d.year} KES ${d.amount}`).join(', ')}` +
      (c.note ? `\n     note: ${c.note}` : ''));

    if (!APPLY) continue;

    // Save the before/after BEFORE changing anything, so a crash can't lose it
    audit.push({ transID: c.transID, before: old, after: newDocs });
    fs.writeFileSync(auditFile, JSON.stringify(audit, null, 1));
    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        await zp.deleteMany({ _id: { $in: old.map(d => d._id) } }, { session });
        await zp.insertMany(newDocs, { session });
      });
      summary.applied++;
    } finally {
      await session.endSession();
    }
  }

  if (APPLY && audit.length) console.log(`\nAudit of before/after records: ${auditFile}`);
  console.log(`\n${APPLY ? 'APPLIED' : 'DRY RUN (nothing written)'}:`, summary);
  await client.close();
})().catch(e => { console.error(e); process.exit(1); });
