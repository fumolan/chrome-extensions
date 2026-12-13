#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
WLAN 唤醒 (Wake-on-LAN) — 单文件工具

运行:  python3 wol_server.py [端口]
打开:  http://127.0.0.1:8899   （默认端口 8899）
       同一 Wi-Fi 下的手机可用 http://<本机IP>:8899 访问

仅用 Python 标准库，无需安装任何依赖。
"""
import json
import os
import re
import socket
import subprocess
import sys
import time
from urllib.parse import parse_qs
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8899
ACTUAL_PORT = PORT

# ---------------------------------------------------------------- 后端逻辑

def normalize_mac(raw):
    hexed = re.sub(r'[^0-9A-Fa-f]', '', raw or '')
    if len(hexed) != 12:
        raise ValueError('MAC 地址应为 12 位十六进制（可用 : - 或空格分隔）')
    return hexed.upper()

def magic_packet(mac_hex):
    b = bytes.fromhex(mac_hex)
    return b'\xff' * 6 + b * 16          # 6 字节 FF + MAC 重复 16 次 = 102 字节

def detect_local_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('10.255.255.255', 1))  # UDP connect 不会真正发包
        return s.getsockname()[0]
    except OSError:
        return '127.0.0.1'
    finally:
        s.close()

def detect_broadcast():
    lip = detect_local_ip()
    prefix = '.'.join(lip.split('.')[:3])
    try:
        out = subprocess.run(['ifconfig'], capture_output=True,
                             text=True, timeout=3).stdout
        for bc in re.findall(r'broadcast (\d+\.\d+\.\d+\.\d+)', out):
            if bc.startswith(prefix + '.'):
                return bc
    except Exception:
        pass
    return prefix + '.255' if lip != '127.0.0.1' else '255.255.255.255'

def send_wol(mac_hex, bc_override=None):
    pkt = magic_packet(mac_hex)
    bc = (bc_override or '').strip() or detect_broadcast()
    results = []
    for addr in [bc, '255.255.255.255']:
        for port in (9, 7, 0):
            s = None
            ok, err = True, ''
            try:
                s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
                s.settimeout(2)
                s.bind((detect_local_ip(), 0))   # 绑定 WLAN IP，确保从 Wi-Fi 发出
                s.sendto(pkt, (addr, port))
            except OSError as e:
                ok, err = False, str(e)
            finally:
                if s:
                    s.close()
            results.append({'addr': addr, 'port': port, 'ok': ok, 'err': err})
    return bc, results

def ping_host(ip):
    ip = (ip or '').strip()
    if not re.match(r'^\d{1,3}(\.\d{1,3}){3}$', ip):
        return {'ok': False, 'err': 'IP 格式不正确'}
    cmd = ['ping', '-c', '1', '-t', '1', ip] if sys.platform == 'darwin' \
        else ['ping', '-c', '1', '-W', '1', ip]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=4)
        return {'ok': True, 'alive': r.returncode == 0}
    except subprocess.TimeoutExpired:
        return {'ok': True, 'alive': False}
    except Exception as e:
        return {'ok': False, 'err': str(e)}

def wait_online(ip, timeout):
    """轮询直到上线或超时。返回 'up' / 'down'（纯文本，方便快捷指令判断）。"""
    deadline = time.time() + max(1, min(int(timeout), 60))
    while True:
        r = ping_host(ip)
        if r.get('ok') and r.get('alive'):
            return 'up'
        if time.time() >= deadline:
            return 'down'
        time.sleep(2)

# ---------------------------------------------------------------- HTTP 服务

class Handler(BaseHTTPRequestHandler):
    server_version = 'WoL/1.0'

    def _cors(self):
        # 允许浏览器扩展页面 / 本地文件页跨源调用
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')

    def _send_text(self, code, text):
        body = text.encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self._cors()
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self._cors()
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_html(self):
        body = HTML.encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self._cors()
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def _body(self):
        n = int(self.headers.get('Content-Length') or 0)
        if n <= 0:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode('utf-8'))
        except Exception:
            return {}

    def do_GET(self):
        p, _, query = self.path.partition('?')
        if p in ('/', '/index.html'):
            self._send_html()
        elif p == '/api/info':
            self._send_json(200, {'ip': detect_local_ip(),
                                  'bc': detect_broadcast(),
                                  'port': ACTUAL_PORT})
        elif p == '/api/ping':
            q = parse_qs(query)
            r = ping_host(q.get('ip', [''])[0])
            if r.get('ok'):
                self._send_text(200, 'up' if r.get('alive') else 'down')
            else:
                self._send_text(400, 'err: ' + r.get('err', ''))
        elif p == '/api/wait_online':
            q = parse_qs(query)
            result = wait_online(q.get('ip', [''])[0],
                                 q.get('timeout', ['15'])[0])
            self._send_text(200, result)
        elif p == '/shortcut':
            # 提供签名快捷指令下载（手机浏览器直接打开即可导入，无需走公网）
            fp = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                              '唤醒178-signed.shortcut')
            if os.path.exists(fp):
                body = open(fp, 'rb').read()
                self.send_response(200)
                self.send_header('Content-Type', 'application/octet-stream')
                self.send_header('Content-Disposition',
                                 'attachment; filename="wake178.shortcut"')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                self._send_json(404, {'ok': False,
                                      'err': '服务目录下没有 唤醒178-signed.shortcut'})
        else:
            self._send_json(404, {'ok': False, 'err': 'not found'})

    def do_POST(self):
        data = self._body()
        p = self.path.split('?')[0]
        if p == '/api/wake':
            try:
                mac = normalize_mac(data.get('mac', ''))
            except ValueError as e:
                self._send_json(400, {'ok': False, 'err': str(e)})
                return
            bc, results = send_wol(mac, data.get('bc'))
            sent = sum(1 for r in results if r['ok'])
            self._send_json(200, {'ok': sent > 0, 'bc': bc, 'mac': mac,
                                  'sent': sent, 'total': len(results),
                                  'results': results})
        elif p == '/api/ping':
            self._send_json(200, ping_host(data.get('ip', '')))
        else:
            self._send_json(404, {'ok': False, 'err': 'not found'})

    def log_message(self, fmt, *args):
        sys.stderr.write('[%s] %s\n' % (self.address_string(), fmt % args))

# ---------------------------------------------------------------- 前端页面

HTML = r"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>WLAN 唤醒 · Wake-on-LAN</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
    background: radial-gradient(1200px 600px at 80% -10%, #1a2b4a 0%, #0d1117 55%);
    color: #e6edf3; min-height: 100vh; padding: 28px 16px 60px;
  }
  .wrap { max-width: 780px; margin: 0 auto; }
  h1 { font-size: 24px; letter-spacing: .5px; }
  h1 .zap { color: #58a6ff; }
  .sub { color: #8b949e; font-size: 13px; margin: 6px 0 20px; }
  .card {
    background: #161b22; border: 1px solid #30363d; border-radius: 14px;
    padding: 18px; margin-bottom: 16px;
  }
  .card h2 { font-size: 14px; color: #8b949e; font-weight: 600;
             margin-bottom: 14px; text-transform: uppercase; letter-spacing: 1px; }
  .row { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
  .field { display: flex; flex-direction: column; gap: 5px; flex: 1; min-width: 150px; }
  .field label { font-size: 12px; color: #8b949e; }
  input {
    background: #0d1117; border: 1px solid #30363d; color: #e6edf3;
    border-radius: 8px; padding: 9px 12px; font-size: 14px; width: 100%;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  input:focus { outline: none; border-color: #58a6ff; }
  button {
    border: none; border-radius: 8px; padding: 9px 16px; font-size: 13px;
    cursor: pointer; font-weight: 600; color: #fff; transition: filter .15s;
  }
  button:hover { filter: brightness(1.15); }
  button:disabled { opacity: .45; cursor: not-allowed; }
  .btn-wake  { background: #238636; }
  .btn-wait  { background: #9e6a03; }
  .btn-check { background: #1f6feb; }
  .btn-del   { background: #30363d; color: #f85149; padding: 9px 10px; }
  .btn-add   { background: #238636; margin-top: 4px; }
  .dev {
    border: 1px solid #30363d; border-radius: 12px; padding: 14px;
    margin-bottom: 10px; background: #0d1117;
  }
  .dev-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .dev-name { font-size: 15px; font-weight: 700; }
  .dev-mac  { color: #8b949e; font-size: 12.5px;
              font-family: ui-monospace, Menlo, monospace; }
  .badge {
    font-size: 11.5px; padding: 3px 10px; border-radius: 20px;
    margin-left: auto; font-weight: 600;
  }
  .badge.idle    { background: #30363d; color: #8b949e; }
  .badge.online  { background: #123622; color: #3fb950; }
  .badge.offline { background: #381d1d; color: #f85149; }
  .badge.waking  { background: #3d2e00; color: #d29922; animation: pulse 1.2s infinite; }
  @keyframes pulse { 50% { opacity: .45; } }
  .dev-actions { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
  .hint { color: #8b949e; font-size: 12px; line-height: 1.7; margin-top: 10px; }
  .magic {
    font-family: ui-monospace, Menlo, monospace; font-size: 12px;
    color: #58a6ff; word-break: break-all; background: #0d1117;
    border-radius: 8px; padding: 10px 12px; margin-top: 8px;
  }
  .magic .dim { color: #6e7681; }
  #log {
    background: #0d1117; border-radius: 10px; padding: 12px;
    font-family: ui-monospace, Menlo, monospace; font-size: 12px;
    max-height: 240px; overflow-y: auto; line-height: 1.8;
  }
  .t-dim { color: #6e7681; }
  .t-ok { color: #3fb950; } .t-err { color: #f85149; }
  .t-warn { color: #d29922; } .t-info { color: #58a6ff; }
</style>
</head>
<body>
<div class="wrap">
  <h1><span class="zap">⚡</span> WLAN 唤醒 <span style="font-size:15px;color:#8b949e">Wake-on-LAN</span></h1>
  <div class="sub" id="info">正在连接唤醒服务…</div>

  <div class="card">
    <h2>添加设备</h2>
    <div class="row">
      <div class="field"><label>名称（可选）</label><input id="f-name" placeholder="我的台式机"></div>
      <div class="field"><label>MAC 地址 *</label><input id="f-mac" placeholder="D8:CB:8A:07:19:72" maxlength="17"></div>
    </div>
    <div class="row">
      <div class="field"><label>IP 地址（可选，用于验证在线）</label><input id="f-ip" placeholder="10.168.1.187"></div>
      <div class="field"><label>广播地址（留空=自动）</label><input id="f-bc" placeholder="10.168.1.255"></div>
    </div>
    <button class="btn-add" onclick="addDevice()">＋ 添加到设备列表</button>
    <div class="magic" id="magicPreview">输入 MAC 后在此预览魔数</div>
  </div>

  <div class="card">
    <h2>设备列表</h2>
    <div id="devices"></div>
    <div class="hint">「唤醒并等待」会持续 ping 目标，直到其上线（最长 90 秒）。<br>
    目标机器需在主板 BIOS/UEFI 中开启 Wake on LAN，且关机后保持通电（WLAN 唤醒还需网卡驱动支持「魔数包唤醒」）。</div>
  </div>

  <div class="card">
    <h2>运行日志</h2>
    <div id="log"></div>
  </div>
</div>

<script>
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

let devices = [];
try { devices = JSON.parse(localStorage.getItem('wol_devices') || 'null') || []; }
catch (e) { devices = []; }
if (!devices.length) {
  devices = [{ name: '目标机器', mac: 'd8:cb:8a:07:19:72', ip: '10.168.1.187', bc: '' }];
}
const save = () => localStorage.setItem('wol_devices', JSON.stringify(devices));

function log(msg, cls) {
  const t = new Date().toLocaleTimeString('zh-CN', {hour12: false});
  const div = document.createElement('div');
  div.innerHTML = `<span class="t-dim">${t}</span> <span class="${cls || ''}">${msg}</span>`;
  const box = $('#log');
  box.appendChild(div);
  while (box.children.length > 200) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}

async function api(path, data) {
  const r = await fetch(path, {
    method: data ? 'POST' : 'GET',
    headers: {'Content-Type': 'application/json'},
    body: data ? JSON.stringify(data) : undefined
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

/* ---------- MAC 输入自动格式化 + 魔数预览 ---------- */
$('#f-mac').addEventListener('input', e => {
  const hex = e.target.value.replace(/[^0-9a-fA-F]/g, '').slice(0, 12).toUpperCase();
  e.target.value = hex.match(/.{1,2}/g) ? hex.match(/.{1,2}/g).join(':') : '';
  previewMagic();
});
function previewMagic() {
  const hex = $('#f-mac').value.replace(/:/g, '');
  if (hex.length !== 12) {
    $('#magicPreview').innerHTML =
      '<span class="dim">输入 MAC 后在此预览魔数</span>';
    return;
  }
  $('#magicPreview').innerHTML =
    `FF FF FF FF FF FF ` +
    `<span class="dim">${hex.match(/../g).join(' ')} × 16 …</span>` +
    `（6 字节 FF + MAC×16，共 102 字节，UDP 广播至端口 9/7/0）`;
}

/* ---------- 设备列表 ---------- */
function render() {
  const box = $('#devices');
  box.innerHTML = '';
  devices.forEach((d, i) => {
    const st = d._status || 'idle';
    const txt = {idle:'未检测', online:'● 在线', offline:'○ 离线', waking:'◌ 唤醒中…'}[st];
    const div = document.createElement('div');
    div.className = 'dev';
    div.innerHTML = `
      <div class="dev-head">
        <span class="dev-name">${esc(d.name || '未命名设备')}</span>
        <span class="dev-mac">${esc(d.mac)}</span>
        ${d.ip ? `<span class="dev-mac">@ ${esc(d.ip)}</span>` : ''}
        <span class="badge ${st}" id="badge-${i}">${txt}</span>
      </div>
      <div class="dev-actions">
        <button class="btn-wake"  onclick="wake(${i}, false)">⚡ 唤醒</button>
        <button class="btn-wait"  onclick="wake(${i}, true)">⏳ 唤醒并等待上线</button>
        <button class="btn-check" onclick="checkOne(${i})">🔍 检测在线</button>
        <button class="btn-del"   onclick="delDevice(${i})">删除</button>
      </div>`;
    box.appendChild(div);
  });
}

function setStatus(i, st) {
  devices[i]._status = st;
  const b = $('#badge-' + i);
  if (!b) { render(); return; }
  b.className = 'badge ' + st;
  b.textContent = {idle:'未检测', online:'● 在线', offline:'○ 离线', waking:'◌ 唤醒中…'}[st];
}

function addDevice() {
  const mac = $('#f-mac').value.trim();
  if (mac.replace(/:/g, '').length !== 12) { alert('请输入完整的 12 位 MAC 地址'); return; }
  devices.push({
    name: $('#f-name').value.trim() || mac,
    mac, ip: $('#f-ip').value.trim(), bc: $('#f-bc').value.trim()
  });
  save(); render();
  $('#f-name').value = $('#f-mac').value = $('#f-ip').value = $('#f-bc').value = '';
  previewMagic();
  log(`已添加设备 ${mac}`, 't-info');
}

function delDevice(i) {
  log(`已删除设备 ${devices[i].mac}`, 't-warn');
  devices.splice(i, 1);
  save(); render();
}

/* ---------- 唤醒 ---------- */
async function wake(i, wait) {
  const d = devices[i];
  try {
    const r = await api('/api/wake', {mac: d.mac, bc: d.bc});
    r.results.forEach(x =>
      log(`魔数 → ${x.addr}:${x.port}  ${x.ok ? '✓ 已发送' : '✗ ' + esc(x.err)}`,
          x.ok ? 't-ok' : 't-err'));
    log(`共发送 ${r.sent}/${r.total} 个包（广播地址 ${r.bc}）`,
        r.ok ? 't-ok' : 't-err');
    if (!r.ok) return;
    if (wait && d.ip) watchOnline(i);
    else if (wait && !d.ip) log('该设备未填写 IP，无法等待上线，仅发送魔数', 't-warn');
  } catch (e) {
    log(`唤醒失败：${esc(e.message)} —— 请确认 wol_server.py 正在运行`, 't-err');
  }
}

async function checkOne(i) {
  const d = devices[i];
  if (!d.ip) { log('该设备未填写 IP，无法检测', 't-warn'); return; }
  try {
    const r = await api('/api/ping', {ip: d.ip});
    if (r.ok) {
      setStatus(i, r.alive ? 'online' : 'offline');
      log(`ping ${esc(d.ip)}：${r.alive ? '在线' : '离线'}`,
          r.alive ? 't-ok' : 't-warn');
    } else log(`ping 失败：${esc(r.err)}`, 't-err');
  } catch (e) { log(`检测失败：${esc(e.message)}`, 't-err'); }
}

function watchOnline(i) {
  const d = devices[i];
  if (d._timer) clearInterval(d._timer);
  setStatus(i, 'waking');
  const t0 = Date.now();
  let n = 0;
  const maxTries = 30;                       // 30 × 3s = 90s
  log(`开始等待 ${esc(d.ip)} 上线（最长 90 秒）…`, 't-info');
  d._timer = setInterval(async () => {
    n++;
    try {
      const r = await api('/api/ping', {ip: d.ip});
      if (r.ok && r.alive) {
        clearInterval(d._timer); d._timer = null;
        setStatus(i, 'online');
        log(`✅ ${esc(d.ip)} 已上线！耗时 ${Math.round((Date.now() - t0) / 1000)} 秒`, 't-ok');
        return;
      }
    } catch (e) { /* 忽略单次失败 */ }
    if (n >= maxTries) {
      clearInterval(d._timer); d._timer = null;
      setStatus(i, 'offline');
      log(`等待超时：${esc(d.ip)} 90 秒内未上线（检查 BIOS WoL 设置 / 网卡是否支持）`, 't-err');
    }
  }, 3000);
}

/* ---------- 初始化 ---------- */
(async () => {
  render(); previewMagic(); save();
  try {
    const info = await api('/api/info');
    $('#info').textContent =
      `服务已连接 · 本机 WLAN IP：${info.ip} · 自动广播地址：${info.bc} · 手机可访问 http://${info.ip}:${info.port}`;
    log('唤醒服务连接成功', 't-ok');
  } catch (e) {
    $('#info').textContent = '⚠ 无法连接唤醒服务，请确认 wol_server.py 正在运行';
    log('无法连接唤醒服务', 't-err');
  }
})();
</script>
</body>
</html>"""

