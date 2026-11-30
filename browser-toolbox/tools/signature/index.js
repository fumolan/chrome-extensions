// 电子签名工具页：名字生成（本机手写体 + 逐字变形）/ 手写板 → 透明 PNG 下载、复制、存入「我的签名」
// 排版与笔画算法都在 engine.js（纯函数、可回放测试）；本文件只管界面、画布和本机存储。纯本地，不上传任何内容
const $ = (id) => document.getElementById(id);

const DRAFT_KEY = 'signDraft';
const SAVED_KEY = 'signSaved';
const MAX_SAVED = 12;
const PREVIEW_SCALE = 2; // 预览至少按 2 倍渲染，高分屏上不发虚
const GEN_KEYS = ['skew', 'jitterScale', 'jitterLift', 'spacing', 'weight']; // 「恢复默认」只重置这几项字形参数

// 滑杆数值旁边的显示文字
const SLIDER_FMT = {
  skew: v => (v === 0 ? '直立' : `${Math.abs(v)}°${v > 0 ? '右倾' : '左倾'}`),
  jitterScale: v => `${Math.round(v * 100)}%`,
  jitterLift: v => `${Math.round(v * 100)}%`,
  spacing: v => (v < 0 ? `连笔 ${Math.round(-v * 100)}%` : v > 0 ? `疏 ${Math.round(v * 100)}%` : '标准'),
  weight: v => `${v.toFixed(1)} px`,
  penWidth: v => `${v} px`,
};

const probeCtx = document.createElement('canvas').getContext('2d');
const measure = (text, font) => { probeCtx.font = font; return probeCtx.measureText(text).width; };
const geoCache = new WeakMap(); // 笔迹对象 → 平滑结果 { pts, widths }，同一笔只算一次

const padBox = $('pad'), padBase = $('padBase'), padLive = $('padLive'), pv = $('preview');

let available = [];        // 本机探测到的手写 / 书法字体
let state = null;
let savedList = [];
let hasPreview = false;    // 当前是否有可导出的签名
let clearedBackup = null;  // 「清空」前的笔迹，点撤销可恢复
let padW = 0, padH = 0;
let drawing = null, liveQueued = false;
let draftTimer, nameTouched = false;

/* ---------- 小工具 ---------- */

function show(msg, cls) {
  const s = $('status');
  s.textContent = msg;
  s.className = 'status ' + (cls || '');
}

// 按钮文案临时变成成功提示，1.2 秒后还原
function flash(btn, text) {
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  btn.textContent = text;
  setTimeout(() => { btn.textContent = btn.dataset.label; }, 1200);
}

function detectStyles() {
  available = STYLES.filter(s => s.primary.length && fontAvailable(probeCtx, s.primary, s.sample));
}

function styleLabel(st) {
  return st.mode === 'draw' ? '手写' : styleById(st.styleId).label;
}

/* ---------- 出图：把某个状态渲染成画布；没有可画的内容返回 null ---------- */

function geometryOf(stroke) {
  let g = geoCache.get(stroke);
  if (!g) {
    g = prepareStroke(stroke.pts, stroke.width, !!stroke.pressure);
    geoCache.set(stroke, g);
  }
  return g;
}

function buildCanvas(st, scale, bg) {
  const c = document.createElement('canvas');
  if (st.mode === 'gen') {
    const name = st.name.trim();
    if (!name) return null;
    const opts = { ...DEFAULT_OPTS, skew: st.skew, jitterScale: st.jitterScale, jitterLift: st.jitterLift, spacing: st.spacing, weight: st.weight, underline: !!st.underline };
    const L = layoutSignature(name, styleById(st.styleId), opts, measure, mulberry32(hashSeed(`${name}|${st.styleId}|${st.bump}`)));
    if (!L || !paintSignature(c, L, inkColor(st.ink), scale, bg)) return null;
    return c;
  }
  if (!st.strokes.length) return null;
  const geos = st.strokes.map(s => ({ color: inkColor(s.ink), geo: geometryOf(s) }));
  const bb = strokesBBox(geos.map(g => g.geo));
  const pad = 8; // 笔迹四周留白（CSS 像素，随倍率放大）
  c.width = Math.ceil((bb.w + pad * 2) * scale);
  c.height = Math.ceil((bb.h + pad * 2) * scale);
  const ctx = c.getContext('2d');
  if (bg === 'white') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
  }
  ctx.scale(scale, scale);
  ctx.translate(pad - bb.x, pad - bb.y);
  for (const g of geos) drawStroke(ctx, g.geo.pts, g.geo.widths, g.color);
  return c;
}

