// Builds the register as an Excel file in the browser (exceljs is loaded only
// when the button is clicked). One sheet per book; prints like the hard copy:
// A4 landscape, 41 zaka numbers per page, header rows repeated on every page.
import { MONTHS, SOURCE_NAMES, ROWS_PER_PAGE, padZaka } from "@/lib/zakaRegister";

const BORDER = { style: 'thin', color: { argb: 'FF000000' } };
const ALL_BORDERS = { top: BORDER, left: BORDER, bottom: BORDER, right: BORDER };
const GREY = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFA6A6B0' } };
const NEW = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3A3' } };
const PENDING = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC58A' } };
const CENTER = { horizontal: 'center', vertical: 'middle' };

export async function buildRegisterWorkbook(data, pages, options = {}) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Kahawa Sukari admin';
  wb.created = new Date();
  const [y1, y2] = data.years;

  const byBook = new Map();
  for (const p of pages) {
    if (!byBook.has(p.book)) byBook.set(p.book, []);
    byBook.get(p.book).push(p);
  }

  for (const [book, bookPages] of byBook) {
    const first = bookPages[0].start, last = bookPages[bookPages.length - 1].end;
    const ws = wb.addWorksheet(`Book ${book} (${padZaka(first)}-${padZaka(last)})`, {
      views: [{ state: 'frozen', xSplit: 1, ySplit: 2 }],
      pageSetup: {
        paperSize: 9, orientation: 'landscape', fitToPage: false, scale: 100,
        horizontalCentered: true, verticalCentered: true,
        margins: { left: 0.25, right: 0.25, top: 0.3, bottom: 0.3, header: 0.1, footer: 0.1 },
        printTitlesRow: '1:2'
      }
    });
    if (options.footer) {
      ws.headerFooter.oddFooter = `&L&8Book ${book} · Page &P of &N&R&8Printed ${options.printedOn || ''}`;
    }

    // Sized so all 27 columns fit across one A4 landscape page
    ws.columns = [
      { width: 6 },
      ...MONTHS.map(() => ({ width: 3.7 })), { width: 5.5 },
      ...MONTHS.map(() => ({ width: 3.7 })), { width: 5.5 }
    ];

    // Header rows: "ZAKA | RECORD OF ZAKA COLLECTIONS - 2025 | ... - 2026" / "NO. | JAN ... TOTAL"
    const h1 = ws.getRow(1), h2 = ws.getRow(2);
    h1.height = 17; h2.height = 13;
    h1.getCell(1).value = 'ZAKA'; h2.getCell(1).value = 'NO.';
    [y1, y2].forEach((y, i) => {
      const c0 = 2 + i * 13;
      ws.mergeCells(1, c0, 1, c0 + 12);
      h1.getCell(c0).value = `RECORD OF ZAKA COLLECTIONS - ${y}`;
      MONTHS.forEach((m, k) => { h2.getCell(c0 + k).value = m.slice(0, 3).toUpperCase(); });
      h2.getCell(c0 + 12).value = 'TOTAL';
    });
    for (let c = 1; c <= 27; c++) {
      for (const [row, size] of [[h1, 11], [h2, 8]]) {
        const cell = row.getCell(c);
        cell.font = { name: 'Arial', bold: true, size: c === 1 ? 8 : size };
        cell.alignment = CENTER; cell.border = ALL_BORDERS;
      }
    }
    h2.getCell(14).fill = GREY; h2.getCell(27).fill = GREY;

    let r = 3;
    for (const page of bookPages) {
      for (let z = page.start; z <= page.end; z++, r++) {
        const row = ws.getRow(r);
        row.height = 12;
        const cells = data.cells[z];
        const no = row.getCell(1);
        no.value = padZaka(z);
        no.font = { name: 'Arial', bold: true, size: 8 };
        [0, 1].forEach(y => {
          let total = null;
          for (let m = 0; m < 12; m++) {
            let c = cells && cells[y * 12 + m];
            if (c && c.p && options.hidePending) c = null;
            const cell = row.getCell(2 + y * 13 + m);
            if (c) {
              cell.value = options.showSource ? `✓${c.s}` : '✓';
              cell.font = { name: 'Arial', bold: true, size: options.showSource ? 7 : 9, color: { argb: 'FFD0021B' } };
              if (c.p) cell.fill = PENDING;
              else if (options.markNew && c.n) cell.fill = NEW;
              if (typeof c.a === 'number') total = (total || 0) + c.a;
            }
          }
          const t = row.getCell(14 + y * 13);
          t.fill = GREY;
          if (options.showTotals && total) {
            t.value = total; t.numFmt = '#,##0'; t.font = { name: 'Arial', bold: true, size: 6.5 };
          }
        });
        for (let c = 1; c <= 27; c++) {
          const cell = row.getCell(c);
          cell.border = ALL_BORDERS; cell.alignment = CENTER;
        }
        // Each printed page ends after the 41st number, like the book
        if (z === page.end) row.addPageBreak();
      }
    }
  }

  // Notes sheet: what this file is and anything that could not be placed in the books
  const notes = wb.addWorksheet('Notes');
  notes.columns = [{ width: 34 }, { width: 70 }];
  notes.pageSetup = { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  const lines = [
    ['Zaka register export', `${y1} and ${y2}`],
    ['Generated', options.printedOn || new Date().toISOString().slice(0, 10)],
    ['Pages', `${pages.length} (${ROWS_PER_PAGE} zaka numbers per page)`],
    ['Ticks', '✓ = at least one payment recorded in the system for that month'],
  ];
  if (options.showSource) lines.push(['Letters after ✓', Object.entries(SOURCE_NAMES).map(([k, v]) => `${k} = ${v}`).join(', ')]);
  if (options.markNew && data.since) lines.push(['Yellow cells', `Recorded in the system since ${data.since}`]);
  if (!options.hidePending && data.pendingCount) lines.push(['Orange cells', 'Ticked in the book but the zaka number is not registered in the system (follow up on the Zaka Register page)']);
  if (options.showTotals) lines.push(['TOTAL', 'Sum of recorded amounts (entries backdated from the book have no amount)']);
  lines.push(['', '']);
  if (data.outside.length) {
    lines.push(['NOT IN ANY BOOK (fix these numbers)', 'Payments saved under these zaka numbers cannot be shown in the register:']);
    for (const o of data.outside) lines.push([o.zakaNumber, `${o.count} payment(s) in ${y1}/${y2}`]);
  }
  lines.forEach((l, i) => {
    const row = notes.getRow(i + 1);
    row.values = l;
    if (i === 0 || String(l[0]).startsWith('NOT IN')) row.font = { bold: true };
  });

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
