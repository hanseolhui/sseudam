const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('app/static/app.js','utf8');const c=vm.createContext({});vm.runInContext(source.slice(source.indexOf('function aiGuidance('),source.indexOf('async function viewSettings(')),c);
test('free workflow includes returning and saving the external result',()=>{const s=c.aiGuidance({draft:'manual'},{});assert.match(s,/결과 붙여넣기/);assert.match(s,/저장·수정/);assert.match(s,/플러스 전용/)});
test('paid draft discloses cloud transmission and review',()=>{const s=c.aiGuidance({draft:'gemini'},{});assert.match(s,/외부 AI로 전송/);assert.match(s,/기록과 대조/)});
test('offline state preserves existing records and does not imply an internet-free external AI',()=>{ const text=c.aiGuidance({draft:'gemini'},{offline:true}); assert.match(text,/저장된 기록·초안은 계속 보고 수정/); assert.match(text,/외부 AI도 인터넷이 필요/); });
