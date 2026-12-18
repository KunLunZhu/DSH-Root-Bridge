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
- 不得增加第二个 worker，不得让 worker 并发处理两个 job，也不得绕过队列直接执行
  root / chroot / txn 任务。
- `queue/` 和 `queue-chroot/` 拆开只用于优先级：先取 `queue/`，为空时才取
  `queue-chroot/`；每轮仍然只执行一个 job。客户端可以同时排队多个任务，但它们不能
  并发执行。
- 原因：root 命令、事务备份和 chroot 共用 rootfs、事务目录、job 目录、SELinux /
  属主清理以及 done 状态。并发会带来文件覆盖写、备份与回滚交错、文件归属竞争和
  队列状态不一致，风险远大于收益。
- 长 chroot 任务运行期间 root 命令会等待，这是单 worker 的刻意取舍。确实需要响应
  root 时，让长任务留在 proot（`dsh-run --proot -- <命令>` 或
  `DSH_ACCEL_DISABLE=1`），不要为此引入并发。

## 任务超时字段

- `deadline`（绝对秒）用于 WebUI 测试、事务动作和 chroot 任务，排队时间也计入；过期
  的排队任务不会执行。
- `timeout`（秒）用于 `dsh-root` 和 `dsh-apply`，worker 真正开始执行时才换算成
  deadline；排队不消耗 root 命令自己的执行超时。
- 客户端等不到结果会返回退出码 125 并打印 job 号，可用 `dsh-root --status <id>`
  继续查；排队中的任务稍后仍会执行，不要重复提交同一个任务。

## 回归测试

需要 Node.js 18+：

```sh
node tests/webui-persistent-shell.test.js
node tests/accel-policy.test.js
node tests/queue-lanes.test.js
node tests/dsh-run-proot.test.js
node tests/fake-links-cache.test.js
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

CI 工作流 `.github/workflows/webui-tests.yml` 会在改动 `webroot/`、`client/`
或 `tests/` 时自动运行上述五个测试。发布涉及 WebUI 的版本前，必须本地跑通。

命令/子命令的自动调度规则只维护在 `client/accel-policy`；新增命令时改这一张表，
安装器会按它生成 shim 名单，运行时分类器和 `dsh-run` 也读取同一张表。

## 真机验收清单

涉及 WebUI 的修改，发布前必须安装到手机并实际打开
SukiSU → 模块 → DSH Root Bridge → WebUI 确认：

- [ ] 页面版本号与 `module.prop` / Release 一致
- [ ] 底部导航五个页面可以切换，重新打开仍停留在上次页面
- [ ] 状态卡：uid=0、SELinux 上下文、worker / supervisor、通道目录、超时
- [ ] 「重启通道」二次确认后 worker 恢复运行
- [ ] 「测试 Root 通道」显示 `uid=0(root)` 和 `u:r:ksu:s0`
- [ ] 测试结果可以复制
- [ ] 状态读取失败时显示“未知/过期”，不会保留绿色状态
- [ ] 超时保存、异常日志开关、清空日志（页面内二次确认）
- [ ] 任务记录保留条数（20–500）和占用上限（20–2000 MB）保存成功，状态页能同步；非法值被拒绝
- [ ] 主题切换（跟随系统 / 浅色 / 深色）立即生效并持久化
- [ ] 维护页：有 staged 文件时才显示 Overlay，能撤销；最近事务可以展开并回滚
- [ ] 关于页：版本、作者、项目主页、更新日志、检查更新、打赏作者（支付宝 /
  微信二维码能正常显示）和帮助说明
- [ ] 自动刷新状态、复制诊断
- [ ] 维护页包含任务记录卡片（显示已完成数量和占用），没有「Worker 日志」面板
- [ ] 修改过的失败路径也在真机上触发过一次
- [ ] WebUI 状态页显示「Chroot 加速：已就绪 / 已关闭 / 不可用」
- [ ] 自动加速开关能立即写状态并在 worker 同步后生效；关闭时重命令不创建 chroot 任务
- [ ] 在 proot 里执行 `dsh-chroot 'id'` 返回 App UID；`dsh-chroot --root 'id'` 在受限 root 环境返回 0
- [ ] chroot 与 proot 共用文件；新建文件的属主是 App UID，SELinux 上下文与目录一致
- [ ] `apt-get -s install hello`、`dpkg -i` 本地测试包可走自动 root chroot；结束后属主/上下文恢复
- [ ] 交互终端、管道输入、`DSH_ACCEL_DISABLE=1`、关闭自动加速时不切 chroot
- [ ] chroot 任务超时后进程组、临时文件、挂载命名空间都清理干净
- [ ] DSH Go 的 `tawcroot:link:*` 伪硬链接在 chroot 任务前可还原，Git 仓库在 proot 与 chroot 都能读
- [ ] 连续执行 chroot 任务时，伪硬链接缓存会跳过未变化的重复扫描；新增/更新的 tawcroot 元数据或超过 TTL 后会重新扫描
- [ ] 把「改动备份最多保留」改小后，旧 committed / rolled_back 记录会自动清理；failed / prepared / rollback_failed 记录保留
- [ ] 把任务记录保留条数改小后，旧任务自动清理；维护页「清理旧任务记录」二次确认后立即清理，数量和占用刷新正确
- [ ] 维护页「清理事务备份」二次确认后立即按当前保留数量清理一次，数量刷新正确
- [ ] 卸载模块后 `.dsh-root.v3` 通道目录被清理，`transactions/` 仍保留

只跑 `dsh-root`、Node 测试或模拟 `ksu` 不算完整验收；必须在真实模块 WebUI
里确认页面行为。

## 发布前检查

- [ ] 更新版本号：`module.prop`、`update.json`、`README.md`、`customize.sh`、
  `webroot/index.html` 徽标，以及 `app.js` / `style.css` 的 `?v=版本号` 缓存参数
- [ ] 更新 `CHANGELOG.md`
- [ ] `node --check webroot/app.js`
- [ ] `node tests/webui-persistent-shell.test.js`
- [ ] `node tests/accel-policy.test.js`
- [ ] `node tests/queue-lanes.test.js`
- [ ] `node tests/dsh-run-proot.test.js`
- [ ] `node tests/fake-links-cache.test.js`
- [ ] `sh -n dsh-rootd.sh uninstall.sh customize.sh fix-fake-links.sh bin/dsh-done-clean bin/dsh-txn`
- [ ] 按上一版相同的文件列表打包 zip，校验 zip 完整性
- [ ] 新增的 `chroot-run.sh`、`accel-install.sh`、`fix-fake-links.sh`、`bin/dsh-done-clean` 和 `client/` 下新文件已包含在 zip 中
- [ ] 发布前安装到手机完成真机验收
- [ ] 提交、打 tag、推送，创建 GitHub Release 并上传 zip
- [ ] 验证 Release 资产 SHA-256、远端 `update.json` 和 purge 工作流
