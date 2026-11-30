// 电子签名引擎：纯函数、不碰 document（回放测试直接加载本文件）；画布上下文 / 文字测量由调用方传入
// ① 姓名 → 艺术签名：layoutSignature 逐字排版变形 + drawLayout 绘制 + paintSignature 裁边出图
// ② 手写笔迹：prepareStroke 平滑 + 变宽度描边（drawStroke）

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

// smoothstep：x 截断到 [0,1] 后缓入缓出（0→0，1→1）
function smooth01(x) {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}

/* ---------- 确定性随机：同名同样式每次结果一致，点「换一版」才变 ---------- */

// FNV-1a 32 位哈希：把字符串变成随机种子
function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// mulberry32：32 位状态的伪随机数发生器，返回产出 [0,1) 的函数
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- 墨色 ---------- */

const INKS = [
  { id: 'black', label: '碳素黑', color: '#1c1c1c' },
  { id: 'navy', label: '蓝黑', color: '#1e3a8a' },
  { id: 'blue', label: '纯蓝', color: '#1d4ed8' },
  { id: 'red', label: '朱红', color: '#c62828' },
];

function inkColor(id) {
  const k = INKS.find(i => i.id === id);
  return k ? k.color : INKS[0].color;
}

/* ---------- 字体风格：取自本机已安装的手写 / 书法字体，启动时逐个探测，没装的不显示 ---------- */
// primary = 探测用的字体族名（任一命中即算可用）；sample = 探测样字；cjk / latin = 中文 / 西文字符各自用的字体栈
// 后两项栈里都留了后备，即使字体后来被卸载也能出图
const STYLES = [
  // ---- 中文名（逐字变形）----
  {
    id: 'xingkai', label: '行楷', group: 'cjk', primary: ['STXingkai', 'Xingkai SC'], sample: '签名',
    cjk: '"STXingkai", "Xingkai SC", "KaiTi", "Kaiti SC", serif',
    latin: '"STXingkai", "Xingkai SC", "Segoe Script", "Brush Script MT", cursive',
  },
  {
    id: 'kai', label: '楷体', group: 'cjk', primary: ['KaiTi', 'Kaiti SC', 'STKaiti', 'AR PL UKai CN'], sample: '签名',
    cjk: '"KaiTi", "Kaiti SC", "STKaiti", "AR PL UKai CN", serif',
    latin: '"KaiTi", "Kaiti SC", "Segoe Script", "Brush Script MT", cursive',
  },
  {
    id: 'shuti', label: '舒体', group: 'cjk', primary: ['FZShuTi'], sample: '签名',
    cjk: '"FZShuTi", "KaiTi", "Kaiti SC", serif',
    latin: '"FZShuTi", "KaiTi", cursive',
  },
  {
    id: 'yaoti', label: '姚体', group: 'cjk', primary: ['FZYaoti'], sample: '签名',
    cjk: '"FZYaoti", "KaiTi", "Kaiti SC", serif',
    latin: '"FZYaoti", "KaiTi", cursive',
  },
  {
    id: 'lishu', label: '隶书', group: 'cjk', primary: ['LiSu', 'STLiti', 'Libian SC', 'Baoli SC'], sample: '签名',
    cjk: '"LiSu", "STLiti", "Libian SC", "Baoli SC", "KaiTi", serif',
    latin: '"LiSu", "STLiti", "KaiTi", cursive',
  },
  {
    id: 'xinwei', label: '新魏', group: 'cjk', primary: ['STXinwei', 'Weibei SC'], sample: '签名',
    cjk: '"STXinwei", "Weibei SC", "KaiTi", serif',
    latin: '"STXinwei", "KaiTi", cursive',
  },
  {
    id: 'hannotate', label: '手札体', group: 'cjk', primary: ['Hannotate SC'], sample: '签名',
    cjk: '"Hannotate SC", "KaiTi", "Kaiti SC", serif',
    latin: '"Hannotate SC", "Segoe Script", cursive',
  },
  {
    id: 'hanzipen', label: '翩翩体', group: 'cjk', primary: ['Hanzipen SC'], sample: '签名',
    cjk: '"Hanzipen SC", "KaiTi", "Kaiti SC", serif',
    latin: '"Hanzipen SC", "Segoe Script", cursive',
  },
  // ---- 英文名（整个单词作为一个排版单元，保住花体连笔）----
  {
    id: 'segoe-script', label: '手写体', group: 'latin', primary: ['Segoe Script'], sample: 'Sign',
    cjk: '"KaiTi", "Kaiti SC", "STKaiti", serif',
    latin: '"Segoe Script", "Lucida Handwriting", "Brush Script MT", cursive',
  },
  {
    id: 'brush', label: '毛笔', group: 'latin', primary: ['Brush Script MT'], sample: 'Sign',
    cjk: '"KaiTi", "Kaiti SC", "STKaiti", serif',
    latin: '"Brush Script MT", "Segoe Script", cursive',
  },
  {
    id: 'lucida', label: '钢笔', group: 'latin', primary: ['Lucida Handwriting'], sample: 'Sign',
    cjk: '"KaiTi", "Kaiti SC", "STKaiti", serif',
    latin: '"Lucida Handwriting", "Segoe Script", cursive',
  },
  {
    id: 'inkfree', label: '墨迹', group: 'latin', primary: ['Ink Free'], sample: 'Sign',
    cjk: '"KaiTi", "Kaiti SC", "STKaiti", serif',
    latin: '"Ink Free", "Segoe Print", cursive',
  },
  {
    id: 'gabriola', label: '花体', group: 'latin', primary: ['Gabriola'], sample: 'Sign',
    cjk: '"KaiTi", "Kaiti SC", "STKaiti", serif',
    latin: '"Gabriola", "Palace Script MT", cursive',
  },
  {
    id: 'palace', label: '宫廷体', group: 'latin', primary: ['Palace Script MT'], sample: 'Sign',
    cjk: '"KaiTi", "Kaiti SC", "STKaiti", serif',
    latin: '"Palace Script MT", "Gabriola", cursive',
  },
  {
    id: 'edwardian', label: '爱德华', group: 'latin', primary: ['Edwardian Script ITC'], sample: 'Sign',
    cjk: '"KaiTi", "Kaiti SC", "STKaiti", serif',
    latin: '"Edwardian Script ITC", "Palace Script MT", cursive',
  },
  {
    id: 'vladimir', label: '斜体花字', group: 'latin', primary: ['Vladimir Script'], sample: 'Sign',
    cjk: '"KaiTi", "Kaiti SC", "STKaiti", serif',
    latin: '"Vladimir Script", "Brush Script MT", cursive',
  },
  {
    id: 'french', label: '法式', group: 'latin', primary: ['French Script MT'], sample: 'Sign',
    cjk: '"KaiTi", "Kaiti SC", "STKaiti", serif',
    latin: '"French Script MT", "Palace Script MT", cursive',
  },
  {
    id: 'freestyle', label: '自由体', group: 'latin', primary: ['Freestyle Script'], sample: 'Sign',
    cjk: '"KaiTi", "Kaiti SC", "STKaiti", serif',
    latin: '"Freestyle Script", "Segoe Print", cursive',
  },
  {
    id: 'segprint', label: '手写印刷', group: 'latin', primary: ['Segoe Print'], sample: 'Sign',
    cjk: '"KaiTi", "Kaiti SC", "STKaiti", serif',
    latin: '"Segoe Print", "Bradley Hand", cursive',
  },
  {
    id: 'snell', label: '圆体', group: 'latin', primary: ['Snell Roundhand', 'Apple Chancery'], sample: 'Sign',
    cjk: '"KaiTi", "Kaiti SC", "STKaiti", serif',
    latin: '"Snell Roundhand", "Apple Chancery", "Zapfino", cursive',
  },
  // ---- 兜底（primary 为空 = 永不探测命中，只在一款字体都没有时被拿出来保证能出图）----
  { id: 'latin-fallback', label: '默认字体', group: 'latin', primary: [], sample: 'Sign', cjk: 'serif', latin: 'cursive' },
];

