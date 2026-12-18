# DSH Root Bridge

**给 DSH Go 搭一座通往 root 的小桥。**

作者：渣男 · 当前版本：v3.8.3

DSH Go 的 Ubuntu 环境像一间舒服的小屋，但平时碰不到手机真正的系统。这个模块在门口搭了一座桥：助手可以把需要 root 权限的活交给它，它会排队、限时、留好退路。刷入后，新对话里的助手会自动知道这座桥怎么走。

**它不是“多了一个 root 命令”，而是给 DSH 配了一位有规矩、会留后路的 root 值班员。**

## 为什么它靠谱

很多人不是不敢用 root，而是怕翻车。这个模块最在意的，就是把这些最容易出事的地方都提前兜住：

| 你可能担心 | 它怎么兜底 |
| --- | --- |
| 两条 root 命令一起跑，互相抢写 | 所有任务进同一条队，只有一个后台执行器按顺序干活 |
| 命令卡死、手机发热、留下幽灵进程 | 从提交开始算超时；超时先礼后兵，先 TERM 再 KILL 整个进程组 |
| 手机重启后任务偷偷重跑，半截操作变两份 | 没跑的任务标“未执行”，跑到一半的标“状态未知”，绝不自动重跑 |
| 改系统文件写到一半失败或断电 | 先备份原文件；新内容写入临时文件并核对权限、属主、SELinux 标签后，再原子替换；替换后还会再校验，发现问题自动从备份恢复 |
| 改坏了想反悔 | 替换或删除文件会留下事务记录，可以用事务号（TXID）回滚；最近记录也能在 WebUI 里直接看 |
| 改了只读系统分区，开不了机怎么办 | 只读分区文件走“暂存”，重启后才生效，可以单独撤销；如果 600 秒内没完成启动，下次自动停用整批改动 |
| 助手不知道手机有 root，反复解释 | 新对话自动带上一段小提示，告诉助手 `dsh-root` / `dsh-apply` 怎么用 |
| 不知道后台到底在干嘛 | 自带网页控制台：状态、测试、重启通道、日志、Overlay、事务回滚都放在手边 |
| 怕模块偷偷联网或自动升级 | 逻辑全在本机，模块脚本不联网；更新只提示，由你确认 |
| 怕一条命令刷屏把存储撑爆 | 命令输出有大小上限（默认每个输出流 8 MiB）；改文件单次最多 128 MiB，超限会停下并报清楚原因 |
| 怕异常没人管 | 可开启异常日志，记录失败、超时、输出超限、重启中断，并能在网页里查看、复制、清空 |

直接开一个 root shell 也能干活；这个模块多做的是把最容易翻车的环节收进规矩里：**排队、限时、备份、校验、回滚、看得见**。

## 它能帮你做什么

- **执行 Android root 命令**：`dsh-root '命令'`，支持超时自动收工。
- **Ubuntu 自动加速**：装包、构建、测试等重命令自动走 chroot，其它仍走 proot；共用现有 Ubuntu，不用重新配置。
- **改系统文件留后路**：`dsh-apply` 修改前会自动备份，写坏了可以回滚。
- **只读分区也能试**：`/system` 这类分区上的已有文件，可以先暂存，重启后生效；启动异常会自动停用这批改动。
- **自带网页控制台**：在 SukiSU 的模块列表里点「打开」就能看状态、测试通道、重启通道、看日志、处理事务。
- **新对话会自己开窍**：自动告诉助手“这台手机有 root 桥”，不用每次从零解释。
- **本机运行，不偷偷升级**：模块脚本不联网；更新由你在 SukiSU 里确认。

## 它不做什么

- **不帮你获取 root**：手机必须已经装了 KernelSU / SukiSU。
- **不替你做决定**：哪些命令该跑、哪些文件该改，需要你自己或助手判断。
- **不是救砖工具**：改坏到系统起不来时，仍然需要 recovery / 救砖方案；启动保护只能覆盖“模块已经正常跑起来”的情况。
- **不是完整的 Linux 容器**：DSH Go 的 Ubuntu 环境默认仍然是 proot；chroot 只是按需使用的加速通道。

## 适合谁

