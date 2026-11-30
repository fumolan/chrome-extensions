// 证件照生成工具页：上传照片 → 本地抠背景 → 换装（内置真实服装贴片）→ 标准底色/尺寸 → 导出 PNG / 六寸排版照
// 全部在本页 canvas 内完成，不联网、照片不落盘；只把款式偏好存 chrome.storage.local
const $ = (id) => document.getElementById(id);

const DRAFT_KEY = 'idPhotoDraft';

/* ---------- 常量 ---------- */

const SIZES = [
  { id: '1in',  label: '一寸 25×35mm',   w: 295, h: 413, mm: [25, 35] },
  { id: '2s',   label: '小二寸 33×48mm', w: 390, h: 567, mm: [33, 48] },
  { id: '2in',  label: '二寸 35×49mm',   w: 413, h: 579, mm: [35, 49] },
];

const BGS = [
  { id: 'white', label: '白底',   css: '#ffffff' },
  { id: 'blue',  label: '蓝底',   css: '#438edb' },
  { id: 'gblue', label: '渐变蓝', css: ['#66abe8', '#2e6fc4'], grad: true },
  { id: 'red',   label: '红底',   css: '#bf2a2a' },
  { id: 'gray',  label: '浅灰',   css: '#e9ebee' },
];

// 服装贴片：assets/ 下预抠好的透明 PNG（webp）。
// anchor = 贴片内「肩线」大致所在高度占贴片高的比例，用于把肩线对到用户设定的肩线高度上
const OUTFITS = [
  {
    id: 'suit', gender: 'm', season: '冬 · 正装', label: '西装',
    variants: [
      { label: '藏蓝', file: 'suit_m_navy.webp', anchor: 0.03, stretchFrom: 0.58 },
      { label: '深灰', file: 'suit_m_gray.webp', anchor: 0.06, stretchFrom: 0.55 },
    ],
  },
  {
    id: 'shirt', gender: 'm', season: '春秋 · 衬衫', label: '衬衫',
    variants: [{ label: '浅蓝', file: 'shirt_m_blue.webp', anchor: 0.05, stretchFrom: 0.55 }],
  },
  {
    id: 'polo', gender: 'm', season: '夏 · 短袖', label: '短袖',
    variants: [{ label: '白', file: 'polo_m_white.webp', anchor: 0.09, stretchFrom: 0.55 }],
  },
  {
    id: 'sweater', gender: 'm', season: '冬 · 针织', label: '毛衣',
    variants: [{ label: '深灰', file: 'sweater_m_gray.webp', anchor: 0.02, stretchFrom: 0.5 }],
  },
  {
    id: 'suit-f', gender: 'f', season: '冬 · 正装', label: '西装',
    variants: [
      { label: '藏蓝', file: 'suit_f_navy.webp', anchor: 0.06, stretchFrom: 0.55 },
      { label: '酒红', file: 'suit_f_wine.webp', anchor: 0.08, stretchFrom: 0.55 },
    ],
  },
  {
    id: 'shirt-f', gender: 'f', season: '春秋 · 衬衫', label: '衬衫',
    variants: [{ label: '白', file: 'shirt_f_white.webp', anchor: 0.05, stretchFrom: 0.55 }],
  },
  {
    id: 'polo-f', gender: 'f', season: '夏 · 短袖', label: '短袖',
    variants: [{ label: '白', file: 'polo_f_white.webp', anchor: 0.08, stretchFrom: 0.55 }],
  },
  {
    id: 'sweater-f', gender: 'f', season: '冬 · 针织', label: '毛衣',
    variants: [{ label: '酒红', file: 'sweater_f_wine.webp', anchor: 0.02, stretchFrom: 0.5 }],
  },
];

const outfitsFor = (g) => OUTFITS.filter(o => o.gender === g);
const currentOutfit = () => outfitsFor(state.gender).find(o => o.id === state.outfit) || outfitsFor(state.gender)[0];
const currentVariant = () => {
  const o = currentOutfit();
  return o.variants[Math.min(state.variantIdx, o.variants.length - 1)];
};
const BG_LABEL = (id) => (BGS.find(b => b.id === id) || BGS[0]).label;
const SIZE_LABEL = (id) => (SIZES.find(s => s.id === id) || SIZES[0]).label.split(' ')[0];

