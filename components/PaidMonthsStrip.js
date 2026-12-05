// Shows the member's name and Jan-Dec of the chosen year with a tick on months
// already paid, and warns when a chosen month is already paid.
import axios from "axios";
import { useEffect, useState } from "react";

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const HOW = { mpesa: 'M-Pesa', cash: 'Cash', cheque: 'Cheque', bank: 'Bank', register: 'Register book' };

/** months: chosen month names (full or short, any case) */
export default function PaidMonthsStrip({ zakaNumber, year, months = [] }) {
  const [info, setInfo] = useState(null);

  useEffect(() => {
    const z = String(zakaNumber || '').trim();
    if (!z || !year) { setInfo(null); return; }
    const t = setTimeout(() => {
      axios.get('/api/zakapayments/paid-months', { params: { zakaNumber: z, year } })
        .then(r => setInfo(r.data))
        .catch(() => setInfo(null));
    }, 300);
    return () => clearTimeout(t);
  }, [zakaNumber, year]);

  if (!info) return null;
  if (!info.member) {
    return (
      <p className="text-[11px] text-red-600">
        {info.duplicate ? 'More than one member has this zaka number.' : 'No member found with this zaka number.'}
      </p>
    );
  }

  const chosen = months
    .map(m => MONTHS.find(x => x.toLowerCase().startsWith(String(m).trim().toLowerCase().slice(0, 3))))
    .filter(Boolean);
  const clash = chosen.filter(m => info.months[m]);

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-2.5 text-[11px]">
      <div className="font-semibold text-gray-800 mb-1.5">
        {info.member.fullName} <span className="font-normal text-gray-500">(zaka {info.member.zakaNumber}) · {year}</span>
      </div>
      <div className="grid grid-cols-12 gap-0.5">
        {MONTHS.map(m => {
          const paid = info.months[m];
          const picked = chosen.includes(m);
          const cls = paid && picked ? 'bg-red-100 border-red-400 text-red-700'
            : picked ? 'bg-indigo-100 border-indigo-400 text-indigo-800'
              : paid ? 'bg-emerald-50 border-emerald-300 text-emerald-700' : 'bg-gray-50 border-gray-200 text-gray-400';
          return (
            <div key={m} title={paid ? `Already paid: ${paid.map(x => HOW[x] || x).join(', ')}` : 'Not paid'}
              className={`border rounded text-center py-0.5 ${cls}`}>
              <div className="font-semibold">{m.slice(0, 3)}</div>
              <div>{paid ? '✓' : '·'}</div>
            </div>
          );
        })}
      </div>
      {clash.length > 0 && (
        <p className="mt-1.5 text-red-700 font-semibold">
          Already paid: {clash.join(', ')} {year}. Is this payment for another month?
        </p>
      )}
    </div>
  );
}
