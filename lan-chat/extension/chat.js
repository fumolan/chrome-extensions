'use strict';
/* global LC */

const els = {};
['gearBtn','mePane','meInput','meSave','ipInput','ipAdd','addIpBtn','peerlist',
 'empty','emptyTitle','emptySub','chat','cName','cDot','cStText','msgs','curBtn',
 'input','sendBtn','toast','engineStrip','engineText','engineReason','installCmd','copyCmd',
 'emojiBtn','imgBtn','imgInput','emojiPanel','emojiTabs','emojiGrid']
  .forEach((id) => { els[id] = document.getElementById(id); });

const cur = {
  me: null, uid: '',
  engine: { state: 'starting', reason: '' },
  peers: {}, messages: {}, sel: null
};

function lcRequest(kind, payload) {
  return chrome.runtime.sendMessage(Object.assign({ lc: 1, kind }, payload || {}));
}

/* ---------- 渲染 ---------- */
function renderMe() {
  if (cur.me) els.meInput.value = cur.me.name || '';
}

function renderEngineStrip() {
  const down = cur.engine.state !== 'up';
  els.engineStrip.classList.toggle('hidden', !down);
  if (!down) return;
  els.engineText.textContent = cur.engine.state === 'starting' ? '网络引擎连接中…' : '网络引擎未运行';
  els.engineReason.textContent = cur.engine.reason ? '（' + cur.engine.reason + '）' : '';
  if (cur.engine.raw) els.engineReason.textContent += '  [原始错误: ' + cur.engine.raw + ']';
  const id = chrome.runtime.id;
  els.installCmd.value = /Win/.test(navigator.userAgent)
    ? 'tools\\install-host.bat chrome-extension://' + id + '/'
    : 'cd <你的lan-chat目录>/tools && bash install-host.sh chrome-extension://' + id + '/';
}

function renderEmpty() {
  if (cur.engine.state !== 'up') {
    els.emptyTitle.textContent = cur.engine.state === 'starting' ? '正在启动网络引擎…' : '网络引擎未运行';
    els.emptySub.textContent = cur.engine.state === 'starting'
      ? ''
      : '按上方黄条提示安装引擎（每台电脑一次），装好并重启浏览器即可自动发现设备';
    return;
  }
  els.emptyTitle.textContent = '正在搜索局域网设备…';
  els.emptySub.textContent = '另一台电脑装好本插件后会自动出现在左侧列表（需在同一局域网）';
}

function renderSidebar() {
  const box = els.peerlist;
  box.textContent = '';
  const list = Object.values(cur.peers).sort((a, b) => {
    const sa = a.status === 'online' ? 0 : 1;
    const sb = b.status === 'online' ? 0 : 1;
    if (sa !== sb) return sa - sb;
    return ((b.lastMsg && b.lastMsg.ts) || b.addedTs || 0) - ((a.lastMsg && a.lastMsg.ts) || a.addedTs || 0);
  });
  for (const p of list) {
    const row = document.createElement('div');
    row.className = 'peer' + (p.uid === cur.sel ? ' active' : '');
    const d = document.createElement('span');
    d.className = 'dot' + (p.status === 'online' ? ' on' : '');
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = p.name;
    row.append(d, nm);
    if (p.unread > 0) {
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = p.unread > 99 ? '99+' : p.unread;
      row.append(b);
    }
    row.onclick = () => selectPeer(p.uid);
    box.append(row);
  }
}

function renderHeader() {
  const p = cur.peers[cur.sel];
  if (!p) return;
  els.cName.textContent = p.name;
  const online = p.status === 'online';
  els.cDot.className = 'dot' + (online ? ' on' : '');
  els.cStText.textContent = online ? ('在线 · ' + (p.ip || '')) : '离线';
}

function richText(text) {
  const frag = document.createDocumentFragment();
  const re = /(https?:\/\/[^\s<>"']+)/gi;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) frag.append(text.slice(last, m.index));
    const a = document.createElement('a');
    a.href = m[0];
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = m[0];
    frag.append(a);
    last = m.index + m[0].length;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}

function urlCard(url) {
  const c = document.createElement('div');
  c.className = 'urlcard';
  let host = url;
  try { host = new URL(url).hostname; } catch (e) {}
  const t = document.createElement('div');
  t.className = 'uc-host';
  t.textContent = '🔗 ' + host;
  const u = document.createElement('div');
  u.className = 'uc-url';
  u.textContent = url;
  const ops = document.createElement('div');
  ops.className = 'uc-ops';
  const open = document.createElement('button');
  open.className = 'primary';
  open.textContent = '打开';
  open.onclick = () => {
    if (chrome.tabs && chrome.tabs.create) chrome.tabs.create({ url });
    else window.open(url, '_blank');
  };
  const copy = document.createElement('button');
  copy.textContent = '复制';
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(url); toast('已复制'); } catch (e) { toast('复制失败', true); }
  };
  ops.append(open, copy);
  c.append(t, u, ops);
  return c;
}

