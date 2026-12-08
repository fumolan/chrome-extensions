'use strict';
/* 公共纯函数。既在扩展环境使用，也可以在 Node 里 require 做测试。 */
const LC = (() => {
  function newId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function defaultName() {
    let os = 'PC';
    if (typeof navigator !== 'undefined') {
      const ua = navigator.userAgent;
      os = /Windows/.test(ua) ? 'Windows'
        : /Mac/.test(ua) ? 'Mac'
        : /Android/.test(ua) ? 'Android'
        : /Linux/.test(ua) ? 'Linux' : 'PC';
    }
    return os + '-' + Math.random().toString(36).slice(2, 5).toUpperCase();
  }

  function extractUrl(text) {
    const m = /(https?:\/\/[^\s<>"']+)/i.exec(String(text || ''));
    return m ? m[0] : '';
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function fmtTime(ts) {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function fmtDay(ts) {
    const d = new Date(ts);
    const today = new Date();
    const yesterday = new Date(Date.now() - 86400000);
    if (d.toDateString() === today.toDateString()) return '今天';
    if (d.toDateString() === yesterday.toDateString()) return '昨天';
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  const api = { newId, defaultName, extractUrl, escapeHtml, fmtTime, fmtDay };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  return api;
})();
