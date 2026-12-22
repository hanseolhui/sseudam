/* 쓰담 프론트엔드 (외부 라이브러리 없음) */
'use strict';

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
const view = $('#view');
const state = { settings: null, classes: [], jobsActive: 0, lastJobIds: '', term: null };

// ───────────────────────── 학기 ─────────────────────────
// 학년도는 3월에 시작: 3~8월 = 1학기, 9~2월 = 2학기 (1·2월은 전년도 2학기)
function currentTerm(d) {
  d = d || new Date();
  const m = d.getMonth() + 1, y = d.getFullYear();
  if (m >= 3 && m <= 8) return { year: y, semester: 1 };
  return m >= 9 ? { year: y, semester: 2 } : { year: y - 1, semester: 2 };
}
function nextTerm(t) { return t.semester === 1 ? { year: t.year, semester: 2 } : { year: t.year + 1, semester: 1 }; }
function prevTerm(t) { return t.semester === 2 ? { year: t.year, semester: 1 } : { year: t.year - 1, semester: 2 }; }
function termKey(t) { return t.year + '-' + t.semester; }
function termLabel(t) { return `${t.year}년 ${t.semester}학기`; }
function sameTerm(a, b) { return a && b && +a.year === +b.year && +a.semester === +b.semester; }
function isCurrentTerm(t) { return sameTerm(t || state.term, currentTerm()); }
function inTerm(c, t) { return sameTerm(c, t || state.term); }
function termClasses(t) { return state.classes.filter(c => inTerm(c, t)); }
function store(kind, key, val) {
  try {
    const st = kind === 'session' ? sessionStorage : localStorage;
    if (val === undefined) return st.getItem(key);
    st.setItem(key, val);
  } catch (e) { return null; }
  return null;
}
(function initTerm() {
  const saved = store('session', 'sseudam.term');
  const m = saved && saved.match(/^(\d{4})-([12])$/);
  state.term = m ? { year: +m[1], semester: +m[2] } : currentTerm();
})();
function setTerm(t, go) {
  if (!go && unsavedText() && !confirmBox(LEAVE_ASK)) { renderTermSwitch(); return; }
  state.term = { year: +t.year, semester: +t.semester };
  store('session', 'sseudam.term', termKey(state.term));
  renderTermSwitch();
  if (go && location.hash !== go) location.hash = go; else router(!go);
}
function allTerms() {
  const map = {};
  [currentTerm(), state.term].concat(state.classes).forEach(c => { if (c && c.year && c.semester) map[termKey(c)] = { year: +c.year, semester: +c.semester }; });
  return Object.values(map).sort((a, b) => (b.year - a.year) || (b.semester - a.semester));
}
function renderTermSwitch() {
  const sel = $('#term-select'); if (!sel) return;
  const cur = currentTerm();
  sel.innerHTML = allTerms().map(t => `<option value="${termKey(t)}" ${sameTerm(t, state.term) ? 'selected' : ''}>${termLabel(t)}${sameTerm(t, cur) ? ' · 지금' : ''}</option>`).join('')
    + '<option value="archive">지난 학기 모아 보기…</option>';
  const b = $('#term-banner');
  if (isCurrentTerm()) b.classList.add('hidden');
  else {
    b.innerHTML = `<span>📚 <b>${termLabel(state.term)}</b> 기록을 보고 있어요. 대시보드·학급·초안이 이 학기 것만 보여요.</span> <button class="sm" id="tb-back">이번 학기(${termLabel(cur)})로 돌아가기</button>`;
    b.classList.remove('hidden');
    $('#tb-back').onclick = () => setTerm(cur);
  }
}
$('#term-select').addEventListener('change', e => {
  const v = e.target.value;
  if (v === 'archive') { renderTermSwitch(); location.hash = '#/archive'; return; }
  const [y, sm] = v.split('-').map(Number);
  setTerm({ year: y, semester: sm });
});

