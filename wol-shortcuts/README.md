# 局域网唤醒快捷指令（Wake-on-LAN for Shortcuts）

用 Apple 快捷指令（iOS / macOS 通用）一键唤醒家庭电脑（10.168.1.187）。

浏览器和快捷指令都没有 UDP 套接字权限，发不了 WoL 魔数广播包，所以采用
「快捷指令 → Mac 上的 HTTP 辅助服务 → UDP 广播」的架构：

```
iPhone / Mac 快捷指令
    │  HTTP（局域网内）
    ▼
Mac: wol_server.py（端口 8900，LaunchAgent 常驻）
    │  UDP 广播 6×FF + MAC×16（102 字节，端口 9/7/0）
    ▼
电脑网卡（需 BIOS 开启 Wake on LAN）→ 开机
```

## 文件说明

| 文件 | 用途 |
|---|---|
| `唤醒178-signed.shortcut` | **签名好的快捷指令**，iPhone / Mac 直接导入使用 |
| `gen_shortcut.py` | 快捷指令生成器（改设备参数后重新生成） |
| `wol_server.py` | 单文件辅助服务（纯 Python 标准库，零依赖，只监听本机局域网） |

## 一、Mac 端：安装辅助服务（一次性）

```bash
mkdir -p ~/wol-server && cp wol_server.py ~/wol-server/
```

写入 LaunchAgent（`~/Library/LaunchAgents/com.fumolan.wol-server.plist`）实现开机自启 + 崩溃自动拉起：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.fumolan.wol-server</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/python3</string>
    <string>/Users/llb/wol-server/wol_server.py</string>
    <string>8900</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/Users/llb/wol-server/server.log</string>
  <key>StandardErrorPath</key><string>/Users/llb/wol-server/server.log</string>
</dict>
</plist>
```

```bash
launchctl load -w ~/Library/LaunchAgents/com.fumolan.wol-server.plist
curl "http://127.0.0.1:8900/api/info"   # 验证：应返回本机 IP 与广播地址
```

不想常驻也可以临时手动运行：`python3 wol_server.py 8900`

> 注意：Mac 睡眠时服务不可达。建议在「系统设置 → 电池/节能」里开启
> 「唤醒以供网络访问」，或使用时先把 Mac 点亮。

## 二、iPhone / Mac：导入快捷指令

**方式 A（推荐，家里直接下）**：手机浏览器打开

```
http://10.168.1.233:8900/shortcut
```

辅助服务会把签名快捷指令直接推给手机下载（文件与目录下 `唤醒178-signed.shortcut` 一致）。

**方式 B**：从本仓库下载 `唤醒178-signed.shortcut`（AirDrop / iCloud 云盘传到手机也行）。

然后：

1. 在「文件」App 里点开 `.shortcut` 文件 → 系统弹出导入预览 → 点「添加快捷指令」
2. 第一次运行会请求「发送通知」权限，允许即可
3. 点一下快捷指令：发出魔数包后自动轮询，电脑上线时通知「电脑状态：up ✓」

Mac 上同样导入即可（双击 signed 文件）。

## 快捷指令做了什么

1. `POST /api/wake` —— 发送魔数包（6 字节 FF + MAC×16，广播到 10.168.1.255 和 255.255.255.255 的 9/7/0 端口）
2. 循环 5 次 `GET /api/wait_online?timeout=15` —— 服务端长轮询，电脑一上线立即返回 `up`
3. 取最后一次结果发系统通知：「电脑状态：up ✓ / down ✗」

## 换设备 / 换 IP

编辑 `gen_shortcut.py` 顶部配置（HELPER / PC_MAC / PC_IP / BC_ADDR），然后：

```bash
python3 gen_shortcut.py
shortcuts sign -m anyone -i 唤醒178.shortcut -o 唤醒178-signed.shortcut
```

重新导入即可。辅助服务的接口（也可用任何 HTTP 客户端调用）：

| 接口 | 说明 |
|---|---|
| `GET /api/info` | 服务信息（本机 IP、广播地址、端口） |
| `POST /api/wake` | `{"mac":"...","bc":"..."}` 发魔数包 |
| `GET /api/ping?ip=...` | 单次检测，返回 `up` / `down` 纯文本 |
| `GET /api/wait_online?ip=...&timeout=15` | 长轮询直到上线或超时，返回 `up` / `down` |
| `POST /api/ping` | `{"ip":"..."}` 返回 JSON（浏览器工具箱扩展使用） |

## 唤醒不了的排查清单

1. **BIOS/UEFI** 未开 Wake on LAN（华硕：高级→高级电源管理→由 PCI-E 设备唤醒）
2. **Windows**：设备管理器 → 网卡属性 → 电源管理 → 勾选「允许此设备唤醒计算机」+「只允许幻数据包唤醒」；快速启动有时会锁死网卡状态，可尝试关闭
3. **关机后网卡没电**：部分主板需关闭 ErP（深度节能）
4. **无线唤醒**：需网卡支持「幻数据包唤醒」，且休眠时网卡保持供电
5. **手机热点 / 路由器 AP 隔离**：广播包被隔离，必须在同一局域网且未开隔离
6. **IP 会变**：在路由器里给电脑和 Mac 做 DHCP 静态绑定

## 隐私

全部通信只在局域网内：手机 → Mac → 被唤醒设备，不经过任何公网服务器；
辅助服务不采集任何数据，设备参数只存在快捷指令本体内。
