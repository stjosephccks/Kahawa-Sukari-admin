/**
 * lib/utils/billRefParser.js
 *
 * Parses the free-text BillRefNumber field from M-Pesa C2B payments into
 * structured components: zaka number, payment month, year, and a confidence score.
 *
 * Handles all real-world input patterns observed in production:
 *   "1234"           → { zakaNumber: '1234', month: null,        year: null,  confidence: 'low' }
 *   "1234 september" → { zakaNumber: '1234', month: 'September', year: null,  confidence: 'high' }
 *   "1234 sept"      → { zakaNumber: '1234', month: 'September', year: null,  confidence: 'high' }
 *   "1234 9"         → { zakaNumber: '1234', month: 'September', year: null,  confidence: 'high' }
 *   "1234 sep 2024"  → { zakaNumber: '1234', month: 'September', year: 2024,  confidence: 'high' }
 *   "1234/jan"       → { zakaNumber: '1234', month: 'January',   year: null,  confidence: 'high' }
 *   "sept 1234"      → { zakaNumber: '1234', month: 'September', year: null,  confidence: 'high' }
 *   "1234sept"       → { zakaNumber: '1234', month: 'September', year: null,  confidence: 'high' }
 *   "augst 56"       → { zakaNumber: '56',   month: 'August',    year: null,  confidence: 'high' }
 */

// Canonical month names (index 0 = January)
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

// All known aliases (abbreviations, common variants) for each month (lowercase)
const MONTH_ALIASES = {
  january:   ['jan', 'janu', 'janr'],
  february:  ['feb', 'febu', 'febr', 'febs'],
  march:     ['mar', 'marc', 'mach'],
  april:     ['apr', 'aprl', 'apri'],
  may:       ['may'],
  june:      ['jun'],
  july:      ['jul', 'jly'],
  august:    ['aug', 'augt', 'augst', 'agust', 'augu'],
  september: ['sep', 'sept', 'septem', 'septemb', 'septembe', 'setember', 'sepember'],
  october:   ['oct', 'octo', 'octr', 'otcober', 'octobr'],
  november:  ['nov', 'novem', 'novemb', 'novembe'],
  december:  ['dec', 'dece', 'decemb', 'decembe'],
};

// Build fast lookup: token (lowercase) → canonical month name
const ALIAS_TO_MONTH = {};
MONTHS.forEach((name) => {
  const key = name.toLowerCase();
  ALIAS_TO_MONTH[key] = name; // full name
  (MONTH_ALIASES[key] || []).forEach((alias) => {
    ALIAS_TO_MONTH[alias] = name;
  });
});

/**
 * Levenshtein edit distance between two strings.
 */
function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

const FULL_NAMES = MONTHS.map(m => m.toLowerCase());

/**
 * Try to resolve a text token to ONE canonical month name.
 *
 * Deliberately strict, because references are full of people's names
 * (John, Mary, Martha, Anne, Paul...) that look a lot like month abbreviations.
 *   1. Exact month name or known alias           ("sept", "augst", "otcober")
 *   2. Cut-off month name, 3+ letters            ("octobe", "septemb", "novembe")
 *   3. One-letter typo of a 6+ letter month name,
 *      same first letter, token 6+ letters        ("octobet", "octomber")
 *      (two typos allowed for 8+ letter tokens)   ("setpember")
 */
function resolveMonth(token) {
  const lower = String(token || '').toLowerCase();
  if (!lower) return null;

  if (ALIAS_TO_MONTH[lower]) return ALIAS_TO_MONTH[lower];

  if (lower.length >= 3) {
    const idx = FULL_NAMES.findIndex(name => name.startsWith(lower));
    if (idx !== -1) return MONTHS[idx];
  }

  if (lower.length >= 6) {
    const maxDist = lower.length >= 8 ? 2 : 1;
    let best = null;
    let bestDist = Infinity;
    FULL_NAMES.forEach((name, idx) => {
      if (name.length < 6 || name[0] !== lower[0]) return;
      if (Math.abs(name.length - lower.length) > maxDist) return;
      const dist = editDistance(lower, name);
      if (dist <= maxDist && dist < bestDist) {
        bestDist = dist;
        best = MONTHS[idx];
      }
    });
    if (best) return best;
  }

  return null;
}

/**
 * Resolve a token to one or more months. Besides single months this splits
 * joined month names such as "augsept", "OctoberNovember" or "MarApr".
 * Every part must be an exact month name/alias, so names are never split.
 * @returns {string[]} months in the order written (empty if none)
 */