function setExportEnabled(on) {
  hasPreview = on;
  for (const id of ['downloadBtn', 'copyImgBtn', 'saveBtn']) $(id).disabled = !on;
}

function render() {
  if (!state) return;
  const scale = Math.max(PREVIEW_SCALE, state.exportScale);
  let c = null, err = null;
  try {
    c = buildCanvas(state, scale, state.bg);
  } catch (e) {
    err = e;
  }
  if (!c) {
    setExportEnabled(false);
    pv.hidden = true;
    $('emptyHint').hidden = false;
    $('emptyHint').textContent = state.mode === 'gen' ? '输入姓名后自动生成签名' : '在上方手写板写上你的签名，这里自动出现';
    $('meta').textContent = '—';
    if (err) show(`生成失败：${err.message}`, 'error');
    return;
  }
  pv.width = c.width;
  pv.height = c.height;
  pv.getContext('2d').drawImage(c, 0, 0);
  pv.hidden = false;
  $('emptyHint').hidden = true;
  const ratio = state.exportScale / scale; // 预览倍率可能高于导出倍率，按比例换算出导出尺寸
  const w = Math.round(c.width * ratio), h = Math.round(c.height * ratio);
  $('meta').textContent = `导出 ${w} × ${h} px · ${state.exportScale}× · ${state.bg === 'white' ? '白底' : '透明底'} · ${styleLabel(state)}`;
  setExportEnabled(true);
}

// 供下载 / 复制用：始终按导出倍率现画一张，保证与「导出尺寸」一致
function exportCanvas() {
  if (!hasPreview) { show('先生成一个签名', 'error'); return null; }
  show('');
  return buildCanvas(state, state.exportScale, state.bg);
}

/* ---------- ①② 名字生成 ---------- */

function renderStyles() {
  const seg = $('styleSeg');
  const list = stylesFor(state.name, available);
  if (!list.some(s => s.id === state.styleId)) state.styleId = list[0].id;
  seg.innerHTML = '';
  for (const s of list) {
    const b = document.createElement('button');
    b.textContent = s.label;
    b.title = s.primary.length ? `字体：${s.primary.join(' / ')}` : '系统默认字体';
    b.style.fontFamily = hasCJK(state.name) ? s.cjk : s.latin; // 按钮文字直接用这款字体，等于字体预览
    if (s.id === state.styleId) b.classList.add('active');
    b.onclick = () => { state.styleId = s.id; renderStyles(); render(); saveDraft(); };
    seg.appendChild(b);
  }
  const own = list.filter(s => s.primary.length).length;
  const kind = hasCJK(state.name) ? '书法' : '手写';
  $('styleNote').textContent = own
    ? `本机检测到 ${own} 款可用${kind}字体，没装的不显示。想多几种风格：把字体文件装进系统（右键字体文件 → 安装），重开本页自动识别`
    : `本机没有检测到${kind}字体，暂用系统默认字体出图；把字体文件装进系统后重开本页即可识别`;
}

function renderInks() {
  for (const rowId of ['inkRow', 'inkRow2']) {
    const row = $(rowId);
    row.innerHTML = '';
    for (const k of INKS) {
      const b = document.createElement('button');
      b.className = 'swatch' + (k.id === state.ink ? ' active' : '');
      b.style.background = k.color;
      b.title = k.label;
      b.setAttribute('aria-label', `墨色：${k.label}`);
      // 手写板里墨色只影响接下来写的笔画（已有的笔各自记着自己的颜色），所以这里统一重渲染即可
      b.onclick = () => { state.ink = k.id; renderInks(); render(); saveDraft(); };
      row.appendChild(b);
    }
  }
}

function syncControls() {
  $('name').value = state.name;
  for (const el of document.querySelectorAll('input[type="range"][data-key]')) {
    const key = el.dataset.key;
    el.value = Math.round(state[key] / Number(el.dataset.scale));
    $(key + 'Val').textContent = SLIDER_FMT[key](state[key]);
  }
  $('underlineChk').checked = !!state.underline;
  $('exportScale').value = String(state.exportScale);
  $('bg').value = state.bg;
  renderInks();
  syncPadButtons();
}

function showView(mode) {
  if (!state) return; // 初始化（读草稿）还没跑完就点了页签：先忽略，初始化结束会按草稿切到上次的页签
  state.mode = mode;
  for (const b of document.querySelectorAll('.view-tabs button')) b.classList.toggle('active', b.dataset.view === mode);
  $('view-gen').hidden = mode !== 'gen';
  $('view-draw').hidden = mode !== 'draw';
  $('outNo').textContent = mode === 'gen' ? '③' : '②'; // 手写板没有第②步，导出卡顺位前移
  if (mode === 'draw') resizePad();
  render();
}

