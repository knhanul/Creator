/**
 * Gemini 입력창 + 메뉴 도구 모드(동영상/이미지/음악) 전환 테스트 — jsdom 모형.
 * ⚠ 실제 gemini.google.com DOM 검증이 아닙니다.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { installGeminiSimulator } from '../fixtures/gemini-dom/gemini-simulator.mjs';

const root = resolve(import.meta.dirname, '..');
const html = readFileSync(join(root, 'fixtures/gemini-dom/gemini-like.html'), 'utf8');
const selectorsSrc = readFileSync(join(root, 'extension/gemini-selectors.js'), 'utf8');
const domSrc = readFileSync(join(root, 'extension/gemini-dom.js'), 'utf8');

const FAST = { pollMs: 15, sendEnableWaitMs: 300, sendConfirmTimeoutMs: 400, firstResponseTimeoutMs: 1500, stableMs: 120, maxWaitMs: 3000, progressThrottleMs: 30, toolModeWaitMs: 300, newChatWaitMs: 300 };
const marker = '[GOMO 요청 testdummy12 · 이 줄은 답변에 쓰지 마세요]';

function setup(simOpts = {}, extraHtml = html, timing = FAST) {
  const dom = new JSDOM(extraHtml, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://gemini.google.com/app' });
  const win = dom.window;
  win.eval(selectorsSrc); win.eval(domSrc);
  const sim = simOpts === null ? null : installGeminiSimulator(win, { intro: '확인', ...simOpts });
  const g = win.GomoGeminiDom.createGeminiDom({ doc: win.document, win, timing });
  return { win, doc: win.document, g, sim };
}

let checks = 0;
async function test(label, fn) {
  try { await fn(); checks++; console.log('PASS', label); }
  catch (e) { console.error('FAIL', label, e); process.exitCode = 1; }
}

await test('진단: 입력창 + 버튼은 잡히고, 사이드바 이미지/+ 새 노트북은 도구 버튼으로 쓰지 않음', async () => {
  const { g, doc } = setup();
  const r = g.probe();
  assert.equal(r.summary.toolMenuButton, 'button[data-test-id="open-tools-button"]');
  assert.equal(r.summary.activeToolMode, null);
  const area = g.findComposerArea();
  assert.ok(area && area.classList.contains('input-area'));
  const plus = g.findToolMenuButton(area);
  assert.equal(plus.el.getAttribute('data-test-id'), 'open-tools-button');
  assert.notEqual(plus.el.getAttribute('data-test-id'), 'sidebar-new-notebook');
  assert.ok(doc.querySelector('[data-test-id="sidebar-image"]'));
  assert.ok(doc.querySelector('[data-test-id="sidebar-new-notebook"]'));
  assert.equal(g.targetModeForStage('video'), 'video');
  assert.equal(g.targetModeForStage('image'), 'image');
  assert.equal(g.targetModeForStage('music'), 'music');
  assert.equal(g.targetModeForStage('analysis'), null);
  assert.equal(g.targetModeForStage('prompts'), null);
  assert.equal(g.targetModeForStage('source'), null);
});

await test('video 요청은 도구 메뉴를 열지 않고 기존 대화에 프롬프트를 전송', async () => {
  const { g, sim, doc } = setup();
  const history = doc.getElementById('chat-history');
  history.innerHTML = '<user-query>이전 대화</user-query><model-response>기존 맥락</model-response>';
  const r = await g.submit({ prompt: '정원 산책 장면', marker, stage: 'video' });
  assert.equal(r.sendState, 'sent', r.message);
  assert.equal(sim.plusClicks, 0, '동영상 모드를 선택하면 새 대화가 열리므로 메뉴를 누르지 않음');
  assert.deepEqual(sim.menuItemClicks, []);
  assert.equal(sim.newChatConfirmClicks, 0);
  assert.equal(sim.clicks, 1);
  assert.ok(sim.sentTexts[0].includes('정원 산책 장면'));
  assert.equal(sim.sentTexts[0].includes('이전 대화'), false);
  assert.equal(history.querySelectorAll('user-query').length, 2, '기존 대화에 새 질문이 이어져야 함');
  assert.match(history.textContent, /기존 맥락/);
  assert.equal(doc.querySelector('.new-chat-confirm, [data-test-id="confirm-new-chat"]'), null);
});

await test('이미 동영상 칩이 켜져 있어도 video 요청은 현재 대화와 모드를 유지', async () => {
  const { g, sim } = setup({ initialToolMode: 'video' });
  assert.equal(g.readActiveToolMode().mode, 'video');
  const r = await g.submit({ prompt: '같은 장면 다시', marker, stage: 'video' });
  assert.equal(r.sendState, 'sent', r.message);
  assert.equal(sim.plusClicks, 0, '이미 켜져 있으면 + 를 누르지 않음');
  assert.deepEqual(sim.menuItemClicks, []);
  assert.equal(sim.toolMode, 'video');
  assert.equal(sim.clicks, 1);
});

await test('동영상 칩이 켜진 상태에서 image 요청 → 동영상 칩 해제 → 이미지 만들기 선택 후 전송', async () => {
  const { g, sim, doc } = setup({ initialToolMode: 'video' });
  const r = await g.submit({ prompt: '정원 정지 컷', marker, stage: 'image' });
  assert.equal(r.sendState, 'sent', r.message);
  assert.ok(sim.chipDismisses + sim.menuItemClicks.filter((x) => x === '동영상 만들기').length >= 1, '동영상 칩을 해제해야 함');
  assert.ok(sim.menuItemClicks.includes('이미지 만들기'), '이미지 만들기를 선택해야 함');
  assert.equal(sim.toolMode, 'image');
  assert.equal(sim.clicks, 1);
  assert.equal(sim.sidebarClicks, 0);
  assert.match((doc.querySelector('[data-test-id="tool-chip"]')?.textContent || ''), /이미지/);
});

await test('동영상 칩이 켜진 상태에서 일반 텍스트(analysis/prompts) 요청 → 칩 해제 후 전송', async () => {
  const { g, sim, doc } = setup({ initialToolMode: 'video' });
  const r = await g.submit({ prompt: '이 작품을 분석해 주세요', marker, stage: 'analysis' });
  assert.equal(r.sendState, 'sent', r.message);
  assert.equal(sim.toolMode, null);
  assert.equal(sim.clicks, 1);
  assert.ok(!doc.querySelector('[data-test-id="tool-chip"]') || doc.querySelector('.tool-chips').hidden);
  assert.equal(g.readActiveToolMode().mode, null);

  const { g: g2, sim: sim2 } = setup({ initialToolMode: 'video' });
  const r2 = await g2.submit({ prompt: '프롬프트를 만들어 주세요', marker, stage: 'prompts' });
  assert.equal(r2.sendState, 'sent', r2.message);
  assert.equal(sim2.toolMode, null);
  assert.equal(sim2.clicks, 1);
});

await test('video 요청은 동영상 메뉴가 없어도 현재 대화에 전송하고, 명시적 모드 선택은 실패 처리', async () => {
  const { g, sim, doc } = setup({ noVideoMenu: true });
  const r = await g.submit({ prompt: '영상을 만들어 주세요', marker, stage: 'video' });
  assert.equal(r.sendState, 'sent', r.message);
  assert.equal(sim.clicks, 1);
  assert.equal(sim.sentTexts.length, 1);
  const mode = await g.ensureToolMode('video');
  assert.equal(mode.ok, false, '명시적인 도구 선택은 실제 메뉴가 없으면 실패해야 함');
  assert.equal(mode.toolModeReason, 'item_not_found');
  assert.equal((doc.querySelector('rich-textarea [contenteditable]').textContent || '').trim(), '');
  assert.equal(doc.querySelector('.cdk-overlay-pane, [role="menu"], .gemini-tools-panel, .custom-popup'), null, '실패 후에도 메뉴는 닫혀야 함');
});

await test('사이드바에 이미지와 + 새 노트북이 있어도 입력창 쪽 + 만 정확히 선택', async () => {
  const { g, sim, doc } = setup();
  const r = await g.submit({ prompt: '음악 한 곡', marker, stage: 'music' });
  assert.equal(r.sendState, 'sent', r.message);
  assert.equal(sim.sidebarClicks, 0);
  assert.ok(sim.plusClicks >= 1);
  assert.deepEqual(sim.menuItemClicks, ['음악 만들기']);
  assert.equal(sim.toolMode, 'music');
  const plus = g.findToolMenuButton(g.findComposerArea());
  assert.ok(plus.el.closest('.input-area'));
  assert.ok(!plus.el.closest('aside, nav'));
  assert.equal(doc.querySelector('[data-test-id="sidebar-new-notebook"]').getAttribute('aria-label'), '+ 새 노트북');
});

await test('image 요청에서 이미지 만들기 메뉴가 없어도 이전 칩이 없으면 부드럽게 전송(폴백)', async () => {
  const { g, sim } = setup({ noImageMenu: true });
  const r = await g.submit({ prompt: '정원 그림', marker, stage: 'image' });
  assert.equal(r.sendState, 'sent', r.message);
  assert.equal(sim.clicks, 1);
  assert.equal(sim.toolMode, null);
});

await test('image 요청인데 동영상 칩 해제에 실패하면 전송하지 않음', async () => {
  const { g, sim, doc } = setup({ initialToolMode: 'video', noVideoMenu: true });
  // 칩/닫기 클릭이 무시되고, 메뉴에도 '동영상 만들기'가 없어 토글 해제도 실패
  const frozen = doc.querySelector('[data-test-id="tool-chip"]');
  frozen.addEventListener('click', (e) => { e.stopImmediatePropagation(); e.preventDefault(); }, true);
  const dismiss = frozen.querySelector('.chip-dismiss');
  if (dismiss) dismiss.addEventListener('click', (e) => { e.stopImmediatePropagation(); e.preventDefault(); }, true);
  const r = await g.submit({ prompt: '정원 그림', marker, stage: 'image' });
  assert.equal(r.sendState, 'not_sent');
  assert.equal(r.errorCode, 'TOOL_MODE_CLEAR_FAILED');
  assert.equal(r.needsUser, true);
  assert.equal(sim.clicks, 0);
  assert.equal(sim.sentTexts.length, 0);
  assert.equal(sim.toolMode, 'video');
});


await test('명시적 모드 선택은 mat-icon 리가처(videocam)가 섞인 메뉴 항목도 매칭', async () => {
  const { g, sim, doc } = setup();
  const r = await g.ensureToolMode('video');
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(sim.menuItemClicks, ['동영상 만들기']);
  const sample = doc.createElement('button');
  sample.innerHTML = '<mat-icon>videocam</mat-icon><span>동영상 만들기</span>';
  assert.ok((sample.textContent || '').includes('videocam'), '원본 textContent에는 리가처가 남아 있음');
  assert.equal(sim.toolMode, 'video');
  assert.equal(sim.sidebarClicks, 0);
});

await test('role=menuitem 없는 일반 팝업에서도 명시적 동영상 모드 선택을 찾음', async () => {
  const { g, sim, doc } = setup({ plainPopup: true, popupAriaHidden: true });
  const r = await g.ensureToolMode('video');
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(sim.menuItemClicks, ['동영상 만들기']);
  assert.equal(sim.toolMode, 'video');
  assert.equal(sim.sidebarClicks, 0);
  assert.equal(sim.clicks, 0);
  assert.equal(doc.querySelector('.gemini-tools-panel, .custom-popup, [role="menu"]'), null, '선택 후 팝업은 닫혀야 함');
});

await test('칩에 mat-icon(movie)+동영상 라벨이 섞여 있어도 감지하고 텍스트 단계에서 해제', async () => {
  const { g, sim, doc } = setup({ initialToolMode: 'video' });
  const chip = doc.querySelector('[data-test-id="tool-chip"]');
  assert.ok(chip.querySelector('mat-icon'));
  assert.equal((chip.querySelector('mat-icon').textContent || '').trim(), 'movie');
  assert.ok((chip.textContent || '').includes('movie'), '원본 textContent에는 movie가 섞여 있음');
  assert.equal(g.readActiveToolMode().mode, 'video');
  assert.equal(g.readActiveToolMode().via, 'chip');
  const r = await g.submit({ prompt: '분석해 주세요', marker, stage: 'analysis' });
  assert.equal(r.sendState, 'sent', r.message);
  assert.equal(sim.toolMode, null);
  assert.equal(g.readActiveToolMode().mode, null);
  assert.equal(sim.clicks, 1);
});


await test('open Shadow DOM 안의 팝업 메뉴에서 명시적 동영상 모드 선택', async () => {
  const { g, sim, doc } = setup({ shadowPopup: true });
  const r = await g.ensureToolMode('video');
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(sim.menuItemClicks, ['동영상 만들기']);
  assert.equal(sim.toolMode, 'video');
  assert.equal(sim.sidebarClicks, 0);
  const host = doc.getElementById('gomo-toolbox-host');
  assert.ok(host && host.shadowRoot, '메뉴는 open shadowRoot 안에 있어야 함');
  assert.equal(sim.clicks, 0);
});

await test('button/role=menuitem 없이 div>span 텍스트만 있는 메뉴 항목도 클릭', async () => {
  const { g, sim, doc } = setup({ divOnlyItems: true });
  const r = await g.ensureToolMode('video');
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(sim.menuItemClicks, ['동영상 만들기']);
  assert.equal(sim.toolMode, 'video');
  assert.equal(sim.sidebarClicks, 0);
  assert.equal(doc.querySelector('.gemini-tools-panel, [role="menu"]'), null);
});

await test('모드 선택 실패 시 Escape가 안 먹혀도 X로 바뀐 + 버튼을 눌러 메뉴를 닫음', async () => {
  const { g, sim, doc } = setup({ blankPopup: true, ignoreEscape: true });
  const r = await g.ensureToolMode('video');
  assert.equal(r.ok, false);
  assert.equal(r.errorCode, 'TOOL_MODE_SELECT_FAILED');
  assert.equal(sim.clicks, 0);
  assert.equal(doc.querySelector('.blank-tool-shell'), null, '실패 후 빈 메뉴 껍데기가 남아 있으면 안 됨');
  const plus = doc.querySelector('[data-test-id="open-tools-button"]');
  assert.equal(plus.getAttribute('aria-expanded'), 'false');
  assert.ok(sim.plusClicks >= 2, '열기 + 닫기(X) 클릭이 있어야 함');
});

await test('동영상 만들기 후 새 채팅 확인 다이얼로그의 새 채팅을 누르고, 사이드바 새 채팅은 누르지 않음', async () => {
  const { g, sim, doc } = setup({ newChatConfirm: true });
  assert.ok(doc.querySelector('[data-test-id="sidebar-new-chat"]'), '사이드바에 새 채팅 버튼이 있어야 함');
  const r = await g.ensureToolMode('video');
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(sim.menuItemClicks, ['동영상 만들기']);
  assert.equal(sim.newChatConfirmClicks, 1);
  assert.equal(sim.sidebarNewChatClicks, 0, '사이드바 새 채팅을 누르면 안 됨');
  assert.equal(sim.sidebarClicks, 0);
  assert.equal(sim.toolMode, 'video');
  assert.equal(sim.sentTexts.length, 0, '모드 선택 테스트에서는 프롬프트를 보내지 않음');
  assert.equal(doc.querySelector('[role="dialog"].new-chat-confirm, [data-test-id="confirm-new-chat"]'), null);
  assert.equal(g.readActiveToolMode().mode, 'video');
});

await test('명시적 동영상 모드 선택은 새 대화 전환이 끝날 때까지 기다림', async () => {
  const { g, sim, doc } = setup({ newChatConfirm: true, newChatDelayMs: 180 });
  const history = doc.getElementById('chat-history');
  history.innerHTML = '<user-query>기존 요청</user-query><model-response>기존 답변</model-response>';
  const r = await g.ensureToolMode('video');
  assert.equal(r.ok, true, r.message);
  assert.equal(sim.newChatConfirmClicks, 1);
  assert.equal(history.querySelectorAll('user-query, model-response').length, 0, '모드가 준비되기 전에 완료로 처리하지 않음');
  assert.equal(sim.sentTexts.length, 0);
});

await test('명시적 동영상 모드 선택은 새 채팅이 준비되지 않으면 실패 처리', async () => {
  const { g, sim, doc } = setup(
    { newChatConfirm: true, newChatDelayMs: 500 },
    html,
    { ...FAST, newChatWaitMs: 120 }
  );
  const r = await g.ensureToolMode('video');
  assert.equal(r.ok, false);
  assert.equal(r.errorCode, 'TOOL_MODE_SELECT_FAILED');
  assert.equal(r.toolModeReason, 'new_chat_not_ready');
  assert.equal(sim.clicks, 0);
  assert.equal(sim.sentTexts.length, 0);
  assert.equal((doc.querySelector('rich-textarea [contenteditable]').textContent || '').trim(), '');
});

// ── 회귀: 입력창 + 를 못 알아볼 때 이전 답변의 「공유 및 내보내기」(aria-haspopup=menu)를 + 로 오인하던 문제 ──
// 실제 Gemini처럼 대화와 입력창이 같은 상위 요소 안에 있고, 입력 전에는 전송 버튼이 없으며, + 라벨이 「파일 업로드 메뉴 열기」인 모형
function realisticHtml({ plusLabel = '파일 업로드 메뉴 열기', plusIcon = 'add_2' } = {}) {
  return html
    .replace('<div id="chat-history">', '<div class="chat-container"><div id="chat-history">').replace('</chat-app>', '</div></chat-app>')
    .replace('<message-actions><button aria-label="Copy"><mat-icon>content_copy</mat-icon></button></message-actions>',
      '<message-actions><button aria-label="Copy"><mat-icon>content_copy</mat-icon></button><button class="share-btn" data-test-id="share-and-export-menu-button" aria-label="공유 및 내보내기" aria-haspopup="menu"><mat-icon>share</mat-icon></button><button class="more-btn" aria-label="더보기" aria-haspopup="menu"><mat-icon>more_vert</mat-icon></button></message-actions>')
    .replace('<div class="input-area">', '<div class="composer-shell"><div class="leading-actions">')
    .replace(/<button type="button" class="plus-button" data-test-id="open-tools-button"[^>]*>.*?<\/button>/,
      `<button type="button" class="plus-button upload-card-button" aria-label="${plusLabel}" aria-expanded="false"><mat-icon fonticon="${plusIcon}">${plusIcon}</mat-icon></button></div>`);
}
/** 답변의 공유 버튼을 누르면 실제처럼 하단 시트(대화 공유·Docs로 내보내기·Gmail 초안 작성)를 연다 */
function installShareSheet(doc) {
  const st = { shareClicks: 0, sheetClosed: 0 };
  for (const b of doc.querySelectorAll('.share-btn, .more-btn')) b.addEventListener('click', () => {
    st.shareClicks++;
    const pane = doc.createElement('div'); pane.className = 'cdk-overlay-pane';
    pane.innerHTML = '<mat-bottom-sheet-container><button>대화 공유</button><button>Docs로 내보내기</button><button>Gmail 초안 작성</button></mat-bottom-sheet-container>';
    const backdrop = doc.createElement('div'); backdrop.className = 'cdk-overlay-backdrop';
    backdrop.addEventListener('click', () => { st.sheetClosed++; pane.remove(); backdrop.remove(); });
    doc.body.append(backdrop, pane);
  });
  return st;
}
for (const v of [{ name: '「파일 업로드 메뉴 열기」 라벨' }, { name: '알 수 없는 라벨 + add_2 아이콘', plusLabel: '옵션', plusIcon: 'add_2' }]) {
  await test(`회귀(${v.name}): 이전 답변의 공유·내보내기 버튼을 + 로 누르지 않고, 이미지 도구를 골라 전송`, async () => {
    const { g, sim, doc } = setup({}, realisticHtml(v));
    const share = installShareSheet(doc);
    const area = g.findComposerArea();
    assert.ok(area && !area.querySelector('model-response'), '입력 영역이 대화를 포함하면 안 됨');
    const plus = g.findToolMenuButton(area);
    assert.ok(plus && plus.el.classList.contains('upload-card-button'), '입력창 + 를 골라야 함: ' + (plus && plus.el.getAttribute('aria-label')));
    const r = await g.submit({ prompt: '언덕 위 어린 양', marker, stage: 'image' });
    assert.equal(r.sendState, 'sent', r.message);
    assert.equal(share.shareClicks, 0, '공유·내보내기 버튼을 누르면 안 됨');
    assert.deepEqual(sim.menuItemClicks, ['이미지 만들기']);
    assert.equal(sim.toolMode, 'image');
  });
}
await test('회귀: + 를 눌렀는데 도구 메뉴가 아닌 하단 시트가 열리면 닫고 넘어감', async () => {
  // + 버튼이 (잘못) 공유 하단 시트를 여는 최악의 경우를 만든다 (시뮬레이터 + 연결 없이)
  const { g, doc } = setup(null, realisticHtml().replace('class="plus-button upload-card-button"', 'class="upload-card-button"'));
  const plus = doc.querySelector('.upload-card-button');
  let opened = 0, closed = 0;
  plus.addEventListener('click', () => {
    opened++;
    const pane = doc.createElement('div'); pane.className = 'cdk-overlay-pane';
    pane.innerHTML = '<mat-bottom-sheet-container><button>대화 공유</button><button>Docs로 내보내기</button></mat-bottom-sheet-container>';
    const backdrop = doc.createElement('div'); backdrop.className = 'cdk-overlay-backdrop';
    backdrop.addEventListener('click', () => { closed++; pane.remove(); backdrop.remove(); });
    doc.body.append(backdrop, pane);
  });
  const r = await g.ensureToolMode('video');
  assert.equal(opened >= 1, true, '+ 를 눌러야 함');
  assert.equal(doc.querySelector('mat-bottom-sheet-container'), null, '잘못 열린 하단 시트를 닫아야 함');
  assert.ok(closed >= 1);
  assert.equal(r.ok, false);
  assert.ok(/다른 메뉴/.test(r.message), r.message);
});