/* ---------- 状态 ---------- */

const DEFAULT_STATE = {
  gender: 'm', outfit: 'suit', variantIdx: 0,
  size: '1in', bg: 'blue',
  bgRemove: true, tol: 24,
  shoulder: 56, outfitW: 115,   // 百分数
  dx: 0, dy: 0, zoom: 100,
};

let state = { ...DEFAULT_STATE };
let origCanvas = null;       // 原图（已降采样、已按 EXIF 转正）
let maskedCanvas = null;     // 抠掉背景后的图（未抠背景时 = origCanvas）
let photoW = 0, photoH = 0;
let draftTimer = null;

/* ---------- 贴片图片缓存 ---------- */

const imgCache = new Map();     // file → Promise<HTMLImageElement>（去重加载）
const resolvedImgs = new Map(); // file → HTMLImageElement（加载完成即可绘制）

function loadCloth(file) {
  if (!imgCache.has(file)) {
    const p = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => { resolvedImgs.set(file, img); resolve(img); };
      img.onerror = () => { imgCache.delete(file); reject(new Error('贴片加载失败: ' + file)); };
      img.src = 'assets/' + file;
    });
    imgCache.set(file, p);
  }
  return imgCache.get(file);
}

/* ---------- 小工具 ---------- */

function show(msg, cls) {
  const s = $('status');
  s.textContent = msg;
  s.className = 'status ' + (cls || '');
}

function flash(btn, text) {
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  btn.textContent = text;
  setTimeout(() => { btn.textContent = btn.dataset.label; }, 1200);
}

function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    try { chrome.storage.local.set({ [DRAFT_KEY]: state }); } catch (e) { /* 无 storage 环境忽略 */ }
  }, 300);
}

/* ---------- ① 照片载入 ---------- */

const MAX_EDGE = 1400; // 降采样上限：够 300DPI 二寸输出，又保证抠图不卡

async function loadPhoto(source) {
  let bmp;
  try {
    bmp = await createImageBitmap(source, { imageOrientation: 'from-image' });
  } catch (e) {
    show('照片读取失败：' + e.message, 'error');
    return;
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
  photoW = Math.round(bmp.width * scale);
  photoH = Math.round(bmp.height * scale);
  origCanvas = document.createElement('canvas');
  origCanvas.width = photoW;
  origCanvas.height = photoH;
  const ctx = origCanvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, photoW, photoH);
  bmp.close && bmp.close();

  state.dx = 0; state.dy = 0; state.zoom = 100;
  $('zoom').value = 100; $('zoomVal').textContent = '100%';
  syncPhotoUI();
  await applyBackgroundRemoval(true);
  show('');
}

function syncPhotoUI() {
  const dz = $('dropzone');
  dz.classList.add('has-photo');
  $('dzText').innerHTML = '已载入照片 —— 点这里 / 拖入 / Ctrl+V 可<strong>换一张</strong>';
  $('photoInfo').hidden = false;
  $('photoInfo').textContent = `原图 ${photoW} × ${photoH} px（处理用）`;
  $('bgRemoveRow').hidden = false;
  for (const id of ['downloadBtn', 'copyBtn', 'sheetBtn']) $(id).disabled = false;
}

/* ---------- ① 抠背景：边缘漫水 + 羽化 ---------- */