/* ---------- ② 手写板 ---------- */

function syncPadButtons() {
  $('undoBtn').disabled = !state.strokes.length && !clearedBackup;
  $('clearBtn').disabled = !state.strokes.length;
}

function redrawBase() {
  const dpr = window.devicePixelRatio || 1;
  const ctx = padBase.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, padW, padH);
  for (const s of state.strokes) {
    const g = geometryOf(s);
    drawStroke(ctx, g.pts, g.widths, inkColor(s.ink));
  }
}

function resizePad() {
  const r = padLive.getBoundingClientRect();
  if (!r.width) return; // 页签隐藏时量出来是 0，跳过
  const w = r.width, h = r.height; // 保留小数：CSS 像素 → 设备像素的换算才和实际显示严格一致
  if (padW && w < padW && state.strokes.length) {
    // 面板变窄：已有笔迹整体等比缩小，仍然完整落在面板里（等比是为了不压扁字）
    const f = w / padW;
    for (const s of state.strokes) for (const p of s.pts) { p.x *= f; p.y *= f; }
  }
  padW = w;
  padH = h;
  const dpr = window.devicePixelRatio || 1;
  for (const cv of [padBase, padLive]) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  redrawBase();
}

function pointFrom(e) {
  const r = padLive.getBoundingClientRect();
  return {
    x: clamp(e.clientX - r.left, 0, padW),
    y: clamp(e.clientY - r.top, 0, padH),
    p: e.pressure,
    t: e.timeStamp,
  };
}

function addPoint(pt) {
  const pts = drawing.pts, last = pts[pts.length - 1];
  if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.35) return;
  pts.push({ x: Math.round(pt.x * 10) / 10, y: Math.round(pt.y * 10) / 10, p: pt.p, t: pt.t }); // 坐标留一位小数，省存储
}

function drawLive() {
  const dpr = window.devicePixelRatio || 1;
  const ctx = padLive.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, padW, padH);
  if (!drawing || !drawing.pts.length) return;
  const g = prepareStroke(drawing.pts, drawing.width, drawing.pressure);
  drawStroke(ctx, g.pts, g.widths, inkColor(drawing.ink));
}

// 正在写的这一笔每帧最多重画一次（pointermove 触发频率高于刷新率）
function queueLive() {
  if (liveQueued) return;
  liveQueued = true;
  requestAnimationFrame(() => { liveQueued = false; drawLive(); });
}

padLive.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  try {
    padLive.setPointerCapture(e.pointerId); // 捕获后笔迹移出面板也不丢事件
  } catch (err) { /* 个别环境不支持指针捕获：忽略，只是出界部分不记录 */ }
  drawing = { ink: state.ink, width: state.penWidth, pressure: e.pointerType === 'pen', pts: [] };
  addPoint(pointFrom(e));
  queueLive();
});

padLive.addEventListener('pointermove', (e) => {
  if (!drawing) return;
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  if (evs.length) for (const ev of evs) addPoint(pointFrom(ev));
  else addPoint(pointFrom(e));
  queueLive();
});

function endStroke() {
  if (!drawing) return;
  const done = drawing;
  drawing = null;
  drawLive(); // 清掉临时层
  if (!done.pts.length) return;
  state.strokes.push(done);
  show(''); // 之前的「已清空，可撤销恢复」之类提示对新笔画已不成立，落笔即撤下
  redrawBase();
  syncPadButtons();
  render();
  saveDraft();
}
padLive.addEventListener('pointerup', endStroke);
padLive.addEventListener('pointercancel', endStroke);

function undo() {
  if (drawing) return;
  if (state.strokes.length) {
    state.strokes.pop();
  } else if (clearedBackup) {
    state.strokes = clearedBackup; // 刚清空过：撤销 = 整体恢复
    clearedBackup = null;
  } else {
    return;
  }
  redrawBase();
  syncPadButtons();
  render();
  saveDraft();
}

$('undoBtn').onclick = undo;

$('clearBtn').onclick = () => {
  if (!state.strokes.length) return;
  clearedBackup = state.strokes;
  state.strokes = [];
  redrawBase();
  syncPadButtons();
  render();
  saveDraft();
  show('已清空手写板（点「撤销」可恢复）', 'ok');
};

