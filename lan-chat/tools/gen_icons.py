#!/usr/bin/env python3
"""生成扩展图标（纯标准库，无 PIL）：蓝底圆角方块 + 白色聊天气泡。"""
import os
import struct
import zlib

GLYPH = [
    "................",
    "................",
    "..WWWWWWWWWWW...",
    ".WWWWWWWWWWWWW..",
    ".WWWWWWWWWWWWW..",
    ".WWWOWWOWWOWWW..",
    ".WWWWWWWWWWWWW..",
    ".WWWWWWWWWWWWW..",
    "..WWWWWWWWWWW...",
    "...WWWWWWWWW....",
    "....WWWWWW......",
    ".....WW.........",
    "................",
    "................",
    "................",
    "................",
]
BG = (51, 112, 255, 255)   # #3370FF
FG = (255, 255, 255, 255)


def rounded_mask(size, radius):
    mask = [[False] * size for _ in range(size)]
    r2 = radius * radius
    for y in range(size):
        for x in range(size):
            cx = radius if x < radius else (size - 1 - radius if x > size - 1 - radius else x)
            cy = radius if y < radius else (size - 1 - radius if y > size - 1 - radius else y)
            dx, dy = x - cx, y - cy
            mask[y][x] = dx * dx + dy * dy <= r2
    return mask


def render(size):
    base = 16
    scale = size // base
    rad = max(2, round(size * 0.18))
    m = rounded_mask(size, rad)
    px = []
    for y in range(size):
        gy = min(base - 1, y // scale)
        row = []
        for x in range(size):
            gx = min(base - 1, x // scale)
            row.append(FG if GLYPH[gy][gx] == "W" else BG)
        px.append(row)
    for y in range(size):
        for x in range(size):
            if not m[y][x]:
                px[y][x] = (0, 0, 0, 0)
    return px


def png(size, px):
    raw = b""
    for row in px:
        raw += b"\x00" + b"".join(bytes(p) for p in row)

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )


out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "extension", "icons")
os.makedirs(out, exist_ok=True)
for s in (16, 48, 128):
    with open(os.path.join(out, "icon%d.png" % s), "wb") as f:
        f.write(png(s, render(s)))
    print("icon%d.png OK" % s)
