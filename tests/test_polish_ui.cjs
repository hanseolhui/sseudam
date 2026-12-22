// 2026-12-22 다듬기: 화면 없이 확인할 수 있는 작은 함수들
const { test } = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const source = fs.readFileSync('app/static/app.js', 'utf8');
const cut = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
const load = code => { const c = vm.createContext({}); vm.runInContext(code, c); return c; };

test('첫 실행 안내: 체크를 켠 칸에 적은 학급은 모두 만들어진다', () => {
  const c = load(cut('function obOrgKind(', 'function showOnboarding('));
  const r = c.obClassesFrom({ subjOn: true, subj: '과학', classes: '2-3, 2-5', homeOn: true, home: '2-3', clubOn: true, club: '과학탐구반' }, '');
  assert.equal(r.error, '');
  assert.deepEqual(JSON.parse(JSON.stringify(r.make)), [
    { kind: '교과', grade: 2, class_no: 3, subject: '과학' }, { kind: '교과', grade: 2, class_no: 5, subject: '과학' },
    { kind: '담임', grade: 2, class_no: 3 }, { kind: '동아리', subject: '과학탐구반' }]);
});
test('첫 실행 안내: «2학년 3반» 처럼 적어도 알아본다 · 같은 반을 두 번 적으면 하나만', () => {
  const c = load(cut('function obOrgKind(', 'function showOnboarding('));
  const r = c.obClassesFrom({ subjOn: true, subj: '국어', classes: '2학년 3반, 2-3, 1학년 2반' }, '');
  assert.deepEqual([...r.make.map(x => x.grade + '-' + x.class_no)], ['2-3', '1-2']);
});
test('첫 실행 안내: 적었는데 못 알아본 칸은 조용히 버리지 않고 알려 준다', () => {
  const c = load(cut('function obOrgKind(', 'function showOnboarding('));
  assert.match(c.obClassesFrom({ subjOn: true, classes: '2반' }, '').error, /학년-반/);
  assert.match(c.obClassesFrom({ subjOn: true, classes: '2-1', homeOn: true, home: '삼반' }, '').error, /담임 학급/);
  assert.match(c.obClassesFrom({ subjOn: true }, '').error, /하나 이상/);
});
test('첫 실행 안내: 체크를 끈 칸은 만들지 않는다', () => {
  const c = load(cut('function obOrgKind(', 'function showOnboarding('));
  const r = c.obClassesFrom({ subjOn: false, classes: '2-1', homeOn: true, home: '2-3', clubOn: false, club: '방송반' }, '');
  assert.deepEqual([...r.make.map(x => x.kind)], ['담임']);
});
test('첫 실행 안내: 학교 밖 선생님은 소속 유형에 맞는 학급이 이름으로 만들어진다', () => {
  const c = load(cut('function obOrgKind(', 'function showOnboarding('));
  assert.equal(c.obOrgKind('유치원·어린이집'), '유아반');
  assert.equal(c.obOrgKind('학원·교습소'), '학원·과외');
  assert.equal(c.obOrgKind('과외'), '학원·과외');
  assert.equal(c.obOrgKind('PT·필라테스'), 'PT·필라테스');
  assert.equal(c.obOrgKind('방과후·돌봄'), '기타');
  assert.equal(c.obOrgKind('학교'), '');
  assert.equal(c.obOrgKind(''), '');
  const r = c.obClassesFrom({ names: '해바라기반, 장미반,, 해바라기반' }, '유아반');
  assert.deepEqual(JSON.parse(JSON.stringify(r.make)), [{ kind: '유아반', subject: '해바라기반' }, { kind: '유아반', subject: '장미반' }]);
  assert.match(c.obClassesFrom({ names: ' ' }, '유아반').error, /이름/);
});

test('«○○ 처음으로» 단추: 같은 곳으로 가는 뒤로 단추가 있거나 눌러도 제자리인 화면에서는 숨긴다', () => {
  const c = load(cut('function menuHomeNeeded(', 'async function router('));
  assert.equal(c.menuHomeNeeded(['recording', '1'], '#/recordings', '#/recording/1'), false);
  assert.equal(c.menuHomeNeeded(['class', '1'], '#/classes', '#/class/1'), false);
  assert.equal(c.menuHomeNeeded(['drafts', '4'], '#/drafts', '#/drafts/4'), false);
  assert.equal(c.menuHomeNeeded(['recordings'], '#/recordings', '#/recordings'), false);
  assert.equal(c.menuHomeNeeded(['student', '1'], '#/classes', '#/student/1'), true);
  assert.equal(c.menuHomeNeeded(['term-review'], '#/drafts', '#/term-review'), true);
});

test('시간표 칸의 학급 이름: 학년·반이 없는 학급이 null-null 로 보이지 않는다', () => {
  const c = load(cut('function shortClassName(', 'function whoWord('));
  assert.equal(c.shortClassName({ grade: 2, class_no: 3, subject: '과학', kind: '교과' }), '2-3 과학');
  assert.equal(c.shortClassName({ grade: 2, class_no: 3, subject: '', kind: '담임' }), '2-3 담임');
  assert.equal(c.shortClassName({ grade: null, class_no: null, subject: '과학탐구반', kind: '동아리', label: '동아리 과학탐구반' }), '과학탐구반');
  assert.doesNotMatch(c.shortClassName({ grade: null, class_no: null, subject: '', kind: '기타', label: '모둠' }), /null/);
});

test('상태 낱말과 폴더 경로를 읽을 수 있는 말로 보여 준다', () => {
  const c = load('function esc(s){return String(s)}\nconst STATUS_COLOR={};\n' + cut('const STATUS_LABEL', 'function kindBadge('));
  assert.equal(c.statusLabel('전사완료'), '받아쓰기 끝');
  assert.equal(c.statusLabel('확인필요'), '확인 필요');
  assert.equal(c.statusLabel('완료'), '완료');
  assert.equal(c.prettyPath('/Users/someone/Library/Mobile Documents/com~apple~CloudDocs/쓰담 녹음'), 'iCloud Drive › 쓰담 녹음');
  assert.equal(c.prettyPath('/Users/someone/Downloads'), '~/Downloads');
  assert.equal(c.prettyPath('C:\\Users\\someone\\Documents\\쓰담 녹음'), '내 폴더 › Documents\\쓰담 녹음');
});
