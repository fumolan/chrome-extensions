// 证件照生成工具页：改造为「GitHub Pages 移动版」的入口 —— 二维码 + 网址 + 程序说明。
// 拍照/抠图在手机网页（fumolan/toolbox）完成，本页只负责引导；二维码本地编码，不上传任何内容。
const $ = (id) => document.getElementById(id);

const PAGE_URL = 'https://fumolan.github.io/toolbox/idphoto/';
const CELL = 8, MARGIN = 4; // PNG 像素/模块 与 四周留白模块数（与二维码工具一致）

// 默认编码是 latin 单字节，切到 UTF-8（本页 URL 为纯 ASCII，保险起见仍设置）
qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];

function buildQr(text) {
  const qr = qrcode(0, 'M'); // typeNumber 0 = 自动选最小可用版本
  qr.addData(text, 'Byte');
  qr.make();
  return qr;
}

function drawQr(canvas, qr) {
  const n = qr.getModuleCount();
  const dim = (n + MARGIN * 2) * CELL;
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, dim, dim);
  ctx.fillStyle = '#000000';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) ctx.fillRect((c + MARGIN) * CELL, (r + MARGIN) * CELL, CELL, CELL);
    }
  }
}

function show(msg, cls) {
  const s = $('status');
  s.textContent = msg;
  s.className = 'status ' + (cls || '');
}

/* ---------- 初始化 ---------- */

(() => {
  $('pageUrl').href = PAGE_URL;
  $('pageUrl').textContent = PAGE_URL;

  try {
    drawQr($('qrCanvas'), buildQr(PAGE_URL));
  } catch (e) {
    show('二维码生成失败：' + e.message, 'error');
  }

  $('copyUrlBtn').onclick = async function () {
    try {
      await navigator.clipboard.writeText(PAGE_URL);
      this.textContent = '已复制 ✓';
      setTimeout(() => (this.textContent = '复制网址'), 1200);
    } catch (e) {
      show('复制失败（' + e.message + '），可手动选择网址文本复制', 'error');
    }
  };

  $('openBtn').onclick = () => window.open(PAGE_URL, '_blank');
})();
