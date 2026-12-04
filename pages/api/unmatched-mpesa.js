import { mongooseConnect } from '@/lib/mongoose';
import { UnmatchedMpesaPayment } from '@/models/UnmatchedMpesaPayment';
import { Zaka } from '@/models/Zaka';
import { ZakaPayment } from '@/models/ZakaPayment';
import { requireAdmin } from '@/lib/auth';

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

      let query = {};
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

      return res.json({
        payments,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      });
    }

    if (method === "POST") {

      const { _id, assignedZakaNumber, assignedMonth, assignedMonths, assignedYear } = req.body;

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

      // Find the zaka member using variants (e.g. "0435" -> ["0435", "435"])
      const mpesaService = require('../../lib/mpesaService');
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

      const totalAmount = unmatchedPayment.transAmount;
      const amountPerMonth = Math.round((totalAmount / monthsList.length) * 100) / 100;
      const transactionDate = new Date();
      const createdPayments = [];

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
          recordedBy: req.session?.user?.name || 'Admin (Manual)',
          notes: `Manually processed from unmatched M-Pesa payment (${m} ${assignedYear}). Original ref: ${unmatchedPayment.billRefNumber}`
        });

        createdPayments.push(paymentDoc);
      }

      // Format months string for single consolidated SMS
      const formatMonthsForSms = (monthsArr) => {
        if (monthsArr.length === 1) return monthsArr[0];
        if (monthsArr.length === 2) return `${monthsArr[0]} & ${monthsArr[1]}`;
        return `${monthsArr.slice(0, -1).join(', ')} & ${monthsArr[monthsArr.length - 1]}`;
      };
      const smsMonthStr = formatMonthsForSms(monthsList);

      // Mark as processed
      unmatchedPayment.manuallyProcessed = true;
      unmatchedPayment.processedBy = req.session?.user?.name || 'Admin';
      unmatchedPayment.processedAt = new Date();
      unmatchedPayment.assignedZakaNumber = assignedZakaNumber;
      unmatchedPayment.assignedMonth = smsMonthStr;
      unmatchedPayment.assignedYear = parseInt(assignedYear);
      await unmatchedPayment.save();

      // Send single consolidated SMS confirmation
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
      } catch (smsError) {
        console.error('Error sending SMS for manually processed payment:', smsError);
      }

      return res.json({
        message: "Payment processed successfully",
        payments: createdPayments,
        unmatchedPayment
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
        mpesaReceipt: unmatchedPayment.transID
      });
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
      const { id, ids } = req.query;

      if (ids) {
        const idList = ids.split(',').map(s => s.trim()).filter(Boolean);
        if (idList.length === 0) {
          return res.status(400).json({ error: "No valid IDs provided for deletion" });
        }
        const deleteResult = await UnmatchedMpesaPayment.deleteMany({ _id: { $in: idList } });
        return res.json({
          message: `${deleteResult.deletedCount} unmatched payment(s) deleted successfully`,
          deletedCount: deleteResult.deletedCount
        });
      }

      if (!id) {
        return res.status(400).json({ error: "ID or IDs are required for deletion" });
      }

      const payment = await UnmatchedMpesaPayment.findByIdAndDelete(id);

      if (!payment) {
        return res.status(404).json({ error: "Unmatched payment not found" });
      }

      return res.json({ message: "Unmatched payment deleted successfully" });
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
