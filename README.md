# DSH Root Bridge

**给 DSH GO 用上手机真 root：命令排队执行、权限收着给，改文件前先备份、改坏能回滚；开机有启动保护；装包、编译、跑测试自动加速，还带网页控制台和审计日志。**

[![English README](https://img.shields.io/badge/English-README-7c5cfc?style=flat-square)](README_EN.md)
[![Version](https://img.shields.io/github/v/release/KunLunZhu/DSH-Root-Bridge?style=flat-square&color=7c5cfc)](https://github.com/KunLunZhu/DSH-Root-Bridge/releases)
[![Downloads](https://img.shields.io/github/downloads/KunLunZhu/DSH-Root-Bridge/total?style=flat-square&color=2bb8e6)](https://github.com/KunLunZhu/DSH-Root-Bridge/releases)
[![Platform](https://img.shields.io/badge/platform-KernelSU%20%2F%20SukiSU-6d5dfc?style=flat-square)](#安装)

**🌐 English readers: [Read this page in English](README_EN.md)**

作者：渣男 · 当前版本：v3.14.0

> **v3.14.0 更新：** watchdog 自愈（状态目录丢失会自动重建并拉起后台）；审计日志页新增「校验链」按钮；WebUI 每个页面加用途说明，每个设置写明「作用 / 影响 / 建议」，状态项换成更好懂的叫法；真机测试脚本补上输入限制、白名单、审计链和自检检查。

## 它强在哪

> 用 root，最该图的不是花哨，而是**可靠**和**安全**。

### 先看安心：可靠和安全

| 优势 | 说明 |
| --- | --- |
| 并发 | 🔒 **单 worker 排队**：root、chroot、事务任务一次只跑一个，不并发抢写；root 优先 |
| 权限 | 🧱 **受限 root**：`apt` / `dpkg` 只留装包需要的少量能力；私有挂载，不挂宿主 `/proc`、`/sys`、`/sdcard`；结束恢复属主和 SELinux |
| 兜底 | ⏱️ 真正开始执行才计时；超时先 TERM 再 KILL 整个进程组；重启后没跑的标「未执行」，跑一半的标「状态未知」，绝不自动重跑 |
| 回滚 | 🛡️ 改前备份、替换后校验、失败自动恢复，能按事务号回滚；只读分区可先暂存，启动异常会自动停用 |
| 联网 | 🚫 逻辑全在本机，脚本不联网；更新只提示，由你在 SukiSU 确认 |
| 记录 | 🕵️ 每次 root / chroot / 事务任务都会进审计日志，清理任务记录也能查；默认只存哈希和脱敏摘要，不记环境变量、标准输入和文件内容，完整命令需手动开启 |

### 再看爽点：顺手和快

| 优势 | 说明 |
| --- | --- |
| 真 root | 👑 看系统、装 APK、改系统文件，不用再绕来绕去 |
| 加速 | ⚡ 装包、编译、跑测试自动进 chroot 快车道；普通命令、交互终端留在 proot |
| 控制台 | 🖥️ 网页看状态、日志、改动、事务，能测试 Root 通道、重启后台、复制诊断 |
| 精简 | 🧹 事务备份、任务记录、审计日志、worker 日志都有保留上限和轮转，自动清理；默认值可改 |

## 它能帮你做什么

装了这个模块，DSH 里的助手就可以：

- 直接查看手机里的系统、APK 和模块
- 用 root 安装 APK，或者修改系统文件；改之前自动留备份，改坏了能回滚
- 把只读分区上的文件先暂存，重启后才生效；新系统起不来会自动停用
- 在 Ubuntu 里装包、编译、跑测试时自动挑条快的路，普通命令不受影响
- 所有操作排队按顺序执行，不会同时抢着改文件；还带一个网页控制台，能看状态、日志和改动记录
- 每条 root / chroot / 事务任务都会留下审计摘要，事后能查；默认不记录环境变量、标准输入和文件内容

> **从 v3.8 开始，它不只是多了一条 root 命令，而是给助手配了一个会排队、会留后路、会自己挑路的 root 值班员。**

## 一眼看懂这次升级

| 体验 | 以前 | 现在 v3.14.0 |
| --- | --- | --- |
| 重命令 | 不管多重都在 proot 里绕路 | 装包、构建、测试，含 `python -m pip`，自动进 **Chroot 快车道** |
| 轻命令 / 终端 | 只能自己选路 | 自动留在 proot，交互和输出不憋着 |
| 备份 | 改一次留一份，只增不减 | 默认保留最近 20 条，超出自动清理；可调数量，也能手动清一次 |
| 任务记录 | 跑过的任务一直留在队列里 | 默认保留最近 100 条、最多 200 MB，超出自动清理 |
| 界面 | 像调试面板，字还难懂 | 外星飞船控制台布局：切角面板、立体按钮、深色仪表状态条、设置全是大白话 |
| 权限 | 一条条 root 命令 | 排队、限时、受限 root、文件属主与安全上下文自动恢复 |
| 出问题 | 自己想办法 | 加速不可用时自动留在 proot，不影响 `dsh-root` / `dsh-apply` |
| 事后追溯 | 成功任务清掉后就查不到了 | 审计日志长期保留摘要和哈希，合并轮转旧文件，可按关键词搜索 |
| 正在运行 | 只看到一个数字 | 状态页显示当前任务、类型、模式和已运行时间，也能取消 |
| 启动保护 | 触发过几次不知道 | 状态页显示次数、状态和原因，维护页能看最近 20 份停用清单 |
| 看日志 | 状态、命令和哈希挤成一大段 | 终端样式分行显示，状态 / 命令 / 错误输出一眼分清，次要信息收进「详情」 |
| 后台待机 | 没任务也每 0.1 秒醒一次，一直占 CPU | 没任务就睡着，来任务才醒；空闲 CPU 从约单核 30% 降到接近 0 |
| 浅色配色 | 浅色主题里状态条、导航栏和标题也是深色块 | 都改成贴近背景的浅色玻璃面板，保留切角、状态色和心跳线 |
| 空闲维护 | 每分钟仍起二十多个子进程 | 只在变化时做完整同步，平时只读签名和日志大小，维护开销再降一截 |
| 安全边界 | 输入没有大小限制，审计没有防改链 | job 输入校验和大小上限、可用审计哈希链、rootfs 自检和 chroot root 命令前缀白名单 |
| 看得懂 | 状态、设置和按钮都是术语 | 每页有用途说明，每个设置写明作用、影响和建议，状态项用大白话 |

DSH Go 的 Ubuntu 环境像一间舒服的小屋，平时却碰不到手机真正的系统。这个模块在门口搭了一座桥：助手可以把需要 root 的活交给它，它会排队、限时、留好退路；Ubuntu 里真正费劲的重活，还会被自动送进 chroot 快车道。

## Chroot 自动调度：把快车道留给重活

以前只有 proot 一条路：每条命令的文件操作都像隔着一层“翻译”。现在模块会先判断这条命令值不值得走快车道，再决定用哪条路：

```mermaid
flowchart TD
    A[你让助手跑一条命令] --> B{自动调度器判断}
    B -->|装包 / 编译 / 跑测试 / 批量文件操作| C[Chroot 快车道]
    B -->|普通命令 / 交互终端 / 管道输入| D[Proot 原通道]
    B -->|Android 系统操作| E[dsh-root / dsh-apply]
    C -.->|环境不满足或加速已关闭| D
```

### 三种用法，一张表看懂

| | 纯 proot | 强行全切 chroot | 本模块：自动调度 |
| --- | --- | --- | --- |
| 普通命令、交互终端 | 可以 | 可能不合适 | **留在 proot** |
| 装包、编译、测试 | 慢慢绕路 | 快，但要手动折腾 | **自动送进 chroot** |
| Ubuntu 文件 | 一套 | 可能要多维护一套 | **共用同一个 rootfs** |
| 手动选择 | 不用选 | 得会切、记得切回 | 想不管就不管，想控制也支持 |
| 出错时 | 自己处理 | 可能影响交互 | 启动前不可用就留在 proot |

### 哪些命令会走快车道

| 你正在做什么 | 走哪里 | 为什么 |
| --- | --- | --- |
| `npm / pnpm / pip` 装包 | chroot | 文件、进程和路径操作非常密集 |
| `python -m pip` / `python -m pytest` 等 | chroot | 直接调用也走同一张策略表；普通脚本仍留 proot |
| `make / cmake / ninja / cargo / go` 构建 | chroot | 编译链会反复读写大量文件 |
| `pytest / tox / nox`、批量处理文件 | chroot | 长时间的系统调用密集型工作 |
| `apt / dpkg` 安装软件 | chroot（受限 root） | 需要真 root，同时尽量不碰宿主敏感区域 |
| 普通小命令、交互终端 | proot | 需要即时输出和原有环境 |
| 带管道输入、TTY 或特殊目录的命令 | proot | 稳妥优先，不乱切 |
| 看模块、改系统文件、管 APK | `dsh-root` / `dsh-apply` | Android 侧 root 操作，和 Ubuntu 调度分开 |

### 五个让人放心的优点

1. **不用配置**：用户不需要改命令，模块自动选路。
2. **不乱切**：轻量命令、交互终端、管道输入、特殊目录继续留在 proot。
3. **不搬家**：chroot 和 proot 共用同一个 Ubuntu 目录，两边安装的东西都能看到。
4. **不添乱**：chroot 用私有挂载环境，退出就消失；改动过的文件属主和安全上下文会自动还原。
5. **不硬来**：chroot 不可用或自动加速关闭时自动留在 proot；`dsh-root` / `dsh-apply` 照常工作。

想自己控制也很简单：

```sh
dsh-run 'npm ci'          # 自动选 proot 或 chroot
dsh-run 'apt-get update'  # 包管理器自动用受限 root
dsh-chroot 'make -j8'     # 手动走 chroot（App UID）
dsh-chroot --root 'apt-get install -y hello'  # 手动真 root（受限）
```

快不快取决于命令本身；模块做的是**把适合的重活送进快车道，把需要稳妥的命令留在原路**——聪明地加速，而不是盲目全切。

## 为什么它靠谱

很多人不是不敢用 root，而是怕翻车。这个模块最在意的，就是把这些最容易出事的地方都提前兜住：

| 担心 | 它怎么兜底 |
| --- | --- |
| 并发 | 两条 root 命令一起跑会互相抢写？不会。root 指令和自动 chroot 分两条队，但只有一个后台执行器按顺序干活；root 指令优先跑，始终不并发 |
| 卡死 | 命令卡死、手机发热、留下幽灵进程？排队不消耗执行超时，真正开始执行后才计时；超时先礼后兵，先 TERM 再 KILL 整个进程组 |
| 重启 | 手机重启后任务偷偷重跑，半截操作变两份？没跑的任务标「未执行」，跑到一半的标「状态未知」，绝不自动重跑 |
| 断电 | 改系统文件写到一半失败或断电？先备份原文件；新内容写入临时文件并核对权限、属主、SELinux 标签后，再原子替换；替换后还会再校验，发现问题自动从备份恢复 |
| 反悔 | 改坏了想反悔？替换或删除文件会留下事务记录，可以用事务号（TXID）回滚；最近记录也能在 WebUI 里直接看 |
| 只读 | 改了只读系统分区，开不了机怎么办？只读分区文件走“暂存”，重启后才生效，可以单独撤销；如果 600 秒内没完成启动，下次自动停用整批改动，状态页会显示触发次数和原因 |
| 备份 | 事务备份越攒越多？默认只保留最近 20 条已提交或已回滚的备份，超出自动清理；失败或未完成的备份会保留。保留数量可改，维护页还能手动清一次 |
| 记录 | 跑过的任务记录越攒越多？默认保留最近 100 条、最多 200 MB，超出后从最旧的任务开始清理；最近 5 条和 1 分钟内刚结束的任务会保留 |
| 提示 | 助手不知道手机有 root，反复解释？新对话自动带上一段小提示，告诉助手 `dsh-root` / `dsh-apply` / `dsh-run` 怎么用 |
| 重活 | 重命令在 proot 里太费劲？自动调度把装包、构建、测试送进 chroot 快车道，轻命令仍走 proot |
| 后台 | 不知道后台到底在干嘛？自带网页控制台：状态、测试、重启后台、日志、暂存修改、改动回滚都放在手边 |
| 联网 | 怕模块偷偷联网或自动升级？逻辑全在本机，模块脚本不联网；更新只提示，由你确认 |
| 刷屏 | 怕一条命令刷屏把存储撑爆？命令输出有大小上限（默认每个输出流 8 MiB）；改文件单次最多 128 MiB，超限会停下并报清楚原因 |
| 异常 | 怕异常没人管？可开启异常日志，记录失败、超时、输出超限、重启中断，并能在网页里查看、复制、清空 |
| 追溯 | 想知道以前到底跑过什么？审计日志记录每个 root / chroot / 事务任务的摘要、哈希和结果；清理任务记录后仍能查，支持筛选和复制 |

## 功能清单

- **执行 Android root 命令**：`dsh-root '命令'`，支持超时自动收工。
- **自动调度 Ubuntu 重命令**：`dsh-run` 自动在 proot 和 chroot 之间选路；重活自动走 chroot，普通命令保持原样。
- **手动加速**：`dsh-chroot '命令'` 直接走 chroot，`dsh-chroot --root` 用受限 root。
- **改系统文件留后路**：`dsh-apply` 修改前自动备份，写坏了可以回滚。
- **只读分区也能试**：`/system` 这类分区上的已有文件，可以先暂存，重启后生效；启动异常会自动停用这批改动。
- **事务备份不会无限长胖**：默认保留最近 20 条，自动清理旧事务备份，也能手动立刻清理。
- **任务记录不会无限长胖**：默认保留最近 100 条、最多 200 MB，超出自动清理；维护页可手动清理，被清理的任务不能用 `--status` 查。
- **Python 模块命令也能加速**：直接 `python -m pip install`、`python3 -m pytest` 等会按同一张策略表自动选路；普通 `python script.py`、`-c`、`--help` 继续留在 proot。
- **启动保护看得见**：状态页显示启动保护状态、累计触发次数、最近一次原因和停用文件数；维护页能看最近 20 份停用清单并手动清理；慢启动最终成功时 worker 会补确认，不误判；次数不会因清理丢失。
- **长任务能取消**：状态页显示正在跑的任务，也能二次确认后取消当前任务组；取消会记进审计。
- **后台日志有上限**：`worker.log` 超过设置的 KB 数自动轮转成 `worker.log.1`；默认 1 MB，可在设置里改。
- **后台空闲省电**：没有任务时 worker 不再定时轮询，用系统 `inotifyd` 盯着队列目录，任务一进来就唤醒处理；加速入口在启动、rootfs 变化或模块更新时才重装，空闲时不再反复扫描和重装。
- **空闲维护不重跑**：平时只核对 rootfs 和模块文件的签名，文件没变就不重装客户端、不重写配置、不重新探活；状态页会显示当前唤醒方式、维护间隔和上次维护时间。
- **任务输入有边界**：worker 执行前检查 job 文件不是符号链接、类型正确，脚本、环境变量、元数据和事务 payload 都有大小上限；超限会拒绝并写清楚原因。
- **安全自检**：启动和配置变化时检查客户端脚本、加速 shim 的属主、权限和 SELinux 上下文，异常会显示在状态页。
- **可选审计防篡改链**：设置里可以开启，开启后每条审计记录带序号和哈希链，可用 `dsh-audit verify` 校验；能发现日志被改或删，但拿到 root 的人仍可同时改链状态。
- **可选 root chroot 白名单**：在 `config/chroot-root-allow` 里写允许的命令前缀后，chroot root 模式只执行单行、无 shell 控制符且前缀匹配的命令。
- **特权任务有长期审计**：成功、失败、超时、输出超限、排队过期、worker 重启中断等都会写进 `audit.log`；日志页会合并轮转旧文件，并可在全部审计文件里搜索关键词；默认只存命令哈希和脱敏摘要，不记录环境变量、标准输入和文件内容。
- **后台诊断看得见**：状态页显示唤醒方式、维护间隔、上次维护时间和安全自检结果；复制诊断也会带这些字段。
- **从 WebUI 启动也不会被连带清理**：watchdog 会把自己和 supervisor 移出 SukiSU App 的 cgroup，管理器退后台或被系统清理时后台仍能继续运行。
- **新手也能看懂**：标题旁的小问号点开就是用途和「作用 / 影响 / 建议」说明（不占页面高度）；设置项只留一行短提示；状态项改成更好懂的叫法（如「加速（普通）/ 加速（装包）」）；「帮助与说明」有第一次用先看这里的入口。
- **日志最新在上**：审计日志和异常日志都按从新到旧显示，打开就能看到最新记录；刷新后会回到最上面，停留阅读时不会被自动刷新打断。
- **自带网页控制台**：状态页、设置页、日志页、维护页、关于页，一条条看得明白；界面是外星飞船控制台风格，带切角面板、深色状态条和心跳曲线流光。
- **新对话会自己开窍**：自动告诉助手“这台手机有 root 桥”，不用每次从零解释。
- **本机运行，不偷偷升级**：模块脚本不联网；更新由你在 SukiSU 里确认。

## 它不做什么

- **不帮你获取 root**：手机必须已经装了 KernelSU / SukiSU。
- **不替你做决定**：哪些命令该跑、哪些文件该改，需要你自己或助手判断。
- **不是救砖工具**：改坏到系统起不来时，仍然需要 recovery / 救砖方案；启动保护只能覆盖“模块已经正常跑起来”的情况。
- **不是完整的 Linux 容器**：DSH Go 的 Ubuntu 环境默认仍然是 proot；chroot 是按需使用的加速通道，不是安全沙箱。

## 适合谁

- 已经装了 DSH Go，手机上有 KernelSU / SukiSU 的人。
- 想让助手帮忙装 APK、看系统文件、改配置，又怕把手机改坏的人。
- 经常在 Ubuntu 里装包、构建、跑测试，想让这些重活少绕点路的人。
- 愿意在动启动相关文件前留好救砖方案的人。root 权限不是玩具，这一点要先说清楚。

## 安装

1. 在 KernelSU / SukiSU 里刷入 `DSH-Root-Bridge-v3.14.0.zip`
2. 重启手机
3. 启动（或重启）DSH Go
4. 在 SukiSU 的模块列表里点 DSH Root Bridge → WebUI → 点「测试 Root 通道」
5. 看到 `uid=0(root)` 和 `u:r:ksu:s0`，就说明通道正常

**使用条件**

- 手机已经用 KernelSU / SukiSU 获取 root（并带有 busybox）
- 已安装 DSH Go，且使用默认包名 `io.github.ccch1mneyyy.dsh_app`
- DSH Go 已经初始化 `web` profile；如果刷模块时还没初始化，等 DSH Go 启动后再重启一次就行

装好后记得重启一次 DSH Go 引擎（或者直接重启手机），新的系统提示词才会加载到新对话里。

## 平时怎么用

不用背命令，直接跟 DSH 说就行，比如：

- “帮我用 root 看看手机里有哪些模块”
- “把这个 APK 装上”
- “帮我改一下这个系统文件，改之前留个备份，能回滚”
- “我手机的系统分区想换一个 hosts，先暂存，重启后生效”
- “帮我装依赖 / 编译项目 / 跑测试”

助手会自动调用 `dsh-root`、`dsh-apply` 或 `dsh-run`。想自己敲也可以：

```sh
dsh-root 'id'                       # 执行一条 Android 命令
dsh-root 'ls /data/adb/modules'     # 看模块目录
dsh-root --status JOB_ID            # 查某个任务的结果
```

改文件走 `dsh-apply`：

```sh
dsh-apply replace /data/... --from ./new.conf
dsh-apply rollback TXID

dsh-apply stage /system/... --from ./new.conf
dsh-apply unstage /system/...
```

- `replace`：改可写分区上的文件，改前备份、失败恢复、可以用 TXID 回滚
- `stage`：暂存只读分区上的已有文件，重启后生效；启动异常会自动停用
- 只支持单个文件，不支持整目录覆盖或给只读分区新增文件

需要装 APK 时，可以先把 APK 复制到 `/data/local/tmp/`，再执行：

```sh
dsh-root 'pm install -r /data/local/tmp/app.apk'
```

分卷 APK（base + split）要改用 `pm install-multiple`；普通用户点开系统安装器安装也可以，不一定非要走 root。

### Ubuntu 自动加速

刷入模块后，助手在 Ubuntu 里执行装包、构建、测试等重命令时，会由模块自动判断是否交给 chroot；你不需要改命令。想自己指定或排查时：

```sh
dsh-run 'npm ci'          # 自动选 proot 或 chroot
dsh-run 'apt-get update'  # 包管理器自动用受限 root
dsh-chroot 'make -j8'     # 手动走 chroot（App UID）
dsh-chroot --root 'apt-get install -y hello'  # 手动真 root（受限）
```

- 只有非交互、没有管道输入的命令才会自动切到 chroot；你的交互终端仍走 proot，输出不会憋到最后。
- `git status` / `diff` / `log` / `show` / `blame` / `grep` / `add` 这类轻操作留在 proot，不白付 chroot 的启动时间；`tar -tf` / `unzip -l` 这种只查看压缩包的也不切；只有 `clone` / `fetch` / `checkout` / `reset` 以及真正解压、打包等批量操作才自动走 chroot。
- chroot 与 proot 共用同一个 Ubuntu 目录，两边安装的东西都能看到。
- `Chroot（app）` 和 `Chroot（root）` 分开探活、分开显示；root 探活失败只影响 `apt` / `dpkg`，它们会留在 proot 并明确提示“root 加速不可用，装包可能失败”，app 模式继续可用。详细原因看 `chroot-probe.log`。
- chroot 不可用、命令不适合或自动加速被关闭时，会自动留在 proot；`dsh-root` 和 `dsh-apply` 不受影响。
- `apt` / `dpkg` 结束时会自动把改动的文件归属还原给应用，避免回到 proot 后写不动。
- 自动加速默认最多等 1 小时，可用环境变量 `DSH_CHROOT_TIMEOUT` 调整；`DSH_ACCEL_DISABLE=1` 可临时禁用一次自动选路。
- root 命令在排队时不会因为等太久被判超时；客户端等不到结果会打印 job 号，可用 `dsh-root --status <id>` 继续查，不要重复提交。

## WebUI 五个页面

底部导航从左到右是「状态 / 设置 / 日志 / 维护 / 关于」。

- **状态**：一条条长条显示后台执行器、自动守护、root 通道、Chroot（app）、Chroot（root）、异常记录、启动保护、命令超时和暂存修改。状态行和间距更紧凑，9 条状态尽量一屏看完；运行中会显示当前任务、类型、模式和已运行时间，并出现「取消任务」按钮；启动保护触发过会显示次数、最近原因和停用文件数。可以「测试 Root 通道」「重启后台」「复制诊断」；探活失败时会在状态条下面显示原因摘要。
- **设置**：分成「常用 / 外观 / 日志与保留」三个切换标签；命令超时、自动加速、出错任务记录、自动刷新在常用里；外观里可以切换主题和字体风格（现代 / 书卷）；事务备份、任务记录、审计日志、后台 worker 日志、完整命令和审计防篡改链开关在日志与保留里。状态页的运行信息里会显示事件唤醒 / 轮询、维护间隔、上次维护时间和安全自检结果。
- **日志**：顶部用「审计日志 / 异常日志」切换，默认记住上次选择。页面是深色终端样式，每条记录先显示时间、状态、类型、耗时，再显示带 `$` 提示符的命令；错误输出单独标出并高亮，任务号、命令指纹、来源、事务号收在每条「详情」里。审计日志不搜索时按时间合并轮转旧文件和当前文件显示最后 64 KB，搜索时会在全部审计文件里找（最多显示最近 200 条），可按成功 / 失败 / root / chroot / 事务筛选，支持刷新、复制和清空（清空要二次确认）；异常日志只记失败、超时等异常，开关在设置里，可能包含命令输出。清空异常日志不会影响审计日志。
- **维护**：有暂存到 Overlay 的文件时才显示 Overlay 卡片，可以逐项撤销；「启动保护记录」卡片列出最近 20 份停用清单，可以查看路径和手动清理；最近 5 条修改记录折叠展示，已提交的可以回滚；「清理事务备份」可以立即按当前保留数量清理一次；「任务记录」卡片显示已完成任务数量和占用，并可按当前设置清理旧任务记录。
- **关于**：版本、作者、项目主页、更新日志、检查更新、打赏作者、加入反馈 QQ 群（524244143，加群答案：root极限玩家）、GitHub 点 Star 和帮助说明。

## 安全提醒

- root 很强大，也很危险。改启动相关文件前，一定先留好 recovery / 救砖方案。
- 模块负责“排队、超时、清理、备份、回滚”，不替你判断一条命令或一个文件是不是该改。
- 任务里启动的后台进程，会在任务结束时被清理；重启后没跑完的任务不会自动重跑。
- Overlay 的启动保护只有在模块已经正常跑起来时才生效；如果改到连系统都起不来，仍然需要救砖。
- 异常日志可能记录命令摘要和错误输出；审计日志默认包含脱敏后的命令摘要和事务目标路径，打开“审计记录完整命令”后还会保存命令前 300 字节原文，可能包含 token、密码或私钥路径。分享前自己先看一眼。
- 审计日志能追溯；可选的防篡改链能发现直接改日志、删记录或旧链状态不一致，但 App UID 本身就能通过 root 桥执行 root 操作，也能改链状态，所以它不是强隔离。提交来源是自报字段，只作参考，不能拿来做安全判断。
- job 输入校验（非符号链接、类型和大小限制）、rootfs 受管文件自检和可选的 `chroot-root-allow` 白名单是防误操作和减少攻击面，不是沙箱；能执行 root 命令的调用方仍然拥有很大权限。详见 `DEVELOPMENT.md` 的「安全模型与威胁边界」。
- 只支持 KernelSU / SukiSU 和默认包名的 DSH Go；改了包名或 profile 路径需要自行适配。
- 自动加速不是魔法：快慢取决于命令本身和手机环境。普通命令、交互终端和拿不准的操作会留在 proot。

## 遇到问题先看这里

- **通道没就绪 / 测试失败**：在 WebUI 点「重启后台」；还不行就重启手机。
- **Chroot（app）显示不可用**：先确认手机仍有真 root；查看 `/data/adb/dsh-ksu-bridge/chroot-probe.log`。不可用时重命令会自动留在 proot，不影响 `dsh-root`。
- **Chroot（root）显示失败**：看状态条下面的原因摘要或 `chroot-probe.log`；此时自动的 `apt` / `dpkg` 会留在 proot 并提示装包可能失败，app 模式的 chroot、`dsh-root` 和 `dsh-apply` 仍可用。修好 rootfs 后 worker 会重新探活。
- **新对话里没有 root 提示词**：重启一次 DSH Go 引擎（或者重启手机）；提示词依赖 `web` profile 和 Cordis 加载。
- **检查更新看不到新版本**：在 SukiSU 里下拉刷新模块列表；刚发布时可能有缓存，必要时清除 SukiSU 的“缓存”（不是数据）后再试。
- **Overlay 没生效**：确认重启过手机；启动保护触发时会自动停用整批 Overlay，需要重新 `stage`。
- **启动保护显示触发过**：看状态页「启动保护」下面的次数和原因；`timeout` 是开机超过 600 秒仍未确认，`interrupted` 是没等确认完成就重启或断电。详细记录在 `/data/adb/dsh-ksu-bridge/overlay/boot.log`。
- **想取消正在跑的任务**：状态页运行中会出现「取消任务」按钮，点两次确认；worker 会终止当前任务组，审计记为 `cancelled`。
- **`worker.log` 太大**：到「设置」调小「后台 worker 日志最多占用」，worker 下一次检查会把当前日志轮转成 `worker.log.1`。
- **事务备份占空间**：到「设置」调小「改动备份最多保留」，再到「维护」点「清理事务备份」。
- **任务记录占空间**：到「设置」调小「任务记录最多保留」或「任务记录最大占用」，再到「维护」点「清理旧任务记录」；被清掉的任务不能用 `dsh-root --status` 再查。
- **想看详细报错**：在 WebUI「日志」页开启异常记录，然后复现一次问题再回来查看。
- **想查以前跑过什么**：打开 WebUI「日志」页的审计日志；任务记录被清理后，审计摘要仍在 `audit.log` 里。想看完整命令需要先在设置里打开，注意敏感信息。

## 给爱折腾的人（技术参考）

**退出码**

| 退出码 | 含义 |
| --- | --- |
| `0` | 任务成功 |
| 其他 | 命令自己的返回码 |
| `124` | 超时了，进程组已被清理 |
| `125` | 输出超过上限，worker 重启时任务正在运行（状态未知），或客户端等待超时（任务仍在排队/运行，可用 job 号查询） |
| `126` | root 桥没就绪，或 worker 重启时任务还在排队（没执行） |
| `143` | 被 WebUI「取消任务」取消（任务组已清理） |

**环境变量**

| 名称 | 默认值 | 说明 |
| --- | --- | --- |
| `DSH_ROOT_TIMEOUT` | `300` | `dsh-root` / `dsh-apply` 任务的执行超时秒数，1–86400；排队时间不算 |
| `DSH_CHROOT_TIMEOUT` | `3600` | chroot 任务超时秒数，1–86400 |
| `DSH_ACCEL_DISABLE` | 未设置 | 设为 `1` 时本次自动选路直接走 proot |
| `DSH_ROOT_MAX_OUTPUT_BYTES` | `8388608` | 标准输出 / 错误输出各自的大小上限（8 MiB） |
| `DSH_ROOT_FILE_LIMIT_KB` | `524288` | 普通任务写入单文件的大小上限（约 256 MiB） |
| `DSH_ROOT_ERROR_LOG_BYTES` | `262144` | 异常日志轮转阈值（约 256 KiB） |
| `DSH_ROOT_SCRIPT_MAX_BYTES` | `1048576` | root/chroot 任务脚本的大小上限（1 MiB），超过直接拒绝 |
| `DSH_ROOT_ENV_MAX_BYTES` | `1048576` | chroot 任务 env 文件的大小上限（1 MiB） |
| `DSH_ROOT_META_MAX_BYTES` | `65536` | job 元数据文件（kind、target、cwd 等）的大小上限（64 KiB） |
| `DSH_ROOT_PAYLOAD_MAX_BYTES` | `134217728` | 事务 payload 大小上限（128 MiB），与 dsh-txn 保持一致 |
| `DSH_ROOT_SOURCE` | `cli` | 提交任务时自报的来源（如 `cli`、`assistant`），只写进审计记录，仅作参考 |
| `DSH_ROOT_STATEDIR` | `/data/adb/dsh-ksu-bridge` | 状态、事务、Overlay、日志目录 |
| `DSH_ROOT_CHANNEL_NAME` | `.dsh-root.v3` | app 私有目录下的队列通道名 |
| `DSH_FAKE_LINKS_TTL` | `600` | 伪硬链接扫描缓存有效期（秒），过期后强制重扫 |

**常用路径**

- 状态目录：`/data/adb/dsh-ksu-bridge/`
- 异常日志：`/data/adb/dsh-ksu-bridge/error.log`
- 异常日志开关：`/data/adb/dsh-ksu-bridge/config/error-log`（`1` 开启、`0` 关闭）
- 审计日志：`/data/adb/dsh-ksu-bridge/audit.log`（0600，JSON Lines，按大小轮转）
- 审计日志单文件上限：`/data/adb/dsh-ksu-bridge/config/audit-max-kb`（64–16384 KB，默认 1024）
- 审计日志轮转份数：`/data/adb/dsh-ksu-bridge/config/audit-rotations`（1–10，默认 3）
- 审计完整命令开关：`/data/adb/dsh-ksu-bridge/config/audit-full-cmd`（`1` 开启，默认关闭）
- 审计防篡改链开关：`/data/adb/dsh-ksu-bridge/config/audit-chain`（`1` 开启，默认关闭）；链状态在 `audit.chain`
- 事务备份：`/data/adb/dsh-ksu-bridge/transactions/<txid>/`
- 备份保留数量：`/data/adb/dsh-ksu-bridge/config/txn-keep`（1–500，默认 20）
- 任务记录保留条数：`/data/adb/dsh-ksu-bridge/config/done-keep`（20–2000，默认 100）
- 任务记录占用上限：`/data/adb/dsh-ksu-bridge/config/done-max-mb`（20–2000 MB，默认 200）
- 后台 worker 日志上限：`/data/adb/dsh-ksu-bridge/config/worker-log-kb`（64–16384 KB，默认 1024）；当前日志 `worker.log`，旧日志 `worker.log.1`
- 伪硬链接扫描缓存标记：`/data/adb/dsh-ksu-bridge/fake-links.marker`
- 只读分区暂存：`/data/adb/dsh-ksu-bridge/overlay/`（`manifest`、`pending`、`pending.timeout`、`boot.log`）
- 启动保护计数：`/data/adb/dsh-ksu-bridge/overlay/boot-guard.count`；最近一次信息：`last-guard`；历史记录：`boot-guard.history`；停用清单：`manifest.disabled.*`（保留最近 20 份）
- 客户端：`/usr/local/bin/dsh-root`、`/usr/local/bin/dsh-apply`、`/usr/local/bin/dsh-run`、`/usr/local/bin/dsh-chroot`
- 加速配置：`/data/adb/dsh-ksu-bridge/config/accel`（`0` 关闭自动加速，缺省或 `1` 开启）
- chroot root 命令前缀白名单（可选）：`/data/adb/dsh-ksu-bridge/config/chroot-root-allow`（一行一个前缀，空文件或只有注释时不限制）
- 空闲诊断状态：`/data/adb/dsh-ksu-bridge/worker.state`（唤醒方式/维护间隔）、`worker.maint`（上次维护时间）、`security.state`（安全自检）
- Chroot 探测日志：`/data/adb/dsh-ksu-bridge/chroot-probe.log`
- Chroot 探活失败原因：`/data/adb/dsh-ksu-bridge/chroot-probe-app.reason`、`/data/adb/dsh-ksu-bridge/chroot-probe-root.reason`
- Chroot 就绪标记：通道目录下的 `chroot-ready`（app）和 `chroot-root-ready`（root）
- 加速调度器：`/usr/local/lib/dshroot/accel.sh`；唯一策略表：`/usr/local/lib/dshroot/accel-policy`；命令入口映射在 `/usr/local/lib/dsh-accel/`

**系统提示词自动注入**

模块会在 DSH 的 `web` profile 里挂一个很小的提示词插件，告诉新对话 root 桥怎么用。内容是：

```text
本机有 DSH Root Bridge（真 root）：Android 命令用 `dsh-root '<命令>'`（命令含单引号时改用双引号或转义）；改系统文件内容优先用 `dsh-apply`（replace/delete/stage/unstage/rollback，先 `--help`），它不支持的操作再用 `dsh-root`；禁用 `mcp__phone__android_shell`。`dsh-root 'id'` 应为 uid=0、context=u:r:ksu:s0；proot 的 id/su 不算。返回 `job=<id>` 时用 `dsh-root --status <id>` 查状态，别重复提交。Ubuntu 只有部分已接入的常见重命令（装包、构建、测试、压缩等）会自动走 chroot；其他需要强制时用 `dsh-run`（`--chroot`/`--proot`，root chroot 加 `--root`，命令放 `--` 后）。
```

卸载模块时会一并清理；正常使用不需要手动改它。

**共享 rootfs 的技术说明**

- chroot 任务退出后，会把本次改动过的文件属主还原给应用，并修复 SELinux 上下文；`apt/dpkg` 等真 root 任务只拿到装包所需的少量能力，看不到宿主 `/proc`、`/sys`、`/sdcard`。
- root 模式探活使用与真实 root 任务相同的私有挂载、最小 `/dev` 和受限能力路径，不挂宿主 `/proc`、`/sys`；它用 `setpriv --dump` 核对能力集，并检查一个必须被拒绝的 `chroot` 操作。
- DSH Go 的 proot/tawcroot 会把部分硬链接表示成 `tawcroot:link:*` 符号链接。chroot 任务开始前，模块会把这些链接还原成真实硬链接，保证 chroot 和 proot 都能正常读取（例如 Git 仓库）；扫描结果会缓存，`runtime/tawcroot/link` 有新变化时自动失效，10 分钟强制刷新一次。

## 卸载

在 KernelSU / SukiSU 中卸载模块并重启。卸载会停掉后台进程、移除 root 客户端和提示词插件，清掉 app 私有的 `.dsh-root.v3` 队列目录，并把被自动加速覆盖的 `npm` / `pnpm` / `apt` 等命令入口恢复原样；事务备份和审计日志会留在 `/data/adb/dsh-ksu-bridge/` 下，方便排查或恢复。

## 打赏作者

如果这个模块帮你省了事，可以在 WebUI 的「关于 → 打赏作者」里扫码支持一下，支付宝 / 微信都行。纯自愿，不打赏也照样用。

## 开发与测试

- `node tests/webui-persistent-shell.test.js`：在同一个持久 shell 里回归测试 WebUI 用到的命令
- `node tests/webui-log-render.test.js`：检查终端日志页的解析、分组、转义和字段折叠
- `node tests/audit-log.test.js`：检查审计日志的字段、脱敏、隐私默认值、事务记录和轮转上限
- `node tests/accel-policy.test.js`：检查自动调度规则会不会把命令送错路
- `node tests/queue-lanes.test.js`：检查 root 队列和 chroot 队列会不会分错
- `node tests/dsh-run-proot.test.js`：检查 `dsh-run --proot` 会不会真的留在 proot
- `node tests/fake-links-cache.test.js`：检查伪硬链接扫描缓存会跳过重复扫描，也会在 tawcroot 变化或超时后重扫
- `node tests/boot-guard.test.js`：检查 Overlay 启动保护的确认、超时、中断、计数和旧清单清理
- `node tests/worker-log-rotate.test.js`：检查 worker.log 的阈值、非法配置回退、动态调整和留一份旧日志
- `node tests/worker-idle-wake.test.js`：检查事件唤醒的启动/停止，以及加速入口只在 rootfs 或模块变化时重装
- `node tests/worker-units.test.js`：在 mksh 下检查 watchdog 状态目录自愈、维护签名快路径、rootfs 指纹、job 输入校验、队列优先级和 chroot root 白名单
- `node tests/audit-chain.test.js`：检查审计哈希链、校验命令和篡改/状态锚点检测
- `node tests/version-consistency.test.js`：检查版本号在所有运行时和文档位置一致，并验证 `scripts/set-version.js`
- `node tests/shell-syntax.test.js`：用 mksh / bash 检查所有 shell 脚本语法，并在有 shellcheck 时跑错误级静态检查
- `node scripts/check-version.js`：单独校验版本一致性
- `tests/device-idle-check.sh`：真机空闲测量脚本（在 Android root shell 里跑，默认 60 秒，阈值 0.2% 单核）
- `tests/device-live-check.sh`：真机端到端检查单 worker、超时、取消、chroot/proot 通道、job 输入限制、审计链校验、chroot root 白名单、安全自检和可选重启恢复
- 更详细的约束、真机验收清单和发布检查见 [DEVELOPMENT.md](DEVELOPMENT.md)
