const test = require('node:test');
const assert = require('node:assert');
const { looksLikeNotZaka } = require('./notZakaRef');

test('sadaka / offering style references are not zaka', () => {
  for (const r of ['Sadaka', 'SADAKA', 'sandaka', 'sasaka', 'offering', 'Thanksgiving', 'thnksgvng', 'thksg', '3491_dsgn dedication', '3491_dsgns dedicatn', 'Designated', 'harambee', 'building fund', 'pledge'])
    assert.strictEqual(looksLikeNotZaka(r), true, r);
});

test('normal zaka references are untouched', () => {
  for (const r of ['581 Dec', '3314 Oct-Dec', '004 Dec 25', 'NEW ZAKA', 'zaka sept', '1234', '', null, undefined, 'Tithe 581', 'thanks 581 Dec'])
    assert.strictEqual(looksLikeNotZaka(r), false, String(r));
});
