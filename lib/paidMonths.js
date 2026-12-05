// Guard against filing a payment under a month the member has already paid
// (e.g. an M-Pesa payment made in September filed as April by mistake).
import { ZakaPayment } from "@/models/ZakaPayment";

export const MONTH_ALREADY_PAID = 'MONTH_ALREADY_PAID';

const LABEL = { mpesa: 'M-Pesa', cash: 'cash', cheque: 'cheque', bank: 'bank', register: 'ticked in the register book' };
const methodOf = (p) => p.paymentMethod || (p.mpesaReceipt ? 'mpesa' : 'cash');

/** Payments the member already has for these months of `year` (optionally ignoring one payment being edited). */
export async function findPaidMonths({ memberId, zakaVariants = [], year, months, excludeId }) {
  const who = [{ zakaMember: memberId }];
  if (zakaVariants.length) who.push({ zakaNumber: { $in: zakaVariants } });
  return ZakaPayment.find({
    $or: who,
    year: parseInt(year, 10),
    month: { $in: months },
    ...(excludeId && { _id: { $ne: excludeId } })
  }).select('month year paymentMethod mpesaReceipt amount').lean();
}

/**
 * If any month is already paid and the admin has not confirmed, sends a 409 the
 * screens turn into an "already paid - record anyway?" question. Returns true if it responded.
 */
export function refuseIfAlreadyPaid(res, { paid, member, year, confirmed }) {
  if (!paid.length || confirmed) return false;
  const lines = paid.map(p => `${p.month} ${year}: ${LABEL[methodOf(p)] || methodOf(p)}` +
    `${p.mpesaReceipt ? ` ${p.mpesaReceipt}` : ''}${typeof p.amount === 'number' ? ` KES ${p.amount.toLocaleString()}` : ''}`);
  res.status(409).json({
    code: MONTH_ALREADY_PAID,
    error: `${member.fullName} (zaka ${member.zakaNumber}) already has:\n${lines.join('\n')}\n\n` +
      `Check the month - a payment is usually for the month it was paid in.`,
    paidMonths: [...new Set(paid.map(p => p.month))]
  });
  return true;
}