- 已经装了 DSH Go，手机上有 KernelSU / SukiSU 的人。
- 想让助手帮忙装 APK、看系统文件、改配置，又怕把手机改坏的人。
- 愿意在动启动相关文件前留好救砖方案的人。root 权限不是玩具，这一点要先说清楚。

## 安装

1. 在 KernelSU / SukiSU 里刷入 `DSH-Root-Bridge-v3.8.3.zip`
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

助手会自动调用 `dsh-root` 或 `dsh-apply`。想自己敲也可以：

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
- chroot 与 proot 共用同一个 Ubuntu 目录，两边安装的东西都能看到。
- chroot 不可用、命令不适合或自动加速被关闭时，会自动留在 proot；`dsh-root` 和 `dsh-apply` 不受影响。
- `apt` / `dpkg` 结束时会自动把改动的文件归属还原给应用，避免回到 proot 后写不动。
- 自动加速默认最多等 1 小时，可用环境变量 `DSH_CHROOT_TIMEOUT` 调整；`DSH_ACCEL_DISABLE=1` 可临时禁用一次自动选路。

## WebUI 五个页面

底部导航从左到右是「状态 / 设置 / 日志 / 维护 / 关于」。

- **状态**：看后台执行器、自动守护、root 通道、自动加速和暂存修改数量。可以「测试 Root 通道」「重启后台」「复制诊断」，测试结果还能单独复制。
- **设置**：命令超时、改动备份最多保留数量、自动加速开关、记录出错任务、自动刷新、外观（跟随系统 / 浅色 / 深色）。
- **日志**：看最近的异常日志，也可以复制或清空（清空要二次确认）。
- **维护**：有暂存到 Overlay 的文件时才显示 Overlay 卡片，可以逐项撤销；最近 5 条修改记录折叠展示，已提交的可以回滚；「清理旧备份」可以立即按设置的保留数量清理一次。
- **关于**：版本、作者、项目主页、更新日志、检查更新、打赏作者和帮助说明。

## 安全提醒

- root 很强大，也很危险。改启动相关文件前，一定先留好 recovery / 救砖方案。
- 模块负责“排队、超时、清理、备份、回滚”，不替你判断一条命令或一个文件是不是该改。
- 任务里启动的后台进程，会在任务结束时被清理；重启后没跑完的任务不会自动重跑。
- Overlay 的启动保护只有在模块已经正常跑起来时才生效；如果改到连系统都起不来，仍然需要救砖。
- 异常日志可能记录命令摘要和错误输出，分享前自己先看一眼。
- 只支持 KernelSU / SukiSU 和默认包名的 DSH Go；改了包名或 profile 路径需要自行适配。

## 遇到问题先看这里

- **通道没就绪 / 测试失败**：在 WebUI 点「重启通道」；还不行就重启手机。
- **Chroot 加速显示不可用**：先确认手机仍有真 root；查看 `/data/adb/dsh-ksu-bridge/chroot-probe.log`。不可用时重命令会自动留在 proot，不影响 `dsh-root`。
- **新对话里没有 root 提示词**：重启一次 DSH Go 引擎（或者重启手机）；提示词依赖 `web` profile 和 Cordis 加载。
- **检查更新看不到新版本**：在 SukiSU 里下拉刷新模块列表；刚发布时可能有缓存，必要时清除 SukiSU 的“缓存”（不是数据）后再试。
- **Overlay 没生效**：确认重启过手机；启动保护触发时会自动停用整批 Overlay，需要重新 `stage`。
- **想看详细报错**：在 WebUI「日志」页开启异常日志，然后复现一次问题再回来查看。

## 给爱折腾的人（技术参考）

**退出码**

| 退出码 | 含义 |
| --- | --- |
| `0` | 任务成功 |
| 其他 | 命令自己的返回码 |
| `124` | 超时了，进程组已被清理 |
| `125` | 输出超过上限，或 worker 重启时任务正在运行（状态未知） |
| `126` | root 桥没就绪，或 worker 重启时任务还在排队（没执行） |

**环境变量**

