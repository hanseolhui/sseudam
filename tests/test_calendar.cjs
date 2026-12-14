const test = require('node:test');
const assert = require('node:assert/strict');
const script = require('node:fs').readFileSync(require('node:path').join(__dirname,'../app/static/app.js'),'utf8');
const today = require('node:vm').runInNewContext(script.slice(script.indexOf('function today('),script.indexOf('function nowLocal('))+';today');
test('local observation dates do not move at the UTC day boundary', () => {
  for (const hour of [0,8,9,23]) {
    assert.equal(today(new Date(2026,11,15,hour,59)), '2026-12-15');
    assert.equal(today(new Date(2027,0,1,hour,0)), '2027-01-01');
  }
});
