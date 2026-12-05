// Run with: npm run test:billref   (Node's built-in test runner, no dependencies)
// Every reference below is a real BillRefNumber seen in production.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseBillRef } = require('./billRefParser');

const check = (ref, zakaNumber, months, year = null) => {
  const p = parseBillRef(ref);
  assert.equal(p.zakaNumber, zakaNumber, `zaka number for "${ref}"`);
  assert.deepEqual(p.months, months, `months for "${ref}"`);
  assert.equal(p.year, year, `year for "${ref}"`);
};

test('plain zaka number and month', () => {
  check('1234', '1234', []);
  check('2074 November', '2074', ['November']);
  check('2609-November', '2609', ['November']);
  check('3263 Oct. Contri', '3263', ['October']);
  check('0318/11/2026', '0318', ['November'], 2026);
  check('0030 st John October 2026', '0030', ['October'], 2026);
});

test('people and group names are NOT months', () => {
  check('409 Anne&David sept', '409', ['September']);
  check('409 Anne &David', '409', []);
  check('rose 143 Oct st mary', '143', ['October']);
  check('rose 143 st.Mary', '143', []);
  check('Martha Meme 948', '948', []);
  check('816 Mercy', '816', []);
  check('1105 St.paul', '1105', []);
  check('2125 Paul St Ambrose', '2125', []);
  check('Alison 945july stan', '945', ['July']);
  check('sarah odeny', null, []);
  check('radio maria', null, []);
  check('None', null, []);
  check('Lucy Mwangi 807', '807', []);
  check('office test', null, []);
  check('Augustine 1200', '1200', []);
  check('1200 Augustina', '1200', []);
  check('Mayaka 300', '300', []);
  check('Juliet 300', '300', []);
});

test('a "/" or "-" elsewhere in the reference is not a month range', () => {
  check('1386 /St Paul jumuiya /September', '1386', ['September']);
  check('1386st Paul jumuiya November', '1386', ['November']);
});

test('several months in one payment', () => {
  check('2956SEPT-OCT', '2956', ['September', 'October']);
  check('2230 Sept Oct 2026', '2230', ['September', 'October'], 2026);
  check('1832Jul Aug,Sept', '1832', ['July', 'August', 'September']);
  check('2172  Nov December', '2172', ['November', 'December']);
  check('368/September/Octobe', '368', ['September', 'October']);
});

test('month ranges', () => {
  check('#735 Feb-Sep 2026', '735',
    ['February', 'March', 'April', 'May', 'June', 'July', 'August', 'September'], 2026);
  check('1178 June to November', '1178',
    ['June', 'July', 'August', 'September', 'October', 'November']);
  check('4050 8-10', '4050', ['August', 'September', 'October']);
  check('3314-09/12', '3314', ['September', 'October', 'November', 'December']);
});

test('months written together without spaces', () => {
  check('3360-OctoberNovember', '3360', ['October', 'November']);
  check('1832MarApr,May, Jun', '1832', ['March', 'April', 'May', 'June']);
  check('2007AugSept', '2007', ['August', 'September']);
  check('42MONTHOFOCTOBER', '42', ['October']);
  check('1304- JulyTeresaChoi', '1304', ['July']);
  check('Evaline 1213 bakJuly', '1213', ['July']);
});

test('misspelt and cut-off month names still work', () => {
  check('328 octobet', '328', ['October']);
  check('1200 octomber', '1200', ['October']);
  check('1200 novembe', '1200', ['November']);
  check('1200 septemb', '1200', ['September']);
  check('augst 56', '56', ['August']);
});

test('members 1-12 paying with just their number', () => {
  check('004', '004', []);
  check('4', '4', []);
  check('0004', '0004', []);
  check('12', '12', []);
  check('004 zaka', '004', []);
  check('007 August', '007', ['August']);
  // a small number next to a name stays ambiguous: month, no zaka number
  check('Mary 9', null, ['September']);
});

test('a short year after a month is the year, not the zaka number', () => {
  const p = parseBillRef('979- Jan-Aug 26');
  assert.equal(p.zakaNumber, '979'); assert.equal(p.year, 2026); assert.equal(p.months.length, 8);
  // only number is "26" after a month: no zaka number -> Unmatched for a person
  check('Peter Njogu Jun 26', null, ['June'], 2026);
  check('Aug 26 1234', '1234', ['August'], 2026);
  check('augst 56', '56', ['August']);
  check('26 August', '26', ['August']);
});
