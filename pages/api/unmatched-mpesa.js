import { mongooseConnect } from '@/lib/mongoose';
import { UnmatchedMpesaPayment } from '@/models/UnmatchedMpesaPayment';
import { Zaka } from '@/models/Zaka';
import { ZakaPayment } from '@/models/ZakaPayment';
import { requireAdmin } from '@/lib/auth';
import { MpesaCallbackLog } from '@/models/MpesaCallbackLog';
import { findPaidMonths, refuseIfAlreadyPaid } from '@/lib/paidMonths';
import { addPayPageNames } from '@/lib/payPageNames';

// Escape user input so it is matched literally inside a regex
const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export default async function handle(req, res) {
  const { method } = req;

  try {
    await mongooseConnect();

    // All methods require authentication
    const user = await requireAdmin(req, res);
    if (!user) return; // requireAdmin already sent the 401/403 response

    if (method === "GET") {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 50;
      const manuallyProcessed = req.query.manuallyProcessed || '';
      const ref = (req.query.ref || '').trim();
      const search = (req.query.search || '').trim();
      const paybillSource = req.query.paybillSource || '';
      const showArchived = req.query.archived === 'true';

      // Archived records are hidden unless explicitly requested
      let query = showArchived ? { archived: true } : { archived: { $ne: true } };
      if (manuallyProcessed !== '') {
        query.manuallyProcessed = manuallyProcessed === 'true';
      }

      // Filter by the Ref # (BillRefNumber) the payer typed, case-insensitive "contains"
      if (ref) {
        query.billRefNumber = { $regex: escapeRegex(ref), $options: 'i' };
      }

      if (paybillSource) {
        query.paybillSource = paybillSource;
      }

      // General search across all records (not just the loaded page)
      if (search) {
        const rx = { $regex: escapeRegex(search), $options: 'i' };
        query.$or = [
          { transID: rx },
          { msisdn: rx },
          { billRefNumber: rx },
          { reason: rx }
        ];
      }

      const total = await UnmatchedMpesaPayment.countDocuments(query);
      const payments = await UnmatchedMpesaPayment.find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit);

      // Safaricom confirmations that failed or got stuck mid-processing
      const mpesaService = require('../../lib/mpesaService');
      const callbackIssues = await MpesaCallbackLog.countDocuments(mpesaService.stuckCallbackQuery());

      return res.json({
        payments: await addPayPageNames(payments),
        callbackIssues,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      });
    }

    if (method === "POST") {
      const mpesaService = require('../../lib/mpesaService');
      const adminName = req.session?.user?.name || user.name || user.email || 'Admin';

      // Move stuck/failed Safaricom confirmations into this list
      if (req.body?.action === 'recoverCallbacks') {
        const summary = await mpesaService.recoverStuckCallbacks();
        return res.json({ message: 'Recovery finished', ...summary });
      }

      // Restore archived records
      if (req.body?.action === 'restore') {
        const ids = Array.isArray(req.body.ids) ? req.body.ids.filter(Boolean) : [];
        if (ids.length === 0) {
          return res.status(400).json({ error: "No IDs provided to restore" });
        }
        const result = await UnmatchedMpesaPayment.updateMany(
          { _id: { $in: ids }, archived: true },
          { $set: { archived: false }, $unset: { archivedBy: 1, archivedAt: 1 } }
        );
        return res.json({ message: `${result.modifiedCount} payment(s) restored`, restoredCount: result.modifiedCount });
      }

      const { _id, assignedZakaNumber, assignedMonth, assignedMonths, assignedYear } = req.body;
      // SMS is sent unless the admin explicitly chose not to
      const sendSms = req.body.sendSms !== false && req.body.sendSms !== 'false';

      if (!_id || !assignedZakaNumber || (!assignedMonth && (!assignedMonths || assignedMonths.length === 0)) || !assignedYear) {
        return res.status(400).json({
          error: "Required fields: _id, assignedZakaNumber, assignedMonth (or assignedMonths), assignedYear"
        });
      }

      // Find the unmatched payment
      const unmatchedPayment = await UnmatchedMpesaPayment.findById(_id);
      if (!unmatchedPayment) {
        return res.status(404).json({ error: "Unmatched payment not found" });
      }

      if (unmatchedPayment.manuallyProcessed) {
        return res.status(400).json({ error: "Payment has already been manually processed" });
      }
      if (unmatchedPayment.archived) {
        return res.status(400).json({ error: "Payment is archived. Restore it before processing." });
      }

      // Find the zaka member using variants (e.g. "0435" -> ["0435", "435"])
      const zakaVariants = mpesaService.getZakaVariants(assignedZakaNumber);
      const zakaMember = await Zaka.findOne({ zakaNumber: { $in: zakaVariants } });
      if (!zakaMember) {
        return res.status(404).json({ error: "Zaka member not found" });
      }

      // Normalize target months into an array
      let monthsList = [];
      if (Array.isArray(assignedMonths) && assignedMonths.length > 0) {
        monthsList = assignedMonths;
      } else if (typeof assignedMonth === 'string' && assignedMonth.includes(',')) {
        monthsList = assignedMonth.split(',').map(m => m.trim()).filter(Boolean);
      } else if (assignedMonth) {
        monthsList = [assignedMonth];
      }

      const validMonths = ['January', 'February', 'March', 'April', 'May', 'June',
        'July', 'August', 'September', 'October', 'November', 'December'];
      monthsList = monthsList.map(m => {
        const t = String(m).trim().toLowerCase();
        return validMonths.find(v => v.toLowerCase() === t) || String(m).trim();
      });
      const badMonth = monthsList.find(m => !validMonths.includes(m));
      if (badMonth) {
        return res.status(400).json({ error: `"${badMonth}" is not a valid month. Use full names, e.g. August, September` });
      }

      // Never record the same M-Pesa transaction twice
      const alreadyInZaka = await ZakaPayment.exists({
        $or: [
          { mpesaReceipt: unmatchedPayment.transID },
          { mpesaReceipt: { $regex: `^${escapeRegex(unmatchedPayment.transID)}-` } }
        ]
      });
      if (alreadyInZaka) {
        return res.status(409).json({ error: "This M-Pesa transaction is already recorded in Zaka Payments" });
      }

      // Month(s) already paid by this member? Ask the admin to confirm first.
      const alreadyPaid = await findPaidMonths({
        memberId: zakaMember._id, zakaVariants, year: assignedYear, months: monthsList
      });
      if (refuseIfAlreadyPaid(res, {
        paid: alreadyPaid, member: zakaMember, year: assignedYear, confirmed: req.body.confirmPaidMonths === true
      })) return;

      // Atomically claim the record: a double-click or a second admin gets
      // "already processed" instead of creating duplicate payments
      const claimed = await UnmatchedMpesaPayment.findOneAndUpdate(
        { _id, manuallyProcessed: { $ne: true }, archived: { $ne: true } },
        { $set: { manuallyProcessed: true, processedBy: adminName, processedAt: new Date() } },
        { new: true }
      );
      if (!claimed) {
        return res.status(409).json({ error: "Payment has already been processed (possibly by another click or admin)" });
      }

      const totalAmount = unmatchedPayment.transAmount;
      const amountPerMonth = Math.round((totalAmount / monthsList.length) * 100) / 100;
      const transactionDate = new Date();
      const createdPayments = [];

      try {
      for (let idx = 0; idx < monthsList.length; idx++) {
        const m = monthsList[idx];
        const receiptForDoc = monthsList.length > 1
          ? `${unmatchedPayment.transID}-${m.substring(0, 3)}`
          : unmatchedPayment.transID;

        const paymentDoc = await ZakaPayment.create({
          zakaNumber: zakaMember.zakaNumber,
          zakaMember: zakaMember._id,
          month: m,
          year: parseInt(assignedYear),
          amount: amountPerMonth,
          paymentMethod: 'mpesa',
          paymentDate: transactionDate,
          mpesaReceipt: receiptForDoc,
          mpesaPhoneNumber: unmatchedPayment.msisdn,
          mpesaTransactionDate: transactionDate,
          mpesaPaybillNumber: unmatchedPayment.businessShortCode,
          recordedBy: adminName || 'Admin (Manual)',
          notes: `Manually processed from unmatched M-Pesa payment (${m} ${assignedYear}). Original ref: ${unmatchedPayment.billRefNumber}${sendSms ? '' : ' | SMS not sent (admin choice)'}`
        });

        createdPayments.push(paymentDoc);
      }
      } catch (createError) {
        // Undo partial saves and release the claim so it can be retried
        if (createdPayments.length > 0) {
          await ZakaPayment.deleteMany({ _id: { $in: createdPayments.map(p => p._id) } }).catch(err =>
            console.error('Rollback of manual payment failed:', err));
        }
        await UnmatchedMpesaPayment.updateOne(
          { _id },
          { $set: { manuallyProcessed: false }, $unset: { processedBy: 1, processedAt: 1 } }
        ).catch(err => console.error('Releasing unmatched claim failed:', err));
        throw createError;
      }

      // Format months string for single consolidated SMS
      const formatMonthsForSms = (monthsArr) => {
        if (monthsArr.length === 1) return monthsArr[0];
        if (monthsArr.length === 2) return `${monthsArr[0]} & ${monthsArr[1]}`;
        return `${monthsArr.slice(0, -1).join(', ')} & ${monthsArr[monthsArr.length - 1]}`;
      };
      const smsMonthStr = formatMonthsForSms(monthsList);

      // Record what it was assigned to (already marked processed by the claim)
      const processedPayment = await UnmatchedMpesaPayment.findByIdAndUpdate(
        _id,
        { $set: { assignedZakaNumber, assignedMonth: smsMonthStr, assignedYear: parseInt(assignedYear) } },
        { new: true }
      );

      // Send single consolidated SMS confirmation (unless the admin unticked it)
      let smsResult = 'skipped';
      if (sendSms) {
        try {
          const primaryPayment = createdPayments[0];
          await mpesaService.sendPaymentConfirmation(
            zakaMember,
            primaryPayment,
            smsMonthStr,
            parseInt(assignedYear),
            unmatchedPayment.msisdn  // the M-Pesa sender's phone
          );
          console.log(`[SMS] Sent confirmation for manually processed payment: zakaNumber=${zakaMember.zakaNumber}`);
          smsResult = 'sent';
        } catch (smsError) {
          console.error('Error sending SMS for manually processed payment:', smsError);
          smsResult = 'failed';
        }
      } else {
        console.log(`[SMS] Skipped by admin for manually processed payment: zakaNumber=${zakaMember.zakaNumber}, TransID=${unmatchedPayment.transID}`);
      }

      return res.json({
        message: sendSms ? "Payment processed and SMS sent" : "Payment processed (no SMS sent)",
        sms: smsResult,
        payments: createdPayments,
        unmatchedPayment: processedPayment
      });
    }

    if (method === "PUT") {
      // Resend SMS for an already-processed unmatched payment
      const { id } = req.query;
      if (!id) {
        return res.status(400).json({ error: "ID is required" });
      }

      const unmatchedPayment = await UnmatchedMpesaPayment.findById(id);
      if (!unmatchedPayment) {
        return res.status(404).json({ error: "Unmatched payment not found" });
      }
      if (!unmatchedPayment.manuallyProcessed || !unmatchedPayment.assignedZakaNumber) {
        return res.status(400).json({ error: "Payment has not been processed yet — assign it first" });
      }

      const zakaMember = await Zaka.findOne({ zakaNumber: unmatchedPayment.assignedZakaNumber });
      if (!zakaMember) {
        return res.status(404).json({ error: "Zaka member not found" });
      }

      // Look up the ZakaPayment that was created during manual processing
      const zakaPayment = await ZakaPayment.findOne({
        $or: [
          { mpesaReceipt: unmatchedPayment.transID },
          { mpesaReceipt: { $regex: `^${escapeRegex(unmatchedPayment.transID)}-` } }
        ]
      }).sort({ createdAt: 1 });
      if (!zakaPayment) {
        return res.status(404).json({ error: "ZakaPayment record not found for this transaction" });
      }

      try {
        const mpesaService = require('../../lib/mpesaService');
        await mpesaService.sendPaymentConfirmation(
          zakaMember,
          zakaPayment,
          unmatchedPayment.assignedMonth,
          unmatchedPayment.assignedYear,
          unmatchedPayment.msisdn
        );
        return res.json({ message: "SMS sent successfully" });
      } catch (smsError) {
        console.error('Error resending SMS:', smsError);
        return res.status(500).json({ error: "Failed to send SMS", details: smsError.message });
      }
    }
    if (method === "DELETE") {
      // Archive instead of delete: an unmatched record may be the only copy of
      // a transaction in the system. Archived records can be restored.
      const { id, ids } = req.query;
      const idList = ids
        ? ids.split(',').map(s => s.trim()).filter(Boolean)
        : (id ? [id] : []);

      if (idList.length === 0) {
        return res.status(400).json({ error: "ID or IDs are required" });
      }

      const archiveBy = req.session?.user?.name || user.name || user.email || 'Admin';
      const result = await UnmatchedMpesaPayment.updateMany(
        { _id: { $in: idList }, archived: { $ne: true } },
        { $set: { archived: true, archivedBy: archiveBy, archivedAt: new Date() } }
      );

      if (!ids && result.matchedCount === 0) {
        return res.status(404).json({ error: "Unmatched payment not found or already archived" });
      }

      return res.json({
        message: `${result.modifiedCount} unmatched payment(s) archived`,
        archivedCount: result.modifiedCount
      });
    }

    return res.status(405).json({ error: "Method not allowed" });

  } catch (error) {
    console.error("Unmatched M-Pesa API Error:", error);
    return res.status(500).json({
      error: "Internal server error",
      details: error.message
    });
  }
}