const CATEGORIES = ['발표', '토론', '탐구', '과제', '수업태도', '협업', '질문', '성장', '상담', '기타'];
const STATUS_COLOR = { '보관됨': 'amber', '대기중': 'blue', '전사중': 'blue', '전사완료': 'blue', '분리중': 'blue',
  '확인필요': 'amber', '완료': 'green', '오류': 'red', '일반메모': 'gray' };

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function neisBytes(t) {
  let n = 0;
  for (const ch of (t || '').replace(/\r\n/g, '\n')) n += ch === '\n' ? 2 : (ch.charCodeAt(0) < 128 ? 1 : 3);
  return n;
}
function today(now = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
function nowLocal() {
  const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}
function fmtDate(s) { return s ? String(s).slice(0, 16).replace('T', ' ') : ''; }

async function api(path, body, opts) {
  opts = opts || {};
  const init = { method: body === undefined ? 'GET' : 'POST', headers: { 'X-Seteuk': '1' } };
  if (body !== undefined) {
    if (body instanceof Blob || body instanceof ArrayBuffer) { init.body = body; init.headers['Content-Type'] = 'application/octet-stream'; }
    else { init.body = JSON.stringify(body); init.headers['Content-Type'] = 'application/json'; }
  }
  let res;
  try { res = await fetch(path, init); }
  catch (e) { waitForServer(); throw new Error('쓰담과 연결이 끊겼어요. 쓰담이 꺼져 있으면 다시 열어 주세요.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(data.error || ('오류 ' + res.status)); if (!opts.silent) toast(err.message, true); throw err; }
  return data;
}

// 서버가 잠깐 내려가면(업데이트로 다시 켜지는 중) 안내를 띄우고, 다시 응답하면 새로고침
let waitingServer = false, quitting = false;
function waitForServer() {
  if (waitingServer || quitting) return;
  waitingServer = true;
  const ov = document.createElement('div');
  ov.className = 'restart-overlay'; ov.setAttribute('role', 'alertdialog'); ov.setAttribute('aria-live', 'assertive');
  ov.innerHTML = `<div class="restart-box">${MASCOT}<h2>쓰담과 다시 연결하는 중…</h2><p class="muted">새 버전으로 바뀌는 중이면 곧 화면이 저절로 새로고침돼요.<br>1분이 지나도 그대로면 쓰담을 다시 열어 주세요.</p><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span></div>`;
  setTimeout(() => { if (waitingServer) document.body.appendChild(ov); }, 600);
  const tick = async () => {
    try {
      const r = await fetch('/api/version', { cache: 'no-store' });
      if (r.ok) {
        if (unsavedText() || modalHasTyped()) {   // 쓰던 글이 있으면 저절로 새로고침하지 않는다
          waitingServer = false; ov.remove();
          toast('쓰담이 다시 켜졌어요. 쓰던 글을 저장한 뒤 새로고침해 주세요.', false, { label: '새로고침', run: () => location.reload() });
          return;
        }
        location.reload(); return;
      }
    } catch (e) { /* 아직 */ }
    setTimeout(tick, 2000);
  };
  setTimeout(tick, 1500);
}

let toastTimer;
function toast(msg, isErr, action) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (isErr ? ' err' : '');
  if (action) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = action.label;
    b.onclick = async () => { t.classList.add('hidden'); await action.run(); };
    t.appendChild(b);
  }
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), isErr ? 6000 : (action ? 6500 : 2600));
}
// 받침에 맞는 조사 (을/를)
function eul(word) {
  const w = String(word || '').replace(/[\s'")\]]+$/, ''), c = w.charCodeAt(w.length - 1);
  if (c >= 0xAC00 && c <= 0xD7A3) return (c - 0xAC00) % 28 ? '을' : '를';
  return /[0-9]$/.test(w) ? '을' : '을(를)';
}
// 휴지통으로 옮긴 뒤 '되돌리기' 버튼이 달린 알림
function trashedToast(what, res, after) {
  if (!res || !res.trash_id) { toast(`${what}${eul(what)} 지웠어요`); return; }
  toast(`${what}${eul(what)} 휴지통으로 옮겼어요`, false, { label: '되돌리기', run: async () => {
    await api('/api/trash/restore', { id: res.trash_id }); toast('되살렸어요'); after ? after() : router(true);
  } });
}

let modalReturnFocus = null, modalTyped = false;
function modal(html, onMount) {
  const wasOpen = !$('#modal').classList.contains('hidden');
  if (!wasOpen) { modalReturnFocus = document.activeElement; modalTyped = false; }
  const box = $('#modal-box');
  box.innerHTML = html;
  const h = $('h2', box);
  if (h) { h.id = 'modal-title'; box.setAttribute('aria-labelledby', 'modal-title'); } else box.removeAttribute('aria-labelledby');
  $('#modal').classList.remove('hidden');
  if (onMount) onMount(box);
  if (!box.contains(document.activeElement)) {
    const f = $('input:not([type=hidden]):not([disabled]), textarea, select, button.primary, button', box);
    if (f) f.focus();
  }
}
function closeModal() {
  if ($('#modal').classList.contains('hidden')) return;
  $('#modal').classList.add('hidden'); $('#modal-box').innerHTML = ''; modalTyped = false;
  if (modalReturnFocus && document.body.contains(modalReturnFocus)) { try { modalReturnFocus.focus(); } catch (e) { /* */ } }
  modalReturnFocus = null;
}
// 창 안에 적던 글이 있으면 Esc · 바깥 누르기로는 바로 닫지 않고 한 번 묻는다 (단추로 닫는 것은 그대로)
const TYPED_SKIP = /^(checkbox|radio|file|range|color|hidden|button|submit)$/;
$('#modal-box').addEventListener('input', e => {
  const t = e.target;
  if (t.matches && t.matches('textarea, input') && !t.readOnly && !TYPED_SKIP.test(t.type)) modalTyped = true;
});
function modalHasTyped() {
  if (!modalTyped || $('#modal').classList.contains('hidden')) return false;
  return $$('textarea, input', $('#modal-box')).some(el => !el.readOnly && !TYPED_SKIP.test(el.type) && String(el.value || '').trim());
}
function dismissModal() {
  if ($('#modal').classList.contains('hidden')) return;
  if (!modalHasTyped() || confirmBox('적던 내용이 있어요. 창을 닫을까요?\n(닫으면 적던 내용은 사라져요)')) closeModal();
}
$('#modal').addEventListener('mousedown', e => { if (e.target.id === 'modal') dismissModal(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { if (!$('#search').classList.contains('hidden')) closeSearch(); else dismissModal(); }
});
// Tab 으로 창 뒤 화면까지 넘어가지 않게 창 안에서 돈다
function trapTab(e, box) {
  if (e.key !== 'Tab') return;
  const f = $$('a[href], button, input, select, textarea, [tabindex]', box)
    .filter(el => !el.disabled && el.type !== 'hidden' && el.tabIndex >= 0 && el.getClientRects().length);
  if (!f.length) { e.preventDefault(); return; }
  const first = f[0], last = f[f.length - 1], ae = document.activeElement;
  if (e.shiftKey && (ae === first || !box.contains(ae))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (ae === last || !box.contains(ae))) { e.preventDefault(); first.focus(); }
}
$('#modal').addEventListener('keydown', e => trapTab(e, $('#modal-box')));
$('#search').addEventListener('keydown', e => trapTab(e, $('#search')));

function confirmBox(msg) { return window.confirm(msg); }

/** 글을 클립보드에 넣는다. 막혀 있으면 «복사했습니다»라고 하지 않고 직접 복사할 수 있게 글을 보여 준다. */
async function copyText(text) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; }
  catch (e) {
    const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    ta.remove();
  }
  if (ok) { toast('복사했습니다'); return true; }
  if (!$('#modal').classList.contains('hidden')) { toast('복사하지 못했어요. 글을 직접 골라 복사해 주세요.', true); return false; }
  modal(`<h2>직접 복사해 주세요</h2>
    <p class="muted">이 컴퓨터에서는 자동 복사가 막혀 있어요. 아래 글이 모두 골라져 있으니 ${IS_MAC ? '⌘C' : 'Ctrl+C'} 를 눌러 복사하세요.</p>
    <textarea id="copy-fallback" class="prompt-box" readonly rows="12" style="width:100%" aria-label="복사할 글"></textarea>
    <div class="modal-actions"><button class="primary" id="copy-fallback-x">닫기</button></div>`, box => {
    const ta = $('#copy-fallback', box); ta.value = text; ta.focus(); ta.select();
    $('#copy-fallback-x', box).onclick = closeModal;
  });
  return false;
}

async function loadClasses() { state.classes = (await api('/api/classes')).classes; return state.classes; }
function classOptions(selected, allowEmpty) {
  let h = allowEmpty ? `<option value="">${allowEmpty === true ? '학급 미지정' : esc(allowEmpty)}</option>` : '';
  const opt = c => `<option value="${c.id}" ${String(c.id) === String(selected) ? 'selected' : ''}>${esc(c.label)} (${c.year}-${c.semester}학기)</option>`;
  const mine = termClasses(), others = state.classes.filter(c => !inTerm(c));
  if (!others.length) return h + mine.map(opt).join('');
  if (mine.length) h += `<optgroup label="${esc(termLabel(state.term))}">${mine.map(opt).join('')}</optgroup>`;
  return h + `<optgroup label="다른 학기">${others.map(opt).join('')}</optgroup>`;
}
// 맥이 아닌 컴퓨터(윈도우)에서는 Finder · ⌘ 같은 맥 말을 쓰지 않는다
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
// 저장되는 상태 값은 그대로 두고, 화면에 보이는 말만 흔한 말로 바꿔 보여 준다
const STATUS_LABEL = { '대기중': '기다리는 중', '전사중': '받아쓰는 중', '전사완료': '받아쓰기 끝', '분리중': '나누는 중', '확인필요': '확인 필요', '일반메모': '📝 일반 메모' };
function statusLabel(status) { return STATUS_LABEL[status] || status || ''; }
function badge(status) { return `<span class="badge ${STATUS_COLOR[status] || ''}">${esc(statusLabel(status))}</span>`; }
/** 폴더 경로를 사람이 읽는 말로: iCloud Drive › 쓰담 녹음, ~/Downloads … (복사용 원문은 title 에) */
function prettyPath(p) {
  let t = String(p || '');
  t = t.replace(/^(?:\/Users\/[^/]+|~)\/Library\/Mobile Documents\/com~apple~CloudDocs\/?/, 'iCloud Drive › ');
  t = t.replace(/^\/Users\/[^/]+\//, '~/').replace(/^[A-Za-z]:\\Users\\[^\\]+\\/, '내 폴더 › ');
  return t.replace(/ › $/, '').replace(/[\/\\]+$/, '');
}
function kindBadge(kind) { return `<span class="badge ${kind === '상담' ? 'violet' : 'blue'}">${esc(kind || '수업')}</span>`; }

// ───────────────────────── AI 실행 (API / 수동) ─────────────────────────

// 쓰담 플러스 정성 초안 횟수 (쓰담 플러스를 쓰는 중일 때만, 아니면 null)
async function plusDeep() {
  try {
    const st = await api('/api/ai/state', undefined, { silent: true });
    if (!st.plus_enabled || st.choice !== 'plus') return null;
    const p = await api('/api/plus?refresh=0', undefined, { silent: true });
    return p.loggedIn && p.sub && p.sub.active ? { deepUsed: p.sub.deepUsed || 0, deepCap: p.sub.deepCap || 0 } : null;
  } catch (e) { return null; }
}

async function runAI(op, params, label, onDone, opts) {
  let res;
  try { res = await api('/api/ai/run', { op, params, label: label || '', manual: !!(opts && opts.manual) }, { silent: true }); }
  catch (e) {
    if (e.message === 'NEED_WHISPER_MODEL') {
      modal(`<h2>받아쓰기 모델이 필요합니다</h2><p>녹음을 이 컴퓨터 안에서 글자로 바꾸려면 Whisper 모델(550MB)을 한 번 내려받아야 합니다. 받는 동안 다른 작업을 계속해도 되고, 끝나면 이 녹음이 자동으로 받아써집니다.</p>
        <div class="modal-actions"><button id="m-x">나중에</button><button class="primary" id="m-dl">지금 내려받기</button></div>`, box => {
        $('#m-x', box).onclick = closeModal;
        $('#m-dl', box).onclick = async () => { await api('/api/whisper/download', { id: 'turbo-q5' }); closeModal(); toast('내려받기를 시작했습니다. 진행 상황은 설정 → 받아쓰기 엔진에서 볼 수 있어요.'); };
      });
      return;
    }
    toast(e.message, true); return;
  }
  if (res.review) {
    return showAIReview([{id: 'single', review: res.review}], async reviews => {
      const r = await api('/api/ai/run', {op, params, label: label || '', review: reviews.single}, {silent: true});
      return r.review ? {reviews: [{id: 'single', review: r.review}]} : r;
    }, 'AI 초안을 만들고 있어요');
  }
  if (res.manual) { if (res.note) toast(res.note, true); return showManual(op, { ...params, _sources: res.sources || [] }, res, onDone); }
  if (res.local) {   // 줄이기: AI 없이 문장 단위로 끝남
    toast(res.unchanged ? `이미 ${res.limit.toLocaleString()}바이트 이내예요`
      : `문장 ${res.removed.length}개를 덜어 ${res.before.toLocaleString()} → ${res.bytes.toLocaleString()}바이트로 줄였어요. 덜어내기 전 글은 버전 기록에 있어요.`);
    if (onDone) onDone();
    return;
  }
  if (res.ok && !res.job_id) {   // 기다릴 작업 없이 바로 끝남 (이름 기준으로 나누기)
    toast('학생별로 나눴어요. 내용을 확인해 주세요.');
    if (onDone) onDone();
    return;
  }
  toast('AI 작업을 시작했습니다. 오른쪽 아래에서 진행 상황을 볼 수 있어요.');
  pollJobs(true);
}

function showAIReview(cards, submit, message, updated = false) {
  const multi = cards.length > 1 || cards[0].id !== 'single';
  modal(`
    <h2>AI에 보내기 전 확인</h2>
    <p class="info-box">아래 내용만 서리아트를 거쳐 외부 AI로 보내요. 명단에 등록된 이름·별명과 감지한 연락처는 가렸어요. <b>명단 밖 이름, 학교나 주소 등 알아볼 수 있는 정보는 직접 지워 주세요.</b> 여기서 지워도 저장된 관찰 원문은 바뀌지 않아요.</p>
    ${updated ? '<p role="status">기록이 바뀌었거나 가릴 정보가 더 발견됐어요. 내용을 다시 확인해 주세요.</p>' : ''}
    ${multi ? `<p>학생 ${cards.length}명 · 각 학생의 요청문을 열어서 확인하세요.</p>` : ''}
    <div style="max-height:48vh;overflow:auto">
      ${cards.map(({number, review}, i) => `
        <details ${i === 0 ? 'open' : ''} style="margin-bottom:12px">
          <summary>${multi ? esc(number == null || number === '' ? (i + 1) + '번째 학생' : number + '번 학생') : '전송할 요청문'}</summary>
          <textarea data-ai-text="${i}" aria-label="전송할 요청문" rows="8" style="width:100%" spellcheck="false">${esc(review.prompt)}</textarea>
          <details><summary>작성 지침 확인</summary>
            <textarea data-ai-guide="${i}" aria-label="전송할 작성 지침" rows="4" style="width:100%" spellcheck="false">${esc(review.system)}</textarea>
          </details>
        </details>`).join('')}
    </div>
    <p id="ai-review-error" role="alert" class="small"></p>
    <div class="modal-actions"><button id="ai-review-cancel">취소</button><button class="primary" id="ai-review-send">확인하고 AI로 보내기</button></div>`, box => {
    const send = $('#ai-review-send', box);
    $('#ai-review-cancel', box).onclick = closeModal;
    send.onclick = async () => {
      send.disabled = true;
      const reviews = Object.fromEntries(cards.map(({id, review}, i) => [id, {
        version: review.version,
        prompt: $('[data-ai-text="' + i + '"]', box).value,
        system: $('[data-ai-guide="' + i + '"]', box).value,
      }]));
      try {
        const r = await submit(reviews);
        if (!box.contains(send)) return;
        if (r.reviews) return showAIReview(r.reviews, submit, message, true);
        if (!r.ok) throw Error('전송을 시작하지 못했어요. 다시 시도해 주세요.');
        closeModal(); toast(message); pollJobs(true);
      } catch (e) {
        if (!box.contains(send)) return;
        $('#ai-review-error', box).textContent = e.message;
        send.disabled = false;
      }
    };
  });
}

function showManual(op, params, res, onDone) {
  const titles = { transcribe: '받아쓰기 — ChatGPT·Gemini로', segment: '학생별 나누기 — ChatGPT·Gemini로', draft: '📋 세특 초안 — ChatGPT·Gemini로 쓰기', shorten: '초안 줄이기 — ChatGPT·Gemini로' };
  const audioStep = op === 'transcribe'
    ? `<li><b>녹음 파일도 함께 첨부</b>하세요. <button class="sm" id="m-reveal">녹음 파일 위치 열기</button> (${IS_MAC ? 'Finder' : '파일 탐색기'}에서 파일을 Gemini 창으로 끌어다 놓기)</li>` : '';
  modal(`
    <h2>${titles[op] || 'AI 작업'}</h2>
    <div class="info-box"><ol>
      <li>아래 <b>프롬프트 복사</b> → ChatGPT·Gemini 앱(또는 웹) 새 대화에 붙여넣기 <a href="https://chatgpt.com" target="_blank">ChatGPT 열기</a> · <a href="https://gemini.google.com" target="_blank">Gemini 열기</a></li>
      ${audioStep}
      <li>AI의 답변 전체를 복사해서 아래 <b>결과 붙여넣기</b> 칸에 넣고 <b>적용</b></li>
    </ol></div>
    <div class="section-title" style="margin-top:14px"><h3>프롬프트</h3><button class="primary sm" id="m-copy">프롬프트 복사</button></div>
    <p class="small muted">외부 서비스에 붙여넣기 전에 이름·연락처처럼 개인을 알아볼 수 있는 정보를 지워 주세요. 원래 기록은 바뀌지 않아요.</p>
    <textarea class="prompt-box" id="m-prompt" aria-label="복사할 요청문">${esc(res.prompt)}</textarea>
    <h3 style="margin-top:14px">결과 붙여넣기</h3>
    <textarea id="m-result" rows="9" aria-label="AI 답변 붙여넣기" placeholder="AI 답변을 여기에 붙여넣으세요"></textarea>
    <p id="m-result-count" class="counter"></p>
    ${op === 'draft' || op === 'shorten' ? '<p class="small muted">초안은 새 버전으로 저장돼요. 이전 버전은 학생 화면에서 다시 불러올 수 있어요.</p>' : ''}
    <div class="modal-actions">
      <button id="m-cancel">닫기</button>
      <button class="primary" id="m-apply">적용</button>
    </div>`, box => {
    $('#m-result', box).oninput = e => { $('#m-result-count', box).textContent = `${e.target.value.length}자 · ${neisBytes(e.target.value)}바이트`; };
    $('#m-copy', box).onclick = () => copyText($('#m-prompt', box).value);
    $('#m-cancel', box).onclick = closeModal;
    if ($('#m-reveal', box)) $('#m-reveal', box).onclick = () => api('/api/recordings/reveal', { id: params.recording_id });
    $('#m-apply', box).onclick = async () => {
      const text = $('#m-result', box).value.trim();
      if (!text) return toast('결과를 붙여넣으세요', true);
      const r = await api('/api/ai/apply', { op, params, text });
      closeModal();
      if (r.matched !== undefined) toast(`학생 기록 ${r.matched}건으로 나눴어요${r.unmatched ? ` · 명단에서 못 찾은 이름 ${r.unmatched}건` : ''}`);
      else toast('적용했습니다');
      if (onDone) onDone(r);
    };
  });
}

// ───────────────────────── 작업 진행 표시 ─────────────────────────

let AI_GEN = 0, AI_TIMER = null;   // 설정 → AI 화면 갱신 (화면을 다시 열 때마다 새 번호)
let showPlus = false, plusEmail = '', plusCodeSent = false;   // 화면을 다시 그려도(알림·작업 끝남) 쓰담 플러스 칸과 입력한 메일이 남게
let pollTimer, pollInFlight = null;
function pollJobs() {
  // Buttons and the timer share one request and one next timer.
  if (pollInFlight) return pollInFlight;
  pollInFlight = pollJobsOnce().finally(() => { pollInFlight = null; });
  return pollInFlight;
}
async function pollJobsOnce() {
  clearTimeout(pollTimer);
  try {
    const d = await api('/api/jobs', undefined, { silent: true });
    const prevActive = state.jobsActive;
    state.jobsActive = d.active;
    const fab = $('#jobs-fab');
    const recent = d.jobs.filter(j => j.status !== '완료' || isRecent(j.finished_at));
    if (d.active) {
      fab.innerHTML = `<span class="spinner"></span> AI 작업 ${d.active}개 진행 중`;
      fab.className = 'jobs-fab';
    } else if (d.jobs.length) {
      const failed = d.jobs.filter(j => j.status === '실패' && isRecent(j.finished_at)).length;
      fab.innerHTML = failed ? `⚠︎ 실패한 작업 ${failed}개` : 'AI 작업 기록';
      fab.className = 'jobs-fab idle';
    } else { fab.className = 'jobs-fab hidden'; $('#jobs-panel').classList.add('hidden'); }
    renderJobsPanel(d.jobs);
    const ids = d.jobs.filter(j => j.status === '완료' || j.status === '실패').map(j => j.id).join(',');
    if (state.lastJobIds && ids !== state.lastJobIds) {
      const newest = d.jobs.find(j => (j.status === '완료' || j.status === '실패') && !state.lastJobIds.split(',').includes(String(j.id)));
      if (newest) toast(newest.status === '완료' ? `완료: ${newest.label}` : `실패: ${newest.label} — ${newest.message}`, newest.status === '실패');
    }
    const changed = state.lastJobIds && ids !== state.lastJobIds;
    state.lastJobIds = ids;
    if (changed || (prevActive && !d.active)) refreshCurrent();
  } catch (e) { /* 서버 재시작 중 */ }
  pollTimer = setTimeout(pollJobs, state.jobsActive ? 2500 : 8000);
}
function isRecent(ts) { return ts && (Date.now() - new Date(ts.replace(' ', 'T')).getTime()) < 30 * 60 * 1000; }

function renderJobsPanel(jobs) {
  const p = $('#jobs-panel');
  p.innerHTML = `<div class="section-title"><h3>AI 작업</h3><span>
      <button class="sm" id="jp-cancel">대기 작업 취소</button> <button class="sm" id="jp-clear">기록 지우기</button>
      <button class="sm ghost" id="jp-close" aria-label="닫기">✕</button></span></div>` +
    (jobs.length ? jobs.map(j => `<div class="job"><div><span class="badge ${{ '완료': 'green', '실패': 'red', '진행중': 'blue' }[j.status] || ''}">${esc(j.status)}</span> ${esc(j.label)}</div>
      ${j.message ? `<div class="msg">${esc(j.message)}</div>` : ''}<div class="msg">${esc(fmtDate(j.created_at))}</div></div>`).join('')
      : '<p class="muted">작업이 없습니다.</p>');
  $('#jp-clear', p).onclick = async () => { await api('/api/jobs/clear', {}); pollJobs(); };
  $('#jp-cancel', p).onclick = async () => { await api('/api/jobs/cancel', {}); pollJobs(); };
  $('#jp-close', p).onclick = () => p.classList.add('hidden');
}
$('#jobs-fab').onclick = e => { e.stopPropagation(); $('#jobs-panel').classList.toggle('hidden'); };
// 작업 창 밖을 누르거나 Esc 를 누르면 닫힘 (작업 버튼이 다른 안내에 가려져도 닫을 수 있게)
document.addEventListener('click', e => {
  const p = $('#jobs-panel');
  if (!p.classList.contains('hidden') && !p.contains(e.target) && e.target.id !== 'jobs-fab') p.classList.add('hidden');
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#jobs-panel').classList.add('hidden'); });

let refreshPending = false;

// ───────────────────────── 쓰던 글 지키기 ─────────────────────────
// 화면을 다시 그려도(다른 작업이 끝남 · 옆 단추를 누름) 고치던 칸의 글이 사라지지 않게 기억해 두었다가 되돌린다.
// 그 사이 서버 쪽 글이 바뀐 칸(새 초안이 옴 · 저장함)은 새 글을 둔다.
const typed = new Map();   // 칸 id → { value, base(그 칸이 처음 그려졌을 때 글), hash(그 칸이 있던 화면 주소) }
let viewHash = null;       // 지금 화면에 그려져 있는 주소
function keepable(el) {
  return !!el && !!el.id && !el.readOnly && (el.tagName === 'TEXTAREA'
    || (el.tagName === 'INPUT' && /^(text|search|number|date|datetime-local|time|email|url|tel)?$/.test(el.getAttribute('type') || '')));
}
function noteTyped(el) { if (keepable(el) && view.contains(el)) typed.set(el.id, { value: el.value, base: el.defaultValue, hash: viewHash }); }
/** 저장했거나 일부러 버린 칸 — '고치는 중' 표시와 기억해 둔 글을 함께 지운다 */
function clearDirty(el) { if (!el) return; delete el.dataset.dirty; if (el.id) typed.delete(el.id); }
function rememberTyped() { $$('[data-dirty]', view).forEach(noteTyped); }
function restoreTyped(hash) {
  typed.forEach((t, id) => {
    if (t.hash !== hash) return;
    const el = document.getElementById(id);
    if (!el || !view.contains(el) || !keepable(el) || el.dataset.dirty) return;   // 없거나, 다시 그려지지 않은 칸
    if (el.defaultValue !== t.base) { typed.delete(id); return; }                // 서버 쪽 글이 바뀌었다 → 새 글을 둔다
    el.dataset.dirty = '1';
    if (el.value === t.value) return;
    el.value = t.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));                     // 바이트 수 · 미리보기도 따라오게
  });
}
/** 이 화면에 저장하지 않은 긴 글이 있는지 (떠나기 전에 묻는 데 쓴다) */
function unsavedText() {
  return $$('textarea[data-dirty]', view).some(el => !el.readOnly && el.value.trim() && el.value !== el.defaultValue);
}
const LEAVE_ASK = '저장하지 않은 글이 있어요. 이 화면을 떠날까요?\n(떠나면 쓰던 글은 사라져요)';
// 나중에 그려진 칸(설정의 메일 칸 등)도 입력하면 '고치는 중'으로 표시
document.addEventListener('input', e => {
  const t = e.target;
  if (t.matches && t.matches('input, textarea') && view.contains(t)) { t.dataset.dirty = '1'; noteTyped(t); }
});
window.addEventListener('beforeunload', e => {
  if (!quitting && (unsavedText() || modalHasTyped())) { e.preventDefault(); e.returnValue = ''; }
});
function refreshCurrent() {
  // 사용자가 입력 중이면 화면을 새로 그리지 않음
  const ae = document.activeElement;
  if (ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT') && view.contains(ae) && (ae.dataset.dirty || ae.type === 'email' || ae.closest('#ai-detail'))) { refreshPending = true; return; }
  if (!$('#modal').classList.contains('hidden')) { refreshPending = true; return; }
  router(true);
}

// ───────────────────────── 라우터 ─────────────────────────

/** 오른쪽 위 «○○ 처음으로» 단추를 보일지. parts = 주소를 / 로 나눈 것, home = 그 메뉴 첫 화면 주소, here = 지금 주소 */
function menuHomeNeeded(parts, home, here) {
  if (here === home || here === '#/') return false;
  if (parts[0] === 'recording' || parts[0] === 'class') return false;   // 왼쪽 위 «← 녹음함 / ← 학급 목록»이 같은 곳으로 간다
  if (parts[0] === 'drafts') return false;                              // #/drafts 는 곧바로 #/drafts/<학급> 으로 넘어가므로 눌러도 제자리
  return true;
}

let routerSeq = 0, routerDone = 0;
async function router(soft) {
  const seq = ++routerSeq;
  refreshPending = false;
  if (soft) rememberTyped(); else typed.clear();
  const hash = location.hash.replace(/^#/, '') || '/';
  const parts = hash.split('/').filter(Boolean);
  const nav = { '': 'dashboard', recordings: 'recordings', recording: 'recordings', classes: 'classes', class: 'classes',
    student: 'classes', 'term-review': 'drafts', drafts: 'drafts', settings: 'settings', prompts: 'prompts', trash: 'trash', archive: 'archive' }[parts[0] || ''];
  $$('.sidebar nav a').forEach(a => {
    a.classList.toggle('active', a.dataset.nav === nav);
    if (a.dataset.nav === nav) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  // 메뉴마다 마지막으로 보던 화면 기억 (학생 화면을 보다가 다른 메뉴에 다녀와도 그대로)
  if (nav) { navMemory[nav] = '#' + hash; store('session', 'sseudam.navMemory', JSON.stringify(navMemory)); }
  state.nav = nav;
  // 메뉴 첫 화면 버튼: 그 메뉴의 안쪽 화면(학생 화면, 학기 마감 점검 등)에 있을 때만 보임.
  // 같은 곳으로 가는 «← 뒤로» 단추가 이미 있는 화면(녹음 · 학급 상세)과, 눌러도 제자리인 화면(초안 표)에서는 숨긴다
  const navA = nav && $(`.sidebar nav a[data-nav="${nav}"]`), mh = $('#menu-home');
  const showHome = !!navA && menuHomeNeeded(parts, navA.getAttribute('href'), '#' + hash);
  if (showHome) {
    mh.href = navA.getAttribute('href');
    $('span', mh).textContent = navA.querySelector('span').textContent + ' 처음으로';
    mh.setAttribute('aria-label', navA.querySelector('span').textContent + ' 첫 화면으로');
  }
  mh.classList.toggle('hidden', !showHome);
  document.body.classList.toggle('has-menu-home', showHome);
  const scroll = soft ? window.scrollY : 0;
  if (!soft) { view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter'); }
  try {
    await loadClasses();
    renderTermSwitch();
    switch (parts[0]) {
      case undefined: await viewDashboard(); break;
      case 'recordings': await viewRecordings(parts[1]); break;
      case 'recording': await viewRecording(parts[1]); break;
      case 'classes': await viewClasses(); break;
      case 'class': await viewClass(parts[1]); break;
      case 'student': await viewStudent(parts[1], parts[2]); break;
      case 'term-review': await viewTermReview(); break;
      case 'drafts': await viewDrafts(parts[1], parts[2]); break;
      case 'settings': await viewSettings(parts[1]); break;
      case 'prompts': await viewPrompts(); break;
      case 'trash': await viewTrash(); break;
      case 'archive': await viewArchive(); break;
      default: await viewDashboard();
    }
  } catch (e) {
    view.innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
  }
  // 더 늦게 시작한 그리기가 먼저 끝났는데 늦게 온 내 응답이 그 위를 덮었다 → 지금 주소로 다시 그린다
  if (routerDone > seq) return router(true);
  routerDone = seq;
  viewHash = hash;
  window.scrollTo(0, scroll);
  // 입력 감지: 자동 새로고침이 입력을 지우지 않도록
  $$('textarea, input', view).forEach(el => el.addEventListener('input', () => { el.dataset.dirty = '1'; }));
  restoreTyped(hash);
}
let shownHash = location.hash;   // 지금 보고 있는 화면의 주소 — 떠날지 물었다가 «취소»하면 이 주소로 되돌린다
window.addEventListener('hashchange', () => {
  const ae = document.activeElement;
  if (ae && ae.matches && ae.matches('input, textarea, select') && view.contains(ae)) ae.blur();   // 자동 저장 칸은 여기서 저장이 시작된다
  if ((unsavedText() || modalHasTyped()) && !confirmBox(LEAVE_ASK)) {
    history.replaceState(null, '', shownHash || (location.pathname + location.search));
    return;
  }
  shownHash = location.hash;
  closeModal(); router(false);
});

// 왼쪽 메뉴: 다른 메뉴 → 그 메뉴에서 마지막으로 보던 화면 / 지금 메뉴를 한 번 더 → 그 메뉴 첫 화면 (휴대폰 탭처럼)
const navMemory = (() => { try { return JSON.parse(store('session', 'sseudam.navMemory') || '{}'); } catch (e) { return {}; } })();
document.addEventListener('click', e => {
  const a = e.target.closest('.sidebar nav a[data-nav]');
  if (!a || e.metaKey || e.ctrlKey) return;
  const target = a.dataset.nav === state.nav ? a.getAttribute('href') : (navMemory[a.dataset.nav] || a.getAttribute('href'));
  if (target !== location.hash) { e.preventDefault(); location.hash = target; }
});

// ───────────────────────── 대시보드 ─────────────────────────

const MASCOT = `<svg class="mascot-big" viewBox="0 0 48 48" aria-hidden="true"><defs><linearGradient id="mg2" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2E3A8C"/><stop offset="1" stop-color="#4B58B5"/></linearGradient></defs>
  <path d="M24 5c10.5 0 19 7.2 19 16.2S34.5 37.4 24 37.4c-1.6 0-3.1-.2-4.6-.5L11 42.6c-.9.6-2-.2-1.7-1.2l1.8-6.3C7.4 32.2 5 27 5 21.2 5 12.2 13.5 5 24 5z" fill="url(#mg2)"/>
  <circle cx="17.5" cy="20.5" r="2.6" fill="#fff"/><circle cx="30.5" cy="20.5" r="2.6" fill="#fff"/><path d="M19.5 27c2.6 2.4 6.4 2.4 9 0" stroke="#fff" stroke-width="2.4" stroke-linecap="round" fill="none"/>
  <circle cx="13" cy="26" r="2" fill="#FF8A73" opacity=".75"/><circle cx="35" cy="26" r="2" fill="#FF8A73" opacity=".75"/></svg>`;

async function viewDashboard() {
  const d = await api(`/api/dashboard?year=${state.term.year}&semester=${state.term.semester}`);
  const t = d.totals;
  if (!t.classes && t.all_classes) {
    const prev = termClasses(prevTerm(state.term));
    view.innerHTML = `<div class="empty card">${MASCOT}
      <h2>${termLabel(state.term)} 학급이 아직 없어요</h2>
      <p>${prev.length ? `지난 학기(${termLabel(prevTerm(state.term))}) 학급 ${prev.length}개의 명단을 그대로 가져올 수 있어요. 관찰기록은 옮기지 않아요.` : '학급을 만들고 명단을 붙여넣으면 시작할 수 있어요.'}</p>
      <div class="actions" style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:14px">
        ${prev.length ? '<button class="primary" id="dash-prep">✨ 새 학기 준비하기</button>' : ''}
        <a class="btn" href="#/classes">학급 만들기</a><a class="btn" href="#/archive">지난 학기 보기</a></div></div>`;
    if ($('#dash-prep')) $('#dash-prep').onclick = () => newTermModal({ from: prevTerm(state.term), to: state.term });
    return;
  }
  if (!t.classes) {
    view.innerHTML = `<div class="empty card">${MASCOT}
      <h2>쓰담에 오신 것을 환영합니다</h2>
      <p>수업 중 녹음한 학생 평가와 상담 기록을 학생별로 모아 세특 초안까지 만들어 주는 도구입니다.</p>
      <div class="steps">
        <div class="card"><b>1</b><h3>AI 고르기</h3><p class="muted small">기록은 기기 안 AI 또는 이름 기준으로 정리해요. 별도 AI 모델 설치는 필요 없어요.</p><a href="#/settings/ai-card">AI 고르기 →</a></div>
        <div class="card"><b>2</b><h3>학급·명단 등록</h3><p class="muted small">학급을 만들고 NEIS 명단의 '번호, 이름'을 복사해 붙여넣습니다.</p><a href="#/classes">학급 만들기 →</a></div>
        <div class="card"><b>3</b><h3>녹음 올리기</h3><p class="muted small">아이폰 음성메모를 iCloud '쓰담 녹음' 폴더에 저장하거나 끌어다 놓습니다.</p><a href="#/recordings">녹음함 →</a></div>
        <div class="card"><b>4</b><h3>세특 초안</h3><p class="muted small">학생별로 쌓인 관찰기록으로 초안을 만들고 구글시트로 보냅니다.</p><a href="#/drafts">세특 초안 →</a></div>
      </div></div>`;
    return;
  }
  const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  view.innerHTML = `
    <div class="page-head"><div><h1>${teacherHello()}</h1><div class="muted">${new Date().toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })} · ${termLabel(state.term)}</div></div>
      <div class="actions"><button id="dash-xlsx">전체 엑셀로 저장</button><a class="btn primary" href="#/recordings">+ 녹음 올리기</a></div></div>
    <div id="wh-banner"></div>
    <div class="stats fun">
      <div class="stat pop" style="--d:0">
        <div class="label">👩‍🎓 학생</div><div class="value" data-count="${t.students}">0</div>
        <div class="sub">${t.classes}개 학급</div>${peopleDots(t.students, t.with_notes)}</div>
      <div class="stat pop" style="--d:1">
        <div class="label">🎙 녹음·기록</div><div class="value" data-count="${t.recordings}">0</div>
        <div class="sub">${t.pending_review ? `<a href="#/recordings">확인 필요 ${t.pending_review}건</a>` : '모두 처리됨 ✓'}</div>${sparkline(d.weeks.map(w => w['수업'] + w['상담']))}</div>
      <div class="stat pop" style="--d:2">
        <div class="label">📝 관찰기록</div><div class="value" data-count="${t.notes}">0</div>
        <div class="sub">학생당 평균 ${t.students ? (t.notes / t.students).toFixed(1) : 0}건</div>${miniBar(t.students ? t.notes / t.students : 0, 10, 'var(--mint)')}</div>
      <div class="stat pop ring-stat" style="--d:3">
        ${donut(pct(t.with_notes, t.students), 'url(#gradBrand)', '기록 있는 학생', `${t.with_notes}/${t.students}명`)}</div>
      <div class="stat pop ring-stat" style="--d:4">
        ${donut(pct(t.drafted, t.students), 'var(--mint)', '세특 초안', `확정 ${t.finalized}명`)}</div>
    </div>
    <div class="grid grid-2 dashboard-grid">
      <div class="card">
        <div class="section-title"><h2>학급별 진행</h2><div class="legend"><span><i style="background:var(--grad)"></i>기록 있음</span><span><i style="background:var(--mint)"></i>초안 작성</span></div></div>
        <div class="class-progress">${d.classes.map((c, i) => {
          const a = pct(c.with_notes, c.students), b = pct(c.drafted, c.students);
          return `<a class="cp-row" href="#/drafts/${c.id}" style="--d:${i}">
            <div class="cp-head"><b>${esc(c.label)}</b><span class="small muted">학생 ${c.students} · 기록 ${c.notes} · 녹음 ${c.recordings}</span>${a === 100 && c.students ? '<span class="cp-party" title="모든 학생 기록 완료!">🎉</span>' : ''}</div>
            <div class="gbar"><i style="--w:${a}%"></i><em>${a}%</em></div>
            <div class="gbar mint"><i style="--w:${b}%"></i><em>${b}%</em></div></a>`;
        }).join('')}</div>
      </div>
      <div class="card chart">
        <div class="section-title"><h2>주간 관찰기록</h2>${weekCheer(d.weeks)}</div>
        ${weeklyChart(d.weeks)}
        <h3 style="margin-top:16px">기록 분류</h3>
        ${areaBar(d.categories)}
      </div>
      <div class="card">
        <h2>기록이 부족한 학생</h2>
        <p class="help" style="margin-top:-6px;margin-bottom:10px">다음 수업에서 관찰해 보면 좋은 학생들입니다.</p>
        ${d.needy.length ? '' : '<p class="muted small">아직 학생이 없어요</p>'}
        <div class="needy">${d.needy.map((s, i) => `<a class="needy-chip pop" style="--d:${i}" href="#/student/${s.id}" title="${esc(s.label)}${s.last_date ? ' · 최근 ' + esc(s.last_date) : ''}">
          <span class="nc-face">${s.notes ? '🌿' : '🌱'}</span><span><b>${esc(s.name)}</b><small>${esc(s.label)} · ${s.number}번</small></span>
          <span class="nc-count ${s.notes ? '' : 'zero'}">${s.notes}</span></a>`).join('')}</div>
      </div>
      <div class="card recent-recordings">
        <div class="section-title"><h2 id="recent-recordings-title">최근 녹음</h2><a href="#/recordings" class="small">전체 보기</a></div>
        <ul class="recent-recordings-list" aria-labelledby="recent-recordings-title">${d.recent.map(r => `<li><a class="recent-recording" href="#/recording/${r.id}">
          <span class="recent-recording-main"><span class="recent-recording-meta small muted">${kindBadge(r.kind)}<span>${esc(fmtDate(r.recorded_at))}</span></span>
            <span class="recent-recording-title">${esc(r.title)}</span><span class="small muted">${esc(r.label)}</span></span>
          <span class="recent-recording-status">${badge(r.status)}<span class="small muted">학생기록 ${r.notes}</span></span>
        </a></li>`).join('') || '<li class="muted small">아직 녹음이 없습니다</li>'}</ul>
      </div>
    </div>`;
  bindRowLinks();
  $('#dash-xlsx').onclick = () => exportXlsx(null);
  whisperBanner($('#wh-banner'));
  animateIn(view);
}

// ───────── 귀여운 차트 (SVG + CSS 애니메이션, 외부 라이브러리 없음) ─────────
const REDUCED = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** 숫자가 0부터 톡톡 올라가고, 막대·링이 차오르게 */
function animateIn(root) {
  $$('[data-count]', root).forEach(el => {
    const to = +el.dataset.count || 0;
    if (REDUCED || to === 0) { el.textContent = to.toLocaleString(); return; }
    const t0 = performance.now(), dur = 900 + Math.min(600, to * 6);
    const step = now => {
      const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = Math.round(to * e).toLocaleString();
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('animated')));
}

const SVG_DEFS = `<defs><linearGradient id="gradBrand" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2E3A8C"/><stop offset="1" stop-color="#4B58B5"/></linearGradient>
  <linearGradient id="gradCol" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#2E3A8C"/><stop offset="1" stop-color="#4B58B5"/></linearGradient></defs>`;

/** 도넛 링: 가운데 % 가 함께 올라감 */
function donut(p, color, label, sub) {
  const r = 30, c = 2 * Math.PI * r;
  const face = p >= 100 ? '🎉' : p >= 60 ? '😊' : p >= 30 ? '🙂' : '🌱';
  return `<div class="donut"><svg viewBox="0 0 80 80" aria-hidden="true">${SVG_DEFS}
      <circle cx="40" cy="40" r="${r}" fill="none" stroke="var(--line)" stroke-width="9"/>
      <circle class="ring" cx="40" cy="40" r="${r}" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round"
        stroke-dasharray="${c}" style="--off:${c * (1 - p / 100)};--full:${c}" transform="rotate(-90 40 40)"/></svg>
      <div class="donut-in"><b data-count="${p}">0</b><small>%</small></div></div>
    <div class="donut-txt"><div class="label">${label} ${face}</div><div class="sub">${sub}</div></div>`;
}

/** 학생 수만큼 동그라미 (기록 있는 학생은 색칠) — 최대 30개 */
function peopleDots(total, filled) {
  const n = Math.min(total, 30);
  if (!n) return '';
  const on = Math.round(filled * n / Math.max(1, total));
  return `<div class="dots" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<i class="${i < on ? 'on' : ''}" style="--i:${i}"></i>`).join('')}</div>`;
}

/** 주간 합계 미니 선 그래프 */
function sparkline(vals) {
  if (!vals.length) return '';
  const W = 120, H = 30, max = Math.max(1, ...vals);
  const pts = vals.map((v, i) => [i * W / (vals.length - 1 || 1), H - 3 - (H - 6) * v / max]);
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const last = pts[pts.length - 1];
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" aria-hidden="true"><path class="spark-line" d="${d}" pathLength="1"/>
    <circle class="spark-dot" cx="${last[0]}" cy="${last[1]}" r="3.2"/></svg>`;
}

function miniBar(v, max, color) {
  return `<div class="minibar" aria-hidden="true"><i style="--w:${Math.min(100, v / max * 100)}%;background:${color}"></i></div>`;
}

/** 이번 주 응원 한마디 */
function weekCheer(weeks) {
  const n = weeks.length ? weeks[weeks.length - 1]['수업'] + weeks[weeks.length - 1]['상담'] : 0;
  const prev = weeks.length > 1 ? weeks[weeks.length - 2]['수업'] + weeks[weeks.length - 2]['상담'] : 0;
  const msg = n === 0 ? '이번 주 첫 기록을 담아 볼까요? 🌱' : n > prev ? `이번 주 ${n}개! 지난주보다 늘었어요 📈` : `이번 주 ${n}개 담았어요 ✨`;
  return `<span class="cheer">${msg}</span>`;
}

/** 영역 분포: 알록달록 한 줄 막대 + 범례 */
function areaBar(cats) {
  if (!cats || !cats.length) return '<span class="muted small">아직 기록이 없습니다</span>';
  const total = cats.reduce((a, c) => a + c.n, 0) || 1;
  const colors = ['var(--accent-fill)', 'var(--violet)', 'var(--mint)', 'var(--butter)', 'var(--coral)', '#7CC4F5', '#C9A7F5'];
  return `<div class="areabar">${cats.map((c, i) => `<i style="--w:${c.n / total * 100}%;background:${colors[i % colors.length]};--i:${i}" title="${esc(c.category)} ${c.n}건"></i>`).join('')}</div>
    <div class="legend wrap">${cats.map((c, i) => `<span><i style="background:${colors[i % colors.length]}"></i>${esc(c.category)} ${c.n}</span>`).join('')}</div>`;
}

function teacherHello() {
  const n = (state.settings && state.settings.teacher_name) || '';
  const h = new Date().getHours();
  const hi = h < 11 ? '좋은 아침이에요' : h < 17 ? '안녕하세요' : '오늘도 수고 많으셨어요';
  return n ? `${esc(n)} 선생님, ${hi}` : `${hi} 👋`;
}

function weeklyChart(weeks) {
  const W = 560, H = 200, pad = { l: 28, r: 8, t: 14, b: 24 };
  const max = Math.max(4, ...weeks.map(w => w['수업'] + w['상담']));
  const step = Math.ceil(max / 4);
  const top = step * 4;
  const bw = (W - pad.l - pad.r) / weeks.length;
  const y = v => pad.t + (H - pad.t - pad.b) * (1 - v / top);
  let s = `<svg class="weekly" viewBox="0 0 ${W} ${H}" role="img" aria-label="주간 관찰기록 수">${SVG_DEFS}`;
  for (let i = 0; i <= 4; i++) {
    const v = step * i;
    s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)" stroke-width="1" stroke-dasharray="${i ? '3 4' : ''}"/>`;
    s += `<text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  }
  weeks.forEach((w, i) => {
    const x = pad.l + i * bw + bw * 0.2, bwi = bw * 0.6;
    const a = w['수업'], b = w['상담'], tot = a + b;
    const cur = i === weeks.length - 1;
    s += `<g class="col ${cur ? 'cur' : ''}" style="--i:${i};transform-origin:${x + bwi / 2}px ${y(0)}px">`;
    if (a) s += `<rect x="${x}" y="${y(a)}" width="${bwi}" height="${y(0) - y(a)}" rx="${Math.min(8, bwi / 2)}" fill="url(#gradCol)"><title>${w.label} 주 수업 ${a}건</title></rect>`;
    if (b) s += `<rect x="${x}" y="${y(tot)}" width="${bwi}" height="${y(a) - y(tot)}" rx="${Math.min(8, bwi / 2)}" fill="var(--coral)"><title>${w.label} 주 상담 ${b}건</title></rect>`;
    if (!tot) s += `<circle cx="${x + bwi / 2}" cy="${y(0) - 4}" r="2.5" fill="var(--line-strong)"/>`;
    if (tot && cur) s += `<text class="col-num" x="${x + bwi / 2}" y="${y(tot) - 6}" text-anchor="middle">${tot}</text>`;
    s += `</g>`;
    if (i % 2 === weeks.length % 2 || cur) s += `<text x="${x + bwi / 2}" y="${H - 6}" text-anchor="middle" class="${cur ? 'cur-label' : ''}">${cur ? '이번 주' : w.label}</text>`;
  });
  return s + '</svg>';
}

function bindRowLinks(root) {
  $$('tr[data-href]', root).forEach(tr => {
    tr.addEventListener('click', e => {
      if (e.target.closest('button, a, input, select, textarea')) return;
      location.hash = tr.dataset.href;
    });
    // 키보드로도 줄을 열 수 있게 (Tab 으로 줄에 가서 Enter)
    tr.tabIndex = 0; tr.setAttribute('role', 'link');
    tr.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.target !== tr) return;
      e.preventDefault(); location.hash = tr.dataset.href;
    });
  });
}

// ───────────────────────── 녹음함 ─────────────────────────

const excludedFilters = { query: '', from: '', to: '' };
function matchesExcludedRecording(item, filters) {
  const normalize = value => String(value || '').normalize('NFC').toLocaleLowerCase();
  const term = normalize(filters.query).trim();
  if (filters.from && filters.to && filters.from > filters.to) return false;
  const day = String(item.recorded_at || '').slice(0, 10);
  if ((filters.from || filters.to) && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  return (!term || normalize(item.title).includes(term) || normalize(item.transcript).includes(term))
    && (!filters.from || day >= filters.from) && (!filters.to || day <= filters.to);
}

function excludedTextMatch(text, query) {
  const value = String(text || '').normalize('NFC');
  const term = String(query || '').normalize('NFC').trim();
  const ranges = [];
  if (term) {
    const haystack = value.toLocaleLowerCase(), needle = term.toLocaleLowerCase();
    let at = 0, found;
    while ((found = haystack.indexOf(needle, at)) !== -1) {
      ranges.push([found, found + needle.length]); at = found + needle.length;
    }
  }
  return { value, ranges };
}
function excludedHighlighted(text, query) {
  const { value, ranges } = excludedTextMatch(text, query);
  let html = '', at = 0;
  for (const [start, end] of ranges) {
    html += esc(value.slice(at, start)) + '<mark class="excluded-match">' + esc(value.slice(start, end)) + '</mark>';
    at = end;
  }
  return html + esc(value.slice(at));
}
function excludedSnippet(text, query) {
  const { value, ranges } = excludedTextMatch(text, query);
  if (!String(query || '').trim()) return '';
  if (!value) return '<span class="muted">받아쓴 글 없음</span>';
  if (!ranges.length) return '<span class="muted">제목에서 일치 · 받아쓴 글에는 검색어가 없어요</span>';
  const start = Math.max(0, ranges[0][0] - 40), end = Math.min(value.length, ranges[0][1] + 70);
  return (start ? '…' : '') + excludedHighlighted(value.slice(start, end), query) + (end < value.length ? '…' : '');
}

async function viewExcludedRecordings() {
  const data = await api('/api/recordings/excluded');
  view.innerHTML = `<div class="page-head"><h1>제외한 녹음</h1><button id="excluded-back">녹음함으로</button></div>
    <p class="help">원본은 그대로 두고 쓰담에 보관한 파일·받아쓴 글로 다시 가져와요. 자동 가져오기 제외는 유지되어 중복으로 들어오지 않아요.</p>
    <div class="card"><label class="field"><span>제목·받아쓴 글 검색</span><input type="search" id="excluded-search" placeholder="제목이나 받아쓴 글에 들어 있는 낱말" value="${esc(excludedFilters.query)}"></label><div class="row"><label class="field"><span>녹음 날짜 시작일</span><input type="date" id="excluded-from" value="${esc(excludedFilters.from)}"></label><label class="field"><span>녹음 날짜 종료일</span><input type="date" id="excluded-to" value="${esc(excludedFilters.to)}"></label><button id="excluded-reset">검색·날짜 초기화</button></div><p class="help">녹음한 날짜 기준이며 시작일과 종료일을 모두 포함해요. 날짜 범위를 지정하면 날짜가 없는 녹음은 표시하지 않아요.</p><p id="excluded-search-count" class="small muted"></p><div class="row"><label class="check"><input type="checkbox" id="excluded-all">검색 결과에서 가져올 수 있는 항목 전체 선택</label><button id="excluded-restore" disabled>선택 항목 다시 가져오기</button><span id="excluded-count">0개 선택</span></div>
    ${data.items.length ? `<table><thead><tr><th>선택</th><th>녹음</th><th>제외한 날</th><th>다시 가져오기</th></tr></thead><tbody>${data.items.map(r => `<tr class="excluded-row" data-id="${r.id}"><td><input class="excluded-check" type="checkbox" value="${r.id}" aria-label="${esc(r.title)} 선택" ${r.available ? '' : 'disabled'}></td><td>${esc(r.title)}<div class="small muted">${esc(fmtDate(r.recorded_at))}</div><div class="excluded-snippet small"></div></td><td>${esc(fmtDate(r.excluded_at))}</td><td><button class="sm excluded-preview" data-id="${r.id}">듣기·받아쓴 글 보기</button> ${r.available ? `<button class="sm excluded-one" data-id="${r.id}">다시 가져오기</button>` : '보관 파일 없음 · 원본 파일을 직접 올려 주세요'}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">제외한 녹음이 없어요.</p>'}
    <div id="excluded-result" role="status"></div></div>`;
  $('#excluded-back').onclick = () => { recordingInboxFilter = 'all'; viewRecordings(); };
  const visibleChecks = () => $$('.excluded-row').filter(row => !row.hidden).flatMap(row => $$('.excluded-check:not(:disabled)', row));
  const selected = () => visibleChecks().filter(x => x.checked).map(x => +x.value);
  const refresh = () => {
    const n = selected().length, total = visibleChecks().length;
    $('#excluded-count').textContent = `${n}개 선택`;
    $('#excluded-restore').disabled = !n;
    $('#excluded-all').checked = total > 0 && n === total;
    $('#excluded-all').indeterminate = n > 0 && n < total;
  };
  $('#excluded-all').onchange = e => { visibleChecks().forEach(x => x.checked = e.target.checked); refresh(); };
  $$('.excluded-check').forEach(x => x.onchange = refresh);
  const itemsById = new Map(data.items.map(item => [String(item.id), item]));
  const filterExcluded = () => {
    excludedFilters.query = $('#excluded-search').value;
    excludedFilters.from = $('#excluded-from').value;
    excludedFilters.to = $('#excluded-to').value;
    const invalidRange = excludedFilters.from && excludedFilters.to && excludedFilters.from > excludedFilters.to;
    let count = 0;
    $$('.excluded-row').forEach(row => {
      row.hidden = !matchesExcludedRecording(itemsById.get(row.dataset.id), excludedFilters);
      row.style.display = row.hidden ? 'none' : '';
      $('.excluded-snippet', row).innerHTML = row.hidden ? '' : excludedSnippet(itemsById.get(row.dataset.id).transcript, excludedFilters.query);
      if (row.hidden) $('.excluded-check', row).checked = false; else count++;
    });
    $('#excluded-search-count').textContent = invalidRange ? '종료일을 시작일과 같거나 나중 날짜로 선택해 주세요.' : `${count}개 / 전체 ${data.items.length}개` + (count ? '' : ' · 검색 결과가 없어요.');
    refresh();
  };
  $('#excluded-search').oninput = filterExcluded;
  $('#excluded-from').onchange = $('#excluded-to').onchange = filterExcluded;
  $('#excluded-reset').onclick = () => { ['excluded-search', 'excluded-from', 'excluded-to'].forEach(id => $('#' + id).value = ''); filterExcluded(); };
  filterExcluded();
  $$('.excluded-preview').forEach(button => button.onclick = async () => {
    const id = +button.dataset.id;
    button.disabled = true;
    try {
      const item = await api(`/api/recordings/excluded/${id}/preview`);
      modal(`<h2>${esc(item.title)}</h2><p class="help">미리보기만 해요. 원본과 제외 상태는 바뀌지 않아요.</p>
        ${item.has_audio ? `<audio controls preload="metadata" style="width:100%" src="/audio/excluded/${id}"></audio>` : '<p class="muted">들을 수 있는 보관 파일이 없어요.</p>'}
        <h3>받아쓴 글</h3>${item.transcript ? `<div class="excluded-transcript" role="region" tabindex="0" aria-label="제외한 녹음의 받아쓴 글">${excludedHighlighted(item.transcript, excludedFilters.query)}</div>` : '<p class="muted">받아쓴 글이 없어요.</p>'}
        <div class="modal-actions"><button id="excluded-preview-close">닫기</button></div>`, box => {
          $('#excluded-preview-close', box).onclick = closeModal;
          const firstMatch = $('.excluded-transcript mark', box);
          if (firstMatch) firstMatch.scrollIntoView({ block: 'nearest' });
        });
    } finally { button.disabled = false; }
  });

  let busy = false;
  const restore = async ids => {
    if (busy || !ids.length) return;
    busy = true; $$('#excluded-restore, #excluded-all, .excluded-check, .excluded-one').forEach(x => x.disabled = true);
    try {
      const result = await api('/api/recordings/excluded/restore', { ids });
      await viewExcludedRecordings();
      $('#excluded-result').textContent = `${result.restored.length}개 다시 가져왔어요.` + result.failed.map(x => ` ${x.message}`).join('');
    } catch (e) { await viewExcludedRecordings(); }
  };
  $('#excluded-restore').onclick = () => restore(selected());
  $$('.excluded-one').forEach(x => x.onclick = () => restore([+x.dataset.id]));
}

let recordingInboxFilter = "all";
async function viewRecordings(classFilter) {
  if (recordingInboxFilter === 'excluded') return viewExcludedRecordings();
  const [recs, settings] = await Promise.all([
    api('/api/recordings' + (classFilter ? '?class_id=' + classFilter : '')), api('/api/settings')]);
  state.settings = settings;
  const allRecordings = recs.recordings;
  const needsReview = r => r.status === '확인필요' || r.status === '오류';
  const reviewCount = allRecordings.filter(needsReview).length;
  recs.recordings = allRecordings.filter(r => recordingInboxFilter === 'review' ? needsReview(r) : recordingInboxFilter === 'general' ? r.status === '일반메모' : true);
  const isApi = true;   // 받아쓰기(내 컴퓨터)·학생 나누기는 키 없이도 됨
  view.innerHTML = `
    <div class="page-head"><div><h1>녹음함</h1><div class="muted">수업·상담 녹음을 모아 두고, 글자로 받아써서 학생별로 나눠요.</div></div>
      <div class="actions"><a class="btn" href="#/settings/import">가져오기 설정</a><button class="primary" id="btn-scan">아이폰 기록 지금 가져오기</button></div></div>
    <div id="src-line" class="help" style="margin:-10px 0 14px"></div>
    <div id="wh-banner"></div>
    <div class="card">
      <div class="tabs"><button class="on" data-tab="audio">녹음 파일 올리기</button><button data-tab="paste">글로 붙여넣기</button></div>
      <div class="row" style="margin-bottom:12px">
        <label class="field"><span>학급</span><select id="up-class">${classOptions('', '자동 (파일명·내용에서 추정)')}</select></label>
        <label class="field shrink" style="min-width:120px"><span>유형</span><select id="up-kind"><option value="">자동</option><option>수업</option><option>상담</option></select></label>
        <label class="field"><span>녹음 일시 (비우면 파일 시각)</span><input type="datetime-local" id="up-date"></label>
        <label class="field"><span>제목 (선택)</span><input id="up-title" placeholder="예: 3교시 토론 수업"></label>
      </div>
      <div data-pane="audio">
        <div class="dropzone" id="drop" role="button" tabindex="0" aria-label="녹음 파일 고르기"><strong>여기에 녹음 파일을 끌어다 놓거나 클릭해서 선택</strong>m4a, mp3, wav 등 · 여러 개 가능 · 이미 받아쓴 글(.txt)도 가능</div>
        <input type="file" id="file" multiple accept="audio/*,.m4a,.txt" class="hidden">
        <label class="check" style="margin-top:10px"><input type="checkbox" id="up-auto" ${isApi ? 'checked' : 'disabled'}> 올린 뒤 자동으로 받아쓰고 학생별로 나누기</label>
      </div>
      <div data-pane="paste" class="hidden">
        <textarea id="paste-text" rows="8" aria-label="붙여넣을 글" placeholder="클로바노트 같은 다른 앱에서 받아쓴 글이나, 직접 정리한 메모를 붙여넣으세요.&#10;예) 3번 김민수 오늘 발표에서 근거 자료를 3가지 제시하며 논리적으로 설명함. 5번 이서연은 모둠 토론에서..."></textarea>
        <div class="row" style="margin-top:10px"><label class="check shrink"><input type="checkbox" id="paste-auto" ${isApi ? 'checked' : ''}> 저장한 뒤 바로 학생별로 나누기</label><span></span>
          <button class="primary shrink" id="paste-save">저장</button></div>
      </div>
    </div>
    <div class="card">
      <div class="section-title"><h2>모아 둔 녹음 ${recs.recordings.length}건</h2>
        <div class="filter-pair"><select id="rec-inbox-filter" aria-label="보기"><option value="all">전체 녹음</option><option value="review">확인할 녹음 (${reviewCount})</option><option value="general">일반 메모</option><option value="excluded">제외한 녹음</option></select>
          <select id="rec-filter" aria-label="학급">${classOptions(classFilter || '', '전체 학급')}</select></div></div>
      ${recordingInboxFilter === 'review' ? '<p class="help">학생 기록인지 확인할 녹음이에요. 열어서 듣고 일반 메모로 보관하거나 쓰담에서 제외할 수 있어요. 기술적인 처리 실패는 다시 시도할 수 있어요.</p>' : ''}
      ${recordingInboxFilter === 'review' ? '<div class="row" style="margin-bottom:12px"><span id="review-count">0개 선택</span><button id="review-general" disabled>선택 항목 일반 메모로</button><button id="review-exclude" disabled>선택 항목 쓰담에서 제외</button></div><p class="help">제외해도 외부 원본과 쓰담의 녹음 파일은 그대로 남아요. 제외한 항목은 자동으로 다시 가져오지 않아요. 30일 안에는 휴지통에서 복구하거나, 나중에 ‘녹음 파일 올리기’로 원본을 직접 다시 가져올 수 있어요.</p>' : ''}
      ${recs.recordings.length ? `<div class="table-wrap"><table>
        <thead><tr>${recordingInboxFilter === 'review' ? '<th><input type="checkbox" id="review-all" aria-label="현재 목록 전체 선택"></th>' : ''}<th>일시</th><th>유형</th><th>제목</th><th>학급</th><th>상태</th><th class="right">학생기록</th>${recordingInboxFilter === 'review' ? '<th>빠른 정리</th>' : ''}</tr></thead>
        <tbody>${recs.recordings.map(r => `<tr class="clickable" data-href="#/recording/${r.id}">
          ${recordingInboxFilter === 'review' ? `<td><input type="checkbox" class="review-check" value="${r.id}" aria-label="${esc(r.title)} 선택"></td>` : ''}<td class="nowrap small">${esc(fmtDate(r.recorded_at))}</td><td>${kindBadge(r.kind)}</td>
          <td>${esc(r.title)}${r.has_audio ? ' <span class="muted small">🎙</span>' : ''}${r.error ? `<div class="small" style="color:${r.status === '확인필요' ? 'var(--muted)' : 'var(--red)'}">${esc(r.error.slice(0, 80))}</div>` : ''}</td>
          <td class="small">${esc(r.label)}</td><td>${badge(r.status)}</td>
          <td class="num">${r.notes}${r.unmatched ? ` <span class="badge amber">못 찾은 이름 ${r.unmatched}</span>` : ''}</td>${recordingInboxFilter === 'review' ? `<td><button class="sm review-action" data-id="${r.id}" data-action="general">일반 메모로</button><button class="sm review-action" data-id="${r.id}" data-action="exclude">쓰담에서 제외</button></td>` : ''}</tr>`).join('')}</tbody></table></div>`
      : '<p class="muted">아직 보관된 녹음이 없습니다.</p>'}
      <p class="help">${settings.inbox_exists
        ? `<span title="${esc(settings.inbox_dir)}"><b>${esc(prettyPath(settings.inbox_dir))}</b></span> 폴더에 넣은 녹음도 20초마다 확인해서 가져와요.`
        : `녹음을 넣어 두면 알아서 가져오는 폴더(<span title="${esc(settings.inbox_dir)}">${esc(prettyPath(settings.inbox_dir))}</span>)가 아직 없어요. <a href="#/settings/import">설정에서 만들기</a>`}</p>
    </div>`;
  bindRowLinks();
  let reviewBusy = false;
  const selectedReview = () => $$('.review-check:checked').map(el => +el.value);
  const refreshReview = () => {
    const count = selectedReview().length, total = $$('.review-check').length;
    if (!$('#review-count')) return;
    $('#review-count').textContent = `${count}개 선택`;
    $('#review-general').disabled = $('#review-exclude').disabled = reviewBusy || !count;
    if ($('#review-all')) { $('#review-all').checked = total > 0 && count === total; $('#review-all').indeterminate = count > 0 && count < total; }
  };
  const reviewAction = async (action, ids) => {
    if (reviewBusy || !ids.length) return;
    const noteCount = recs.recordings.filter(r => ids.includes(r.id)).reduce((n,r) => n + (+r.notes || 0), 0);
    const message = action === 'general'
      ? `${ids.length}개 녹음을 일반 메모로 옮길까요? 녹음 파일은 그대로 남아요.${noteCount ? ` 연결된 학생 기록 ${noteCount}개는 휴지통으로 옮겨져요.` : ''}`
      : `${ids.length}개 녹음을 쓰담에서 제외할까요? 외부 원본과 쓰담의 녹음 파일, 학생 관찰기록은 그대로 남아요. 제외한 항목은 자동으로 다시 가져오지 않아요. 30일 안에는 휴지통에서 복구하거나, 나중에 ‘녹음 파일 올리기’로 원본을 직접 다시 가져올 수 있어요.`;
    if (!confirmBox(message)) return;
    reviewBusy = true; refreshReview();
    $$('.review-action, .review-check, #review-all, #rec-inbox-filter, #rec-filter').forEach(el => el.disabled = true);
    try {
      const result = await api('/api/recordings/review', { action, ids });
      toast(`${result.processed}개 ${action === 'general' ? '일반 메모로 옮겼어요' : '쓰담에서 제외했어요'}`);
      await viewRecordings(classFilter);
    } catch (e) {
      reviewBusy = false; refreshReview();
      $$('.review-action, .review-check, #review-all, #rec-inbox-filter, #rec-filter').forEach(el => el.disabled = false);
    }
  };
  $$('.review-check').forEach(el => el.onchange = refreshReview);
  if ($('#review-all')) $('#review-all').onchange = e => { $$('.review-check').forEach(el => el.checked = e.target.checked); refreshReview(); };
  if ($('#review-general')) $('#review-general').onclick = () => reviewAction('general', selectedReview());
  if ($('#review-exclude')) $('#review-exclude').onclick = () => reviewAction('exclude', selectedReview());
  $$('.review-action').forEach(el => el.onclick = () => reviewAction(el.dataset.action, [+el.dataset.id]));
  $('#rec-inbox-filter').value = recordingInboxFilter;
  $('#rec-inbox-filter').onchange = e => { recordingInboxFilter = e.target.value; viewRecordings(classFilter); };
  $$('.tabs button').forEach(b => b.onclick = () => {
    $$('.tabs button').forEach(x => x.classList.toggle('on', x === b));
    $$('[data-pane]').forEach(p => p.classList.toggle('hidden', p.dataset.pane !== b.dataset.tab));
  });
  whisperBanner($('#wh-banner'));
  $('#rec-filter').onchange = e => { location.hash = '#/recordings' + (e.target.value ? '/' + e.target.value : ''); };
  $('#btn-scan').onclick = async () => {
    $('#btn-scan').disabled = true; $('#btn-scan').textContent = '가져오는 중…';
    try { const r = await api('/api/inbox/scan', {}); toast(r.message, r.errors && r.errors.length); }
    finally { router(true); }
  };
  api('/api/sources', undefined, { silent: true }).then(src => {
    const parts = [];
    if (src.voicememo.enabled) parts.push(`음성메모 자동 ${src.voicememo.access === 'ok' ? '<span class="ok-text">켜짐</span>' : '<span class="bad-text">권한 필요</span>'}`);
    if (src.notes.enabled) parts.push(`메모 앱 '${esc(src.notes.folder)}' 폴더 <span class="ok-text">켜짐</span>`);
    parts.push(`iCloud 쓰담 녹음 폴더 ${src.inbox.exists ? '<span class="ok-text">켜짐</span>' : '없음'}`);
    $('#src-line').innerHTML = '자동 가져오기: ' + parts.join(' · ') + (src.voicememo.enabled || src.notes.enabled ? '' : ' — <a href="#/settings/import">음성메모·메모 앱 자동 가져오기 켜기</a>');
  }).catch(() => {});
  const drop = $('#drop'), file = $('#file');
  drop.onclick = () => file.click();
  drop.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } };
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); uploadFiles(e.dataTransfer.files); };
  file.onchange = () => uploadFiles(file.files);
  $('#paste-save').onclick = async () => {
    const text = $('#paste-text').value.trim();
    if (!text) return toast('붙여넣은 글이 없어요', true);
    const r = await api('/api/recordings/paste', {
      transcript: text, class_id: $('#up-class').value || null, kind: $('#up-kind').value || '수업',
      title: $('#up-title').value || '붙여넣은 기록', recorded_at: ($('#up-date').value || nowLocal()).replace('T', ' '),
    });
    clearDirty($('#paste-text'));
    if ($('#paste-auto').checked) {
      location.hash = '#/recording/' + r.id;
      setTimeout(() => runAI('segment', { recording_id: r.id }, '#' + r.id, () => router(true)), 300);
    } else location.hash = '#/recording/' + r.id;
  };
}

async function uploadFiles(files) {
  if (!files || !files.length) return;
  const q = new URLSearchParams({
    class_id: $('#up-class').value, kind: $('#up-kind').value, title: files.length === 1 ? $('#up-title').value : '',
    recorded_at: ($('#up-date').value || '').replace('T', ' '), auto: $('#up-auto').checked ? '1' : '0',
  });
  let ok = 0;
  for (const f of files) {
    toast(`올리는 중… ${f.name}`);
    q.set('filename', f.name);
    try { await api('/api/recordings/upload?' + q.toString(), f); ok++; } catch (e) { /* toast 표시됨 */ }
  }
  if (ok) toast(ok === files.length ? `${ok}개 파일을 보관했습니다` : `${files.length}개 중 ${ok}개를 보관했습니다. 나머지는 다시 올려 주세요`);
  pollJobs(true);
  router(true);
}

// ───────────────────────── 녹음 상세 ─────────────────────────

async function viewRecording(id) {
  const d = await api('/api/recordings/' + id);
  const r = d.recording;
  const byStudent = {};
  d.notes.forEach(n => { (byStudent[n.student_id] = byStudent[n.student_id] || { name: n.name, number: n.number, items: [] }).items.push(n); });
  // 학급을 안 정한 녹음은 이번 학기 모든 반 학생이 반별로 묶여 옴
  const studentOpts = sel => {
    const opt = s => `<option value="${s.id}" ${s.id === sel ? 'selected' : ''}>${s.number != null ? s.number + '번 ' : ''}${esc(s.name)}</option>`;
    if (!d.students.length) return '<option value="">학급·명단이 아직 없어요</option>';
    if (!d.students[0].class_label) return '<option value="">학생 선택…</option>' + d.students.map(opt).join('');
    const groups = {};
    d.students.forEach(s => (groups[s.class_label] = groups[s.class_label] || []).push(s));
    return '<option value="">학생 선택…</option>' + Object.entries(groups).map(([g, ss]) => `<optgroup label="${esc(g)}">${ss.map(opt).join('')}</optgroup>`).join('');
  };
  const busy = ['대기중', '전사중', '분리중'].includes(r.status);
  const aiSeg = !!(state.settings && state.settings.active_seg && state.settings.active_seg !== 'rules');   // 이 컴퓨터 안의 AI 로 나눌 수 있는지
  view.innerHTML = `
    <div class="page-head"><div><a href="#/recordings" class="back-btn" aria-label="녹음함으로 돌아가기"><span aria-hidden="true">←</span> 녹음함</a><h1>${esc(r.title || '녹음')}</h1>
      <div>${kindBadge(r.kind)} ${badge(r.status)} <span class="muted small">${esc(fmtDate(r.recorded_at))} · ${esc(r.original_name || '')}</span></div></div>
      <div class="actions">
        ${r.has_audio ? `<button id="b-reveal">${IS_MAC ? 'Finder에서 보기' : '폴더에서 보기'}</button>` : ''}
        <button class="danger" id="b-del">휴지통으로</button></div></div>
    ${r.error ? `<div class="error-box">${esc(r.error)}</div>` : ''}
    <div class="split">
      <div class="stack">
        <div class="card">
          <h2>기본 정보</h2>
          <div class="row">
            <label class="field"><span>학급</span><select id="r-class">${classOptions(r.class_id, true)}</select></label>
            <label class="field shrink" style="min-width:110px"><span>유형</span><select id="r-kind"><option ${r.kind === '수업' ? 'selected' : ''}>수업</option><option ${r.kind === '상담' ? 'selected' : ''}>상담</option></select></label>
          </div>
          <div class="row" style="margin-top:10px">
            <label class="field"><span>제목</span><input id="r-title" value="${esc(r.title)}"></label>
            <label class="field"><span>일시</span><input type="datetime-local" id="r-date" value="${esc((r.recorded_at || '').replace(' ', 'T').slice(0, 16))}"></label>
            <button class="shrink" id="r-save">저장</button>
          </div>
          ${r.has_audio ? `<audio controls preload="none" src="/audio/${r.id}"></audio>` : ''}
        </div>
        <div class="card">
          <div class="section-title"><h2>받아쓴 글</h2>
            <span>${r.has_audio ? `<button class="${r.transcript ? '' : 'primary'}" id="b-trans" ${busy ? 'disabled' : ''}>${r.transcript ? '다시 받아쓰기' : '받아쓰기 시작'}</button>` : ''}</span></div>
          <textarea id="r-transcript" rows="16" aria-label="받아쓴 글" placeholder="${r.has_audio ? '받아쓴 글이 여기에 나와요. 다른 앱에서 받아쓴 글을 직접 붙여넣어도 돼요.' : '받아쓴 글'}">${esc(r.transcript)}</textarea>
          <div class="row" style="margin-top:8px"><span class="muted small">${(r.transcript || '').length.toLocaleString()}자 · 잘못 받아쓴 이름은 여기서 고친 뒤 다시 나누면 정확해져요</span>
            <button class="shrink" id="b-save-trans">고친 글 저장</button></div>
        </div>
      </div>
      <div class="stack">
        <div class="card">
          <div class="section-title"><h2>학생별로 나눈 결과</h2>
            <span>${aiSeg
              ? `<button class="primary" id="b-seg" ${busy || !r.transcript ? 'disabled' : ''}>${d.notes.length ? 'AI로 다시 나누기' : 'AI로 학생별로 나누기'}</button>
            <button id="b-rule" ${!r.transcript ? 'disabled' : ''} title="AI 없이, 이름이 나온 곳을 기준으로 나눠요">이름 기준으로 나누기</button>`
              : `<button class="primary" id="b-rule" ${busy || !r.transcript ? 'disabled' : ''} title="이름이 나온 곳을 기준으로 나눠요">${d.notes.length ? '이름 기준으로 다시 나누기' : '이름 기준으로 나누기'}</button>
            <button id="b-seg" ${busy || !r.transcript ? 'disabled' : ''} title="프롬프트를 복사해 ChatGPT·Gemini에서 나눈 결과를 붙여넣어요">ChatGPT·Gemini로 나누기</button>`}
            ${r.status !== '일반메모' ? `<button id="b-general" class="ghost" title="회의·개인 메모처럼 학생 이야기가 아닌 녹음">📝 일반 메모로 표시</button>` : ''}</span></div>
          ${r.status === '일반메모' ? `<div class="general-memo">📝 <b>일반 메모</b> — 학생 이야기가 아니라서 학생 기록에 넣지 않았어요. 녹음과 글은 그대로 남아 있어요.
              <div style="margin-top:8px"><button class="sm" id="b-ungeneral">학생 기록으로 다시 나누기</button></div></div>`
            : (!r.class_id ? '<div class="warn">학급을 지정해야 학생 명단과 대조할 수 있습니다. (받아쓴 글에 학급이 나오면 나눌 때 자동으로 정해져요)</div>' : '')}
          ${d.notes.length || r.status === '일반메모' ? '' : '<p class="muted">아직 학생별로 나눈 내용이 없어요.</p>'}
          ${d.notes.length && !aiSeg && r.status === '확인필요' ? '<p class="help" style="margin-top:0">이름이 나온 곳을 기준으로 나눴어요. 명단에 없는 이름이나 이름 없이 이어진 말은 <b>앞 학생 기록에 붙을 수 있으니</b>, 아래에서 읽어 보고 옮기거나 고쳐 주세요.</p>' : ''}
          ${Object.entries(byStudent).map(([sid, g]) => `<div class="student-group">
            <h3><a href="#/student/${sid}">${g.number}번 ${esc(g.name)}</a> <span class="badge">${g.items.length}건</span></h3>
            ${g.items.map(n => `<div class="note" data-note="${n.id}">
              <div class="meta"><span class="badge blue">${esc(n.category || '기타')}</span>
                <span class="tools">${d.areas.length > 1 ? `<select class="n-area" aria-label="기록 영역" style="width:auto;padding:2px 6px;font-size:12px">${areaOptions(d.areas, n.area_eff)}</select>` : ''}<select class="n-move" aria-label="다른 학생으로 옮기기" style="width:auto;padding:2px 6px;font-size:12px">${studentOpts(n.student_id)}</select>
                <button class="sm n-edit">수정</button><button class="sm danger n-del" aria-label="삭제 · 이 관찰기록을 휴지통으로">삭제</button></span></div>
              <div class="content">${esc(n.content)}</div>
              ${n.evidence ? `<div class="evidence">${esc(n.evidence)}</div>` : ''}</div>`).join('')}
          </div>`).join('')}
        </div>
        ${d.unmatched.length ? `<div class="card">
          <h2>명단에서 못 찾은 이름 ${d.unmatched.length}건</h2>
          <p class="help" style="margin-top:-6px">명단에 없는 이름으로 들렸어요. 어느 학생인지 골라 주거나 지워 주세요. 자주 다르게 들리는 이름은 학생 '별칭'에 넣어 두면 다음부터 알아서 그 학생에게 담겨요.</p>
          ${d.unmatched.map(u => `<div class="note" data-un="${u.id}">
            <div class="meta"><span class="badge amber">들린 이름: ${esc(u.name_heard || '?')}</span>
              <span class="tools"><select class="u-assign" aria-label="어느 학생인지 고르기" style="width:auto;padding:2px 6px;font-size:12px">${studentOpts(null)}<option value="new">➕ 새 학생으로 추가${u.name_heard ? ': ' + esc(u.name_heard) : ''}</option></select>
              <button class="sm danger u-del">삭제</button></span></div>
            <div class="content">${esc(u.content)}</div>${u.evidence ? `<div class="evidence">${esc(u.evidence)}</div>` : ''}</div>`).join('')}
        </div>` : ''}
        ${r.status === '확인필요' && !d.unmatched.length ? `<button class="primary" id="b-done">확인 완료로 표시</button>` : ''}
      </div>
    </div>`;

  const reload = () => router(true);
  if ($('#b-reveal')) $('#b-reveal').onclick = () => api('/api/recordings/reveal', { id: r.id });
  $('#b-del').onclick = async () => {
    if (!confirmBox('쓰담 보관함에서 이 녹음을 제외할까요?\n외부에서 가져온 원본은 삭제하지 않아요. 30일 안에 휴지통에서 되살릴 수 있고, 학생 관찰기록은 그대로 남아요.')) return;
    const delAudio = r.has_audio && confirmBox('휴지통을 비울 때 쓰담이 보관하는 녹음 파일도 지울까요?\n외부에서 가져온 파일은 쓰담 안의 복사본만 대상이며, 원본은 그대로예요. 쓰담에서 녹음한 파일은 쓰담이 관리해요.\n[확인] 쓰담 보관 파일도 지움  [취소] 파일은 남김');
    const res = await api('/api/recordings/delete', { id: r.id, delete_audio: delAudio });
    clearDirty($('#r-transcript'));
    location.hash = '#/recordings';
    trashedToast('녹음', res, () => { location.hash = '#/recording/' + r.id; });
  };
  $('#r-save').onclick = async () => {
    await api('/api/recordings/update', { id: r.id, class_id: $('#r-class').value || null, kind: $('#r-kind').value,
      title: $('#r-title').value, recorded_at: $('#r-date').value.replace('T', ' ') });
    toast('저장했습니다'); reload();
  };
  $('#r-class').onchange = $('#r-save').onclick;
  $('#b-save-trans').onclick = async () => {
    await api('/api/recordings/update', { id: r.id, transcript: $('#r-transcript').value });
    toast('고친 글을 저장했어요'); reload();
  };
  if ($('#b-trans')) $('#b-trans').onclick = () => runAI('transcribe', { recording_id: r.id, chain: false }, '#' + r.id, reload);
  $('#b-seg').onclick = async () => {
    if (d.notes.length && !confirmBox('다시 나누면 이 녹음에서 나온 기존 학생 기록(고친 내용 포함)이 새 결과로 바뀌어요. 계속할까요?')) return;
    if ($('#r-transcript').dataset.dirty) await api('/api/recordings/update', { id: r.id, transcript: $('#r-transcript').value });
    runAI('segment', { recording_id: r.id }, '#' + r.id, reload, aiSeg ? undefined : { manual: true });
  };
  $('#b-rule').onclick = async () => {
    if (d.notes.length && !confirmBox('다시 나누면 이 녹음에서 나온 기존 학생 기록(고친 내용 포함)이 새 결과로 바뀌어요. 계속할까요?')) return;
    if ($('#r-transcript').dataset.dirty) await api('/api/recordings/update', { id: r.id, transcript: $('#r-transcript').value });
    const res = await api('/api/recordings/rule_segment', { id: r.id });
    toast(res.general ? '학생 이름이 나오지 않아 일반 메모로 두었어요' : `학생 기록 ${res.matched}개로 나눴어요. 내용을 확인해 주세요.`); reload();
  };
  if ($('#b-done')) $('#b-done').onclick = async () => { await api('/api/recordings/mark_done', { id: r.id }); reload(); };
  if ($('#b-general')) $('#b-general').onclick = async () => {
    if (d.notes.length && !confirmBox(`이 녹음에서 나온 학생 기록 ${d.notes.length}개를 휴지통으로 옮기고 일반 메모로 표시할까요?\n(30일 안에 휴지통에서 되살릴 수 있어요)`)) return;
    const res = await api('/api/recordings/mark_general', { id: r.id, general: true });
    toast(res.moved ? `📝 일반 메모로 표시했어요 · 학생 기록 ${res.moved}개는 휴지통으로` : '📝 일반 메모로 표시했어요'); reload();
  };
  if ($('#b-ungeneral')) $('#b-ungeneral').onclick = async () => {
    await api('/api/recordings/mark_general', { id: r.id, general: false });
    toast('학생 기록으로 다시 나누는 중이에요'); setTimeout(reload, 1200);
  };
  $$('[data-note]').forEach(el => {
    const nid = +el.dataset.note, n = d.notes.find(x => x.id === nid);
    $('.n-del', el).onclick = async () => { const res = await api('/api/notes/delete', { id: nid }); trashedToast('관찰기록', res); reload(); };
    $('.n-move', el).onchange = async e => {
      if (!e.target.value) return;
      await api('/api/notes/save', { ...n, student_id: +e.target.value, use_in_draft: !!n.use_in_draft }); toast('학생을 변경했습니다'); reload();
    };
    $('.n-edit', el).onclick = () => editNoteModal(n, reload, n.student_id, d.areas);
    if ($('.n-area', el)) $('.n-area', el).onchange = async e => { await api('/api/notes/save', { ...n, area: e.target.value, use_in_draft: !!n.use_in_draft }); toast('기재 영역을 바꿨습니다'); };
  });
  $$('[data-un]').forEach(el => {
    const uid = +el.dataset.un;
    $('.u-del', el).onclick = async () => { await api('/api/unmatched/delete', { id: uid }); reload(); };
    $('.u-assign', el).onchange = async e => {
      const v = e.target.value, u = d.unmatched.find(x => x.id === uid) || {};
      if (!v) return;
      const heard = (u.name_heard || '').trim();
      if (v === 'new') {   // 명단에 없는 학생: 이 녹음의 반에 새로 넣고 배정
        const name = (prompt('새 학생 이름 (이 녹음의 반에 추가돼요)', heard && heard !== '?' && !/반 전체|이름표/.test(heard) ? heard : '') || '').trim();
        if (!name) { e.target.value = ''; return; }
        try { await api('/api/unmatched/assign', { id: uid, new_name: name }); toast(name + ' 학생을 추가하고 배정했습니다'); reload(); }
        catch (err) { e.target.value = ''; }
        return;
      }
      const st = d.students.find(x => x.id === +v);
      // 들린 이름이 명단 이름과 다르면 별칭으로 저장할지 (다음부터 자동 배정)
      const alias = st && heard && heard !== '?' && heard !== st.name && !/반 전체|이름표/.test(heard) && /^[가-힣A-Za-z]{2,10}$/.test(heard)
        && confirmBox(`'${heard}'을(를) ${st.name} 학생의 별칭으로 저장할까요?\n다음부터 이렇게 들려도 자동으로 ${st.name} 학생에게 담겨요.`);
      await api('/api/unmatched/assign', { id: uid, student_id: +v, alias: alias ? heard : '' }); toast(alias ? '배정하고 별칭으로 저장했습니다' : '배정했습니다'); reload();
    };
  });
}

function areaOptions(areas, sel) {
  return areas.map(a => `<option value="${a.id}" ${a.id === sel ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
}

function editNoteModal(n, onSaved, studentId, areas) {
  const isNew = !n?.id;
  areas = areas || [];
  n = n || { date: today(), kind: '수업', category: '', content: '', use_in_draft: 1, student_id: studentId, area: '' };
  const cur = n.area || n.area_eff || (areas[0] && areas[0].id) || '';
  modal(`<h2>${isNew ? '관찰기록 추가' : '관찰기록 수정'}</h2>
    <div class="row">
      <label class="field"><span>날짜</span><input type="date" id="e-date" value="${esc(n.date || today())}"></label>
      <label class="field"><span>유형</span><select id="e-kind"><option ${n.kind === '수업' ? 'selected' : ''}>수업</option><option ${n.kind === '상담' ? 'selected' : ''}>상담</option></select></label>
      ${areas.length > 1 ? `<label class="field"><span>기재 영역</span><select id="e-area">${areaOptions(areas, cur)}</select></label>` : ''}
      <label class="field"><span>분류</span><select id="e-cat">${CATEGORIES.map(c => `<option ${c === n.category ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    </div>
    <label class="field" style="margin-top:10px"><span>내용</span><textarea id="e-content" rows="6">${esc(n.content)}</textarea></label>
    <label class="check" style="margin-top:8px"><input type="checkbox" id="e-use" ${n.use_in_draft ? 'checked' : ''}> 초안 생성에 사용</label>
    <div class="modal-actions"><button id="e-cancel">취소</button><button class="primary" id="e-save">저장</button></div>`, box => {
    $('#e-content', box).focus();
    $('#e-cancel', box).onclick = closeModal;
    $('#e-save', box).onclick = async () => {
      await api('/api/notes/save', { id: n.id, student_id: n.student_id, recording_id: n.recording_id, date: $('#e-date', box).value,
        kind: $('#e-kind', box).value, category: $('#e-cat', box).value, content: $('#e-content', box).value,
        use_in_draft: $('#e-use', box).checked, area: $('#e-area', box) ? $('#e-area', box).value : (n.area || '') });
      closeModal(); toast('저장했습니다'); onSaved && onSaved();
    };
  });
}

// ───────────────────────── 학급 ─────────────────────────

const KIND_HELP = {
  '교과': '수업하는 반 (과목별). 교과 세특을 씁니다.',
  '담임': '담임 학급. 행동특성 및 종합의견, 자율·자치, 진로활동, 개인별 세특을 씁니다.',
  '동아리': '여러 반 학생이 모인 동아리. 명단은 학번(예: 20315)으로 넣으세요.',
  '기타': '방과후·모둠 등. 모든 영역을 쓸 수 있습니다.',
  '유아반': '유치원·어린이집 반. 유아 관찰 기록(누리과정), 학기말 발달 평가, 가정 알림 글을 씁니다.',
  '학원·과외': '학원 반이나 과외 학생. 학부모 학습 리포트와 수업 뒤 피드백 문자를 씁니다.',
  'PT·필라테스': 'PT·필라테스·운동 수업. 회원 수업 일지, 진행 리포트, 수업 뒤 회원 메시지를 씁니다.',
};
const CLASS_KINDS = ['교과', '담임', '동아리', '유아반', '학원·과외', 'PT·필라테스', '기타'];
// 학년·반 없이 이름만 쓰는 유형과 이름 칸 안내
const NAME_KIND = { '동아리': ['동아리 이름', '예: 로봇탐구반'], '기타': ['이름', '예: 방과후 코딩반'], '유아반': ['반 이름', '예: 해바라기반 (5세)'],
  '학원·과외': ['반 · 수업 이름', '예: 중2 수학 A반 · 고1 영어 과외'], 'PT·필라테스': ['수업 이름', '예: 개인 PT · 오전 그룹 필라테스'] };
// 소속 유형(설정 → 선생님)에 맞는 새 학급 기본 유형
function defaultKind() {
  const o = (state.settings && state.settings.org_type) || '';
  return o.startsWith('유치원') ? '유아반' : (o.startsWith('학원') || o === '과외') ? '학원·과외' : o.startsWith('PT') ? 'PT·필라테스' : '교과';
}
// 학급 유형에 맞는 사람 부르는 말
/** 좁은 칸(시간표)에 쓰는 짧은 학급 이름: 2-3 과학 · 2-3 담임 · 과학탐구반 */
function shortClassName(c) {
  if (c.grade && c.class_no) return `${c.grade}-${c.class_no}` + (c.kind === '담임' ? ' 담임' : c.subject ? ' ' + c.subject : '');
  return c.subject || c.label || '';
}
function whoWord(kind) { return kind === 'PT·필라테스' ? '회원' : kind === '유아반' ? '유아' : '학생'; }

function classFormFields(c) {
  const kind = c.kind || '교과';
  const named = !!NAME_KIND[kind];
  return `
    <label class="field shrink" style="min-width:110px"><span>유형</span><select id="c-kind">${CLASS_KINDS.map(k => `<option ${k === kind ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
    <label class="field"><span>연도</span><input id="c-year" type="number" value="${c.year}"></label>
    <label class="field"><span>학기</span><select id="c-sem"><option value="1" ${c.semester == 1 ? 'selected' : ''}>1학기</option><option value="2" ${c.semester == 2 ? 'selected' : ''}>2학기</option></select></label>
    <label class="field ${named ? 'hidden' : ''}" data-f="grade"><span>학년</span><input id="c-grade" type="number" min="1" max="6" value="${c.grade ?? ''}" placeholder="2"></label>
    <label class="field ${named ? 'hidden' : ''}" data-f="no"><span>반</span><input id="c-no" type="number" min="1" value="${c.class_no ?? ''}" placeholder="3"></label>
    <label class="field ${kind === '담임' ? 'hidden' : ''}" data-f="subj"><span id="c-subj-l">${named ? NAME_KIND[kind][0] : '과목'}</span><input id="c-subj" value="${esc(c.subject || '')}" placeholder="${named ? NAME_KIND[kind][1] : '예: 국어'}"></label>`;
}

function bindClassForm() {
  const upd = () => {
    const k = $('#c-kind').value, named = !!NAME_KIND[k];
    $('[data-f=grade]').classList.toggle('hidden', named);
    $('[data-f=no]').classList.toggle('hidden', named);
    $('[data-f=subj]').classList.toggle('hidden', k === '담임');
    $('#c-subj-l').textContent = named ? NAME_KIND[k][0] : '과목';
    $('#c-subj').placeholder = named ? NAME_KIND[k][1] : '예: 국어';
    $('#c-kind-help').textContent = KIND_HELP[k];
  };
  $('#c-kind').onchange = upd; upd();
}

function classFormValues() {
  return { kind: $('#c-kind').value, year: $('#c-year').value, semester: $('#c-sem').value, grade: $('#c-grade').value,
    class_no: $('#c-no').value, subject: $('#c-subj').value };
}

async function viewClasses() {
  const y = state.term.year, sem = state.term.semester;
  const list = termClasses();
  const prevList = termClasses(prevTerm(state.term));
  const others = state.classes.length - list.length;
  view.innerHTML = `
    <div class="page-head"><div><h1>학급·학생</h1><div class="muted">${termLabel(state.term)} · 수업하는 반, 담임 학급, 동아리를 관리해요. 과목이 다르면 같은 반도 따로 만드세요.</div></div>
      <div class="actions"><button id="c-prep">✨ 새 학기 준비</button><a class="btn" href="#/archive">지난 학기</a></div></div>
    ${!list.length && prevList.length ? `<div class="card" style="border-color:var(--accent-fill)">
      <div class="section-title"><h2>지난 학기 명단을 가져올까요?</h2><button class="primary" id="c-prep2">명단 가져오기</button></div>
      <p class="muted small" style="margin:0">${termLabel(prevTerm(state.term))}의 학급 ${prevList.length}개(${prevList.slice(0, 4).map(c => esc(c.label)).join(', ')}${prevList.length > 4 ? ' …' : ''})를 ${termLabel(state.term)}로 복사해요. 학생 번호·이름·별칭만 옮기고 관찰기록은 옮기지 않아요.</p></div>` : ''}
    <div class="card">
      <h2>새 학급</h2>
      <div class="row">${classFormFields({ year: y, semester: sem, kind: defaultKind() })}
        <button class="primary shrink" id="c-add">추가</button>
      </div>
      <p class="help" id="c-kind-help"></p>
    </div>
    <div class="card">
      <div class="section-title"><h2>${termLabel(state.term)} 학급 ${list.length}개</h2>${others ? `<a class="small" href="#/archive">다른 학기 학급 ${others}개 보기 →</a>` : ''}</div>
      ${list.length ? `<div class="table-wrap"><table><thead><tr><th>학급</th><th>유형</th><th class="right">학생 수</th><th class="right">관찰기록</th><th></th></tr></thead><tbody>
        ${list.map(c => `<tr class="clickable" data-href="#/class/${c.id}"><td><b>${esc(c.label)}</b></td><td><span class="badge ${{ '담임': 'violet', '동아리': 'green', '기타': 'amber', '유아반': 'amber', '학원·과외': 'violet', 'PT·필라테스': 'green' }[c.kind] || 'blue'}">${esc(c.kind || '교과')}</span></td>
          <td class="num">${c.students}</td><td class="num">${c.notes || 0}</td><td class="right"><a href="#/drafts/${c.id}" class="small">초안 →</a></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">이 학기 학급이 아직 없어요. 위에서 만들거나 지난 학기 명단을 가져오세요.</p>'}
    </div>`;
  bindRowLinks();
  bindClassForm();
  $('#c-prep').onclick = () => (list.length || !prevList.length)
    ? newTermModal({ from: state.term, to: nextTerm(state.term) })
    : newTermModal({ from: prevTerm(state.term), to: state.term });
  if ($('#c-prep2')) $('#c-prep2').onclick = () => newTermModal({ from: prevTerm(state.term), to: state.term });
  $('#c-add').onclick = async () => {
    const v = classFormValues();
    const r = await api('/api/classes/save', v);
    toast('만들었어요. 명단을 붙여넣으세요.');
    if (!sameTerm({ year: +v.year, semester: +v.semester }, state.term)) setTerm({ year: +v.year, semester: +v.semester }, '#/class/' + r.id);
    else location.hash = '#/class/' + r.id;
  };
}

async function viewClass(id) {
  const d = await api('/api/classes/' + id);
  const c = d.class;
  const club = c.kind === '동아리';
  view.innerHTML = `
    <div class="page-head"><div><a href="#/classes" class="back-btn" aria-label="학급 목록으로 돌아가기"><span aria-hidden="true">←</span> 학급 목록</a><h1>${esc(c.label)}</h1><div class="muted">${esc(c.kind || '교과')} · ${c.year}년 ${c.semester}학기 · ${whoWord(c.kind)} ${d.students.length}명 · ${NAME_KIND[c.kind] && c.kind !== '동아리' && c.kind !== '기타' ? '쓰는 글' : '기재 영역'}: ${d.areas.map(a => esc(a.name)).join(', ')}</div></div>
      <div class="actions"><button id="c-copy" title="이 명단으로 다른 학기 학급 만들기">다음 학기로 명단 복사</button><a class="btn" href="#/recordings/${c.id}">이 학급 녹음</a><a class="btn" href="#/drafts/${c.id}">초안</a></div></div>
    <div class="split">
      <div class="card">
        <div class="section-title"><h2>${whoWord(c.kind)} 명단</h2><button class="sm" id="s-add">+ ${whoWord(c.kind)} 추가</button></div>
        ${d.students.length ? `<div class="table-wrap"><table><thead><tr><th>${club ? '학번' : '번호'}</th><th>이름</th><th>별칭 <span class="muted" style="font-weight:400">(받아쓰기가 이름을 다르게 알아들을 때)</span></th><th class="right">기록</th><th></th></tr></thead><tbody>
          ${d.students.map(s => `<tr class="clickable" data-href="#/student/${s.id}" data-sid="${s.id}">
            <td class="num">${s.number ?? ''}</td><td><b>${esc(s.name)}</b></td><td class="small muted">${esc(s.aliases)}</td>
            <td class="num">${s.notes}</td>
            <td class="right nowrap"><button class="sm s-edit">수정</button></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">오른쪽에 명단을 붙여넣으세요.</p>'}
      </div>
      <div class="stack">
        <div class="card">
          <h2>명단 일괄 붙여넣기</h2>
          <p class="help" style="margin-top:-6px"><b>이름만 한 줄에 한 명씩</b> 붙여넣어도 번호가 차례로 붙어요(이미 있는 이름은 건너뜀). NEIS·엑셀에서 <b>${club ? '학번, 이름' : '번호, 이름'}</b> 두 열을 복사해도 돼요 — 같은 번호가 있으면 이름을 바꿔요.</p>
          <textarea id="bulk" rows="10" aria-label="학생 명단 붙여넣기" placeholder="${club ? '20315	김민수&#10;10702	이서연' : '김민수&#10;이서연&#10;박지훈'}"></textarea>
          <div id="bulk-plan" class="bulk-plan hidden"></div>
          <div class="row" style="margin-top:8px"><span id="bulk-preview" class="muted small"></span><button class="primary shrink" id="bulk-save">명단 저장</button></div>
        </div>
        <div class="card">
          <h2>학급 정보</h2>
          <div class="row">${classFormFields(c)}</div>
          <p class="help" id="c-kind-help"></p>
          <div class="row" style="margin-top:10px"><span></span><button class="shrink" id="c-save">저장</button><button class="shrink danger" id="c-del">학급 지우기</button></div>
        </div>
      </div>
    </div>`;
  bindRowLinks();
  bindClassForm();
  const reload = () => router(true);
  // 붙여넣은 명단이 몇 번 누구로 들어갈지 미리 보기
  let bulkT;
  $('#bulk').oninput = () => {
    clearTimeout(bulkT);
    bulkT = setTimeout(async () => {
      const text = $('#bulk').value, box = $('#bulk-plan');
      if (!text.trim()) { box.classList.add('hidden'); $('#bulk-preview').textContent = ''; return; }
      const { plan } = await api('/api/students/bulk_preview', { class_id: c.id, text }, { silent: true }).catch(() => ({ plan: [] }));
      const n = k => plan.filter(p => p.action === k).length;
      $('#bulk-preview').textContent = plan.length ? `추가 ${n('add')}명` + (n('update') ? ` · 이름 바꿈 ${n('update')}명` : '') + (n('renumber') ? ` · 번호 바꿈 ${n('renumber')}명` : '') + (n('skip') ? ` · 이미 있음 ${n('skip')}명` : '') : '읽을 수 있는 이름이 없어요';
      box.innerHTML = plan.map(p => `<div class="bp ${p.action}"><b>${p.number ?? ''}</b><span>${esc(p.name)}</span><small>${
        p.action === 'skip' ? '이미 있음' : p.action === 'update' ? esc(p.old) + ' → 바꿈' : p.action === 'renumber' ? p.old + '번 → 번호 바꿈' : ''}</small></div>`).join('');
      box.classList.toggle('hidden', !plan.length);
    }, 250);
  };
  $('#bulk-save').onclick = async () => {
    const r = await api('/api/students/bulk', { class_id: c.id, text: $('#bulk').value });
    toast(`추가 ${r.added}명, 수정 ${r.updated}명`); $('#bulk').value = ''; clearDirty($('#bulk')); reload();
  };
  $('#s-add').onclick = () => editStudentModal({ class_id: c.id, number: club ? '' : ((d.students[d.students.length - 1] || {}).number || 0) + 1 }, reload);
  $$('.s-edit').forEach(b => b.onclick = () => editStudentModal(d.students.find(s => s.id === +b.closest('tr').dataset.sid), reload));
  $('#c-save').onclick = async () => { await api('/api/classes/save', Object.assign({ id: c.id }, classFormValues())); toast('저장했습니다'); reload(); };
  $('#c-copy').onclick = () => { const from = { year: +c.year, semester: +c.semester }; newTermModal({ from, to: nextTerm(from), only: c.id }); };
  $('#c-del').onclick = async () => {
    if (!confirmBox(`${c.label}와 학생 ${d.students.length}명의 관찰기록·초안을 휴지통으로 옮길까요?\n30일 안에는 휴지통에서 그대로 되살릴 수 있어요.`)) return;
    const res = await api('/api/classes/delete', { id: c.id }); clearDirty($('#bulk')); location.hash = '#/classes';
    trashedToast(c.label, res, () => { location.hash = '#/class/' + c.id; });
  };
}

// ───────────────────────── 새 학기 준비 ─────────────────────────

function newTermModal(opt) {
  const terms = allTerms().filter(t => state.classes.some(c => inTerm(c, t)));
  let from = opt.from && terms.some(t => sameTerm(t, opt.from)) ? opt.from : (terms[0] || state.term);
  const cur = currentTerm();
  const targetsFor = f => {
    const m = {};
    [opt.to, nextTerm(f), cur, nextTerm(cur), state.term].forEach(t => { if (t && !sameTerm(t, f)) m[termKey(t)] = t; });
    return Object.values(m).sort((a, b) => (b.year - a.year) || (b.semester - a.semester));
  };
  const render = () => {
    const src = termClasses(from);
    const targets = targetsFor(from);
    const to = opt.to && !sameTerm(opt.to, from) ? opt.to : nextTerm(from);
    modal(`<h2>✨ 새 학기 준비</h2>
      <p class="muted" style="margin-top:0">학급 명단(번호·이름·별칭)을 다른 학기로 복사해요. <b>관찰기록과 초안은 옮기지 않아요.</b> 이미 같은 학급이 있으면 빠진 학생만 더해요.</p>
      <div class="row">
        <label class="field"><span>어느 학기에서</span><select id="nt-from">${terms.map(t => `<option value="${termKey(t)}" ${sameTerm(t, from) ? 'selected' : ''}>${termLabel(t)}</option>`).join('')}</select></label>
        <label class="field"><span>어느 학기로</span><select id="nt-to">${targets.map(t => `<option value="${termKey(t)}" ${sameTerm(t, to) ? 'selected' : ''}>${termLabel(t)}${sameTerm(t, cur) ? ' (지금)' : ''}</option>`).join('')}</select></label>
      </div>
      <h3 style="margin-top:16px">가져올 학급</h3>
      ${src.length ? `<div class="table-wrap"><table><thead><tr><th style="width:36px"><span class="sr-only">선택</span></th><th>학급</th><th style="width:90px">학년</th><th style="width:90px">반</th><th>과목·이름</th><th class="right">학생</th></tr></thead><tbody>
        ${src.map(c => { const named = !!NAME_KIND[c.kind]; return `<tr data-cid="${c.id}">
          <td><input type="checkbox" class="nt-on" aria-label="${esc(c.label)} 가져오기" ${!opt.only || opt.only === c.id ? 'checked' : ''}></td>
          <td><b>${esc(c.label)}</b><div class="small muted">${esc(c.kind || '교과')}</div></td>
          <td>${named ? '' : `<input type="number" class="nt-grade" min="1" max="6" value="${c.grade ?? ''}" aria-label="학년">`}</td>
          <td>${named ? '' : `<input type="number" class="nt-no" min="1" value="${c.class_no ?? ''}" aria-label="반">`}</td>
          <td>${c.kind === '담임' ? '' : `<input class="nt-subj" value="${esc(c.subject || '')}" aria-label="과목 또는 이름">`}</td>
          <td class="num">${c.students}명</td></tr>`; }).join('')}</tbody></table></div>` : '<p class="muted">이 학기에는 학급이 없어요.</p>'}
      <label class="check" style="margin-top:10px"><input type="checkbox" id="nt-memo"> 학생별 교사 메모도 함께 복사</label>
      <p class="help">새 학년도로 넘어갈 때는 학년·반을 바꿔 주세요. 담임 학급은 학년도마다 학생이 달라지니 새 명단을 붙여넣는 편이 정확해요.</p>
      <div class="modal-actions"><button id="nt-x">닫기</button><button class="primary" id="nt-go" ${src.length ? '' : 'disabled'}>명단 복사하기</button></div>`, box => {
      $('#nt-x', box).onclick = closeModal;
      $('#nt-from', box).onchange = e => { const [y, m] = e.target.value.split('-').map(Number); from = { year: y, semester: m }; opt.only = null; opt.to = null; render(); };
      $('#nt-go', box).onclick = async () => {
        const [ty, ts] = $('#nt-to', box).value.split('-').map(Number);
        const items = $$('tr[data-cid]', box).filter(tr => $('.nt-on', tr).checked).map(tr => {
          const it = { id: +tr.dataset.cid };
          if ($('.nt-grade', tr)) it.grade = $('.nt-grade', tr).value;
          if ($('.nt-no', tr)) it.class_no = $('.nt-no', tr).value;
          if ($('.nt-subj', tr)) it.subject = $('.nt-subj', tr).value;
          return it;
        });
        if (!items.length) return toast('가져올 학급을 골라 주세요', true);
        const r = await api('/api/classes/copy', { year: ty, semester: ts, items, memo: $('#nt-memo', box).checked });
        closeModal();
        toast(`${termLabel({ year: ty, semester: ts })}에 학급 ${r.classes}개, 학생 ${r.students}명을 준비했어요`);
        setTerm({ year: ty, semester: ts }, '#/classes');
      };
    });
  };
  render();
}

// ───────────────────────── 지난 학기 ─────────────────────────

async function viewArchive() {
  const cur = currentTerm();
  const terms = allTerms().filter(t => state.classes.some(c => inTerm(c, t)));
  const past = terms.filter(t => !sameTerm(t, cur));
  view.innerHTML = `
    <div class="page-head"><div><h1>지난 학기</h1><div class="muted">예전 학기의 학급과 기록을 그대로 꺼내 볼 수 있어요. 학기를 고르면 대시보드·학급·초안이 그 학기로 바뀌어요.</div></div>
      <div class="actions"><button id="ar-prep">✨ 새 학기 준비</button></div></div>
    ${past.length ? past.map(t => {
      const list = termClasses(t);
      const st = list.reduce((a, c) => a + (c.students || 0), 0), nt = list.reduce((a, c) => a + (c.notes || 0), 0);
      return `<div class="card term-card">
        <div class="section-title"><h2>${termLabel(t)} ${sameTerm(t, state.term) ? '<span class="badge blue">보는 중</span>' : ''} ${t.year > cur.year || (t.year === cur.year && t.semester > cur.semester) ? '<span class="badge violet">다음 학기</span>' : ''}</h2>
          <span class="muted small">학급 ${list.length} · 학생 ${st}명 · 관찰기록 ${nt}건 <button class="sm" data-term="${termKey(t)}">이 학기 보기</button></span></div>
        <div class="class-tiles">${list.map(c => `<a class="class-tile" href="#/class/${c.id}"><b>${esc(c.label)}</b><span class="small muted">${esc(c.kind || '교과')} · 학생 ${c.students}명 · 기록 ${c.notes || 0}건</span></a>`).join('')}</div>
      </div>`;
    }).join('') : `<div class="empty card">${MASCOT}<h2>지난 학기 기록이 아직 없어요</h2><p>학기가 바뀌면 여기에서 예전 학급을 찾아볼 수 있어요.</p></div>`}`;
  $$('[data-term]').forEach(b => b.onclick = () => { const [y, m] = b.dataset.term.split('-').map(Number); setTerm({ year: y, semester: m }, '#/'); });
  $('#ar-prep').onclick = () => newTermModal({ from: prevTerm(cur), to: cur });
}

// ───────────────────────── 휴지통 ─────────────────────────

async function viewTrash() {
  const d = await api('/api/trash');
  const icon = { class: '🏫', student: '🧑‍🎓', recording: '🎙', note: '📝', draft: '📄' };
  view.innerHTML = `
    <div class="page-head"><div><h1>휴지통</h1><div class="muted">지운 학급·학생·녹음·관찰기록·초안은 ${d.keep_days}일 동안 여기 있어요. 그 뒤엔 자동으로 비워져요.</div></div>
      <div class="actions">${d.items.length ? '<button class="danger" id="tr-empty">휴지통 비우기</button>' : ''}</div></div>
    <div class="card">
      ${d.items.length ? d.items.map(t => `<div class="trash-item" data-tid="${t.id}">
        <span class="badge ${{ class: 'violet', student: 'blue', recording: 'amber', note: 'green', draft: '' }[t.kind] || ''}"><span aria-hidden="true">${icon[t.kind] || ''}</span> ${esc(t.kind_name)}</span>
        <div class="body"><div class="title">${esc(t.title)}</div><div class="small muted">${esc(t.detail)} · ${esc(fmtDate(t.deleted_at))}에 지움 · <span class="${t.days_left <= 3 ? 'bad-text' : ''}">${t.days_left}일 남음</span></div></div>
        <div class="actions"><button class="sm primary tr-restore">되살리기</button><button class="sm danger tr-del">영구 삭제</button></div></div>`).join('')
      : `<div class="empty">${MASCOT}<h2>휴지통이 비어 있어요</h2><p>실수로 지워도 걱정 마세요. ${d.keep_days}일 동안은 여기서 되살릴 수 있어요.</p></div>`}
    </div>`;
  $$('[data-tid]').forEach(el => {
    const t = d.items.find(x => x.id === +el.dataset.tid);
    $('.tr-restore', el).onclick = async () => {
      const r = await api('/api/trash/restore', { id: t.id });
      const go = r.id && { class: '#/class/', student: '#/student/', recording: '#/recording/' }[r.kind];
      toast(`'${t.title}'${eul(t.title)} 되살렸어요`, false, go ? { label: '보러 가기', run: () => { location.hash = go + r.id; } } : null);
      router(true);
    };
    $('.tr-del', el).onclick = async () => {
      if (!confirmBox(`'${t.title}'${eul(t.title)} 영구 삭제할까요?\n다시는 되살릴 수 없어요.`)) return;
      await api('/api/trash/delete', { id: t.id }); toast('영구 삭제했어요'); router(true);
    };
  });
  if ($('#tr-empty')) $('#tr-empty').onclick = async () => {
    if (!confirmBox(`휴지통의 ${d.items.length}개 항목을 모두 영구 삭제할까요?\n다시는 되살릴 수 없어요.`)) return;
    await api('/api/trash/empty', {}); toast('휴지통을 비웠어요'); router(true);
  };
}

// ───────────────────────── 검색 (⌘K) ─────────────────────────

const searchState = { timer: null, seq: 0, hits: [], sel: 0, returnFocus: null };
function openSearch() {
  searchState.returnFocus = document.activeElement;
  $('#search').classList.remove('hidden');
  const q = $('#search-q'); q.focus(); q.select();
  if (!q.value) renderSearch(null);
}
function closeSearch() {
  $('#search').classList.add('hidden');
  if (searchState.returnFocus && document.body.contains(searchState.returnFocus)) { try { searchState.returnFocus.focus(); } catch (e) { /* */ } }
}
function hl(text, q) {
  const t = String(text || ''); if (!q) return esc(t);
  const i = t.toLowerCase().indexOf(q.toLowerCase());
  return i < 0 ? esc(t) : esc(t.slice(0, i)) + '<mark>' + esc(t.slice(i, i + q.length)) + '</mark>' + esc(t.slice(i + q.length));
}
function renderSearch(d) {
  const box = $('#search-results');
  if (!d) {
    box.innerHTML = `<div class="none">학생 이름·별칭, 관찰기록 내용, 녹음 제목·받아쓴 글을 모든 학기에서 찾아요.<br><span class="small">↑↓로 고르고 Enter로 열어요</span></div>`;
    searchState.hits = []; return;
  }
  const q = d.q, hits = [];
  const term = r => r.year ? `${r.year}-${r.semester}학기` : '';
  const groups = [
    ['학급', d.classes, c => ({ href: '#/class/' + c.id, ico: '🏫', t: hl(c.label, q), s: `${term(c)} · 학생 ${c.students}명` })],
    ['학생', d.students, x => ({ href: '#/student/' + x.id, ico: '🧑‍🎓', t: `${x.number ?? ''}${x.number != null ? '번 ' : ''}${hl(x.name, q)}`, s: `${esc(x.label)} · ${term(x)} · 기록 ${x.notes}건${x.aliases ? ' · 별칭 ' + hl(x.aliases, q) : ''}` })],
    ['관찰기록', d.notes, n => ({ href: '#/student/' + n.student_id, ico: '📝', t: `${esc(n.name)} <span class="small muted">${esc(n.label)} · ${esc(n.date || '')}</span>`, s: hl(n.snippet, q) })],
    ['녹음', d.recordings, r => ({ href: '#/recording/' + r.id, ico: '🎙', t: hl(r.title || '녹음', q), s: `${esc(fmtDate(r.recorded_at))} · ${esc(r.label)}${r.snippet ? ' · ' + hl(r.snippet, q) : ''}` })],
  ];
  let h = '';
  groups.forEach(([name, list, fn]) => {
    if (!list.length) return;
    h += `<h4>${name} ${list.length}</h4>`;
    list.forEach(item => { const x = fn(item); h += `<a class="hit" role="option" id="hit-${hits.length}" href="${x.href}" data-i="${hits.length}"><span class="ico" aria-hidden="true">${x.ico}</span><span><div class="t">${x.t}</div><div class="s">${x.s}</div></span></a>`; hits.push(x.href); });
  });
  box.innerHTML = h || `<div class="none">‘${esc(q)}’에 맞는 결과가 없어요</div>`;
  searchState.hits = hits; searchState.sel = 0; markSel();
  $$('.hit', box).forEach(a => {
    a.onclick = () => closeSearch();
    a.onmouseenter = () => { searchState.sel = +a.dataset.i; markSel(); };
  });
}
function markSel() {
  $$('#search-results .hit').forEach(a => {
    const on = +a.dataset.i === searchState.sel;
    a.classList.toggle('sel', on); a.setAttribute('aria-selected', String(on));
  });
  const cur = $(`#hit-${searchState.sel}`);
  $('#search-q').setAttribute('aria-activedescendant', cur ? cur.id : '');
  if (cur) cur.setAttribute('aria-selected', 'true');
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}
$('#search-q').addEventListener('input', e => {
  clearTimeout(searchState.timer);
  const q = e.target.value.trim();
  if (!q) { renderSearch(null); return; }
  searchState.timer = setTimeout(async () => {
    const seq = ++searchState.seq;
    const d = await api('/api/search?q=' + encodeURIComponent(q), undefined, { silent: true }).catch(() => null);
    if (d && seq === searchState.seq) renderSearch(d);
  }, 180);
});
$('#search-q').addEventListener('keydown', e => {
  const n = searchState.hits.length;
  if (e.key === 'ArrowDown' && n) { e.preventDefault(); searchState.sel = (searchState.sel + 1) % n; markSel(); }
  else if (e.key === 'ArrowUp' && n) { e.preventDefault(); searchState.sel = (searchState.sel - 1 + n) % n; markSel(); }
  else if (e.key === 'Enter' && n) { e.preventDefault(); const href = searchState.hits[searchState.sel]; closeSearch(); location.hash = href; }
});
$('#search').addEventListener('mousedown', e => { if (e.target.id === 'search') closeSearch(); });
$('#search-open').onclick = openSearch;
if (!IS_MAC) { $('#search-kbd').textContent = 'Ctrl K'; $('#search-open').title = '검색 열기 (Ctrl+K)'; }
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    if ($('#search').classList.contains('hidden')) openSearch(); else closeSearch();
  }
});

function editStudentModal(s, onSaved) {
  modal(`<h2>${s.id ? '학생 정보 수정' : '학생 추가'}</h2>
    <div class="row"><label class="field shrink" style="width:90px"><span>번호</span><input id="st-no" type="number" value="${s.number ?? ''}"></label>
      <label class="field"><span>이름</span><input id="st-name" value="${esc(s.name || '')}"></label></div>
    <label class="field" style="margin-top:10px"><span>별칭 (쉼표로 구분)</span><input id="st-al" value="${esc(s.aliases || '')}" placeholder="예: 민수, 김민서, 민쑤"></label>
    <p class="help">음성 인식이 이름을 다르게 적는 경우(예: '김민수'→'김민서')를 적어두면 자동 배정됩니다.</p>
    <label class="field" style="margin-top:10px"><span>교사 메모 (세특 생성 시 참고)</span><textarea id="st-memo" rows="3" placeholder="예: 진로 희망 - 환경공학">${esc(s.memo || '')}</textarea></label>
    <div class="modal-actions">${s.id ? '<button class="danger" id="st-del" style="margin-right:auto">학생 지우기</button>' : ''}<button id="st-cancel">취소</button><button class="primary" id="st-save">저장</button></div>`, box => {
    $('#st-name', box).focus();
    $('#st-cancel', box).onclick = closeModal;
    $('#st-save', box).onclick = async () => {
      await api('/api/students/save', { id: s.id, class_id: s.class_id, number: $('#st-no', box).value, name: $('#st-name', box).value,
        aliases: $('#st-al', box).value, memo: $('#st-memo', box).value });
      closeModal(); toast('저장했습니다'); onSaved && onSaved();
    };
    if ($('#st-del', box)) $('#st-del', box).onclick = async () => {
      if (!confirmBox(`${s.name} 학생을 관찰기록·초안과 함께 휴지통으로 옮길까요?\n30일 안에 되살릴 수 있어요.`)) return;
      const res = await api('/api/students/delete', { id: s.id }); closeModal();
      const back = '#/class/' + s.class_id;
      if (location.hash.startsWith('#/student/')) { clearDirty($('#d-text')); location.hash = back; } else onSaved && onSaved();
      trashedToast(s.name + ' 학생', res);
    };
  });
}

// ───────────────────────── 학생 상세 ─────────────────────────

async function viewStudent(id, areaParam) {
  const d = await api('/api/students/' + id);
  const draftSettings = await api('/api/settings');
  const paidDraft = draftSettings.active_draft === 'gemini';
  const s = d.student, c = d.class, areas = d.areas;
  const area = areas.find(a => a.id === areaParam) || areas[0];
  const limit = area.limit, multi = areas.length > 1;
  const idx = d.siblings.findIndex(x => x.id === s.id);
  const prev = d.siblings[idx - 1], next = d.siblings[idx + 1];
  const drafts = d.drafts.filter(x => (x.area || 'subject') === area.id);
  const current = drafts[0]; // 검토 화면은 최신 버전, 내보내기는 기존 확정본을 유지
  const olderFinal = drafts.find(x => x.status === '확정' && x.id !== current?.id);
  const approved = drafts.find(v => v.status === '확정');
  let sourceDraft = current;
  const notesInArea = d.notes.filter(n => n.area_eff === area.id);
  const sib = x => `#/student/${x.id}${multi ? '/' + area.id : ''}`;
  view.innerHTML = `
    <div class="page-head"><div><a href="#/class/${c.id}" class="back-btn" aria-label="${esc(c.label)} 화면으로 돌아가기"><span aria-hidden="true">←</span> ${esc(c.label)}</a>
      <h1>${s.number ?? ''}${c.kind === '동아리' ? ' ' : '번 '}${esc(s.name)}</h1><div class="muted small">${s.aliases ? '별칭: ' + esc(s.aliases) + ' · ' : ''}${s.memo ? '메모: ' + esc(s.memo) : ''}</div></div>
      <div class="actions">
        ${prev ? `<a class="btn" href="${sib(prev)}">← ${esc(prev.name)}</a>` : ''}
        ${next ? `<a class="btn" href="${sib(next)}">${esc(next.name)} →</a>` : ''}
        <button id="st-edit">학생 정보</button></div></div>
    ${multi ? `<div class="tabs">${areas.map(a => `<button class="${a.id === area.id ? 'on' : ''}" data-area="${a.id}">${esc(a.name)} <span class="muted small">${d.notes.filter(n => n.area_eff === a.id).length}</span></button>`).join('')}</div>` : ''}
    <div class="split">
      <div class="card">
        <div class="section-title"><h2>${multi ? esc(area.name) + ' ' : ''}관찰기록 ${notesInArea.length}건</h2><span><button class="sm" id="n-copy" title="관찰기록을 확인하고 복사">관찰기록 복사</button> <button class="sm" id="n-add">+ 직접 추가</button></span></div>
        ${notesInArea.length ? '' : `<p class="muted">이 영역의 기록이 없습니다. 녹음을 올리거나 직접 추가하세요.${multi ? ' 다른 영역 기록은 수정 → 기재 영역에서 옮길 수 있습니다.' : ''}</p>`}
        ${notesInArea.map(n => `<div class="note ${n.use_in_draft ? '' : 'off'}" data-note="${n.id}">
          <div class="meta">${esc(n.date || '')} ${kindBadge(n.kind)} <span class="badge">${esc(n.category || '기타')}</span>
            ${n.recording_id ? `<a href="#/recording/${n.recording_id}" class="small">${n.has_audio ? '🎙 ' : ''}${esc(n.rec_title || '원본')}</a>` : '<span class="small">직접 입력</span>'}
            <span class="tools"><label class="check small" title="초안 생성에 사용"><input type="checkbox" class="n-use" ${n.use_in_draft ? 'checked' : ''}>초안에 사용</label>
            <button class="sm n-edit">수정</button><button class="sm danger n-del" aria-label="삭제 · 이 관찰기록을 휴지통으로">삭제</button></span></div>
          <div class="content">${esc(n.content)}</div>
          ${n.evidence ? `<div class="evidence">${esc(n.evidence)}</div>` : ''}</div>`).join('')}
      </div>
      <div class="stack">
        <div class="card">
          <div class="section-title"><h2>${esc(area.full)}</h2><span id="d-state" class="badge" aria-live="polite"></span></div>
          <label class="field"><span>이번 초안에서 강조할 점 (선택)</span><input id="d-extra" placeholder="예: 탐구 보고서의 문제해결 과정, 진로(환경공학) 연계"></label>
          <div class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap"><button class="primary shrink${paidDraft ? '' : ' hidden'}" id="d-gen" ${notesInArea.length ? '' : 'disabled'}>✨ 플러스로 초안 만들기</button>
            <button class="shrink hidden" id="d-deep" ${notesInArea.length ? '' : 'disabled'} title="쓰담 플러스: 더 깊게 쓰는 AI로 한 번 더">💜 정성 초안</button>
            <button class="shrink" id="d-ext" ${notesInArea.length ? '' : 'disabled'} title="프롬프트를 복사해서 ChatGPT·Gemini 앱에서 쓰고, 답을 붙여넣어 저장">📋 ChatGPT·Gemini로 쓰기</button><span id="d-deep-left" class="small muted"></span></div>
          ${olderFinal ? '<p class="info-box">최신 초안을 검토하고 있어요. 기존 확정본은 버전 기록에 남아 있으며, 이 내용을 확정하기 전까지 내보내기에 사용돼요.</p>' : ''}
          <textarea id="d-text" aria-label="학생별 초안 편집" rows="12" style="margin-top:12px" placeholder="ChatGPT·Gemini에서 만든 세특 초안을 여기에 붙여넣으세요. 직접 작성·수정한 뒤 아래 저장 버튼을 누르세요.">${esc(current ? current.content : '')}</textarea>
          <div class="row" style="margin-top:6px;align-items:center"><span class="counter shrink" id="d-count" style="white-space:nowrap"></span><span></span>
            <span class="small muted" id="d-rate"></span>
            <button class="shrink sm" id="d-short" title="문장을 고치지 않고 통째로 덜어내 분량을 맞춰요. AI를 쓰지 않아요.">문장 덜어 줄이기</button><button class="shrink sm" id="d-copy">현재 초안 복사</button>
            ${approved ? '<button class="shrink sm" id="d-copy-final">확정본 복사</button>' : ''}</div>
          <div id="d-warn"></div>
          <details style="margin-top:12px"><summary>초안의 관찰 근거 확인</summary>
            <p class="small muted">생성 당시 입력한 기록입니다. 초안에서 문장을 선택하면 비슷한 표현이 있는 기록을 먼저 보여 줍니다. 일치 후보가 사실을 증명하는 것은 아니므로 원문과 비교해 주세요.</p>
            <button class="sm" id="d-review">고친 글도 관찰 근거와 점검</button><span class="small muted"> 컴퓨터 안에서 확인 · AI 횟수 사용 없음</span>
            <div id="d-sources"></div>
          </details>
          <div class="row" style="margin-top:12px"><span></span><button class="shrink" id="d-save">새 버전으로 저장</button><button class="shrink primary" id="d-final">확정</button></div>
        </div>
        ${drafts.length ? `<div class="card"><h3>버전 기록 ${drafts.length}개</h3>
          ${drafts.map(v => `<div class="version" data-ver="${v.id}"><div class="section-title" style="margin:0"><span>${esc(fmtDate(v.created_at))} · ${v.bytes}B ${v.status === '확정' ? '<span class="badge green">확정</span>' : ''}</span>
            <button class="link v-del" aria-label="삭제 · 이 버전을 휴지통으로">삭제</button></div><div class="preview">${esc(v.content)}</div></div>`).join('')}</div>` : ''}
      </div>
    </div>`;
  const reload = () => router(true);
  $$('[data-area]').forEach(b => b.onclick = () => { location.hash = `#/student/${s.id}/${b.dataset.area}`; });
  const text = $('#d-text');
  const isCurrentEditor = () => text.isConnected && $('#d-text') === text;
  const renderSources = () => {
    let sources = [];
    try { sources = JSON.parse(sourceDraft?.sources || '[]'); } catch (_) {}
    if (!Array.isArray(sources)) sources = [];
    const selected = text.value.slice(text.selectionStart, text.selectionEnd).trim();
    const terms = [...new Set(selected.match(/[가-힣A-Za-z0-9]{2,}/g) || [])];
    const sourceRecording = n => { const live = notesInArea.find(x => n.uid ? x.uid === n.uid : x.id === n.id && x.content === n.content); return live?.recording_id; };
    const ranked = sources.map(n => ({ n, score: terms.filter(w => String(n.content || '').includes(w)).length }))
      .sort((a, b) => b.score - a.score);
    $('#d-sources').innerHTML = !ranked.length ? '<p class="small muted">이 버전에는 생성 당시 근거가 저장되지 않았습니다. 왼쪽의 현재 관찰기록과 직접 비교해 주세요.</p>' :
      (selected ? `<p class="small">선택한 문장: ${esc(selected)}${ranked[0].score ? '' : ' · 같은 표현을 찾지 못했어요. 원문을 직접 확인해 주세요.'}</p>` : '') +
      ranked.map(({n, score}) => `<div class="note"><div class="meta">${esc(n.date || '')}${selected && score ? ' · 비교 후보' : ''}</div><div class="content">${esc(n.content || '')}</div>${n.evidence ? `<div class="evidence">${esc(n.evidence)}</div>` : ''}${sourceRecording(n) ? `<a href="#/recording/${Number(sourceRecording(n))}" class="small">녹음 원본 보기</a>` : ''}</div>`).join('');
  };
  text.addEventListener('select', renderSources);
  text.addEventListener('input', renderSources);
  renderSources();
  let checkedReview = null;
  const update = () => {
    if (!isCurrentEditor()) return;
    const changed = text.value !== (sourceDraft?.content || '');
    const isApproved = !changed && sourceDraft?.status === '확정';
    const badge = $('#d-state');
    badge.textContent = changed ? '편집 중 · 미확정' : sourceDraft?.status || '작성 전';
    badge.className = 'badge ' + (isApproved ? 'green' : changed ? 'amber' : 'blue');
    $('#d-copy').textContent = changed ? '편집 중인 글 복사' : '현재 초안 복사';
    $('#d-copy').hidden = isApproved;
    $('#d-copy').disabled = !text.value.trim();
    const b = neisBytes(text.value);
    $('#d-count').className = 'counter' + (b > limit ? ' over' : '');
    $('#d-count').textContent = `${b.toLocaleString()} / ${limit.toLocaleString()} 바이트 · ${text.value.length}자`;
    const found = FORBIDDEN.filter(w => text.value.toLowerCase().includes(w.toLowerCase()));
    const nameHit = text.value.includes(s.name);
    let warn = '';
    if (found.length) warn += `<div class="warn">기재 금지 가능성이 있는 표현: <b>${found.map(esc).join(', ')}</b> — 학생부 기재요령을 확인하세요.</div>`;
    if (nameHit) warn += `<div class="warn">본문에 학생 이름이 들어 있습니다. 학생부에는 이름을 쓰지 않습니다.</div>`;
    // 저장된 초안 그대로일 때만: 관찰기록에 견줘 확인할 거리
    const rv = (checkedReview && checkedReview.id === sourceDraft?.id && checkedReview.text === text.value ? checkedReview.review : null) ||
      (sourceDraft && text.value.trim() === (sourceDraft.content || '').trim() && sourceDraft.review) || {};
    if ((rv.missing || []).length) warn += `<div class="warn">관찰기록의 이 내용이 초안에 빠졌을 수 있어요: <b>${rv.missing.map(esc).join(' / ')}</b></div>`;
    if ((rv.added || []).length) warn += `<div class="warn">관찰기록에 없는 변화 표현일 수 있어요: <b>${rv.added.map(esc).join(', ')}</b> — 근거를 확인하세요.</div>`;
    if ((rv.strong_claims || []).length) warn += `<div class="warn">관찰 근거를 다시 확인할 빈도·평가 표현 · <b>${rv.strong_claims.map(esc).join(', ')}</b></div>`;
    if ((rv.negative || []).length) warn += `<div class="warn">관찰기록에 없는 부정 표현일 수 있어요: <b>${rv.negative.map(esc).join(' / ')}</b> — 근거를 확인하세요.</div>`;
    if ((rv.uncovered || []).length) warn += `<div class="warn">초안에 들어가지 않은 것으로 보이는 기록: <b>${rv.uncovered.map(esc).join(' / ')}</b></div>`;
    if (b > limit) warn += `<div class="warn">${(b - limit).toLocaleString()}바이트 초과 — '문장 덜어 줄이기'를 누르거나 직접 다듬으세요.</div>`;
    $('#d-warn').innerHTML = warn;
  };
  text.addEventListener('input', update); update();
  $('#d-review').onclick = async () => {
    const button = $('#d-review'), input = text.value, id = sourceDraft?.id;
    button.disabled = true;
    try {
      const r = await api('/api/drafts/review', { student_id: s.id, area: area.id, source_draft_id: id, content: input });
      if (!isCurrentEditor()) return;
      if (text.value !== input || sourceDraft?.id !== id) return toast('글이 바뀌었어요. 다시 점검해 주세요.');
      checkedReview = { id, text: input, review: r.review }; update();
      toast(!r.hasSources ? '생성 당시 근거가 없어요. 관찰기록과 직접 비교해 주세요.' :
        Object.values(r.review).some(v => v.length) ? '위의 확인할 표현과 관찰 근거를 비교해 주세요.' : '자동 점검에서 확인할 표현을 찾지 못했어요. 사실 여부는 원문과 직접 확인해 주세요.');
    } finally { button.disabled = false; }
  };
  $('#st-edit').onclick = () => editStudentModal(s, reload);
  $('#n-add').onclick = () => editNoteModal({ date: today(), kind: '수업', category: '', content: '', use_in_draft: 1, student_id: s.id, area: multi ? area.id : '' }, reload, s.id, areas);
  $('#n-copy').onclick = async () => {
    const t = await api(`/api/students/${s.id}/notes_text?area=${area.id}`);
    modal(`<h2>복사할 관찰기록 확인</h2>
      <p class="info-box">외부 앱에 붙여넣을 때는 이름·연락처처럼 개인을 알아볼 수 있는 정보를 지워 주세요. 저장된 원문은 바뀌지 않아요.</p>
      <textarea id="note-copy-text" aria-label="복사할 관찰기록" rows="12" style="width:100%">${esc(t.text)}</textarea>
      <div class="modal-actions"><button id="note-copy-cancel">취소</button><button class="primary" id="note-copy-confirm">확인하고 복사</button></div>`, box => {
      $('#note-copy-cancel', box).onclick = closeModal;
      $('#note-copy-confirm', box).onclick = () => copyText($('#note-copy-text', box).value);
    });
  };
  $$('[data-note]').forEach(el => {
    const n = d.notes.find(x => x.id === +el.dataset.note);
    $('.n-edit', el).onclick = () => editNoteModal(n, reload, s.id, areas);
    $('.n-del', el).onclick = async () => { const res = await api('/api/notes/delete', { id: n.id }); trashedToast('관찰기록', res); reload(); };
    $('.n-use', el).onchange = async e => { await api('/api/notes/save', { ...n, use_in_draft: e.target.checked }); reload(); };
  });
  // 새 초안을 받아 오면 편집기 글이 바뀐다 — 저장하지 않은 수정이 있으면 먼저 묻는다
  const okToReplace = () => !(text.value.trim() && text.dataset.dirty)
    || confirmBox('저장하지 않은 수정 내용이 있습니다. 새 초안을 만들까요? (지금 내용은 사라집니다)');
  $('#d-gen').onclick = () => {
    if (!okToReplace()) return;
    clearDirty(text);
    runAI('draft', { student_id: s.id, extra: $('#d-extra').value, area: area.id }, `${area.name} ${s.name}`, reload);
  };
  // 밖에서 만든 초안을 붙여 넣으면 편집기 글이 새 초안으로 바뀐다 — 고치던 글이 있으면 창을 열기 전에 묻는다
  $('#d-ext').onclick = () => {
    if (!okToReplace()) return;
    runAI('draft', { student_id: s.id, extra: $('#d-extra').value, area: area.id }, `${area.name} ${s.name}`, r => { clearDirty(text); reload(r); }, { manual: true });
  };
  // 쓰담 플러스를 쓰는 중이면: 정성 초안 버튼 + 남은 횟수
  plusDeep().then(p => {
    if (!p || !$('#d-deep') || !p.deepCap) return;   // 정성 초안이 없는 이용권이면 버튼을 보이지 않는다
    const left = Math.max(0, p.deepCap - p.deepUsed);
    $('#d-deep').classList.remove('hidden');
    $('#d-deep-left').textContent = p.deepCap >= 1e8 ? '정성 초안 무제한' : `정성 초안 ${left}회 남음`;
    if (!left) $('#d-deep').disabled = true;
    $('#d-deep').onclick = () => {
      if (!okToReplace()) return;
      clearDirty(text);
      runAI('draft', { student_id: s.id, extra: $('#d-extra').value, area: area.id, deep: true }, `정성 초안 ${area.name} ${s.name}`, reload);
    };
  });
  $('#d-short').onclick = () => {
    if (!text.value.trim()) return toast('줄일 내용이 없습니다', true);
    clearDirty(text);
    runAI('shorten', { student_id: s.id, text: text.value, area: area.id, source_draft_id: sourceDraft?.id }, `${area.name} ${s.name}`, reload);
  };
  $('#d-copy').onclick = () => copyText(text.value);
  if (approved) $('#d-copy-final').onclick = () => copyText(approved.content);
  // A vote belongs to the version actually being reviewed, not the newest one.
  const renderRating = () => {
    if (!isCurrentEditor()) return;
    const draft = sourceDraft, box = $('#d-rate');
    box.innerHTML = !draft?.ai_text ? '' : draft.rating_available === false ? '지금은 평가를 남길 수 없어요.' : draft.rated ? '평가를 남긴 초안이에요 ✓' :
      '이 버전의 AI 초안 어땠나요? <button class="shrink sm ghost" data-rate="1" title="좋아요">👍</button><button class="shrink sm ghost" data-rate="0" title="아쉬워요">👎</button>';
    const send = async (up, reason = '') => {
      await api('/api/drafts/rate', { id: draft.id, up, reason });
      draft.rated = true;
      if (isCurrentEditor()) { renderRating(); toast('평가를 남겼습니다. 고맙습니다.'); }
    };
    $$('[data-rate]', box).forEach(button => button.onclick = async () => {
      if (button.dataset.rate === '1') { button.disabled = true; try { await send(true); } finally { button.disabled = false; } return; }
      modal(`<h2>어떤 점이 아쉬웠나요?</h2><p>이 초안에서 고치고 싶은 점을 하나 골라 주세요.</p>
        <label class="field"><span>이유</span><select id="draft-reason"><option value="unsupported">기록에 없는 내용이 들어감</option><option value="missing">중요한 관찰 내용이 빠짐</option><option value="wording">표현이 부자연스럽거나 반복됨</option><option value="length">분량이 맞지 않음</option><option value="other">그 밖의 이유</option></select></label>
        <p class="small muted">학생 기록과 초안 내용은 보내지 않습니다. 선택한 이유와 횟수만 사용 통계에 포함하며, 설정에서 사용 정보 보내기를 끌 수 있습니다.</p>
        <div class="modal-actions"><button id="draft-rate-cancel">취소</button><button class="primary" id="draft-rate-send">평가 남기기</button></div>`, () => {
          $('#draft-rate-cancel').onclick = closeModal;
          $('#draft-rate-send').onclick = async () => { const submit = $('#draft-rate-send'); submit.disabled = true;
            try {
              await send(false, $('#draft-reason').value);
              if (submit.isConnected && $('#draft-rate-send') === submit) closeModal();
            } finally { submit.disabled = false; } };
        });
    });
  };
  renderRating();
  $('#d-save').onclick = async () => {
    await api('/api/drafts/save', { student_id: s.id, content: text.value, status: '초안', area: area.id, source_draft_id: sourceDraft?.id });
    clearDirty(text); toast('저장했습니다'); reload();
  };
  $('#d-final').onclick = async () => {
    const same = sourceDraft && sourceDraft.content === text.value.trim();
    await api('/api/drafts/save', { student_id: s.id, content: text.value, status: '확정', id: same ? sourceDraft.id : null, as_new: !same, area: area.id, source_draft_id: sourceDraft?.id });
    clearDirty(text); toast('확정했습니다'); reload();
  };
  $$('[data-ver]').forEach(el => {
    const v = drafts.find(x => x.id === +el.dataset.ver);
    el.onclick = e => {
      if (e.target.classList.contains('v-del')) return;
      if (text.dataset.dirty && text.value.trim() && text.value !== v.content
        && !confirmBox('저장하지 않은 수정 내용이 있어요. 이 버전을 불러올까요? (지금 내용은 사라져요)')) return;
      sourceDraft = v; checkedReview = null; text.value = v.content; text.dataset.dirty = '1'; renderSources(); renderRating(); update(); toast('이 버전을 편집기에 불러왔습니다');
    };
    $('.v-del', el).onclick = async () => { const res = await api('/api/drafts/delete', { id: v.id }); trashedToast('초안 버전', res); reload(); };
  });
}

const FORBIDDEN = ['토익', 'TOEIC', '토플', 'TOEFL', '텝스', 'TEPS', 'HSK', 'JLPT', 'IELTS', '교외', '올림피아드', '경시대회', '공모전',
  '수상', '입상', '논문', '학회', '특허', '출판', '저서', '해외', '어학연수', '유학', '부모', '아버지', '어머니', '학원', '과외', '인강'];

// ───────────────────────── 세특 초안 (학급) ─────────────────────────

async function viewDrafts(classId, areaParam) {
  if (!classId) {
    const list = termClasses();
    if (list.length) { location.replace('#/drafts/' + list[0].id); return; }
    view.innerHTML = `<div class="empty card">${MASCOT}<h2>${termLabel(state.term)} 학급이 없어요</h2><p>학급을 만들거나 지난 학기 명단을 가져오세요.</p><a class="btn primary" href="#/classes">학급 만들기 →</a></div>`;
    return;
  }
  const [d, settings] = await Promise.all([api('/api/classes/' + classId + (areaParam ? '?area=' + areaParam : '')), api('/api/settings')]);
  const c = d.class, limit = d.byte_limit, areas = d.areas, area = areas.find(a => a.id === d.area);
  const withNotes = d.students.filter(s => s.area_notes).length;
  const missing = d.students.filter(s => s.area_notes && !s.draft_status).length;
  const draftState = s => termReviewState({...s, limit: s.byte_target || limit});
  const overLimit = s => s.draft_bytes > (s.byte_target || limit);
  const done = d.students.filter(s => draftState(s) === 'done').length;
  const printable = d.students.filter(s => s.draft_status === '확정').length;
  const pending = d.students.filter(s => s.has_newer_draft).length;
  const isApi = settings.active_draft === 'gemini';   // 반 전체를 AI로 바로 만들 수 있음
  const ctxPreview = [d.context.topic, d.context.competencies, d.context.philosophy].filter(x => (x || '').trim()).join(' · ');
  view.innerHTML = `
    <div class="page-head"><div><h1>초안 작성</h1><div class="muted">학급 전체의 초안을 만들고 구글시트·엑셀로 내보내요.</div></div>
      <div class="actions"><a class="btn" href="#/term-review">학기 마감 점검</a><select id="dc" style="width:auto" aria-label="학급 고르기">${classOptions(classId)}</select></div></div>
    ${areas.length > 1 ? `<div class="tabs">${areas.map(a => `<button class="${a.id === area.id ? 'on' : ''}" data-area="${a.id}">${esc(a.name)}</button>`).join('')}</div>` : ''}
    <div class="card">
      <div class="section-title"><h2>${esc(c.label)} · ${esc(area.full)} <span class="muted small">마감 완료 ${done}/${d.students.length}</span></h2></div>
      <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:14px">
        <label class="small">마감 점검 <select id="draft-filter" style="width:auto">
          <option value="all">전체 ${d.students.length}명</option>
          <option value="missing">초안 없음 ${d.students.filter(x => draftState(x) === 'missing').length}명</option>
          <option value="review">검토할 초안 ${d.students.filter(x => draftState(x) === 'review').length}명</option>
          <option value="over">바이트 초과 ${d.students.filter(overLimit).length}명</option>
          <option value="done">마감 완료 ${done}명</option>
          <option value="no-notes">관찰기록 없음 ${d.students.filter(x => !x.area_notes).length}명</option>
        </select></label><span id="draft-filter-count" class="small muted" aria-live="polite"></span>
      </div>
      <p class="small">확정해서 내보낼 수 있는 학생 <b>${printable}명</b>${pending ? ` · 확정한 뒤에 초안을 새로 쓴 학생 <b>${pending}명</b> (다시 확정하기 전까지는 먼저 확정한 글이 나가요)` : ''}</p>
      <!-- 버튼은 할 일별로 세 묶음: 만들기 · 외부 AI · 내보내기 -->
      <div class="act-groups">
        ${isApi ? `<div class="act-group"><span class="act-label">만들기</span>
          <button class="primary" id="g-missing" ${missing ? '' : 'disabled'}>✨ 초안 없는 학생 (${missing})</button>
          <button id="g-all" ${withNotes ? '' : 'disabled'}>기록 있는 학생 전체 (${withNotes})</button></div>` : ''}
        <div class="act-group"><span class="act-label">ChatGPT · Gemini</span>
          <button class="${isApi ? '' : 'primary'}" id="g-prompt" ${withNotes ? '' : 'disabled'} title="ChatGPT·Gemini 앱에 붙여넣을 반 전체 프롬프트">📋 반 전체 프롬프트 복사 (${missing || withNotes}명)</button>
          <button id="g-paste">📥 외부에서 만든 초안 붙여넣기</button></div>
        <div class="act-group"><span class="act-label">내보내기</span>
          <button id="x-copy">표 복사</button><button id="x-csv">CSV</button><button id="x-xlsx">엑셀</button>
          <button id="x-sheet">구글시트 반영</button></div>
      </div>
      <p class="help">${isApi ? '<b>✨</b>는 플러스 클라우드 AI로 만들어요. 더 다듬고 싶으면 ' : ''}<b>📋 반 전체 프롬프트 복사</b> → ChatGPT·Gemini 앱에 붙여넣기 → 나온 답을 통째로 <b>📥 외부에서 만든 초안 붙여넣기</b>에 넣으면 학생마다 초안이 한꺼번에 들어가요.</p>
      <details class="lesson-ctx" id="lesson-ctx" ${ctxPreview ? '' : 'open'}>
        <summary class="ctx-toggle"><span class="ctx-title">📚 수업 정보</span>
          <span class="ctx-preview">${ctxPreview ? esc(ctxPreview.length > 70 ? ctxPreview.slice(0, 70) + '…' : ctxPreview) : '단원·기르는 역량·수업 철학을 적어 두면 초안이 수업에 맞게 나와요'}</span>
          <span class="ctx-chev"><span class="when-closed">펼치기 ▾</span><span class="when-open">접기 ▴</span></span></summary>
        <div class="ctx-grid">
          <label class="field"><span>수업 내용 (단원·활동)</span><textarea id="ctx-topic" rows="2" placeholder="예: 전기와 자기 — 직렬·병렬 회로 실험, 모둠 발표">${esc(d.context.topic)}</textarea></label>
          <label class="field"><span>이 수업에서 기르는 역량</span><textarea id="ctx-comp" rows="2" placeholder="예: 협력적 의사소통, 자료 해석, 자기 주도적 탐구">${esc(d.context.competencies)}</textarea></label>
          <label class="field"><span>교사의 수업 철학</span><textarea id="ctx-phil" rows="2" placeholder="예: 잘하는 학생보다 끝까지 도전하는 학생을 기록하고 싶다">${esc(d.context.philosophy)}</textarea></label>
        </div>
        <div class="row" style="justify-content:flex-end;gap:8px"><span class="muted small" id="ctx-saved"></span><button class="primary sm" id="ctx-save" style="width:auto;flex:none;padding:8px 22px">저장</button></div>
      </details>
      <div class="table-wrap" style="margin-top:8px"><table>
        <thead><tr><th style="width:60px">${c.kind === '동아리' ? '학번' : '번호'}</th><th style="width:90px">이름</th><th class="right" style="width:60px">기록</th><th>초안</th><th class="right" style="width:110px" title="학생마다 초안 분량을 정할 수 있어요. 비우면 기본 ${limit.toLocaleString()}바이트">목표 바이트</th><th class="right" style="width:90px">바이트</th><th style="width:70px">상태</th></tr></thead>
        <tbody>${d.students.map(s => `<tr class="clickable" data-draft-state="${draftState(s)}" data-draft-over="${overLimit(s)}" data-draft-notes="${!!s.area_notes}" data-href="#/student/${s.id}${areas.length > 1 ? '/' + area.id : ''}">
          <td class="num">${s.number ?? ''}</td><td><b>${esc(s.name)}</b></td>
          <td class="num">${s.area_notes ? s.area_notes : '<span class="badge red">0</span>'}</td>
          <td class="small">${s.draft ? esc(s.draft.length > 140 ? s.draft.slice(0, 140) + '…' : s.draft) : '<span class="muted">-</span>'}</td>
          <td class="right"><input class="target-in" type="number" min="100" max="6000" step="50" data-sid="${s.id}" value="${s.byte_target || ''}" placeholder="${limit}" aria-label="${esc(s.name)} 목표 바이트"></td>
          <td class="num ${s.draft_bytes > (s.byte_target || limit) ? 'counter over' : ''}">${s.draft_bytes ? s.draft_bytes.toLocaleString() : ''}</td>
          <td>${s.draft_status ? `<span class="badge ${s.draft_status === '확정' ? 'green' : 'blue'}">${s.draft_status}</span>${s.has_newer_draft ? '<span class="badge amber">새 초안 검토</span>' : ''}` : ''}</td></tr>`).join('')}
        </tbody></table></div>
      <p class="help">한도 ${limit.toLocaleString()}바이트 (설정 → 선생님에서 영역별로 바꿀 수 있어요). 구글시트를 연결해 두면 자동으로 반영돼요.<br>표 복사·CSV·엑셀은 확정한 글만 내보낼 수 있어요. «검토용 전체»와 구글시트에는 확정한 글이 없으면 최신 초안이 들어가요.</p>
    </div>`;
  bindRowLinks();
  $('#draft-filter').onchange = () => {
    const filter = $('#draft-filter').value;
    let count = 0;
    $$('[data-draft-state]').forEach(row => {
      const show = filter === 'all' || (filter === 'over' ? row.dataset.draftOver === 'true' : filter === 'no-notes' ? row.dataset.draftNotes === 'false' : row.dataset.draftState === filter);
      row.hidden = !show;
      if (show) count++;
    });
    $('#draft-filter-count').textContent = count ? `${count}명 표시` : '이 조건에 해당하는 학생이 없습니다';
  };
  $('#ctx-save').onclick = async () => {
    await api('/api/classes/context', { class_id: c.id, area: area.id, topic: $('#ctx-topic').value, competencies: $('#ctx-comp').value, philosophy: $('#ctx-phil').value });
    const pv = [$('#ctx-topic').value, $('#ctx-comp').value, $('#ctx-phil').value].filter(x => x.trim()).join(' · ');
    $('.ctx-preview').textContent = pv ? (pv.length > 70 ? pv.slice(0, 70) + '…' : pv) : '단원·기르는 역량·수업 철학을 적어 두면 초안이 수업에 맞게 나와요';
    ['#ctx-topic', '#ctx-comp', '#ctx-phil'].forEach(q => clearDirty($(q)));
    $('#ctx-saved').textContent = '저장했어요 ✓ 다음 초안부터 반영돼요';
    toast('수업 정보를 저장했어요 ✓ 위 "📚 수업 정보"를 누르면 언제든 다시 열어요');
    setTimeout(() => { $('#lesson-ctx').open = false; }, 900);
  };
  $$('.target-in').forEach(inp => {
    inp.onclick = e => e.stopPropagation();
    inp.onchange = async () => {
      const r = await api('/api/students/target', { student_id: +inp.dataset.sid, area: area.id, bytes: inp.value });
      toast(r.bytes ? `목표 ${(+r.bytes).toLocaleString()}바이트로 정했어요` : '기본 분량으로 되돌렸어요');
    };
  });
  $$('[data-area]').forEach(b => b.onclick = () => { location.hash = `#/drafts/${c.id}/${b.dataset.area}`; });
  $('#dc').onchange = e => { location.hash = '#/drafts/' + e.target.value; };
  const batch = async onlyMissing => {
    const body = {class_id: c.id, only_missing: onlyMissing, area: area.id};
    const r = await api('/api/drafts/batch', body);
    if (r.reviews) showAIReview(r.reviews, reviews => api('/api/drafts/batch', {...body, reviews}, {silent:true}), '학생별 초안을 만들고 있어요');
  };
  if ($('#g-missing')) $('#g-missing').onclick = () => batch(true);
  if ($('#g-all')) $('#g-all').onclick = () => batch(false);
  if ($('#g-prompt')) $('#g-prompt').onclick = async () => {
    const r = await api('/api/drafts/batch_prompt', {class_id: c.id, area: area.id, only_missing: missing > 0});
    modal(`<h2>반 전체 요청문 확인</h2>
      <p class="info-box">외부 AI에 붙여넣기 전에 이름·연락처처럼 학생을 알아볼 수 있는 정보를 지워 주세요. 구분하기 위해 학생 번호는 유지할 수 있어요. 쓰담이 직접 전송하지 않아요.</p>
      <textarea id="batch-copy-text" aria-label="복사할 반 전체 요청문" rows="12" style="width:100%">${esc(r.prompt)}</textarea>
      <div class="modal-actions"><button id="batch-copy-cancel">취소</button><button class="primary" id="batch-copy-confirm">확인하고 복사</button></div>`, box => {
      $('#batch-copy-cancel', box).onclick = closeModal;
      $('#batch-copy-confirm', box).onclick = () => copyText($('#batch-copy-text', box).value);
    });
  };
  $('#g-paste').onclick = () => externalDraftReview(c.id, area.id);
  $('#x-copy').onclick = () => chooseExport(c.id, '표 복사', async confirmed => {
    const t = await api(`/api/export/table?class_id=${c.id}&confirmed_only=${confirmed ? 1 : 0}`);
    await copyText(t.tsv);
  });
  $('#x-xlsx').onclick = () => exportXlsx(c.id);
  $('#x-csv').onclick = () => chooseExport(c.id, 'CSV', async confirmed => {
    const r = await api('/api/export/csv', {class_id:c.id,confirmed_only:confirmed});
    toast(`다운로드 폴더에 저장했습니다: ${r.name}`);
  });
  $('#x-sheet').onclick = async () => {
    if (!settings.sheets_url) { toast('설정에서 구글시트 연결을 먼저 해주세요', true); location.hash = '#/settings/google'; return; }
    const r = await api('/api/export/sheets', {});
    toast(`구글시트에 반영했습니다 (시트 ${r.sheets}개)`);
  };
}

function externalDraftReview(classId, area) {
  modal(`<h2>외부 AI 초안 비교·저장</h2><p>학생 번호별로 붙여넣은 뒤 내용을 확인해요. 기존 버전과 확정본은 남겨 두고 새 초안으로 저장해요.</p>
    <textarea id="bp-text" rows="10" aria-label="밖에서 만든 초안 붙여넣기" placeholder="[1번] 내용&#10;[2번] 내용"></textarea>
    <button id="bp-preview">학생별로 비교하기</button><div id="bp-preview-list"></div>
    <div class="modal-actions"><button id="bp-x">닫기</button><button id="bp-save" class="primary" disabled>선택한 초안 저장</button></div>`, box => {
    let items = [];
    $('#bp-x', box).onclick = closeModal;
    $('#bp-text', box).oninput = () => { items = []; $('#bp-save', box).disabled = true; $('#bp-preview-list', box).textContent = '내용이 바뀌었어요. 다시 비교해 주세요.'; };
    $('#bp-preview', box).onclick = async () => {
      const source = $('#bp-text', box).value;
      const r = await api('/api/drafts/batch_preview', {class_id: classId, area, text: source});
      if ($('#bp-text', box).value !== source) return;
      items = r.items;
      $('#bp-preview-list', box).innerHTML = r.issues.map(x => `<p class="warn">${esc(x)}</p>`).join('') + items.map((it, i) => `<section class="card" data-bp="${i}">
        <label class="check"><input type="checkbox" checked> ${it.number}번 ${esc(it.name)}</label>
        <details><summary>이전 내용 비교</summary><div style="white-space:pre-wrap">${esc(it.previous || '저장된 초안 없음')}</div></details>
        <textarea rows="5">${esc(it.content)}</textarea><p class="counter"></p></section>`).join('');
      $$('[data-bp]', box).forEach(el => {
        const it = items[+el.dataset.bp], input = $('textarea', el);
        const count = () => { const n = neisBytes(input.value); $('.counter', el).textContent = `${input.value.length}자 · ${n} / ${it.limit}바이트${n > it.limit ? ' · 분량 초과' : ''}`; };
        input.oninput = count; count();
      });
      $('#bp-save', box).disabled = false;
    };
    $('#bp-save', box).onclick = async () => {
      const selected = $$('[data-bp]', box).filter(el => $('input', el).checked).map(el => ({...items[+el.dataset.bp], content: $('textarea', el).value}));
      if (!selected.length) return toast('저장할 학생을 골라 주세요', true);
      $('#bp-save', box).disabled = true;
      try { const r = await api('/api/drafts/batch_reviewed_save', {class_id: classId, area, items: selected}); closeModal(); toast(`${r.saved}명 새 버전을 저장했어요. 기존 버전은 그대로예요.`); router(true); }
      finally { if ($('#bp-save', box)) $('#bp-save', box).disabled = false; }
    };
  });
}

function termReviewState(s) {
  if (s.draft_bytes > s.limit) return 'over';
  if (s.draft_status === '확정' && !s.has_newer_draft) return 'done';
  if (s.draft) return 'review';
  return s.area_notes ? 'missing' : 'no-notes';
}
async function viewTermReview() {
  const {items} = await api(`/api/term_review?year=${state.term.year}&semester=${state.term.semester}`);
  const labels = {'no-notes':'기록 없음', missing:'초안 없음', review:'검토 필요', over:'분량 초과', done:'완료'};
  view.innerHTML = `<div class="page-head"><div><h1>학기 마감 점검</h1><p>${termLabel(state.term)} · 학생의 기재 영역별로 점검해요.</p></div></div>
    <div class="card"><label>상태 <select id="tr-filter"><option value="all">전체 ${items.length}건</option>${Object.entries(labels).map(([k,v]) => `<option value="${k}">${v} ${items.filter(s => termReviewState(s) === k).length}건</option>`).join('')}</select></label>
    <p class="help">완료는 확정된 버전이 있고 이후 새 초안이 없는 상태예요. 기록의 충분함과 내용의 정확성은 직접 확인해 주세요.</p>
    <div class="table-wrap"><table><thead><tr><th>학급·영역</th><th>학생</th><th>기록</th><th>상태</th><th></th></tr></thead><tbody>${items.map(s => `<tr data-review-state="${termReviewState(s)}"><td>${esc(s.class_label)} · ${esc(s.area_name)}</td><td>${s.number ?? ''} ${esc(s.name)}</td><td>${s.area_notes}건</td><td>${labels[termReviewState(s)]}</td><td><a href="#/student/${s.id}/${s.area}">검토하기</a></td></tr>`).join('')}</tbody></table></div><p id="tr-empty" hidden>해당하는 항목이 없어요.</p></div>`;
  $('#tr-filter').onchange = () => { let n=0; $$('[data-review-state]').forEach(el => { el.hidden = $('#tr-filter').value !== 'all' && el.dataset.reviewState !== $('#tr-filter').value; if (!el.hidden) n++; }); $('#tr-empty').hidden = n > 0; };
}

// ───────────────────────── 설정 ─────────────────────────

function aiGuidance(st, plus) {
  if (plus.offline) return '플러스 서버에 연결되지 않았어요. 저장된 기록·초안은 계속 보고 수정할 수 있어요. 새 플러스 AI 초안은 인터넷 연결 후 다시 요청해 주세요. ChatGPT·Gemini 같은 외부 AI도 인터넷이 필요해요.';
  return st.draft === 'gemini'
    ? '기록 정리는 기기 안에서, 세특 초안은 플러스 클라우드 AI로 만들어요. 이름을 가리지만 관찰 내용은 외부 AI로 전송돼요. 초안은 기록과 대조해 확인해 주세요.'
    : '무료: 프롬프트 복사 → ChatGPT·Gemini에서 작성 → 결과 붙여넣기 → 저장·수정. 직접 붙여넣은 내용은 해당 서비스로 전달돼요. 앱 안에서 바로 만드는 초안은 플러스 전용이에요.';
}

async function viewSettings(section) {
  const s = await api('/api/settings');
  state.settings = s;
  view.innerHTML = `
    <div class="page-head"><div><h1>설정</h1><div class="muted">기록 원본은 이 컴퓨터의 <a href="#" id="open-data">data 폴더</a>에 저장돼요. 외부 AI·구글시트·클라우드 백업을 사용하면 해당 서비스에도 내용이 전송돼요.</div></div></div>
    <details class="card" id="device-offline-guide" style="margin-bottom:18px">
      <summary><b>지원 기기 · 인터넷 없이 쓰기</b><span class="small muted" style="display:block;margin-top:5px">기록은 이 컴퓨터에 저장돼요. 새 플러스 AI 초안·기기 간 연결·클라우드 업로드에는 인터넷이 필요해요.</span></summary>
      <div class="small" style="margin-top:16px">
        <h3>내 기기에서 쓸 수 있나요?</h3>
        <p>컴퓨터는 <b>Windows 10·11 64비트(x64)</b>와 <b>macOS 12 이상</b>을 대상으로 해요. Windows ARM·32비트, Linux·Chromebook은 현재 정식 지원 대상이 아니에요. 학교의 설치·보안 정책에 따라 설치나 연결이 제한될 수 있어요.</p>
        <p>맥의 로컬 받아쓰기는 <b>M1 이상</b>, 학생별 기기 내 AI 정리는 <b>macOS 26 이상과 Apple Intelligence 준비</b>가 필요해요. Windows는 이름 기준으로 정리해요. Intel 맥은 받아쓴 글을 가져오거나 별도 Gemini API 설정으로 온라인 받아쓰기를 사용할 수 있어요.</p>
        <p><b>아이폰·아이패드는 iOS·iPadOS 16 이상, 안드로이드폰은 Android 8 이상</b>에서 녹음·메모와 컴퓨터 연결을 사용해요. 현재 플러스 AI 초안은 <b>컴퓨터 쓰담</b>에서 만들어요. 휴대폰에서 구매한 이용권도 컴퓨터에서 같은 계정으로 로그인해 사용해요.</p>
        <h3>인터넷이 없어도 할 수 있어요</h3>
        <p>이 컴퓨터에 저장된 학급·학생·관찰기록과 초안을 보고 수정하고, 녹음을 재생하거나 엑셀로 내보내고 로컬·USB 백업을 만들 수 있어요. 이름 기준 학생별 정리도 가능해요.</p>
        <p>지원 컴퓨터에서 <b>Whisper 모델과 필요한 도구를 미리 설치</b>했다면 받아쓰기도 기기 안에서 해요. 처음 모델을 받을 때는 인터넷이 필요해요. 클라우드에만 있는 녹음·백업은 미리 이 컴퓨터에 내려받아 주세요.</p>
        <h3>이럴 때는 인터넷이 필요해요</h3>
        <p>새 플러스 AI 초안·다시 쓰기, Gemini 받아쓰기, 로그인·구매 확인·복원, 모델 다운로드·업데이트에 필요해요. 마지막 로그인·이용권 상태가 보여도 새 AI 요청은 서버에 연결되어야 해요.</p>
        <p><b>QR 연동은 인터넷을 거쳐요.</b> 같은 Wi-Fi일 필요는 없지만 양쪽 기기에 인터넷이 필요하고, 컴퓨터에서 쓰담이 실행 중이어야 해요. 인터넷이 끊겨도 이 컴퓨터에 이미 저장된 기록은 유지돼요.</p>
        <h3>로그인 · 동기화 · 백업은 역할이 달라요</h3>
        <p><b>로그인</b>은 계정과 이용권을 확인해요. 같은 계정으로 로그인만 해서는 기록이 다른 기기에 자동으로 옮겨지지 않아요. <b>동기화</b>는 QR 등으로 따로 연결한 기기 사이에 기록을 맞추는 기능이에요. 컴퓨터끼리 자동 맞추기는 플러스 기능이에요.</p>
        <p><b>백업</b>은 나중에 복원할 사본을 보관해요. iCloud·OneDrive 폴더의 ‘저장 완료’는 이 컴퓨터의 폴더에 사본을 만든 상태이고, 인터넷을 통한 업로드는 해당 클라우드 앱이 해요. 원격 업로드 완료는 클라우드 앱에서 확인해 주세요. Google Drive·Sheets 연결도 인터넷이 필요해요.</p>
        <p>자동 폴더 백업은 <b>쓰담 실행 중</b>에 확인해요. 녹음 원본은 별도로 백업을 켜야 함께 보관되며, 기록 ZIP만 복원하면 음성 파일까지 돌아오지는 않아요.</p>
        <p class="muted" style="margin-bottom:0">이 안내는 인터넷 없이도 볼 수 있어요. <a href="https://apps.seoriarts.com/sseudam-guide#devices" target="_blank" rel="noopener">기기별 자세한 조건 ↗</a> · <a href="https://apps.seoriarts.com/sseudam-guide#offline-online" target="_blank" rel="noopener">저장·연결·백업 상세 안내 ↗</a>는 인터넷 연결이 필요해요.</p>
      </div>
    </details>
    <div class="tabs settings-tabs" role="tablist" aria-label="설정 종류">
      <button role="tab" data-stab="me" aria-controls="settings-grid">👩‍🏫 선생님</button>
      <button role="tab" data-stab="ai" aria-controls="settings-grid">🧠 AI</button>
      <button role="tab" data-stab="phone" aria-controls="settings-grid">📱 휴대폰</button>
      <button role="tab" data-stab="data" aria-controls="settings-grid">💾 백업·업데이트</button></div>
    <div class="grid grid-2" id="settings-grid">
      <div class="card" data-pane="me" style="grid-column:1 / -1">
        <h2>👩‍🏫 선생님</h2>
        <p class="help" style="margin-top:-4px">이름은 대시보드 인사와 휴대폰 앱에 나와요. 나머지는 모두 선택이에요.</p>
        ${profileFields(s, '')}
      </div>
      <div class="card" data-pane="data" id="help-card" style="grid-column:1 / -1;order:4">
        <div class="section-title"><h2>📮 도움 · 소식 받기</h2></div>
        <p class="help" style="margin-top:-4px">문제가 생겼을 때 도와드리고 업데이트를 맞춰 드리려고, 하루 한 번 <b>컴퓨터 사양과 쓰담 사용 정보</b>를 보내요. <b>여기에는 학생 이름 · 기록 · 녹음이 들어가지 않아요.</b> <a href="${PRIVACY_URL}" target="_blank">개인정보 처리방침</a></p>
        <label class="check"><input type="checkbox" id="telemetry" ${s.telemetry !== '0' ? 'checked' : ''}> 사용 정보 보내기 (이름 없이 설치 번호로 · 컴퓨터 사양 · 버전 · 고른 AI · 학급·학생·기록 개수 · 초안 통계)</label>
        <p class="help" style="margin-top:8px">이름 · 학교 · 연락처 같은 선생님 정보는 <b>선생님</b> 탭에서 적고 동의한 경우에만 함께 보내요.</p>
        <div style="margin-top:8px"><button class="sm ghost" id="tm-preview">보내는 내용 그대로 보기</button></div>
        <pre id="tm-out" class="small hidden" style="white-space:pre-wrap;background:var(--bg-2, var(--panel));padding:10px;border-radius:10px;margin-top:8px"></pre>
      </div>
      <div class="card" data-pane="data" id="fb-card" style="grid-column:1 / -1;order:3">
        <div class="section-title"><h2>💬 아이디어 · 오류 보내기</h2></div>
        <p class="help" style="margin-top:-4px">쓰면서 불편한 점, 있으면 좋겠는 기능, 오류를 알려 주세요. 개발자에게 바로 가고, 적은 이메일로 답장드려요.</p>
        <div class="seg-pick" role="radiogroup" aria-label="종류">
          <label class="check shrink"><input type="radio" name="fb_kind" value="idea" checked> 아이디어 제안</label>
          <label class="check shrink"><input type="radio" name="fb_kind" value="bug"> 오류 보고</label>
          <label class="check shrink"><input type="radio" name="fb_kind" value="other"> 기타</label></div>
        <label class="field" style="margin-top:8px"><span>내용</span><textarea id="fb-msg" rows="4" placeholder="예: 반 전체 초안을 한 번에 엑셀로 받고 싶어요 / 녹음을 넣었는데 '분리중'에서 멈춰요"></textarea></label>
        <div class="row" style="margin-top:8px"><label class="field"><span>답장 받을 이메일</span><input id="fb-email" type="email" value="${esc(s.contact_email || s.plus_email || '')}" placeholder="이메일 주소"></label></div>
        <label class="check" style="margin-top:6px"><input type="checkbox" id="fb-diag" checked> 진단 정보 함께 보내기 (컴퓨터 사양 · 설정 · 최근 오류, <b>학생 이름은 가려서</b>) <button class="sm ghost" id="fb-preview" type="button">미리 보기</button></label>
        <pre id="fb-out" class="small hidden" style="white-space:pre-wrap;background:var(--bg-2, var(--panel));padding:10px;border-radius:10px;margin-top:8px;max-height:240px;overflow:auto"></pre>
        <div class="row" style="margin-top:10px"><button class="primary shrink" id="fb-send" type="button">보내기</button><span id="fb-r" class="small"></span></div>
      </div>
      <div class="card" data-pane="data" id="trash-card" style="order:9">
        <h2>🗑 휴지통</h2>
        <p class="muted small" style="margin-top:-4px">지운 학급·학생·녹음·관찰기록·초안은 30일 동안 휴지통에 있어요. 실수로 지워도 되살릴 수 있어요.</p>
        <a class="btn" href="#/trash">휴지통 열기</a>
      </div>
      <div class="card" data-pane="me" style="grid-column:1 / -1">
        <h2>✍️ 작성 기준</h2>
        <p class="help" style="margin-top:-4px">학교급과 기본 과목은 위 <b>선생님</b> 칸의 것을 써요.</p>
        <h3 style="margin-top:14px">영역별 NEIS 바이트 한도</h3>
        <div class="table-wrap"><table><tbody>${s.areas.map(a => `<tr><td>${esc(a.full)}</td>
          <td style="width:120px"><input type="number" class="area-limit" data-area="${a.id}" aria-label="${esc(a.full)} 바이트 한도" value="${a.limit}" style="padding:4px 8px"></td>
          <td class="small muted" style="width:90px">≈ ${Math.round(a.limit / 3)}자</td></tr>`).join('')}</tbody></table></div>
        <p class="help">한글 3바이트, 영문·숫자·공백 1바이트, 줄바꿈 2바이트. 기재요령은 학년도·학교급마다 다를 수 있으니 우리 학교 기준에 맞게 고치세요.</p>
        <label class="field" style="margin-top:12px"><span>추가 작성 지침</span>
          <textarea id="draft_guidance" rows="4" placeholder="예: 성취기준과 연결해서 쓰기, 마지막 문장은 성장 가능성으로 마무리">${esc(s.draft_guidance)}</textarea></label>
        <label class="field" style="margin-top:12px"><span>미흡한 관찰 (늦게 낸 과제, 틀린 문항, 하지 않은 활동)</span>
          <select id="weak_notes"><option value="keep" ${s.weak_notes === 'omit' ? '' : 'selected'}>초안에 그대로 적기</option><option value="omit" ${s.weak_notes === 'omit' ? 'selected' : ''}>초안에서 빼기</option></select></label>
        <p class="help">어느 쪽이든 기록에 없는 내용을 만들거나 잘한 것처럼 바꿔 쓰지 않아요. 틀렸다가 고친 과정은 그대로 적어요.</p>
        <label class="field" style="margin-top:12px"><span>내 문체 예시 (예전에 쓴 세특 2~3개 붙여넣기)</span>
          <textarea id="style_examples" rows="6" placeholder="AI가 이 문체를 따라 씁니다. 학생 이름은 지우고 넣으세요.">${esc(s.style_examples)}</textarea></label>
      </div>
      <div class="card" id="import" data-pane="phone" style="grid-column:1 / -1;order:2">
        <div class="section-title"><h2>📥 녹음 가져오기</h2>
          <label class="check"><input type="checkbox" id="auto_process" ${s.auto_process === '1' ? 'checked' : ''}> 들어오면 자동으로 처리 (받아쓰기 → 학생별로 나누기까지)</label></div>
        <p class="help" style="margin-top:-4px">한 수업에 여러 학생을 한 번에 녹음해도 됩니다. 파일을 학생별로 나누거나 이름을 붙일 필요가 없습니다 — 이름이 언급된 곳을 기준으로 자동으로 나눕니다. 학급은 아래 <b>시간표</b>로 녹음 시각에 맞춰 자동 지정됩니다.</p>
        <div id="src-box"><p class="muted">불러오는 중…</p></div>
      </div>
      <div class="card" data-pane="phone" id="timetable-card" style="grid-column:1 / -1;order:3">
        <div class="section-title"><h2>🗓 시간표 (녹음 시각 → 학급 자동 지정)</h2><span class="muted small">수업 시간 중이나 끝난 뒤 15분 안의 녹음·메모는 그 시간 학급으로 들어갑니다</span></div>
        <div class="split" style="grid-template-columns: 180px 1fr">
          <label class="field"><span>교시 시간 (한 줄에 하나)</span><textarea id="period_times" rows="9" style="font-variant-numeric:tabular-nums">${esc(s.period_times)}</textarea></label>
          <div id="tt-box" style="overflow:auto"></div>
        </div>
      </div>
      <div class="card" style="grid-column:1 / -1;order:2" id="stt" data-pane="ai">
        <div class="section-title"><h2>받아쓰기(음성 → 글자) 엔진</h2><span id="stt-active" class="small"></span></div>
        <div class="row" style="gap:18px;align-items:center">
          <label class="check shrink"><input type="radio" name="stt_engine" value="whisper" ${s.stt_engine !== 'gemini' ? 'checked' : ''}> <b>이 컴퓨터에서 (Whisper)</b> — 지원 기기에서 사용 · 무료</label>
          <label class="check shrink"><input type="radio" name="stt_engine" value="gemini" ${s.stt_engine === 'gemini' ? 'checked' : ''}> Gemini — 녹음을 구글로 보내서 받아쓰기</label>
        </div>
        <p class="help"><b>Whisper</b>는 오픈AI가 공개한 음성 인식 모델을 이 컴퓨터에서 직접 돌립니다. 모델을 받은 뒤에는 API 키 없이 <b>녹음을 이 컴퓨터에서 처리</b>합니다. 모델 다운로드에는 인터넷이 필요해요. 별도로 켠 클라우드 동기화·백업은 해당 서비스로 전송됩니다.</p>
        <div id="wh-box" style="margin-top:10px"><p class="muted">확인 중…</p></div>
      </div>
      <div class="card" style="grid-column:1 / -1;order:1" id="ai-card" data-pane="ai">
        <div class="section-title"><h2>🧠 AI</h2><span id="ai-now" class="small"></span></div>
        <p class="help" style="margin-top:-4px">현재 쓰는 방식과 준비 상태를 먼저 확인하세요. 바꾸려면 <b>기록 정리 · 플러스 설정</b>을 펼치세요. 방식 버튼을 누르면 바로 적용돼요. 받아쓰기 방식은 아래에서 따로 설정해요.</p>
        <div id="ai-guidance" class="info-box" role="status" aria-live="polite">현재 설정을 확인하고 있어요…</div>
        <details id="ai-methods" style="margin-top:12px"><summary>기록 정리 · 플러스 설정</summary><div class="ai-tiles" id="ai-tiles"></div></details>
        <div id="ai-detail" class="ai-detail"></div>
      </div>
      <div class="card" style="grid-column:1 / -1;order:2" id="google" data-pane="data">
        <div class="section-title"><h2>구글시트 자동 반영 · 구글 드라이브 백업</h2><span id="g-status" class="small"></span></div>
        <p class="help" style="margin-top:-4px">한 번 연결해 두면 <b>기록이 바뀔 때마다 5분 안에 구글시트에 자동 반영</b>되고, <b>하루 한 번 전체 기록이 구글 드라이브에 백업</b>됩니다. 직접 파일을 올리거나 덮어쓸 일이 없습니다. (시트는 보기용 사본 — 수정은 쓰담에서)</p>
        <div class="split">
          <div class="info-box"><b>연결 방법 (5분, 한 번만)</b><ol>
            <li><a href="https://sheets.new" target="_blank">sheets.new</a> 로 새 구글시트 만들기 (이름 예: 쓰담)</li>
            <li>시트 메뉴 <b>확장 프로그램 › Apps Script</b> → 원래 있던 내용 지우기</li>
            <li><button class="sm primary" id="copy-gs">스크립트 복사</button> → 붙여넣기 → 저장(${IS_MAC ? '⌘S' : 'Ctrl+S'})</li>
            <li><b>배포 › 새 배포</b> → 톱니바퀴 <b>웹 앱</b> → 실행: <b>나</b> · 액세스: <b>모든 사용자</b> → 배포</li>
            <li>권한 검토 → 내 계정 → (경고가 뜨면 <b>고급 → 이동</b>) → <b>허용</b></li>
            <li>나온 <b>웹 앱 URL</b>을 오른쪽에 붙여넣고 <b>연결 확인</b></li></ol>
            <p class="small muted" style="margin:6px 0 0">'스크립트 복사'에는 이 컴퓨터 전용 보안 토큰이 들어 있어서, 주소를 알아도 다른 사람은 기록에 접근할 수 없습니다.</p></div>
          <div>
            <label class="field"><span>웹 앱 URL</span><input id="sheets_url" value="${esc(s.sheets_url)}" placeholder="https://script.google.com/macros/s/…/exec"></label>
            <div class="row" style="margin-top:8px"><button class="shrink" id="g-test">연결 확인</button><span id="g-test-r" class="small"></span></div>
            <label class="check" style="margin-top:12px"><input type="checkbox" id="sheets_auto" ${s.sheets_auto === '1' ? 'checked' : ''}> 구글시트에 자동 반영 (바뀐 내용이 있을 때 5분마다)</label><br>
            <label class="check" style="margin-top:6px"><input type="checkbox" id="drive_backup" ${s.drive_backup === '1' ? 'checked' : ''}> 하루 한 번 구글 드라이브에 전체 백업 (최근 30개 보관)</label>
            <div class="row" style="margin-top:12px"><button class="shrink" id="g-sync">지금 시트에 반영</button><button class="shrink" id="g-backup">지금 드라이브 백업</button></div>
            <p class="help" id="g-last"></p>
          </div>
        </div>
      </div>
      <div class="card" style="grid-column:1 / -1;order:0" id="qr-link" data-pane="phone">
        <div class="section-title"><h2>📱 휴대폰 연결 — QR 한 번</h2><span id="rl-state" class="small"></span></div>
        <p class="help" style="margin-top:-4px">지원되는 아이폰·안드로이드와 맥·윈도우를 연결해요. 휴대폰 쓰담 앱 → <b>연결</b> 탭에서 아래 QR을 찍으세요. <b>양쪽 인터넷과 실행 중인 컴퓨터 쓰담</b>이 필요해요. 같은 Wi-Fi일 필요는 없어요. 연결한 기기 사이에 녹음 · 한 줄 메모 · 학생 기록이 오가요.</p>
        <div class="combo" id="combo">
          <div class="combo-tabs">${[['ios-mac', '아이폰 → 맥'], ['ios-win', '아이폰 → 윈도우'], ['and-mac', '안드로이드 → 맥'], ['and-win', '안드로이드 → 윈도우']]
            .map(([k, n]) => `<button type="button" data-combo="${k}" class="${k === (s.platform === 'win' ? 'ios-win' : 'ios-mac') ? 'on' : ''}">${n}</button>`).join('')}</div>
          <div class="combo-body small" id="combo-body"></div>
        </div>
        <div class="split">
          <div style="text-align:center"><div id="rl-qr" class="muted small">불러오는 중…</div></div>
          <div>
            <div class="info-box small"><b>🔒 안전하게</b><br>녹음과 기록은 이 컴퓨터와 연결한 폰만 아는 열쇠로 <b>암호화</b>돼서 건너가요. 중간 서버는 내용을 볼 수 없고, 받자마자 지워져요.</div>
            <div id="rl-devs" class="small" style="margin-top:10px"></div>
            <div class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap"><button class="sm" id="rl-poll">지금 받기</button><button class="sm ghost" id="rl-new">새 QR 만들기</button><button class="sm ghost danger" id="rl-off">연결 끊기</button></div>
            <p class="small muted" style="margin:8px 0 0">아이폰과 맥이 같은 Apple ID면 QR 없이도 iCloud로 이어져요. 둘 다 써도 괜찮아요.</p>
          </div>
        </div>
        <div class="info-box" id="pc-sync" style="margin-top:14px"><b>💜 다른 컴퓨터와 자동 맞추기</b> <span class="small muted">— 쓰담 플러스</span>
          <div class="small muted" style="margin-top:4px">집 맥과 학교 윈도우처럼 컴퓨터 두 대 이상에서 학급·학생·관찰 기록·초안이 저절로 같아져요. 휴대폰 녹음은 먼저 켜진 컴퓨터가 받고, 정리된 기록은 다른 컴퓨터에도 가요. 모두 암호화돼서 건너가요.</div>
          <div id="pc-sync-body" style="margin-top:8px"></div>
        </div>
      </div>
      <div class="card" style="grid-column:1 / -1;order:1" id="phone" data-pane="phone">
        <details><summary><b>다른 방법: 구글 드라이브를 거쳐 보내기</b> <span class="small muted">— 학교 인터넷이 QR 연결을 막을 때만 쓰세요. 위 QR로 이어졌다면 필요 없어요.</span></summary>
        <div class="section-title" style="margin-top:10px"><span></span><label class="check"><input type="checkbox" id="drive_inbox" ${s.drive_inbox === '1' ? 'checked' : ''}> 구글 드라이브로 온 휴대폰 녹음 가져오기</label></div>
        <div class="split">
          <div class="info-box"><b>아이폰</b> — App Store에서 <b>쓰담</b> 설치 → 녹음하면 <b>iCloud로 자동 연동</b> (같은 Apple ID면 설정 없음)${s.platform === 'win' ? '<br><span class="small muted">윈도우 PC는 iCloud for Windows가 설치돼 있어야 합니다. 없으면 아래 구글 연결을 쓰세요.</span>' : ''}
            <br><br><b>안드로이드(갤럭시) · 아이폰 공통</b> — Play 스토어/App Store에서 <b>쓰담</b> 설치 → 앱의 <b>컴퓨터 연결</b> → 오른쪽 QR 찍기 → 녹음이 <b>내 구글 드라이브</b>를 거쳐 이 컴퓨터로 자동 전송
            <p class="small muted" style="margin:6px 0 0">QR에는 '녹음 올리기'만 가능한 전용 열쇠가 들어 있습니다. 휴대폰을 잃어버려도 기록을 볼 수는 없습니다. <b>💾 백업·업데이트 → 구글 연결</b>이 먼저 되어 있어야 해요.</p></div>
          <div style="text-align:center"><div id="qr-box" class="muted small">불러오는 중…</div>
            <button class="sm" id="phone-scan" style="margin-top:8px">휴대폰 녹음 지금 가져오기</button></div>
        </div></details>
        <div class="source" id="ts-box" style="margin-top:14px"></div>
      </div>
      <div class="card" style="grid-column:1 / -1;order:1" id="backup-card" data-pane="data">
        <div class="section-title"><h2>백업 · 복원 · 엑셀</h2>
          <span style="display:flex;gap:6px;flex-wrap:wrap"><button id="backup">지금 백업 (이 컴퓨터)</button><button id="xlsx-all" class="primary">전체 엑셀로 저장</button></span></div>
        <p class="help" style="margin-top:-4px">이 컴퓨터에는 매일 기록이 자동 백업(30일)됩니다. 클라우드 백업을 켜 두면 컴퓨터 밖에도 기록 사본을 보관할 수 있습니다. 녹음 원본은 아래 ‘녹음 원본도 이 클라우드 폴더에 자동 백업’을 따로 켜야 함께 보관됩니다.</p>
        <p class="help">백업은 이 컴퓨터와, 선생님이 켠 경우 본인의 클라우드 폴더 · 구글 드라이브에만 저장됩니다. 쓰담 서버에는 백업되지 않으니, 컴퓨터 고장에 대비하려면 아래의 클라우드 폴더 백업이나 구글 드라이브 백업을 켜 두세요. 컴퓨터 밖으로 나가는 백업에는 쓰담 플러스 로그인 · 휴대폰 연결 · AI 키가 들어가지 않아, 새 컴퓨터에서 복원한 뒤에는 다시 연결해야 합니다.</p>
        <div class="source" id="cf-box" style="margin-top:10px"></div>
        <div class="split" style="margin-top:8px">
          <div><h3>복원할 백업 고르기</h3><div id="bk-list" class="small"><p class="muted">불러오는 중…</p></div></div>
          <div><h3>파일로 복원</h3><p class="help">받아 둔 백업 파일(.zip 또는 .db)을 고르세요. 복원 전에 지금 상태를 자동 백업합니다.</p>
            <input type="file" id="restore-file" aria-label="복원할 백업 파일" accept=".zip,.db"></div>
        </div>
      </div>
      <div class="card" data-pane="data" style="grid-column:1 / -1;order:3" id="update-card">
        <div class="section-title"><h2>✨ 프로그램 업데이트</h2>
          <label class="switch"><input type="checkbox" id="auto_update" ${s.auto_update !== '0' ? 'checked' : ''}> 자동으로 업데이트</label></div>
        <p class="muted small" style="margin-top:-4px">새 버전이 나오면 쉬는 틈에 알아서 바꿔요. 학생 기록은 그대로예요.</p>
        <p class="small" id="upd-info">현재 버전 확인 중…</p>
        <div class="row"><button class="shrink" id="upd-check">지금 확인</button>
          <label class="check"><input type="checkbox" id="update_check" ${s.update_check === '1' ? 'checked' : ''}> 새 버전이 있으면 화면 위에 알려 주기</label></div>
        <p class="help">자동 업데이트는 20분 동안 아무 조작이 없고, AI 작업·모델 내려받기가 없을 때만 해요. 바꾸기 직전에 기록을 자동 백업해요.</p>
      </div>
    </div>
    <div style="position:sticky;bottom:0;padding:14px 0;background:linear-gradient(transparent, var(--bg) 30%);display:flex;justify-content:flex-start">
      <span class="save-chip" id="save-chip">바꾸면 바로 저장돼요</span></div>`;
  bindProfile(document, '');
  $('#open-data').onclick = e => { e.preventDefault(); api('/api/open_data', {}); };
  const collect = () => ({
    area_limits: JSON.stringify(Object.fromEntries($$('.area-limit').map(i => [i.dataset.area, +i.value || 0]))),
    byte_limit: ($('.area-limit[data-area=subject]') || {}).value || s.byte_limit, ...readProfile(document, ''),
    draft_guidance: $('#draft_guidance').value, weak_notes: $('#weak_notes').value, style_examples: $('#style_examples').value,
    auto_process: $('#auto_process').checked ? '1' : '0',
    sheets_url: $('#sheets_url').value.trim(),
    sheets_auto: $('#sheets_auto').checked ? '1' : '0', drive_backup: $('#drive_backup').checked ? '1' : '0',
    stt_engine: ($('input[name=stt_engine]:checked') || {}).value || 'whisper',
    period_times: $('#period_times').value, timetable: JSON.stringify(timetable),
    update_check: $('#update_check').checked ? '1' : '0',
    drive_inbox: $('#drive_inbox').checked ? '1' : '0',
    auto_update: $('#auto_update').checked ? '1' : '0',
    telemetry: $('#telemetry').checked ? '1' : '0',
  });
  const save = async () => { await api('/api/settings', collect()); };
  // 자동 저장: 무엇이든 바꾸면 바로 저장하고, 바꾼 칸과 아래 표시가 초록으로 반짝
  const chip = $('#save-chip');
  const flashSaved = el => {
    chip.textContent = '✓ 저장됐어요'; chip.classList.add('on');
    clearTimeout(chip._t); chip._t = setTimeout(() => { chip.classList.remove('on'); chip.textContent = '바꾸면 바로 저장돼요'; }, 1800);
    const c = el && el.closest('.card'); if (c) { c.classList.remove('saved-flash'); void c.offsetWidth; c.classList.add('saved-flash'); }
  };
  let saveT = null, saveBody = null;
  const APPLY_ONLY = ['pc-code', 'vm-since', 'vm-kw', 'nt-folder'];   // 옆의 단추를 눌러야 적용되는 칸
  $('#settings-grid').addEventListener('change', e => {
    const el = e.target;
    if (!el.matches('input, select, textarea') || el.closest('#cf-box') || el.closest('#ai-ext') || el.closest('#ai-detail') || el.closest('#fb-card') || el.name === 'stt_engine' || el.id === 'restore-file' || el.id === 'key' || APPLY_ONLY.includes(el.id)) return;
    // 값은 바뀐 그 자리에서 떠 둔다 — 저장을 기다리는 0.25초 사이에 다른 메뉴로 넘어가도 빠지지 않게
    try { saveBody = collect(); } catch (err) { return; }
    clearDirty(el);
    clearTimeout(saveT);
    saveT = setTimeout(async () => {
      const body = saveBody; saveBody = null;
      if (!body) return;
      try { await api('/api/settings', body); } catch (err) { return; /* 알림은 api()가 띄운다 */ }
      if (chip.isConnected) { flashSaved(el); updateModeBadge(); }
    }, 250);
  });
  // ── 🧠 AI 카드: 하나 고르면 바로 바뀜 ──
  const gb = n => (n / 1e9).toFixed(1) + 'GB';
  const ENG_NAME = { plus: '쓰담 플러스로', apple: '기기 내 기록 정리로', manual: '이름 기준 기록 정리로' };
  let aiSt = null;
  const aiGen = ++AI_GEN;   // 설정 화면을 다시 열면 예전 화면의 갱신은 멈춤 (두 갱신이 번갈아 그려 깜빡이지 않게)
  const tileHtml = (id, icon, title, sub, status, on, disabled) => `
    <button class="ai-tile${on ? ' on' : ''}${disabled ? ' off' : ''}" data-choice="${id}" ${disabled ? 'aria-disabled="true"' : ''}>
      <span class="ai-tile-check">${on ? '✓ 사용 중' : ''}</span>
      <span class="ai-tile-icon">${icon}</span><b>${title}</b><span class="small muted">${sub}</span>
      <span class="ai-tile-status small">${status}</span></button>`;
  let plusSt = { loggedIn: false }, plusFresh = false, plusWait = null;
  const aiLoad = async (tick) => {
    if (aiGen !== AI_GEN || !document.body.contains($('#ai-tiles'))) return;
    try { aiSt = await api('/api/ai/state', undefined, { silent: true }); } catch (e) { $('#ai-detail').textContent = e.message; return; }
    if (aiGen !== AI_GEN) return;
    plusSt = aiSt.plus_enabled ? await api('/api/plus?refresh=' + (plusFresh ? '0' : '1'), undefined, { silent: true }).catch(() => ({ loggedIn: false })) : { loggedIn: false };
    plusFresh = true;
    if (aiGen !== AI_GEN) return;
    const st = aiSt, choice = st.choice;
    const plusOn = !!(plusSt.loggedIn && plusSt.sub && plusSt.sub.active);
    const ymd = d => d ? new Date(d).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' }) : '';
    $('#ai-tiles').innerHTML =
      (st.plus_enabled ? tileHtml('plus', '💜', '쓰담 플러스', '로그인으로 연결 · 텍스트는 외부 AI로 처리', plusOn ? `✓ ${esc(plusSt.sub.planName)} · ${ymd(plusSt.sub.endsAt)}까지` : '앱 스토어 구독 · 학교 이용권 연결', choice === 'plus', false) : '') +
      tileHtml('apple', '🍎', '기기 내 기록 정리', '학생별 나누기 · 지원 기기에서 사용', st.apple.text, st.active_seg === 'apple', st.apple.state !== 'ready') +
      tileHtml('manual', '✋', '이름 기준 기록 정리', 'AI 없이 학생 이름을 기준으로 나누기', '', st.active_seg === 'rules', false);
    $('#ai-now').textContent = `기록 정리: ${st.active_seg === 'apple' ? '기기 안 AI' : '이름 기준'} · 세특 초안: ${st.draft === 'gemini' ? '플러스 클라우드 AI' : '외부에서 작성 후 붙여넣기'}`;
    // 고른 것에 맞는 설명·설정
    // Preserve the user's expanded/collapsed choice during refreshes.
    $('#ai-guidance').textContent = aiGuidance(st, plusSt);
    let d = '';
    if (st.plus_enabled && (choice === 'plus' || showPlus)) {
      if (!plusSt.loggedIn) {
        d = `<div class="spec">💜 <b>쓰담 플러스 연결</b> — 휴대폰 쓰담 앱에서 구독하거나 학교 이용권을 받은 이메일로 로그인해 주세요. 이름 기준 기록 정리와 프롬프트 복사·결과 붙여넣기는 무료로 계속 쓸 수 있어요.
          <div class="small muted" style="margin-top:4px">학생 이름은 이 컴퓨터에서 '학생1'처럼 가린 뒤 보내요. 서리아트 서버는 내용을 저장하지 않아요.</div>
          ${plusSt.googleUrl ? `<div class="row" style="margin-top:10px"><a class="btn sm primary shrink" id="plus-google" href="${esc(plusSt.googleUrl)}" target="_blank">구글로 로그인 ↗</a><span class="small muted">브라우저에서 로그인하면 여기로 돌아와요 · 또는 아래 이메일 인증번호로</span></div>` : ''}
          <div class="row" style="margin-top:10px"><input id="plus-email" type="email" placeholder="이메일 주소" value="${esc(plusEmail)}" style="max-width:260px"><button class="sm primary shrink" id="plus-send">인증번호 받기</button></div>
          <div class="row${plusCodeSent ? '' : ' hidden'}" id="plus-code-row" style="margin-top:8px"><input id="plus-code" inputmode="numeric" placeholder="메일로 온 인증번호" style="max-width:180px"><button class="sm primary shrink" id="plus-login">로그인</button></div>
          <div id="plus-r" class="small" style="margin-top:6px">${plusSt.error ? esc(plusSt.error) : ''}</div>
          <div class="small muted" style="margin-top:6px">학교에서 학교 코드를 받았다면 <a href="https://apps.seoriarts.com/sseudam/school" target="_blank">학교 코드로 좌석 받기 ↗</a>를 먼저 한 뒤 같은 이메일로 로그인해 주세요.</div></div>`;
      } else if (plusOn) {
        const u = plusSt.sub;
        const school = u.plan === 'school';                 // 학교 계약으로 받은 이용권
        const renew = !u.autoRenew && u.plan !== 'staff' && !school;   // 자동 결제가 없으면 연장하기 (미리 사도 남은 기간 뒤에 이어 붙음)
        d = `<div class="spec">💜 <b>${esc(plusSt.email)}</b> · ${esc(u.planName)} · <b>${ymd(u.endsAt)}</b>까지 (<b${renew && (u.daysToEnd ?? u.daysLeft) <= 7 ? ' style="color:var(--amber)"' : ''}>${u.daysToEnd ?? u.daysLeft}일 남음</b>)${u.autoRenew ? ' · 자동 결제' : ''}
          <div class="small muted" style="margin-top:4px">AI 초안 ${(u.cap || 0) >= 1e8 ? '무제한' : Math.max(0, (u.cap || 0) - (u.used || 0)).toLocaleString() + '회 남음'}${(u.deepCap || 0) > 0 ? ' · 정성 초안 ' + ((u.deepCap || 0) >= 1e8 ? '무제한' : Math.max(0, (u.deepCap || 0) - (u.deepUsed || 0)) + '회 남음') : ''} · 등록된 컴퓨터 ${plusSt.devices.length}/${plusSt.deviceLimit}대 (${plusSt.devices.map(x => esc(x.device_name)).join(', ')})${plusSt.offline ? ' · 지금은 서버 확인이 안 돼서 마지막 상태를 보여요' : ''}</div>
          <div class="small muted" style="margin-top:4px">${school ? '학교에서 받은 이용권이에요. 이용권에 대한 문의는 학교 담당 선생님께 해 주세요.' : '새 구독과 구매 복원은 구매한 스토어의 쓰담 앱에서 진행해요. 같은 이메일로 로그인해 주세요.'}</div>
          <div class="row" style="margin-top:8px">${choice !== 'plus' ? '<button class="sm primary shrink" id="plus-use">쓰담 플러스로 쓰기</button>' : ''}<a class="btn sm shrink" href="https://apps.seoriarts.com/sseudam/plus" target="_blank">구독·결제 관리 ↗</a><button class="sm ghost shrink" id="plus-out">이 컴퓨터 로그아웃</button></div></div>`;
      } else {
        d = `<div class="spec">💜 <b>이용권을 연결해 주세요</b>
          <div class="small muted" style="margin-top:4px">이름 기준 기록 정리와 프롬프트 복사·결과 붙여넣기 등 기존 무료 기능을 이용해 주세요. 개인 구독은 App Store·Google Play의 쓰담 앱에서 구매한 뒤 같은 이메일로 로그인해 주세요. 기존 이용권은 앱에서 구매 복원 후 다시 확인할 수 있어요.</div>
          <div class="row" style="margin-top:8px"><button class="sm shrink" id="plus-refresh">구독 다시 확인</button><a class="btn sm shrink" href="https://apps.seoriarts.com/sseudam/school" target="_blank">학교 코드가 있어요 ↗</a><a class="btn sm shrink" href="https://apps.seoriarts.com/sseudam/plus" target="_blank">구독·결제 관리 ↗</a><button class="sm ghost shrink" id="plus-out">이 컴퓨터 로그아웃</button></div></div>`;
      }
    } else if (choice === 'apple') {
      d = `<div class="spec">🍎 ${esc(st.apple.text)} <button class="sm" id="la-test-apple">시험해 보기</button> <span id="la-apple-r" class="small"></span>
        <div class="small muted" style="margin-top:4px">학생별 기록 정리에만 써요. 세특 초안은 플러스 클라우드 AI 또는 외부에서 작성한 결과 붙여넣기를 이용하세요.</div></div>`;
    } else if (choice === 'manual') {
      d = `<div class="spec">✋ 이름이 나온 곳을 기준으로 나눠요. 세특 초안은 <b>프롬프트 복사</b> 버튼을 눌러 ChatGPT·Gemini 앱에 붙여넣으면 돼요.</div>`;
    } else if (choice === 'gemini' && !st.has_key) {
      d = `<div class="spec">🔑 아래에 키를 넣고 <b>연결 확인</b>을 누르면 바로 써요. 키가 없는 동안엔 이름 기준으로 나눠요.</div>`;
    }
    $('#ai-detail').innerHTML = d;
    // 엔터 = 옆 버튼 누르기 (설정 저장이 아니라 인증번호 받기 · 로그인 · 베타 신청)
    [['#plus-email', '#plus-send'], ['#plus-code', '#plus-login'], ['#plus-beta-msg', '#plus-beta']].forEach(([i, btn]) => {
      if ($(i)) $(i).onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $(btn) && $(btn).click(); } };
    });
    if ($('#plus-email')) $('#plus-email').oninput = e => { plusEmail = e.target.value.trim(); };
    if ($('#plus-send')) $('#plus-send').onclick = async () => {
      plusEmail = $('#plus-email').value.trim();
      // 기다리는 사이 화면이 다시 그려질 수 있어서 결과를 쓸 때마다 칸을 새로 찾음
      const say = h => { const el = $('#plus-r'); if (el) el.innerHTML = h; };
      say('보내는 중…');
      try {
        await api('/api/plus/start', { email: plusEmail }, { silent: true });
        plusCodeSent = true;
        say('메일을 보냈어요. 15분 안에 인증번호를 넣어 주세요.');
        const row = $('#plus-code-row'); if (row) row.classList.remove('hidden');
        if ($('#plus-code')) $('#plus-code').focus();
      } catch (e) { say(`<span class="bad-text">${esc(e.message)}</span>`); }
    };
    if ($('#plus-login')) $('#plus-login').onclick = async () => {
      const say = h => { const el = $('#plus-r'); if (el) el.innerHTML = h; };
      say('확인 중…');
      try {
        const r = await api('/api/plus/verify', { email: plusEmail, code: ($('#plus-code') || {}).value || '' }, { silent: true });
        plusCodeSent = false;
        toast(r.sub && r.sub.active ? '쓰담 플러스로 바꿨어요 ✓' : '로그인했어요 ✓');
        flashSaved($('#ai-tiles')); aiLoad(); updateModeBadge();
      } catch (e) { say(`<span class="bad-text">${esc(e.message)}</span>`); }
    };
    // 구글로 로그인: 브라우저에서 끝나면 plus-done.html 이 토큰을 저장 → 여기서는 로그인됐는지 2초마다 확인 (5분까지)
    if ($('#plus-google')) $('#plus-google').onclick = () => {
      clearInterval(plusWait); let n = 0;
      plusWait = setInterval(async () => {
        if (++n > 150 || !document.body.contains($('#ai-tiles'))) return clearInterval(plusWait);
        const s = await api('/api/plus?refresh=0', undefined, { silent: true }).catch(() => ({}));
        if (!s.loggedIn) return;
        clearInterval(plusWait); plusFresh = false;
        toast(s.sub && s.sub.active ? '쓰담 플러스로 바꿨어요 ✓' : '로그인했어요 ✓');
        flashSaved($('#ai-tiles')); aiLoad(); updateModeBadge();
      }, 2000);
    };
    if ($('#plus-use')) $('#plus-use').onclick = () => aiChoose('plus', $('.ai-tile[data-choice=plus]'));
    if ($('#plus-refresh')) $('#plus-refresh').onclick = () => { plusFresh = false; aiLoad(); };
    if ($('#plus-beta')) $('#plus-beta').onclick = async () => {
      try { await api('/api/plus/beta', { message: $('#plus-beta-msg').value }, { silent: true }); toast('베타 신청을 받았어요. 승인되면 메일로 알려 드려요 ✓'); plusFresh = false; aiLoad(); }
      catch (e) { $('#plus-r').innerHTML = `<span class="bad-text">${esc(e.message)}</span>`; }
    };
    if ($('#plus-out')) $('#plus-out').onclick = async () => {
      if (!confirmBox('이 컴퓨터에서 쓰담 플러스 로그아웃할까요?')) return;
      await api('/api/plus/logout', {}); showPlus = false; toast('로그아웃했어요'); aiLoad(); updateModeBadge();
    };
    if ($('#la-test-apple')) $('#la-test-apple').onclick = () => laTest('apple', $('#la-apple-r'));
    $$('.ai-tile').forEach(t => t.onclick = () => aiChoose(t.dataset.choice, t));
    clearTimeout(AI_TIMER);
  };
  const aiChoose = async (choice, tile, provider) => {
    if (choice === 'plus' && !(plusSt.loggedIn && plusSt.sub && plusSt.sub.active)) { showPlus = true; aiLoad(); setTimeout(() => $('#plus-email') && $('#plus-email').focus(), 200); return; }
    showPlus = false;
    if (tile && tile.classList.contains('off')) { toast(tile.querySelector('.ai-tile-status').textContent || '이 컴퓨터에선 쓸 수 없어요', true); return; }
    $$('.ai-tile').forEach(t => t.classList.toggle('on', t === tile));
    if (tile) { tile.classList.remove('pop'); void tile.offsetWidth; tile.classList.add('pop'); }
    try {
      const r = await api('/api/ai/choose', { choice, provider });
      toast(choice === 'gemini' ? `${r.provider_label} 쪽으로 바꿨어요 ✓` : `${ENG_NAME[choice]} 바꿨어요 ✓`);
      flashSaved(tile);
      if (choice === 'gemini' && !r.has_key) setTimeout(() => $('#key') && $('#key').focus(), 300);
    } catch (e) { /* 오류 토스트 */ }
    aiLoad(); updateModeBadge();
  };
  const laTest = async (engine, out) => {
    out.textContent = '시험하는 중…';
    try {
      const r = await api('/api/localai/test', { engine }, { silent: true });
      const good = r.correct === r.total;
      out.innerHTML = `<span class="${good ? 'ok-text' : ''}">${good ? '✓ ' : ''}${r.total}문장 중 ${r.correct}개 맞음 · ${r.seconds}초</span>${good ? '' : ' — 더 큰 모델이 더 정확해요'}`;
    } catch (e) { out.innerHTML = `<span class="bad-text">${esc(e.message)}</span>`; }
  };
  aiLoad();
  // 📱 휴대폰 · 컴퓨터 조합별 안내 (모두 QR이 기본, 조합마다 덤으로 되는 것)
  const COMBO = {
    'ios-mac': `<ol><li>아이폰 App Store에서 <b>쓰담</b> 설치</li><li>쓰담 앱 → <b>연결</b> 탭 → <b>컴퓨터와 QR로 연결</b> → 이 화면의 QR 찍기</li><li>끝. 녹음 · 한 줄 메모가 이 맥으로 오고, 학생 기록은 양쪽이 같아져요.</li></ol>
      <p class="muted">덤: 같은 Apple ID면 iCloud로도 이어져요(둘 다 켜도 괜찮아요). 쓰담 앱 대신 아이폰 기본 <b>음성 메모 · 메모</b> 앱을 쓰고 싶으면 아래 <b>녹음 가져오기</b> ① ②를 켜세요.</p>`,
    'ios-win': `<ol><li>아이폰 App Store에서 <b>쓰담</b> 설치</li><li>쓰담 앱 → <b>연결</b> 탭 → <b>컴퓨터와 QR로 연결</b> → 이 화면의 QR 찍기</li><li>끝. 녹음 · 한 줄 메모가 이 컴퓨터로 오고, 학생 기록은 양쪽이 같아져요.</li></ol>
      <p class="muted">윈도우는 iCloud가 기본으로 없어서 QR이 가장 쉬워요. 아이폰 기본 음성 메모 · 메모 앱 자동 가져오기는 맥에서만 돼요 — 대신 쓰담 앱의 녹음과 <b>한 줄로 남기기</b>(🎤로 말하면 글자로)를 쓰세요.</p>`,
    'and-mac': `<ol><li>안드로이드에 <b>쓰담</b> 설치 (Play 스토어 또는 <a href="https://github.com/hanseolhui/sseudam/releases/latest" target="_blank">설치 파일</a>)</li><li>쓰담 앱 → <b>연결</b> 탭 → <b>QR 찍기</b> → 이 화면의 QR 찍기</li><li>끝. 녹음 · 한 줄 메모가 이 맥으로 오고, 학생 기록은 양쪽이 같아져요.</li></ol>
      <p class="muted">메모: 쓰담 앱 홈의 <b>한 줄로 남기기</b>에 쓰거나 🎤로 말하면 글자로 바뀌어 자동으로 와요(따로 설정 없음). 갤럭시 기본 <b>녹음</b> 앱으로 녹음했다면 그 파일을 <b>공유 → 쓰담</b>으로 보내면 돼요.</p>`,
    'and-win': `<ol><li>안드로이드에 <b>쓰담</b> 설치 (Play 스토어 또는 <a href="https://github.com/hanseolhui/sseudam/releases/latest" target="_blank">설치 파일</a>)</li><li>쓰담 앱 → <b>연결</b> 탭 → <b>QR 찍기</b> → 이 화면의 QR 찍기</li><li>끝. 녹음 · 한 줄 메모가 이 컴퓨터로 오고, 학생 기록은 양쪽이 같아져요.</li></ol>
      <p class="muted">메모: 쓰담 앱 홈의 <b>한 줄로 남기기</b>에 쓰거나 🎤로 말하면 글자로 바뀌어 자동으로 와요(따로 설정 없음). 갤럭시 기본 <b>녹음</b> 앱 파일은 <b>공유 → 쓰담</b>, 또는 <b>퀵 셰어</b>로 이 컴퓨터에 보내도 돼요(아래 녹음 가져오기).</p>`,
  };
  const comboShow = k => { $('#combo-body').innerHTML = COMBO[k]; $$('#combo [data-combo]').forEach(b => b.classList.toggle('on', b.dataset.combo === k)); };
  $$('#combo [data-combo]').forEach(b => b.onclick = () => comboShow(b.dataset.combo));
  comboShow(s.platform === 'win' ? 'ios-win' : 'ios-mac');
  // 📱 QR 연동
  const rlDraw = async (r) => {
    r = r || await api('/api/relay', undefined, { silent: true }).catch(() => null);
    if (!r) return;
    pcDraw(r);
    if (!r.paired) {
      $('#rl-qr').innerHTML = '<button class="primary" id="rl-make">QR 만들기</button>';
      $('#rl-make').onclick = async () => { rlDraw(await api('/api/relay/pair', {})); };
      $('#rl-state').textContent = ''; $('#rl-devs').textContent = '';
      ['rl-poll', 'rl-new', 'rl-off'].forEach(id => $('#' + id).classList.add('hidden'));
      return;
    }
    ['rl-poll', 'rl-new', 'rl-off'].forEach(id => $('#' + id).classList.remove('hidden'));
    const qr = qrcode(0, 'M'); qr.addData(r.qr); qr.make();
    $('#rl-qr').innerHTML = `<div style="background:#fff;display:inline-block;padding:10px;border-radius:12px">${qr.createSvgTag({ cellSize: 4, margin: 2 })}</div><div class="small muted" style="margin-top:6px">휴대폰 쓰담 → 컴퓨터 연결 → QR 찍기</div>`;
    $('#rl-state').innerHTML = r.devices.length ? '<span class="ok-text">✓ 연결됨</span>' : '<span class="muted">휴대폰이 찍기를 기다리는 중</span>';
    $('#rl-devs').innerHTML = r.devices.length ? '연결된 휴대폰: <b>' + r.devices.map(esc).join(', ') + '</b>' + (r.last ? ` · 마지막 확인 ${new Date(r.last * 1000).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}` : '') : '';
  };
  // 💜 컴퓨터끼리 자동 맞추기 (쓰담 플러스)
  const pcDraw = (r) => {
    const box = $('#pc-sync-body'); if (!box) return;
    if (!r.peer_enabled) {
      box.innerHTML = r.paired
        ? `<div class="small">쓰담 플러스를 쓰는 중일 때 켜져요. <a href="#/settings" id="pc-go-plus">설정 → AI → 쓰담 플러스</a></div>
           <div class="row" style="margin-top:6px"><input id="pc-code" aria-label="다른 컴퓨터의 연결 코드" placeholder="다른 컴퓨터의 연결 코드 붙여넣기" style="flex:1 1 260px"><button class="sm shrink" id="pc-join">이 컴퓨터를 연결</button></div>`
        : `<div class="small">먼저 위에서 QR을 만들거나, 다른 컴퓨터의 연결 코드를 붙여넣어 주세요.</div>
           <div class="row" style="margin-top:6px"><input id="pc-code" aria-label="다른 컴퓨터의 연결 코드" placeholder="다른 컴퓨터의 연결 코드 붙여넣기" style="flex:1 1 260px"><button class="sm shrink" id="pc-join">이 컴퓨터를 연결</button></div>`;
    } else {
      box.innerHTML = `<div class="small">${r.peers ? `<span class="ok-text">✓ 다른 컴퓨터 ${r.peers}대와 맞추는 중</span>` : '<span class="muted">다른 컴퓨터를 기다리는 중</span>'}</div>
        <div class="row" style="margin-top:6px;gap:8px;flex-wrap:wrap"><button class="sm primary shrink" id="pc-copy">연결 코드 복사</button><span class="small muted">→ 다른 컴퓨터의 쓰담 → 설정 → 휴대폰 → 여기에 붙여넣기</span></div>
        <div class="row" style="margin-top:6px"><input id="pc-code" aria-label="다른 컴퓨터의 연결 코드" placeholder="또는: 다른 컴퓨터의 연결 코드 붙여넣기" style="flex:1 1 260px"><button class="sm shrink" id="pc-join">이 컴퓨터를 연결</button></div>`;
    }
    if ($('#pc-copy')) $('#pc-copy').onclick = async () => { try { await navigator.clipboard.writeText(r.qr); toast('연결 코드를 복사했어요. 다른 컴퓨터에 붙여넣어 주세요 ✓'); } catch (e) { prompt('아래 코드를 복사해 주세요', r.qr); } };
    if ($('#pc-join')) $('#pc-join').onclick = async () => {
      const code = $('#pc-code').value.trim(); if (!code) return toast('연결 코드를 붙여넣어 주세요', true);
      if (r.paired && !confirmBox('이 컴퓨터를 다른 컴퓨터와 같은 연결로 바꿔요. 이 컴퓨터에 따로 연결했던 휴대폰은 다른 컴퓨터의 QR로 다시 찍어야 해요. 계속할까요?')) return;
      try { const x = await api('/api/relay/join', { code }); toast('다른 컴퓨터와 연결했어요 ✓ 기록이 곧 맞춰져요'); rlDraw(x); } catch (e) { /* 토스트 */ }
    };
  };
  $('#rl-poll').onclick = async () => { const r = await api('/api/relay/poll', {}); toast(r.received ? `휴대폰에서 ${r.received}개를 받았어요 ✓` : '새로 온 건 없어요'); rlDraw(); };
  $('#rl-new').onclick = async () => { if (!confirmBox('새 QR을 만들면 지금 연결된 휴대폰은 끊겨요. 다시 찍어야 해요. 계속할까요?')) return; rlDraw(await api('/api/relay/pair', { new: true })); toast('새 QR을 만들었어요'); };
  $('#rl-off').onclick = async () => { if (!confirmBox('휴대폰 연결을 끊을까요?')) return; await api('/api/relay/unpair', {}); toast('연결을 끊었어요'); rlDraw(); };
  rlDraw();
  // 💬 아이디어 · 오류 보내기
  $('#fb-preview').onclick = async e => {
    e.preventDefault();
    const box = $('#fb-out');
    if (!box.classList.contains('hidden')) { box.classList.add('hidden'); return; }
    try { box.textContent = (await api('/api/feedback/preview')).text; box.classList.remove('hidden'); } catch (err) { /* */ }
  };
  $('#fb-send').onclick = async () => {
    const r = $('#fb-r'), btn = $('#fb-send');
    btn.disabled = true; r.textContent = '보내는 중…';
    try {
      await api('/api/feedback/send', { kind: ($('input[name=fb_kind]:checked') || {}).value || 'other', message: $('#fb-msg').value,
        email: $('#fb-email').value, diag: $('#fb-diag').checked }, { silent: true });
      r.innerHTML = '<span class="ok-text">✓ 보냈어요. 고맙습니다!</span>'; $('#fb-msg').value = ''; clearDirty($('#fb-msg')); toast('보냈어요. 답장은 메일로 드릴게요 ✓');
    } catch (err) { r.innerHTML = `<span class="bad-text">${esc(err.message)}</span>`; }
    btn.disabled = false;
  };
  $('#tm-preview').onclick = async () => {
    const out = $('#tm-out'); out.classList.toggle('hidden');
    if (!out.classList.contains('hidden')) out.textContent = JSON.stringify(await api('/api/telemetry/preview'), null, 2);
  };
  $('#copy-gs').onclick = async () => { const t = await (await fetch('/google_apps_script.gs')).text(); copyText(t); };
  $('#backup').onclick = async () => { await api('/api/backup', {}); toast('백업했습니다'); renderBackups(); };
  $('#xlsx-all').onclick = () => exportXlsx(null);
  $$('input[name=stt_engine]').forEach(r => r.onchange = async () => { await api('/api/settings', { stt_engine: r.value }); renderWhisper(); });
  $('#g-test').onclick = async () => {
    await api('/api/settings', { sheets_url: $('#sheets_url').value.trim() });
    $('#g-test-r').textContent = '확인 중…';
    try { const r = await api('/api/sheets/test', {}, { silent: true }); $('#g-test-r').innerHTML = `<span class="ok-text">✓ 연결됨</span> <a href="${esc(r.url)}" target="_blank">시트 열기</a>`; }
    catch (e) { $('#g-test-r').innerHTML = `<span class="bad-text">${esc(e.message)}</span>`; }
  };
  $('#g-sync').onclick = async () => { await save(); const r = await api('/api/export/sheets', {}); toast(`구글시트에 ${r.sheets}개 시트를 반영했습니다`); renderGoogle(); };
  $('#g-backup').onclick = async () => { await save(); $('#g-backup').disabled = true; try { const r = await api('/api/drive/backup', {}); toast(`드라이브에 백업했습니다 (${Math.round(r.size / 1024)}KB)`); } finally { $('#g-backup').disabled = false; renderGoogle(); renderBackups(); } };
  $('#restore-file').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    if (!confirmBox(`'${f.name}' 백업으로 지금 기록을 바꿀까요?\n(지금 상태는 자동으로 따로 백업됩니다)`)) { e.target.value = ''; return; }
    let r;
    try { r = await api('/api/restore/upload', f); } finally { e.target.value = ''; }   // 실패해도 같은 파일을 다시 고를 수 있게
    toast(`복원했습니다 — 학급 ${r.counts.classes}, 학생 ${r.counts.students}, 기록 ${r.counts.notes}`); router(true);
  };
  renderWhisper(); renderGoogle(); renderBackups(); renderCloudFolder(); renderPairing();
  $('#phone-scan').onclick = async () => { const r = await api('/api/phone/scan', {}); toast(`휴대폰 녹음 ${r.imported}개를 가져왔습니다`); };
  if (s.platform !== 'mac') $$('[data-maconly]').forEach(e => e.classList.add('hidden'));

  // 시간표
  let timetable = {};
  try { timetable = JSON.parse(s.timetable || '{}'); } catch (e) { timetable = {}; }
  const drawTT = () => {
    const periods = $('#period_times').value.split('\n').filter(l => l.trim());
    const days = ['월', '화', '수', '목', '금'];
    const setIds = new Set(Object.values(timetable).map(String));
    const ttClasses = state.classes.filter(c => inTerm(c, currentTerm()) || inTerm(c) || setIds.has(String(c.id)));
    const opts = sel => '<option value="">-</option>' + ttClasses.map(c => `<option value="${c.id}" ${String(c.id) === String(sel) ? 'selected' : ''}>${esc(shortClassName(c))}</option>`).join('');
    $('#tt-box').innerHTML = ttClasses.length ? `<table class="tt"><thead><tr><th>교시</th>${days.map(d => `<th>${d}</th>`).join('')}</tr></thead><tbody>
      ${periods.map((p, i) => `<tr><th>${i + 1}<div class="muted" style="font-weight:400">${esc(p.trim())}</div></th>
        ${days.map((d, j) => { const k = `${j + 1}-${i + 1}`; return `<td class="${timetable[k] ? 'set' : ''}"><select data-k="${k}" aria-label="${d}요일 ${i + 1}교시 학급">${opts(timetable[k])}</select></td>`; }).join('')}</tr>`).join('')}
      </tbody></table><p class="help">바꾸면 바로 저장돼요.</p>` : '<p class="muted">먼저 학급을 만들어야 시간표를 채울 수 있습니다.</p>';
    $$('#tt-box select').forEach(sel => sel.onchange = () => {
      if (sel.value) timetable[sel.dataset.k] = +sel.value; else delete timetable[sel.dataset.k];
      sel.parentElement.classList.toggle('set', !!sel.value);
    });
  };
  drawTT();
  $('#period_times').addEventListener('change', drawTT);

  // 카테고리 탭 (선생님 · AI · 휴대폰 · 백업·업데이트)
  const showTab = tab => {
    $$('[data-stab]').forEach(b => { const on = b.dataset.stab === tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
    $$('#settings-grid > [data-pane]').forEach(c => c.classList.toggle('hidden', c.dataset.pane !== tab));
    store('local', 'sseudam.settingsTab', tab);
  };
  $$('[data-stab]').forEach(b => b.onclick = () => showTab(b.dataset.stab));
  const target = section && $('#' + section);
  const savedTab = store('local', 'sseudam.settingsTab');
  showTab(target && target.dataset.pane ? target.dataset.pane : (['me', 'ai', 'phone', 'data'].includes(savedTab) ? savedTab : 'ai'));
  $('#auto_update').onchange = async e => { await api('/api/settings', { auto_update: e.target.checked ? '1' : '0' }); toast(e.target.checked ? '자동 업데이트를 켰어요' : '자동 업데이트를 껐어요'); };
  renderTextSync();

  // 가져오기 경로
  renderSources().then(() => { if (target) target.scrollIntoView({ behavior: 'smooth' }); });

  // 업데이트
  const showUpd = async force => {
    const v = await api('/api/version');
    let txt = `현재 버전 <b>${esc(v.version)}</b>`;
    if (v.auto && v.auto.pending) txt += ` · <span class="muted">자동 업데이트: ${esc(v.auto.state)}</span>`;
    if (!v.repo) { $('#upd-info').innerHTML = txt + ' · 업데이트 저장소가 지정되지 않았습니다.'; return; }
    const u = await api('/api/update/check' + (force ? '?force=1' : ''), undefined, { silent: true }).catch(e => ({ error: e.message }));
    if (u.available) txt += ` · <b class="ok-text">새 버전 ${esc(u.latest)} 있음</b> <button class="sm primary" id="upd-go">지금 업데이트</button>`;
    else if (u.error) txt += ` · <span class="bad-text">${esc(u.error)}</span>`;
    else if (u.message) txt += ` · ${esc(u.message)}`;
    else if (u.latest) txt += ' · 최신 버전입니다';
    $('#upd-info').innerHTML = txt;
    if ($('#upd-go')) $('#upd-go').onclick = () => runUpdate(u);
  };
  showUpd(false);
  $('#upd-check').onclick = () => showUpd(true);
}

async function renderPairing() {
  const box = $('#qr-box'); if (!box) return;
  const p = await api('/api/phone/pairing', undefined, { silent: true }).catch(() => null);
  if (!p || !p.ready) { box.innerHTML = '<div class="warn" style="text-align:left">먼저 <b>💾 백업·업데이트 → 구글시트·드라이브</b>를 연결하세요. 연결하면 여기에 QR이 나타나요.</div>'; return; }
  const qr = qrcode(0, 'M'); qr.addData(p.payload); qr.make();
  box.innerHTML = `<div style="background:#fff;display:inline-block;padding:10px;border-radius:10px">${qr.createSvgTag({ cellSize: 5, margin: 2 })}</div>
    <div class="small muted" style="margin-top:6px">휴대폰 '쓰담' 앱 → 컴퓨터 연결 → QR 찍기</div>`;
}

async function renderGoogle() {
  if (!$('#g-last')) return;
  const s = await api('/api/settings', undefined, { silent: true }).catch(() => null);
  if (!s) return;
  const parts = [];
  parts.push(s.sheets_last_sync ? `시트 마지막 반영: ${esc(s.sheets_last_sync)}` : '시트 반영 기록 없음');
  parts.push(s.drive_last_backup ? `드라이브 마지막 백업: ${esc(s.drive_last_backup)}` : '드라이브 백업 기록 없음');
  $('#g-last').innerHTML = parts.join(' · ') + (s.sheets_last_error ? `<br><span class="bad-text">최근 오류: ${esc(s.sheets_last_error)}</span>` : '');
  $('#g-status').innerHTML = s.sheets_url ? (s.sheets_last_error ? '<span class="badge red">오류</span>' : '<span class="badge green">연결됨</span>') : '<span class="badge">연결 안 됨</span>';
}

// 내 클라우드 폴더 백업: 고른 폴더에 날마다 복원용 zip + 엑셀 (쓰담 서버로는 보내지 않음)
async function renderCloudFolder(d) {
  const box = $('#cf-box'); if (!box) return;
  d = d || await api('/api/backup-folder', undefined, { silent: true }).catch(() => null);
  if (!d) { box.innerHTML = ''; return; }
  const run = async (btn, path, body, done) => {
    btn.disabled = true;
    try { const r = await api(path, body); if (done) toast(done(r)); renderCloudFolder(r.folder === undefined ? undefined : r); }
    catch (e) { btn.disabled = false; }
  };
  if (d.folder) {
    box.innerHTML = `<div class="section-title"><h3 style="margin:0">내 클라우드 폴더에도 백업</h3><span class="badge blue">켜짐</span></div>
      <p class="help"><code>${esc(d.folder)}</code><br>날마다 복원용 파일(.zip)과 엑셀 파일(.xlsx)을 이 폴더에 둡니다 (이 기기의 파일을 종류별로 최근 30개씩). 엑셀은 쓰담이 없어도 열 수 있고, 관찰 기록 · 초안의 모든 버전 · 녹음을 받아쓴 글이 들어 있습니다.${d.last ? ` 마지막 폴더 저장: ${esc(d.last)}` : ''}<br>클라우드 업로드 완료 여부는 OneDrive · iCloud 등 해당 앱에서 확인해 주세요. 쓰담은 이 폴더에 파일을 저장한 것까지만 확인합니다. 기기 번호가 없는 예전 백업은 그대로 보관합니다.</p>
      ${d.error ? `<p class="bad-text small">백업하지 못했습니다: ${esc(d.error)}</p>` : ''}
      <label class="check"><input type="checkbox" id="cf-audio" ${d.audio_enabled ? 'checked' : ''} ${d.audio_busy ? 'disabled' : ''}>녹음 원본도 이 클라우드 폴더에 자동 백업</label>
      <p class="help">켜면 이 컴퓨터에 보관된 음성 파일도 본인의 클라우드로 전송됩니다. 앱 실행 중 한 시간마다 새 파일과 바뀐 파일을 확인해 기기별 녹음 폴더에 보관합니다. 같은 음성을 날마다 중복 저장하지 않고, 원본을 지워도 백업 사본과 변경 전 파일은 자동으로 지우지 않습니다. 클라우드 저장 공간을 사용합니다.<br>녹음은 ZIP과 별도로 저장됩니다. 다른 컴퓨터로 옮길 때는 녹음 폴더의 복원 안내도 함께 확인해 주세요.</p>
      ${d.audio_enabled ? `<p class="small">${d.audio_busy ? '녹음 원본을 폴더에 저장하는 중…' : d.audio_last ? `마지막 녹음 확인: ${esc(d.audio_last)} · ${(d.audio_summary || {}).files || 0}개 · ${(((d.audio_summary || {}).bytes || 0) / 1e9).toFixed(2)}GB` : '첫 녹음 백업을 기다리고 있습니다.'}</p>` : ''}
      ${d.audio_error ? `<p class="bad-text small">녹음 백업을 완료하지 못했습니다: ${esc(d.audio_error)}</p>` : ''}
      <div class="row" style="margin-top:8px"><button class="shrink" id="cf-now" ${d.audio_busy ? 'disabled' : ''}>지금 백업</button><button class="shrink" id="cf-open">폴더 열기</button><button class="shrink" id="cf-off" ${d.audio_busy ? 'disabled' : ''}>끄기</button></div>`;
    $('#cf-now').onclick = e => run(e.target, '/api/backup-folder/now', {}, r => `폴더에 저장했습니다 (파일 ${r.made.length}개) · 클라우드 업로드는 해당 앱에서 확인해 주세요`);
    $('#cf-open').onclick = () => api('/api/backup-folder/open', {});
    $('#cf-audio').onchange = e => {
      const checked = e.target.checked;
      if (checked && !confirmBox('지금까지 보관된 녹음 원본과 앞으로 추가하는 녹음을 이 클라우드 폴더에 백업합니다. 클라우드 저장 공간을 사용하며, 음성 내용도 해당 클라우드에 올라갑니다. 켤까요?')) { e.target.checked = false; return; }
      run(e.target, '/api/backup-folder/audio', { enabled: checked }, r => r.audio_error || r.error ? '백업 오류를 확인해 주세요' : checked ? '녹음 원본 자동 백업을 켰습니다' : '녹음 원본 자동 백업을 껐습니다 (기존 사본은 유지)');
    };
    $('#cf-off').onclick = e => { if (confirmBox('이 폴더에 백업하는 것을 끌까요?\n(이미 둔 파일은 지우지 않습니다)')) run(e.target, '/api/backup-folder', { path: '' }); };
    if (d.audio_busy) setTimeout(() => { if ($('#cf-box') === box) renderCloudFolder(); }, 3000);
    return;
  }
  box.innerHTML = `<div class="section-title"><h3 style="margin:0">내 클라우드 폴더에도 백업</h3><span class="badge">꺼짐</span></div>
    <p class="help">폴더를 정하면 날마다 복원용 파일(.zip)과 엑셀 파일(.xlsx)을 그 폴더에 둡니다. 엑셀은 쓰담이 없어도 열 수 있고, 관찰 기록 · 초안의 모든 버전 · 녹음을 받아쓴 글이 들어 있습니다. 쓰담 서버로는 보내지 않고, 클라우드에 올리는 일은 그 클라우드 프로그램이 합니다.</p>
    ${d.candidates.length ? `<div class="row" style="margin-top:8px;flex-wrap:wrap">${d.candidates.map(c => `<button class="shrink cf-pick" data-id="${esc(c.id)}" title="${esc(c.path)}">${esc(c.name)}에 켜기</button>`).join('')}</div>` : ''}
    <div class="row" style="margin-top:8px"><input id="cf-path" aria-label="백업할 폴더 주소" placeholder="다른 폴더 주소 붙여넣기 (USB · 공유 폴더도 됩니다)"><button class="shrink" id="cf-set">이 폴더에 켜기</button></div>`;
  const on = r => `이 폴더에 백업을 켰습니다 — ${r.folder}`;
  $$('.cf-pick', box).forEach(b => b.onclick = e => run(e.target, '/api/backup-folder', { candidate: b.dataset.id }, on));
  $('#cf-set').onclick = e => { const p = $('#cf-path').value.trim(); if (p) run(e.target, '/api/backup-folder', { path: p }, on); };
}

async function renderBackups() {
  const box = $('#bk-list'); if (!box) return;
  const d = await api('/api/backups', undefined, { silent: true }).catch(e => ({ local: [], drive: [], drive_error: e.message }));
  const kb = n => n > 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.round(n / 1024) + 'KB';
  const row = (kind, id, name, time, size) => `<tr><td>${kind === 'drive' ? '<span class="badge blue">드라이브</span>' : '<span class="badge">이 컴퓨터</span>'}</td>
    <td>${esc(time)}</td><td class="muted">${esc(name)}</td><td class="num">${kb(size)}</td><td class="right"><button class="sm bk-go" data-kind="${kind}" data-id="${esc(id)}" data-name="${esc(name)}">복원</button></td></tr>`;
  const rows = d.drive.slice(0, 10).map(f => row('drive', f.id, f.name, (f.time || '').replace('T', ' ').slice(0, 16), f.size))
    .concat(d.local.slice(0, 10).map(f => row('local', f.name, f.name, f.time, f.size)));
  box.innerHTML = (rows.length ? `<div class="table-wrap" style="max-height:260px"><table><tbody>${rows.join('')}</tbody></table></div>` : '<p class="muted">아직 백업이 없습니다.</p>')
    + (d.drive_error ? `<p class="bad-text small">드라이브 목록을 못 불러옴: ${esc(d.drive_error)}</p>` : '');
  $$('.bk-go', box).forEach(b => b.onclick = async () => {
    if (!confirmBox(`'${b.dataset.name}' 백업으로 지금 기록을 바꿀까요?\n(지금 상태는 자동으로 따로 백업됩니다)`)) return;
    const label = b.textContent;
    b.disabled = true; b.textContent = '복원 중…';
    let r;
    try { r = await api('/api/restore', { kind: b.dataset.kind, id: b.dataset.id, name: b.dataset.name }); }
    catch (err) { b.disabled = false; b.textContent = label; return; }   // 알림은 api()가 띄운다
    toast(`복원했습니다 — 학급 ${r.counts.classes}, 학생 ${r.counts.students}, 기록 ${r.counts.notes}`); router(true);
  });
}

let whTimer;
async function renderWhisper() {
  const box = $('#wh-box'); if (!box) return;
  clearTimeout(whTimer);
  const w = await api('/api/whisper', undefined, { silent: true }).catch(() => null);
  if (!w) return;
  const hasModel = w.models.some(m => m.installed);
  $('#stt-active').innerHTML = w.engine === 'gemini' ? '<span class="badge amber">지금: Gemini로 받아쓰기 (외부 전송)</span>'
    : !w.supported ? '<span class="badge amber">이 컴퓨터는 로컬 받아쓰기를 지원하지 않아요</span>'
    : hasModel ? '<span class="badge green">지금: 이 컴퓨터 안에서 받아쓰기 — 외부 전송 없음</span>' : '<span class="badge red">모델을 내려받아야 받아쓰기가 됩니다</span>';
  if (!w.supported) { box.innerHTML = '<div class="warn">이 컴퓨터는 쓰담의 로컬 Whisper 받아쓰기를 지원하지 않아요. 받아쓴 글을 가져오거나, 인터넷과 별도 Gemini API 설정으로 받아쓰기를 사용하세요.</div>'; return; }
  if (!w.binary) { box.innerHTML = '<div class="warn">Whisper 실행 파일이 없습니다. 쓰담을 최신 설치 파일로 다시 설치하세요.</div>'; return; }
  let downloading = false;
  box.innerHTML = '<div class="table-wrap"><table><tbody>' + w.models.map(m => {
    const dl = m.download && m.download.status === 'downloading' ? m.download : null;
    if (dl) downloading = true;
    const pct = dl ? Math.floor(dl.done / dl.total * 100) : 0;
    let action;
    if (m.installed) action = `<span class="badge green">설치됨</span> <button class="sm wh-del" data-id="${m.id}">삭제</button>`;
    else if (dl) action = `<div class="bar" style="width:160px;display:inline-flex"><div class="b1" style="width:${pct}%"></div></div> ${pct}% <button class="sm wh-cancel" data-id="${m.id}">취소</button>`;
    else action = `<button class="sm ${m.id === 'turbo-q5' ? 'primary' : ''} wh-dl" data-id="${m.id}">내려받기</button>`;
    const err = m.download && m.download.status === 'error' ? `<div class="bad-text small">${esc(m.download.error)}</div>` : '';
    return `<tr><td style="width:110px"><b>${esc(m.label)}</b></td><td class="small">${esc(m.desc)}${err}</td><td class="right nowrap">${action}</td></tr>`;
  }).join('') + '</tbody></table></div><p class="help">모델은 한 개만 있으면 됩니다. 와이파이에서 내려받으세요.</p>';
  $$('.wh-dl', box).forEach(b => b.onclick = async () => { await api('/api/whisper/download', { id: b.dataset.id }); renderWhisper(); });
  $$('.wh-cancel', box).forEach(b => b.onclick = async () => { await api('/api/whisper/cancel', { id: b.dataset.id }); setTimeout(renderWhisper, 500); });
  $$('.wh-del', box).forEach(b => b.onclick = async () => { if (confirmBox('이 모델을 삭제할까요?')) { await api('/api/whisper/delete', { id: b.dataset.id }); renderWhisper(); } });
  if (downloading) whTimer = setTimeout(renderWhisper, 1500);
}

async function whisperBanner(el) {
  if (!el) return;
  const w = await api('/api/whisper', undefined, { silent: true }).catch(() => null);
  if (!w || !w.supported || !w.binary || w.engine === 'gemini' || w.models.some(m => m.installed)) { el.innerHTML = ''; return; }
  const m = w.models.find(x => x.id === 'turbo-q5');
  const dl = m.download && m.download.status === 'downloading' ? m.download : null;
  const pct = dl ? Math.floor(dl.done / dl.total * 100) : 0;
  el.innerHTML = `<div class="card" style="border-color:var(--accent);margin-bottom:16px">
    <div class="section-title"><h2>🎙 받아쓰기 모델 설치 (처음 한 번)</h2>
      ${dl ? `<span class="small"><div class="bar" style="width:200px;display:inline-flex"><div class="b1" style="width:${pct}%"></div></div> ${pct}% 내려받는 중</span>`
           : `<button class="primary" id="wb-go">지금 내려받기 (550MB)</button>`}</div>
    <p class="muted small" style="margin:0">녹음을 <b>이 컴퓨터 안에서</b> 글자로 바꾸는 Whisper 모델입니다. 받아 둔 뒤에는 인터넷·API 키·비용 없이 동작하고, 이 방식으로 받아쓸 때는 녹음을 밖으로 보내지 않습니다.
    ${m.download && m.download.status === 'error' ? `<br><span class="bad-text">${esc(m.download.error)}</span>` : ''} 설치가 끝나면 기다리던 녹음이 자동으로 받아써집니다.</p></div>`;
  if ($('#wb-go', el)) $('#wb-go', el).onclick = async () => { await api('/api/whisper/download', { id: 'turbo-q5' }); whisperBanner(el); };
  if (dl) setTimeout(() => { if (document.body.contains(el)) whisperBanner(el); }, 1500);
}

async function chooseExport(classId, format, send) {
  const n = await api('/api/export/counts' + (classId ? '?class_id=' + classId : ''));
  const raw = format === '엑셀' ? '관찰기록 요약과 원문 시트도 포함합니다.' : format === 'CSV' ? '관찰기록 요약도 포함합니다.' : '관찰 원문은 포함하지 않습니다.';
  modal(`<h2>${format} · 내보낼 내용 선택</h2>
    <p>${classId ? '선택한 학급의 모든 기재 영역' : '저장된 모든 학급과 기재 영역'} 기준입니다.</p>
    <p class="info-box">확정 <b>${n.confirmed}건</b> · 초안만 ${n.draft}건 · 미작성 ${n.missing}건</p>
    ${n.newer ? `<p class="warn">확정 뒤에 새 초안이 있는 ${n.newer}건은 마지막 확정본으로 나갑니다.</p>` : ''}
    <p><b>확정본만</b>　미확정 문장은 빈칸으로 두고 관찰 내용은 제외합니다.</p>
    <p><b>검토용 전체</b>　확정본이 없는 경우 최신 초안도 포함합니다. ${raw}</p>
    <div class="modal-actions"><button id="export-cancel">취소</button><button id="export-all">검토용 전체</button>
    <button id="export-final" class="primary" ${n.confirmed ? '' : 'disabled'}>확정본만</button></div>`, box => {
      $('#export-cancel', box).onclick = closeModal;
      const run = async confirmed => { closeModal(); await send(confirmed); };
      $('#export-all', box).onclick = () => run(false);
      $('#export-final', box).onclick = () => run(true);
    });
}
function exportXlsx(classId) {
  return chooseExport(classId, '엑셀', async confirmed => {
    toast('엑셀 파일을 만드는 중…');
    const r = await api('/api/export/xlsx', {class_id:classId,confirmed_only:confirmed});
    toast(`다운로드 폴더에 저장했습니다: ${r.name}`);
  });
}

async function renderSources() {
  const box = $('#src-box');
  if (!box) return;
  const src = await api('/api/sources');
  const vm = src.voicememo, nt = src.notes;
  const appName = src.app_name;
  const vmState = !vm.enabled ? '' : vm.access === 'ok' ? '<span class="badge green">작동 중</span>'
    : vm.access === 'no_permission' ? '<span class="badge red">권한 필요</span>' : '<span class="badge amber">음성메모 보관함 없음</span>';
  const mac = (state.settings || {}).platform !== 'win' && (state.settings || {}).platform !== 'other';
  box.innerHTML = (mac ? `
    <div class="source">
      <div class="source-head"><h3>① 음성메모 자동 가져오기 <span class="badge blue">가장 편함</span> ${vmState}</h3>
        <label class="switch"><input type="checkbox" id="vm-on" ${vm.enabled ? 'checked' : ''}> 사용</label></div>
      <p>아이폰 <b>음성메모</b>로 녹음만 하면 끝. 저장·공유·파일 이름 정하기가 필요 없습니다. iCloud로 이 맥에 넘어온 녹음을 자동으로 가져옵니다.
        아이폰이 이미 받아쓴 글이 있으면 그대로 써서 받아쓰기를 건너뛰어요.</p>
      ${vm.enabled && vm.access === 'no_permission' ? `<div class="warn">맥이 음성메모 보관함을 막고 있습니다. <b>시스템 설정 → 개인정보 보호 및 보안 → 전체 디스크 접근 권한</b>에서 목록 아래 <b>＋</b> 버튼 → <b>응용 프로그램</b> → <b>${esc(appName)}</b>을 골라 추가하고 스위치를 켜 주세요. (맥은 처음엔 목록에 보이지 않아 직접 추가해야 해요) 켠 뒤 쓰담을 ⌘Q로 껐다 켜야 적용됩니다.
        <div style="margin-top:6px"><button class="sm" id="vm-perm">설정 화면 열기</button></div></div>` : ''}
      ${vm.enabled && vm.access === 'not_found' ? `<div class="warn">이 맥에서 음성메모 보관함을 찾지 못했습니다. 맥의 <b>음성 메모</b> 앱을 한 번 열고, 아이폰과 맥 모두 <b>설정 → [내 이름] → iCloud → 음성 메모</b>가 켜져 있는지 확인하세요.</div>` : ''}
      ${vm.enabled ? `<div class="row" style="margin-top:10px">
        <label class="field"><span>이 시각 이후 녹음만</span><input type="datetime-local" id="vm-since" value="${esc((vm.since || '').replace(' ', 'T'))}"></label>
        <label class="field"><span>제목에 이 단어가 있는 것만 (비우면 전부)</span><input id="vm-kw" value="${esc(vm.keyword)}" placeholder="예: 수업"></label>
        <button class="shrink" id="vm-save">적용</button></div>
        <p class="help">지금까지 ${vm.count}개 가져옴 · 개인 녹음이 섞이면 제목 단어 필터를 쓰거나, 녹음함에서 지우면 됩니다.</p>` : ''}
      <details style="margin-top:8px"><summary class="small">처음 설정 방법</summary><ol class="small">
        <li>아이폰: <b>설정 → [내 이름] → iCloud → 모두 보기 → 음성 메모</b> 켜기</li>
        <li>맥: <b>시스템 설정 → [내 이름] → iCloud → 음성 메모</b> 켜기, 맥의 <b>음성 메모</b> 앱을 한 번 열어 동기화 확인</li>
        <li>위 <b>사용</b> 체크 → <b>전체 디스크 접근 권한</b> 화면에서 <b>＋</b> 눌러 <b>쓰담</b> 추가·켜기 → 쓰담 다시 실행</li><li>쓰담 앱으로 녹음하면 이 권한 없이도 자동으로 넘어와요 (음성메모 앱을 쓸 때만 필요)</li></ol></details>
    </div>
    <div class="source">
      <div class="source-head"><h3>② 메모 앱 받아쓰기 <span class="badge green">AI 키 없이 무료</span> ${nt.enabled ? '<span class="badge green">작동 중</span>' : ''}</h3>
        <label class="switch"><input type="checkbox" id="nt-on" ${nt.enabled ? 'checked' : ''}> 사용</label></div>
      <p>아이폰 <b>메모</b> 앱의 <b>'${esc(nt.folder)}'</b> 폴더에 메모를 만들고 키보드의 <b>🎤 마이크</b>로 말하면 아이폰이 바로 글자로 바꿉니다.
        그 메모를 자동으로 가져와 학생별로 나눕니다. 같은 메모에 이어서 말하면 <b>덧붙인 부분만</b> 새 기록으로 들어옵니다.</p>
      <div class="row" style="margin-top:10px"><label class="field"><span>메모 폴더 이름</span><input id="nt-folder" value="${esc(nt.folder)}"></label>
        <button class="shrink" id="nt-save">적용</button><span class="muted small">지금까지 ${nt.count}개 가져옴 · 마지막 수정 5분 뒤에 가져옴 (받아쓰는 중 보호)</span></div>
      <details style="margin-top:8px"><summary class="small">처음 설정 방법</summary><ol class="small">
        <li>아이폰·맥 모두 <b>iCloud → 메모</b> 켜기 (보통 켜져 있음)</li>
        <li>아이폰 메모 앱에서 <b>새 폴더 '${esc(nt.folder)}'</b> 만들기 (iCloud 계정 아래)</li>
        <li>위 <b>사용</b> 체크 → "메모를 제어하려고 합니다" 창이 뜨면 <b>허용</b></li>
        <li>사용 팁: 메모 제목에 <b>2-3</b> 같은 학급을 쓰거나, 시간표를 채워 두면 학급이 자동 지정됩니다</li></ol></details>
    </div>
` : '<p class="muted small">아이폰 기본 음성메모·메모 앱 자동 가져오기는 맥에서만 됩니다. 윈도우에서는 위 <b>휴대폰 연결 — QR 한 번</b>으로 쓰담 앱의 녹음·한 줄 메모를 받으세요.</p>') + `
    <div class="source">
      <div class="source-head"><h3>AirDrop · 퀵 셰어로 받기 <span class="badge blue">맥·윈도우</span> ${src.downloads.enabled ? '<span class="badge green">작동 중</span>' : ''}</h3>
        <label class="switch"><input type="checkbox" id="dl-on" ${src.downloads.enabled ? 'checked' : ''}> 사용</label></div>
      <p>휴대폰 쓰담 앱에서 <b>보내기 → AirDrop</b>(맥)이나 <b>퀵 셰어</b>(갤럭시 → 윈도우)로 보내면 <b>다운로드</b> 폴더에 들어온 <b>‘쓰담 …’ 파일</b>을 자동으로 가져옵니다. 맥에서는 AirDrop으로 받은 음성메모도 가져와요.
        다운로드 폴더의 다른 파일은 건드리지 않고, 원본은 그대로 남겨 둡니다. <span class="muted small">(지금까지 ${src.downloads.count}개)</span></p>
    </div>
    <div class="source">
      <div class="source-head"><h3>③ iCloud '쓰담 녹음' 폴더 / 단축어 ${src.inbox.exists ? '<span class="badge green">작동 중</span>' : ''}</h3>
        <button class="sm" id="inbox-open">${src.inbox.exists ? (IS_MAC ? 'Finder에서 열기' : '폴더 열기') : '폴더 만들기'}</button></div>
      <p>이 폴더에 들어온 오디오·텍스트(.txt)를 자동으로 가져옵니다. 아이폰 <b>단축어</b>로 '한 번 눌러 녹음 → 자동 저장' 버튼을 만들 때 사용합니다 (사용설명서 참고).</p>
      <p class="muted small" title="${esc(src.inbox.dir)}">${esc(prettyPath(src.inbox.dir))}</p>
    </div>`;
  const setVM = async (extra) => {
    const r = await api('/api/sources/voicememo', Object.assign({ enabled: $('#vm-on').checked }, extra || {}));
    if ($('#vm-on').checked && r.access === 'no_permission') toast('전체 디스크 접근 권한이 필요합니다. 안내를 따라 주세요.', true);
    renderSources();
  };
  $('#dl-on').onchange = async e => { await api('/api/settings', { downloads_import: e.target.checked ? '1' : '0', downloads_since: '' }); renderSources(); };
  if (!mac) { $('#inbox-open').onclick = async () => { await api('/api/inbox/create', {}); renderSources(); }; return; }
  $('#vm-on').onchange = () => setVM();
  if ($('#vm-perm')) $('#vm-perm').onclick = () => api('/api/open_privacy', { pane: 'fda' });
  if ($('#vm-save')) $('#vm-save').onclick = () => setVM({ since: $('#vm-since').value, keyword: $('#vm-kw').value }).then(() => toast('적용했습니다'));
  const setNT = async () => {
    try {
      const r = await api('/api/sources/notes', { enabled: $('#nt-on').checked, folder: $('#nt-folder').value }, { silent: true });
      if (r.found !== undefined) toast(`메모 앱 연결됨 — '${$('#nt-folder').value}' 폴더 메모 ${r.found}개`);
    } catch (e) {
      toast(e.message, true);
      if (/권한/.test(e.message)) api('/api/open_privacy', { pane: 'automation' });
    }
    renderSources();
  };
  $('#nt-on').onchange = setNT;
  $('#nt-save').onclick = setNT;
  $('#inbox-open').onclick = async () => { await api('/api/inbox/create', {}); renderSources(); };
}

async function runUpdate(u) {
  if (!confirmBox(`쓰담 ${u.latest} 버전으로 업데이트할까요?\n학생 기록은 그대로 유지되며, 업데이트 전에 자동 백업합니다.`)) return;
  modal(`<h2>업데이트 중…</h2><p>새 버전을 내려받아 설치하고 있습니다. 끝나면 화면이 자동으로 새로고침됩니다.</p>`);
  try { await api('/api/update/apply', {}); }
  catch (e) { closeModal(); return; }
  const target = u.latest;
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 1000));
    try { const v = await api('/api/version', undefined, { silent: true }); if (v.version === target) { location.reload(); return; } } catch (e) { /* 재시작 중 */ }
  }
  modal(`<h2>업데이트 확인 필요</h2><p>새 버전이 시작되지 않았습니다. 쓰담을 종료 후 다시 실행해 주세요.</p><div class="modal-actions"><button onclick="location.reload()">새로고침</button></div>`);
}

// 쓰담 플러스 이용권이 7일 안에 끝나면 맨 위에 연장 안내 (자동 결제 · 운영자는 제외, 닫으면 그날은 안 보임)
async function checkPlusRenew() {
  try {
    const p = await api('/api/plus?refresh=0', undefined, { silent: true });
    const u = p && p.loggedIn && p.sub;
    const b = $('#plus-banner');
    if (!u || !u.active || u.autoRenew || u.plan === 'staff' || (u.daysToEnd ?? 99) > 7) { b.classList.add('hidden'); return; }
    const key = 'plus-renew-hide-' + today();
    try { if (localStorage.getItem(key)) return; } catch (e) { /* */ }
    const end = new Date(u.endsAt).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });
    b.innerHTML = `<b>💜 쓰담 플러스가 ${u.daysToEnd ? u.daysToEnd + '일 뒤' : '오늘'}(${end}) 끝나요</b> 이용 기간이 끝나도 기존 무료 기능은 계속 쓸 수 있어요.
      <a class="btn sm primary" href="https://apps.seoriarts.com/sseudam/plus" target="_blank">구독·결제 관리 ↗</a> <button class="sm ghost" id="pb-x">닫기</button>`;
    b.classList.remove('hidden');
    $('#pb-x').onclick = () => { b.classList.add('hidden'); try { localStorage.setItem(key, '1'); } catch (e) { /* */ } };
  } catch (e) { /* 로그인 안 함 · 인터넷 없음 */ }
}

// 업데이트 안내 문구에 나온 '설정 → ○○'를 찾아 그 설정 칸으로 바로 가는 버튼을 단다
const SET_TAB = { me: '선생님', ai: 'AI', phone: '휴대폰', data: '백업·업데이트' };
function settingsTabsIn(notes) {
  const m = String(notes || '').match(/설정\s*→\s*[^:·,\n]+/g) || [];
  const tabs = m.map(x => /선생님/.test(x) ? 'me' : /AI/.test(x) ? 'ai' : /휴대폰/.test(x) ? 'phone' : /백업|업데이트/.test(x) ? 'data' : '').filter(Boolean);
  return [...new Set(tabs)].slice(0, 3);
}
function openSettingsTab(tab) {
  store('local', 'sseudam.settingsTab', tab);
  const b = $(`[data-stab="${tab}"]`);
  if (b) b.click(); else location.hash = '#/settings';
}

let updLater = '';   // '나중에'를 누른 버전은 이번에 켜 둔 동안 다시 띄우지 않음
async function checkUpdateBanner() {
  try {
    const v = await api('/api/version?notice=1', undefined, { silent: true });
    $('#ver-badge').textContent = 'v' + v.version;
    if (v.just_updated) {
      const j = v.just_updated, b0 = $('#update-banner');
      b0.innerHTML = `<b>${j.app ? '쓰담 앱이 새 버전으로 바뀌었어요 ✨' : `쓰담이 ${esc(j.from)} → ${esc(j.to)}으로 업데이트됐어요 ✨`}</b>
        ${j.url ? `<a href="${esc(j.url)}" target="_blank" rel="noopener">무엇이 바뀌었나요?</a>` : ''}
        ${settingsTabsIn(j.notes).map(t => `<button class="sm primary ub-tab" data-t="${t}">${SET_TAB[t]} 설정 열기</button>`).join(' ')} <button class="sm ghost" id="ub-x">닫기</button>
        ${j.notes ? `<div class="notes">${esc(j.notes)}</div>` : ''}`;
      b0.dataset.kind = 'done'; b0.classList.remove('hidden');
      $$('.ub-tab').forEach(x => x.onclick = () => { b0.classList.add('hidden'); openSettingsTab(x.dataset.t); });
      $('#ub-x').onclick = () => b0.classList.add('hidden');
      toast(j.app ? '새 버전으로 업데이트됐어요 ✨' : `새 버전 ${j.to}으로 업데이트됐어요 ✨`);
      return;
    }
    const u = await api('/api/update/check', undefined, { silent: true });
    const b = $('#update-banner');
    if (!u.available && b.dataset.kind === 'avail') b.classList.add('hidden');   // 그 사이 새 버전이 깔렸으면 '새 버전 나옴' 알림은 내림
    if (v.shell_outdated && !u.available) {
      b.innerHTML = `<b>새 쓰담 앱이 나왔어요 ✨</b> 키 없이 맥 안에서 학생을 나누는 AI가 들어 있어요. 기록은 그대로예요.
        <button class="sm primary" id="ub-app">지금 바꾸기</button> <button class="sm ghost" id="ub-x">나중에</button>`;
      b.classList.remove('hidden');
      $('#ub-x').onclick = () => b.classList.add('hidden');
      $('#ub-app').onclick = async () => {
        modal('<h2>새 앱 설치 중…</h2><p>잠시 후 쓰담이 새 창으로 다시 열립니다. 지금 이 창은 닫아도 됩니다.</p>');
        try { await api('/api/update/install_app', {}); } catch (e) { closeModal(); }
      };
      return;
    }
    if (u.available && u.latest !== updLater) {
      b.innerHTML = `<b>새 버전이 나왔습니다 (${esc(u.latest)}).</b> <button class="sm primary" id="ub-go">지금 업데이트</button> <button class="sm" id="ub-set">업데이트 설정 열기</button> <button class="sm ghost" id="ub-x">나중에</button>
        ${u.notes ? `<div class="notes">${esc(u.notes)}</div>` : ''}`;
      b.dataset.kind = 'avail'; b.classList.remove('hidden');
      $('#ub-go').onclick = () => runUpdate(u);
      $('#ub-set').onclick = () => openSettingsTab('data');
      $('#ub-x').onclick = () => { updLater = u.latest; b.classList.add('hidden'); };
    }
  } catch (e) { /* 오프라인 */ }
}

async function viewPrompts() {
  const d = await api('/api/prompts');
  view.innerHTML = `
    <div class="page-head"><div><h1>프롬프트 안내</h1><div class="muted">Gemini·ChatGPT 웹 화면에서 직접 쓸 때 복사해서 붙여넣는 문구입니다. API 키가 없어도 쓸 수 있습니다.</div></div></div>
    <div class="info-box" style="margin-bottom:16px"><b>가장 쉬운 방법</b>
      <ol><li>아래 <b>①</b>로 Gemini 'Gem'(또는 ChatGPT 'GPT')을 한 번만 만들어 둡니다.</li>
        <li>학생 화면에서 <b>관찰기록 복사</b> → 개인을 알아볼 수 있는 정보 제거 후 복사 → Gem에서 초안을 받아 학생 화면 편집창에 붙여넣기.</li>
        <li>설정 → 🧠 AI에서 <b>AI 없이</b>를 고르면, 녹음·학생 화면의 AI 버튼을 누를 때 명단·기록이 이미 채워진 프롬프트가 자동으로 나와요.</li></ol>
      <p class="small muted" style="margin:6px 0 0">아래 문구의 <b>[대괄호]</b> 부분만 실제 내용으로 바꾸면 됩니다. 설정의 바이트 한도·추가 지침이 반영되어 있습니다.</p></div>
    ${d.templates.map((t, i) => `<div class="card">
      <div class="section-title"><h2>${esc(t.title)}</h2><button class="primary sm p-copy" data-i="${i}">프롬프트 복사</button></div>
      <p class="muted small" style="margin-top:-4px">${esc(t.when)}</p>
      <ol class="small">${t.steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol>
      <details><summary class="small">프롬프트 내용 보기</summary><textarea class="prompt-box" readonly style="max-height:340px;margin-top:8px">${esc(t.prompt)}</textarea></details>
    </div>`).join('')}`;
  $$('.p-copy').forEach(b => b.onclick = () => copyText(d.templates[+b.dataset.i].prompt));
}

// ───────────────────────── 첫 실행 안내 ─────────────────────────

// ───────────────────────── 선생님 정보 (설정 · 첫 실행 · 이미 쓰던 분께 한 번) ─────────────────────────
const SIDO = ['서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종', '경기', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주', '해외'];
const PRIVACY_URL = 'https://apps.seoriarts.com/sseudam-privacy';
function profileOptions(org) {
  const all = ['유아', '초등학교', '중학교', '고등학교', '특수학교', '성인·기타', '복수 대상', '직접 입력'];
  const configs = {
    '학교': ['학교 이름', '예: 쓰담초등학교', '가르치는 대상', all, '담임 여부', ['담임', '비담임'], '담당 과목', '예: 국어 · 수학 · 통합교과', '맡은 학년', '예: 1학년 · 2, 3학년'],
    '유치원·어린이집': ['유치원·어린이집 이름', '예: 쓰담어린이집', '담당 영유아', ['영아', '유아', '영아·유아 혼합', '직접 입력'], '반 담당 여부', ['반 담당', '보조·지원'], '담당 활동', '예: 놀이 · 언어 · 신체활동', '담당 연령', '예: 만 2세 · 만 4~5세'],
    '학원·교습소': ['학원·교습소 이름', '예: 쓰담수학학원', '수강생 대상', all, '반 운영 방식', ['담당 반 있음', '개별 지도'], '강의 과목·분야', '예: 수학 · 영어회화 · 피아노', '학년·수준', '예: 중2 · 고1 · 기초반'],
    '과외': ['활동 이름 (선택)', '예: 쓰담수학 · 개인 과외', '지도 대상', all, '지도 방식', ['그룹 과외', '개인 과외'], '지도 과목·분야', '예: 수학 · 영어 · 논술', '학년·수준', '예: 고2 · 성인 초급'],
    'PT·필라테스': ['센터·스튜디오 이름', '예: 쓰담필라테스', '회원 대상', ['아동', '청소년', '성인', '시니어', '복수 대상', '직접 입력'], '지도 방식', ['그룹 수업', '개인 레슨'], '운동·지도 분야', '예: PT · 필라테스 · 요가', '연령·운동 수준', '예: 30~40대 · 입문 · 중급'],
    '방과후·돌봄': ['학교·기관 이름', '예: 쓰담돌봄센터', '참여 대상', all, '반·프로그램 담당', ['담당 반 있음', '개별 지원'], '담당 프로그램', '예: 미술 · 독서 · 놀이', '학년·연령', '예: 초1~2 · 만 6세'],
  };
  return configs[org] || ['소속 이름 (선택)', '예: 기관·활동 이름', '참여 대상', all, '운영 방식', ['그룹·반 담당', '개별 지도'], '담당 분야', '예: 교육 · 예술 · 상담 · 운동', '연령·수준', '예: 청소년 · 성인 · 초급'];
}
function bindProfile(root, p) {
  const q = id => root.querySelector('#' + p + id);
  if (!q('org_type')) return;
  const update = (changed = false) => {
    const c = profileOptions(q('org_type').value);
    const input = (id, label, placeholder) => { const el = q(id); el.previousElementSibling.textContent = label; el.placeholder = placeholder; };
    input('school_name', c[0], c[1]); input('teacher_subject', c[6], c[7]); input('teacher_grades', c[8], c[9]);
    const level = q('school_level'), old = level.value;
    const values = [...c[3]];
    if (!changed && old && !values.includes(old)) values.push(old);
    level.previousElementSibling.textContent = c[2];
    level.innerHTML = [['', '고르기'], ...values.map(x => [x, x])].map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join('');
    level.value = values.includes(old) ? old : '';
    const role = q('homeroom'), prior = role.value;
    role.previousElementSibling.textContent = c[4];
    role.innerHTML = [['', '고르기'], ['1', c[5][0]], ['0', c[5][1]], ['mixed', '둘 다'], ['other', '기타']].map(([v, n]) => `<option value="${v}">${n}</option>`).join('');
    role.value = changed ? '' : prior;
    const custom = q('school_level_custom');
    custom.closest('label').style.display = level.value === '직접 입력' ? '' : 'none';
  };
  q('org_type').addEventListener('change', () => update(true));
  q('school_level').addEventListener('change', () => { q('school_level_custom').closest('label').style.display = q('school_level').value === '직접 입력' ? '' : 'none'; });
  update();
}
/** p = id 앞에 붙일 말 (설정은 '' → id 가 곧 설정 이름) */
function profileFields(s, p) {
  const sel = (id, opts, v) => `<select id="${p}${id}">${opts.map(([k, n]) => `<option value="${esc(k)}" ${String(v || '') === k ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
  const f = (label, html) => `<label class="field"><span>${label}</span>${html}</label>`;
  const inp = (id, v, ph, extra = '') => `<input id="${p}${id}" value="${esc(v || '')}" placeholder="${ph}" ${extra}>`;
  // 2열 격자: 칸 높이를 모두 맞추고 줄을 가지런히 (학교 · 유치원 · 학원 선생님 모두)
  return `<div class="pf-grid">
      ${f('이름', inp('teacher_name', s.teacher_name, '예: 김쓰담'))}
      ${f('이메일', inp('contact_email', s.contact_email || s.plus_email, '안내를 받을 주소', 'type="email"'))}
      ${f('소속 유형', sel('org_type', [['', '고르기'], ['학교', '학교'], ['유치원·어린이집', '유치원 · 어린이집'], ['학원·교습소', '학원 · 교습소'], ['과외', '과외 (개인)'], ['PT·필라테스', 'PT · 필라테스 · 운동'], ['방과후·돌봄', '방과후 · 돌봄'], ['기타 기관', '기타 기관']], s.org_type))}
      ${f('소속 이름', inp('school_name', s.school_name, '예: 쓰담고등학교 · 쓰담수학학원'))}
      ${f('지역 (시·도)', sel('region_sido', [['', '고르기']].concat(SIDO.map(x => [x, x])), s.region_sido))}
      ${f('시·군·구', inp('region_sigungu', s.region_sigungu, '예: 파주시'))}
      ${f('가르치는 대상', sel('school_level', [...new Set(['', ...profileOptions(s.org_type)[3], s.school_level || ''])].map(x => [x, x || '고르기']), s.school_level || ''))}
      ${f('담임 · 반 담당', sel('homeroom', [['', '고르기'], ['1', '맡고 있어요'], ['0', '안 맡아요'], ['mixed', '둘 다'], ['other', '기타']], s.homeroom))}
      ${f('담당 과목', inp('teacher_subject', s.teacher_subject, '예: 국어 (초안의 기본 과목)'))}
      ${f('맡은 학년 · 연령', inp('teacher_grades', s.teacher_grades, '예: 2학년 · 1, 3 · 만 5세'))}
      ${f('대상 직접 입력', inp('school_level_custom', s.school_level_custom, '예: 검정고시 준비생 · 다문화 학습자'))}
      ${f('휴대폰 (선택)', inp('phone', s.phone, '연락이 필요할 때만 써요', 'inputmode="tel"'))}
    </div>
    <label class="check" style="margin-top:12px"><input type="checkbox" id="${p}share_info" ${s.share_info === '1' ? 'checked' : ''}> <span><b>개인정보 수집·이용 동의</b> — 위 정보를 쓰담 운영(문제 해결·안내, 쓰담 플러스 계정 연결, 사용자 통계)에 보내요. 지원사업 보고에는 이름 없이 합계 숫자로만 써요. <a href="${PRIVACY_URL}" target="_blank">자세히</a></span></label>
    <label class="check" style="margin-top:4px"><input type="checkbox" id="${p}marketing_ok" ${s.marketing_ok === '1' ? 'checked' : ''}> <span>(선택) 새 기능 · 지원 사업 · 연수 소식 받기</span></label>
    <p class="small muted" style="margin:4px 0 0">동의하지 않아도 쓰담은 똑같이 다 쓸 수 있어요. 학생 이름·기록·녹음은 보내지 않아요.</p>`;
}
function readProfile(root, p) {
  const q = id => root.querySelector('#' + p + id);
  if (!q('teacher_name')) return {};
  const v = id => (q(id).value || '').trim();
  return {
    teacher_name: v('teacher_name'), contact_email: v('contact_email'), org_type: v('org_type'), school_name: v('school_name'), school_level: v('school_level'), school_level_custom: v('school_level_custom'),
    region_sido: v('region_sido'), region_sigungu: v('region_sigungu'), teacher_subject: v('teacher_subject'), teacher_grades: v('teacher_grades'),
    homeroom: v('homeroom'), phone: v('phone'), share_info: q('share_info').checked ? '1' : '0', marketing_ok: q('marketing_ok').checked ? '1' : '0',
  };
}
/** 이미 쓰던 선생님께 한 번만: 정보 적기 (건너뛰면 다시 안 물음) */
function askProfile(s) {
  modal(`<h2>선생님 정보를 알려 주세요</h2>
    <p class="muted" style="margin-top:-4px">쓰담을 더 잘 만들고, 문제가 생겼을 때 도와드리려고 여쭤요. 모두 선택이고, 나중에 설정 → 선생님에서 바꿀 수 있어요.</p>
    ${profileFields(s, 'ap-')}
    <div class="modal-actions"><button id="ap-skip" class="ghost">다음에 (다시 묻지 않기)</button><button class="primary" id="ap-save">저장</button></div>`, box => {
    bindProfile(box, 'ap-');
    $('#ap-skip', box).onclick = async () => { await api('/api/settings', { profile_asked: '1' }); closeModal(); };
    $('#ap-save', box).onclick = async () => {
      await api('/api/settings', Object.assign(readProfile(box, 'ap-'), { profile_asked: '1' }));   // 저장하면 서버가 바로 한 번 보냄
      closeModal(); toast('고맙습니다 ✓'); updateModeBadge();
    };
  });
}

async function maybeOnboard() {
  const s = await api('/api/settings', undefined, { silent: true }).catch(() => null);
  if (s && s.onboarded === '1') {
    // 이미 쓰던 선생님: 정보를 아직 안 적었으면 한 번만 물어봄
    if (s.profile_asked !== '1' && s.share_info !== '1') setTimeout(() => { if ($('#modal').classList.contains('hidden')) askProfile(s); }, 2500);
    return;
  }
  if (!s) return;
  await loadClasses();
  if (state.classes.length) { api('/api/settings', { onboarded: '1' }); return; }
  showOnboarding(s);
}

// 첫 실행 안내에서 쓰는 «여러 개 적기» 예시 (쉼표로 나눠 적음)
const OB_NAME_EX = { '유아반': '예: 해바라기반, 장미반', '학원·과외': '예: 중2 수학 A반, 고1 영어 과외',
  'PT·필라테스': '예: 개인 PT, 오전 그룹 필라테스', '기타': '예: 방과후 코딩반, 독서 모둠' };
/** 소속 유형 → 학교 밖 학급 유형. 학교(또는 안 고름)면 '' */
function obOrgKind(org) {
  const o = org || '';
  return o.startsWith('유치원') ? '유아반' : (o.startsWith('학원') || o === '과외') ? '학원·과외' : o.startsWith('PT') ? 'PT·필라테스'
    : (o.startsWith('방과후') || o === '기타 기관') ? '기타' : '';
}
/** 2단계에 적은 것 → { make: 만들 학급 목록, error: 못 만들 때 보여 줄 말 }. 화면 없이 시험할 수 있게 따로 뺌.
 *  반은 «2-3» · «2학년 3반» 둘 다 받는다. 적었는데 못 알아본 칸은 조용히 버리지 않고 알려 준다. */
function obClassesFrom(v, kind) {
  const mk = [];
  if (kind) {
    const seen = new Set();
    String(v.names || '').split(/[,，\n]/).map(x => x.trim()).filter(Boolean).forEach(n => { if (!seen.has(n)) { seen.add(n); mk.push({ kind, subject: n }); } });
    return { make: mk, error: mk.length ? '' : '이름을 하나 이상 적어 주세요' };
  }
  const pairs = t => { const out = []; String(t || '').replace(/(\d+)\s*(?:-|학년)\s*(\d+)/g, (m, g, c) => { out.push([+g, +c]); return m; }); return out; };
  const subj = String(v.subj || '').trim(), seen = new Set();
  const classesText = String(v.classes || '').trim(), homeText = String(v.home || '').trim(), club = String(v.club || '').trim();
  if (v.subjOn !== false) {
    const ps = pairs(classesText);
    if (classesText && !ps.length) return { make: [], error: '수업하는 반은 2-1, 2-3 처럼 학년-반으로 적어 주세요' };
    ps.forEach(([g, c]) => { const k = g + '-' + c; if (!seen.has(k)) { seen.add(k); mk.push({ kind: '교과', grade: g, class_no: c, subject: subj }); } });
  }
  if (v.homeOn && homeText) {
    const home = pairs(homeText)[0];
    if (!home) return { make: [], error: '담임 학급은 2-3 처럼 학년-반으로 적어 주세요' };
    mk.push({ kind: '담임', grade: home[0], class_no: home[1] });
  }
  if (v.clubOn && club) mk.push({ kind: '동아리', subject: club });
  return { make: mk, error: mk.length ? '' : '학급을 하나 이상 적어 주세요 (예: 2-3)' };
}

function showOnboarding(s) {
  const { year: y, semester: sem } = currentTerm();
  // 단계를 오가도 적은 것이 남도록 값은 여기에 모아 둔다
  const st = { step: 1, profile: null, v: { subjOn: true, subj: s.teacher_subject || '' } };
  const kindNow = () => obOrgKind(st.profile ? st.profile.org_type : s.org_type);
  const steps = {
    1: () => `<h2>👋 쓰담에 오신 것을 환영합니다</h2><p style="margin:-4px 0 8px;color:var(--accent);font-weight:600">말로 담고, 글로 씁니다</p>
      <p class="muted">수업·상담 중 말로 남긴 관찰을 학생별로 모아, 학기말 세특·행동특성·창체 초안을 빠르게 만드는 도구입니다. 몇 가지만 정하면 바로 시작할 수 있어요.</p>
      <h3 style="margin:14px 0 4px">선생님 정보 <span class="small muted">(모두 선택 · 비워 두고 넘어가도 돼요)</span></h3>
      ${profileFields(Object.assign({}, s, st.profile || {}), 'ob-')}`,
    2: () => {
      const kind = kindNow(), v = st.v;
      if (kind) return `<h2>어떤 ${kind === 'PT·필라테스' ? '수업' : '반'}을 맡고 계신가요?</h2>
        <p class="muted">이름을 적으면 바로 만들어 둘게요. 여러 개면 쉼표로 나눠 적어 주세요. (나중에 학급·학생 메뉴에서 더 추가할 수 있어요)</p>
        <label class="field"><span>${NAME_KIND[kind][0]}</span><input id="ob-names" value="${esc(v.names || '')}" placeholder="${OB_NAME_EX[kind]}"></label>
        <p class="help">${KIND_HELP[kind]}</p>`;
      return `<h2>어떤 기록을 쓰시나요?</h2><p class="muted">해당하는 칸만 적어 주세요. 학급이 자동으로 만들어집니다. (나중에 학급·학생 메뉴에서 더 추가할 수 있어요)</p>
      <div class="source"><label class="check"><input type="checkbox" id="ob-subj-on" ${v.subjOn !== false ? 'checked' : ''}> <b>교과 세특</b> — 수업하는 반</label>
        <div class="row" style="margin-top:8px"><label class="field"><span>과목</span><input id="ob-subj" value="${esc(v.subj || '')}" placeholder="예: 국어"></label>
          <label class="field" style="flex:2"><span>수업하는 반 (쉼표로)</span><input id="ob-classes" value="${esc(v.classes || '')}" placeholder="예: 2-1, 2-3, 2-5"></label></div></div>
      <div class="source"><label class="check"><input type="checkbox" id="ob-home-on" ${v.homeOn ? 'checked' : ''}> <b>담임</b> — 행동특성 및 종합의견 · 자율·자치 · 진로 · 개인별 세특</label>
        <div class="row" style="margin-top:8px"><label class="field"><span>담임 학급</span><input id="ob-home" value="${esc(v.home || '')}" placeholder="예: 2-3"></label><span></span></div></div>
      <div class="source"><label class="check"><input type="checkbox" id="ob-club-on" ${v.clubOn ? 'checked' : ''}> <b>동아리</b> — 동아리활동 특기사항</label>
        <div class="row" style="margin-top:8px"><label class="field"><span>동아리 이름</span><input id="ob-club" value="${esc(v.club || '')}" placeholder="예: 로봇탐구반"></label><span></span></div></div>`;
    },
    3: () => `<h2>✨ 한 번에 준비할게요</h2>
      <p class="muted">아래 버튼 하나면 끝이에요. 받는 동안 바로 쓰기 시작해도 되고, 다 받으면 알아서 켜져요.</p>
      <div class="source" style="line-height:1.9">
        ✓ <b>받아쓰기</b> — 녹음을 이 컴퓨터 안에서 글자로 바꿔요 (받는 파일 550MB)<br>
        ✓ <b>학생별로 나누기</b> — <span id="ob-ai-pick">확인하는 중…</span><br>
        ✓ <b>자동 업데이트</b> — 새 버전이 나오면 쉬는 틈에 알아서
      </div>
      <p class="help">세특 초안은 플러스에서 바로 만들거나, 무료로 프롬프트를 복사해 외부에서 작성한 뒤 결과를 붙여넣어 저장해요.</p>`,
  };
  // 지금 화면에 적힌 것을 st 에 옮겨 둔다 (이전 · 다음 어느 쪽으로 가든)
  const keep = box => {
    if (st.step === 1) st.profile = readProfile(box, 'ob-');
    if (st.step === 2) {
      const val = id => ($('#' + id, box) ? $('#' + id, box).value : undefined), on = id => ($('#' + id, box) ? $('#' + id, box).checked : undefined);
      if ($('#ob-names', box)) st.v.names = val('ob-names');
      else Object.assign(st.v, { subjOn: on('ob-subj-on'), subj: val('ob-subj'), classes: val('ob-classes'), homeOn: on('ob-home-on'), home: val('ob-home'), clubOn: on('ob-club-on'), club: val('ob-club') });
    }
  };
  const render = () => {
    modal(`<div class="small muted" style="margin-bottom:6px">${st.step} / 3</div>${steps[st.step]()}
      <div class="modal-actions">${st.step > 1 ? '<button id="ob-back">이전</button>' : '<button id="ob-skip" class="ghost">건너뛰기</button>'}
        <button class="primary" id="ob-next">${st.step === 3 ? '✨ 한 번에 준비하기' : '다음'}</button></div>`, box => {
      if (st.step === 1) bindProfile(box, 'ob-');
      if (st.step === 2) {
        // 칸에 적기 시작하면 그 줄의 체크가 저절로 켜진다 — 적어 놓고 체크를 놓쳐 버려지는 일이 없게
        [['ob-home', 'ob-home-on'], ['ob-club', 'ob-club-on'], ['ob-classes', 'ob-subj-on']].forEach(([inp, chk]) => {
          const i = $('#' + inp, box), c = $('#' + chk, box);
          if (i && c) i.addEventListener('input', () => { if (i.value.trim()) c.checked = true; });
        });
      }
      if (st.step === 3) api('/api/ai/state', undefined, { silent: true }).then(a => {
        st.aiPick = a.apple.state === 'ready' ? 'apple' : 'manual';
        $('#ob-ai-pick', box).textContent = st.aiPick === 'apple' ? '이 컴퓨터의 AI로 나눠요 (따로 설치할 것 없음)' : '이름이 나온 곳을 기준으로 나눠요';
      }).catch(() => { st.aiPick = 'manual'; if ($('#ob-ai-pick', box)) $('#ob-ai-pick', box).textContent = '이름이 나온 곳을 기준으로 나눠요'; });
      if ($('#ob-skip', box)) $('#ob-skip', box).onclick = async () => { await api('/api/settings', { onboarded: '1' }); closeModal(); };
      if ($('#ob-back', box)) $('#ob-back', box).onclick = () => { keep(box); st.step--; render(); };
      $('#ob-next', box).onclick = async () => {
        keep(box);
        if (st.step === 1) { st.level = st.profile.school_level; st.name = st.profile.teacher_name; }
        if (st.step === 2) {
          const kind = kindNow(), res = obClassesFrom(st.v, kind);
          if (res.error) return toast(res.error, true);
          st.make = res.make; st.kind = kind;
          if (!kind) st.subject = String(st.v.subj || '').trim();
        }
        if (st.step === 3) {
          const key = '';
          $('#ob-next', box).disabled = true; $('#ob-next', box).textContent = '준비하는 중…';
          // 선생님 정보(1단계) + 2단계에서 고른 과목·담임
          const pf = st.profile || {};
          const vals = Object.assign({}, pf, { onboarded: '1', profile_asked: '1', teacher_subject: pf.teacher_subject || st.subject || '',
            homeroom: pf.homeroom || (st.make.some(c => c.kind === '담임') ? '1' : ''), auto_update: '1', auto_process: '1' });
          if (key) vals.gemini_api_key = key;
          await api('/api/settings', vals);
          let firstId = null;
          for (const c of st.make) {
            const r = await api('/api/classes/save', Object.assign({ year: y, semester: sem }, c));
            if (firstId == null && r && r.id) firstId = r.id;
          }
          // 받아쓰기 모델 + AI를 한 번에 (실패해도 계속)
          await api('/api/whisper/download', { id: 'turbo-q5' }, { silent: true }).catch(() => null);
          let pick = key ? 'gemini' : (st.aiPick || 'manual');
          for (const c of [pick, 'apple', 'manual']) {
            try { await api('/api/ai/choose', { choice: c }, { silent: true }); pick = c; break; } catch (e) { /* 다음 후보 */ }
          }
          closeModal(); updateModeBadge();
          toast(`준비됐어요! ${st.make.length > 1 ? '학급마다 ' : ''}${whoWord(st.kind || '교과')} 명단을 붙여넣어 주세요 ✨`);
          await loadClasses();
          // 맨 먼저 적은 학급(교과 → 담임 → 동아리 순)으로 — 목록 정렬 순서와 상관없이
          const first = state.classes.find(c => c.id === firstId) || state.classes[0];
          location.hash = first ? '#/class/' + first.id : '#/classes';
          return;
        }
        st.step++; render();
      };
    });
  };
  render();
}

async function updateModeBadge() {
  const s = await api('/api/settings', undefined, { silent: true }).catch(() => null);
  if (!s) return;
  state.settings = s;
  const dot = c => `<span style="color:var(--${c})">●</span> `;
  $('#mode-badge').innerHTML = dot('green') + (s.active_seg === 'apple' ? '기기 내 기록 정리' : '이름 기준 기록 정리') + ' · ' + (s.active_draft === 'gemini' ? '플러스 초안' : '외부 초안 붙여넣기');
}

async function updatePending() {
  try {
    const d = await api('/api/dashboard', undefined, { silent: true });
    const p = $('#nav-pending');
    p.textContent = d.totals.pending_review; p.classList.toggle('hidden', !d.totals.pending_review);
  } catch (e) { /* */ }
}

$('#btn-quit').onclick = async () => {
  if (!confirmBox((unsavedText() || modalHasTyped() ? '저장하지 않은 글이 있어요. ' : '') + '쓰담을 종료할까요? (진행 중인 AI 작업은 중단됩니다)')) return;
  quitting = true;
  try { await api('/api/shutdown', {}); } catch (e) { /* */ }
  document.body.innerHTML = '<div class="empty"><h2>종료했어요</h2><p>이 창은 닫아도 돼요. 다시 쓰려면 쓰담을 열어 주세요.</p></div>';
};

document.addEventListener('focusout', () => {
  if (refreshPending && $('#modal').classList.contains('hidden')) {
    setTimeout(() => {
      if (!refreshPending || !$('#modal').classList.contains('hidden')) return;   // 그 사이 이미 다시 그렸거나 창이 열렸다
      const ae = document.activeElement;
      // 설정 → AI 칸(쓰담 플러스 로그인 등) 안에서 옮겨 다니는 중이면 새로 그리지 않음
      if (ae && ae.closest && ae.closest('#ai-detail, #ai-tiles')) return;
      if (!ae || !(ae.dataset && ae.dataset.dirty)) { refreshPending = false; router(true); }
    }, 200);
  }
});

if (navigator.userAgent.includes('SeteukApp')) document.documentElement.classList.add('native');
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => e.preventDefault());

updateModeBadge();
checkUpdateBanner();
setInterval(checkUpdateBanner, 30 * 60 * 1000);   // 켜 둔 채로 업데이트돼도 알림이 맞게 바뀌게
checkPlusRenew();
setInterval(checkPlusRenew, 6 * 3600 * 1000);
maybeOnboard();
updatePending();
setInterval(updatePending, 30000);
router(false);
pollJobs();


// 휴대폰·다른 기기와 글 기록 맞추기 (녹음은 빼고 학급·학생·관찰기록·초안만)
async function renderTextSync() {
  const box = $('#ts-box'); if (!box) return;
  const st = await api('/api/sync/text');
  const on = st.state !== '꺼짐';
  const last = st.last ? new Date(st.last * 1000).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) : '';
  const badge = st.state === '정상' ? '<span class="badge green">작동 중</span>' : st.state === '오류' ? '<span class="badge red">오류</span>' : '';
  box.innerHTML = `<div class="source-head"><h3>휴대폰과 기록 맞추기 <span class="badge blue">글만 · 녹음 제외</span> ${badge}</h3>
      <label class="switch"><input type="checkbox" id="ts-on" ${on ? 'checked' : ''}> 사용</label></div>
    <p>같은 Apple ID의 아이폰·아이패드 쓰담과 <b>학급·학생 명단·학생별 기록·초안</b>을 주고받습니다. 맥에서 정리하면 폰에서도 보이고, 폰에서 고친 것도 맥에 들어와요. 녹음 파일은 오가지 않아요.</p>
    <p class="muted small">${st.state === 'iCloud 쓰담 폴더 없음' ? '아이폰에 쓰담 앱을 설치하고 한 번 열면 iCloud 폴더가 생겨요.' :
      st.state === '정상' ? `마지막으로 맞춘 시각 ${last}${st.devices && st.devices.length ? ' · 함께 쓰는 기기: ' + st.devices.map(esc).join(', ') : ' · 아직 다른 기기 없음'}` :
      st.state === '오류' ? '오류: ' + esc(st.error || '') : esc(st.state || '')}</p>`;
  $('#ts-on').onchange = async e => { await api('/api/sync/text', { enabled: e.target.checked }); renderTextSync(); };
}
