const mongoose = require('mongoose');
const { parseMpesaTime } = require('./utils/mpesaDate');

/**
 * Payments made from the website pay page: add the name the person typed.
 * Matched by the M-Pesa receipt; for "NEW ZAKA" payments (no zaka number) also by amount and time,
 * in case the result call that carries the receipt never reached the website.
 */
async function addPayPageNames(payments) {
  const col = mongoose.connection.db.collection('payrequests');
  const byReceipt = new Map(
    (await col.find({ mpesaReceipt: { $in: payments.map(p => p.transID) } }, { projection: { mpesaReceipt: 1, memberName: 1, zakaNumber: 1, smsStatus: 1, smsSentAt: 1 } }).toArray())
      .map(r => [r.mpesaReceipt, r])
  );
  const out = [];
  for (const p of payments) {
    const obj = p.toObject();
    let r = byReceipt.get(p.transID);
    if (!r && p.billRefNumber === 'NEW ZAKA') {
      const paidAt = parseMpesaTime(p.transTime);
      if (paidAt) {
        const near = await col.find({
          accountReference: 'NEW ZAKA', status: 'success', totalAmount: p.transAmount,
          createdAt: { $gte: new Date(paidAt.getTime() - 15 * 60 * 1000), $lte: new Date(paidAt.getTime() + 2 * 60 * 1000) }
        }, { projection: { memberName: 1, zakaNumber: 1, smsStatus: 1, smsSentAt: 1 } }).limit(2).toArray();
        if (near.length === 1) r = near[0];
      }
    }
    if (r) obj.payPage = { name: r.memberName, noZaka: r.zakaNumber === 'NONE', smsStatus: r.smsStatus || null, smsSentAt: r.smsSentAt || null };
    out.push(obj);
  }
  return out;
}

// Escape user input so it is matched literally inside a regex
const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = { addPayPageNames };
