'use strict';
/* 后台 Service Worker：管理网络引擎（native messaging）连接、
 * 消息路由、系统通知、未读角标、右键菜单。 */
importScripts('shared.js');

const ENGINE_NAME = 'com.lanchat.host';
let port = null;
let retryTimer = 0;
const pending = new Map(); // mid -> { to, text, finish }
const pendingImg = new Map(); // imgid -> { to, name, mime, data, finish }

function broadcast(ev) {
  chrome.runtime.sendMessage({ lc: 1, kind: 'event', ...ev }).catch(() => {});
}

function setEngine(state, reason, raw) {
  chrome.storage.local.set({ engine: { state, reason: reason || '', raw: raw || '' } });
  broadcast({ ev: 'engine', state, reason: reason || '', raw: raw || '' });
}

function friendlyReason(raw) {
  const s = String(raw || '');
  if (/not found|not registered|cannot find/i.test(s)) return '未找到网络引擎：请先双击 tools 目录里的 install-host 安装脚本';
  if (/forbidden|not allowed|signature|origins/i.test(s)) return '本扩展未被授权：请用聊天室上方显示的命令重新注册';
  if (/exited|empty|failed to start/i.test(s)) return '引擎启动即退出：检查本机 python3 是否可用、端口是否被占用';
  return s || '未知原因';
}

function ensureEngine() {
  if (port) return;
  try {
    port = chrome.runtime.connectNative(ENGINE_NAME);
  } catch (e) {
    port = null;
    setEngine('down', friendlyReason(String(e && e.message || e)), String(e && e.message || e));
    return;
  }
  port.onMessage.addListener(onEngineMessage);
  port.onDisconnect.addListener((p) => {
    const err = (p && p.error && p.error.message)
      || (chrome.runtime.lastError && chrome.runtime.lastError.message);
    port = null;
    setEngine('down', friendlyReason(err), err);
    markAllPeersOffline().then(() => broadcast({ ev: 'peers' }));
    clearTimeout(retryTimer);
    retryTimer = setTimeout(ensureEngine, 10000);
  });
  chrome.storage.local.get({ me: { name: '' } }).then((s) => {
    postEngine({ type: 'hello', name: s.me.name });
  });
}

function postEngine(msg) {
  if (!port) return false;
  try {
    port.postMessage(msg);
    return true;
  } catch (e) {
    return false;
  }
}

function onEngineMessage(m) {
  if (!m || !m.type) return;
  switch (m.type) {
    case 'ready':
      chrome.storage.local.set({ uid: m.uid });
      setEngine('up');
      clearTimeout(retryTimer);
      break;
    case 'peers':
      mergePeers(m.list || []);
      break;
    case 'peer-online':
      upsertPeer({ uid: m.uid, name: m.name, ip: m.ip, port: m.port });
      broadcast({ ev: 'peers' });
      break;
    case 'peer-update':
      updatePeerName(m.uid, m.name);
      broadcast({ ev: 'peers' });
      break;
    case 'peer-offline':
      setPeerStatus(m.uid, 'offline');
      broadcast({ ev: 'peers' });
      break;
    case 'msg':
      onIncoming(m);
      break;
    case 'ack':
      onAck(m.id);
      break;
    case 'sent':
      onSent(m);
      break;
    case 'sent-img':
      onSentImg(m);
      break;
    case 'img':
      onIncomingImg(m);
      break;
    case 'send-failed':
      onSendFailed(m);
      break;
    case 'hb':
    case 'name':
    case 'pong':
      break; // 心跳同时起到保活 Service Worker 的作用
    case 'error':
      setEngine('down', m.message || '引擎错误');
      break;
  }
}

/* ---------- 设备列表存储 ---------- */
async function mergePeers(list) {
  const s = await chrome.storage.local.get({ peers: {} });
  const peers = s.peers;
  for (const p of Object.values(peers)) p.status = 'offline';
  for (const it of list) {
    const prev = peers[it.uid];
    peers[it.uid] = {
      uid: it.uid,
      name: it.name || '设备',
      ip: it.ip || '',
      port: it.port || 2425,
      status: 'online',
      unread: prev ? prev.unread || 0 : 0,
      lastMsg: prev ? prev.lastMsg : null,
      addedTs: prev ? prev.addedTs || Date.now() : Date.now()
    };
  }
  await chrome.storage.local.set({ peers });
  broadcast({ ev: 'peers' });
}

