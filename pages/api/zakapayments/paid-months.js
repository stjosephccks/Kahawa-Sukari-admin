// GET /api/zakapayments/paid-months?zakaNumber=004&year=2026
// The member's name and which months of the year already have a payment (and how),
// shown while processing / recording a payment so the right month is chosen.
import { mongooseConnect } from "@/lib/mongoose";
import { requireAdmin } from "@/lib/auth";
import { Zaka } from "@/models/Zaka";
import { ZakaPayment } from "@/models/ZakaPayment";

const variants = (z) => {
  const u = String(z).trim().replace(/^0+/, '') || '0';
  return [...new Set([String(z).trim(), u, u.padStart(3, '0'), u.padStart(4, '0')])];
};

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  try {
    await mongooseConnect();
    const user = await requireAdmin(req, res);
    if (!user) return;
    const { zakaNumber } = req.query;
    const year = parseInt(req.query.year, 10);
    if (!zakaNumber || !String(zakaNumber).trim() || !year) return res.json({ member: null, months: {} });

    const members = await Zaka.find({ zakaNumber: { $in: variants(zakaNumber) } }).select('zakaNumber fullName').lean();
    if (members.length !== 1) return res.json({ member: null, duplicate: members.length > 1, months: {} });
    const member = members[0];

    const payments = await ZakaPayment.find({
      $or: [{ zakaMember: member._id }, { zakaNumber: { $in: variants(zakaNumber) } }],
      year
    }).select('month paymentMethod mpesaReceipt').lean();
    const months = {};
    for (const p of payments) {
      const m = p.paymentMethod || (p.mpesaReceipt ? 'mpesa' : 'cash');
      months[p.month] = [...new Set([...(months[p.month] || []), m])];
    }
    return res.json({ member: { zakaNumber: member.zakaNumber, fullName: member.fullName }, months });
  } catch (e) {
    console.error('paid-months error:', e);
    return res.status(500).json({ error: 'Failed to load paid months' });
  }
}
