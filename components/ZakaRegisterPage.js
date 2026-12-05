// One page of the "RECORD OF ZAKA COLLECTIONS" register, drawn to match the
// printed book: A4 landscape, 41 zaka numbers, two years side by side with a
// grey TOTAL column after each year. Sizes are in mm so printing is exact.
import { MONTHS, SOURCE_NAMES, padZaka } from "@/lib/zakaRegister";

export const REGISTER_CSS = `
.zr-page { width: 281mm; height: 191mm; overflow: hidden; box-sizing: border-box; background: #fff; color: #000;
  font-family: Arial, Helvetica, sans-serif; display: flex; flex-direction: column; justify-content: center; }
.zr-table { border-collapse: collapse; table-layout: fixed; width: 100%; }
.zr-table th, .zr-table td { border: 0.3mm solid #000; padding: 0; text-align: center; vertical-align: middle;
  overflow: hidden; white-space: nowrap; }
.zr-table th { font-weight: 700; font-size: 8.5pt; height: 4.7mm; }
.zr-table th.zr-title { font-size: 11pt; height: 5.7mm; letter-spacing: 0.2mm; }
.zr-table th.zr-zaka { font-size: 8.5pt; line-height: 1.05; }
/* heights exclude the 0.3mm border Chrome adds to each row: 41 rows = 41 x 4.1mm */
.zr-table td { height: 3.8mm; font-size: 8pt; line-height: 1; }
.zr-table td.zr-no { font-weight: 700; font-size: 8.5pt; }
.zr-table .zr-total { background: #a6a6b0; font-size: 6.5pt; font-weight: 700; }
.zr-tick { color: #d0021b; font-weight: 700; font-size: 9.5pt; line-height: 1; vertical-align: middle; }
.zr-src { color: #d0021b; font-size: 5.5pt; font-weight: 700; line-height: 1; margin-left: 0.3mm; vertical-align: middle; }
.zr-new { background: #fff3a3; }
.zr-pending { background: #ffc58a; }
.zr-footer { display: flex; justify-content: space-between; font-size: 7pt; line-height: 1; color: #333; margin-top: 1.5mm; }
@media print {
  @page { size: A4 landscape; margin: 9mm 8mm; }
  html, body { margin: 0; padding: 0; background: #fff; }
  .zr-page { break-after: page; page-break-after: always; }
  .zr-page:last-child { break-after: auto; page-break-after: auto; }
  .zr-table .zr-total, .zr-new, .zr-pending { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .zr-no-print { display: none !important; }
}
`;

const MONTH_HEADS = MONTHS.map(m => m.slice(0, 3).toUpperCase());

function yearTotal(row, y) {
  if (!row) return null;
  let sum = null;
  for (let m = 0; m < 12; m++) {
    const c = row[y * 12 + m];
    if (c && typeof c.a === 'number') sum = (sum || 0) + c.a;
  }
  return sum;
}

export default function ZakaRegisterPage({ page, years, cells, options = {}, printedOn }) {
  const rows = [];
  for (let z = page.start; z <= page.end; z++) rows.push(z);
  const usedSources = new Set();
  let usedPending = false;

  const body = rows.map(z => {
    const row = cells[z];
    const tds = [];
    [0, 1].forEach(y => {
      for (let m = 0; m < 12; m++) {
        let c = row && row[y * 12 + m];
        if (c && c.p) {
          if (options.hidePending) c = null; else usedPending = true;
        }
        if (c) for (const s of c.s) usedSources.add(s);
        const cls = c && c.p ? 'zr-pending' : c && options.markNew && c.n ? 'zr-new' : undefined;
        tds.push(
          <td key={`${y}-${m}`} className={cls}>
            {c && <span className="zr-tick">✓</span>}
            {c && options.showSource && <span className="zr-src">{c.s}</span>}
          </td>
        );
      }
      const total = options.showTotals ? yearTotal(row, y) : null;
      tds.push(<td key={`t${y}`} className="zr-total">{total ? total.toLocaleString() : ''}</td>);
    });
    return <tr key={z}><td className="zr-no">{padZaka(z)}</td>{tds}</tr>;
  });

  return (
    <div className="zr-page">
      <table className="zr-table">
        <colgroup>
          <col style={{ width: '12mm' }} />
          {[0, 1].map(y => [
            ...MONTHS.map((_, m) => <col key={`${y}${m}`} />),
            <col key={`t${y}`} style={{ width: '11mm' }} />
          ])}
        </colgroup>
        <thead>
          <tr>
            <th className="zr-zaka">ZAKA</th>
            {years.map(y => <th key={y} colSpan={13} className="zr-title">RECORD OF ZAKA COLLECTIONS - {y}</th>)}
          </tr>
          <tr>
            <th className="zr-zaka">NO.</th>
            {years.map(y => [
              ...MONTH_HEADS.map(m => <th key={`${y}${m}`}>{m}</th>),
              <th key={`t${y}`} className="zr-total" style={{ fontSize: '8pt' }}>TOTAL</th>
            ])}
          </tr>
        </thead>
        <tbody>{body}</tbody>
      </table>
      {(options.footer || options.showSource || usedPending) && (
        <div className="zr-footer">
          <span>
            {options.showSource && [...usedSources].sort().map(s => `${s} = ${SOURCE_NAMES[s] || s}`).join('   ')}
            {options.markNew && options.since && `   Highlighted = recorded since ${options.since}`}
            {usedPending && '   Orange = ticked in the book, zaka number not registered in the system'}
          </span>
          {options.footer && (
            <span>Book {page.book} · Page {page.page} · Zaka {padZaka(page.start)}–{padZaka(page.end)} · Printed {printedOn}</span>
          )}
        </div>
      )}
    </div>
  );
}