async function applyBackgroundRemoval(showTip) {
  if (!origCanvas) return;
  if (!state.bgRemove) {
    maskedCanvas = origCanvas;
    render();
    if (showTip) show('已保留原背景', 'ok');
    return;
  }
  // 漫水在前一帧完成，这里让 UI 先刷新（大图抠图约几十毫秒，感知不到就不绕帧了）
  await new Promise(r => requestAnimationFrame(r));
  const W = photoW, H = photoH;
  const data = origCanvas.getContext('2d').getImageData(0, 0, W, H).data;

  // 参考底色：四条边像素的平均色
  let sr = 0, sg = 0, sb = 0, cnt = 0;
  const sampleAt = (x, y) => {
    const i = (y * W + x) * 4;
    sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; cnt++;
  };
  for (let x = 0; x < W; x += 2) { sampleAt(x, 0); sampleAt(x, H - 1); }
  for (let y = 0; y < H; y += 2) { sampleAt(0, y); sampleAt(W - 1, y); }
  sr /= cnt; sg /= cnt; sb /= cnt;

  const stepTol = state.tol;              // 相邻像素允许的色差（漫水步长，适应渐变墙）
  const globTol = state.tol * 1.5;        // 与参考底色的最大允许偏差（收紧：防止漫水顺着
                                          // 边缘抗锯齿的渐变斜坡爬进肤色/衣服）
  const dist2 = (r, g, b) => {
    const dr = r - sr, dg = g - sg, db = b - sb;
    return dr * dr + dg * dg + db * db;
  };
  const stepTol2 = stepTol * stepTol * 3;
  const globTol2 = globTol * globTol * 3;

  const isBg = new Uint8Array(W * H);
  const queue = new Int32Array(W * H);
  let qh = 0, qt = 0;
  const push = (p) => { isBg[p] = 1; queue[qt++] = p; };
  // 种子：四条边上贴近参考色的像素
  for (let x = 0; x < W; x++) {
    if (dist2(data[x * 4], data[x * 4 + 1], data[x * 4 + 2]) <= globTol2) push(x);
    const p = (H - 1) * W + x;
    if (!isBg[p] && dist2(data[p * 4], data[p * 4 + 1], data[p * 4 + 2]) <= globTol2) push(p);
  }
  for (let y = 0; y < H; y++) {
    const p1 = y * W, p2 = y * W + W - 1;
    if (!isBg[p1] && dist2(data[p1 * 4], data[p1 * 4 + 1], data[p1 * 4 + 2]) <= globTol2) push(p1);
    if (!isBg[p2] && dist2(data[p2 * 4], data[p2 * 4 + 1], data[p2 * 4 + 2]) <= globTol2) push(p2);
  }
  // BFS 漫水：与上一个背景像素颜色连续、且整体仍贴近参考底色，才判为背景
  // （两个条件缺一不可：只看步进会被边缘抗锯齿的渐变斜坡带进人像里）
  const near = (p, q) => {
    const a = p * 4, b = q * 4;
    const dr = data[a] - data[b], dg = data[a + 1] - data[b + 1], db = data[a + 2] - data[b + 2];
    return dr * dr + dg * dg + db * db <= stepTol2;
  };
  const nearGlob = (p) => dist2(data[p * 4], data[p * 4 + 1], data[p * 4 + 2]) <= globTol2;
  while (qh < qt) {
    const p = queue[qh++];
    const x = p % W, y = (p / W) | 0;
    if (x > 0 && !isBg[p - 1] && near(p, p - 1) && nearGlob(p - 1)) push(p - 1);
    if (x < W - 1 && !isBg[p + 1] && near(p, p + 1) && nearGlob(p + 1)) push(p + 1);
    if (y > 0 && !isBg[p - W] && near(p, p - W) && nearGlob(p - W)) push(p - W);
    if (y < H - 1 && !isBg[p + W] && near(p, p + W) && nearGlob(p + W)) push(p + W);
  }

  // 写 alpha + 1px 羽化（盒模糊 alpha 通道，发丝边缘不发硬）
  const alpha = new Float32Array(W * H);
  for (let p = 0; p < W * H; p++) alpha[p] = isBg[p] ? 0 : 255;
  const blurred = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && xx < W && yy >= 0 && yy < H) { s += alpha[yy * W + xx]; n++; }
      }
      blurred[y * W + x] = s / n;
    }
  }
  const out = new ImageData(W, H);
  out.data.set(data);
  for (let p = 0; p < W * H; p++) out.data[p * 4 + 3] = blurred[p];
  maskedCanvas = document.createElement('canvas');
  maskedCanvas.width = W;
  maskedCanvas.height = H;
  maskedCanvas.getContext('2d').putImageData(out, 0, 0);

  const pct = Math.round(qt / (W * H) * 100);
  render();
  if (showTip) show(`抠背景完成：移除了约 ${pct}% 的像素（一般 30%~60% 属正常；抠多了调小容差）`, 'ok');
}

/* ---------- 服装贴片绘制 ---------- */