// ── 회귀: 한국어 전송 버튼 「메시지 보내기」를 찾는 부분 일치(*="보내기")가 이전 답변의 「공유 및 내보내기」와 일치해
//    전송 대신 공유 하단 시트를 열고 프롬프트가 입력창에 남던 문제 (기획 분석 등 텍스트 단계에서도 발생) ──
function koreanSendHtml() {
  return realisticHtml().replace(/<button class="send-button" data-test-id="send-button" aria-label="Send message"/, '<button class="send-button" aria-label="메시지 보내기"');
}
for (const stage of ['analysis', 'image']) {
  await test(`회귀(${stage}): 「메시지 보내기」 대신 「공유 및 내보내기」를 누르지 않고 실제로 전송`, async () => {
    const { g, sim, doc } = setup({}, koreanSendHtml());
    assert.ok(!doc.querySelector('[data-test-id="send-button"]'), '모형: data-test-id 없는 한국어 전송 버튼');
    const share = installShareSheet(doc);
    const r = await g.submit({ prompt: '시편 23편 기획 분석 요청', marker, stage });
    assert.equal(share.shareClicks, 0, '공유·내보내기 버튼을 누르면 안 됨');
    assert.equal(r.sendState, 'sent', r.message);
    assert.equal(sim.sentTexts.length, 1, '실제로 한 번 전송되어야 함');
  });
}


