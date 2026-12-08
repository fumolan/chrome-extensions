#include <stdio.h>
#include <unistd.h>
int main(int argc, char** argv) {
  FILE* f = fopen("/tmp/lanchat_bin_trace.log", "a");
  if (f) { fprintf(f, "binary spawned pid=%d\n", getpid()); fclose(f); }
  execl("/usr/bin/python3", "python3", "-u",
        "/Users/llb/Documents/deepseek-harness/default-workspace/lan-chat/engine/lc_engine.py", (char*)NULL);
  return 127;
}
/* 局域网畅聊 · macOS 原生宿主启动器
 * 新版 Chrome 不再直接 exec「脚本文件」类型的原生宿主（表现为 Native host has exited.），
 * 因此安装脚本会把本文件编译成二进制启动器，由它 exec 真正的 python 引擎。 */
#include <stdio.h>
#include <unistd.h>

#ifndef EnginePy
#define EnginePy "/usr/bin/python3"
#endif

int main(void) {
  FILE* f = fopen("/tmp/lanchat_launcher_trace.log", "a");
  if (f) {
    fprintf(f, "launcher spawned pid=%d\n", getpid());
    fclose(f);
  }
  execl(EnginePy, "python3", "-u", EnginePy, (char*)NULL);
  return 127;
}