function drawClothing(ctx, W, H) {
  if (!origCanvas) return; // 没照片的空预览不画贴片
  const variant = currentVariant();
  const el = resolvedImgs.get(variant.file);
  if (!el) return;

  const shoulderY = H * state.shoulder / 100;
  // 贴片必须从肩线一直盖到照片底边（底部再压 4% 余量防悬空）
  const needDh = (H - shoulderY + 0.04 * H) / (1 - variant.anchor);
  const srcW = el.naturalWidth, srcH = el.naturalHeight;
  let dw = W * state.outfitW / 100;
  const dhNat = dw * srcH / srcW;
  const dh = Math.max(dhNat, needDh);
  const yTop = shoulderY - variant.anchor * dh;

  // 两段式绘制：stretchFrom 以上的部分（领口/领带结）保持原比例，
  // 以下的躯干部分按需垂直拉伸补足高度（领带变长、面料拉长，符合真实服装形变）
  const cut = Math.round(srcH * (variant.stretchFrom || 0.55));
  const dCut = cut / srcH * dhNat;
  const x = (W - dw) / 2;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(el, 0, 0, srcW, cut, x, yTop, dw, Math.min(dCut, dh));
  if (dh > dCut) {
    ctx.drawImage(el, 0, cut, srcW, srcH - cut, x, yTop + dCut, dw, dh - dCut);
  }
}

/* ---------- 渲染 ---------- */

