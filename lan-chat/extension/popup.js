'use strict';

const $ = (s) => document.querySelector(s);
let peers = {};
let engine = { state: 'starting' };
let sel = '*';

async function refresh() {
  const st = await chrome.storage.local.get({ peers: {}, lastPeerId: '', engine: { state: 'starting' } });
  peers = st.peers;
  engine = st.engine;
  sel = (st.lastPeerId && peers[st.lastPeerId] && peers[st.lastPeerId].status === 'online')
    ? st.lastPeerId
    : '*';
  render();
}

function render() {
  const box = $('#peers');
  box.textContent = '';
  const list = Object.values(peers).sort((a, b) =>
    ((b.lastMsg && b.lastMsg.ts) || b.addedTs || 0) - ((a.lastMsg && a.lastMsg.ts) || a.addedTs || 0));
  let online = 0;
  for (const p of list) {
    if (p.status === 'online') online++;
    const row = document.createElement('div');
    row.className = 'prow';
    row.title = '点击打开聊天';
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
    row.onclick = () => chrome.tabs.create({ url: 'chat.html?peer=' + encodeURIComponent(p.uid) });
    box.append(row);
  }
  if (!list.length) {
    const e = document.createElement('div');
    e.className = 'emptytip';
    e.textContent = engine.state === 'up' ? '正在搜索局域网设备…' : '网络引擎未运行：打开聊天室按指引安装';
    box.append(e);
  }
  const info = $('#onlineInfo');
  if (engine.state !== 'up') info.textContent = '⚠ 引擎未运行';
  else info.textContent = list.length ? online + ' / ' + list.length + ' 在线' : '搜索设备中…';

  const selEl = $('#to');
  selEl.textContent = '';
  const all = document.createElement('option');
  all.value = '*';
  all.textContent = '📢 所有人（广播）';
  selEl.append(all);
  for (const p of list) {
    if (p.status !== 'online') continue;
    const o = document.createElement('option');
    o.value = p.uid;
    o.textContent = '● ' + p.name;
    selEl.append(o);
  }
  if ([...selEl.options].some((o) => o.value === sel)) selEl.value = sel;
}

function toast(text, err) {
  const e = $('#toast');
  e.textContent = text;
  e.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { e.className = 'toast'; }, 1800);
}

async function send() {
  const text = $('#text').value.trim();
  if (!text) { toast('先输入内容', true); return; }
  const to = $('#to').value || '*';
  const r = await chrome.runtime.sendMessage({ lc: 1, kind: 'send', peerId: to, text });
  if (r && r.ok) {
    $('#text').value = '';
    toast(to === '*' ? '已广播 ✓' : '已发送 ✓');
  } else {
    toast((r && r.error) || '发送失败', true);
  }
}

$('#sendBtn').onclick = send;
$('#text').addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
$('#curBtn').onclick = async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.url) $('#text').value = tab.url;
  } catch (e) {}
};
$('#openChat').onclick = () => chrome.tabs.create({ url: 'chat.html' });
chrome.storage.onChanged.addListener(() => refresh());
refresh();
