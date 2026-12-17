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

## 回归测试

需要 Node.js 18+：

```sh
node tests/webui-persistent-shell.test.js
```

测试会从 `webroot/app.js` 提取实际的 WebUI shell 命令，在**同一个长期存活的
`/bin/sh`** 中逐条执行，并验证：

- 命令退出码正确，且执行完命令后 shell 仍然存活
- 任务列表为空、已完成任务少于 20 条、超过 20 条、含排队/运行中任务
- 任务详情（存在与不存在）
- 保存超时（成功与参数非法）
- 异常日志开关（成功与写入失败）
- Worker 日志、异常日志读取与清空
- 清理已完成任务
- 测试 Root 通道命令的超时与通道缺失分支

CI 工作流 `.github/workflows/webui-tests.yml` 会在改动 `webroot/` 或 `tests/`
时自动运行这个测试。发布涉及 WebUI 的版本前，必须本地跑通。

## 真机验收清单

涉及 WebUI 的修改，发布前必须安装到手机并实际打开
SukiSU → 模块 → DSH Root Bridge → WebUI 确认：

- [ ] 页面版本号与 `module.prop` / Release 一致
- [ ] 状态卡：uid=0、SELinux 上下文、worker / supervisor、通道目录、超时
- [ ] 「测试 Root 通道」显示 `uid=0(root)` 和 `u:r:ksu:s0`
- [ ] 状态读取失败时显示“未知/过期”，不会保留绿色状态
- [ ] 任务列表在 0 条和少于 20 条已完成任务时都不显示“读取任务失败”
- [ ] 点开任务能看到 stdout / stderr；清理已完成有二次确认
- [ ] 超时保存、异常日志开关、清空日志（页面内二次确认）
- [ ] Worker 日志、自动刷新、复制诊断
- [ ] 修改过的失败路径也在真机上触发过一次

只跑 `dsh-root`、Node 测试或模拟 `ksu` 不算完整验收；必须在真实模块 WebUI
里确认页面行为。

## 发布前检查

- [ ] 更新版本号：`module.prop`、`update.json`、`README.md`、`customize.sh`、
  `webroot/index.html` 徽标，以及 `app.js` / `style.css` 的 `?v=版本号` 缓存参数
- [ ] 更新 `CHANGELOG.md`
- [ ] `node --check webroot/app.js`
- [ ] `node tests/webui-persistent-shell.test.js`
- [ ] `sh -n dsh-rootd.sh uninstall.sh customize.sh`
- [ ] 按上一版相同的文件列表打包 zip，校验 zip 完整性
- [ ] 发布前安装到手机完成真机验收
- [ ] 提交、打 tag、推送，创建 GitHub Release 并上传 zip
- [ ] 验证 Release 资产 SHA-256、远端 `update.json` 和 purge 工作流
