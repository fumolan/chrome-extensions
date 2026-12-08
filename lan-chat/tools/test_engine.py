#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""引擎自检：在本机同时拉起两个引擎进程（模拟两台电脑），
验证 自动发现 / 消息直传 / 送达回执 / 改名同步 / 广播 全链路。

注意：消息全部累积在 seen 列表里做断言，绝不丢弃，
避免"事件先于 ready 到达被误丢"的假超时。"""
import json
import os
import select
import struct
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ENGINE = os.path.join(HERE, "..", "engine", "lc_engine.py")


class Host:
    def __init__(self, port, label):
        env = dict(os.environ)
        env["LC_PORT"] = str(port)
        env["LC_STATE"] = "/tmp/lanchat_test_%s.json" % port  # 隔离状态文件，避免共用 uid
        self.label = label
        self.seen = []  # 累积收到的所有消息
        self.buf = b""  # 帧解析缓冲
        self.p = subprocess.Popen(
            [sys.executable, "-u", ENGINE],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)
        self.fd = self.p.stdout.fileno()  # 直接用 raw fd，避免 BufferedReader 与 select 不兼容

    def send(self, obj):
        d = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.p.stdin.write(struct.pack("<I", len(d)))
        self.p.stdin.write(d)
        self.p.stdin.flush()

    def pump(self, seconds=0.2):
        """用 select + os.read 原样读取 fd 一段时间，解析帧并累积进 seen。"""
        end = time.time() + seconds
        while time.time() < end:
            r, _, _ = select.select([self.fd], [], [], 0.1)
            if r:
                chunk = os.read(self.fd, 65536)
                if not chunk:
                    raise RuntimeError(self.label + " stdout closed")
                self.buf += chunk
            self._drain()

    def _drain(self):
        """从 buf 里解析出所有完整帧。"""
        while True:
            if len(self.buf) < 4:
                return
            (n,) = struct.unpack("<I", self.buf[:4])
            if n == 0 or n > 10 * 1024 * 1024:
                raise RuntimeError(self.label + " 坏帧")
            if len(self.buf) < 4 + n:
                return
            self.seen.append(json.loads(self.buf[4:4 + n].decode("utf-8")))
            self.buf = self.buf[4 + n:]

    def wait(self, pred, timeout=6.0):
        """轮询累积消息，直到 pred 命中；返回命中的消息。"""
        end = time.time() + timeout
        while time.time() < end:
            self.pump(0.2)
            for m in self.seen:
                if pred(m):
                    return m
        trail = ",".join(
            (m.get("type") or "?") + ((":" + str(m.get("id"))) if m.get("id") else "")
            for m in self.seen[-20:])
        raise RuntimeError(self.label + " 等待超时 " + trail + " | " + repr(pred))


def main():
    log = []

    def ok(cond, msg):
        log.append(("PASS " if cond else "FAIL ") + msg)
        if not cond:
            raise AssertionError(msg)

    a, b = Host(2431, "甲机"), Host(2432, "乙机")

    # 1. hello → ready
    a.send({"type": "hello", "name": "甲机"})
    b.send({"type": "hello", "name": "乙机"})
    ra = a.wait(lambda m: m.get("type") == "ready")
    rb = b.wait(lambda m: m.get("type") == "ready")
    ok(bool(ra.get("uid")), "甲机 ready, uid=%s" % ra.get("uid"))
    ok(bool(rb.get("uid")), "乙机 ready, uid=%s" % rb.get("uid"))
    uid_b = rb["uid"]

    # 2. 自动发现（真实环境两台机器同一端口、UDP 广播自动发现；
    #    本测试两进程端口不同，用 probe 单播引导发现）
    a.send({"type": "probe", "ip": "127.0.0.1", "port": 2432})
    m1 = a.wait(lambda m: m.get("type") == "peer-online" and m.get("name") == "乙机")
    m2 = b.wait(lambda m: m.get("type") == "peer-online" and m.get("name") == "甲机")
    ok(bool(m1 and m2), "双向自动发现（甲机↔乙机）")

    # 3. 消息 + 送达回执
    a.send({"type": "send", "id": "m1", "to": uid_b, "text": "你好 https://example.com"})
    a.wait(lambda m: m.get("type") == "sent" and m.get("id") == "m1")
    msg = b.wait(lambda m: m.get("type") == "msg" and m.get("id") == "m1")
    ok("example.com" in msg.get("text", "") and msg.get("fromName") == "甲机",
       "乙机收到消息（带发送者名字）: %s" % msg.get("text", ""))
    ack = a.wait(lambda m: m.get("type") == "ack" and m.get("id") == "m1")
    ok(bool(ack), "甲机收到送达回执 ack")

    # 4. 改名全网同步
    a.send({"type": "set-name", "name": "甲机改名"})
    a.wait(lambda m: m.get("type") == "name")
    a.send({"type": "probe", "ip": "127.0.0.1", "port": 2432})
    upd = b.wait(lambda m: m.get("type") == "peer-update" and m.get("name") == "甲机改名")
    ok(bool(upd), "乙机同步到改名")

    # 5. 广播发送
    a.send({"type": "send", "id": "m2", "to": "*", "text": "广播测试"})
    msgb = b.wait(lambda m: m.get("type") == "msg" and m.get("id") == "m2")
    ok("广播测试" in msgb.get("text", ""), "广播消息送达")

    # 6. 图片分片传输与重组
    fake_b64 = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=" * 4000  # 128000 字符 → 多分片
    a.send({"type": "send-img", "id": "img1", "to": uid_b,
            "name": "photo.png", "mime": "image/png", "data": fake_b64})
    img = b.wait(lambda m: m.get("type") == "img" and m.get("id") == "img1")
    ok(img.get("data") == fake_b64 and img.get("mime") == "image/png",
       "乙机完整收到图片（分片重组 %d 字符）" % len(fake_b64))
    acki = a.wait(lambda m: m.get("type") == "ack" and m.get("id") == "img1")
    ok(bool(acki), "甲机收到图片送达回执")

    a.p.terminate()
    b.p.terminate()
    print("\n".join(log))
    print("ALL PASS")


if __name__ == "__main__":
    main()