function styleById(id) {
  return STYLES.find(s => s.id === id) || STYLES.find(s => s.id === 'kai');
}

// 字体可用性探测：同一串样字，分别量「后备字体」与「待测字体, 后备字体」的排版宽度和墨迹框；
// 待测字体没装时两者完全相同；装了则字形被它接管，数值必变。
// （不能只比宽度：中文字体几乎全是等宽全角，楷体和宋体量出来一样宽）
function fontAvailable(ctx, families, sample) {
  const sig = () => {
    const m = ctx.measureText(sample);
    return [m.width, m.actualBoundingBoxLeft, m.actualBoundingBoxRight, m.actualBoundingBoxAscent, m.actualBoundingBoxDescent].join(',');
  };
  for (const family of families) {
    let hit = true;
    for (const base of ['serif', 'monospace']) {
      ctx.font = `72px ${base}`;
      const s0 = sig();
      ctx.font = `72px "${family}", ${base}`;
      if (sig() === s0) { hit = false; break; }
    }
    if (hit) return true;
  }
  return false;
}

// 当前姓名能用的样式：含中文 → 中文书法体（末位兜底「楷体」）；纯西文 → 西文手写体（一款都没有时兜底默认字体）
function stylesFor(name, available) {
  const cjk = hasCJK(name);
  const list = available.filter(s => s.group === (cjk ? 'cjk' : 'latin'));
  if (cjk) {
    if (!list.some(s => s.id === 'kai')) list.push(styleById('kai'));
  } else if (!list.length) {
    list.push(styleById('latin-fallback'));
  }
  return list;
}

