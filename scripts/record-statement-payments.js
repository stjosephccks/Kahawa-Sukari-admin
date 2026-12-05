/**
 * Record zaka payments that are in the M-Pesa paybill statement but not in the
 * system (mostly before the automatic link went live on 4 Sep 2026).
 *
 *   node scripts/record-statement-payments.js statement.json PLAN_OUT.json            # test run
 *   node scripts/record-statement-payments.js statement.json PLAN_OUT.json --apply    # write
 *   node scripts/record-statement-payments.js --undo <batchId> --yes
 *
 * statement.json: [{ receipt, time: "27-08-2026 14:37:25" (Kenya time), acc, payer, details, sheet }]
 *
 * For each statement payment:
 *   in-system        receipt already recorded                        -> nothing
 *   in-unmatched     waiting in Unmatched M-Pesa                     -> nothing (process it there)
 *   add              zaka number found, month(s) not yet recorded    -> new M-Pesa record(s)
 *   upgrade          month only ticked from the register book        -> that book tick becomes this M-Pesa payment
 *   review-*         anything uncertain                              -> listed, not written
 * Month: from the reference, otherwise the month it was paid in.
 * Amount: the statement export has no amounts, so amount stays empty.
 * No SMS is sent. Every write is in the audit file and carries importBatch.
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');
const { parseBillRef } = require('../lib/utils/billRefParser');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const args = process.argv.slice(2);
const strip = (z) => String(z).trim().replace(/^0+/, '') || '0';
const variants = (z) => { const u = strip(z); return [...new Set([String(z).trim(), u, u.padStart(3, '0'), u.padStart(4, '0')])]; };
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const methodOf = (p) => p.paymentMethod || (p.mpesaReceipt ? 'mpesa' : 'cash');

(async () => {
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db();
  const zp = db.collection('zakapayments');
  try {
    if (args[0] === '--undo') {
      const batch = args[1];
      const auditFile = args[2] && args[2] !== '--yes' ? args[2] : null;
      const q = { importBatch: batch };
      console.log(`${await zp.countDocuments(q)} records in batch ${batch}.`);
      if (!args.includes('--yes')) { console.log('Add --yes to remove them (and restore upgraded book ticks from the audit file given as 3rd argument).'); return; }
      await zp.deleteMany(q);
      if (auditFile) {
        const audit = JSON.parse(fs.readFileSync(auditFile, 'utf8'));
        const restore = audit.filter(a => a.replaced).map(a => ({ ...a.replaced, _id: undefined }));
        for (const r of restore) { delete r._id; await zp.insertOne({ ...r, createdAt: new Date(r.createdAt), updatedAt: new Date(), paymentDate: new Date(r.paymentDate) }); }
        console.log(`Restored ${restore.length} book ticks.`);
      }
      return;
    }

    const [listFile, planFile] = args;
    const APPLY = args.includes('--apply');
    if (!listFile || !planFile) throw new Error('Usage: node scripts/record-statement-payments.js <statement.json> <plan-out.json> [--apply]');
    const rows = JSON.parse(fs.readFileSync(listFile, 'utf8'));

    const members = new Map();
    for (const m of await db.collection('zakas').find({}, { projection: { zakaNumber: 1, fullName: 1 } }).toArray()) {
      const k = strip(m.zakaNumber); members.set(k, members.has(k) ? 'DUPLICATE' : m);
    }
    const unmatched = new Map((await db.collection('unmatchedmpesapayments').find({}, { projection: { transID: 1, manuallyProcessed: 1, archived: 1 } }).toArray()).map(u => [u.transID, u]));

    // Load all payments once (one query instead of thousands)
    const allPays = await zp.find({}, { projection: { zakaNumber: 1, zakaMember: 1, month: 1, year: 1, paymentMethod: 1, mpesaReceipt: 1, amount: 1, createdAt: 1, recordedBy: 1, paymentDate: 1, notes: 1, importBatch: 1, smsSent: 1, smsStatus: 1, updatedAt: 1 } }).toArray();
    const byReceipt = new Map();
    for (const x of allPays) if (x.mpesaReceipt) byReceipt.set(x.mpesaReceipt.replace(/-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/, ''), x);
    const byMemberMonth = new Map();
    for (const x of allPays) {
      for (const key of [`id:${x.zakaMember}`, `z:${strip(x.zakaNumber)}`]) {
        const k = `${key}|${x.year}|${x.month}`;
        if (!byMemberMonth.has(k)) byMemberMonth.set(k, new Map());
        byMemberMonth.get(k).set(String(x._id), x);
      }
    }
    const findExisting = (member, year, months) => {
      const found = new Map();
      for (const mo of months) for (const key of [`id:${member._id}`, `z:${strip(member.zakaNumber)}`]) {
        for (const [id, x] of byMemberMonth.get(`${key}|${year}|${mo}`) || []) found.set(id, x);
      }
      return [...found.values()];
    };

    const batch = `statement-${new Date().toISOString().slice(0, 10)}-${Date.now().toString(36)}`;
    const plan = [];
    for (const r of rows) {
      const item = { receipt: r.receipt, time: r.time, acc: r.acc, payer: r.payer, sheet: r.sheet };
      const inSys = byReceipt.get(r.receipt);
      if (inSys) { plan.push({ ...item, action: 'in-system', note: `zaka ${inSys.zakaNumber} ${inSys.month} ${inSys.year}` }); continue; }
      const u = unmatched.get(r.receipt);
      if (u && !u.archived && !u.manuallyProcessed) { plan.push({ ...item, action: 'in-unmatched', note: 'waiting in Unmatched M-Pesa - process it there' }); continue; }

      const m = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})/.exec(r.time || '');
      if (!m) { plan.push({ ...item, action: 'review-bad-time' }); continue; }
      const paidAt = new Date(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6]}+03:00`);
      const paidMonth = MONTHS[parseInt(m[2], 10) - 1], paidYear = parseInt(m[3], 10);

      const p = parseBillRef(r.acc || '');
      if (/th?a?nks?g|thksg|dsgn?d|sadaka|offering|harambee|building|pledge/i.test(r.acc || '')) { plan.push({ ...item, action: 'review-not-zaka', note: 'reference looks like another collection, not zaka' }); continue; }
      if (!p.zakaNumber) { plan.push({ ...item, action: 'review-no-zaka-number', note: u?.archived ? 'archived in Unmatched M-Pesa' : '' }); continue; }
      if (/^\d+$/.test(p.zakaNumber) && parseInt(p.zakaNumber, 10) > 3608) { plan.push({ ...item, zakaNumber: p.zakaNumber, action: 'review-outside-books', note: 'number not in any register book (e.g. test payments)' }); continue; }
      const bigNumbers = ((r.acc || '').match(/\d{3,}/g) || []).filter(n => !/^20\d\d$/.test(n));
      if (/\d\s*(&|\+|\band\b)\s*\d/i.test(r.acc || '')) bigNumbers.push('(two numbers joined by &)');
      if (bigNumbers.length > 1 || bigNumbers.includes('(two numbers joined by &)')) { plan.push({ ...item, action: 'review-two-numbers', note: `more than one number in the reference: ${bigNumbers.join(', ')}` }); continue; }
      const member = members.get(strip(p.zakaNumber));
      if (!member) { plan.push({ ...item, zakaNumber: p.zakaNumber, action: 'review-no-member' }); continue; }
      if (member === 'DUPLICATE') { plan.push({ ...item, zakaNumber: p.zakaNumber, action: 'review-duplicate-member' }); continue; }
      const months = p.months && p.months.length ? p.months : [paidMonth];
      const year = p.year || paidYear;

      const existing = findExisting(member, year, months);
      // Another M-Pesa payment (different receipt) in the same month is a separate payment: add it.
      // A cash/cheque/bank entry might be this same money typed in by hand: ask a person.
      const other = existing.filter(e => !['register', 'mpesa'].includes(methodOf(e)));
      if (other.length) {
        plan.push({ ...item, zakaNumber: member.zakaNumber, member: member.fullName, months, year, action: 'review-month-already-recorded',
          note: other.map(e => `${e.month}: ${methodOf(e)}${e.mpesaReceipt ? ' ' + e.mpesaReceipt : ''}${e.amount != null ? ' KES ' + e.amount : ''} (recorded ${e.createdAt ? e.createdAt.toISOString().slice(0, 10) : '?'} by ${e.recordedBy || '?'})`).join('; ') });
        continue;
      }
      const docs = months.map((mo) => ({
        zakaNumber: member.zakaNumber,
        zakaMember: member._id,
        month: mo,
        year,
        amount: null,
        paymentMethod: 'mpesa',
        mpesaReceipt: months.length > 1 ? `${r.receipt}-${mo.slice(0, 3)}` : r.receipt,
        mpesaTransactionDate: paidAt,
        mpesaPaybillNumber: '527517',
        paymentDate: paidAt,
        notes: `Recorded from the M-Pesa statement (paid ${r.time}, ref "${r.acc}", ${r.payer}); amount not in the statement export (batch ${batch})`,
        recordedBy: 'Statement import',
        smsSent: false,
        smsStatus: 'pending',
        importBatch: batch,
        createdAt: new Date(),
        updatedAt: new Date()
      }));
      const replaces = existing.filter(e => methodOf(e) === 'register');
      const extra = existing.some(e => methodOf(e) === 'mpesa');
      plan.push({ ...item, zakaNumber: member.zakaNumber, member: member.fullName, months, year,
        action: replaces.length ? 'upgrade' : extra ? 'add-extra' : 'add', docs, replaces,
        note: extra ? 'member also has another M-Pesa payment for this month' : '' });
    }

    const count = plan.reduce((a, x) => ({ ...a, [x.action]: (a[x.action] || 0) + 1 }), {});
    console.log(`Statement payments: ${rows.length}`, count);
    fs.writeFileSync(planFile, JSON.stringify(plan.map(({ docs, replaces, ...x }) => ({ ...x, newRecords: docs ? docs.length : 0, replacesBookTicks: replaces ? replaces.length : 0 })), null, 1));
    const ex = plan.find(x => x.receipt === 'UHRLN48NN4');
    if (ex) console.log('UHRLN48NN4 (JAMES KARUMBA, 004):', ex.action, ex.months || '', ex.year || '', ex.note || '');
    if (!APPLY) { console.log(`TEST RUN - nothing written. Plan: ${planFile}`); return; }

    const auditFile = path.join(path.dirname(path.resolve(planFile)), `${batch}-audit.json`);
    const audit = [];
    let added = 0, upgraded = 0;
    for (const x of plan.filter(x => ['add', 'add-extra', 'upgrade'].includes(x.action))) {
      // re-check right before writing
      if (await zp.findOne({ $or: [{ mpesaReceipt: x.receipt }, { mpesaReceipt: { $regex: `^${esc(x.receipt)}-` } }] })) continue;
      for (const old of x.replaces) audit.push({ receipt: x.receipt, replaced: old });
      audit.push({ receipt: x.receipt, inserted: x.docs });
      fs.writeFileSync(auditFile, JSON.stringify(audit, null, 1));
      const session = client.startSession();
      try {
        await session.withTransaction(async () => {
          if (x.replaces.length) await zp.deleteMany({ _id: { $in: x.replaces.map(o => o._id) }, paymentMethod: 'register' }, { session });
          await zp.insertMany(x.docs, { session });
        });
      } finally { await session.endSession(); }
      if (x.action === 'upgrade') upgraded++; else added++;
    }
    console.log(`DONE. Batch ${batch}: ${added} added, ${upgraded} book ticks upgraded to M-Pesa. Audit: ${auditFile}`);
    console.log(`Undo: node scripts/record-statement-payments.js --undo ${batch} "${auditFile}" --yes`);
  } finally {
    await client.close();
  }
})().catch(e => { console.error(e.message || e); process.exit(1); });