/* ---------- 图片消息 ---------- */
function imgNodeContent(m) {
  const wrap = document.createElement('div');
  if (m.pruned || !m.dataUrl) {
    const t = document.createElement('div');
    t.className = 'pruned';
    t.textContent = '[图片已清理以节省空间]';
    wrap.append(t);
    return wrap;
  }
  const img = document.createElement('img');
  img.className = 'msgimg';
  img.src = m.dataUrl;
  img.alt = m.name || '图片';
  img.title = '点击查看大图';
  img.onclick = () => openImageOverlay(m.dataUrl);
  const ops = document.createElement('div');
  ops.className = 'uc-ops';
  const save = document.createElement('button');
  save.className = 'primary';
  save.textContent = '保存';
  const a = document.createElement('a');
  a.href = m.dataUrl;
  a.download = m.name || '图片.png';
  a.append(save);
  const copy = document.createElement('button');
  copy.textContent = '复制图片';
  copy.onclick = async () => {
    try {
      const blob = await (await fetch(m.dataUrl)).blob();
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      toast('图片已复制到剪贴板');
    } catch (err) {
      toast('复制失败', true);
    }
  };
  ops.append(a, copy);
  wrap.append(img, ops);
  return wrap;
}

function openImageOverlay(src) {
  const ov = document.createElement('div');
  ov.className = 'imgoverlay';
  const img = document.createElement('img');
  img.src = src;
  ov.append(img);
  ov.onclick = () => ov.remove();
  document.body.append(ov);
}

const MAX_IMG_CHARS = 800000; // dataUrl 字符数上限

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = reject;
    fr.readAsDataURL(file);
  });
}

function compressImage(dataUrl, maxDim, quality) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

