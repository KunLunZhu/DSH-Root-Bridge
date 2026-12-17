# DSH Root Bridge v3.6.3

**作者：渣男**

**当前版本：v3.6.3**（v3.3 为首个公开发布版本）

给 DSH Go 用的 KernelSU / SukiSU 模块。把 Android root 能力以“单通道、可验证、可回滚”的方式交给 DSH Go 的 proot 环境：**排队执行、超时可回收、文件修改可回滚、只读分区可预演**。刷入即用，系统提示词自动带上 root 规则。

## 为什么值得用

| 常见风险 | 本模块的处理 |
| --- | --- |
| 并发 root 命令互相抢写 | 所有任务进入同一队列，单 worker 串行执行（FIFO） |
| 命令卡死、留下孤儿进程 | 超时从提交时开始计算；超时后先 TERM 再 KILL 整个进程组，并清理残留 |
| worker 崩溃或重启后任务被重复执行 | 排队任务标记 abandoned，运行中任务标记 interrupted，不自动重跑 |
| 修改写到一半失败或断电导致文件损坏 | 同目录临时文件，保留权限/属主/SELinux 上下文/xattr，fsync 后原子 rename，再做 SHA-256 校验；失败自动恢复 |
| `/system` 等只读分区改不了 | `dsh-apply stage` 生成 overlay，开机早期 bind mount；带开机保护，启动异常时自动停用整批 overlay |
| 输出或写入失控拖垮存储 | 命令输出默认上限 8 MiB；普通任务写入受 ulimit 限制；单次 `dsh-apply` 内容上限 128 MiB |
| agent 不知道本机有 root | 自动挂载一个很小的系统提示词插件，新会话自动知道怎么用 |

模块脚本本身不联网，所有逻辑都在本机完成。

## 安装

1. 在 KernelSU / SukiSU 中刷入发布包 `DSH-Root-Bridge-v3.6.3.zip`（见 Releases）。
2. 重启手机。
3. 启动 DSH Go；如果已经开着，重启一次 DSH Go 引擎。
4. 验证：

```sh
dsh-root 'id; cat /proc/self/attr/current'
# uid=0(root) ... context=u:r:ksu:s0
```

模块内置 `updateJson`，可在 SukiSU 的模块列表中检查更新；有新版本时只提示，
由你确认后安装，不会静默升级。`update.json` 使用 GitHub Raw 地址（缓存 5 分钟），
避免 jsDelivr 分支地址的 7 天客户端缓存被 SukiSU 的 OkHttp 长期复用。
SukiSU 只在下拉刷新模块列表时检查更新，且同一次管理器进程内会缓存检查结果；
如果刚发布后没有看到更新，先下拉刷新，必要时强制停止 SukiSU 后重开再刷新。
升级到 v3.5 前，旧版（v3.3 / v3.4）的更新地址仍指向 jsDelivr；如果管理器里
一直不出现更新，请到系统设置中清除 SukiSU 的“缓存”（不要清数据），再重新检查。

使用条件：

- KernelSU / SukiSU 环境（自带 busybox）。
- 已安装 DSH Go。worker 按默认包名 `io.github.ccch1mneyyy.dsh_app` 定位运行时，并把客户端安装到其 rootfs 的 `/usr/local/bin`。
- DSH Go 已初始化 `web` profile。如果刷模块时 profile 还没生成，worker 会周期性重试；重启 DSH Go 后再验证一次即可。

## 快速上手

```sh
dsh-root 'id'                       # 执行单条命令
dsh-root 'ls /data/adb/modules'     # 任意 Android shell 命令
printf 'id\nls /data\n' | dsh-root  # 多行脚本
dsh-root --status JOB_ID            # 查询任务状态
```

- 非交互通道，无 TTY；命令结束后一次性返回输出。
- 默认超时 300 秒：可在模块 WebUI 设置持久默认值，也可用环境变量
  `DSH_ROOT_TIMEOUT` 临时覆盖（1..86400，环境变量优先）。
- `--status`：返回 3 表示任务仍在排队或运行，返回 2 表示未知任务。

## 模块 WebUI

在 SukiSU 的模块列表中点击「打开」进入（模块内置 `webroot/`，无需额外安装）。

- **通道状态**：显示 WebUI 的 root 身份与 SELinux 上下文、worker / supervisor
  是否运行、通道目录是否就绪、队列 / 运行中 / 已完成任务数量、默认超时、
  异常日志开关、overlay 条目数与 boot guard 状态。
- **任务**：列出排队、运行中任务和最近 20 个已完成任务，显示状态、类型、耗时
  与退出码；点开可查看该任务的 stdout / stderr。支持二次确认清理已完成记录。
