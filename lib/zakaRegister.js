// Layout of the printed "RECORD OF ZAKA COLLECTIONS" register books, shared by
// the register API, the on-screen/print view and the Excel export.

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

// The hard-copy books (each page holds 41 zaka numbers). When new numbers above
// 3608 are issued, add a book here and it appears in the export.
export const REGISTER_BOOKS = [
  { book: 1, from: 1, to: 1394 },
  { book: 2, from: 1395, to: 2624 },
  { book: 3, from: 2625, to: 3608 }
];
export const ROWS_PER_PAGE = 41;
export const LAST_BOOK_NUMBER = REGISTER_BOOKS[REGISTER_BOOKS.length - 1].to;

// How each payment type is marked when "show where each tick came from" is on
export const SOURCE_LETTERS = { mpesa: 'M', cash: 'C', register: 'R', cheque: 'Q', bank: 'B' };
export const SOURCE_NAMES = { M: 'M-Pesa', C: 'Cash', R: 'Register (book)', Q: 'Cheque', B: 'Bank' };

export const padZaka = (n) => String(n).padStart(4, '0');

/** Every printed page (whole pages only) that contains a number in [from, to]. */
export function pagesInRange(books, from, to) {
  const pages = [];
  for (const b of books) {
    for (let start = b.from, page = 1; start <= b.to; start += ROWS_PER_PAGE, page++) {
      const end = Math.min(start + ROWS_PER_PAGE - 1, b.to);
      if (end >= from && start <= to) pages.push({ book: b.book, page, start, end });
    }
  }
  return pages;
}

// ---- Export options <-> URL (so the print view opens with the same choices) ----
const flag = (v) => v === true || v === 1 || v === '1' || v === 'true';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function registerOptionsFromQuery(q = {}) {
  const from = Math.max(1, parseInt(q.from, 10) || 1);
  const to = Math.max(from, parseInt(q.to, 10) || LAST_BOOK_NUMBER);
  return {
    start: parseInt(q.start, 10) || 2025,
    from, to,
    showSource: flag(q.src),
    showTotals: flag(q.totals),
    footer: flag(q.footer),
    since: DATE.test(q.since || '') ? q.since : '',
    markNew: flag(q.markNew),
    onlyNew: flag(q.onlyNew),
    autoPrint: flag(q.print),
    // book ticks for numbers not registered in the system: shown (orange) unless turned off
    hidePending: flag(q.noPending)
  };
}

export function registerOptionsToQuery(o) {
  const q = { start: o.start, from: o.from, to: o.to };
  if (o.showSource) q.src = 1;
  if (o.showTotals) q.totals = 1;
  if (o.footer) q.footer = 1;
  if (o.since) {
    q.since = o.since;
    if (o.markNew) q.markNew = 1;
    if (o.onlyNew) q.onlyNew = 1;
  }
  if (o.autoPrint) q.print = 1;
  if (o.hidePending) q.noPending = 1;
  return q;
}

/** Pages to output for the chosen range; optionally only pages with entries recorded since the date. */
export function selectPages(data, o) {
  let pages = pagesInRange(data.books, o.from, o.to);
  if (o.onlyNew && data.since) {
    pages = pages.filter(p => {
      for (let z = p.start; z <= p.end; z++) {
        if ((data.cells[z] || []).some(c => c && c.n)) return true;
      }
      return false;
    });
  }
  return pages;
}

// Older records have no paymentMethod: M-Pesa receipt present => mpesa, otherwise cash
const methodOf = (p) => p.paymentMethod || (p.mpesaReceipt ? 'mpesa' : 'cash');
const asNumber = (z) => {
  const s = String(z ?? '').trim();
  return /^\d+$/.test(s) ? parseInt(s, 10) : null;
};

/**
 * Turns payment records into register cells.
 *   cells[zaka] = 24 slots (Jan..Dec of `start`, then Jan..Dec of start+1), each
 *     null, or { s: 'MC' (how it was paid), a: total amount or null, n: 1 if recorded on/after `since` }
 *   outside = [{ zakaNumber, count }] payments that cannot be placed in any book
 *     (number not numeric, above the last book, or an invalid month)
 */
export function buildRegisterCells(payments, start, since = null) {
  const cells = {};
  const outside = {};
  for (const p of payments) {
    if (p.year !== start && p.year !== start + 1) continue;
    const z = asNumber(p.zakaNumber);
    const m = MONTHS.indexOf(p.month);
    if (!z || z > LAST_BOOK_NUMBER || m < 0) {
      const key = String(p.zakaNumber);
      outside[key] = (outside[key] || 0) + 1;
      continue;
    }
    const slot = (p.year - start) * 12 + m;
    const row = cells[z] || (cells[z] = Array(24).fill(null));
    const c = row[slot] || (row[slot] = { s: '', a: null, n: 0 });
    const letter = SOURCE_LETTERS[methodOf(p)] || '?';
    if (!c.s.includes(letter)) c.s += letter;
    if (typeof p.amount === 'number') c.a = (c.a || 0) + p.amount;
    if (since && p.createdAt && new Date(p.createdAt) >= since) c.n = 1;
  }
  return { cells, outside: Object.entries(outside).map(([zakaNumber, count]) => ({ zakaNumber, count })) };
}

/**
 * Adds ticks from the hard-copy book whose zaka number is not registered in the
 * system yet (RegisterPendingTick). They appear as { s: '', p: 1 } cells.
 */
export function addPendingCells(cells, ticks, start) {
  for (const t of ticks) {
    const z = asNumber(t.zakaNumber);
    const m = MONTHS.indexOf(t.month);
    if (!z || z > LAST_BOOK_NUMBER || m < 0 || (t.year !== start && t.year !== start + 1)) continue;
    const row = cells[z] || (cells[z] = Array(24).fill(null));
    const slot = (t.year - start) * 12 + m;
    if (!row[slot]) row[slot] = { s: '', a: null, n: 0, p: 1 };
  }
  return cells;
}