document.addEventListener('keydown', (e) => {
  if (!state || state.mode !== 'draw' || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
  const tag = document.activeElement ? document.activeElement.tagName : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  e.preventDefault();
  undo();
});

new ResizeObserver(() => { if (state && state.mode === 'draw') resizePad(); }).observe(padBox);
window.addEventListener('resize', () => { if (state && state.mode === 'draw') resizePad(); }); // 分辨率 / 缩放比变化

/* ---------- ③ 预览与导出 ---------- */

$('downloadBtn').onclick = function () {
  const c = exportCanvas();
  if (!c) return;
  c.toBlob((blob) => {
    if (!blob) { show('导出失败：画布无法编码为 PNG', 'error'); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileNameFor(state.mode, state.name);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000); // 立刻 revoke 可能掐断下载流，延后释放
    flash(this, '已下载 ✓');
  }, 'image/png');
};

// 复制图片必须发生在用户手势里，所以先建好 ClipboardItem 再等 toBlob
function copyCanvas(c, btn) {
  return navigator.clipboard.write([new ClipboardItem({ 'image/png': new Promise(r => c.toBlob(r, 'image/png')) })])
    .then(() => flash(btn, '已复制 ✓'))
    .catch(e => show(`复制图片失败（${e.message}），可用「下载 PNG」代替`, 'error'));
}

$('copyImgBtn').onclick = function () {
  const c = exportCanvas();
  if (c) copyCanvas(c, this);
};

$('exportScale').onchange = function () { state.exportScale = Number(this.value); render(); saveDraft(); };
$('bg').onchange = function () { state.bg = this.value; render(); saveDraft(); };
$('stageTgl').onclick = function () {
  $('stage').classList.toggle('checker');
  this.classList.toggle('primary');
};

/* ---------- 我的签名（本机存档） ---------- */

function thumbOf(st) {
  const c = buildCanvas(st, 1, 'white'); // 缩略图固定白底：卡片在深色模式下也是深色，黑墨需要衬底
  if (!c) return '';
  const r = Math.min(1, 220 / c.width, 96 / c.height);
  const t = document.createElement('canvas');
  t.width = Math.max(1, Math.round(c.width * r));
  t.height = Math.max(1, Math.round(c.height * r));
  const ctx = t.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(c, 0, 0, t.width, t.height);
  return t.toDataURL('image/png');
}

// 存档记录 → 可渲染的状态（补上导出设置）。存档里带着完整的字形参数，要标成当前版本：
// 否则 normalizeState 会把它当成旧版草稿，把字形参数换成默认值
function stateOfItem(it) {
  return normalizeState({ ...pickItem(it), v: STATE_VERSION, exportScale: it.exportScale, bg: it.bg });
}

function renderSaved() {
  const box = $('savedBox');
  box.innerHTML = '';
  if (!savedList.length) {
    box.innerHTML = '<div class="muted">还没有保存的签名。调好样式后点「保存到「我的签名」」，下次打开一键取用。</div>';
    return;
  }
  for (const it of savedList) {
    const st = stateOfItem(it);
    const cap = captionOf(it);
    const card = document.createElement('div');
    card.className = 'saved-item';

    const img = document.createElement('img');
    img.className = 'saved-thumb';
    img.src = it.thumb;
    img.alt = cap;
    img.title = `${cap}（点击载入到编辑区）`;
    img.onclick = () => loadSaved(st);

    const label = document.createElement('div');
    label.className = 'saved-cap';
    label.textContent = cap;
    label.title = cap;

    const btns = document.createElement('div');
    btns.className = 'saved-btns';
    const mk = (text, title, handler) => {
      const b = document.createElement('button');
      b.className = 'btn-sm';
      b.textContent = text;
      b.title = title;
      b.onclick = handler;
      btns.appendChild(b);
      return b;
    };
    mk('复制图片', '按存档时的导出尺寸复制为透明 PNG', (e) => {
      const c = buildCanvas(st, st.exportScale, 'transparent');
      if (c) copyCanvas(c, e.currentTarget);
    });
    mk('下载', '按存档时的导出尺寸下载透明 PNG', () => {
      const c = buildCanvas(st, st.exportScale, 'transparent');
      if (!c) { show('这个签名无法重新渲染（字体可能已被卸载）', 'error'); return; }
      const a = document.createElement('a');
      a.href = c.toDataURL('image/png');
      a.download = fileNameFor(st.mode, st.name);
      a.click();
    });
    mk('删除', '点两次才会删除', deleteHandlerFor(it));

    card.append(img, label, btns);
    box.appendChild(card);
  }
}

// 两步删除：第一次点变成「确认删除」，3 秒内再点才真删，防手滑
function deleteHandlerFor(it) {
  return function () {
    const b = this;
    if (!b.dataset.armed) {
      b.dataset.armed = '1';
      b.textContent = '确认删除';
      b.classList.add('danger');
      setTimeout(() => { delete b.dataset.armed; b.textContent = '删除'; b.classList.remove('danger'); }, 3000);
      return;
    }
    savedList = savedList.filter(x => x.key !== it.key);
    chrome.storage.local.set({ [SAVED_KEY]: savedList })
      .then(() => renderSaved())
      .catch(e => show(`删除失败：${e.message}`, 'error'));
    show(`已删除「${captionOf(it)}」`, 'ok');
  };
}

function loadSaved(st) {
  state = st;
  clearedBackup = null;
  syncControls();
  renderStyles();
  showView(st.mode);
  saveDraft();
}

$('saveBtn').onclick = async function () {
  const thumb = thumbOf(state);
  if (!thumb) { show('先生成一个签名', 'error'); return; }
  const picked = pickItem(state);
  // 去重依据只看「决定签名长相」的字段，不含保存时间 / 导出设置，否则同一款永远判不成重复
  const item = { ...picked, key: itemKey(picked), exportScale: state.exportScale, bg: state.bg, at: Date.now(), thumb };
  const idx = savedList.findIndex(x => x.key === item.key);
  if (idx >= 0) savedList[idx] = item;
  else {
    savedList.unshift(item); // 新的排最前
    if (savedList.length > MAX_SAVED) savedList.length = MAX_SAVED; // 超出丢最旧的
  }
  try {
    await chrome.storage.local.set({ [SAVED_KEY]: savedList });
  } catch (e) {
    show(`保存失败：${e.message}`, 'error');
    return;
  }
  renderSaved();
  show(idx >= 0 ? '已更新这一款签名' : '已保存到「我的签名」（只存本机）', 'ok');
  flash(this, '已保存 ✓');
};

/* ---------- 草稿（本机自动保存，防抖 400ms） ---------- */

function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    chrome.storage.local.set({ [DRAFT_KEY]: { ...state, at: Date.now() } })
      .catch(e => show(`草稿保存失败：${e.message}`, 'error'));
  }, 400);
}