# ---------------------------------------------------------------- 入口

if __name__ == '__main__':
    def find_free_port(start):
        if len(sys.argv) > 1:
            # 显式指定端口时（LaunchAgent 固定 8900），优先等待端口释放而不是漂移，
            # 保证手机快捷指令里的服务地址稳定
            for _ in range(15):
                with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as t:
                    try:
                        t.bind(('0.0.0.0', start))
                        return start
                    except OSError:
                        pass
                time.sleep(1)
        for p in range(start, start + 20):
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as t:
                try:
                    t.bind(('0.0.0.0', p))
                    return p
                except OSError:
                    continue
        return start

    ACTUAL_PORT = find_free_port(PORT)
    lip = detect_local_ip()
    print('=' * 46)
    print('  WLAN 唤醒 (Wake-on-LAN) 服务已启动')
    if ACTUAL_PORT != PORT:
        print(f'  ⚠ 端口 {PORT} 已被占用，自动改用 {ACTUAL_PORT}')
    print(f'  本机访问:   http://127.0.0.1:{ACTUAL_PORT}')
    print(f'  局域网访问: http://{lip}:{ACTUAL_PORT}   (手机也可用)')
    print('  按 Ctrl+C 停止')
    print('=' * 46)
    try:
        ThreadingHTTPServer(('0.0.0.0', ACTUAL_PORT), Handler).serve_forever()
    except KeyboardInterrupt:
        print('\n已停止')