async function upsertPeer(p) {
  const s = await chrome.storage.local.get({ peers: {} });
  const prev = s.peers[p.uid];
  s.peers[p.uid] = {
    uid: p.uid,
    name: p.name || '设备',
    ip: p.ip || '',
    port: p.port || 2425,
    status: 'online',
    unread: prev ? prev.unread || 0 : 0,
    lastMsg: prev ? prev.lastMsg : null,
    addedTs: prev ? prev.addedTs || Date.now() : Date.now()
  };
  await chrome.storage.local.set({ peers: s.peers });
}

async function updatePeerName(uid, name) {
  if (!name) return;
  const s = await chrome.storage.local.get({ peers: {} });
  if (s.peers[uid]) {
    s.peers[uid].name = name;
    await chrome.storage.local.set({ peers: s.peers });
  }
}

async function setPeerStatus(uid, st) {
  const s = await chrome.storage.local.get({ peers: {} });
  if (s.peers[uid] && s.peers[uid].status !== st) {
    s.peers[uid].status = st;
    await chrome.storage.local.set({ peers: s.peers });
  }
}

async function markAllPeersOffline() {
  const s = await chrome.storage.local.get({ peers: {} });
  let changed = false;
  for (const p of Object.values(s.peers)) {
    if (p.status !== 'offline') {
      p.status = 'offline';
      changed = true;
    }
  }
  if (changed) await chrome.storage.local.set({ peers: s.peers });
}

async function appendMsg(uid, m, incoming) {
  const s = await chrome.storage.local.get({ messages: {}, peers: {} });
  const list = s.messages[uid] || [];
  list.push(m);
  if (list.length > 500) list.splice(0, list.length - 500);
  s.messages[uid] = list;
  const p = s.peers[uid] || { uid, name: '设备', status: 'online', addedTs: Date.now(), unread: 0 };
  p.lastMsg = { text: m.text, ts: m.ts, dir: m.dir };
  if (incoming) p.unread = (p.unread || 0) + 1;
  s.peers[uid] = p;
  await chrome.storage.local.set({ messages: s.messages, peers: s.peers });
}

