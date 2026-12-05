// GET /api/zakapayments/register?start=2025[&since=2026-12-01]
// Data for the register export: which months each zaka number has paid in the
// two years printed side by side (start and start+1), laid out like the book.
import { ZakaPayment } from "@/models/ZakaPayment";
import { mongooseConnect } from "@/lib/mongoose";
import { requireAdmin } from "@/lib/auth";
import { REGISTER_BOOKS, buildRegisterCells, addPendingCells } from "@/lib/zakaRegister";
import { RegisterPendingTick } from "@/models/RegisterPendingTick";

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  }

  try {
    await mongooseConnect();
    const user = await requireAdmin(req, res);
    if (!user) return;

    const start = parseInt(req.query.start, 10);
    if (!Number.isInteger(start) || start < 2020 || start > 2099) {
      return res.status(400).json({ error: 'start must be a year, e.g. 2025' });
    }
    const years = [start, start + 1];
    let since = null;
    if (req.query.since) {
      since = new Date(`${req.query.since}T00:00:00+03:00`); // East Africa Time
      if (isNaN(since)) return res.status(400).json({ error: 'since must be a date (YYYY-MM-DD)' });
    }

    const payments = await ZakaPayment.find({ year: { $in: years } })
      .select('zakaNumber month year amount paymentMethod mpesaReceipt createdAt')
      .lean();

    const { cells, outside } = buildRegisterCells(payments, start, since);
    const pending = await RegisterPendingTick.find({ status: 'pending', year: { $in: years } })
      .select('zakaNumber year month').lean();
    addPendingCells(cells, pending, start);

    return res.json({
      years,
      since: req.query.since || null,
      books: REGISTER_BOOKS,
      cells,
      outside,
      pendingCount: pending.length,
      paymentCount: payments.length,
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error('Register export error:', error);
    return res.status(500).json({ error: 'Failed to build the register' });
  }
}
