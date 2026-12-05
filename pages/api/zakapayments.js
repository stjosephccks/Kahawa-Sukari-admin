// pages/api/zakapayments.js
import { ZakaPayment } from "@/models/ZakaPayment";
import { Zaka } from "@/models/Zaka";
import { mongooseConnect } from "@/lib/mongoose";
import { requireAdmin } from "@/lib/auth";
import { findPaidMonths, refuseIfAlreadyPaid } from "@/lib/paidMonths";

const PAYMENT_METHODS = ['cash', 'mpesa', 'bank', 'cheque', 'register'];

// Older records were saved before paymentMethod existed. Work out their type
// when reading (M-Pesa receipt present => mpesa, otherwise cash) instead of
// writing to them, so no live data is modified.
const LEGACY_NO_METHOD = { paymentMethod: { $in: [null, ''] } };
const HAS_RECEIPT = { mpesaReceipt: { $exists: true, $nin: [null, ''] } };
const NO_RECEIPT = { mpesaReceipt: { $in: [null, ''] } };

function paymentMethodQuery(method) {
  if (method === 'mpesa') {
    return { $or: [{ paymentMethod: 'mpesa' }, { ...LEGACY_NO_METHOD, ...HAS_RECEIPT }] };
  }
  if (method === 'cash') {
    return { $or: [{ paymentMethod: 'cash' }, { ...LEGACY_NO_METHOD, ...NO_RECEIPT }] };
  }
  return { paymentMethod: method };
}

function effectiveMethod(payment) {
  if (payment.paymentMethod) return payment.paymentMethod;
  return payment.mpesaReceipt ? 'mpesa' : 'cash';
}