/* ---------- 姓名排版（艺术签名） ---------- */

const BASE_SIZE = 120; // 基准字号（px）：排版按这个尺寸算，导出时整体放大
// skew 倾斜角（度，正=右倾）；jitterScale 大小参差 / jitterLift 上下错落（0~1）；
// spacing 字距（相对字号的比例，负数 = 字与字叠压出连笔感）；weight 描边加粗（px）；underline 收笔线
// 默认值是拿楷体 / Segoe Script 在多个姓名上目测定的：这个档位姓名之间有大小主次、有动感；
// 字距再压紧（-16% 以下）「娜娜」这类笔画多的相邻字会糊在一起
const DEFAULT_OPTS = { size: BASE_SIZE, skew: 18, jitterScale: 0.5, jitterLift: 0.5, spacing: -0.1, weight: 0.9, underline: false };

// 各类字符的估算字身盒（相对字号）：[基线上方, 基线下方, 左右余量]。西文花体的长笔画上下都可能远超字高
const GLYPH_BOX = { cjk: [0.9, 0.14, 0.04], latin: [0.95, 0.4, 0.14], sym: [0.9, 0.14, 0.06] };

// 是否中日韩文字：汉字（含辅助平面扩展区）/ 假名 / 谚文 / 全角符号。
// 用码位数比较而不写正则：不用操心字符类里区间的排列顺序，也避免源码里的码点转义写法出错。
function isCJKChar(ch) {
  const c = ch.codePointAt(0);
  return (c >= 0x2e80 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xf900 && c <= 0xfaff)
    || (c >= 0xff00 && c <= 0xffef) || (c >= 0x20000 && c <= 0x3ffff);
}