- **Worker 日志**：查看 `/data/adb/dsh-ksu-bridge/worker.log` 最后 8 KB，支持复制。
- **自动刷新**：默认每 5 秒刷新状态、任务和 Worker 日志，可在设置中关闭；
  页面切到后台时自动暂停。
- **复制诊断**：一键复制版本、uid、SELinux 上下文、worker / supervisor 状态、
  队列数量、超时、Overlay 与日志大小的摘要，便于反馈问题。
- **测试 Root 通道**：向真实任务队列提交一个测试任务，由 worker 执行
  `id` 和去除末尾 NUL 的 `/proc/self/attr/current` 并返回结果，端到端确认
  队列与 worker 正常。
- **默认任务超时**：设置 1–86400 秒，保存到通道目录的 `timeout` 文件。
  之后 `dsh-root` / `dsh-apply` 在没有显式设置 `DSH_ROOT_TIMEOUT` 时使用它。
- **异常日志开关**：默认关闭。开启后 worker 会把退出码非 0、超时、输出超限、
  重启中断等异常任务记录到 `/data/adb/dsh-ksu-bridge/error.log`；关闭后不再
  记录新日志，已有日志保留。页面可查看（最后 8 KB）和清空日志。
  日志包含任务命令或操作摘要以及 stderr 片段（均有截断），可能包含敏感信息；
  单个日志超过约 256 KiB 后轮转为 `error.log.1`。

## 修改系统文件：dsh-apply

不直接依赖 shell 重定向，所有修改走事务：

```sh
dsh-apply replace /data/system/example.conf --from ./new.conf
dsh-apply delete /data/local/tmp/example
dsh-apply rollback TXID

dsh-apply stage /system/etc/hosts --from ./hosts.new
dsh-apply unstage /system/etc/hosts
```

### replace（可写文件系统）

- 保存完整备份和原有 mode、uid/gid、SELinux 上下文、xattr。
- 在同目录生成临时文件，套用原元数据，fsync/sync 后原子 rename。
- 修改前后做 SHA-256 校验；失败时恢复原文件。
- 默认拒绝空内容；确实要写空文件时加 `--allow-empty`。
- 输出 `txid=... status=committed backup=...`，之后可 `dsh-apply rollback TXID`。
- 事务记录和备份位于 `/data/adb/dsh-ksu-bridge/transactions/<txid>/`。

### stage（只读分区）

- 适用于 `/system`、`/vendor`、`/product` 等只读分区上的**已存在单文件**。
- 源文件继承目标的 mode/owner/SELinux 上下文，存放在
  `/data/adb/dsh-ksu-bridge/overlay/files<目标路径>`。
- 重启时由 `post-fs-data.sh` bind mount 生效。
- 启动保护：应用前写 `overlay/pending`。如果本次启动 600 秒内没有到达
  `sys.boot_completed=1`，下次启动会停用整批 overlay
  （manifest 改为 `manifest.disabled.<时间戳>`），需要重新 `stage`。
- 只做单文件 bind mount；目录级 overlay，或给只读分区新增文件，需要
  overlayfs/metamodule。

### 安全限制

- 目标必须是绝对路径，并落在 `/system`、`/system_ext`、`/product`、
  `/vendor`、`/odm`、`/apex`、`/data`、`/sdcard`、`/storage`、`/cache`、
  `/metadata`、`/mnt`、`/linkerconfig` 之内。
- 拒绝修改桥接自身状态目录。
- 任务提交后由 root worker 校验 `kind`、deadline 与任务 ID；队列中的符号链接会被跳过。

## 系统提示词自动注入

worker 会维护一个很小的 DSH 系统提示词插件：

- 插件文件写到 `~/.dsh/root-bridge-prompt/index.js`；
- 在 `~/.dsh/profiles/web/cordis.patch.yml` 追加一条受管的 `insert`
  配置，把插件挂到 `web` profile；
- 插件通过 `ctx.systemPrompt.section()` 注册规则，`name: 'dsh-root-bridge'`；
- 它属于系统提示词层：新对话自动加载，长对话压缩后重建系统提示时
  仍会重新包含；不依赖，也不修改你的 `~/.agents/AGENTS.md`；
- worker 启动时和运行期间会补齐缺失的插件或配置；卸载模块时清理。

注入内容（230 字符）：

```text
本机有 DSH Root Bridge（真 root）：Android shell 用 `dsh-root '<命令>'`，改系统文件用 `dsh-apply`；禁用 `mcp__phone__android_shell`。装 APK 先复制到 `/data/local/tmp/` 再 `dsh-root 'pm install -r <apk>'`。`dsh-root 'id'` 应为 uid=0、u:r:ksu:s0；proot 的 id/su 不算。
```

安装或更新后需要重启一次 DSH Go 引擎（通常重启手机），让 `web`
profile 重新加载插件。旧会话保留已有上下文，重启后的新会话使用新规则。