async function handleImageFile(file) {
  if (!file || !/^image\//.test(file.type)) { toast('请选择图片文件', true); return; }
  if (!cur.sel) { toast('先在左侧选择设备', true); return; }
  const peer = cur.peers[cur.sel];
  if (peer && peer.status !== 'online') { toast('对方不在线', true); return; }
  toast('正在发送图片…');
  let dataUrl = await readFileAsDataUrl(file);
  if (dataUrl.length > 400000) dataUrl = await compressImage(dataUrl, 1600, 0.85);
  if (dataUrl.length > MAX_IMG_CHARS) { toast('图片过大，发送失败', true); return; }
  const r = await lcRequest('send-img', { peerId: cur.sel, dataUrl, name: file.name || '图片' });
  if (!r || !r.ok) toast((r && r.error) || '图片发送失败', true);
}

function msgNode(m) {
  const row = document.createElement('div');
  row.className = 'mrow ' + (m.dir === 'out' ? 'out' : 'in');
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  if (m.kind === 'img') {
    bubble.append(imgNodeContent(m));
  } else {
    const url = LC.extractUrl(m.text);
    if (url && url === m.text.trim()) bubble.append(urlCard(url));
    else bubble.append(richText(m.text));
  }
  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = LC.fmtTime(m.ts) + (m.dir === 'out' && m.state === 'ack' ? ' ✓ 已送达' : '');
  bubble.append(meta);
  row.append(bubble);
  return row;
}

function renderMessages() {
  const box = els.msgs;
  box.textContent = '';
  const list = cur.messages[cur.sel] || [];
  let lastDay = '';
  for (const m of list) {
    const day = LC.fmtDay(m.ts);
    if (day !== lastDay) {
      lastDay = day;
      const d = document.createElement('div');
      d.className = 'day';
      d.textContent = day;
      box.append(d);
    }
    box.append(msgNode(m));
  }
  box.scrollTop = box.scrollHeight;
}

function toggleChatView() {
  const showChat = !!cur.sel && !!cur.peers[cur.sel];
  els.chat.classList.toggle('hidden', !showChat);
  els.empty.classList.toggle('hidden', showChat);
  if (!showChat) renderEmpty();
}

async function refreshAll() {
  const st = await chrome.storage.local.get({
    me: null, uid: '', engine: { state: 'starting', reason: '' }, peers: {}, messages: {}
  });
  cur.me = st.me;
  cur.uid = st.uid;
  cur.engine = st.engine;
  cur.peers = st.peers;
  cur.messages = st.messages;
  if (cur.sel && !cur.peers[cur.sel]) cur.sel = null;
  renderMe();
  renderEngineStrip();
  renderSidebar();
  toggleChatView();
  if (cur.sel) {
    renderHeader();
    renderMessages();
  }
}

function selectPeer(pid) {
  cur.sel = pid;
  lcRequest('clear-unread', { peerId: pid });
  const p = cur.peers[pid];
  if (p && p.unread) p.unread = 0;
  renderSidebar();
  toggleChatView();
  renderHeader();
  renderMessages();
  els.input.focus();
}

/* ---------- 发送 ---------- */
function autosize() {
  els.input.style.height = 'auto';
  els.input.style.height = Math.min(els.input.scrollHeight, 120) + 'px';
}

async function send() {
  const text = els.input.value.trim();
  if (!text) return;
  if (!cur.sel) { toast('先在左侧选择设备'); return; }
  const peer = cur.peers[cur.sel];
  if (peer && peer.status !== 'online') { toast('对方不在线'); return; }
  els.input.value = '';
  autosize();
  const r = await lcRequest('send', { peerId: cur.sel, text });
  if (!r || !r.ok) {
    els.input.value = text;
    autosize();
    toast((r && r.error) || '发送失败', true);
  }
}

/* ---------- 表情面板 ---------- */
const EMOJI_GROUPS = [
  { tab: '😀', list: ['😀','😃','😄','😁','😆','😅','🤣','😂','🙂','🙃','😉','😊','😇','🥰','😍','🤩','😘','😗','😚','😙','😋','😛','😜','🤪','😝','🤑','🤗','🤭','🤫','🤔','🤐','😐','😑','😶','😏','😒','🙄','😬','😴','🤤','😪','😷','🤒','🤕','🤢','🤮','🥵','🥶','😵','🤯','🤠','🥳','😎','🤓','🧐','😕','😟','🙁','😮','😲','😳','🥺','😢','😭','😱','😖','😣','😞','😤','😠','😡','🤬','😈','💀','💩','🤡','👻','👽','🤖'] },
  { tab: '👌', list: ['👋','🤚','✋','🖖','👌','🤏','✌️','🤞','🤟','🤘','🤙','👈','👉','👆','👇','☝️','👍','👎','✊','👊','🤛','🤜','👏','🙌','👐','🤲','🤝','🙏','💪','🦾','✍️','💅'] },
  { tab: '❤️', list: ['❤️','🧡','💛','💚','💙','💜','🖤','🤍','🤎','💔','❣️','💕','💞','💓','💗','💖','💘','💝','💯','💢','💥','💫','💦','💨','🎉','🎊','🎁','🔥','⭐','🌟','✨','⚡','💡','💬','💭','❓','❗','⭕','🚫','❌','✅'] },
  { tab: '🐶', list: ['🐶','🐱','🐭','🐹','🐰','🦊','🐻','🐼','🐨','🐯','🦁','🐮','🐷','🐸','🐵','🙈','🙉','🙊','🐔','🐧','🐦','🦆','🦅','🦉','🐺','🐗','🐴','🦄','🐝','🦋','🐌','🐞','🌸','🌼','🌻','🌹','🌷','🌱','🌴','🌵','🍀','🍁','🍄','🌍','🌙','🌈','☀️','❄️','🌊'] },
  { tab: '🍎', list: ['🍏','🍎','🍐','🍊','🍋','🍌','🍉','🍇','🍓','🍒','🍑','🥭','🍍','🥥','🥝','🍅','🥑','🥦','🥕','🌽','🌶️','🍞','🥐','🧀','🥚','🍳','🥓','🍔','🍟','🍕','🌭','🌮','🌯','🥗','🍝','🍜','🍲','🍛','🍣','🍱','🍤','🍙','🍚','🍦','🍰','🎂','🍮','🍭','🍬','🍫','🍿','🍩','🍪','☕','🍵','🧋','🥤','🍺','🥂','🍷'] },
  { tab: '⚽', list: ['⚽','🏀','🏈','⚾','🎾','🏐','🏉','🎱','🏓','🏸','🥊','🥋','⛳','⛸️','🎣','🎿','🎯','🎮','🎲','🧩','🎰','🎳','🚗','🚕','🚌','🏍️','✈️','🚀','🛸','🚢','⛵','📱','💻','⌚','🎧','🎵','🎶','🎤','📷','📸','💰','💎','🔑','🔒','📎','✂️','📌','📝','📚','🎓','🔍','🔧','🎬','🏆','🥇'] }
];
let emojiTab = 0;

function buildEmojiPanel() {
  const tabs = els.emojiTabs;
  const grid = els.emojiGrid;
  tabs.textContent = '';
  EMOJI_GROUPS.forEach((g, idx) => {
    const b = document.createElement('button');
    b.textContent = g.tab;
    b.title = '第' + (idx + 1) + '组';
    if (idx === emojiTab) b.classList.add('on');
    b.onclick = () => { emojiTab = idx; buildEmojiPanel(); };
    tabs.append(b);
  });
  grid.textContent = '';
  for (const em of EMOJI_GROUPS[emojiTab].list) {
    const b = document.createElement('button');
    b.textContent = em;
    b.onclick = () => insertAtCursor(em);
    grid.append(b);
  }
}

function insertAtCursor(text) {
  const el = els.input;
  const s = el.selectionStart == null ? el.value.length : el.selectionStart;
  const e = el.selectionEnd == null ? el.value.length : el.selectionEnd;
  el.value = el.value.slice(0, s) + text + el.value.slice(e);
  const pos = s + text.length;
  el.setSelectionRange(pos, pos);
  el.focus();
  autosize();
}

function toast(text, err) {
  const t = els.toast;
  t.textContent = text;
  t.className = 'toastbox show' + (err ? ' err' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.className = 'toastbox'; }, 1800);
}

