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

// ── 쓰던 글 지키기 ──
function keeper() {
  const els = new Map();
  const mk = (id, base, extra) => {
    const fired = [];
    const el = Object.assign({ id, tagName: 'TEXTAREA', readOnly: false, defaultValue: base, value: base, dataset: {}, inView: true,
      getAttribute: () => null, dispatchEvent: e => { fired.push(e.type); } }, extra || {});
    el.fired = fired; els.set(id, el); return el;
  };
  const c = vm.createContext({
    view: { contains: el => !!el && el.inView },
    $$: sel => [...els.values()].filter(el => el.inView && (sel === '[data-dirty]' ? el.dataset.dirty : sel === 'textarea[data-dirty]' ? el.dataset.dirty && el.tagName === 'TEXTAREA' : false)),
    document: { getElementById: id => els.get(id) || null },
    Event: function (type) { this.type = type; },
  });
  vm.runInContext(cut('const typed = new Map();', "const LEAVE_ASK") + '\nthis.api = { typed, noteTyped, clearDirty, rememberTyped, restoreTyped, unsavedText, setHash: h => { viewHash = h; } };', c);
  return { mk, els, k: c.api };
}

test('화면을 다시 그려도 고치던 글이 남는다 — 서버 글이 그대로일 때만', () => {
  const { mk, k } = keeper();
  k.setHash('/student/1');
  const old = mk('d-text', '처음 초안');
  old.value = '처음 초안 고치는 중'; old.dataset.dirty = '1';
  k.rememberTyped();
  // 같은 서버 글로 다시 그려짐 → 쓰던 글을 되돌리고 '고치는 중' 표시도 되살린다
  const again = mk('d-text', '처음 초안');
  k.restoreTyped('/student/1');
  assert.equal(again.value, '처음 초안 고치는 중');
  assert.equal(again.dataset.dirty, '1');
  assert.deepEqual(again.fired, ['input']);
  // 서버 글이 바뀌어 다시 그려짐(새 초안이 옴) → 새 글을 둔다
  k.rememberTyped();
  const fresh = mk('d-text', '새로 만든 초안');
  k.restoreTyped('/student/1');
  assert.equal(fresh.value, '새로 만든 초안');
  assert.equal(fresh.dataset.dirty, undefined);
  assert.equal(k.typed.size, 0);
});

test('쓰던 글은 다른 화면(다른 학생)의 같은 칸으로 넘어가지 않고, 저장한 칸은 되살리지 않는다', () => {
  const { mk, k } = keeper();
  k.setHash('/student/1');
  const a = mk('d-text', ''); a.value = '1번 학생에게 쓰던 글'; a.dataset.dirty = '1';
  k.rememberTyped();
  const b = mk('d-text', '');
  k.restoreTyped('/student/2');
  assert.equal(b.value, '');
  // 저장한 칸: 표시와 기억을 함께 지운다
  k.setHash('/class/1');
  const bulk = mk('bulk', ''); bulk.value = '가람\n나래'; bulk.dataset.dirty = '1';
  k.noteTyped(bulk);
  bulk.value = ''; k.clearDirty(bulk);
  const bulk2 = mk('bulk', '');
  k.restoreTyped('/class/1');
  assert.equal(bulk2.value, '');
});

test('떠나기 전에 묻는 것은 저장하지 않은 긴 글이 있을 때뿐이다', () => {
  const { mk, k } = keeper();
  assert.equal(k.unsavedText(), false);
  const t = mk('r-transcript', '받아쓴 글');
  t.dataset.dirty = '1';
  assert.equal(k.unsavedText(), false);            // 건드렸지만 글은 그대로
  t.value = '받아쓴 글을 고침';
  assert.equal(k.unsavedText(), true);
  const title = mk('r-title', '제목', { tagName: 'INPUT' });
  t.value = '받아쓴 글'; title.value = '새 제목'; title.dataset.dirty = '1';
  assert.equal(k.unsavedText(), false);            // 짧은 칸은 묻지 않는다
});
