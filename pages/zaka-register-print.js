// Print view of the zaka register: only the book pages, no admin menu, so the
// browser's "Save as PDF" / print gives pages identical to the hard copy.
// Opened from /zaka-register with the chosen options in the URL.
import Head from "next/head";
import { useRouter } from "next/router";
import { useSession } from "next-auth/react";
import { useEffect, useMemo, useState } from "react";
import axios from "axios";
import ZakaRegisterPage, { REGISTER_CSS } from "@/components/ZakaRegisterPage";
import { padZaka, registerOptionsFromQuery, selectPages } from "@/lib/zakaRegister";

export default function ZakaRegisterPrint() {
  const router = useRouter();
  const { status } = useSession();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const opts = useMemo(() => registerOptionsFromQuery(router.query), [router.query]);

  useEffect(() => {
    if (!router.isReady || status !== 'authenticated') return;
    axios.get('/api/zakapayments/register', { params: { start: opts.start, ...(opts.since && { since: opts.since }) } })
      .then(r => setData(r.data))
      .catch(e => setError(e.response?.data?.error || 'Could not load the register'));
  }, [router.isReady, status, opts.start, opts.since]);

  const pages = useMemo(() => (data ? selectPages(data, opts) : []), [data, opts]);
  const printedOn = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

  // Open the print dialog once the pages are on screen
  useEffect(() => {
    if (pages.length && opts.autoPrint) {
      const t = setTimeout(() => window.print(), 800);
      return () => clearTimeout(t);
    }
  }, [pages.length, opts.autoPrint]);

  const title = data
    ? `Zaka Register ${data.years.join('-')}${pages.length ? ` ${padZaka(pages[0].start)}-${padZaka(pages[pages.length - 1].end)}` : ''}`
    : 'Zaka Register';

  let message = null;
  if (status === 'loading') message = 'Loading…';
  else if (status !== 'authenticated') message = 'Please log in to the admin first, then open the register again.';
  else if (error) message = error;
  else if (!data) message = 'Building the register…';
  else if (!pages.length) message = 'No pages match the options you chose.';

  return (
    <>
      <Head><title>{title}</title></Head>
      <style dangerouslySetInnerHTML={{ __html: REGISTER_CSS + `
        body { background: #e5e7eb; }
        .zr-sheets { display: flex; flex-direction: column; align-items: center; gap: 6mm; padding: 6mm 0; }
        .zr-sheets .zr-page { padding: 0 2mm; box-shadow: 0 1px 6px rgba(0,0,0,.25); }
        @media print { body { background: #fff; } .zr-sheets { display: block; padding: 0; }
          .zr-sheets .zr-page { box-shadow: none; padding: 0; } }
      ` }} />
      <div className="zr-no-print" style={{ position: 'sticky', top: 0, zIndex: 10, background: '#1f2937', color: '#fff',
        padding: '10px 16px', display: 'flex', gap: 16, alignItems: 'center', fontFamily: 'Arial, sans-serif', fontSize: 14 }}>
        <strong>{title}</strong>
        {pages.length > 0 && <span>{pages.length} page{pages.length === 1 ? '' : 's'} · A4 landscape</span>}
        {pages.length > 0 && (
          <button onClick={() => window.print()} style={{ marginLeft: 'auto', background: '#2563eb', color: '#fff',
            border: 0, borderRadius: 6, padding: '6px 14px', cursor: 'pointer' }}>
            Print / Save as PDF
          </button>
        )}
      </div>
      {message
        ? <p className="zr-no-print" style={{ fontFamily: 'Arial, sans-serif', padding: 24 }}>{message}</p>
        : (
          <div className="zr-sheets">
            {pages.map(p => (
              <ZakaRegisterPage key={`${p.book}-${p.page}`} page={p} years={data.years} cells={data.cells}
                options={{ ...opts, since: data.since }} printedOn={printedOn} />
            ))}
          </div>
        )}
    </>
  );
}
