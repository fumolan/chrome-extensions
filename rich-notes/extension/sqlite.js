// sqlite.js — 第三种存储模式：便携 SQLite 数据库文件（浏览器内 WASM SQLite，零服务端）。
// 通过 File System Access API 打开任意位置的 .db 文件（D 盘/U 盘均可），所有笔记直接
// 读写进该文件，复制文件即完成备份/带走；文件表结构与 server/server.js 的 SQLite 模式
// 一致（多一个 md 列），将来也可直接作为服务器模式 DB_FILE 使用。
//
// 依赖：vendor/sql-wasm.js（sql.js 1.13.0，需在 app.html 中先于本文件引入）。
// 依赖同接口：list / save / remove（与 LocalDB、REST 适配器一致）。
//   另提供：connectWithPicker / createNew / reconnectIfGranted / disconnect /
//           importNotes / status（设置界面使用）。
//
// 权限模型（浏览器安全限制，不是 bug）：文件句柄存 IndexedDB 以便下次自动重连；
// 但重启浏览器后句柄权限会回到「待授权」，需要用户点击一次「连接」重新授权（Chrome 出于
// 安全不允许扩展静默恢复文件权限，也不暴露完整路径，只显示文件名）。
(function () {
  'use strict';

  /* ================= 纯 DB 层（db 为 sql.js Database 实例，Node 可直接回放） ================= */

  const NOTE_COLS = [
    'id', 'title', 'html', 'md', 'text',
    'created_at', 'updated_at', 'project', 'note_group',
    'pinned', 'pinned_at', 'attachments',
  ];

  const SCHEMA = `
    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      html TEXT NOT NULL DEFAULT '',
      md TEXT,
      text TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      project TEXT NOT NULL DEFAULT '',
      note_group TEXT NOT NULL DEFAULT '',
      pinned INTEGER NOT NULL DEFAULT 0,
      pinned_at INTEGER NOT NULL DEFAULT 0,
      attachments TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes(updated_at);
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `;

  // 笔记对象 → 行（attachments 数组序列化为 JSON 字符串；md 允许 null）
  function toRow(note) {
    return [
      String(note.id),
      String(note.title || ''),
      String(note.html || ''),
      typeof note.md === 'string' ? note.md : null,
      String(note.text || ''),
      Number(note.createdAt || 0),
      Number(note.updatedAt || 0),
      String(note.project || ''),
      String(note.group || ''),
      note.pinned ? 1 : 0,
      Number(note.pinnedAt || 0),
      JSON.stringify(Array.isArray(note.attachments) ? note.attachments : []),
    ];
  }

  // 行 → 笔记对象（列名 ↔ 字段名映射；解析失败的字段安全兜底）
  function fromRow(row) {
    let atts = [];
    try { atts = JSON.parse(row.attachments || '[]') || []; } catch { atts = []; }
    return {
      id: row.id,
      title: row.title || '',
      html: row.html || '',
      md: typeof row.md === 'string' ? row.md : null,
      text: row.text || '',
      createdAt: row.created_at || 0,
      updatedAt: row.updated_at || 0,
      project: row.project || '',
      group: row.note_group || '',
      pinned: !!row.pinned,
      pinnedAt: row.pinned_at || 0,
      attachments: atts,
    };
  }

  function all(db, sql, params) {
    const stmt = db.prepare(sql);
    try {
      if (params && params.length) stmt.bind(params);
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally {
      stmt.free();
    }
  }

  function ensureSchema(db) {
    db.exec(SCHEMA);
  }

  function upsert(db, note) {
    db.run(
      'INSERT INTO notes (' + NOTE_COLS.join(',') + ') VALUES (' +
        NOTE_COLS.map(() => '?').join(',') + ') ' +
        'ON CONFLICT(id) DO UPDATE SET ' +
        NOTE_COLS.filter((c) => c !== 'id').map((c) => c + ' = excluded.' + c).join(', '),
      toRow(note),
    );
  }

  function removeNote(db, id) {
    db.run('DELETE FROM notes WHERE id = ?', [String(id)]);
  }

  // 与 LocalDB.list 同语义：全量倒序 + 标题/正文关键词过滤（个人笔记量级，JS 过滤足够）
  function listNotes(db, query) {
    const rows = all(db, 'SELECT * FROM notes ORDER BY updated_at DESC');
    let notes = rows.map(fromRow);
    const q = (query || '').trim().toLowerCase();
    if (q) {
      notes = notes.filter(
        (n) => (n.title || '').toLowerCase().includes(q) || (n.text || '').toLowerCase().includes(q),
      );
    }
    return notes;
  }

  function countNotes(db) {
    return all(db, 'SELECT COUNT(*) AS c FROM notes')[0].c;
  }

  function settingGet(db, key) {
    const rows = all(db, 'SELECT value FROM app_settings WHERE key = ?', [key]);
    return rows.length ? rows[0].value : null;
  }

  function settingSet(db, key, value) {
    db.run('INSERT INTO app_settings (key, value) VALUES (?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, String(value)]);
  }

  // 浏览器存在 → 供 Node 回放测试直接复用同一套表结构/映射逻辑
  window.SQLiteFileRows = {
    SCHEMA, toRow, fromRow, all, ensureSchema,
    upsert, remove: removeNote, list: listNotes, count: countNotes,
    settingGet, settingSet,
  };

  /* ================= 浏览器文件层（句柄管理 + sql.js 加载 + 适配器） ================= */

  const HANDLE_DB = 'rich-notes-file-store';
  const HANDLE_STORE = 'handles';
  const HANDLE_KEY = 'db';

  // 文件句柄的持久化（IndexedDB，独立于笔记库）
  function openHandleDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(HANDLE_DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(HANDLE_STORE)) {
          req.result.createObjectStore(HANDLE_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function idbReq(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function saveHandle(handle) {
    const db = await openHandleDb();
    await idbReq(db.transaction(HANDLE_STORE, 'readwrite').objectStore(HANDLE_STORE).put(handle, HANDLE_KEY));
  }

  async function loadHandle() {
    const db = await openHandleDb();
    return idbReq(db.transaction(HANDLE_STORE, 'readonly').objectStore(HANDLE_STORE).get(HANDLE_KEY));
  }

  async function clearHandle() {
    const db = await openHandleDb();
    await idbReq(db.transaction(HANDLE_STORE, 'readwrite').objectStore(HANDLE_STORE).delete(HANDLE_KEY));
  }

  /* ---------- sql.js 懒加载（首次使用才取 WASM） ---------- */

  let sqlPromise = null;
  function loadSql() {
    if (sqlPromise) return sqlPromise;
    if (typeof initSqlJs !== 'function') {
      return Promise.reject(new Error('sql.js 未加载（vendor/sql-wasm.js 缺失或未在页面引入）'));
    }
    const base = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL)
      ? chrome.runtime.getURL('vendor/')
      : 'vendor/';
    sqlPromise = initSqlJs({ locateFile: (f) => base + f });
    return sqlPromise;
  }

  /* ---------- 连接状态 ---------- */

  const state = { db: null, handle: null, fileName: '' };

  // 打开句柄对应的数据库文件：读出字节 → 内存库 → 建表（老文件缺表/缺列自动补）
  async function openFromHandle(handle) {
    const SQL = await loadSql();
    const file = await handle.getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const db = bytes.length ? new SQL.Database(bytes) : new SQL.Database();
    ensureSchema(db);
    state.db = db;
    state.handle = handle;
    state.fileName = handle.name || 'notes.db';
    return state.fileName;
  }

  // 整库落盘：createWritable 写临时文件、close 原子替换原文件（写完才对其他程序可见）
  async function persist() {
    if (!state.handle) return;
    const writable = await state.handle.createWritable();
    try {
      await writable.write(state.db.export());
    } finally {
      await writable.close();
    }
  }

  function requirePickerApi() {
    if (typeof window.showOpenFilePicker !== 'function' ||
        typeof window.showSaveFilePicker !== 'function') {
      throw new Error('此浏览器不支持文件访问 API（File System Access API），请使用较新的 Chrome/Edge');
    }
  }

  const DB_TYPES = [{
    description: 'SQLite 数据库（Rich Notes）',
    accept: { 'application/octet-stream': ['.db', '.sqlite', '.db3'] },
  }];

  async function connectWithPicker() {
    requirePickerApi();
    const [handle] = await window.showOpenFilePicker({ types: DB_TYPES, multiple: false });
    const name = await openFromHandle(handle);
    await saveHandle(handle);
    return name;
  }

  async function createNew() {
    requirePickerApi();
    const handle = await window.showSaveFilePicker({
      types: DB_TYPES,
      suggestedName: 'rich-notes.db',
    });
    const name = await openFromHandle(handle);
    await persist(); // 空库（含表结构）立即落盘
    await saveHandle(handle);
    return name;
  }

  // 启动时静默重连：句柄权限仍在授权期内才成功；否则保持未连接（需用户点击授权）
  async function reconnectIfGranted() {
    if (state.db) return state.fileName;
    const handle = await loadHandle();
    if (!handle) return null;
    try {
      const perm = await handle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') return null;
      return await openFromHandle(handle);
    } catch {
      return null; // 文件被删/被移等：静默失败，等用户手动重连
    }
  }

  // 需要用户手势的授权重连（设置界面「重新连接」按钮）
  async function reconnectWithPermission() {
    const handle = await loadHandle();
    if (!handle) throw new Error('没有已记录的数据库文件，请先「选择数据库文件」');
    const perm = await handle.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') throw new Error('未获得文件读写授权');
    return openFromHandle(handle);
  }

  // 断开：仅清除连接记录（文件本身不动）；写一半的内存库丢弃
  async function disconnect() {
    state.db = null;
    state.handle = null;
    state.fileName = '';
    await clearHandle();
  }

  async function status() {
    let saved = null;
    try { saved = await loadHandle(); } catch { saved = null; }
    const handle = state.handle || saved;
    return {
      connected: !!state.db,
      fileName: state.fileName,
      hasSavedHandle: !!handle,
      savedName: handle ? (handle.name || '') : '',
    };
  }

  /* ---------- 适配器（与 LocalDB / REST 同接口；每次写操作后落盘） ---------- */

  function adapter() {
    const ensure = () => {
      if (!state.db) throw new Error('SQLite 文件未连接：设置 → SQLite 文件 → 重新连接（或选择文件）');
    };
    return {
      async list(query) {
        ensure();
        return listNotes(state.db, query);
      },
      async save(note) {
        ensure();
        upsert(state.db, note);
        await persist();
        return note;
      },
      async remove(id) {
        ensure();
        removeNote(state.db, id);
        await persist();
      },
    };
  }

  /* ---------- 迁移：本地 IndexedDB 笔记 → 当前连接的 SQLite 文件 ---------- */

  async function importNotes(notes) {
    if (!state.db) throw new Error('SQLite 文件未连接');
    for (const n of notes) upsert(state.db, n);
    await persist();
    return notes.length;
  }

  /* ---------- .db 备份/恢复的纯转换（与连接状态无关，任意模式下可用） ---------- */

  // 把笔记数组构建成一个完整的 SQLite 数据库字节流（.db 备份文件的内容）
  async function buildDbBytes(notes) {
    const SQL = await loadSql();
    const db = new SQL.Database();
    try {
      ensureSchema(db);
      for (const n of notes) upsert(db, n);
      settingSet(db, 'exportedAt', new Date().toISOString());
      settingSet(db, 'app', 'rich-notes');
      return db.export();
    } finally {
      db.close();
    }
  }

  // 从 .db 文件字节读出笔记（校验是富文本笔记的库：须已有 notes 表）；格式不对返回 ok:false
  async function readNotesFromBytes(bytes) {
    const SQL = await loadSql();
    let db;
    try {
      db = new SQL.Database(bytes);
    } catch {
      return { ok: false, error: '不是有效的 SQLite 数据库文件' };
    }
    try {
      const hasTable = all(db,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'notes'");
      if (!hasTable.length) {
        return { ok: false, error: '该文件是 SQLite 数据库，但不是富文本笔记的备份（没有 notes 表）' };
      }
      return { ok: true, notes: listNotes(db, '') };
    } catch (e) {
      return { ok: false, error: '读取失败：' + (e.message || e) };
    } finally {
      db.close();
    }
  }

  window.SQLiteFileDB = {
    connectWithPicker, createNew,
    reconnectIfGranted, reconnectWithPermission,
    disconnect, status, adapter, importNotes,
    persist, buildDbBytes, readNotesFromBytes,
  };
})();
