// Zaka Register export: prints / downloads the system's zaka payments laid out
// exactly like the hard-copy "RECORD OF ZAKA COLLECTIONS" books.
import Layout from "@/components/Layout";
import axios from "axios";
import { useEffect, useMemo, useState } from "react";
import ZakaRegisterPage, { REGISTER_CSS } from "@/components/ZakaRegisterPage";
import {
  REGISTER_BOOKS, LAST_BOOK_NUMBER, padZaka,
  registerOptionsToQuery, selectPages
} from "@/lib/zakaRegister";
import { buildRegisterWorkbook } from "@/lib/zakaRegisterExcel";

// Books cover two years side by side: 2025-2026, 2027-2028, ...
const yearPairs = () => {
  const pairs = [];
  for (let y = 2025; y <= new Date().getFullYear() + 1; y += 2) pairs.push(y);
  return pairs;
};

export default function ZakaRegister() {
  const [start, setStart] = useState(2025);
  const [range, setRange] = useState('all'); // 'all' | book number | 'custom'
  const [customFrom, setCustomFrom] = useState(1);
  const [customTo, setCustomTo] = useState(41);
  const [showSource, setShowSource] = useState(false);
  const [showTotals, setShowTotals] = useState(false);
  const [footer, setFooter] = useState(false);
  const [since, setSince] = useState('');
  const [markNew, setMarkNew] = useState(true);
  const [onlyNew, setOnlyNew] = useState(false);
  const [hidePending, setHidePending] = useState(false);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [previewIndex, setPreviewIndex] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(null); // book ticks for numbers not registered in the system
  const [busyNumber, setBusyNumber] = useState('');
  const [notice, setNotice] = useState('');
  const [jumpTo, setJumpTo] = useState(null);

  useEffect(() => {
    setLoading(true); setError('');
    axios.get('/api/zakapayments/register', { params: { start, ...(since && { since }) } })
      .then(r => setData(r.data))
      .catch(e => setError(e.response?.data?.error || 'Could not load the register'))
      .finally(() => setLoading(false));
  }, [start, since, reload]);

  useEffect(() => {
    axios.get('/api/register-pending')
      .then(r => setPending(r.data))
      .catch(() => setPending(null));
  }, [reload]);

  const addPending = async (g) => {
    if (!window.confirm(`Add ${g.ticks.length} tick(s) from the book to ${g.member.fullName} (zaka ${g.member.zakaNumber})? No SMS is sent.`)) return;
    setBusyNumber(g.zakaNumber); setNotice(''); setError('');
    try {
      const r = await axios.post('/api/register-pending', { action: 'add', zakaNumber: g.zakaNumber });
      setNotice(`Zaka ${g.zakaNumber}: ${r.data.added} tick(s) added to ${r.data.member}` +
        (r.data.alreadyPaid ? `, ${r.data.alreadyPaid} month(s) were already recorded` : '') + '.');
      setReload(x => x + 1);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not add the ticks');
    } finally {
      setBusyNumber('');
    }
  };

  const dismissPending = async (g) => {
    const note = window.prompt(`Why are the book ticks for ${g.zakaNumber} not payments? (e.g. "typo in the book, it is 0177")`);
    if (!note || !note.trim()) return;
    setBusyNumber(g.zakaNumber); setNotice(''); setError('');
    try {
      await axios.post('/api/register-pending', { action: 'dismiss', zakaNumber: g.zakaNumber, note });
      setNotice(`Zaka ${g.zakaNumber}: book ticks dismissed (${note.trim()}).`);
      setReload(x => x + 1);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not dismiss');
    } finally {
      setBusyNumber('');
    }
  };

  // Show the preview page holding a zaka number
  const showNumber = (zakaNumber) => {
    setRange('all');
    setJumpTo(parseInt(zakaNumber, 10));
  };

  const [from, to] = useMemo(() => {
    if (range === 'all') return [1, LAST_BOOK_NUMBER];
    if (range === 'custom') {
      const f = Math.max(1, parseInt(customFrom, 10) || 1);
      return [f, Math.max(f, parseInt(customTo, 10) || f)];
    }
    const b = REGISTER_BOOKS.find(b => String(b.book) === String(range));
    return [b.from, b.to];
  }, [range, customFrom, customTo]);

  const options = { start, from, to, showSource, showTotals, footer, since, markNew: !!since && markNew, onlyNew: !!since && onlyNew, hidePending };
  const pages = useMemo(() => (data ? selectPages(data, options) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, from, to, since, onlyNew]);
  useEffect(() => { setPreviewIndex(0); }, [pages.length, from, to]);
  useEffect(() => {
    if (jumpTo === null || !pages.length) return;
    const i = pages.findIndex(p => p.start <= jumpTo && jumpTo <= p.end);
    if (i >= 0) setPreviewIndex(i);
    setJumpTo(null);
  }, [jumpTo, pages]);

  // Ticks per year (whole register) and new entries since the chosen date
  const stats = useMemo(() => {
    if (!data) return null;
    const s = { ticks: [0, 0], fresh: 0, pending: 0 };
    for (const row of Object.values(data.cells)) {
      row.forEach((c, i) => {
        if (!c) return;
        if (c.p) { s.pending++; return; } // book tick, number not registered: not a payment yet
        s.ticks[i < 12 ? 0 : 1]++;
        if (c.n) s.fresh++;
      });
    }
    return s;
  }, [data]);

  const printedOn = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

  const openPrint = () => {
    const q = new URLSearchParams(registerOptionsToQuery({ ...options, autoPrint: true })).toString();
    window.open(`/zaka-register-print?${q}`, '_blank');
  };

  const downloadExcel = async () => {
    if (!data || !pages.length) return;
    setDownloading(true);
    try {
      const blob = await buildRegisterWorkbook(data, pages, { ...options, printedOn });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `Zaka Register ${data.years.join('-')} ${padZaka(pages[0].start)}-${padZaka(pages[pages.length - 1].end)}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } catch (e) {
      console.error(e);
      setError('Could not create the Excel file');
    } finally {
      setDownloading(false);
    }
  };

  const page = pages[Math.min(previewIndex, pages.length - 1)];
  const label = 'block text-sm font-medium text-gray-700 mb-1';
  const input = 'w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500';

  return (
    <Layout>
      <style dangerouslySetInnerHTML={{ __html: REGISTER_CSS }} />
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Zaka Register</h1>
          <p className="text-sm text-gray-600">The system&apos;s zaka payments laid out exactly like the hard-copy register books.</p>
        </div>
        <div className="flex gap-2">
          <button onClick={openPrint} disabled={!pages.length || loading}
            className="px-4 py-2 rounded-lg bg-blue-600 text-white font-medium hover:bg-blue-700 disabled:opacity-50">
            Print / Save as PDF
          </button>
          <button onClick={downloadExcel} disabled={!pages.length || loading || downloading}
            className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-medium hover:bg-emerald-700 disabled:opacity-50">
            {downloading ? 'Creating Excel…' : 'Download Excel'}
          </button>
        </div>
      </div>

      <div className="bg-white rounded-lg shadow p-4 mb-4 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <div>
          <label className={label}>Years</label>
          <select value={start} onChange={e => setStart(parseInt(e.target.value, 10))} className={input}>
            {yearPairs().map(y => <option key={y} value={y}>{y} &amp; {y + 1}</option>)}
          </select>
        </div>
        <div>
          <label className={label}>Pages</label>
          <select value={range} onChange={e => setRange(e.target.value)} className={input}>
            <option value="all">All books ({padZaka(1)}–{padZaka(LAST_BOOK_NUMBER)})</option>
            {REGISTER_BOOKS.map(b => <option key={b.book} value={b.book}>Book {b.book} ({padZaka(b.from)}–{padZaka(b.to)})</option>)}
            <option value="custom">Zaka numbers from… to…</option>
          </select>
          {range === 'custom' && (
            <div className="flex gap-2 mt-2">
              <input type="number" min={1} max={LAST_BOOK_NUMBER} value={customFrom} onChange={e => setCustomFrom(e.target.value)} className={input} placeholder="From" />
              <input type="number" min={1} max={LAST_BOOK_NUMBER} value={customTo} onChange={e => setCustomTo(e.target.value)} className={input} placeholder="To" />
            </div>
          )}
          {range === 'custom' && <p className="text-xs text-gray-500 mt-1">Whole book pages are printed.</p>}
        </div>
        <div>
          <label className={label}>Highlight entries recorded since</label>
          <input type="date" value={since} onChange={e => setSince(e.target.value)} className={input} />
          {since && (
            <div className="mt-2 space-y-1 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={markNew} onChange={e => setMarkNew(e.target.checked)} /> Highlight them in yellow</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={onlyNew} onChange={e => setOnlyNew(e.target.checked)} /> Only pages that have new entries</label>
            </div>
          )}
        </div>
        <div className="space-y-2 text-sm">
          <span className={label}>Extras (off = identical to the book)</span>
          <label className="flex items-center gap-2"><input type="checkbox" checked={showSource} onChange={e => setShowSource(e.target.checked)} /> Show how each month was paid (M, C, R…)</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={showTotals} onChange={e => setShowTotals(e.target.checked)} /> Fill the TOTAL column with amounts</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={footer} onChange={e => setFooter(e.target.checked)} /> Footer with book, page and print date</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={!hidePending} onChange={e => setHidePending(!e.target.checked)} /> Show book ticks for unregistered numbers (orange)</label>
        </div>
      </div>

      {error && <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700">{error}</div>}
      {notice && <div className="mb-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800">{notice}</div>}

      {data && stats && (
        <div className="mb-4 flex flex-wrap gap-3 text-sm">
          <span className="px-3 py-1 rounded-full bg-gray-100">{pages.length} page{pages.length === 1 ? '' : 's'} selected</span>
          <span className="px-3 py-1 rounded-full bg-gray-100">{data.years[0]}: {stats.ticks[0].toLocaleString()} months ticked</span>
          <span className="px-3 py-1 rounded-full bg-gray-100">{data.years[1]}: {stats.ticks[1].toLocaleString()} months ticked</span>
          {since && <span className="px-3 py-1 rounded-full bg-yellow-100">{stats.fresh} recorded since {since}</span>}
          {stats.pending > 0 && <span className="px-3 py-1 rounded-full bg-orange-200">{stats.pending} book ticks waiting for a member</span>}
        </div>
      )}

      {data?.outside?.length > 0 && (
        <div className="mb-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-sm">
          <strong>Not shown in the register:</strong> these payments are saved under zaka numbers that are not in any book
          (not a number, or above {LAST_BOOK_NUMBER}). Correct them on the Zaka Payments page:{' '}
          {data.outside.map(o => `${o.zakaNumber} (${o.count})`).join(', ')}
        </div>
      )}

      {pending?.numbers?.length > 0 && (
        <div className="mb-4 rounded-lg border-2 border-orange-300 bg-orange-50 p-4">
          <h2 className="font-semibold text-orange-900">
            Ticked in the book but not registered in the system: {pending.numbers.length} zaka numbers, {pending.tickCount} ticks
          </h2>
          <p className="text-sm text-orange-800 mb-3">
            These numbers have ticks in the hard-copy register but no member in the system, so the ticks are not counted as payments.
            Register the member (or correct the number if the book has a typo), then add the ticks. They show in orange in the register below.
          </p>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm bg-white rounded">
              <thead>
                <tr className="text-left text-orange-900 bg-orange-100">
                  <th className="px-3 py-2">Zaka No</th>
                  <th className="px-3 py-2">Book / page</th>
                  <th className="px-3 py-2">Ticked in the book</th>
                  <th className="px-3 py-2">In the system</th>
                  <th className="px-3 py-2">Action</th>
                </tr>
              </thead>
              <tbody>
                {pending.numbers.map(g => {
                  const byYear = g.ticks.reduce((a, t) => ({ ...a, [t.year]: [...(a[t.year] || []), t.month.slice(0, 3)] }), {});
                  const busy = busyNumber === g.zakaNumber;
                  return (
                    <tr key={g.zakaNumber} className="border-t border-orange-100 align-top">
                      <td className="px-3 py-2"><span className="px-2 py-0.5 rounded bg-orange-300 font-bold">{g.zakaNumber}</span></td>
                      <td className="px-3 py-2">
                        <button onClick={() => showNumber(g.zakaNumber)} className="text-blue-700 underline">Book {g.book} · p.{g.page}</button>
                      </td>
                      <td className="px-3 py-2">
                        {Object.entries(byYear).map(([y, ms]) => <div key={y}><strong>{y}:</strong> {ms.join(', ')}</div>)}
                      </td>
                      <td className="px-3 py-2">
                        {!g.member && <span className="text-red-700">Not registered</span>}
                        {g.member?.duplicate && <span className="text-red-700">More than one member has this number</span>}
                        {g.member?.fullName && <span className="text-emerald-700">Registered: {g.member.fullName}</span>}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap space-x-2">
                        {!g.member && (
                          <a href={`/zaka?new=${parseInt(g.zakaNumber, 10)}`} className="px-3 py-1 rounded bg-blue-600 text-white inline-block">Register member</a>
                        )}
                        {g.member?.fullName && (
                          <button disabled={busy} onClick={() => addPending(g)} className="px-3 py-1 rounded bg-emerald-600 text-white disabled:opacity-50">
                            {busy ? 'Adding…' : `Add ${g.ticks.length} tick${g.ticks.length === 1 ? '' : 's'} to system`}
                          </button>
                        )}
                        <button disabled={busy} onClick={() => dismissPending(g)} className="px-3 py-1 rounded border border-gray-300 bg-white disabled:opacity-50">Not payments</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="bg-white rounded-lg shadow p-4">
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <h2 className="font-semibold text-gray-800">Preview</h2>
          {pages.length > 0 && (
            <>
              <button onClick={() => setPreviewIndex(i => Math.max(0, i - 1))} disabled={previewIndex === 0}
                className="px-3 py-1 border rounded disabled:opacity-40">‹ Prev</button>
              <select value={Math.min(previewIndex, pages.length - 1)} onChange={e => setPreviewIndex(parseInt(e.target.value, 10))}
                className="px-2 py-1 border rounded">
                {pages.map((p, i) => <option key={i} value={i}>Book {p.book} · Page {p.page} ({padZaka(p.start)}–{padZaka(p.end)})</option>)}
              </select>
              <button onClick={() => setPreviewIndex(i => Math.min(pages.length - 1, i + 1))} disabled={previewIndex >= pages.length - 1}
                className="px-3 py-1 border rounded disabled:opacity-40">Next ›</button>
            </>
          )}
        </div>
        {loading && <p className="text-gray-500">Loading payments…</p>}
        {!loading && data && !pages.length && <p className="text-gray-500">No pages match these options.</p>}
        {!loading && page && (
          <div className="overflow-x-auto border rounded bg-gray-100 p-3">
            <div className="inline-block bg-white shadow p-[2mm]">
              <ZakaRegisterPage page={page} years={data.years} cells={data.cells} options={options} printedOn={printedOn} />
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
}
