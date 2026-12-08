#!/bin/bash
{
echo "=== wrapper 被拉起 $(date '+%H:%M:%S') uid=$(id -u)"
echo "argv: $*"
echo "PATH: $PATH"
echo "python3 路径: $(command -v python3 || echo 找不到)"
} >> /tmp/lanchat_wrapper.log 2>&1
curl -s -m 1 "http://127.0.0.1:9911/diag?d=WRAPPER%20%E8%A2%AB%E6%8B%89%E8%B5%B7%20$(date '+%H:%M:%S')%20PATH=$PATH" > /dev/null 2>&1
exec /usr/bin/python3 -u "$(dirname "$0")/lc_engine.py"