| 名称 | 默认值 | 说明 |
| --- | --- | --- |
| `DSH_ROOT_TIMEOUT` | `300` | 任务超时秒数，1–86400 |
| `DSH_CHROOT_TIMEOUT` | `3600` | chroot 任务超时秒数，1–86400 |
| `DSH_ACCEL_DISABLE` | 未设置 | 设为 `1` 时本次自动选路直接走 proot |
| `DSH_ROOT_MAX_OUTPUT_BYTES` | `8388608` | 标准输出 / 错误输出各自的大小上限（8 MiB） |
| `DSH_ROOT_FILE_LIMIT_KB` | `524288` | 普通任务写入单文件的大小上限（约 256 MiB） |
| `DSH_ROOT_ERROR_LOG_BYTES` | `262144` | 异常日志轮转阈值（约 256 KiB） |
| `DSH_ROOT_STATEDIR` | `/data/adb/dsh-ksu-bridge` | 状态、事务、Overlay、日志目录 |
| `DSH_ROOT_CHANNEL_NAME` | `.dsh-root.v3` | app 私有目录下的队列通道名 |

**常用路径**

- 状态目录：`/data/adb/dsh-ksu-bridge/`
- 异常日志：`/data/adb/dsh-ksu-bridge/error.log`
- 异常日志开关：`/data/adb/dsh-ksu-bridge/config/error-log`（`1` 开启、`0` 关闭）
- 事务备份：`/data/adb/dsh-ksu-bridge/transactions/<txid>/`
- 备份保留数量：`/data/adb/dsh-ksu-bridge/config/txn-keep`（1–500，默认 20）
- 只读分区暂存：`/data/adb/dsh-ksu-bridge/overlay/`
- 客户端：`/usr/local/bin/dsh-root`、`/usr/local/bin/dsh-apply`、`/usr/local/bin/dsh-run`、`/usr/local/bin/dsh-chroot`
- 加速配置：`/data/adb/dsh-ksu-bridge/config/accel`（`0` 关闭自动加速，缺省或 `1` 开启）
- Chroot 探测日志：`/data/adb/dsh-ksu-bridge/chroot-probe.log`
- 加速调度器：`/usr/local/lib/dshroot/accel.sh`，命令入口映射在 `/usr/local/lib/dsh-accel/`

**系统提示词自动注入**

模块会在 DSH 的 `web` profile 里挂一个很小的提示词插件，告诉新对话 root 桥怎么用。内容是：

```text
本机有 DSH Root Bridge（真 root）：Android shell 用 `dsh-root '<命令>'`，改系统文件用 `dsh-apply`；禁用 `mcp__phone__android_shell`。`dsh-root 'id'` 应为 uid=0、u:r:ksu:s0；proot 的 id/su 不算。Ubuntu 里装包、构建、测试等重命令会自动用 chroot 加速；需要显式调度时用 `dsh-run '<命令>'`。
```

卸载模块时会一并清理；正常使用不需要手动改它。

**共享 rootfs 的技术说明**

- chroot 任务退出后，会把本次改动过的文件属主还原给应用，并修复 SELinux 上下文；`apt/dpkg` 等真 root 任务只拿到装包所需的少量能力，看不到宿主 `/proc`、`/sys`、`/sdcard`。
- DSH Go 的 proot/tawcroot 会把部分硬链接表示成 `tawcroot:link:*` 符号链接。chroot 任务开始前，模块会把这些链接还原成真实硬链接，保证 chroot 和 proot 都能正常读取（例如 Git 仓库）。

## 卸载

在 KernelSU / SukiSU 中卸载模块并重启。卸载会停掉后台进程、移除 root 客户端和提示词插件，并把被自动加速覆盖的 `npm` / `pnpm` / `apt` 等命令入口恢复原样；事务备份会留在 `/data/adb/dsh-ksu-bridge/` 下，方便排查或恢复。

## 打赏作者

如果这个模块帮你省了事，可以在 WebUI 的「关于 → 打赏作者」里扫码支持一下，支付宝 / 微信都行。纯自愿，不打赏也照样用。

## 开发与测试

- `node tests/webui-persistent-shell.test.js`：在同一个持久 shell 里回归测试 WebUI 用到的命令
- 更详细的约束、真机验收清单和发布检查见 [DEVELOPMENT.md](DEVELOPMENT.md)