// 画到目标画布（W×H，坐标系已按倍率设置）。withGuide 只在预览时画人脸参考框
function compose(ctx, W, H, withGuide) {
  // ① 底色
  const bg = BGS.find(b => b.id === state.bg);
  if (bg.grad) {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, bg.css[0]);
    g.addColorStop(1, bg.css[1]);
    ctx.fillStyle = g;
  } else {
    ctx.fillStyle = bg.css;
  }
  ctx.fillRect(0, 0, W, H);

  // ② 照片（cover 基准 + 缩放 + 拖移）
  if (maskedCanvas) {
    const base = Math.max(W / photoW, H / photoH);
    const s = base * (state.zoom / 100);
    const dw = photoW * s, dh = photoH * s;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(maskedCanvas, (W - dw) / 2 + state.dx, (H - dh) / 2 + state.dy, dw, dh);
  }

  // ③ 服装贴片
  drawClothing(ctx, W, H);

  // ④ 人脸参考框（仅预览）
  if (withGuide) {
    ctx.save();
    ctx.strokeStyle = 'rgba(120,160,255,0.9)';
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = Math.max(1, W / 220);
    ctx.beginPath();
    ctx.ellipse(W / 2, H * 0.36, W * 0.21, H * 0.155, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

const pv = $('preview');

function render() {
  if (!origCanvas) return;
  const size = SIZES.find(s => s.id === state.size);
  const scale = Math.max(2, Math.min(3, 900 / size.h)); // 预览按 2~3 倍渲染，高分屏不发虚
  pv.width = size.w * scale;
  pv.height = size.h * scale;
  // 显示尺寸：高度不超过 420px，宽度不超过 320px，按比例取小
  const cssScale = Math.min(320 / size.w, 420 / size.h);
  pv.style.width = Math.round(size.w * cssScale) + 'px';
  pv.style.height = Math.round(size.h * cssScale) + 'px';
  const ctx = pv.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  compose(ctx, size.w, size.h, true);
  $('exportMeta').textContent = `导出：${size.w} × ${size.h} px（300 DPI · ${SIZE_LABEL(state.size)} · ${BG_LABEL(state.bg)}）`;
}

/* ---------- 预览交互：拖动移动照片，滚轮缩放 ---------- */

let dragging = null;

pv.addEventListener('pointerdown', (e) => {
  if (!origCanvas) return;
  e.preventDefault();
  try { pv.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
  dragging = { x: e.clientX, y: e.clientY, dx: state.dx, dy: state.dy };
  pv.classList.add('dragging');
});
pv.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const size = SIZES.find(s => s.id === state.size);
  const f = size.w / pv.clientWidth; // CSS 像素 → 导出像素
  state.dx = dragging.dx + (e.clientX - dragging.x) * f;
  state.dy = dragging.dy + (e.clientY - dragging.y) * f;
  render();
});
const endDrag = () => { if (dragging) { dragging = null; pv.classList.remove('dragging'); saveDraft(); } };
pv.addEventListener('pointerup', endDrag);
pv.addEventListener('pointercancel', endDrag);

pv.addEventListener('wheel', (e) => {
  if (!origCanvas) return;
  e.preventDefault();
  const z = Math.min(300, Math.max(40, state.zoom * Math.exp(-e.deltaY * 0.0012)));
  state.zoom = Math.round(z);
  $('zoom').value = state.zoom;
  $('zoomVal').textContent = state.zoom + '%';
  render();
  saveDraft();
}, { passive: false });

/* ---------- 控件绑定 ---------- */

function renderGender() {
  for (const b of $('genderSeg').querySelectorAll('button')) b.classList.toggle('active', b.dataset.g === state.gender);
}

function renderOutfitChips() {
  const box = $('outfitChips');
  box.innerHTML = '';
  for (const o of outfitsFor(state.gender)) {
    const b = document.createElement('button');
    b.className = 'style-chip' + (o.id === state.outfit ? ' active' : '');
    b.innerHTML = `<span class="season">${o.season}</span>${o.label}`;
    b.onclick = () => { state.outfit = o.id; state.variantIdx = 0; renderOutfitChips(); renderVariants(); ensureClothAndRender(); saveDraft(); };
    box.appendChild(b);
  }
}

function renderVariants() {
  const box = $('colorSwatches');
  box.innerHTML = '';
  const o = currentOutfit();
  if (state.variantIdx >= o.variants.length) state.variantIdx = 0;
  o.variants.forEach((v, idx) => {
    const b = document.createElement('button');
    b.className = 'swatch img-swatch' + (idx === state.variantIdx ? ' active' : '');
    b.title = v.label;
    b.setAttribute('aria-label', `款式：${o.label}·${v.label}`);
    const thumb = document.createElement('img');
    thumb.src = 'assets/' + v.file;
    thumb.alt = v.label;
    b.appendChild(thumb);
    b.onclick = () => { state.variantIdx = idx; renderVariants(); ensureClothAndRender(); saveDraft(); };
    box.appendChild(b);
  });
}

// 确保当前贴片图已加载，加载完成后刷新预览
function ensureClothAndRender() {
  const file = currentVariant().file;
  const cached = imgCache.get(file);
  if (cached && cached instanceof HTMLImageElement) { render(); return; }
  loadCloth(file).then(() => render()).catch(e => show(e.message, 'error'));
}

function renderBgSwatches() {
  const box = $('bgSwatches');
  box.innerHTML = '';
  for (const bg of BGS) {
    const b = document.createElement('button');
    b.className = 'bg-swatch' + (bg.id === state.bg ? ' active' : '');
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = Array.isArray(bg.css)
      ? `linear-gradient(${bg.css[0]}, ${bg.css[1]})`
      : bg.css;
    b.append(dot, document.createTextNode(bg.label));
    b.onclick = () => { state.bg = bg.id; renderBgSwatches(); render(); saveDraft(); };
    box.appendChild(b);
  }
}

function renderSizes() {
  const sel = $('sizeSel');
  sel.innerHTML = '';
  for (const s of SIZES) {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = `${s.label}（${s.w}×${s.h}px）`;
    sel.appendChild(opt);
  }
  sel.value = state.size;
  const s = SIZES.find(x => x.id === state.size);
  $('sizeHint').textContent = `${s.mm[0]}×${s.mm[1]}mm @ 300DPI`;
}

$('genderSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-g]');
  if (!b) return;
  state.gender = b.dataset.g;
  const list = outfitsFor(state.gender);
  if (!list.some(o => o.id === state.outfit)) state.outfit = list[0].id;
  state.variantIdx = 0;
  renderGender(); renderOutfitChips(); renderVariants(); ensureClothAndRender(); saveDraft();
});

$('tol').addEventListener('input', function () {
  state.tol = Number(this.value);
  $('tolVal').textContent = this.value;
});
$('tol').addEventListener('change', () => applyBackgroundRemoval(false)); // 松手才算，拖动不卡

$('bgRemoveChk').addEventListener('change', function () {
  state.bgRemove = this.checked;
  $('tolRow').style.opacity = this.checked ? '1' : '0.4';
  applyBackgroundRemoval(false);
  saveDraft();
});

$('shoulder').addEventListener('input', function () {
  state.shoulder = Number(this.value);
  $('shoulderVal').textContent = this.value + '%';
  render(); saveDraft();
});
$('outfitW').addEventListener('input', function () {
  state.outfitW = Number(this.value);
  $('outfitWVal').textContent = this.value + '%';
  render(); saveDraft();
});

