/**
 * One-off: automatic M-Pesa payments saved before the Kenya-time fix have
 * paymentDate / mpesaTransactionDate 3 hours late (M-Pesa's Kenya time was read
 * as UTC). Shift them back 3 hours. Run ONCE, right after the fix is deployed.
 *
 *   node scripts/fix-mpesa-timezone.js "2026-12-05T15:00:00Z"            # test run
 *   node scripts/fix-mpesa-timezone.js "2026-12-05T15:00:00Z" --apply    # write
 *
 * The argument is when the fix went live: only records saved before it change.
 * Each fixed record gets tzFixed: true, so running it again changes nothing.
 * Old values are written to an audit file before any change.
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');

const [, , cutoffArg, flag] = process.argv;
const APPLY = flag === '--apply';
const H3 = 3 * 3600 * 1000;

(async () => {
  const cutoff = new Date(cutoffArg);
  if (!cutoffArg || isNaN(cutoff)) throw new Error('Usage: node scripts/fix-mpesa-timezone.js <deploy time ISO> [--apply]');
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  try {
    const zp = client.db().collection('zakapayments');
    // Only records whose payment time is AFTER the time they were saved (impossible
    // unless stored 3h late), so correctly stored payments are never shifted
    const q = {
      recordedBy: 'M-Pesa System', mpesaTransactionDate: { $exists: true }, createdAt: { $lt: cutoff }, tzFixed: { $ne: true },
      $expr: { $gt: ['$mpesaTransactionDate', '$createdAt'] }
    };
    const docs = await zp.find(q).project({ mpesaReceipt: 1, paymentDate: 1, mpesaTransactionDate: 1, createdAt: 1 }).toArray();
    // Sanity: a payment cannot happen after it was saved; with the bug almost all are ~3h "in the future"
    const ahead = docs.filter(d => d.mpesaTransactionDate > d.createdAt).length;
    console.log(`Records to shift back 3 hours: ${docs.length} (${ahead} currently show a time after they were saved)`);
    if (docs[0]) {
      const d = docs[0];
      console.log(`e.g. ${d.mpesaReceipt}: ${d.mpesaTransactionDate.toISOString()} -> ${new Date(d.mpesaTransactionDate - H3).toISOString()} (saved ${d.createdAt.toISOString()})`);
    }
    if (!APPLY) { console.log('TEST RUN - nothing written. Add --apply.'); return; }

    const auditFile = path.join(process.cwd(), `..`, 'backups', `mpesa-timezone-audit-${Date.now()}.json`);
    fs.writeFileSync(auditFile, JSON.stringify(docs, null, 1));
    const ops = docs.map(d => ({
      updateOne: {
        filter: { _id: d._id, tzFixed: { $ne: true } },
        update: {
          $set: {
            mpesaTransactionDate: new Date(d.mpesaTransactionDate.getTime() - H3),
            ...(d.paymentDate && { paymentDate: new Date(d.paymentDate.getTime() - H3) }),
            tzFixed: true
          }
        }
      }
    }));
    let n = 0;
    for (let i = 0; i < ops.length; i += 500) n += (await zp.bulkWrite(ops.slice(i, i + 500))).modifiedCount;
    console.log(`Shifted ${n} records. Audit: ${auditFile}`);
  } finally {
    await client.close();
  }
})().catch(e => { console.error(e.message || e); process.exit(1); });