function parseAmount(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

export default async function handle(req, res) {
  const { method } = req;
  
  try {
    await mongooseConnect();

    if (method === "GET") {
      if (req.query?.id) {
        const payment = await ZakaPayment.findById(req.query.id).populate('zakaMember').lean();
        if (!payment) return res.json({ error: "Payment record not found" });
        return res.json({ ...payment, paymentMethod: effectiveMethod(payment) });
      } else {
        // Support pagination, search, and filtering
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 25;
        const search = req.query.search || '';
        const month = req.query.month || '';
        const year = req.query.year || '';
        const zakaNumber = req.query.zakaNumber || '';
        const paymentMethod = req.query.paymentMethod || '';
        
        let query = {};
        
        // Search by zaka number, member name, or phone number (via populate)
        if (search) {
          const zakas = await Zaka.find({
            $or: [
              { fullName: { $regex: search, $options: 'i' } },
              { zakaNumber: { $regex: search, $options: 'i' } },
              { mobileNumber: { $regex: search, $options: 'i' } },
              { mobileNumber2: { $regex: search, $options: 'i' } }
            ]
          }).select('_id');
          
          const zakaIds = zakas.map(z => z._id);
          query.zakaMember = { $in: zakaIds };
        }
        
        // Filter by month
        if (month) {
          query.month = month;
        }
        
        // Filter by year
        if (year) {
          query.year = parseInt(year);
        }
        
        // Filter by zaka number
        if (zakaNumber) {
          query.zakaNumber = zakaNumber;
        }

        // Filter by payment type (cash / mpesa / bank / cheque)
        if (paymentMethod) {
          if (!PAYMENT_METHODS.includes(paymentMethod)) {
            return res.status(400).json({ error: "Invalid payment method filter" });
          }
          query = { $and: [query, paymentMethodQuery(paymentMethod)] };
        }
        
        const total = await ZakaPayment.countDocuments(query);
        const payments = await ZakaPayment.find(query)
          .populate('zakaMember')
          .sort({ paymentDate: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(); // lean: so a missing paymentMethod is not filled with the 'cash' default
          
        return res.json({
          payments: payments.map(p => ({ ...p, paymentMethod: effectiveMethod(p) })),
          pagination: {
            page,
            limit,
            total,
            pages: Math.ceil(total / limit)
          }
        });
      }
    }

    // All write operations require authentication
    const user = await requireAdmin(req, res);
    if (!user) return; // requireAdmin already sent the 401/403 response


    if (method === "POST") {
      const { zakaNumber, month, year, notes, paymentMethod, chequeNumber, amount } = req.body;

      // Validate required fields
      if (!zakaNumber || !month || !year) {
        return res.status(400).json({
          error: "Required fields: zakaNumber, month, year"
        });
      }

      const method = paymentMethod || 'cash';
      if (!PAYMENT_METHODS.includes(method)) {
        return res.status(400).json({ error: "Invalid payment method" });
      }
      if (method === 'cheque' && !(chequeNumber && chequeNumber.trim())) {
        return res.status(400).json({ error: "Cheque number is required for cheque payments" });
      }
      const parsedAmount = parseAmount(amount);
      if (Number.isNaN(parsedAmount)) {
        return res.status(400).json({ error: "Amount must be a positive number" });
      }

      // Find the zaka member
      const zakaMember = await Zaka.findOne({ zakaNumber });
      if (!zakaMember) {
        return res.status(404).json({
          error: "Zaka member not found with this zakaNumber"
        });
      }

      // Month already paid by this member? Ask the admin to confirm first.
      const alreadyPaid = await findPaidMonths({ memberId: zakaMember._id, year, months: [month] });
      if (refuseIfAlreadyPaid(res, { paid: alreadyPaid, member: zakaMember, year, confirmed: req.body.confirmPaidMonths === true })) return;

      const paymentDoc = await ZakaPayment.create({
        zakaNumber: zakaNumber.trim(),
        zakaMember: zakaMember._id,
        month,
        year: parseInt(year),
        paymentMethod: method,
        ...(method === 'cheque' && { chequeNumber: chequeNumber.trim() }),
        ...(parsedAmount != null && { amount: parsedAmount }),
        notes: notes ? notes.trim() : '',
        recordedBy: req.session?.user?.name || 'Admin'
      });

      // Populate the zakaMember before returning
      await paymentDoc.populate('zakaMember');

      return res.json(paymentDoc);
    }

    if (method === "PUT") {
      const { _id, zakaNumber, month, year, notes, paymentMethod, chequeNumber, amount } = req.body;

      if (!_id) {
        return res.status(400).json({ error: "ID is required for update" });
      }

      // Check if payment exists
      const existingPayment = await ZakaPayment.findById(_id);
      if (!existingPayment) {
        return res.status(404).json({ error: "Payment record not found" });
      }

      const updateData = {};

      // If zakaNumber changed, update zakaMember reference
      if (zakaNumber && zakaNumber !== existingPayment.zakaNumber) {
        const zakaMember = await Zaka.findOne({ zakaNumber });
        if (!zakaMember) {
          return res.status(404).json({
            error: "Zaka member not found with this zakaNumber"
          });
        }
        updateData.zakaMember = zakaMember._id;
      }

      if (zakaNumber) updateData.zakaNumber = zakaNumber.trim();
      if (month) updateData.month = month;
      if (year) updateData.year = parseInt(year);

      // Moving the payment to another month/member that is already paid? Ask first.
      const newMemberId = updateData.zakaMember || existingPayment.zakaMember;
      const newMonth = updateData.month || existingPayment.month;
      const newYear = updateData.year || existingPayment.year;
      if (String(newMemberId) !== String(existingPayment.zakaMember) || newMonth !== existingPayment.month || newYear !== existingPayment.year) {
        const member = await Zaka.findById(newMemberId).select('zakaNumber fullName').lean();
        const alreadyPaid = await findPaidMonths({ memberId: newMemberId, year: newYear, months: [newMonth], excludeId: existingPayment._id });
        if (member && refuseIfAlreadyPaid(res, { paid: alreadyPaid, member, year: newYear, confirmed: req.body.confirmPaidMonths === true })) return;
      }
      if (notes !== undefined) updateData.notes = notes ? notes.trim() : '';

      const unsetData = {};
      if (paymentMethod !== undefined) {
        if (!PAYMENT_METHODS.includes(paymentMethod)) {
          return res.status(400).json({ error: "Invalid payment method" });
        }
        updateData.paymentMethod = paymentMethod;
        if (paymentMethod === 'cheque') {
          const cheque = (chequeNumber ?? existingPayment.chequeNumber ?? '').trim();
          if (!cheque) {
            return res.status(400).json({ error: "Cheque number is required for cheque payments" });
          }
          updateData.chequeNumber = cheque;
        } else if (existingPayment.chequeNumber) {
          unsetData.chequeNumber = 1;
        }
      }

      const parsedAmount = parseAmount(amount);
      if (Number.isNaN(parsedAmount)) {
        return res.status(400).json({ error: "Amount must be a positive number" });
      }
      if (parsedAmount !== undefined) updateData.amount = parsedAmount;

      const paymentDoc = await ZakaPayment.findByIdAndUpdate(
        _id,
        Object.keys(unsetData).length ? { $set: updateData, $unset: unsetData } : updateData,
        { new: true, runValidators: true }
      );

      await paymentDoc.populate('zakaMember');

      return res.json(paymentDoc);
    }

    if (method === "DELETE") {
      const { id, ids } = req.query;
      
      if (ids) {
        const idList = ids.split(',').map(s => s.trim()).filter(Boolean);
        if (idList.length === 0) {
          return res.status(400).json({ error: "No valid IDs provided for deletion" });
        }
        const deleteResult = await ZakaPayment.deleteMany({ _id: { $in: idList } });
        return res.json({
          message: `${deleteResult.deletedCount} payment record(s) deleted successfully`,
          deletedCount: deleteResult.deletedCount
        });
      }

      if (!id) {
        return res.status(400).json({ error: "ID or IDs are required for deletion" });
      }

      const paymentDoc = await ZakaPayment.findByIdAndDelete(id);
      
      if (!paymentDoc) {
        return res.status(404).json({ error: "Payment record not found" });
      }
      
      return res.json({ message: "Payment record deleted successfully", deleted: paymentDoc });
    }

    return res.status(405).json({ error: "Method not allowed" });
    
  } catch (error) {
    console.error("ZakaPayment API Error:", error);
    
    // Handle duplicate key error
    if (error.code === 11000) {
      return res.status(400).json({ 
        error: "Payment already recorded for this member, month, and year" 
      });
    }
    
    return res.status(500).json({ 
      error: "Internal server error", 
      details: error.message 
    });
  }
}