// 西文排版单元允许的字符：字母、数字，以及姓名里常见的 . , ' -
const LATIN_RE = /[A-Za-z0-9.,'\-]/;

function hasCJK(name) {
  return Array.from(String(name || '')).some(isCJKChar);
}

// 把姓名拆成排版单元：中文逐字成单元（可单独变形），西文按单词整体成单元（保住连笔），多余空格合并
function splitUnits(name) {
  const out = [];
  for (const ch of Array.from(String(name || '').trim())) {
    const t = /\s/.test(ch) ? 'space' : isCJKChar(ch) ? 'cjk' : LATIN_RE.test(ch) ? 'latin' : 'sym';
    const last = out[out.length - 1];
    if (t === 'space') {
      if (last && last.t !== 'space') out.push({ t: 'space', ch: ' ' });
    } else if (t === 'latin' && last && last.t === 'latin') {
      last.ch += ch;
    } else {
      out.push({ t, ch });
    }
  }
  return out;
}

// 排版主函数。measure(text, font) 由调用方提供（canvas measureText 的宽度），rng 是确定性随机源。
// 返回 null 表示没有可排的字符。
function layoutSignature(name, style, opts, measure, rng) {
  const S = opts.size;
  const ASC = 0.9 * S; // 基线位置 = 字身盒上沿到基线
  const k = -Math.tan((opts.skew * Math.PI) / 180); // 横向斜切系数（绕基线，负号使正角度 = 右倾）
  const units = [];
  let penX = 0;

  for (const u of splitUnits(name)) {
    if (u.t === 'space') { penX += 0.26 * S; continue; }
    const font = `${S}px ${u.t === 'latin' ? style.latin : style.cjk}`;
    const w = measure(u.ch, font);
    const unit = { t: u.t, ch: u.ch, font, w, x: penX, y: ASC, sx: 1, sy: 1, rot: 0 };
    if (u.t === 'cjk') {
      // 每个字抽 4 个随机数决定 横向缩放 / 纵向缩放 / 升降 / 旋转；不管滑杆是不是 0 都照抽，保证拖滑杆时版面不乱跳
      const bias = units.length === 0 ? 0.06 : 0; // 首字（姓）略放大，签名有主次
      unit.sx = 1 + bias + (rng() - 0.5) * 0.7 * opts.jitterScale;
      unit.sy = 1 + bias + (rng() - 0.5) * 0.7 * opts.jitterScale;
      unit.y += (rng() - 0.5) * 0.44 * S * opts.jitterLift;
      unit.rot = (rng() - 0.5) * 0.2 * opts.jitterLift;
      penX += w * unit.sx + opts.spacing * S;
    } else {
      penX += w + 0.05 * S;
    }
    units.push(unit);
  }
  if (!units.length) return null;

  // 估算包围盒：把每个字的字身盒四角经 缩放→旋转→斜切 后取并集（只求不裁字，精确边界出图时再扫像素）
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x, y) => {
    const sx = x + k * (y - ASC);
    if (sx < minX) minX = sx;
    if (sx > maxX) maxX = sx;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const u of units) {
    const [up, down, side] = GLYPH_BOX[u.t];
    const cos = Math.cos(u.rot), sin = Math.sin(u.rot);
    for (const [px, py] of [[-side * S, -up * S], [u.w + side * S, -up * S], [u.w + side * S, down * S], [-side * S, down * S]]) {
      const x = px * u.sx, y = py * u.sy;
      grow(u.x + x * cos - y * sin, u.y + x * sin + y * cos);
    }
  }

  // 收笔线：一条从左到右逐渐变细、微微下弧的线，落在最低的那个字下方
  let underline = null;
  if (opts.underline) {
    const first = units[0], last = units[units.length - 1];
    const x0 = first.x, x1 = last.x + last.w * last.sx + 0.06 * S;
    const low = Math.max(...units.map(u => u.y + GLYPH_BOX[u.t][1] * S * u.sy));
    const y = low + 0.05 * S, amp = 0.035 * S, N = 28;
    const pts = [], widths = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      pts.push({ x: x0 + (x1 - x0) * t, y: y + amp * Math.sin(Math.PI * t) });
      widths.push(S * 0.034 * (1 - 0.82 * t));
    }
    for (let i = 0; i <= N; i++) {
      grow(pts[i].x, pts[i].y - widths[i] / 2);
      grow(pts[i].x, pts[i].y + widths[i] / 2);
    }
    underline = { pts, widths };
  }

  return { S, ASC, k, weight: opts.weight, units, underline, minX, minY, width: maxX - minX, height: maxY - minY };
}

// 把排版结果画到 ctx：排版包围盒左上角落在 (ox, oy)。只画墨迹，不铺背景。
function drawLayout(ctx, L, ink, ox, oy) {
  ctx.save();
  ctx.translate(ox - L.minX, oy - L.minY);
  ctx.translate(0, L.ASC);
  ctx.transform(1, 0, L.k, 1, 0, 0); // 绕基线横向斜切
  ctx.translate(0, -L.ASC);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = ctx.strokeStyle = ink;
  ctx.lineJoin = ctx.lineCap = 'round';
  for (const u of L.units) {
    ctx.save();
    ctx.translate(u.x, u.y);
    ctx.rotate(u.rot);
    ctx.scale(u.sx, u.sy);
    ctx.font = u.font;
    if (L.weight > 0) { // 描边居中于轮廓，lineWidth 取两倍 = 每侧向外加粗 weight
      ctx.lineWidth = L.weight * 2;
      ctx.strokeText(u.ch, 0, 0);
    }
    ctx.fillText(u.ch, 0, 0);
    ctx.restore();
  }
  if (L.underline) drawStroke(ctx, L.underline.pts, L.underline.widths, ink);
  ctx.restore();
}