async function updateBadge() {
  const s = await chrome.storage.local.get({ peers: {} });
  let n = 0;
  for (const p of Object.values(s.peers || {})) n += p.unread || 0;
  chrome.action.setBadgeText({ text: n > 0 ? String(n) : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#f53f3f' });
}

/* ---------- 消息收发 ---------- */
function onIncoming(m) {
  (async () => {
    const msg = { id: m.id || LC.newId(), text: String(m.text || ''), ts: m.ts || Date.now(), dir: 'in', state: 'ack' };
    await appendMsg(m.fromUid, msg, true);
    const s = await chrome.storage.local.get({ settings: { notify: true }, peers: {} });
    const peer = s.peers[m.fromUid];
    updateBadge();
    if (s.settings.notify !== false) {
      try {
        chrome.notifications.create('lc:' + m.fromUid + ':' + msg.id, {
          type: 'basic',
          iconUrl: 'icons/icon128.png',
          title: '💬 ' + (peer ? peer.name : m.fromName || '局域网设备'),
          message: msg.kind === 'img' ? '[图片] ' + (msg.name || '') : msg.text.slice(0, 300)
        });
      } catch (e) {}
    }
    broadcast({ ev: 'msg', peerId: m.fromUid, msg });
  })();
}

async function onAck(id) {
  const s = await chrome.storage.local.get({ messages: {} });
  for (const [uid, list] of Object.entries(s.messages || {})) {
    const m = list.find((x) => x.id === id && x.dir === 'out');
    if (m) {
      m.state = 'ack';
      await chrome.storage.local.set({ messages: s.messages });
      broadcast({ ev: 'ack', peerId: uid, id });
      return;
    }
  }
}

function onSent(m) {
  const entry = pending.get(m.id);
  if (!entry) return;
  pending.delete(m.id);
  (async () => {
    const msg = {
      id: m.id, text: entry.text, ts: m.ts || Date.now(),
      dir: 'out', state: entry.to === '*' ? 'ack' : 'sent'
    };
    if (entry.to !== '*') {
      await appendMsg(entry.to, msg, false);
      await chrome.storage.local.set({ lastPeerId: entry.to });
    }
    broadcast({ ev: 'msg-out', peerId: entry.to, msg });
    entry.finish({ ok: true, msg });
  })();
}

function onSendFailed(m) {
  const entry = pending.get(m.id);
  if (!entry) return;
  pending.delete(m.id);
  entry.finish({ ok: false, error: m.error || '发送失败' });
}

/* ---------- 图片收发（引擎负责 UDP 分片与重组） ---------- */
function onIncomingImg(m) {
  (async () => {
    const mime = m.mime || 'image/png';
    const msg = {
      id: m.id || LC.newId(),
      kind: 'img',
      name: m.name || '图片',
      mime,
      dataUrl: 'data:' + mime + ';base64,' + (m.data || ''),
      ts: m.ts || Date.now(),
      dir: 'in',
      state: 'ack'
    };
    await appendMsg(m.fromUid, msg, true);
    await pruneImages();
    const s = await chrome.storage.local.get({ settings: { notify: true }, peers: {} });
    const peer = s.peers[m.fromUid];
    updateBadge();
    if (s.settings.notify !== false) {
      try {
        chrome.notifications.create('lc:' + m.fromUid + ':' + msg.id, {
          type: 'basic',
          iconUrl: 'icons/icon128.png',
          title: '🖼 ' + (peer ? peer.name : m.fromName || '局域网设备'),
          message: '[图片] ' + msg.name
        });
      } catch (e) {}
    }
    broadcast({ ev: 'msg', peerId: m.fromUid, msg });
  })();
}

function onSentImg(m) {
  const entry = pendingImg.get(m.id);
  if (!entry) return;
  pendingImg.delete(m.id);
  (async () => {
    const msg = {
      id: m.id,
      kind: 'img',
      name: entry.name,
      mime: entry.mime,
      dataUrl: 'data:' + entry.mime + ';base64,' + entry.data,
      ts: m.ts || Date.now(),
      dir: 'out',
      state: 'ack'
    };
    if (entry.to !== '*') {
      await appendMsg(entry.to, msg, false);
      await pruneImages();
      await chrome.storage.local.set({ lastPeerId: entry.to });
    }
    broadcast({ ev: 'msg-out', peerId: entry.to, msg });
    entry.finish({ ok: true, msg });
  })();
}

function requestSendImg(to, dataUrl, name, sendResponse) {
  const comma = String(dataUrl || '').indexOf(',');
  if (comma < 0) {
    sendResponse({ ok: false, error: '图片数据无效' });
    return;
  }
  const mime = dataUrl.slice(5, comma).split(';')[0] || 'image/png';
  const data = dataUrl.slice(comma + 1);
  const mid = LC.newId();
  const timer = setTimeout(() => {
    if (pendingImg.has(mid)) {
      pendingImg.delete(mid);
      sendResponse({ ok: false, error: '图片发送超时' });
    }
  }, 30000);
  pendingImg.set(mid, {
    to,
    name: name || '图片',
    mime,
    data,
    finish: (resp) => {
      clearTimeout(timer);
      sendResponse(resp);
    }
  });
  if (!postEngine({ type: 'send-img', id: mid, to, name: name || '图片', mime, data })) {
    clearTimeout(timer);
    pendingImg.delete(mid);
    sendResponse({ ok: false, error: '网络引擎未运行：按聊天室上方指引安装' });
  }
}

/* 图片占空间：只保留最近 30 张的像素数据，更早的置空（气泡里显示“已清理”） */
async function pruneImages() {
  const s = await chrome.storage.local.get({ messages: {} });
  const imgs = [];
  for (const list of Object.values(s.messages || {})) {
    for (const m of list) {
      if (m.kind === 'img' && m.dataUrl) imgs.push(m);
    }
  }
  if (imgs.length <= 30) return;
  imgs.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  for (const m of imgs.slice(0, imgs.length - 30)) {
    m.dataUrl = '';
    m.pruned = true;
  }
  await chrome.storage.local.set({ messages: s.messages });
}

function requestSend(to, text, sendResponse) {
  const mid = LC.newId();
  const timer = setTimeout(() => {
    if (pending.has(mid)) {
      pending.delete(mid);
      sendResponse({ ok: false, error: '引擎无响应，请检查引擎状态' });
    }
  }, 6000);
  pending.set(mid, {
    to,
    text,
    finish: (resp) => {
      clearTimeout(timer);
      sendResponse(resp);
    }
  });
  if (!postEngine({ type: 'send', id: mid, to, text })) {
    clearTimeout(timer);
    pending.delete(mid);
    sendResponse({ ok: false, error: '网络引擎未运行：按聊天室上方指引安装' });
  }
}

/* ---------- 通知 / 右键菜单 ---------- */
function notifySimple(title, message) {
  try {
    chrome.notifications.create('lc:simple:' + Date.now(), {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title,
      message: String(message || '').slice(0, 300)
    });
  } catch (e) {}
}

chrome.notifications.onClicked.addListener((nid) => {
  if (typeof nid === 'string' && nid.startsWith('lc:')) {
    const pid = nid.split(':')[1];
    if (pid && pid !== 'simple') {
      chrome.tabs.create({ url: 'chat.html?peer=' + encodeURIComponent(pid) });
    }
  }
});

chrome.contextMenus.onClicked.addListener(async (info) => {
  const text = info.linkUrl || info.pageUrl || info.frameUrl;
  if (!text) return;
  const s = await chrome.storage.local.get({ peers: {}, lastPeerId: '' });
  const online = Object.values(s.peers).filter((p) => p.status === 'online');
  const pid = (s.lastPeerId && s.peers[s.lastPeerId] && s.peers[s.lastPeerId].status === 'online')
    ? s.lastPeerId
    : (online[0] && online[0].uid) || '';
  if (!pid) {
    notifySimple('还没有在线设备', '确认另一台电脑也装好了本插件');
    return;
  }
  requestSend(pid, text, () => {});
});

/* ---------- 页面请求路由 ---------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.lc) return;
  const kind = msg.kind;
  if (kind === 'event') return;
  if (kind === 'send') {
    requestSend(msg.peerId, msg.text, sendResponse);
    return true;
  }
  if (kind === 'send-img') {
    requestSendImg(msg.peerId, msg.dataUrl, msg.name, sendResponse);
    return true;
  }
  if (kind === 'clear-unread') {
    (async () => {
      const s = await chrome.storage.local.get({ peers: {} });
      const p = s.peers[msg.peerId];
      if (p && p.unread) {
        p.unread = 0;
        await chrome.storage.local.set({ peers: s.peers });
      }
      updateBadge();
      sendResponse({ ok: true });
    })();
    return true;
  }
  if (kind === 'open-chat') {
    chrome.tabs.create({ url: 'chat.html' + (msg.peerId ? '?peer=' + encodeURIComponent(msg.peerId) : '') });
    sendResponse({ ok: true });
    return;
  }
  if (kind === 'set-me') {
    (async () => {
      await chrome.storage.local.set({ me: { name: msg.name } });
      postEngine({ type: 'set-name', name: msg.name });
      sendResponse({ ok: true });
    })();
    return true;
  }
  if (kind === 'add-ip') {
    const ok = postEngine({ type: 'probe', ip: msg.ip, port: msg.port || 2425 });
    sendResponse({ ok });
    return;
  }
  if (kind === 'toggle-notify') {
    (async () => {
      await chrome.storage.local.set({ settings: { notify: !!msg.value } });
      sendResponse({ ok: true });
    })();
    return true;
  }
});

/* ---------- 安装 / 保活 ---------- */
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get({ me: null, settings: null }).then((s) => {
    const patch = {};
    if (!s.me) patch.me = { name: LC.defaultName() };
    if (!s.settings) patch.settings = { notify: true };
    if (Object.keys(patch).length) chrome.storage.local.set(patch);
  });
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'lc-send-page', title: '局域网畅聊：发送此页面', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'lc-send-link', title: '局域网畅聊：发送此链接', contexts: ['link'] });
  });
  chrome.alarms.create('lc-keepalive', { periodInMinutes: 1 });
  ensureEngine();
});

chrome.runtime.onStartup.addListener(() => ensureEngine());

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'lc-keepalive') {
    ensureEngine();
    updateBadge();
  }
});
