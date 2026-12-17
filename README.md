# DSH Root Bridge v3.3

作者：渣男

SukiSU/KernelSU 模块。把 root 能力以“单通道、可验证、可回滚”的方式提供给
DSH Go 的 proot 环境。

## v3.3 改动

- 系统提示词规则调整为包含本机使用约定（见下文“注入的提示词内容”）；
- 提示词插件与 profile 补丁的内部标记从 `v3.2` 升到 `v3.3`，从 v3.2
  覆盖安装时 worker 会自动替换为新插件；
- 卸载脚本兼容清理 `v3.2` 与 `v3.3` 两种补丁标记；
- `module.prop` 版本升为 v3.3（versionCode 30030）。

> **注意：本版提示词包含“禁用 `mcp__phone__android_shell`”的规则。**
> 如果使用环境不需要这条规则，请先修改 `share/root-bridge-prompt.js` 再刷入。

## 基本原则

- 同一时刻只执行一条 root 任务（单 worker、FIFO）。
- 任务从提交时开始计算超时；超时会杀掉整个进程组。
- 任务只执行一次。worker 崩溃或重启时，运行中的任务标记为
  `interrupted`，排队任务标记为 `abandoned`，不会自动重跑。
- 命令输出上限 8 MiB；普通任务单文件写入上限 256 MiB。
- 系统文件修改走 `dsh-apply`，不直接依赖 shell 重定向。

## 安装

在 SukiSU 中安装模块 zip，重启。worker 会自动把客户端安装到
DSH 运行时的 `/usr/local/bin` 和 `/usr/local/lib/dshroot`。

### 系统提示词层注入 root 规则

worker 会维护一个很小的 DSH 系统提示词插件：

- 插件文件写到 `~/.dsh/root-bridge-prompt/index.js`；
- 在 `~/.dsh/profiles/web/cordis.patch.yml` 追加一条受管的
  `insert` 配置，把插件挂到 `web` profile；
- 插件通过 `ctx.systemPrompt.section()` 注册一条短规则；
- 它位于系统提示词中，长对话压缩后重建系统提示时仍会重新包含；
- 模块升级或运行时重建后，worker 会补写缺失的插件和配置；
- 卸载模块时移除插件、配置条目以及旧的 `~/.agents/AGENTS.md`
  兼容说明。

其他人刷完模块后不需要手动发“你有 root”的提示词。安装或更新后需要
重启一次 DSH Go 引擎（通常重启手机），让 `web` profile 重新加载插件。

### 注入的提示词内容

```text
本机有 DSH Root Bridge（真 root）：Android shell 用 `dsh-root '<命令>'`，改系统文件用 `dsh-apply`；禁用 `mcp__phone__android_shell`。装 APK 先复制到 `/data/local/tmp/` 再 `dsh-root 'pm install -r <apk>'`。`dsh-root 'id'` 应为 uid=0、u:r:ksu:s0；proot 的 id/su 不算。
```

提示词以 `systemPrompt.section({ name: 'dsh-root-bridge', order: 10250 })`
注入，使用前请确认其中的个人规则是否符合你的使用环境。

## 普通命令

```sh
dsh-root 'id; cat /proc/self/attr/current'
printf 'id\nls /data/adb/modules\n' | dsh-root
dsh-root --status JOB_ID
```

默认超时 300 秒，可通过 `DSH_ROOT_TIMEOUT` 调整（1..86400）。
退出码 124 表示服务端超时，125 表示输出超限或任务被中断，
126 表示 worker 重启前任务没有执行。

这是非交互通道，没有 TTY；命令结束时才返回输出。

## 系统文件事务

```sh
dsh-apply replace /data/system/example.conf --from ./new.conf
dsh-apply delete /data/local/tmp/example
dsh-apply rollback TXID
```

`replace` 的流程：保存完整备份和元数据 → 同目录临时文件 → 保留 mode、
uid/gid、SELinux 上下文和 xattr → fsync/sync → 原子 rename → 校验。
失败时恢复备份。备份位于
`/data/adb/dsh-ksu-bridge/transactions/<txid>/`。

默认不接受空内容；确实要写空文件时加 `--allow-empty`。payload 最大 128 MiB。

## 只读分区 staging

`/system`、`/vendor`、`/product` 等只读文件不支持直接 rename，使用：

```sh
dsh-apply stage /system/etc/hosts --from ./hosts.new
# 重启后生效
dsh-apply unstage /system/etc/hosts
```

stage 的文件保存在
`/data/adb/dsh-ksu-bridge/overlay/files<目标路径>`，由
`post-fs-data.sh` 在启动早期 bind mount。源文件继承目标的 mode/owner/
SELinux 上下文。

启动保护：`post-fs-data.sh` 在应用 overlay 前写 `overlay/pending`。
如果本次启动没有到达 `sys.boot_completed=1`，下一次启动会把 manifest
移到 `manifest.disabled.<时间戳>` 并停止应用这批 overlay。重新 stage
即可恢复。

## 限制与注意事项

- `replace` 只适用于可写文件系统；只读分区请使用 `stage`。
- 只读分区上的新增文件、目录级 overlay 仍需要 overlayfs/ metamodule；
  本模块的 stage 面向已经存在的单文件。
- 任务内启动的后台进程会在任务 shell 退出后被当作残留进程清理。
- 机器重启后，尚未确认完成的任务不会自动重跑。
- 系统提示词插件依赖 DSH Go 的 `web` profile 与 Cordis 加载机制；
  DSH Go 若改动 profile 路径或插件结构，需要同步适配。
- 重启 DSH 引擎前已经创建的会话保留原有上下文；重启后新会话使用
  系统提示词规则。
- 修改启动关键文件前保留 recovery/救砖方案；boot guard 只能覆盖
  kernel 和 Android 启动阶段已经运行到本模块的情况。
