// 局域网唤醒（Wake-on-LAN）：页面负责界面与设备管理，
// 实际发包由本机辅助脚本 wol_server.py 完成（浏览器无 UDP 权限）。
// 协议：GET /api/info、POST /api/wake {mac,bc}、POST /api/ping {ip}
const $ = (id) => document.getElementById(id);

/* ---------- 存储（扩展内用 chrome.storage.local，普通页面预览时退化为内存） ---------- */
const mem = {};
const store = {
  async get(k) {
    try { return (await chrome.storage.local.get(k))[k]; }
    catch (e) { return mem[k]; }
  },
  async set(k, v) {
    mem[k] = v;
    try { await chrome.storage.local.set({ [k]: v }); } catch (e) { /* 预览环境 */ }
  }
};

/* ---------- 设备列表 ---------- */
let devices = [];
const DEFAULT_DEVICES = [
  { name: '目标机器', mac: 'D8:CB:8A:07:19:72', ip: '10.168.1.187', bc: '' }
];

async function loadDevices() {
  devices = (await store.get('wolDevices')) || [];
  if (!devices.length) {
    devices = DEFAULT_DEVICES.map(d => ({ ...d }));
    await store.set('wolDevices', devices);
  }
}

function esc(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ---------- 辅助服务发现 ---------- */
// 脚本默认端口 8899，被占用会自动 +1，这里把常见端口都扫一遍
let helper = null; // { base, info }
let customUrl = '';

async function tryInfo(base) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 1200);
  try {
    const r = await fetch(base + '/api/info', { signal: ctl.signal });
    if (!r.ok) return null;
    const info = await r.json();
    return info && info.bc ? { base, info } : null;
  } catch (e) { return null; }
  finally { clearTimeout(timer); }
}

async function findHelper() {
  const bases = [];
  if (customUrl) bases.push(customUrl.replace(/\/+$/, ''));
  for (let p = 8899; p <= 8910; p++) bases.push(`http://127.0.0.1:${p}`);
  for (const base of bases) {
    const found = await tryInfo(base);
    if (found) return found;
  }
  return null;
}

async function api(path, data) {
  if (!helper) throw new Error('辅助服务未连接');
  let r;
  try {
    r = await fetch(helper.base + path, {
      method: data ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined
    });
  } catch (e) {
    helper = null; renderSvc(); // 服务可能换了端口，标记待重连
    throw new Error('无法连接辅助服务（可能已停止或换了端口）');
  }
  if (!r.ok) {
    let msg = 'HTTP ' + r.status;
    try { msg = (await r.json()).err || msg; } catch (e) { /* 保留默认 */ }
    throw new Error(msg);
  }
  return r.json();
}

