// Run with: npm run test:billref
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseMpesaTime, kenyaMonthYear } = require('./mpesaDate');

test('M-Pesa time is Kenya time (UTC+3)', () => {
  assert.equal(parseMpesaTime('20260929134600').toISOString(), '2026-09-29T10:46:00.000Z');
  assert.equal(parseMpesaTime('20261205135925').toISOString(), '2026-12-05T10:59:25.000Z');
});

test('unreadable times give null', () => {
  assert.equal(parseMpesaTime(''), null);
  assert.equal(parseMpesaTime(undefined), null);
  assert.equal(parseMpesaTime('yesterday'), null);
});

test('month paid in is the Kenyan calendar month', () => {
  // 1 Dec 01:30 in Kenya is still 30 Nov on a UTC server: must be December
  assert.deepEqual(kenyaMonthYear(parseMpesaTime('20261201013000')), { month: 'December', year: 2026 });
  // 30 Nov 23:30 in Kenya: November
  assert.deepEqual(kenyaMonthYear(parseMpesaTime('20261130233000')), { month: 'November', year: 2026 });
  // New Year just after midnight in Kenya: January of the new year
  assert.deepEqual(kenyaMonthYear(parseMpesaTime('20270101002000')), { month: 'January', year: 2027 });
  assert.deepEqual(kenyaMonthYear(parseMpesaTime('20260929134600')), { month: 'September', year: 2026 });
});