// 小端序下像素 alpha 在 32 位字的最高字节（先探测一次字节序，不写死）
const ALPHA_SHIFT = new Uint8Array(new Uint32Array([0x0a0b0c0d]).buffer)[0] === 0x0d ? 24 : 0;

// 扫描透明画布的 alpha 通道，返回有墨迹的像素包围盒（含端点）；一个墨点都没有返回 null
function inkBounds(ctx, w, h) {
  const px = new Uint32Array(ctx.getImageData(0, 0, w, h).data.buffer);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (px[row + x] >>> ALPHA_SHIFT) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

// 出图：先按倍率画到临时画布 → 扫 alpha 得到真实墨迹范围 → 按该范围加均匀留白重建最终画布。
// 两遍渲染换来「不裁字 + 四周留白一致」，字体估算盒偏大偏小都无所谓。
// 返回 false 表示一个墨点都没有（如系统缺中文字体）。
function paintSignature(canvas, L, ink, scale, bg) {
  let pad = 0, box = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const w = Math.ceil((L.width + pad * 2) * scale), h = Math.ceil((L.height + pad * 2) * scale);
    if (w > 16000 || h > 16000) return false;
    const tmp = new OffscreenCanvas(w, h);
    const tctx = tmp.getContext('2d');
    tctx.scale(scale, scale);
    drawLayout(tctx, L, ink, pad, pad);
    box = inkBounds(tctx, w, h);
    if (!box) return false;
    if (box.x0 > 0 && box.y0 > 0 && box.x1 < w - 1 && box.y1 < h - 1) break;
    pad = 0.4 * L.S; // 墨迹顶到了估算盒边沿：这款字体的笔画超出了字身盒，放宽一圈重画
  }
  const m = Math.max(2, Math.round(6 * scale)); // 留白：约 6 个基准像素
  canvas.width = box.x1 - box.x0 + 1 + m * 2;
  canvas.height = box.y1 - box.y0 + 1 + m * 2;
  const ctx = canvas.getContext('2d');
  if (bg === 'white') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.scale(scale, scale);
  drawLayout(ctx, L, ink, pad - box.x0 / scale + m / scale, pad - box.y0 / scale + m / scale);
  return true;
}

/* ---------- 手写笔迹 ---------- */

// 去掉挨得太近的重复点（否则该点前后邻点重合、法线退化，笔画会出现「掐腰」）
function dedupePoints(pts) {
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.hypot(p.x - last.x, p.y - last.y) < 0.3) continue;
    out.push({ x: p.x, y: p.y, p: p.p, t: p.t });
  }
  return out.length ? out : [{ x: pts[0].x, y: pts[0].y, p: pts[0].p, t: pts[0].t }];
}

// 逐点笔宽：压感笔用真实压力；鼠标 / 触摸没有压力，按书写速度模拟（越快越细，如同硬笔提锋）。
// 再按弧长做首尾收锋：起笔 8% 渐粗，收笔 25% 渐细。
function strokeWidths(pts, base, usePressure) {
  const n = pts.length;
  if (n === 1) return [base];
  const s = [0]; // 累计弧长
  for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  const total = s[n - 1] || 1;
  const out = new Array(n);
  let v = 0; // 指数滑动平均后的速度（px/ms）
  for (let i = 0; i < n; i++) {
    let f;
    if (usePressure) {
      f = 0.35 + 1.3 * (pts[i].p || 0.5);
    } else {
      if (i > 0) v = v * 0.65 + ((s[i] - s[i - 1]) / Math.max(1, pts[i].t - pts[i - 1].t)) * 0.35;
      f = clamp(1.3 - v * 0.5, 0.4, 1.3);
    }
    const t = s[i] / total;
    out[i] = base * f * smooth01(t / 0.08) * (0.3 + 0.7 * smooth01((1 - t) / 0.25));
  }
  return out;
}