/* ---------- 事件 ---------- */
function onEvent(m) {
  if (m.ev === 'engine' && m.state === 'up') toast('网络引擎已连接 ✓');
  refreshAll();
}

/* ---------- 初始化 ---------- */
function bind() {
  els.gearBtn.onclick = () => els.mePane.classList.toggle('hidden');
  els.meSave.onclick = async () => {
    const name = els.meInput.value.trim();
    if (!name) { toast('名字不能为空', true); return; }
    await lcRequest('set-me', { name });
    toast('已保存，正在全网改名');
    els.mePane.classList.add('hidden');
  };
  els.addIpBtn.onclick = () => {
    els.mePane.classList.remove('hidden');
    els.ipInput.focus();
  };
  els.ipAdd.onclick = async () => {
    const ip = els.ipInput.value.trim();
    if (!ip) { toast('先输入对方 IP', true); return; }
    const r = await lcRequest('add-ip', { ip });
    toast(r && r.ok ? '已发送探测，对方在线就会出现在列表' : '网络引擎未运行', !(r && r.ok));
    if (r && r.ok) els.ipInput.value = '';
  };
  els.copyCmd.onclick = () => {
    navigator.clipboard.writeText(els.installCmd.value)
      .then(() => toast('命令已复制'))
      .catch(() => toast('复制失败，请手动选择复制', true));
  };
  els.imgBtn.onclick = () => els.imgInput.click();
  els.imgInput.onchange = () => {
    const f = els.imgInput.files && els.imgInput.files[0];
    els.imgInput.value = '';
    if (f) handleImageFile(f);
  };
  els.emojiBtn.onclick = (e) => {
    e.stopPropagation();
    els.emojiPanel.classList.toggle('hidden');
    if (!els.emojiPanel.dataset.built) {
      buildEmojiPanel();
      els.emojiPanel.dataset.built = '1';
    }
  };
  els.emojiPanel.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => els.emojiPanel.classList.add('hidden'));
  els.input.addEventListener('paste', (e) => {
    const files = e.clipboardData && e.clipboardData.files;
    if (files && files.length && /^image\//.test(files[0].type)) {
      e.preventDefault();
      handleImageFile(files[0]);
    }
  });
  ['dragover', 'drop'].forEach((evName) => {
    els.msgs.addEventListener(evName, (e) => {
      e.preventDefault();
      if (evName === 'drop') {
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) handleImageFile(f);
      }
    });
  });
  els.sendBtn.onclick = send;
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
  els.input.addEventListener('input', autosize);
  els.curBtn.onclick = async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab && tab.url) { els.input.value = tab.url; els.input.focus(); autosize(); }
    } catch (e) {}
  };
  chrome.storage.onChanged.addListener(() => refreshAll());
  chrome.runtime.onMessage.addListener((m) => { if (m && m.lc && m.kind === 'event') onEvent(m); });
}

(async function init() {
  window.__lcDiag = () => {
    const d = encodeURIComponent(JSON.stringify({
      t: Date.now(), engine: cur.engine, me: cur.me, peers: Object.keys(cur.peers)
    }));
    try { new Image().src = 'http://127.0.0.1:9911/diag?d=' + d; } catch (e) {}
    try { fetch('http://127.0.0.1:9911/diag?d=' + d + '&via=fetch'); } catch (e) {}
  };
  try {
    window.__lcDiag();
  } catch (e) {}
  bind();
  try {
    await refreshAll();
    const q = new URLSearchParams(location.search);
    const pid = q.get('peer');
    if (pid && cur.peers[pid]) selectPeer(pid);
    else if (Object.keys(cur.peers).length) selectPeer(Object.keys(cur.peers)[0]);
    window.__lcDiag();
    chrome.storage.onChanged.addListener(function () { window.__lcDiag(); });
  } catch (err) {
    try { fetch('http://127.0.0.1:9911/diag?d=' + encodeURIComponent('INIT-ERROR ' + (err && err.message || err))); } catch (e) {}
  }
})();