$('zoom').addEventListener('input', function () {
  state.zoom = Number(this.value);
  $('zoomVal').textContent = this.value + '%';
  render(); saveDraft();
});

$('sizeSel').addEventListener('change', function () {
  state.size = this.value;
  renderSizes(); render(); saveDraft();
});

$('centerBtn').onclick = () => { state.dx = 0; render(); saveDraft(); };
$('fitBtn').onclick = () => {
  state.dx = 0; state.dy = 0; state.zoom = 100;
  $('zoom').value = 100; $('zoomVal').textContent = '100%';
  render(); saveDraft();
};

/* ---------- 上传交互：点击 / 拖拽 / 粘贴 ---------- */

const dz = $('dropzone');
const fileInput = $('fileInput');

dz.addEventListener('click', () => fileInput.click());
dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
fileInput.addEventListener('change', function () {
  if (this.files && this.files[0]) loadPhoto(this.files[0]);
  this.value = ''; // 允许连续选同一张
});
['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
dz.addEventListener('drop', (e) => {
  const f = [...(e.dataTransfer?.files || [])].find(x => x.type.startsWith('image/'));
  if (f) loadPhoto(f);
});
window.addEventListener('paste', (e) => {
  const item = [...(e.clipboardData?.items || [])].find(x => x.type.startsWith('image/'));
  if (item) loadPhoto(item.getAsFile());
});

// 示例照片：程序合成的一张「纯色墙 + 人像」竖照，方便没照片时看全流程效果
$('demoBtn').onclick = () => {
  const W = 700, H = 950;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const wall = ctx.createLinearGradient(0, 0, 0, H);
  wall.addColorStop(0, '#e2e8ee');
  wall.addColorStop(1, '#ccd6de');
  ctx.fillStyle = wall;
  ctx.fillRect(0, 0, W, H);
  // 肩膀（旧衣服，测试换装遮挡）
  ctx.fillStyle = '#7c8f9c';
  ctx.beginPath();
  ctx.moveTo(W * 0.24, H);
  ctx.quadraticCurveTo(W * 0.27, H * 0.72, W * 0.5, H * 0.68);
  ctx.quadraticCurveTo(W * 0.73, H * 0.72, W * 0.76, H);
  ctx.closePath();
  ctx.fill();
  // 脖子
  ctx.fillStyle = '#ddb490';
  ctx.fillRect(W * 0.455, H * 0.47, W * 0.09, H * 0.18);
  // 头
  ctx.fillStyle = '#e8c39c';
  ctx.beginPath();
  ctx.ellipse(W * 0.5, H * 0.34, W * 0.155, H * 0.16, 0, 0, Math.PI * 2);
  ctx.fill();
  // 头发
  ctx.fillStyle = '#332b28';
  ctx.beginPath();
  ctx.ellipse(W * 0.5, H * 0.29, W * 0.158, H * 0.115, 0, Math.PI, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(W * 0.345, H * 0.33, W * 0.02, H * 0.07, 0.15, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(W * 0.655, H * 0.33, W * 0.02, H * 0.07, -0.15, 0, Math.PI * 2);
  ctx.fill();
  // 眉眼嘴
  ctx.fillStyle = '#2c2622';
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(W * (0.5 + side * 0.06), H * 0.315, W * 0.045, H * 0.008, side * 0.12, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#4a3830';
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(W * (0.5 + side * 0.06), H * 0.345, W * 0.022, H * 0.014, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = '#b06a5a';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(W * 0.5, H * 0.42, W * 0.05, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.stroke();
  loadPhoto(c);
};

/* ---------- 导出 ---------- */

function exportCanvas() {
  if (!origCanvas) { show('请先载入照片', 'error'); return null; }
  const size = SIZES.find(s => s.id === state.size);
  const c = document.createElement('canvas');
  c.width = size.w;
  c.height = size.h;
  compose(c.getContext('2d'), size.w, size.h, false); // 导出不含参考框
  return c;
}

function fileName(ext) {
  const s = SIZES.find(x => x.id === state.size);
  return `证件照_${SIZE_LABEL(state.size)}_${BG_LABEL(state.bg)}_${s.w}x${s.h}.${ext}`;
}

$('downloadBtn').onclick = function () {
  const c = exportCanvas();
  if (!c) return;
  c.toBlob((blob) => {
    if (!blob) { show('导出失败：画布无法编码为 PNG', 'error'); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName('png');
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    flash(this, '已下载 ✓');
  }, 'image/png');
};

$('copyBtn').onclick = function () {
  const c = exportCanvas();
  if (!c) return;
  navigator.clipboard.write([new ClipboardItem({ 'image/png': new Promise(r => c.toBlob(r, 'image/png')) })])
    .then(() => flash(this, '已复制 ✓'))
    .catch(e => show(`复制图片失败（${e.message}），可用「下载 PNG」代替`, 'error'));
};

// 六寸排版照：152×102mm @300DPI = 1795×1205，自动铺满 + 裁切线
$('sheetBtn').onclick = function () {
  const c = exportCanvas();
  if (!c) return;
  const SW = 1795, SH = 1205, margin = 28, gap = 10;
  const sheet = document.createElement('canvas');
  sheet.width = SW;
  sheet.height = SH;
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, SW, SH);
  const cols = Math.max(1, Math.floor((SW - 2 * margin + gap) / (c.width + gap)));
  const rows = Math.max(1, Math.floor((SH - 2 * margin + gap) / (c.height + gap)));
  const ox = (SW - (cols * c.width + (cols - 1) * gap)) / 2;
  const oy = (SH - (rows * c.height + (rows - 1) * gap)) / 2;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const x = ox + col * (c.width + gap), y = oy + r * (c.height + gap);
      ctx.drawImage(c, x, y);
      ctx.strokeStyle = '#c9c9c9';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(x + 0.5, y + 0.5, c.width - 1, c.height - 1);
      ctx.setLineDash([]);
    }
  }
  const a = document.createElement('a');
  a.href = sheet.toDataURL('image/png');
  a.download = `六寸排版_${SIZE_LABEL(state.size)}_${cols}x${rows}.png`;
  a.click();
  flash(this, '已下载 ✓');
  show(`六寸相纸排了 ${cols} × ${rows} = ${cols * rows} 张，虚线为裁切线`, 'ok');
};

/* ---------- 初始化 ---------- */

(async () => {
  let draft = null;
  try {
    const got = await chrome.storage.local.get([DRAFT_KEY]);
    draft = got[DRAFT_KEY];
  } catch (e) { /* 无 storage 环境按默认启动 */ }
  if (draft && typeof draft === 'object') {
    state = { ...DEFAULT_STATE, ...draft };
    if (!outfitsFor(state.gender).some(o => o.id === state.outfit)) state.outfit = outfitsFor(state.gender)[0].id;
    if (!SIZES.some(s => s.id === state.size)) state.size = '1in';
    if (!BGS.some(b => b.id === state.bg)) state.bg = 'blue';
    if (typeof state.variantIdx !== 'number') state.variantIdx = 0;
  }

  // 同步控件
  renderGender(); renderOutfitChips(); renderVariants(); renderBgSwatches(); renderSizes();
  $('tol').value = state.tol; $('tolVal').textContent = state.tol;
  $('bgRemoveChk').checked = state.bgRemove;
  $('tolRow').style.opacity = state.bgRemove ? '1' : '0.4';
  $('shoulder').value = state.shoulder; $('shoulderVal').textContent = state.shoulder + '%';
  $('outfitW').value = state.outfitW; $('outfitWVal').textContent = state.outfitW + '%';
  $('zoom').value = state.zoom; $('zoomVal').textContent = state.zoom + '%';

  // 预加载当前款贴片后渲染空框预览
  try {
    await loadCloth(currentVariant().file);
  } catch (e) { /* 贴片缺失时页面仍可用，导出时提示 */ }

  // 没有照片时先渲染一张底色空框，让用户看到规格效果
  const size = SIZES.find(s => s.id === state.size);
  pv.width = size.w * 2;
  pv.height = size.h * 2;
  pv.style.width = Math.min(300, size.w) + 'px';
  pv.style.height = Math.round(Math.min(300, size.w) * size.h / size.w) + 'px';
  const ctx = pv.getContext('2d');
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  compose(ctx, size.w, size.h, true);
  $('exportMeta').textContent = `导出：${size.w} × ${size.h} px（300 DPI · ${SIZE_LABEL(state.size)} · ${BG_LABEL(state.bg)}）`;
})();