// Chaikin 切角平滑：每条线段取 1/4、3/4 两点，迭代 iters 次；笔宽随位置线性插值，首尾点保持不动
function chaikin(pts, widths, iters) {
  let p = pts, w = widths;
  for (let n = 0; n < iters && p.length >= 3; n++) {
    const np = [p[0]], nw = [w[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i], b = p[i + 1];
      np.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25, p: a.p, t: a.t });
      nw.push(w[i] * 0.75 + w[i + 1] * 0.25);
      np.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75, p: b.p, t: b.t });
      nw.push(w[i] * 0.25 + w[i + 1] * 0.75);
    }
    np.push(p[p.length - 1]);
    nw.push(w[w.length - 1]);
    p = np;
    w = nw;
  }
  return { pts: p, widths: w };
}

// 原始采样点 → 可直接描边的笔画：去重 → 算笔宽 → 平滑
function prepareStroke(rawPts, base, usePressure) {
  const pts = dedupePoints(rawPts);
  return chaikin(pts, strokeWidths(pts, base, usePressure), 2);
}

// 中心线每个点的左右轮廓点：法线取「前一点→后一点」方向的垂线，半宽 = 该点笔宽 / 2
function strokeOutline(pts, widths) {
  const L = [], R = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i > 0 ? i - 1 : 0], b = pts[i < n - 1 ? i + 1 : n - 1];
    let nx = -(b.y - a.y), ny = b.x - a.x;
    const len = Math.hypot(nx, ny) || 1;
    nx /= len;
    ny /= len;
    const h = widths[i] / 2;
    L.push([pts[i].x + nx * h, pts[i].y + ny * h]);
    R.push([pts[i].x - nx * h, pts[i].y - ny * h]);
  }
  return { L, R };
}

// 笔画 = 左右轮廓围成的多边形 + 每个点上的圆片（圆头、圆转角）。
// 两者分开填充：放进同一路径的话环绕方向相抵，nonzero 规则下会出空洞。
function drawStroke(ctx, pts, widths, color) {
  if (!pts.length) return;
  const { L, R } = strokeOutline(pts, widths);
  const body = new Path2D(), caps = new Path2D();
  body.moveTo(L[0][0], L[0][1]);
  for (let i = 1; i < L.length; i++) body.lineTo(L[i][0], L[i][1]);
  for (let i = R.length - 1; i >= 0; i--) body.lineTo(R[i][0], R[i][1]);
  body.closePath();
  for (let i = 0; i < pts.length; i++) {
    caps.moveTo(pts[i].x + widths[i] / 2, pts[i].y);
    caps.arc(pts[i].x, pts[i].y, widths[i] / 2, 0, Math.PI * 2);
  }
  ctx.fillStyle = color;
  ctx.fill(body);
  ctx.fill(caps);
}

// 一组笔画（prepareStroke 的结果）的包围盒，已含笔宽
function strokesBBox(geos) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const g of geos) {
    for (let i = 0; i < g.pts.length; i++) {
      const h = g.widths[i] / 2;
      x0 = Math.min(x0, g.pts[i].x - h);
      x1 = Math.max(x1, g.pts[i].x + h);
      y0 = Math.min(y0, g.pts[i].y - h);
      y1 = Math.max(y1, g.pts[i].y + h);
    }
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/* ---------- 状态 / 存档记录 ---------- */

// 草稿格式版本：改过默认字形参数后 +1，旧草稿的字形参数会在 normalizeState 里按新默认重来
const STATE_VERSION = 2;

function defaultState() {
  return {
    v: STATE_VERSION,
    mode: 'gen', // gen 名字生成 | draw 手写板
    name: '张三',
    styleId: 'xingkai',
    ink: 'black',
    skew: DEFAULT_OPTS.skew,
    jitterScale: DEFAULT_OPTS.jitterScale,
    jitterLift: DEFAULT_OPTS.jitterLift,
    spacing: DEFAULT_OPTS.spacing,
    weight: DEFAULT_OPTS.weight,
    underline: 0, // 0 无 / 1 有（checkbox 用）
    bump: 0, // 「换一版」次数：进入随机种子
    penWidth: 4,
    exportScale: 2,
    bg: 'transparent', // transparent | white
    strokes: [], // 手写板笔迹：{ ink, width, pressure, pts: [{x,y,p,t}] }
  };
}

function validStroke(s) {
  return !!s && typeof s.ink === 'string' && Number.isFinite(s.width) && s.width > 0
    && Array.isArray(s.pts) && s.pts.length > 0
    && s.pts.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y));
}

