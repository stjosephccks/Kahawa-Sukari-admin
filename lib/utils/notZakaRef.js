// References that say the money is for another collection (sadaka, offering,
// thanksgiving, designated/dedication, harambee, building, pledge), not zaka.
// These must never be auto-recorded as zaka and never trigger a zaka SMS,
// even when the reference also carries a zaka number (e.g. "3491_dsgn dedication").
const NOT_ZAKA_RE = /sadaka|sandaka|sasaka|saddaka|offering|th?a?nks?g|thanksgiv|thksg|dsgn|desig?nat|dedicat|harambee|building|pledge/i;

function looksLikeNotZaka(ref) {
  return NOT_ZAKA_RE.test(String(ref || ''));
}

module.exports = { looksLikeNotZaka, NOT_ZAKA_RE };