/* ---------- 事件绑定 ---------- */

for (const b of document.querySelectorAll('.view-tabs button')) {
  b.onclick = () => { showView(b.dataset.view); saveDraft(); };
}

$('name').addEventListener('input', function () {
  nameTouched = true;
  state.name = this.value;
  renderStyles(); // 中英文切换会换一整组字体，先重选样式再出图
  render();
  saveDraft();
});
$('name').addEventListener('focus', function () {
  if (!nameTouched) this.select(); // 首次打开预填的是示例名，聚焦即全选，直接打字就能替换
});

$('shuffleBtn').onclick = () => { state.bump++; render(); saveDraft(); };

for (const el of document.querySelectorAll('input[type="range"][data-key]')) {
  el.addEventListener('input', function () {
    const key = this.dataset.key;
    state[key] = Number(this.value) * Number(this.dataset.scale);
    $(key + 'Val').textContent = SLIDER_FMT[key](state[key]);
    render();
    saveDraft();
  });
}

$('underlineChk').onchange = function () { state.underline = this.checked ? 1 : 0; render(); saveDraft(); };

$('resetBtn').onclick = () => {
  const d = defaultState();
  for (const k of GEN_KEYS) state[k] = d[k];
  state.underline = 0;
  syncControls();
  render();
  saveDraft();
};

/* ---------- 初始化 ---------- */

(async () => {
  detectStyles();

  let draft = null;
  try {
    const got = await chrome.storage.local.get([DRAFT_KEY, SAVED_KEY]);
    draft = got[DRAFT_KEY];
    savedList = (Array.isArray(got[SAVED_KEY]) ? got[SAVED_KEY] : []).filter(it => it && typeof it.key === 'string' && typeof it.thumb === 'string');
  } catch (e) { /* 无 storage 权限的环境按全新状态启动 */ }

  state = normalizeState(draft);
  if (draft && draft.v !== STATE_VERSION) saveDraft(); // 旧版草稿在内存里升级后立刻写回，免得每次打开都重新升级

  try { // 右键菜单「把选中文字生成电子签名」带入
    const got = await chrome.storage.session.get('signSelection');
    if (got.signSelection) {
      state.mode = 'gen';
      state.name = String(got.signSelection).trim().slice(0, 24);
      nameTouched = true;
      saveDraft(); // 带入的姓名同样进入草稿，下次打开还在
      chrome.storage.session.remove('signSelection');
    }
  } catch (e) { /* 无 session 权限环境忽略 */ }

  syncControls();
  renderStyles();
  renderSaved();
  $('name').disabled = false;
  showView(state.mode);
})();
