const { parseBillRef } = require('./lib/utils/billRefParser.js');

const cases = [
  '4050 Sept Oct',
  '4050 August and September',
  '130 July to Sept 2026',
  '281 Aug-Nov',
  '0435#August/Sept',
  '4050 8-10',
  '4050 Sept, Oct, Nov',
  '4050 Aug & Sep'
];

cases.forEach(c => {
  console.log(`--- ${c} ---`);
  console.log(parseBillRef(c));
});
