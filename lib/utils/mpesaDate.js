// M-Pesa sends TransTime as "YYYYMMDDHHmmss" in Kenya time (EAT, UTC+3).
// The server runs on UTC, so the offset must be explicit.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const EAT_OFFSET_MS = 3 * 3600 * 1000;

/** "20260929134600" -> Date for 29 Sep 2026 13:46:00 Kenya time (null if unreadable) */
function parseMpesaTime(transTime) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(String(transTime || '').trim());
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+03:00`);
  return isNaN(d) ? null : d;
}

/** Calendar month and year of a moment, in Kenya time. */
function kenyaMonthYear(date) {
  const k = new Date(date.getTime() + EAT_OFFSET_MS);
  return { month: MONTHS[k.getUTCMonth()], year: k.getUTCFullYear() };
}

module.exports = { parseMpesaTime, kenyaMonthYear, MONTHS };