function resolveMonths(token) {
  const single = resolveMonth(token);
  if (single) return [single];

  const lower = String(token || '').toLowerCase();
  if (lower.length < 6) return [];

  // Segment the whole token into known aliases (shortest-parts-first DP)
  const best = new Array(lower.length + 1).fill(null);
  best[0] = [];
  for (let end = 1; end <= lower.length; end++) {
    for (let start = Math.max(0, end - 9); start <= end - 3; start++) {
      if (!best[start]) continue;
      const part = lower.slice(start, end);
      const m = ALIAS_TO_MONTH[part];
      if (m && (!best[end] || best[start].length + 1 < best[end].length)) {
        best[end] = [...best[start], m];
      }
    }
  }
  const parts = best[lower.length];
  if (parts && parts.length >= 2) return parts;

  // A full month name glued to other words: at the END of the token
  // ("42MONTHOFOCTOBER", "bakJuly") or at the START followed by a capitalised
  // word ("JulyTeresaChoi"). "Augustine" matches neither, so names stay safe.
  // "may" is skipped: too common inside names.
  const raw = String(token);
  for (let idx = 0; idx < FULL_NAMES.length; idx++) {
    const name = FULL_NAMES[idx];
    if (name === 'may' || lower.length <= name.length) continue;
    if (lower.endsWith(name)) return [MONTHS[idx]];
    if (lower.startsWith(name) && /[a-z]/.test(raw[name.length - 1]) && /[A-Z]/.test(raw[name.length])) {
      return [MONTHS[idx]];
    }
  }
  return [];
}

/**
 * Is there a range word/sign (to, through, till, thru, -, /) between the
 * first and the last month mentioned? "Feb-Sep" and "June to November" are
 * ranges; "1386 /St Paul /September" is not.
 */
function hasRangeBetween(raw, firstToken, lastToken) {
  const lowerRaw = raw.toLowerCase();
  const start = lowerRaw.indexOf(firstToken.toLowerCase());
  const end = lowerRaw.lastIndexOf(lastToken.toLowerCase());
  if (start === -1 || end === -1 || end <= start) return false;
  const between = lowerRaw.slice(start + firstToken.length, end);
  return /\b(to|through|till|thru|upto)\b|[\/\-\u2013]/.test(between);
}

/**
 * Try to resolve a numeric token (1–12) to a canonical month name.
 */
function resolveMonthNumber(token) {
  const n = parseInt(token, 10);
  if (!isNaN(n) && n >= 1 && n <= 12) return MONTHS[n - 1];
  return null;
}

/**
 * Main export: parse a BillRefNumber string.
 *
 * @param {string} billRef - Raw BillRefNumber from M-Pesa
 * @returns {{ zakaNumber: string|null, month: string|null, year: number|null, confidence: string, raw: string }}
 *   confidence: 'high' (zaka + month found) | 'low' (zaka found, no month) | 'none' (no zaka found)
 */