function renderSvc() {
  const box = $('svc');
  if (helper) {
    const { ip, bc, port } = helper.info;
    const host = helper.base.replace(/^http:\/\//, '');
    box.className = 'svc ok';
    box.innerHTML = `✓ 已连接 <span class="mono">${esc(host)}</span> · 本机 IP ` +
      `<span class="mono">${esc(ip)}</span> · 自动广播地址 <span class="mono">${esc(bc)}</span>` +
      (port && !helper.base.endsWith(':' + port) ? ` (实际端口 ${esc(port)})` : '');
  } else {
    box.className = 'svc bad';
    box.innerHTML = `✗ 未检测到辅助服务。浏览器页面发不了 UDP 广播包，需要先在本机运行单文件脚本 wol_server.py：
      <ol>
        <li>点下面「下载辅助脚本」保存 wol_server.py（纯 Python 标准库，无任何依赖，不连外网）</li>
        <li>终端运行 <span class="mono">python3 wol_server.py</span>（Windows 用 <span class="mono">python wol_server.py</span>）</li>
        <li>点「重新检测」。手机等局域网内其他设备可通过「自定义服务地址」连到别的主机上的脚本</li>
      </ol>
      <div class="svc-btns">
        <a href="wol_server.py" download="wol_server.py"><button class="primary">⬇ 下载辅助脚本</button></a>
        <button id="copyCmdBtn">复制启动命令</button>
        <button id="probeBtn">重新检测</button>
      </div>`;
    $('copyCmdBtn').onclick = async () => {
      try {
        await navigator.clipboard.writeText('python3 wol_server.py');
        show('已复制启动命令：python3 wol_server.py', 'ok');
      } catch (e) { show('复制失败，请手动输入 python3 wol_server.py', 'error'); }
    };
    $('probeBtn').onclick = () => connect(true);
  }
}

/* ---------- 界面工具 ---------- */
const statusEl = $('status');
function show(msg, cls) {
  statusEl.textContent = msg;
  statusEl.className = 'status ' + (cls || '');
}

function log(msg, cls) {
  const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const div = document.createElement('div');
  div.innerHTML = `<span class="t-dim">${t}</span> <span class="${cls || ''}">${msg}</span>`;
  const box = $('log');
  box.appendChild(div);
  while (box.children.length > 200) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}

/* ---------- 魔数预览 / MAC 输入 ---------- */
function previewMagic() {
  const hex = $('f-mac').value.replace(/:/g, '');
  if (hex.length !== 12) {
    $('magicPreview').innerHTML = '<span class="dim">输入 MAC 后在此预览魔数</span>';
    return;
  }
  $('magicPreview').innerHTML =
    `FF FF FF FF FF FF <span class="dim">${hex.match(/../g).join(' ')} × 16 …</span>` +
    `<span class="dim">（6 字节 FF + MAC×16 = 102 字节，UDP 广播至端口 9/7/0）</span>`;
}

$('f-mac').addEventListener('input', (e) => {
  const hex = e.target.value.replace(/[^0-9a-fA-F]/g, '').slice(0, 12).toUpperCase();
  e.target.value = hex.match(/.{1,2}/g) ? hex.match(/.{1,2}/g).join(':') : '';
  previewMagic();
});

/* ---------- 设备增删 ---------- */
function render() {
  const box = $('devices');
  box.innerHTML = '';
  devices.forEach((d, i) => {
    const st = d._status || 'idle';
    const txt = { idle: '未检测', online: '● 在线', offline: '○ 离线', waking: '◌ 唤醒中…' }[st];
    const div = document.createElement('div');
    div.className = 'dev';
    div.innerHTML = `
      <div class="dev-head">
        <span class="dev-name">${esc(d.name || '未命名设备')}</span>
        <span class="dev-meta">${esc(d.mac)}</span>
        ${d.ip ? `<span class="dev-meta">@ ${esc(d.ip)}</span>` : ''}
        <span class="badge ${st}" id="badge-${i}">${txt}</span>
      </div>
      <div class="dev-actions">
        <button class="primary" data-act="wake">⚡ 唤醒</button>
        <button data-act="wait">⏳ 唤醒并等待上线</button>
        <button data-act="check">🔍 检测在线</button>
        <button data-act="del">删除</button>
      </div>`;
    div.querySelector('[data-act=wake]').onclick = () => wake(i, false);
    div.querySelector('[data-act=wait]').onclick = () => wake(i, true);
    div.querySelector('[data-act=check]').onclick = () => checkOne(i);
    div.querySelector('[data-act=del]').onclick = () => {
      log(`已删除设备 ${esc(devices[i].mac)}`, 't-warn');
      devices.splice(i, 1);
      store.set('wolDevices', devices);
      render();
    };
    box.appendChild(div);
  });
}

function setStatus(i, st) {
  devices[i]._status = st;
  const b = $('badge-' + i);
  if (!b) { render(); return; }
  b.className = 'badge ' + st;
  b.textContent = { idle: '未检测', online: '● 在线', offline: '○ 离线', waking: '◌ 唤醒中…' }[st];
}

$('addBtn').onclick = () => {
  const mac = $('f-mac').value.trim();
  if (mac.replace(/:/g, '').length !== 12) { show('请输入完整的 12 位 MAC 地址', 'error'); return; }
  devices.push({
    name: $('f-name').value.trim() || mac,
    mac, ip: $('f-ip').value.trim(), bc: $('f-bc').value.trim()
  });
  store.set('wolDevices', devices);
  render();
  $('f-name').value = $('f-mac').value = $('f-ip').value = $('f-bc').value = '';
  previewMagic();
  show('');
  log(`已添加设备 ${esc(mac)}`, 't-info');
};

/* ---------- 唤醒 ---------- */
async function wake(i, wait) {
  const d = devices[i];
  try {
    const r = await api('/api/wake', { mac: d.mac, bc: d.bc });
    r.results.forEach(x =>
      log(`魔数 → ${x.addr}:${x.port} ${x.ok ? '✓ 已发送' : '✗ ' + esc(x.err)}`, x.ok ? 't-ok' : 't-err'));
    log(`共发送 ${r.sent}/${r.total} 个包（广播地址 ${esc(r.bc)}）`, r.ok ? 't-ok' : 't-err');
    if (!r.ok) { show('魔数发送全部失败，请检查辅助服务与网络', 'error'); return; }
    show('');
    if (wait && d.ip) watchOnline(i);
    else if (wait) log('该设备未填 IP，无法等待上线，仅发送魔数', 't-warn');
  } catch (e) {
    show(e.message, 'error');
    log(`唤醒失败：${esc(e.message)}`, 't-err');
  }
}

async function checkOne(i) {
  const d = devices[i];
  if (!d.ip) { show('该设备未填 IP，无法检测在线', 'error'); return; }
  try {
    const r = await api('/api/ping', { ip: d.ip });
    if (!r.ok) { show('检测失败：' + (r.err || ''), 'error'); return; }
    setStatus(i, r.alive ? 'online' : 'offline');
    log(`ping ${esc(d.ip)}：${r.alive ? '在线' : '离线'}`, r.alive ? 't-ok' : 't-warn');
    show('');
  } catch (e) { show(e.message, 'error'); }
}

function watchOnline(i) {
  const d = devices[i];
  if (d._timer) clearInterval(d._timer);
  setStatus(i, 'waking');
  const t0 = Date.now();
  let n = 0;
  const maxTries = 30; // 30 × 3s = 90s
  log(`开始等待 ${esc(d.ip)} 上线（最长 90 秒）…`, 't-info');
  d._timer = setInterval(async () => {
    n++;
    try {
      const r = await api('/api/ping', { ip: d.ip });
      if (r.ok && r.alive) {
        clearInterval(d._timer); d._timer = null;
        setStatus(i, 'online');
        log(`✅ ${esc(d.ip)} 已上线！耗时 ${Math.round((Date.now() - t0) / 1000)} 秒`, 't-ok');
        return;
      }
    } catch (e) { /* 单次失败忽略，继续等 */ }
    if (n >= maxTries) {
      clearInterval(d._timer); d._timer = null;
      setStatus(i, 'offline');
      log(`等待超时：${esc(d.ip)} 90 秒内未上线（查 BIOS WoL / 网卡驱动设置）`, 't-err');
    }
  }, 3000);
}

/* ---------- 自定义服务地址 ---------- */
$('saveUrlBtn').onclick = async () => {
  customUrl = $('helperUrl').value.trim();
  await store.set('wolHelperUrl', customUrl);
  log(customUrl ? `已保存自定义服务地址 ${esc(customUrl)}` : '已清除自定义服务地址', 't-info');
  connect(true);
};
$('clearUrlBtn').onclick = async () => {
  $('helperUrl').value = customUrl = '';
  await store.set('wolHelperUrl', '');
  connect(true);
};
$('rediscoverBtn').onclick = () => connect(true);
$('clearLogBtn').onclick = () => { $('log').innerHTML = ''; };

/* ---------- 连接与初始化 ---------- */
let lastHelperKey = null;
async function connect(manual) {
  if (manual) {
    $('svc').className = 'svc';
    $('svc').textContent = '正在检测辅助服务…';
  }
  helper = await findHelper();
  renderSvc();
  const key = helper ? helper.base : null;
  if (key !== lastHelperKey) {           // 只在连接状态变化时记日志，避免轮询刷屏
    if (helper) log(`辅助服务已连接：${esc(helper.base)} · 广播 ${esc(helper.info.bc)}`, 't-ok');
    else log('未检测到辅助服务，请先在本机运行 wol_server.py', 't-err');
    lastHelperKey = key;
  }
}

(async () => {
  customUrl = (await store.get('wolHelperUrl')) || '';
  $('helperUrl').value = customUrl;
  await loadDevices();
  render();
  previewMagic();
  await connect(true);
  setInterval(connect, 15000); // 轻量保活：15s 重扫一次（info 接口无副作用）
})();
