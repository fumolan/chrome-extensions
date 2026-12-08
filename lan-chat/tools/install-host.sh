#!/usr/bin/env bash
# 局域网畅聊 · 网络引擎注册脚本（每台电脑只需跑一次）
# 用法：双击 install-host.command（macOS），或：
#   bash install-host.sh [chrome-extension://<扩展ID>/]
set -e
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
ENGINE="$ROOT/engine/lc_engine.py"
EXT_DIR="$ROOT/extension"
HOST_NAME="com.lanchat.host"
chmod +x "$ENGINE" 2>/dev/null || true

# 新版 Chrome（≥150）不再直接 exec 脚本类型的原生宿主（会报 Native host has exited.），
# 所以优先把 launcher.c 编译成二进制启动器；编译失败则退回脚本路径
HOST_PATH="$ENGINE"
LAUNCHER="$ROOT/engine/lc_host_launcher"
if command -v clang >/dev/null 2>&1; then
  if clang -O2 -DEnginePy="\"$ENGINE\"" -o "$LAUNCHER" "$ROOT/engine/launcher.c" 2>/dev/null; then
    HOST_PATH="$LAUNCHER"
  fi
fi

ORIGINS=()
if [ -d "$EXT_DIR" ]; then
  # 未打包扩展的 ID = 扩展目录绝对路径的 SHA256 前 32 位（0-f 映射为 a-p）
  EXT_ID=$(python3 - "$EXT_DIR" <<'PY'
import hashlib, sys
h = hashlib.sha256(sys.argv[1].encode()).hexdigest()
print("".join(chr(ord("a") + int(c, 16)) for c in h[:32]))
PY
)
  ORIGINS+=("chrome-extension://$EXT_ID/")
fi
for a in "$@"; do
  case "$a" in
    chrome-extension://*) ORIGINS+=("$a") ;;
  esac
done
if [ ${#ORIGINS[@]} -eq 0 ]; then
  echo "错误：未找到 extension 目录，且未提供扩展 ID 参数"
  exit 1
fi

ORIGINS_JSON=$(python3 - "${ORIGINS[@]}" <<'PY'
import json, sys
out = []
for a in sys.argv[1:]:
    out.append(a if a.endswith("/") else a + "/")
print(json.dumps(out))
PY
)

MANIFEST=$(mktemp /tmp/lanchat.XXXXXX.json)
cat > "$MANIFEST" <<EOF
{
  "name": "$HOST_NAME",
  "description": "LAN Chat network engine",
  "path": "$HOST_PATH",
  "type": "stdio",
  "allowed_origins": $ORIGINS_JSON
}
EOF

DIRS=(
  "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
  "$HOME/Library/Application Support/Chromium/NativeMessagingHosts"
  "$HOME/Library/Application Support/Microsoft Edge/NativeMessagingHosts"
  "$HOME/.config/google-chrome/NativeMessagingHosts"
  "$HOME/.config/chromium/NativeMessagingHosts"
  "$HOME/.config/microsoft-edge/NativeMessagingHosts"
)
for d in "${DIRS[@]}"; do
  mkdir -p "$d"
  cp "$MANIFEST" "$d/$HOST_NAME.json"
done
rm -f "$MANIFEST"

echo ""
echo "网络引擎注册完成（Chrome Native Messaging）"
for o in "${ORIGINS[@]}"; do echo "  授权扩展: $o"; done
echo "  引擎路径: $ENGINE"
echo ""
echo "请完全退出并重启 Chrome/Edge。两台电脑都装好后，设备会自动互相发现。"
echo ""
read -r -p "按回车关闭窗口…" _ || true
