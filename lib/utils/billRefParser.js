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

/**
 * Try to resolve a text token to a canonical month name.
 * Priority: exact/alias match → fuzzy match (edit distance ≤ 2, only for tokens ≥ 4 chars)
 */
function resolveMonth(token) {
  const lower = token.toLowerCase();

  // Exact or alias match
  if (ALIAS_TO_MONTH[lower]) return ALIAS_TO_MONTH[lower];

  // Skip fuzzy for very short tokens to avoid false positives
  if (lower.length < 4) return null;

  // Fuzzy match against all known aliases
  let best = null;
  let bestDist = Infinity;
  for (const [alias, month] of Object.entries(ALIAS_TO_MONTH)) {
    if (Math.abs(alias.length - lower.length) > 2) continue;
    const dist = editDistance(lower, alias);
    if (dist < bestDist && dist <= 2) {
      bestDist = dist;
      best = month;
    }
  }
  return best;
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
    const resolved = resolveMonth(token);
    if (resolved) {
      monthHits.push({ month: resolved, tokenIndex: i, rawToken: token });
    }
  });

  // Check for range indicators (to, through, till, thru, -, /) in raw string
  const isRange = /\b(to|through|till|thru)\b|[\/\-]/i.test(raw);

  let months = [];
  if (monthHits.length >= 2 && isRange) {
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

  // --- Pass 3: Identify digit-only tokens not yet consumed ---
  const digitTokens = tokens
    .map((token, i) => ({ token, i }))
    .filter(({ token, i }) => !usedIndices.has(i) && /^\d+$/.test(token));

  if (digitTokens.length === 1) {
    const { token, i } = digitTokens[0];
    if (months.length === 0) {
      // Single number — could be month or zaka. Prefer month if 1-12, else zaka.
      const asMonth = resolveMonthNumber(token);
      if (asMonth) {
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

module.exports = { parseBillRef, resolveMonth, MONTHS };