function parseBillRef(billRef) {
  const raw = billRef || '';

  if (!raw.trim()) {
    return { zakaNumber: null, month: null, year: null, confidence: 'none', raw };
  }

  // Normalise separators: replace non-alphanumeric characters with space
  // Also separate 'zaka' prefix if concatenated with letters (e.g. "zakaSep" → "zaka Sep")
  const normalised = raw
    .trim()
    .replace(/^zaka(?=[a-zA-Z])/i, 'zaka ')
    .replace(/\szaka(?=[a-zA-Z])/gi, ' zaka ')
    .replace(/[^a-zA-Z0-9]+/g, ' ');

  // Split on spaces AND on transitions between letters and digits
  // e.g. "1234sept" → ["1234", "sept"], "sept1234" → ["sept", "1234"]
  const tokens = normalised
    .split(/\s+/)
    .flatMap(t => t.split(/(?<=\d)(?=[a-zA-Z])|(?<=[a-zA-Z])(?=\d)/))
    .map(t => t.trim())
    .filter(Boolean);

  let zakaNumber = null;
  let month = null;
  let year = null;
  const usedIndices = new Set();

  // Count total digit-only tokens to distinguish 4-digit zaka numbers (e.g. 2038) from years
  const allDigitTokens = tokens.filter(t => /^\d+$/.test(t));

  // --- Pass 1: Find year (4-digit 20xx) ---
  // Only claim a 4-digit 20xx as year if there are multiple digit tokens AND it's not the first token (index 0 is reserved for zakaNumber)
  if (allDigitTokens.length >= 2) {
    tokens.forEach((token, i) => {
      if (!year && i > 0 && /^\d{4}$/.test(token)) {
        const n = parseInt(token, 10);
        if (n >= 2020 && n <= 2099) {
          year = n;
          usedIndices.add(i);
        }
      }
    });
  }

  // --- Pass 2: Find all month tokens (text & ranges) ---
  const monthHits = [];
  tokens.forEach((token, i) => {
    if (usedIndices.has(i) || /^\d+$/.test(token)) return;
    resolveMonths(token).forEach(month => {
      monthHits.push({ month, tokenIndex: i, rawToken: token });
    });
  });

  // Check for range indicators (to, through, till, thru, -, /) in raw string
  const isRange = /\b(to|through|till|thru)\b|[\/\-]/i.test(raw);

  let months = [];
  const isNameRange = monthHits.length >= 2 &&
    monthHits[0].tokenIndex !== monthHits[monthHits.length - 1].tokenIndex &&
    hasRangeBetween(raw, monthHits[0].rawToken, monthHits[monthHits.length - 1].rawToken);
  if (isNameRange) {
    // Expand range between first and last hit
    const firstMonth = monthHits[0].month;
    const lastMonth = monthHits[monthHits.length - 1].month;
    months = expandMonthRange(firstMonth, lastMonth);
    monthHits.forEach(h => usedIndices.add(h.tokenIndex));
  } else if (monthHits.length >= 1) {
    // Collect all discrete month hits in order without duplicates
    months = Array.from(new Set(monthHits.map(h => h.month)));
    monthHits.forEach(h => usedIndices.add(h.tokenIndex));
  }

  // --- Pass 2b: a 2-digit 24-30 right after a month ("Jun 26", "Jan-Aug 26") is the year ---
  // If it is the only number ("Peter Njogu Jun 26") there is no zaka number, so the
  // payment goes to Unmatched for a person instead of being filed under zaka 26.
  if (!year) {
    const monthIdx = new Set(monthHits.map(h => h.tokenIndex));
    tokens.forEach((token, i) => {
      if (year || usedIndices.has(i) || !/^\d{2}$/.test(token) || !monthIdx.has(i - 1)) return;
      const n = parseInt(token, 10);
      if (n >= 24 && n <= 30) { year = 2000 + n; usedIndices.add(i); }
    });
  }

  // --- Pass 3: Identify digit-only tokens not yet consumed ---
  const digitTokens = tokens
    .map((token, i) => ({ token, i }))
    .filter(({ token, i }) => !usedIndices.has(i) && /^\d+$/.test(token));

  if (digitTokens.length === 1) {
    const { token, i } = digitTokens[0];
    if (months.length === 0) {
      // Single number — could be month or zaka. It is the zaka number when it is
      // the whole reference ("004", "4") or zero-padded ("004 zaka"): members
      // 1-12 pay with just their number. Only a bare 1-12 next to other words
      // ("Mary 9") is read as a month (no zaka number -> manual processing).
      const asMonth = resolveMonthNumber(token);
      const wholeReference = tokens.filter(t => t && t.trim()).length === 1;
      const zeroPadded = /^0\d/.test(token);
      if (asMonth && !wholeReference && !zeroPadded) {
        months = [asMonth];
        usedIndices.add(i);
      } else {
        zakaNumber = token;
        usedIndices.add(i);
      }
    } else {
      // Month already found — this number is the zaka number
      zakaNumber = token;
      usedIndices.add(i);
    }
  } else if (digitTokens.length >= 2) {
    // Multiple digit groups: prefer the first digit group as zaka number if non-month, or longest
    // If the first digit group (e.g. 2038 or 3438) is NOT a month number (1-12), it's the zakaNumber!
    const firstDigit = digitTokens[0];
    const isFirstMonthNum = resolveMonthNumber(firstDigit.token) !== null;

    let zakaTokenObj;
    if (!isFirstMonthNum) {
      zakaTokenObj = firstDigit;
    } else {
      // Fall back to longest digit token
      zakaTokenObj = [...digitTokens].sort((a, b) => b.token.length - a.token.length)[0];
    }

    zakaNumber = zakaTokenObj.token;
    usedIndices.add(zakaTokenObj.i);

    // Try remaining digit tokens as month numbers, sorted by original index position (left to right)
    if (months.length === 0) {
      const remainingDigitTokens = digitTokens
        .filter(dt => dt.i !== zakaTokenObj.i)
        .sort((a, b) => a.i - b.i);

      const numMonths = [];
      for (const { token, i } of remainingDigitTokens) {
        const asMonth = resolveMonthNumber(token);
        if (asMonth) {
          numMonths.push({ month: asMonth, num: parseInt(token, 10), index: i });
        }
      }

      if (numMonths.length >= 2 && isRange) {
        // Numeric range e.g. 8-10 -> August, September, October
        const firstMonth = numMonths[0].month;
        const lastMonth = numMonths[numMonths.length - 1].month;
        months = expandMonthRange(firstMonth, lastMonth);
        numMonths.forEach(nm => usedIndices.add(nm.index));
      } else if (numMonths.length >= 1) {
        months = Array.from(new Set(numMonths.map(nm => nm.month)));
        numMonths.forEach(nm => usedIndices.add(nm.index));
      }
    }
  }

  month = months[0] || null;

  // --- Determine confidence ---
  let confidence;
  if (!zakaNumber) {
    confidence = 'none';
  } else if (months.length > 0) {
    confidence = 'high';
  } else {
    confidence = 'low'; // zaka found but no month → caller will use current month
  }

  return { zakaNumber, month, months, year, confidence, raw };
}

/**
 * Expand a month range (e.g. "July", "September" -> ["July", "August", "September"])
 */
function expandMonthRange(startMonth, endMonth) {
  const startIdx = MONTHS.indexOf(startMonth);
  const endIdx = MONTHS.indexOf(endMonth);
  if (startIdx === -1 || endIdx === -1) return [startMonth, endMonth].filter(Boolean);

  if (startIdx <= endIdx) {
    return MONTHS.slice(startIdx, endIdx + 1);
  } else {
    // Handle wrap around year end e.g. November to February
    return [...MONTHS.slice(startIdx), ...MONTHS.slice(0, endIdx + 1)];
  }
}

module.exports = { parseBillRef, resolveMonth, resolveMonths, MONTHS };
