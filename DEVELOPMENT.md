# 开发与测试

## WebUI 的持久 shell 约束

SukiSU WebUI 的 `ksu.exec` 不是每次新建一个 `sh -c` 进程，而是在同一个
libsu root shell 中执行命令（参考实现：
[WebViewInterface.kt](https://github.com/SukiSU-Nova/SukiSU-Nova/blob/main/manager/app/src/main/java/com/sukisu/nova/ui/webui/WebViewInterface.kt) 中的
`shell.newJob().add(...).exec()`）。因此顶层 `exit`（包括 `exit 0`）会结束这个
持久 shell，回调拿到的 `errno` 会变成 1，即使 stdout 已经完全正常输出。

WebUI 的 shell 命令遵守以下规则：

- **不要**在命令字符串顶层使用 `exit`、`exec` 或其它会结束 shell 的命令。
- 需要返回非 0 退出码时，把整个脚本包在子 shell 中，让退出码从子 shell 传出：

  ```sh
  (
  CHAN='...'
  ...
  exit 2
  )
  ```

- 不要只用 `dsh-root` 验证 WebUI 命令。`dsh-root` 的每个任务都是新 shell，
  无法暴露持久 shell 被结束的问题。
- 读取失败时保留 `errno`、`stderr` 和 `stdout` 摘要，先用真实错误定位，不要先
  猜测是不是缓存或 WebView 问题。

## 单 worker 设计红线

模块的 root、chroot、txn 任务必须始终由**同一个 worker 串行执行**：

- 只允许一个 `dsh-rootd.sh` 实例运行，由 `worker.lock` 和 watchdog 保证。
- watchdog 每轮先 `mkdir -p "$STATEDIR"` / `chmod 0700` 再拿 `worker.lock`；状态目录意外丢失时也能重建并拉起 worker（`tests/worker-units.test.js` 覆盖）。
- **不要从 SukiSU App 的 cgroup 长期运行后台**：WebUI / action 触发的 root shell 在
  `/apps/uid_*/...` 下，SukiSU 被系统清理时整个 cgroup 会连 watchdog 和 worker 一起带走。
  `watchdog.sh` 启动时若发现自己在 `/apps/` cgroup，会把 supervisor（`$PPID`）和自己写进
  `/sys/fs/cgroup/cgroup.procs`，之后 worker 和 helper 继承 root cgroup；`device-live-check.sh`
  会检查 watchdog/worker 不在 `/apps/`。改动 service/worker 启动路径时别破坏这个迁移。
- worker 逻辑已拆成 `lib/worker-core.sh`、`lib/worker-sync.sh`、`lib/worker-job.sh`（路径探测在 `lib/paths.sh`），
  入口 `dsh-rootd.sh` 只负责初始化和主循环；这些库只定义函数，不允许自行启动第二个
  worker，打包时三个库必须一起带上（644）。
- 不得增加第二个 worker，不得让 worker 并发处理两个 job，也不得绕过队列直接执行
  root / chroot / txn 任务。
- `queue/` 和 `queue-chroot/` 拆开只用于优先级：先取 `queue/`，为空时才取
  `queue-chroot/`；每轮仍然只执行一个 job。客户端可以同时排队多个任务，但它们不能
  并发执行。
- 原因：root 命令、事务备份和 chroot 共用 rootfs、事务目录、job 目录、SELinux /
  属主清理以及 done 状态。并发会带来文件覆盖写、备份与回滚交错、文件归属竞争和
  队列状态不一致，风险远大于收益。
- chroot 探活和审计写入也由同一个 worker 串行完成，不另起并行任务；探活在 worker
  启动、rootfs 指纹变化、模块升级/worker 重启后的现有维护循环里执行。
- 长 chroot 任务运行期间 root 命令会等待，这是单 worker 的刻意取舍。确实需要响应
  root 时，让长任务留在 proot（`dsh-run --proot -- <命令>` 或
  `DSH_ACCEL_DISABLE=1`），不要为此引入并发。

## chroot 探活与受信任降权（v3.16.0）

- 通道目录里有两个独立就绪标记：`chroot-ready`（App UID 的 app 模式）和
  `chroot-root-ready`（`apt` / `dpkg` 用的受限 root 模式）。标记内容现在是
  `2 <rootfs 指纹> [附加组合集]`；app 标记带附加组指纹，附加组或 rootfs
  顶层目录/`/usr/bin/dpkg` inode 变化时都会强制重探。旧版 `1 ...` 标记会被拒绝。
- App 附加组在 worker 启动时探测；App 进程还没起来时，每轮维护和 chroot 任务
  开始前都会补探（有 App 后每 300 秒再复探一次），不会永久缓存空组。探测结果
  用于 `chroot-ready` 指纹、探活脚本检查以及真实任务。App 重启导致组变化时要
  删除旧标记并重新探活。
- app 探活由 `chroot-run.sh --probe` 建立私有挂载世界，再经模块自带的
  `bin/dsh-chroot-helper exec --mode app` 进入 rootfs、降为 App UID 和附加组后
  检查：uid 匹配、`id -G` 包含全部期望附加组、`/tmp` 可写、`/proc/self/status`
  可读，以及实际挂载了 `/sdcard` 时能 `ls /sdcard`。
- root 探活 `--probe-root` 走同一 helper 的 `--mode root`：保留
  chown/dac_override/fowner/fsetid/setgid/setuid 六个能力，`/proc/self/status`
  与 `/sys/kernel` 不可见，`/dev` 为最小 tmpfs，`dpkg --version` 可用，`chroot`
  必须失败。
- **降权边界**：helper 在模块目录（root:root 0755），由
  `src/dsh-chroot-helper.c` 经 `scripts/build-helper.sh` 编译（默认 musl 静态
  aarch64 二进制）。`chroot-run.sh` 不再在降权前调用 rootfs 的 `setpriv` 或
  `/usr/bin/env`；`accel-install.sh` 解析 rootfs 内符号链接改用 helper 的
  `resolve` 模式，不再执行 rootfs 的 `readlink`。helper 先 chroot，再完成
  setgroups/setgid/setuid（app）或清 ambient、丢 bounding set、capset（root），
  最后才 exec rootfs 的 bash。
- root 模式在 capability 裁剪后还会设置 no_new_privs、seccomp 禁止
  `ptrace` / `process_vm_readv` / `process_vm_writev` / `kcmp` / `pidfd_getfd`，
  以及 `userfaultfd` / `bpf` / `perf_event_open` / `keyctl` / `io_uring_setup` /
  `open_by_handle_at` / `unshare` / `setns`，
  并设置 `PR_SET_DUMPABLE=0`；chroot-run 处理 root 任务或 root 探活时会先通过
  helper `protect` 重新执行自身，把父 shell 也设为不可 dump。不要把这几步删掉。
- 测试机内核的 `unshare -p` 和 `unshare -U` 都返回 EINVAL，不能把 PID/user
  namespace 当作验收依赖；边界依靠受信任 helper、seccomp 和 dumpable。
  rootfs 里的 bash 仍在降权后以 UID 0 + 六个能力执行，这是 root 模式的设计权限；
  它不是对抗恶意 rootfs 或恶意内核的强隔离。
- 探活失败时删除对应标记，把原因写进 `chroot-probe.log` 和
  `chroot-probe-app.reason` / `chroot-probe-root.reason`。root 探活失败只影响 root
  模式：自动 `apt` / `dpkg` 回退 proot 并明确提示“root 加速不可用，装包可能失败”，
  app 模式仍可正常加速。
- 客户端在提交 root 模式 chroot 任务前会检查 `chroot-root-ready`；worker 在真正
  执行前会再检查一次，避免探活失败的 root 任务误走 chroot。`dsh-run --root`
  现在强制走 chroot，探活未通过直接报错，不回落 proot；`--proot` 与 `--root`
  是参数冲突。`security_self_check` 会检查模块 helper 的属主和权限。

## 文件事务崩溃对账（v3.16.0）

- `bin/dsh-txn --reconcile` 由 `dsh-rootd.sh` 在 `recover_stale` 之后、开始新任务
  之前执行。`recover_stale` 杀运行中任务组后会等进程组退出，避免对账与旧任务竞争。
- 处理 `prepared` 事务：替换事务的目标哈希等于 `hash_after` 就补记 `committed`
  （可以继续回滚）；等于 `hash_before` 记 `aborted`（未执行）；目标缺失、备份缺失
  或校验不符、目标被其他写入改动都记 `conflict` 并保留备份。删除事务的目标不存在
  记 `committed`，仍是旧内容记 `aborted`，其他记 `conflict`。回滚途中崩溃导致
  `committed` 但目标已回到 `hash_before` 的，补记 `rolled_back`。
- `conflict` / `prepared` / `failed` 事务不自动清理；`aborted` 可以和
  `committed` / `rolled_back` 一起按 `txn-keep` 清理。WebUI 会显示
  「未执行（中断）」和「冲突（已保留备份）」。
- 事务状态写入改为临时文件原子替换；事务运行期间 WebUI 的「重启后台」会直接拒绝
  并显示 job 号，等任务结束或取消后再重启。
- 回归：`tests/txn-reconcile.test.js`（状态机）、`tests/device-live-check.sh`
  的 `transaction crash reconciliation states` 和可选重启恢复里的
  `worker startup reconciles prepared transactions` / `reconciled transaction can be rolled back`。

## 特权任务审计日志

- `$STATEDIR/audit.log` 是 JSON Lines，权限 0600，由 worker 用
  `bin/dsh-audit` 写入；按大小轮转，默认单文件 1024 KB、保留 3 份，可在
  WebUI 设置页或 `config/audit-max-kb`（64–16384）、`config/audit-rotations`
  （1–10）调整。它不跟随 `done/` 任务记录清理。
- 覆盖成功、失败、超时、输出超限/截断、排队过期未执行、worker 重启后未执行/运行中
  状态未知、启动失败、重复任务等结束路径；txn 额外记录 op、target、txid、hash；
  提交来源写入 `source` 文件（`DSH_ROOT_SOURCE`，默认 `cli`，WebUI 写 `webui`），
  属自报字段，只作参考。
- 隐私边界：默认只存命令的 SHA-256 和脱敏后的前 300 字节摘要，不读环境变量、
  stdin 和文件内容/payload；只有 `config/audit-full-cmd` 为 `1` 时才额外存命令前
  300 字节原文。脱敏覆盖常见 token / password / api-key / Authorization / URL
  凭据等模式，但不能保证覆盖所有敏感参数，文档和界面都要提醒分享前检查。
- 审计能追溯；可选的防篡改链（`config/audit-chain=1`）让每条记录带 `chain_seq` /
  `chain_prev` / `chain_hash`，`bin/dsh-audit verify` 可检查改日志、删记录和过期的
  `audit.chain` 状态锚点。链锚点格式为 `<head_seq> <head_hash> <floor_seq>`：
  `floor_seq` 是当前链段还保留着的最早序号，轮转会更新它，用来发现链开头被截断；
  链开启后的无链记录、链锚点丢失/损坏、中间删除、改内容都会失败。关闭防篡改链
  后再开启会开始新链段（`chain_seq=1`、`chain_prev=-`）；开启前的未链历史按
  `config/audit-chain` 的 mtime 判定，不会整份误报，但开启后新出现的无链记录会失败。
  但模块把 root 权限给了 App UID，拿到 root 桥的人也能改 `audit.chain`，所以它不是
  强隔离；提交来源也是自报字段，不能做安全判断。
- 链开启时追加失败不能静默写一条无链记录：`audit_append_chained` 在追加 log 后写
  锚点失败会告警，`audit_job` 只有在前置状态损坏、根本没法生成链记录时才写无链
  后备记录并告警；`audit.verify` 会把这种记录当作链异常。
- `error.log` 仍是可选的异常详细记录（失败任务、stderr、开关在设置页）；审计日志
  是始终存在的结果摘要，二者不要混用，清空异常日志不影响审计日志。
- WebUI 的审计页会按时间顺序合并 `audit.log.1…10` 和当前 `audit.log`，再截取最后
  64 KB；它不修改日志文件。有关键词时，WebUI 会把关键词安全引用后交给 root shell，
  在全部 `audit.log*` 文件里 `grep -F`，最多取最近 200 条 JSON 行，再在前端套用状态
  筛选；复制只复制当前筛选和搜索命中的内容。搜索不是对全部历史做索引，只保证覆盖
  当前保留的所有审计文件。状态里的 `audit_size` 是所有轮转文件的总大小。

## 只读分区 Overlay 的启动保护

- `post-fs-data.sh` 在挂载暂存文件前先写 `overlay/pending`；每次开机都会重新确认。
  `boot-confirm.sh` 最多等 600 秒看 `sys.boot_completed` 是否变成 `1`，确认成功就删
  `pending`，超时则写 `overlay/pending.timeout` 并留给下次开机处理。
- 下次开机如果看到 `pending`：有 `pending.timeout` 就记原因 `timeout`，否则记
  `interrupted`（没等确认就重启/断电）。当前 `manifest` 改名为
  `manifest.disabled.<epoch>`，整批暂存不再挂载。
- 每次触发都会递增 `overlay/boot-guard.count`，并把 `epoch reason disabled_count`
  写进 `overlay/last-guard`，同时追加到 `overlay/boot-guard.history`（保留最近 200
  行）；停用清单只保留最近 20 份，计数不随清理丢失。状态页读取这些字段显示状态、
  次数和最近原因；维护页的「启动保护记录」卡片读取历史 + 停用清单（最近 20 份），
  可以手动清理清单和历史，但不重置累计次数。没有新字段时用 `manifest.disabled.*`
  兜底。
- `lib/worker-sync.sh` 的 `confirm_overlay_boot` 在 worker 启动和每 60 秒的轻量维护时检查：只要
  `pending` 还在且 `sys.boot_completed=1`，就清掉 `pending` / `pending.timeout` 并
  在 `boot.log` 记 `boot confirmed (late)`。这解决 `boot-confirm.sh` 超过 600 秒才
  看到启动完成或没跑起来时，下一次开机误停用整批暂存的问题。
- 启动保护的改动不要动挂载顺序和安全边界；`boot-confirm.sh` 只做确认，不负责挂载。

## 后台 worker 日志轮转

- 配置文件 `config/worker-log-kb`（64–16384 KB，默认 1024），WebUI 设置页可改。
- worker 启动时检查一次，主循环每 60 秒的轻量维护里检查一次；`worker.log` 达到上限
  就 `mv` 成 `worker.log.1`（覆盖旧文件），再重新打开 `worker.log` 继续写。只保留
  一份旧日志，非法配置回退到 1 MB。轮转只影响 worker 自身的运行日志，不动任务输出、
  异常日志或审计日志。

## 后台空闲省电（v3.12.0）

- 没有任务时 worker 必须阻塞等待，不能定时轮询。`start_wake_helpers` 用
  `$STATEDIR/worker.wake` FIFO 和系统自带的 `/system/bin/inotifyd` 监听
  `queue/`、`queue-chroot/` 的创建 / 移入事件；主循环用
  `read -r -t "$MAINT_INTERVAL" ... <&3` 等事件或 60 秒超时。不要恢复每 0.1 秒
  的 `sleep` 轮询，也不要每 5 秒重装加速入口。
- 60 秒超时只做轻量维护：`run_worker_maintenance` 每次都只做内容不变的 accel 标记
  刷新（`read` 内建）、启动保护确认、worker 日志轮转（一次 `stat`）和
  `worker.maint` 标记；完整同步（客户端/prompt、chroot 探活、加速 shim、安全自检）
  只在 rootfs 或模块文件签名变化、或关键文件缺失时运行。签名由一次 `stat` 取
  `node`/设备号/inode/大小/mtime 写入 `maintenance.stamp`，平时用内建 `read` 比对。
  已完成任务记录只在启动和每完成 20 个任务时清理，不再每 30 秒全量 `du`。
- 加速 shim 安装由 `$STATEDIR/accel-install.stamp` 记下 rootfs 指纹和模块相关文件
  的大小/mtime；启动、rootfs 变化或模块文件变化时 `ensure_accel_shims` 才运行
  `accel-install.sh`。chroot 任务执行前如果发现标记过期会先 `maintain_chroot_ready`
  修复再判断，所以不依赖高频后台探活。
- 没有 `inotifyd` / `setsid` 或监听 helper 启动失败时，自动退回每秒一次的轮询，
  队列协议和客户端不需要改。监听 helper 必须在自己的进程组里，启动前关闭 worker /
  supervisor 锁 fd 和 wake FIFO fd；停止时先按 `worker.wake.pid` 校验命令行里的
  `dsh-wake-helper` 再终止，避免 PID 复用误杀。
- 任务运行期间也不能用每 50ms 一次的 `sleep`/`date`/两次 `stat` 轮询：worker 启动时
  用 `open_monitor_tick` 建好 `worker.tick` FIFO（fd 4），`monitor_sleep` 用内建
  `read -t` 等待；超时用 `monitor_deadline` + 内建 `SECONDS` 比较；输出上限用一次
  `stat -c %s` 同时查 stdout/stderr。job 和 wake-helper 子进程要显式关闭 fd 4。
  刚开始 200ms 用 10ms tick、到约 1 秒前用 20ms、之后稳定到 50ms；输出检查约
  100ms 一次。这样短任务不会被 50ms 睡眠拖慢，长任务仍保持低 CPU，也不会为每个
  tick 启动多个子进程。
- 这些约束由 `tests/worker-idle-wake.test.js`、`tests/worker-units.test.js` 回归
  （唤醒 helper 启停、加速入口条件安装、维护签名快路径、主循环不能出现
  `sleep 0.1`、任务监控不能出现 `sleep 0.05`/`date` 轮询）。真机验收用
  `tests/device-idle-check.sh`（60 秒，默认阈值 0.2%
  单核；也检查是否退回轮询）。

## 任务关键路径与提示词热加载（v3.17.0）

- 任务校验先用内建 `-L`/`-e`/`-f` 检查类型，再用一次 `stat -c '%s %n'` 批量取大小，
  不再为每个控制文件各起一个 `stat`；`tests/worker-units.test.js` 断言一次校验只
  调用一次 `stat`。
- 任务完成后先把 `audit-pending` 标记写进任务目录并发布到 `done`，再写审计记录；
  客户端先拿到结果。worker 启动时 `audit_pending_jobs` 会补写崩溃留下的 pending
  记录，避免丢审计。
- chroot app 任务能拿到 App 的 SELinux 域时，helper 在 setuid/setgid 之后切到该域；
  `chroot-run.sh` 先把暂存脚本/env chcon 成 rootfs 上下文。切换成功时跳过整棵
  rootfs 的 `find -newercm` 归属/上下文扫描；拿不到域或 chcon 失败时自动退回原来的
  清理路径。root 模式仍按原行为恢复属主和上下文。
- `fix-fake-links.sh` 的 rootfs 指纹合并成一次 `stat`；没有临时文件时不调用 `date`。
- 系统提示词插件正文是 `root/.dsh/root-bridge-prompt/index-v2.js`，提示词正文是同目录
  `prompt.txt`；插件每次组装系统提示词时读取 `prompt.txt`，所以改提示词不用重启
  DSH 引擎。旧 `index.js` 引用会原地换成 `index-v2.js`（同时换 id），靠 DSH 的 profile
  热加载接管。首次安装或升级后如果新对话里仍没有提示词，再重启一次引擎。
- `client/accel-policy` 增加常见编译器（gcc/g++/cc/c++/clang/clang++/rustc/javac/
  tsc/gradle/mvn）；交互命令、`--help`/`--version` 和轻量 git 仍留在 proot。

## 安全模型与威胁边界（v3.13.0，v3.16.0 补充）

- **信任来自哪里**：root 桥让 App UID 可以提交任意 root 任务，这是功能前提，不是
  漏洞边界。通道目录在 app 私有目录、0700，只有 App UID 和 root 可访问；提交来源
  `source` 是自报字段。
- **自动探测只认身份**：`lib/paths.sh` 自动探测只接受 `DSH_TRUSTED_APP_PACKAGES`
  里的 DSH Go 包名；`rootfs` 和 `rootfs/root` 存在只是可用性检查，不是身份证明。
  其他应用在自己的 `files/runtime` 下伪造目录会被忽略，worker 不会把通道
  chown 给未受信任的 UID。改包名的版本必须显式配置 `config/app-package` 或
  `config/app-data-dir`。DSH Go 有两种运行模式：tawcroot/Direct 会创建
  `runtime/dev-view`，经典 proot 没有；两种模式都必须支持，不能把 `dev-view`
  当成候选的必要条件。
- **输入校验**：worker 执行前检查 job 文件不是符号链接、类型正确；脚本 ≤ 1 MiB、
  env ≤ 1 MiB、元数据 ≤ 64 KiB、txn payload ≤ 128 MiB（`DSH_ROOT_*_MAX_BYTES`
  可调），超限按无效任务拒绝。worker 重启恢复时也先校验排队任务，再清理所有
  控制文件的符号链接，最后才写 `rc`/`stderr`；运行中任务的 `pgid` 只接受合理范围
  且不会杀掉 worker 自己的进程组。它防误操作和明显异常输入，不是沙箱。
- **chroot root 模式**：默认保持原有行为；在 `config/chroot-root-allow` 写入非注释
  的命令前缀后，root 模式只执行单行、不含分号、管道、后台符号、反引号、
  `$(`、重定向等 shell 控制符且前缀匹配的脚本。启用白名单时，脚本文件必须先按
  `stat` 大小检查，超过 4096 字节直接拒绝，**不能**只检查截断后的前缀（超过截断
  长度的内容可夹带控制符）。启用白名单时，root 模式 chroot 不再 source 任务提交的
  env 文件，只保留最小 PATH/HOME 和 `DEBIAN_FRONTEND=noninteractive`，避免 env
  成为绕过脚本检查的入口。shell 白名单无法覆盖所有绕过方式，只作为可选收紧开关。
- **rootfs 自检**：`security_self_check` 在启动和完整维护时检查客户端脚本（root:root
  755）、lib（root:root 644）、加速 shim（App UID 755）、prompt（App UID 644）和
  模块自带 helper（root:root 755）的属主、权限和上下文，结果写入
  `security.state`；只检查模块管理的文件，不遍历整个 rootfs。
- **rootfs 程序不再先于降权执行（v3.16.0）**：chroot 的 chroot/setuid/capset 由
  `bin/dsh-chroot-helper` 完成，降权前不执行 rootfs 的 `setpriv`、`env` 或
  `readlink`；root 模式用 seccomp 禁止 ptrace 等进程操作，并把父 shell 设为不可
  dump。rootfs 里的 bash 仍在降权后执行，root 模式仍是 UID 0，不是强沙箱；
  PID/user namespace 在测试机不可用，不能作为隔离前提。
- **app 模式 chroot 的 SELinux 域**：helper 在 setuid/setgid 之后尝试切到 App
  进程的 SELinux 域；只有域里的类别后缀和 rootfs 目录一致时才切。切域成功时任务
  新建的文件直接带正确上下文，worker 跳过整棵 rootfs 的 chown/chcon 扫描；切域或
  暂存文件 chcon 失败会自动退回旧路径，worker 仍会清理。root 模式不切域。
- **审计**：默认只记摘要和哈希；可选防篡改链能发现日志内容被改、缺链字段、记录被
  删、链开头被截断、链状态/锚点不一致以及链开启后的无链记录；正常轮转更新保留
  下限，关闭再开启按链段处理。拿到 root 的人可以同时重写 `audit.chain`，且旧审计
  日志可能因轮转消失；它面向个人自用留痕，不是对外审计证据。
- **其他**：模块脚本不联网；WebUI 通过 SukiSU root shell 执行；Chroot 使用私有挂载
  命名空间，但不挂宿主 `/proc`、`/sys`；启动保护只覆盖模块能运行的情况，系统起不来
  仍需救砖。WebUI 的清理、回滚、重启后台、取消任务等破坏性操作保留二次确认；
  智能体侧 root 命令仍保持自动执行，避免破坏日常使用流程。

## 权限收紧和 umask（v3.16.0）

- `service.sh` / `watchdog.sh` / `post-fs-data.sh` / `boot-confirm.sh` / `action.sh`
  使用 `umask 077` 创建日志和状态文件。`dsh-rootd.sh` 自己显式 `umask 022`，因为
  队列里的 stdout/stderr 文件必须能被 App UID 读取；不要改成 077。
- `harden_state_permissions` 在 worker 启动和完整维护时把状态目录、`config/`、
  `overlay/`、`backups/`、`transactions/` 设为 0700，把状态目录顶层普通文件设为
  0600。不要递归改 `overlay/files/` 或事务备份文件的权限：暂存文件和回滚备份要
  保留目标原来的 mode。worker 日志轮转后也会补 `chmod 0600`。
- `ulimit -f` 在 mksh/bash 以 512 字节块计数，`lib/worker-job.sh` 用
  `JOB_FILE_LIMIT_KB * 2` 换算；默认 524288 KiB 对应 512 MiB。任务开始时读取
  `config/file-limit-kb`（1024-16777216 KiB），非法值回退默认；不需要重启 worker，
  新任务生效。
- 卸载脚本重写 `cordis.patch.yml` / `AGENTS.md` 时必须保留原来的属主、权限和
  SELinux 上下文（`apply_ref_meta`）；临时文件已继承相同上下文时跳过 chcon。

## 路径兼容与自动探测

- 不要在业务逻辑里写死 DSH Go 包名、`/data/user/0/...`、`profiles/web` 或
  `/data/adb/ksu/bin/busybox`。路径统一走 `lib/paths.sh`；身份识别的唯一例外是
  `lib/paths.sh` 里的 `DSH_TRUSTED_APP_PACKAGES` 受信任包名清单：
  - DSH Go 应用目录：`DSH_ROOT_APP_DATA` > `config/app-data-dir` >
    `config/app-package` > 自动扫描 `/data/user/0/*/files/runtime`（要求 `rootfs`
    和 `rootfs/root` 存在，且包名在受信任清单里；只有一个受信任候选才会自动采用）。
    其他应用的目录直接忽略，不算候选；多个受信任候选时必须配置，不能随便挑一个。
    tawcroot/Direct 模式有 `runtime/dev-view`，经典 proot 模式没有；两种都必须兼容。
    新增官方 DSH Go 包名时更新这个清单；改过包名的版本走 `config/app-package`。
  - dev-view：`DSH_ROOT_APPDIR` > `config/dev-view-dir` > 应用目录推导；
    只用于定位旧版通道并在升级时迁移，不再是候选的必要条件。
  - rootfs：`DSH_ROOT_ROOTFS` > `config/rootfs-dir` > 应用目录推导。
  - 通道：固定放在 `$ROOTFS/root/.dsh-root.v3`（Ubuntu 环境内
    `/root/.dsh-root.v3`），两种模式都看得见；旧版 dev-view 通道在新通道不存在时
    由 `migrate_legacy_channel` 整体搬过去，两边都有时不覆盖、不删旧目录。
  - busybox：`DSH_ROOT_BUSYBOX` > `config/busybox` > 常见 root 管理器路径 >
    `command -v busybox`。
- worker 启动时解析路径；找不到候选时每 2 秒重试并写一条日志，不静默空转。
  service/watchdog/action/chroot-run/uninstall 都从 `lib/paths.sh` 取 busybox 或路径。
- 状态目录提供稳定符号链接：`channel`、`rootfs`、`busybox`。WebUI 和
  `bin/dsh-done-clean` 使用这些别名，不依赖包名或具体安装路径；worker 每次
  `setup_channel` 和 service/watchdog 启动时刷新。`uninstall.sh` 先读别名再回退
  自动探测，探测不到时跳过 rootfs/通道清理，不能误删 `/root` 等宿主路径。
- 系统提示词插件安装到所有存在的 `$ROOTFS/root/.dsh/profiles/*/cordis.patch.yml`；
  插件正文是 `root/.dsh/root-bridge-prompt/index-v2.js`，提示词正文是同目录
  `prompt.txt`。插件在组装系统提示词时读取 `prompt.txt`，升级提示词文本不用重启
  引擎；旧 `index.js`/旧 id 的引用会原地改成新 id 和新路径，让 DSH 的 profile 热加载
  替换掉旧插件。profile 目录和已有 `cordis.patch.yml` 的 mtime 都纳入
  `maintenance_signature()`，新建 profile 或新建/修改 profile 配置都会触发完整维护。
- DSH Go 新建 profile 时，`cordis.patch.yml` 的模板是注释加一行顶层 `[]`。给 patch
  追加 `- insert:` 前必须先删除这行，否则 YAML 会变成“空数组文档后面又跟列表项”，
  DSH 会在启动时直接报 `failed to parse overlay ... YAMLParseError`。安装逻辑要识别
  `[]`、`[ ]`、`[] # 注释` 这些写法；如果用户只是把提示词条目注释掉并保留 `[]`，
  不要误删成空文件。卸载时只按 `- id: dsh-root-bridge-prompt(-v2)?` 和相邻的
  `name: .../root-bridge-prompt/index(-v2)?.js` 两行删除，不能整块删 `- insert:`，
  因为 DSH 可能把其他插件行（例如 MCP 服务器）追加进同一个 insert 列表；删完后如果
  只剩注释/空白，要补回 `[]`。
- 新增 profile 或路径变化后，能自动处理就自动处理；需要手动覆盖时只改
  `STATEDIR/config/` 下的文件，不改脚本。

## 界面文案约定（v3.14.0）

- 不要在页面顶部放长说明块（会挤下面卡片、占上下距离）；也不要靠改边距/间距硬塞内容。
  页面/卡片说明放在标题旁的 `.info-btn`（`data-help="help-xxx"`），点开用 `infoModal`
  显示；详细内容集中在 `#helpSources` 的隐藏节点里，按钮只占标题行内高度。
- 设置项只留一行短 `.hint`；完整的「作用 / 影响 / 建议」放进 `#helpSources` 的
  `help-xxx` 节点，由标题旁的问号打开。改设置前用户要能知道它影响任务、日志还是只影响外观。
- 新增 `data-help` 时必须同时在 `#helpSources` 建对应 id（带 `data-title`）；`infoModal`
  由 `openInfoHelp` / `closeInfoHelp` 控制，点击遮罩或关闭按钮收起。
- 状态项显示名用大白话（命令执行器、自动重启、root 权限、加速（普通/装包）、异常日志、
  开机保护、命令超时、待生效改动），元素 ID（`stWorker` 等）不要改；帮助里保留
  原术语对照（如 Chroot app/root、启动保护/暂存修改），方便和老文档对照。
- 日志/维护/关于页保留影响提示（如「清理事务备份会删掉回滚所需旧备份」「暂存重启后才
  生效」）；状态页的「看不懂？点这里看状态说明」会跳到关于页并展开帮助。
- 审计日志页的「校验链」调用 `AUDIT_CHAIN_VERIFY_CMD`，禁用/启用两条分支由
  `tests/webui-persistent-shell.test.js` 覆盖。
- 审计/异常日志都按最新在上渲染（`parseAuditEntries` 反转、`renderErrorLog` 反转），
  加载后滚动到顶部。**状态自动刷新只更新状态，不能在 `refreshStatus` 里重渲染或重读
  日志**，否则用户上下翻看时会被 5 秒定时器拉回顶部；日志只在点刷新/切换标签时重读。
  `tests/webui-log-render.test.js` 有对应回归断言。

## 取消正在运行的任务

- WebUI 状态页在 `run_job` 非空时显示「取消任务」，二次确认后由 root shell 在
  `$CHAN/running/<jobid>/cancel` 写标记；同一个 worker 的运行监控循环看到标记后
  终止当前进程组，退出码 143，审计 reason 为 `cancelled`，异常日志 reason 为
  `cancelled`。取消不是并发，仍然只有一个 worker 在跑当前任务。
- 取消只处理正在运行的任务，不删除排队任务；任务刚好结束时写标记无害，后续会按
  原有结果收尾。

## 任务超时字段

- `deadline`（绝对秒）用于 WebUI 测试、事务动作和 chroot 任务，排队时间也计入；过期
  的排队任务不会执行。
- `timeout`（秒）用于 `dsh-root` 和 `dsh-apply`，worker 真正开始执行时才换算成
  deadline；排队不消耗 root 命令自己的执行超时。
- chroot 超时默认读 `$CHAN/chroot-timeout`（WebUI 设置，缺省 3600 秒），单次可用
  `DSH_CHROOT_TIMEOUT` 覆盖；配置缺失或非法时回退 3600 秒。WebUI 同时写
  `config/chroot-timeout`，worker 在组装通道和维护时把它镜像到 `$CHAN/chroot-timeout`。
- 长任务可用 `--detach` 或 `DSH_JOB_DETACH=1` 提交，客户端立即返回 `job=<id>` 和退出码
  0；worker 仍然单任务串行，超时和排队规则不变，之后用 `dsh-root --status <id>` 查询。
- 客户端等不到结果会返回退出码 125 并打印 job 号，可用 `dsh-root --status <id>`
  继续查；排队中的任务稍后仍会执行，不要重复提交同一个任务。

## 回归测试

需要 Node.js 18+、Python 3（打包脚本和它的测试）；Android shell 相关检查需要
`mksh` 和 `shellcheck`（Ubuntu：`apt-get install -y mksh shellcheck`）：

```sh
sh tests/run-all.sh
```

`tests/run-all.sh` 会自动做 `node --check webroot/app.js`、版本检查、shell 语法/lint
和全部 `tests/*.test.js`；新增测试放进 `tests/` 就会自动带上，不用改 CI 列表。
CI 会在 runner 上编译一个原生 helper，通过 `DSH_TEST_HELPER` 传给
`tests/fake-links-cache.test.js`，并设置 `DSH_TEST_REQUIRE_HELPER=1`：helper
不可用时该测试直接失败，不会再静默跳过 helper 断言。手机 proot 里不允许创建
symlink 时，`fake-links-cache` 会自动通过 `dsh-chroot` 重跑一次；`dsh-chroot`
不可用会明确报错，不会静默跳过。

真机端到端检查（在手机 proot 里运行，使用真实通道）：

```sh
bash tests/device-live-check.sh
DSH_DEVICE_TEST_RESTART=1 bash tests/device-live-check.sh   # 包含杀 worker + watchdog 重启恢复
```

空闲测量脚本在 Android root shell 里跑（把脚本路径换成 rootfs 里的绝对路径）。
如果通过 `dsh-root` 调用，脚本会检测到自己在桥任务里，自动在后台脱离 job 测量，
结果写到 `/data/local/tmp/dsh-idle-check.out`（可用 `DSH_IDLE_OUT` 指定路径）：

```sh
sh /path/to/tests/device-idle-check.sh 60
# 通过 dsh-root 调用时等任务返回后读取结果：
cat /data/local/tmp/dsh-idle-check.out
```

测试会从 `webroot/app.js` 提取实际的 WebUI shell 命令，在**同一个长期存活的
`/bin/sh`** 中逐条执行，并验证：

- 命令退出码正确，且执行完命令后 shell 仍然存活
- 状态读取
- 保存超时（成功与参数非法）
- 保存任务记录保留条数 / 占用上限（成功与参数非法）
- 异常日志开关（成功与写入失败）
- 异常日志读取与清空
- Overlay 明细与最近事务列表命令
- 任务记录统计与按保留数量 / 占用上限清理（含保留最近任务、超限时从最旧开始删）
- 重启通道、检查更新命令的包装
- 测试 Root 通道命令的超时与通道缺失分支
- 审计日志保存配置、读取与清空命令、状态里的 root 探活/审计字段
- 审计日志合并轮转旧文件、全文件搜索命令、状态里的运行中任务字段、启动保护计数/原因字段
- 启动保护的确认、超时、中断、迟到确认、历史记录、计数、旧停用清单清理（`boot-guard.test.js`）
- worker.log 阈值、非法配置回退、动态调整和留一份旧日志（`worker-log-rotate.test.js`）
- 事件唤醒 helper 启停、加速入口按条件安装、主循环不再 0.1 秒轮询（`worker-idle-wake.test.js`）
- 维护签名快路径、rootfs 指纹、job 输入校验/大小限制/一次批量 stat、队列优先级、chroot root 白名单（含 4096 字节边界及启用标记）、重启恢复不跟随控制文件符号链接、audit-pending 补审计（`worker-units.test.js`，mksh）
- DSH Go 应用目录/busybox 探测、配置和环境变量覆盖、状态路径别名、多 profile 提示词注入（`path-discovery.test.js`）
- 普通 proot 无 `dev-view` 时的通道位置、旧 dev-view 通道迁移、客户端新旧路径兼容（`channel-path.test.js`）
- 提示词插件动态读取 prompt.txt、文件更新后无需重新加载（`prompt-plugin.test.js`）
- 审计 hash 链、校验命令、篡改或状态锚点不一致检测（`audit-chain.test.js`）
- 版本号在所有运行时/文档位置一致及 `set-version.js`（`version-consistency.test.js`）
- mksh/bash 语法与 shellcheck 错误级检查（`shell-syntax.test.js`）
- watchdog 状态目录自愈（`worker-units.test.js`）、审计链校验按钮的禁用/启用分支（`webui-persistent-shell.test.js`）
- 状态页取消命令、维护页启动保护详情/清理命令
- 晚起 App 附加组探测、组指纹、chroot 标记失效和 App SELinux 域匹配（`app-groups.test.js`）
- `dsh-run --root` 强制 chroot、参数冲突、chroot 内拒绝（`dsh-run-proot.test.js`）
- 事务 `prepared` 状态对账、回滚途中崩溃、冲突保留备份、delete 前复核、事务号碰撞和 payload 上限（`txn-reconcile.test.js`）
- 客户端 `--detach`/`DSH_JOB_DETACH` 提交、chroot 超时配置和 `DSH_CHROOT_TIMEOUT` 覆盖（`client-detach.test.js`）
- 卸载重写文件保留属主/权限（`uninstall-ownership.test.js`）
- 审计链缺链字段、锚点丢失、链开头截断、关闭再开启链段、轮转更新下限（`audit-chain.test.js`）
- chroot 降权边界静态检查（`chroot-boundary.test.js`）
- 真机：附加组与 `/sdcard`、`dsh-run --root`、ptrace 被禁止、事务对账、重启恢复和可回滚

CI 工作流 `.github/workflows/webui-tests.yml` 在每次 push（main）和 PR 时都会
自动安装 mksh/shellcheck 并运行上述测试，不再按路径过滤，避免漏掉生命周期脚本。
发布涉及 WebUI 的版本前，必须本地跑通。

命令/子命令的自动调度规则只维护在 `client/accel-policy`；新增命令时改这一张表，
安装器会按它生成 shim 名单，运行时分类器和 `dsh-run` 也读取同一张表。`python` /
`python3` 行使用 `module` 规则：只有 `-m <模块>` 且模块在允许列表里才继续判定，
`pip` 等模块再复用同名策略行；普通脚本、`-c`、`--help` / `--version` 留在 proot。
`dsh-accel-shim` 对 Python 只做 `-m` 快速筛，避免给普通 Python 调用增加分类开销。

## 真机验收清单

涉及 WebUI 的修改，发布前必须安装到手机并实际打开
SukiSU → 模块 → DSH Root Bridge → WebUI 确认：

- [ ] 页面版本号与 `module.prop` / Release 一致
- [ ] 底部导航五个页面可以切换，重新打开仍停留在上次页面
- [ ] 日志页默认显示上次选择的审计/异常标签，切到另一标签不用上下找卡片；设置页「常用 / 外观 / 日志与保留」三个标签能切换并记住选择；底部导航不覆盖页面内容；状态页常见内容尽量一屏显示
- [ ] 状态卡：uid=0、SELinux 上下文、worker / supervisor、通道目录、超时
- [ ] 「重启通道」二次确认后 worker 恢复运行
- [ ] 「测试 Root 通道」显示 `uid=0(root)`（上下文随 root 管理器；SukiSU 通常是 `u:r:ksu:s0`）
- [ ] 测试结果可以复制
- [ ] 状态读取失败时显示“未知/过期”，不会保留绿色状态
- [ ] 超时保存、异常日志开关、清空日志（页面内二次确认）
- [ ] 保存 Chroot 超时（1–86400 秒）和单文件上限（1024–16777216 KB）成功后设置页同步，非法值被拒绝；超时后新提交的 chroot 任务按新值生效，单文件上限对后续任务生效（用 `python3 -c 'import resource; print(resource.getrlimit(resource.RLIMIT_FSIZE)[0])'` 核对）
- [ ] `dsh-root --detach` / `dsh-chroot --detach` / `dsh-apply --detach` 立即输出 `job=<id>` 并返回 0，`dsh-root --status <id>` 能查到结果；`DSH_JOB_DETACH=1` 等效，非法值退出 2 且不提交任务；后台任务运行期间其他任务仍排队
- [ ] 任务记录保留条数（20–2000）和占用上限（20–2000 MB）保存成功，状态页能同步；非法值被拒绝
- [ ] 主题切换（跟随系统 / 浅色 / 深色）立即生效并持久化
- [ ] 维护页：有 staged 文件时才显示 Overlay，能撤销；最近事务可以展开并回滚
- [ ] 关于页：版本、作者、项目主页、更新日志、检查更新、打赏作者（支付宝 /
  微信二维码能正常显示）和帮助说明
- [ ] 自动刷新状态、复制诊断
- [ ] 维护页包含任务记录卡片（显示已完成数量和占用），没有「Worker 日志」面板
- [ ] 修改过的失败路径也在真机上触发过一次
- [ ] WebUI 状态页分开显示「Chroot（app）」和「Chroot（root）」，root 探活失败时显示失败原因，app 模式仍可用
- [ ] root 探活失败时自动 `apt` / `dpkg` 留在 proot 并提示“root 加速不可用，装包可能失败”；`dsh-chroot --root` / `dsh-run --chroot --root` 报清楚原因
- [ ] root 探活通过时 `dsh-chroot --root 'id'` 返回受限 root；探活没有挂载宿主 `/proc`、`/sys`
- [ ] `dsh-chroot 'id -G'` 包含 App 的附加组、`ls /sdcard` 可读；App 进程晚于 worker 启动后也会补齐（重启 worker 验证）
- [ ] `dsh-run --root -- 'echo $DSH_CHROOT_ACTIVE'` 输出 1；`--proot --root` 报参数冲突；受限 root 里 ptrace 父进程失败，`userfaultfd` / `bpf` / `perf_event_open` / `keyctl` / `io_uring_setup` / `open_by_handle_at` / `unshare` / `setns` 返回 EPERM
- [ ] rootfs 里的 `/usr/bin/setpriv` 临时替换后，新的 chroot 任务不会再执行它（真机手工验证后恢复原文件）
- [ ] 成功 / 失败 / 超时 / 排队过期 / worker 重启恢复的 root、chroot、txn 任务都能在审计日志查到；`done` 清理后历史仍在
- [ ] 审计日志默认不含环境变量、stdin、文件内容和敏感命令原文；打开完整命令开关后才出现原文；文件权限 0600
- [ ] 调整审计日志大小上限和轮转份数后旧文件正确轮转、超出的旧份被删除；WebUI 审计日志可过滤、搜索、复制、清空，轮转后的旧记录仍显示
- [ ] 状态页显示当前任务类型、模式、job 号和已运行时间（空队列时不显示）
- [ ] 运行中状态页出现「取消任务」，二次确认后任务结束、审计 reason=`cancelled`、退出码 143
- [ ] 启动保护状态显示正常 / 等待确认 / 已启用 / 上次已停用，触发过时显示次数、最近时间、原因和停用文件数；用临时占位文件触发一次，不实际挂载系统文件
- [ ] 维护页「启动保护记录」显示最近 20 份停用清单路径，清理后清单消失但累计次数还在
- [ ] `worker.log` 超过设置上限后轮转为 `worker.log.1`；修改设置下一次检查生效；非法值拒绝保存
- [ ] 审计搜索能搜到 64 KB 窗口之外的旧记录（用临时旧审计文件验证），最多显示 200 条；普通刷新仍显示最后 64 KB
- [ ] 直接 `python3 -m pip install` / `python3 -m pytest` 会进 chroot；`python3 -m pip list`、`python3 script.py`、`-c`、`--version` 留在 proot；`dsh-run 'python3 -m pip install ...'` 同样正确
- [ ] chroot 空任务固定开销与改动前对比有下降（至少复测 5 次记录范围）
- [ ] 自动加速开关能立即写状态并在 worker 同步后生效；关闭时重命令不创建 chroot 任务
- [ ] 在 proot 里执行 `dsh-chroot 'id'` 返回 App UID；`dsh-chroot --root 'id'` 在受限 root 环境返回 0
- [ ] chroot 与 proot 共用文件；新建文件的属主是 App UID，SELinux 上下文与目录一致
- [ ] `apt-get -s install hello`、`dpkg -i` 本地测试包可走自动 root chroot；结束后属主/上下文恢复
- [ ] 交互终端、管道输入、`DSH_ACCEL_DISABLE=1`、关闭自动加速时不切 chroot
- [ ] chroot 任务超时后进程组、临时文件、挂载命名空间都清理干净
- [ ] DSH Go 的 `tawcroot:link:*` 伪硬链接在 chroot 任务前可还原，Git 仓库在 proot 与 chroot 都能读
- [ ] 连续执行 chroot 任务时，伪硬链接缓存会跳过未变化的重复扫描；新增/更新的 tawcroot 元数据、tawcroot 崩溃恢复状态或 rootfs 被替换后会重新扫描（不再依赖 TTL/boot_id）
- [ ] worker 启动和探活不会做全盘伪硬链接扫描；第一次 chroot 任务才修复，探活只修 `/bin/sh`、`bash`、`id`、`ls`、`dpkg` 等自身用到的路径
- [ ] 大 rootfs 下由 `bin/dsh-chroot-helper fix-links` 批量转换；helper 不可用时仍能回退 shell，且不留下 marker.tmp、临时链接列表或 `.dshfix.*`
- [ ] 把「改动备份最多保留」改小后，旧 committed / rolled_back / aborted 记录会自动清理；failed / prepared / rollback_failed / conflict 记录保留
- [ ] 事务运行期间点「重启后台」会被挡住并显示 job 号；等事务结束再重启；启动时 `prepared` 事务按目标哈希对账，恢复出的 committed 可以回滚
- [ ] 卸载后用 App UID 仍能原地写 `cordis.patch.yml`（属主/权限/上下文没变成 root）
- [ ] 把任务记录保留条数改小后，旧任务自动清理；维护页「清理旧任务记录」二次确认后立即清理，数量和占用刷新正确
- [ ] 维护页「清理事务备份」二次确认后立即按当前保留数量清理一次，数量刷新正确
- [ ] 卸载模块后 `.dsh-root.v3` 通道目录被清理，`transactions/` 仍保留
- [ ] 空闲时 worker 不再 0.1 秒轮询、CPU 接近 0，提交 root / chroot 任务能立即唤醒；`inotifyd` 退出或不可用时能重启监听或退回每秒轮询
- [ ] 运行 `tests/device-idle-check.sh 60`（直接 root shell，或通过 `dsh-root` 后读 `/data/local/tmp/dsh-idle-check.out`）：唤醒方式为 `event`，单核占比低于 0.2%，维护没有频繁起子进程
- [ ] 运行 `tests/device-live-check.sh`（可选加 `DSH_DEVICE_TEST_RESTART=1`），单 worker、超时、取消、chroot/proot、附加组和 `/sdcard`、`dsh-run --root`、ptrace 边界、job 输入限制、审计链校验、chroot root 白名单（含超长命令）、文件事务 replace/rollback/delete/stage/unstage/对账、安全自检、worker/watchdog 不在 App cgroup、重启恢复全部通过
- [ ] 手工验证路径兼容：状态目录的 `channel`/`rootfs`/`busybox` 别名指向正确；删除空的 `queue-chroot` 后提交一个 root 任务，目录能自动重建；新增一个带 `cordis.patch.yml` 的 profile 后，完整维护（或重启 worker）会给它补上提示词插件
- [ ] 浅色和深色主题都实际打开看一遍：顶部标题、状态条、底部导航与背景协调，文字/状态色/心跳线清晰
- [ ] 状态页显示事件唤醒 / 维护间隔 / 上次维护时间 / 安全自检正常；设置页可开关「审计日志防篡改链」，开启后 `dsh-audit verify` 通过，改一行日志会报错
- [ ] job 输入校验和大小限制生效（符号链接脚本、超大脚本被拒绝并写清原因）；`chroot-root-allow` 配置后不匹配的 root chroot 命令被拒绝，且启用白名单时在 env 文件中塞命令不会执行
- [ ] 带 `stderr` 符号链接的排队任务在 worker 重启恢复时被判为无效，目标文件不被追加内容
- [ ] rootfs 自检：受管文件正常时显示正常；人为改坏一个受管文件权限或属主后能显示告警
- [ ] 状态页、设置项、日志/维护/关于页的说明文案可读；点「看不懂每一项是什么意思？」能跳到帮助；「校验链」按钮的提示和结果正确
- [ ] 删除状态目录后（测试环境）watchdog 能自动重建目录并拉起 worker

只跑 `dsh-root`、Node 测试或模拟 `ksu` 不算完整验收；必须在真实模块 WebUI
里确认页面行为。

## 发布前检查

- [ ] 更新版本号：`module.prop`、`update.json`、`README.md`、`customize.sh`、
  `webroot/index.html` 徽标，以及 `app.js` / `style.css` 的 `?v=版本号` 缓存参数
- [ ] 优先用 `node scripts/set-version.js vX.Y.Z CODE` 统一更新，再跑 `node scripts/check-version.js`
- [ ] 更新 `CHANGELOG.md`
- [ ] `sh tests/run-all.sh`（`app.js` 语法、版本检查、mksh/bash/shellcheck 和全部 Node 测试；CI 也是这一条）
- [ ] 发布前安装到手机完成真机验收
- [ ] 先提交到 release 分支并推送，等 CI 全绿（打包脚本默认要求工作树干净）
- [ ] 在干净工作树上打包：`python3 scripts/package-release.py`（默认输出到仓库上级目录的 `DSH-Root-Bridge-vX.Y.Z.zip` 和同名 `.sha256`；按 Git 跟踪文件生成清单、固定权限并校验 zip）
- [ ] 核对脚本输出的文件数、SHA-256，确认 `.github/` 没有进包；需要重建时加 `--force`
- [ ] 打 annotated tag、推送 tag，创建 GitHub Release 并上传 zip；确认资产存在后再合 main 并 push
- [ ] 验证 Release 资产 SHA-256、远端 `update.json` 和 purge 工作流