// ── 회귀: 명시적 동영상 모드 선택에서 새 채팅 확인 문구가 달라도 취소 대신 확인을 누름 ──
const NEW_CHAT_VARIANTS = [
  { name: '시작하시겠어요? / 새 채팅 시작', newChatTitle: '새 채팅을 시작하시겠어요?', newChatBody: '동영상을 만들려면 새 채팅이 필요합니다.', newChatConfirmLabel: '새 채팅 시작' },
  { name: '새 채팅에서 계속 / 계속', newChatTitle: '새 채팅에서 계속할까요?', newChatBody: '이 도구는 새 채팅에서 사용할 수 있습니다.', newChatConfirmLabel: '계속' },
  { name: '영문 Start a new chat? / Start new chat', newChatTitle: 'Start a new chat?', newChatBody: 'Creating videos starts a new chat.', newChatConfirmLabel: 'Start new chat', newChatCancelLabel: 'Cancel' }
];
for (const v of NEW_CHAT_VARIANTS) {
  await test(`회귀(새 채팅 확인 창: ${v.name}): 명시적 모드 선택은 확인만 누르고 프롬프트는 전송하지 않음`, async () => {
    const { g, sim } = setup({ newChatConfirm: true, ...v }, realisticHtml());
    const r = await g.ensureToolMode('video');
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(sim.menuItemClicks, ['동영상 만들기']);
    assert.equal(sim.newChatConfirmClicks, 1, '새 채팅 확인을 눌러야 함');
    assert.equal(sim.newChatCancelClicks || 0, 0, '취소는 누르면 안 됨');
    assert.equal(sim.toolMode, 'video');
    assert.equal(sim.sentTexts.length, 0);
  });
}

console.log(`\n${checks} gemini-tool-mode (jsdom 모형) checks finished — 실제 Gemini DOM 검증 아님`);
if (process.exitCode) process.exit(process.exitCode);
