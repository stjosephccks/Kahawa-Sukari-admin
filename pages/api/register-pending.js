// Ticks in the hard-copy register for zaka numbers not registered in the system.
//   GET                                    -> pending ticks grouped by zaka number (+ member if one now exists)
//   POST { action: 'add', zakaNumber }     -> member now registered: add the ticks as 'register' payments (no SMS)
//   POST { action: 'dismiss', zakaNumber, note } -> not real payments (e.g. typo in the book)
import { mongooseConnect } from "@/lib/mongoose";
import { requireAdmin } from "@/lib/auth";
import { RegisterPendingTick } from "@/models/RegisterPendingTick";
import { Zaka } from "@/models/Zaka";
import { ZakaPayment } from "@/models/ZakaPayment";
import { MONTHS } from "@/lib/zakaRegister";

const strip = (z) => String(z ?? '').trim().replace(/^0+/, '') || '0';
const variants = (z) => {
  const u = strip(z);
  return [...new Set([String(z).trim(), u, u.padStart(3, '0'), u.padStart(4, '0')])];
};
const findMember = async (z) => {
  const found = await Zaka.find({ zakaNumber: { $in: variants(z) } }).select('zakaNumber fullName').lean();
  return found.length === 1 ? found[0] : found.length > 1 ? 'DUPLICATE' : null;
};

export default async function handler(req, res) {
  try {
    await mongooseConnect();
    const user = await requireAdmin(req, res);
    if (!user) return;
    const who = user.name || user.email;

    if (req.method === 'GET') {
      const ticks = await RegisterPendingTick.find({ status: 'pending' }).sort({ zakaNumber: 1, year: 1 }).lean();
      const groups = new Map();
      for (const t of ticks) {
        if (!groups.has(t.zakaNumber)) groups.set(t.zakaNumber, { zakaNumber: t.zakaNumber, book: t.book, page: t.page, ticks: [] });
        groups.get(t.zakaNumber).ticks.push({ year: t.year, month: t.month });
      }
      const numbers = [...groups.values()];
      await Promise.all(numbers.map(async g => {
        g.ticks.sort((a, b) => a.year - b.year || MONTHS.indexOf(a.month) - MONTHS.indexOf(b.month));
        const m = await findMember(g.zakaNumber);
        g.member = m === 'DUPLICATE' ? { duplicate: true } : m ? { _id: m._id, zakaNumber: m.zakaNumber, fullName: m.fullName } : null;
      }));
      return res.json({ numbers, tickCount: ticks.length });
    }

    if (req.method === 'POST') {
      const { action, zakaNumber, note } = req.body || {};
      if (!zakaNumber) return res.status(400).json({ error: 'zakaNumber is required' });
      const pending = await RegisterPendingTick.find({ zakaNumber, status: 'pending' });
      if (!pending.length) return res.status(404).json({ error: 'No pending ticks for this number' });

      if (action === 'dismiss') {
        if (!note || !note.trim()) return res.status(400).json({ error: 'Please give a reason (e.g. typo in the book)' });
        await RegisterPendingTick.updateMany({ _id: { $in: pending.map(t => t._id) } },
          { status: 'dismissed', note: note.trim(), resolvedBy: who, resolvedAt: new Date() });
        return res.json({ dismissed: pending.length });
      }

      if (action === 'add') {
        const member = await findMember(zakaNumber);
        if (!member) return res.status(400).json({ error: `No member with zaka number ${strip(zakaNumber)} yet. Register the member first.` });
        if (member === 'DUPLICATE') return res.status(400).json({ error: `More than one member has zaka number ${strip(zakaNumber)}. Fix that first.` });

        let added = 0, alreadyPaid = 0;
        for (const t of pending) {
          // Claim the tick first so a double click cannot add it twice
          const claimed = await RegisterPendingTick.findOneAndUpdate(
            { _id: t._id, status: 'pending' },
            { status: 'added', resolvedBy: who, resolvedAt: new Date() },
            { new: true }
          );
          if (!claimed) continue;
          try {
            // Never duplicate a month the member already has a payment for
            const exists = await ZakaPayment.exists({
              $or: [{ zakaMember: member._id }, { zakaNumber: { $in: variants(zakaNumber) } }],
              month: t.month, year: t.year
            });
            let paymentId = exists?._id;
            if (exists) {
              alreadyPaid++;
            } else {
              const p = await ZakaPayment.create({
                zakaNumber: member.zakaNumber,
                zakaMember: member._id,
                month: t.month,
                year: t.year,
                amount: null,
                paymentMethod: 'register',
                // 1st of the month paid for, East Africa Time
                paymentDate: new Date(Date.UTC(t.year, MONTHS.indexOf(t.month), 1) - 3 * 3600 * 1000),
                notes: `Backdated from hard-copy zaka register book ${t.book} page ${t.page} (number registered later)`,
                recordedBy: who,
                smsSent: false
              });
              paymentId = p._id;
              added++;
            }
            await RegisterPendingTick.updateOne({ _id: t._id }, { payment: paymentId });
          } catch (e) {
            await RegisterPendingTick.updateOne({ _id: t._id }, { status: 'pending', $unset: { resolvedBy: 1, resolvedAt: 1 } });
            throw e;
          }
        }
        return res.json({ added, alreadyPaid, member: member.fullName });
      }

      return res.status(400).json({ error: 'Unknown action' });
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ error: `Method ${req.method} not allowed` });
  } catch (error) {
    console.error('register-pending error:', error);
    return res.status(500).json({ error: 'Something went wrong' });
  }
}
