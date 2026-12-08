'use strict';
/* 仅为普通浏览器里预览 UI 提供假数据；真实扩展环境本文件自动让位。 */
(function () {
  if (window.chrome && chrome.runtime && chrome.runtime.id) return;
  const now = Date.now();
  const demoImg = 'data:image/svg+xml;base64,' + btoa(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200">' +
    '<defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1">' +
    '<stop offset="0" stop-color="#4f7cff"/><stop offset="1" stop-color="#9b6bff"/>' +
    '</linearGradient></defs>' +
    '<rect width="320" height="200" fill="url(#g)"/>' +
    '<circle cx="82" cy="72" r="36" fill="#ffd66b"/>' +
    '<rect x="150" y="112" width="132" height="58" rx="10" fill="#ffffff" opacity="0.85"/>' +
    '</svg>');
  const peers = {
    u1: { uid: 'u1', name: '客厅的 iMac', ip: '192.168.1.5', port: 2425, status: 'online', unread: 2, addedTs: now - 86400000, lastMsg: { text: 'https://github.com/trending', ts: now - 1200000, dir: 'in' } },
    u2: { uid: 'u2', name: '书房 Windows-7Q2', ip: '192.168.1.8', port: 2425, status: 'online', unread: 0, addedTs: now - 3 * 86400000, lastMsg: { text: '收到，已打开', ts: now - 3000000, dir: 'out' } },
    u3: { uid: 'u3', name: '阳台 MacBook', ip: '192.168.1.12', port: 2425, status: 'offline', unread: 0, addedTs: now - 6 * 86400000, lastMsg: { text: '下班咯', ts: now - 9 * 3600000, dir: 'in' } }
  };
  const messages = {
    u1: [
      { id: 'm1', text: '在吗？发你个链接', ts: now - 1300000, dir: 'in', state: 'ack' },
      { id: 'm2', text: '在', ts: now - 1250000, dir: 'out', state: 'ack' },
      { id: 'm3', text: 'https://developer.mozilla.org/zh-CN/docs/Web/API/RTCPeerConnection', ts: now - 1210000, dir: 'in', state: 'ack' },
      { id: 'm3b', kind: 'img', name: '设计稿.png', mime: 'image/svg+xml', dataUrl: demoImg, ts: now - 1150000, dir: 'in', state: 'ack' },
      { id: 'm4', text: '好嘞，我打开看看', ts: now - 1200000, dir: 'out', state: 'ack' }
    ],
    u2: [
      { id: 'm5', text: 'https://news.ycombinator.com/', ts: now - 3050000, dir: 'out', state: 'ack' },
      { id: 'm6', text: '收到，已打开', ts: now - 3000000, dir: 'in', state: 'ack' }
    ]
  };
  const db = {
    me: { name: 'MacBook-Pro' },
    uid: 'u0',
    engine: { state: 'up', reason: '' },
    peers,
    messages,
    settings: { notify: true },
    lastPeerId: 'u1'
  };
  const msgCbs = [];
  const changeCbs = [];
  function emit(m) {
    for (const cb of msgCbs) { try { cb(m); } catch (e) {} }
  }

  window.chrome = {
    runtime: {
      id: 'demo-preview',
      onMessage: { addListener: (cb) => msgCbs.push(cb) },
      sendMessage: async (msg) => {
        if (!msg || !msg.lc) return null;
        switch (msg.kind) {
          case 'send': {
            const m = { id: 'dm' + Math.random().toString(36).slice(2, 6), text: msg.text, ts: Date.now(), dir: 'out', state: 'sent' };
            if (msg.peerId !== '*') {
              (db.messages[msg.peerId] = db.messages[msg.peerId] || []).push(m);
              db.peers[msg.peerId].lastMsg = { text: m.text, ts: m.ts, dir: 'out' };
              emit({ lc: 1, kind: 'event', ev: 'msg-out', peerId: msg.peerId, msg: m });
              setTimeout(() => {
                m.state = 'ack';
                emit({ lc: 1, kind: 'event', ev: 'ack', peerId: msg.peerId, id: m.id });
              }, 600);
            }
            return { ok: true, msg: m };
          }
          case 'send-img': {
            const m = { id: 'di' + Math.random().toString(36).slice(2, 6), kind: 'img', name: msg.name || '图片.png', mime: 'image/svg+xml', dataUrl: demoImg, ts: Date.now(), dir: 'out', state: 'sent' };
            if (msg.peerId !== '*') {
              (db.messages[msg.peerId] = db.messages[msg.peerId] || []).push(m);
              db.peers[msg.peerId].lastMsg = { text: '[图片]', ts: m.ts, dir: 'out' };
              emit({ lc: 1, kind: 'event', ev: 'msg-out', peerId: msg.peerId, msg: m });
              setTimeout(() => {
                m.state = 'ack';
                emit({ lc: 1, kind: 'event', ev: 'ack', peerId: msg.peerId, id: m.id });
              }, 600);
            }
            return { ok: true, msg: m };
          }
          case 'set-me':
            db.me = { name: msg.name };
            setTimeout(() => emit({ lc: 1, kind: 'event', ev: 'peers' }), 300);
            return { ok: true };
          case 'clear-unread':
            if (db.peers[msg.peerId]) db.peers[msg.peerId].unread = 0;
            return { ok: true };
          case 'add-ip':
            setTimeout(() => emit({ lc: 1, kind: 'event', ev: 'peers' }), 800);
            return { ok: true };
          case 'toggle-notify':
            db.settings = { notify: !!msg.value };
            return { ok: true };
          default:
            return { ok: true };
        }
      }
    },
    storage: {
      local: {
        get: async (def) => {
          const out = {};
          for (const k in def) out[k] = db[k] !== undefined ? JSON.parse(JSON.stringify(db[k])) : def[k];
          return out;
        },
        set: async (obj) => {
          Object.assign(db, JSON.parse(JSON.stringify(obj)));
          for (const cb of changeCbs) { try { cb(obj, null); } catch (e) {} }
        }
      },
      onChanged: { addListener: (cb) => changeCbs.push(cb) }
    },
    tabs: {
      query: async () => [{ url: 'https://example.com/very/interesting?page=1' }],
      create: async (o) => window.open(o.url, '_blank')
    }
  };
})();