本版提示词包含“禁用 `mcp__phone__android_shell`”的规则；如果使用环境不需要，
修改 `share/root-bridge-prompt.js` 后重新刷入即可。

## 卸载

在 KernelSU / SukiSU 中卸载模块并重启。卸载脚本会：

- 停止 worker / watchdog 相关进程；
- 移除 `dsh-root`、`dsh-apply` 客户端和 `/usr/local/lib/dshroot`；
- 删除提示词插件目录，以及 `cordis.patch.yml` 中的受管配置块；
- 清理旧的 `~/.agents/AGENTS.md` 兼容说明；
- 尽量卸载已 stage 的 bind mount。

事务备份与补丁备份保留在 `/data/adb/dsh-ksu-bridge/` 下，方便排查或恢复。

## 退出码

| 退出码 | 含义 |
| --- | --- |
| `0` | 任务成功 |
| 其他 | 任务自身的返回码（例如被执行的命令失败） |
| `124` | 服务端超时，任务进程组已被清理 |
| `125` | 输出超过上限，或 worker 重启时任务正在运行（状态未知） |
| `126` | root 桥未就绪，或 worker 重启时任务仍在排队（未执行） |

## 环境变量与常用路径

| 名称 | 默认 | 说明 |
| --- | --- | --- |
| `DSH_ROOT_TIMEOUT` | `300` | 任务超时秒数（1..86400） |
| `DSH_ROOT_MAX_OUTPUT_BYTES` | `8388608` | stdout / stderr 各自的大小上限（8 MiB） |
| `DSH_ROOT_FILE_LIMIT_KB` | `524288` | 普通任务执行时 `ulimit -f` 的值（约 256 MiB） |
| `DSH_ROOT_ERROR_LOG_BYTES` | `262144` | 异常日志轮转阈值（约 256 KiB） |
| `DSH_ROOT_STATEDIR` | `/data/adb/dsh-ksu-bridge` | 状态、事务、overlay、日志目录 |
| `DSH_ROOT_CHANNEL_NAME` | `.dsh-root.v3` | app 私有目录下的队列通道名 |

- 状态目录：`/data/adb/dsh-ksu-bridge/`，日志为 `service.log`、
  `worker.log`、`watchdog.log`，overlay 日志为 `overlay/boot.log`。
- 默认超时配置：通道目录下的 `timeout`（WebUI 写入）；异常日志开关：
  `/data/adb/dsh-ksu-bridge/config/error-log`（`1` 开启、`0` 关闭）；
  异常日志：`/data/adb/dsh-ksu-bridge/error.log`。
- DSH rootfs 内的客户端：`/usr/local/bin/dsh-root`、`/usr/local/bin/dsh-apply`，
  库文件：`/usr/local/lib/dshroot/lib.sh`。
- KernelSU 模块页的 action 按钮可直接查看 supervisor、overlay 条目和
  boot guard 状态。

## 排障提示

- `root bridge is not ready`：等待 worker 启动，或重启手机；查看
  `/data/adb/dsh-ksu-bridge/service.log` 与 `worker.log`。
- 提示词没有出现：确认 `~/.dsh/profiles/web/cordis.patch.yml` 中有
  `dsh-root-bridge-prompt`，且 `~/.dsh/root-bridge-prompt/index.js` 存在；
  然后重启 DSH Go 引擎。
- 想知道任务是否超时或输出超限：看返回的退出码（124 / 125 / 126）和任务 stderr。
- overlay 没生效：查看 `overlay/boot.log`，确认 `overlay/manifest` 与
  `overlay/pending` 的状态。

## 限制与注意事项

- `replace` 只适用于可写文件系统；只读分区请用 `stage`。
- `stage` 面向已经存在的单文件；目录级 overlay 或新增文件不在支持范围。
- 任务内启动的后台进程会在任务 shell 退出后被当作残留进程清理。
- 机器重启后，尚未确认完成的任务不会自动重跑。
- 系统提示词插件依赖 DSH Go 的 `web` profile 与 Cordis 加载机制；
  DSH Go 若改动 profile 路径或插件结构，需要同步适配。
- 本模块面向 KernelSU / SukiSU 与默认包名的 DSH Go。
- 修改启动关键文件前请保留 recovery / 救砖方案；boot guard 只能覆盖
  已经运行到本模块的启动阶段。

## 开发与测试

- `node tests/webui-persistent-shell.test.js`：在同一个持久 shell 中回归测试
  WebUI 使用的全部 shell 命令，防顶层 `exit` 结束 SukiSU 的持久 shell
- WebUI 持久 shell 约束、真机验收清单和发布检查见
  [DEVELOPMENT.md](DEVELOPMENT.md)
