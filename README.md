# DSH Root Bridge

**给 DSH Go 里的智能体一个靠得住的真 root 入口：命令排队执行，改坏能回滚，重活自动加速。**

[English](README_EN.md) · [更新日志](CHANGELOG.md) · [开发与测试](DEVELOPMENT.md)

[![English README](https://img.shields.io/badge/English-README-7c5cfc?style=flat-square)](README_EN.md)
[![Version](https://img.shields.io/github/v/release/KunLunZhu/DSH-Root-Bridge?style=flat-square&color=7c5cfc)](https://github.com/KunLunZhu/DSH-Root-Bridge/releases)
[![Downloads](https://img.shields.io/github/downloads/KunLunZhu/DSH-Root-Bridge/total?style=flat-square&color=2bb8e6)](https://github.com/KunLunZhu/DSH-Root-Bridge/releases)
[![Platform](https://img.shields.io/badge/platform-KernelSU%20%2F%20SukiSU-6d5dfc?style=flat-square)](#安装)

作者：渣男 · 当前版本：v3.19.0

> **v3.19.0 更新：** 修好 DSH Go 用普通 proot 启动时一直显示“通道不可用”的问题。以前模块只认另一种启动方式（tawcroot/Direct）留下的 `dev-view` 目录，普通 proot 没有这个目录，后台就一直找不到 DSH Go。现在两种启动方式都能认，root 通道统一放在 Ubuntu 的 `/root/.dsh-root.v3`；老版本升级会自动搬旧通道。默认设置没改，刷入重启即可。

## 🎯 30 秒看懂

| 你担心的事 | 模块怎么解决 |
| --- | --- |
| 智能体拿了 root 乱来 | **单队列串行 + 受限 root**：一次只跑一个任务；受限 root 只留装包需要的能力，还封掉 ptrace、bpf、io_uring 这些高风险操作 |
| 改坏系统文件回不来 | **事务级回滚**：写前备份，核对权限、属主和安全标签，按事务号撤回；只读分区还能先暂存，开机出问题自动停用 |
| 装包、编译、跑测试太慢 | **自动挑快车道**：重命令自动走 chroot，普通命令继续留在 proot；加速不可用时自动退回 |
| 出问题不知道它干了什么 | **审计 + 异常日志 + WebUI**：任务摘要、错误输出、运行状态都能查、能搜、能复制 |
| 换了 DSH Go 启动方式就失效 | **两种模式都认**：tawcroot/Direct 和普通 proot 都能找到 DSH Go，root 通道统一在 Ubuntu 的 `/root/.dsh-root.v3` |

> **一句话：** 它像给智能体配了一个会排队、会留后路、会自己挑路的 **root 值班员**。

### 📊 能力雷达

![DSH Root Bridge 能力雷达：权限边界、改坏可回滚、自动加速、任务秩序、审计可查、DSH 集成](https://cdn.jsdelivr.net/gh/KunLunZhu/DSH-Root-Bridge@main/.github/assets/advantage-radar-zh.png)

> 按功能维度做的定性示意，不是性能跑分。

### 📏 关键数字

| 项目 | 数字 |
| --- | --- |
| 后台执行器 | **1 个**，单队列串行 |
| 自动加速命令 | **47 类** |
| 空闲 60 秒 | 约 **0.08%** 单核（作者测试机） |
| 文件回滚 | **事务级**，带内容哈希核对 |
| 运行模式 | **tawcroot/Direct + 普通 proot** |
| 本地回归 | **25 组**全过 |

## 💪 为什么值得装

| 优势 | 具体做到什么 |
| --- | --- |
| 🛡️ **真 root，权限还收着** | 看系统、装 APK、改系统文件不用绕弯；受限 root 只保留装包需要的能力，并封掉 ptrace、bpf、io_uring 等高风险操作；chroot 由模块自带的受信任 helper 先 chroot 再降权，降权前不执行 rootfs 里的 `setpriv` / `env`；任务结束后自动恢复文件归属和安全上下文。 |
| 🚦 **排队、限时、能取消** | 只有一个后台执行器，root、文件事务和加速任务串行排队，不会一边改一边抢；超时会清理整个进程组，正在跑的任务能在 WebUI 里取消；手机重启后没执行的标「未执行」、跑一半的标「状态未知」，不会偷偷重跑。 |
| 🧯 **改文件有退路** | `dsh-apply` 改前先备份，写入前核对权限、属主和安全标签，替换后再验一遍；不满意按事务号回滚。只读分区可以先暂存，重启后才生效；如果开不了机，下次自动停用整批改动。后台被杀后重启会按内容哈希对账，正在跑事务时 WebUI 会挡住重启后台。 |
| ⚡ **重活自动加速** | 装包、编译、跑测试自动走 chroot 快车道；普通命令、交互终端、管道输入继续留在 proot。两边共用同一套 Ubuntu 目录，加速不可用时自动退回 proot；App 进程晚于 worker 启动也会补齐附加组，chroot 里能正常访问 `/sdcard`。 |
| 🔍 **出错看得见，事后查得到** | 命令错误输出会正常显示，也会进异常日志；每次 root、加速、文件事务任务都会留下审计摘要；日志能筛选、搜索、复制，还能选开防篡改链；链校验会检查缺链记录、锚点丢失和开头被截断。 |
| 🌙 **后台安静，还会自己恢复** | 没任务时用事件唤醒，不空转轮询；作者测试机上空闲 60 秒只消耗约 5 个 CPU tick（单核约 0.08%）。状态目录丢了会重建，队列子目录缺了会自动补齐，日志和备份都有保留上限。 |
| 🧭 **换环境也找得到路** | 自动探测只认受信任的 DSH Go 包名，别的应用仿造目录不会被当成 DSH Go；应用目录、Ubuntu rootfs、busybox 都能自动找，也能在 `config/` 里手动指定。DSH Go 用 tawcroot 还是普通 proot 启动都能认，root 通道固定放在 Ubuntu 的 `/root/.dsh-root.v3`；提示词会装进所有 profile，新建的也会自动补上。 |
| 🖥️ **网页控制台，说人话** | 状态、设置、日志、维护、关于五个页面；每个状态和设置旁边都有小问号说明。可以测试 root 通道、重启后台、复制诊断、撤销暂存、回滚改动。 |
| 📴 **本机运行，不偷偷联网** | 模块脚本不联网，也不会自己升级；更新只在页面里提示，由你在 SukiSU 确认。 |

## 安装

1. 在 [Releases](https://github.com/KunLunZhu/DSH-Root-Bridge/releases/latest) 下载 `DSH-Root-Bridge-v3.19.0.zip`
2. 在 KernelSU / SukiSU 里刷入
3. 重启手机
4. 启动或重启 DSH Go
5. 在 SukiSU 的模块列表里点 **DSH Root Bridge → WebUI → 测试 Root 通道**，看到 `uid=0(root)` 就说明正常

**使用条件**

- 手机已经用 KernelSU / SukiSU 获取 root，并带有 busybox
- 已安装 DSH Go，且至少初始化了一个 profile；如果刷模块时还没初始化，等 DSH Go 启动后再重启一次
- 模块会自动探测受信任 DSH Go 包的应用目录、rootfs 和 busybox。改过包名的版本、有多个 DSH Go 目录或自定义路径时，用 `config/app-package`、`config/app-data-dir`、`config/rootfs-dir`、`config/busybox` 指定

> 刷入/升级模块 zip 后仍需重启手机；重启手机后通常不用再单独重启 DSH Go 引擎：worker 会把提示词插件写进所有 profile，DSH 的热加载会接上。如果新对话里还没有 root 提示词，再重启一次 DSH Go 引擎即可。DSH Go 用 tawcroot/Direct 还是普通 proot 启动都可以。

## 💬 平时怎么用

不用背命令，直接跟 DSH 里的智能体说：

| 场景 | 你直接说 |
| --- | --- |
| 查系统和模块 | “帮我用 root 看看手机里有哪些模块” |
| 安装 APK | “把这个 APK 装上” |
| 改系统文件 | “帮我改一下这个系统文件，改之前留个备份，能回滚” |
| 换系统分区的 hosts | “我手机的系统分区想换一个 hosts，先暂存，重启后生效” |
| 装依赖、编译、跑测试 | “帮我装依赖 / 编译项目 / 跑测试” |

智能体会自动调用 `dsh-root`、`dsh-apply` 或 `dsh-run`。想自己敲也可以：

```sh
dsh-root 'id'                    # 执行一条 Android 命令
dsh-apply replace /data/... --from ./new.conf
dsh-apply rollback TXID
dsh-run 'npm ci'                 # 自动选 proot 或 chroot
dsh-chroot 'make -j8'            # 手动走 chroot
```

- `dsh-apply` 只处理单个文件；`stage` 只能暂存只读分区上已有的文件，不能新增文件
- 需要装 APK 时，可以先把 APK 放到 `/data/local/tmp/`，再让智能体执行 `pm install -r`
- 加速觉得不合适时，可以用 `dsh-run --proot -- '命令'` 强制走 proot
- `dsh-run --root -- '命令'` 会在受限 root 的 chroot 里执行；root 探活不可用时直接报错，不会留在 proot 的假 root；`--proot` 和 `--root` 不能同时使用

## 🚫 它不做什么

- **不帮你获取 root**：手机必须已经装了 KernelSU / SukiSU。
- **不是救砖工具**：改到系统起不来时仍然需要 recovery / 救砖方案；启动保护只覆盖模块还能正常跑起来的情况。
- **不是完整沙箱**：DSH Go 的 Ubuntu 环境默认仍是 proot；chroot 是按需加速通道，不是安全隔离盒。受信任 helper 只保证降权前不执行 rootfs 程序，不代表能对抗恶意 rootfs。
- **不替你做决定**：哪些命令该跑、哪些文件该改，需要你自己或智能体判断。
- 主要在 KernelSU / SukiSU 上验证；其他 root 管理器可以自动找 busybox，但完整行为还没全部验证。

## 🩺 遇到问题

| 遇到的情况 | 怎么办 |
| --- | --- |
| 通道没就绪 / 测试失败 | 在 WebUI 点「重启后台」；还不行就重启手机 |
| 加速显示不可用 | 看状态条下面的原因或 `/data/adb/dsh-ksu-bridge/chroot-probe.log`；重命令会自动留在 proot，`dsh-root` 仍然可用 |
| 新对话里没有 root 提示词 | 先确认 `profiles/*/cordis.patch.yml` 已指向 `index-v2.js`；还不行就重启一次 DSH Go 引擎 |
| 检查更新看不到新版本 | 在 SukiSU 里下拉刷新模块列表；刚发布时可能有缓存，可清 SukiSU 的缓存（不是数据） |
| Overlay 没生效 | 确认重启过手机；如果触发过启动保护，整批暂存会被停用，需要重新 `stage` |
| 改坏了想回滚 | 在 WebUI 的「维护」页找改动记录，或者用 `dsh-apply rollback TXID` |
| 想查以前跑过什么 | 打开 WebUI 的「日志 → 审计日志」；任务记录被清掉后，审计摘要还在 |

## 🧹 卸载

在 KernelSU / SukiSU 里卸载模块并重启。卸载会停掉后台进程、移除 root 客户端和提示词插件、清掉 app 私有队列目录，并恢复被加速覆盖过的 `npm` / `pnpm` / `apt` 等命令入口；事务备份和审计日志会留在 `/data/adb/dsh-ksu-bridge/` 下，方便排查或恢复。

> 如果觉得好用，欢迎给项目点个 Star；也可以在 WebUI 的「关于」页扫码支持作者。纯自愿，不打赏也照样用。

---

## 专业内容（给开发者和爱折腾的人）

### 工作方式

- `service.sh` 拉起一个 supervisor（用 `supervisor.lock` 保证唯一），里面的 `watchdog.sh` 再用 `worker.lock` 守住**唯一一个** `dsh-rootd.sh`；任务按 root、文件事务、chroot 的顺序从队列里取，一次只执行一个。
- 队列在 DSH Go 应用私有目录的 Ubuntu rootfs 里（宿主 `files/runtime/rootfs/root/.dsh-root.v3`，Ubuntu 环境内是 `/root/.dsh-root.v3`）；`queue/` 和 `queue-chroot/` 只表示优先级，worker 用 `inotifyd` + FIFO 事件唤醒，空闲时不做高频轮询。
- 文件事务由 `bin/dsh-txn` 执行：先备份原文件并记录哈希、权限、属主、SELinux 上下文和 xattr，写临时文件后再原子替换；回滚前会确认目标还是本次事务写入的内容，别人改过就拒绝覆盖。worker 启动会把停在 `prepared` 的事务按目标哈希对账（已写入就补记已提交、未写入就记未执行、其他情况保留备份并记冲突），WebUI 在事务运行时会阻止重启后台。
- 只读分区走 Overlay 暂存：`dsh-apply stage` 把文件放进状态目录的 `overlay/files/` 并写入 `manifest`；`post-fs-data.sh` 开机挂载前先写 `pending`，`boot-confirm.sh` 等待 `sys.boot_completed=1`，超过 600 秒没确认或中途重启，下次会自动停用整批。
- chroot 任务由 `chroot-run.sh` 在私有 mount namespace 里执行，再由模块自带的 `bin/dsh-chroot-helper` 进入 rootfs 并降权：app 模式降为 App UID 并保留附加组，能拿到 App 的 SELinux 域时切到 App 域（切不了会自动退回，退出后仍补文件上下文）；root 模式只保留 chown/dac_override/fowner/fsetid/setgid/setuid 等装包需要的能力，用 seccomp 禁止 ptrace、userfaultfd、bpf、perf_event_open、keyctl、io_uring、open_by_handle_at、unshare、setns 等操作，不挂宿主 `/proc`、`/sys`、`/sdcard`；root 模式退出后恢复文件属主和 SELinux 上下文。降权前不再执行 rootfs 里的 setpriv/env/readlink。
- 自动加速策略只有一张表：`client/accel-policy`。shim、`dsh-run`、安装器都读它；不在表里或交互式、带管道输入的命令留在 proot。

### 路径、配置与环境变量

模块会在状态目录里维护三个稳定别名，WebUI 和脚本都通过它们找路径：

```text
/data/adb/dsh-ksu-bridge/channel  -> 当前 DSH Go 的 .dsh-root.v3 队列目录
/data/adb/dsh-ksu-bridge/rootfs   -> 当前 Ubuntu rootfs
/data/adb/dsh-ksu-bridge/busybox  -> 当前 busybox
```

路径探测顺序：

- DSH Go 应用目录：`DSH_ROOT_APP_DATA` > `config/app-data-dir` > `config/app-package` > 自动扫描 `/data/user/0/*/files/runtime`（只认受信任包名；要求 `rootfs` 和 `rootfs/root` 存在；tawcroot/Direct 模式有 `dev-view`，经典 proot 模式没有，两种都支持；只有一个受信任候选才会自动采用；其他应用的目录会被忽略）
- dev-view：`DSH_ROOT_APPDIR` > `config/dev-view-dir` > 应用目录推导；这是旧版通道位置，只在升级时用来迁移旧通道
- 通道：固定在 `$ROOTFS/root/.dsh-root.v3`，Ubuntu 环境里是 `/root/.dsh-root.v3`；升级时如果旧 dev-view 通道还在而新通道还没有，worker 会自动搬过去
- rootfs：`DSH_ROOT_ROOTFS` > `config/rootfs-dir` > 应用目录推导
- busybox：`DSH_ROOT_BUSYBOX` > `config/busybox` > 常见 root 管理器路径 > `command -v busybox`

常用配置都在 `/data/adb/dsh-ksu-bridge/config/`：

| 文件 | 作用 |
| --- | --- |
| `app-package` / `app-data-dir` / `rootfs-dir` | 手动指定 DSH Go 包名或路径（改过包名的版本用）；旧的 `dev-view-dir` 只在迁移旧通道时参考 |
| `busybox` | 手动指定 busybox 路径 |
| `accel` | `0` 关闭自动加速，缺省或 `1` 开启 |
| `txn-keep` / `done-keep` / `done-max-mb` | 事务备份条数、任务记录条数和占用上限 |
| `audit-max-kb` / `audit-rotations` / `audit-full-cmd` / `audit-chain` | 审计日志大小、轮转、完整命令和防篡改链 |
| `worker-log-kb` / `error-log` | worker 日志上限、异常日志开关 |
| `file-limit-kb` | root / chroot 任务单文件写入上限（KiB），默认 524288（512 MiB），范围 1024-16777216 |
| `chroot-timeout` | WebUI 的 chroot 超时（秒，1-86400），默认 3600；worker 会镜像到通道目录的同名文件 |
| `chroot-root-allow` | 可选的 root-chroot 命令前缀白名单；启用后单条脚本最长 4096 字节，且 root 任务不加载提交的环境变量 |

环境变量：`DSH_ROOT_TIMEOUT`（root 命令单次超时覆盖，默认取 WebUI 设置的 300 秒，排队不算）、`DSH_CHROOT_TIMEOUT`（chroot 单次超时覆盖，默认取 WebUI 设置的 3600 秒）、`DSH_JOB_DETACH=1`（后台提交）、`DSH_ACCEL_DISABLE=1`（单次留在 proot）、`DSH_ROOT_STATEDIR`、`DSH_ROOT_CHANNEL_NAME`、以及下面几个路径覆盖变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DSH_ROOT_APP_DATA` | 自动探测 | DSH Go 应用数据目录 |
| `DSH_ROOT_APPDIR` | 自动探测 | 旧版 DSH Go 的 `dev-view` 目录（仅迁移旧通道，可省略） |
| `DSH_ROOT_ROOTFS` | 自动探测 | Ubuntu rootfs 目录 |
| `DSH_ROOT_BUSYBOX` | 自动探测 | busybox 路径 |
| `DSH_ROOT_MAX_OUTPUT_BYTES` | `8388608` | 每个输出流上限（8 MiB） |
| `DSH_ROOT_SCRIPT_MAX_BYTES` | `1048576` | root/chroot 脚本上限（1 MiB） |
| `DSH_ROOT_PAYLOAD_MAX_BYTES` | `134217728` | 文件事务 payload 上限（128 MiB） |
| `DSH_ROOT_FILE_LIMIT_KB` | `524288` | root/chroot 任务单文件写入上限（KiB）；`config/file-limit-kb` 优先 |

### 命令与退出码

| 命令 | 用途 |
| --- | --- |
| `dsh-root [--detach] '命令'` | 执行 Android root 命令；`--status JOB` 查任务结果 |
| `dsh-apply [--detach] replace/delete/stage/unstage/rollback` | 改文件、暂存只读分区、回滚事务 |
| `dsh-run '命令'` | 自动在 proot / chroot 之间选路；`--root` 强制走受限 root 的 chroot，不能和 `--proot` 同用 |
| `dsh-chroot [--root] [--detach] '命令'` | 手动走 chroot；默认 App UID，`--root` 用受限 root |

长任务（下载、装包、编译）可以在 `dsh-root` / `dsh-chroot` / `dsh-apply` 前加 `--detach`，或设置 `DSH_JOB_DETACH=1`：提交后立即输出 `job=<id>` 并返回 0，之后用 `dsh-root --status <id>` 查询。worker 仍然一次只跑一个任务，长任务运行期间其他任务会排队；超时仍按对应超时设置执行。

| 退出码 | 含义 |
| --- | --- |
| `0` | 成功；`--detach` 时表示任务已提交 |
| 其他 | 命令自己的返回码 |
| `124` | 超时，进程组已清理 |
| `125` | 输出超过上限、worker 重启时任务正在跑（状态未知），或客户端等待超时（可用 job 号继续查） |
| `126` | 模块没就绪，或 worker 重启时任务还在排队（没执行） |
| `143` | 被 WebUI 取消，进程组已清理 |

### 提示词注入

提示词插件只有一份，提示词正文放在旁边的 `prompt.txt`：

```text
/root/.dsh/root-bridge-prompt/index-v2.js
/root/.dsh/root-bridge-prompt/prompt.txt
```

插件每次组装系统提示词时读取 `prompt.txt`，所以改提示词不用重启引擎。worker 会在所有找到的 `root/.dsh/profiles/*/cordis.patch.yml` 里加入同一个插件引用（每个 profile 只加一次；旧版 `index.js` 引用会原地换成 `index-v2.js`，DSH 热加载会接管），备份放在 `/data/adb/dsh-ksu-bridge/backups/`。DSH Go 新建 profile 时配置文件默认只有一行 `[]`，worker 会先去掉这行再写提示词，避免把 YAML 写坏；旧版本写坏的配置也会在启动或维护时自动修好。新建 profile 或 profile 配置变化会触发完整维护补齐；卸载时只删除模块自己的提示词那两行，保留 profile 里的其他配置，如果文件只剩注释会补回 `[]`。一个对话只加载当前 profile，不会把多个 profile 的提示词叠在一起。

### 安全边界

- 这个模块的前提是 **DSH Go 这个应用里的代码可以提交 root 任务**；这是设计前提，不是沙箱边界。
- `chroot` 的受限 root 能减少装包脚本拿到的能力：降权前只执行模块自带的受信任 helper，不再执行 rootfs 里的 `setpriv`/`env`/`readlink`；它仍以 UID 0 运行，rootfs 里的 bash 在降权后执行。不要把它当成对抗恶意 rootfs 内容或恶意内核的强隔离。
- 输入校验、rootfs 受管文件自检、可选审计哈希链和可选 `chroot-root-allow` 白名单用于防误操作、增加留痕和减少攻击面，不是沙箱。白名单是 shell 前缀检查，不是完整命令审计；白名单启用时 root 模式 chroot 不加载提交的环境变量（只保留最小 PATH/HOME 和 `DEBIAN_FRONTEND=noninteractive`），避免 env 成为绕过脚本检查的入口。
- 审计日志默认只存命令哈希和脱敏摘要，不读环境变量、stdin 和文件内容；完整命令需要手动开启。防篡改链能发现改日志、删中间记录、缺链字段、锚点丢失、链开头被截断和轮转异常；开启前的历史未链记录按启用时间放行，关闭再开启会新起链段。拿到 root 的人也能改链状态，所以它不是对外审计证据。
- 模块脚本不联网；WebUI 的「检查更新」只在你点击时才请求 GitHub API，更新由你在 SukiSU 里确认，不会自动安装。

### 测试与开发

- 本地 Node 测试用 `sh tests/run-all.sh` 一次跑完，覆盖持久 WebUI shell、日志渲染、审计/哈希链、加速策略、队列、事务对账和删除竞态、卸载归属、chroot 安全边界、晚起 App 附加组和 App 上下文匹配、Chroot 大文件量收尾和失败重试、启动保护、伪硬链接缓存、worker 单元和恢复校验、路径兼容、提示词热加载和版本一致性等。
- 发布打包用 `python3 scripts/package-release.py`（默认要求工作树干净），按 Git 跟踪的文件生成清单、固定权限并输出文件数和 `.sha256`。
- 真机脚本 `tests/device-live-check.sh` 覆盖 30 多项端到端检查：单 worker、超时、取消、stdout/stderr、chroot/proot、附加组和 `/sdcard`、`dsh-run --root`、ptrace 边界、输入限制、审计链、白名单、文件事务对账、路径别名、通道自愈、安全自检、cgroup 和重启恢复。
- 发布包附带 `DEVELOPMENT.md` 和 `tests/`，方便自行复验。
- 更完整的约束、真机验收清单、发布步骤和安全模型见 [DEVELOPMENT.md](DEVELOPMENT.md)。
