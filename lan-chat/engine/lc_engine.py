#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""局域网畅聊 · 网络引擎（Chrome 原生消息宿主）

由 Chrome 通过 Native Messaging 自动启动，用户无需手动运行任何服务。
  - UDP 广播自动发现局域网设备（类似飞秋/飞鸽传书）
  - 消息点对点直传 + 送达回执
  - 通过 stdin/stdout（4 字节小端长度前缀 + JSON）与浏览器扩展通信

UDP 包格式（单行 UTF-8，字段用 | 分隔）：
  ENTER|LC1|uid|name|port            上线广播（收到后回 ANSP）
  ANSP|LC1|uid|name|port             对 ENTER 的应答（让新来者认识自己）
  HB|LC1|uid|name|port               心跳
  MSG|LC1|uid|name|port|payload      消息（payload 为 JSON）
  IMG|LC1|uid|name|port|payload      图片分片（payload: id/name/mime/total/i/data）
  ACKM|LC1|uid|msgid|port            送达回执

环境变量： LC_PORT=2425  LC_DEBUG=1（打印收发包到 stderr）
"""
import json
import os
import platform
import socket
import struct
import sys
import threading
import time
import uuid

PROTO = "LC1"
PORT = int(os.environ.get("LC_PORT") or 2425)
HEARTBEAT = 20          # 秒
TTL = 70                # 超过该秒数没有心跳视为离线
MAX_TEXT = 2000
IMG_CHUNK = 8000        # 图片每个 UDP 包携带的 base64 字符数（≤8KB，适配各系统默认缓冲区）
MAX_IMG_B64 = 8000000   # 图片 base64 总量上限（约 6MB 原图）
IMG_TIMEOUT = 30        # 图片分片收包超时（秒）
# 状态文件保存本机 uid/名字；多个引擎同机并存（如测试）时用 LC_STATE 隔离
STATE_FILE = os.environ.get("LC_STATE") or os.path.join(
    os.path.expanduser("~"), ".lanchat_engine.json")
DEBUG = os.environ.get("LC_DEBUG") == "1"

io_lock = threading.Lock()


def log(*a):
    if DEBUG:
        print("[engine]", *a, file=sys.stderr, flush=True)


TRACE_FILE = "/tmp/lanchat_engine_trace.log"


def trace(*a):
    """诊断用：无论 DEBUG 是否开启，都把启动过程追加到 /tmp/lanchat_engine_trace.log"""
    try:
        with open(TRACE_FILE, "a", encoding="utf-8") as f:
            f.write(time.strftime("%H:%M:%S ") + " ".join(str(x) for x in a) + "\n")
    except Exception:
        pass
    try:  # 同步上报到本机诊断收集器（跨沙箱可见）
        import urllib.parse
        import urllib.request
        req = urllib.request.Request(
            "http://127.0.0.1:9911/diag?d=" + urllib.parse.quote(
                "ENGINE " + time.strftime("%H:%M:%S ") + " ".join(str(x) for x in a)))
        urllib.request.urlopen(req, timeout=0.5)
    except Exception:
        pass


def now_ms():
    return int(time.time() * 1000)


def clean(s, limit=30):
    s = str(s or "").replace("|", "／").replace("\n", " ").strip()
    return s[:limit] or "设备"


def send(obj):
    """把一条 JSON 消息发给扩展（带 4 字节长度前缀）。"""
    with io_lock:
        try:
            data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            sys.stdout.buffer.write(struct.pack("<I", len(data)))
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()
        except Exception:
            os._exit(0)


def read_frame():
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        return None
    (n,) = struct.unpack("<I", raw)
    if n == 0 or n > 10 * 1024 * 1024:
        return None
    data = sys.stdin.buffer.read(n)
    if len(data) < n:
        return None
    try:
        return json.loads(data.decode("utf-8"))
    except Exception:
        return {}


class Engine:
    def __init__(self):
        trace("启动 pid=%d argv=%r cwd=%r PATH=%r" % (
            os.getpid(), sys.argv, os.getcwd(), os.environ.get("PATH", "")))
        trace("python:", sys.version.replace("\n", " "))
        self.uid, self.name = self.load_state()
        trace("身份 uid=%s name=%s" % (self.uid, self.name))
        self.peers = {}  # uid -> {uid,name,ip,port,lastSeen}
        self.imgs = {}   # imgid -> {total, chunks, name, mime}
        self.lock = threading.Lock()
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:  # 不加这个，向 255.255.255.255 / x.x.x.255 发送会直接 EACCES（自动发现失效）
            self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        except Exception:
            pass
        try:  # macOS 默认 UDP 收缓冲只有 ~9KB，必须调大才能收较大的分片包
            self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 512 * 1024)
        except Exception:
            pass
        try:
            self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 512 * 1024)
        except Exception:
            pass
        try:
            self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
        except Exception:
            pass
        try:
            self.sock.bind(("0.0.0.0", PORT))
            trace("bind 0.0.0.0:%d 成功" % PORT)
        except OSError as e:
            trace("bind 失败:", e)
            send({"type": "error",
                  "message": "UDP 端口 %d 被占用（可能开着飞秋/飞鸽），可用 LC_PORT 换端口：%s" % (PORT, e)})
            time.sleep(0.3)
            os._exit(1)
        self.my_ips = self.local_ips()
        log("started uid=%s name=%s port=%d ips=%s" % (self.uid, self.name, PORT, self.my_ips))

    # ---------- 身份 ----------
    def load_state(self):
        try:
            with open(STATE_FILE, "r", encoding="utf-8") as f:
                d = json.load(f)
            uid = d.get("uid") or uuid.uuid4().hex[:12]
            name = d.get("name") or platform.node() or "本机"
        except Exception:
            uid = uuid.uuid4().hex[:12]
            name = platform.node() or "本机"
        return uid, clean(name)

    def save_state(self):
        try:
            with open(STATE_FILE, "w", encoding="utf-8") as f:
                json.dump({"uid": self.uid, "name": self.name}, f, ensure_ascii=False)
        except Exception:
            pass

    # ---------- 网络 ----------
    def local_ips(self):
        ips = set()
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(("10.255.255.255", 1))
            ips.add(s.getsockname()[0])
            s.close()
        except Exception:
            pass
        try:
            for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
                ip = info[4][0]
                if not ip.startswith("127."):
                    ips.add(ip)
        except Exception:
            pass
        return sorted(ips)

    def broadcast_addrs(self):
        addrs = ["255.255.255.255"]
        for ip in self.my_ips:
            addrs.append(ip.rsplit(".", 1)[0] + ".255")
        return addrs

    def send_udp(self, ip, port, text):
        try:
            self.sock.sendto(text.encode("utf-8"), (ip, int(port) or PORT))
        except OSError as e:
            trace("sendto %s:%s 失败: %s" % (ip, port, e))

    def announce(self, ip=None, port=None):
        line = "ENTER|%s|%s|%s|%d" % (PROTO, self.uid, self.name, PORT)
        if ip:
            self.send_udp(ip, port or PORT, line)
            return
        for addr in self.broadcast_addrs():
            self.send_udp(addr, PORT, line)

    # ---------- 线程主体 ----------
    def udp_loop(self):
        while True:
            try:
                data, addr = self.sock.recvfrom(65535)
            except Exception:
                continue
            try:
                text = data.decode("utf-8")
            except Exception:
                continue
            self.handle(text, addr)

    def heartbeat_loop(self):
        while True:
            time.sleep(HEARTBEAT)
            self.announce()
            send({"type": "hb"})

    def sweep_loop(self):
        while True:
            time.sleep(10)
            now = time.time()
            gone = []
            with self.lock:
                for uid, p in list(self.peers.items()):
                    if now - p["lastSeen"] > TTL:
                        gone.append(p)
                        del self.peers[uid]
            for p in gone:
                send({"type": "peer-offline", "uid": p["uid"]})

    def stdin_loop(self):
        while True:
            msg = read_frame()
            if msg is None:
                trace("stdin 关闭，正常退出")
                break
            try:
                self.on_cmd(msg)
            except Exception as e:
                log("cmd error", e)
        os._exit(0)  # stdin 关闭 = 浏览器让我们退出

    def _img_gc(self, imgid):
        """图片分片超时未收齐，丢弃。"""
        with self.lock:
            self.imgs.pop(imgid, None)

    # ---------- 协议处理 ----------
    def touch(self, uid, name, ip, port):
        if uid == self.uid:
            return None
        with self.lock:
            known = uid in self.peers
            p = self.peers.get(uid) or {"uid": uid, "ip": ip, "lastSeen": 0}
            renamed = known and bool(name) and p.get("name") != name
            if name:
                p["name"] = name
            p["ip"] = ip
            try:
                p["port"] = int(port) or PORT
            except Exception:
                p["port"] = PORT
            p["lastSeen"] = time.time()
            self.peers[uid] = p
        if not known:
            send({"type": "peer-online", "uid": uid, "name": p.get("name", "设备"),
                  "ip": ip, "port": p.get("port", PORT)})
        elif renamed:
            send({"type": "peer-update", "uid": uid, "name": p["name"]})
        return p

    def handle(self, text, addr):
        if DEBUG:
            log("recv", addr[0], text[:120])
        parts = text.split("|", 5)
        cmd = parts[0]
        if cmd in ("ENTER", "ANSP", "HB") and len(parts) == 5:
            _, proto, uid, name, port = parts
            if proto != PROTO or uid == self.uid:
                return
            self.touch(uid, clean(name), addr[0], port)
            if cmd == "ENTER":  # 新设备上线，回一个 ANSP 让它认识我
                self.send_udp(addr[0], port or PORT,
                              "ANSP|%s|%s|%s|%d" % (PROTO, self.uid, self.name, PORT))
        elif cmd == "MSG" and len(parts) == 6:
            _, proto, uid, name, port, payload = parts
            if proto != PROTO or uid == self.uid:
                return
            self.touch(uid, clean(name), addr[0], port)
            try:
                d = json.loads(payload)
            except Exception:
                return
            mid = str(d.get("id", ""))
            send({"type": "msg", "id": mid, "fromUid": uid,
                  "fromName": clean(name), "text": str(d.get("text", ""))[:MAX_TEXT],
                  "ts": int(d.get("ts") or now_ms())})
            self.send_udp(addr[0], port or PORT,
                          "ACKM|%s|%s|%s|%d" % (PROTO, self.uid, mid, PORT))
        elif cmd == "IMG" and len(parts) == 6:
            _, proto, uid, name, port, payload = parts
            if proto != PROTO or uid == self.uid:
                return
            try:
                d = json.loads(payload)
            except Exception:
                return
            imgid = str(d.get("id", ""))
            try:
                i = int(d.get("i", -1))
                total = int(d.get("total", 0))
            except Exception:
                return
            data = str(d.get("data", ""))
            if not imgid or i < 0 or total <= 0 or i >= total or len(data) > IMG_CHUNK * 2:
                return
            meta_name = clean(d.get("name") or "图片", 60)
            meta_mime = str(d.get("mime") or "image/png")[:60]
            with self.lock:
                st = self.imgs.get(imgid)
                if st is None:  # 任意一个分片都可以初始化（首片丢失也能收全）
                    st = {"total": total, "chunks": {}, "name": meta_name, "mime": meta_mime}
                    self.imgs[imgid] = st
                    threading.Timer(IMG_TIMEOUT, self._img_gc, args=(imgid,)).start()
                st["chunks"][i] = data
                done = len(st["chunks"]) >= st["total"]
                if done:
                    self.imgs.pop(imgid, None)
                    ordered = "".join(st["chunks"][k] for k in range(st["total"]))
                    info = (st["name"], st["mime"])
            if done:
                self.touch(uid, clean(name), addr[0], port)
                send({"type": "img", "id": imgid, "fromUid": uid,
                      "fromName": clean(name), "name": info[0], "mime": info[1],
                      "data": ordered, "ts": now_ms()})
                self.send_udp(addr[0], port or PORT,
                              "ACKM|%s|%s|%s|%d" % (PROTO, self.uid, imgid, PORT))
        elif cmd == "ACKM" and len(parts) == 5:
            _, proto, uid, mid, port = parts
            if proto != PROTO or uid == self.uid:
                return
            send({"type": "ack", "id": mid})

    def on_cmd(self, m):
        t = m.get("type")
        if t == "hello":
            if m.get("name"):
                self.name = clean(m.get("name"), 30)
                self.save_state()
            send({"type": "ready", "uid": self.uid, "name": self.name, "port": PORT})
            with self.lock:
                snap = [{"uid": p["uid"], "name": p.get("name", "设备"),
                         "ip": p["ip"], "port": p.get("port", PORT)}
                        for p in self.peers.values()]
            send({"type": "peers", "list": snap})
            self.announce()
        elif t == "set-name":
            self.name = clean(m.get("name") or self.name, 30)
            self.save_state()
            self.announce()  # 广播新名字
            send({"type": "name", "name": self.name})
        elif t == "send":
            to = str(m.get("to") or "")
            text = str(m.get("text", ""))[:MAX_TEXT]
            mid = str(m.get("id") or uuid.uuid4().hex[:10])
            payload = json.dumps({"id": mid, "text": text, "ts": now_ms()}, ensure_ascii=False)
            line = "MSG|%s|%s|%s|%d|%s" % (PROTO, self.uid, self.name, PORT, payload)
            targets = []
            with self.lock:
                if to == "*":
                    targets = [(p["ip"], p.get("port", PORT)) for p in self.peers.values()]
                else:
                    p = self.peers.get(to)
                    if p:
                        targets = [(p["ip"], p.get("port", PORT))]
            if not targets:
                send({"type": "send-failed", "id": mid, "error": "设备不在线"})
            else:
                for ip, port in targets:
                    self.send_udp(ip, port, line)
                send({"type": "sent", "id": mid, "to": to, "ts": now_ms()})
        elif t == "send-img":
            to = str(m.get("to") or "")
            imgid = str(m.get("id") or uuid.uuid4().hex[:10])
            mime = str(m.get("mime") or "image/png")[:60]
            name = clean(m.get("name") or "图片", 60)
            data = str(m.get("data") or "")
            if not data or len(data) > MAX_IMG_B64:
                send({"type": "send-failed", "id": imgid, "error": "图片过大（限制约 6MB）"})
                return
            targets = []
            with self.lock:
                if to == "*":
                    targets = [(p["ip"], p.get("port", PORT)) for p in self.peers.values()]
                else:
                    p = self.peers.get(to)
                    if p:
                        targets = [(p["ip"], p.get("port", PORT))]
            if not targets:
                send({"type": "send-failed", "id": imgid, "error": "设备不在线"})
                return
            total = (len(data) + IMG_CHUNK - 1) // IMG_CHUNK
            for i in range(total):
                chunk = data[i * IMG_CHUNK:(i + 1) * IMG_CHUNK]
                payload = json.dumps({"id": imgid, "name": name, "mime": mime,
                                      "total": total, "i": i, "data": chunk},
                                     ensure_ascii=False)
                pkt = "IMG|%s|%s|%s|%d|%s" % (PROTO, self.uid, self.name, PORT, payload)
                for ip, port in targets:
                    self.send_udp(ip, port, pkt)
                time.sleep(0.004)  # 轻微节流，避免局域网突发丢包
            send({"type": "sent-img", "id": imgid, "to": to, "ts": now_ms()})
        elif t == "probe":  # 手动添加 IP（跨网段/AP 隔离时用）
            ip = str(m.get("ip") or "").strip()
            if ip:
                try:
                    port = int(m.get("port") or PORT)
                except Exception:
                    port = PORT
                self.announce(ip=ip, port=port)
        elif t == "ping":
            send({"type": "pong"})


def main():
    trace("main 开始")
    engine = Engine()
    threading.Thread(target=engine.udp_loop, daemon=True).start()
    threading.Thread(target=engine.heartbeat_loop, daemon=True).start()
    threading.Thread(target=engine.sweep_loop, daemon=True).start()
    threading.Thread(target=engine.stdin_loop, daemon=True).start()
    engine.announce()  # 上线广播（hello 之后会用新名字再广播一次）
    while True:
        time.sleep(3600)


if __name__ == "__main__":
    main()