// 草稿 / 存档来自 storage，逐字段校验后再覆盖默认值（旧版草稿、被改过的数据都不能让页面崩）
function normalizeState(saved) {
  const d = defaultState();
  if (!saved || typeof saved !== 'object') return d;
  const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  // 旧版草稿：字形参数按新默认重来，其余（姓名 / 墨色 / 页签 / 笔迹）照常保留
  const stale = saved.v !== STATE_VERSION;
  const gen = (key, lo, hi) => (stale ? d[key] : clamp(num(saved[key], d[key]), lo, hi));
  return {
    v: STATE_VERSION,
    mode: saved.mode === 'draw' ? 'draw' : 'gen',
    name: typeof saved.name === 'string' ? saved.name.slice(0, 24) : d.name,
    styleId: typeof saved.styleId === 'string' ? saved.styleId : d.styleId,
    ink: INKS.some(i => i.id === saved.ink) ? saved.ink : d.ink,
    skew: gen('skew', -30, 30),
    jitterScale: gen('jitterScale', 0, 1),
    jitterLift: gen('jitterLift', 0, 1),
    spacing: gen('spacing', -0.3, 0.4),
    weight: gen('weight', 0, 3),
    underline: stale ? 0 : saved.underline ? 1 : 0,
    bump: clamp(Math.floor(num(saved.bump, 0)), 0, 1e9),
    penWidth: clamp(num(saved.penWidth, d.penWidth), 1, 30),
    exportScale: [1, 2, 3].includes(saved.exportScale) ? saved.exportScale : d.exportScale,
    bg: saved.bg === 'white' ? 'white' : 'transparent',
    strokes: Array.isArray(saved.strokes) ? saved.strokes.filter(validStroke).map(s => ({
      ink: INKS.some(i => i.id === s.ink) ? s.ink : d.ink,
      width: clamp(num(s.width, d.penWidth), 0.5, 40),
      pressure: !!s.pressure,
      pts: s.pts.map(p => ({ x: p.x, y: p.y, p: num(p.p, 0.5), t: num(p.t, 0) })),
    })) : [],
  };
}

// 从状态里挑出「决定签名长相」的字段，作为存档记录与去重依据（不含导出设置）
function pickItem(st) {
  return {
    mode: st.mode,
    name: st.name.trim(),
    styleId: st.styleId,
    ink: st.ink,
    skew: st.skew,
    jitterScale: st.jitterScale,
    jitterLift: st.jitterLift,
    spacing: st.spacing,
    weight: st.weight,
    underline: st.underline ? 1 : 0,
    bump: st.bump,
    penWidth: st.penWidth,
    strokes: st.mode === 'draw' ? st.strokes.map(s => ({ ink: s.ink, width: s.width, pressure: !!s.pressure, pts: s.pts.map(p => ({ x: p.x, y: p.y, p: p.p, t: p.t })) })) : [],
  };
}

function itemKey(item) {
  return JSON.stringify(item);
}

// 存档卡片标题：名字生成 = 姓名 · 字体；手写 = 手写签名 · 保存时刻（同名的手写签名可能存多份，靠时间区分）
function captionOf(item) {
  if (item.mode === 'draw') {
    const d = new Date(item.at || Date.now());
    const pad2 = n => String(n).padStart(2, '0');
    return `手写签名 · ${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  const name = String(item.name || '').trim() || '未命名';
  return `${name} · ${styleById(item.styleId).label}`;
}

// 导出文件名：去掉文件名非法字符，空名兜底
function fileNameFor(mode, name) {
  if (mode === 'draw') return '签名-手写.png';
  const safe = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 24);
  return `签名-${safe || '未命名'}.png`;
}
