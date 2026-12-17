# 更新日志

## v3.5

- 修复 WebUI「测试 Root 通道」在 root 正常时仍显示失败：
  - 测试命令不再直接 `exit`，避免杀掉 `ksu.exec` 的 libsu shell 导致 `errno=1`
  - 读取 `/proc/self/attr/current` 时去掉末尾 NUL，并补齐输出换行
- 更新源继续使用 jsDelivr，新增 GitHub Actions 在 `update.json` / `CHANGELOG.md`
  变化后自动清理缓存，避免最长 12 小时的发布延迟
- 文档补充 SukiSU 检查模块更新的触发方式与缓存说明
- `module.prop` 版本升为 v3.5（versionCode 30050）

## v3.4

- 新增模块 WebUI（SukiSU 模块列表「打开」）：
  - 查看 root 通道状态（worker / supervisor / 队列 / overlay）
  - 一键测试 Root 通道
  - 设置默认任务超时（1–86400 秒）
  - 异常日志开关、查看与清空
- `dsh-root` / `dsh-apply` 默认超时可读取通道中的持久配置
- worker 支持按开关记录异常任务日志（失败、超时、输出超限、重启中断）
- `module.prop` 版本升为 v3.4（versionCode 30040）

## v3.3（首个公开发布版本）

- 单 worker 串行 root 通道（FIFO），任务超时自动清理进程组
- 任务只执行一次：worker 重启后不自动重跑未完成任务
- `dsh-apply` 事务式文件修改：备份、保留元数据与 SELinux 上下文、原子替换、SHA-256 校验、失败恢复、按 TXID 回滚
- 只读分区 `stage` + 开机 bind mount + 启动保护（boot guard）
- 自动注入系统提示词 root 规则，新会话自动生效
- 命令输出默认上限 8 MiB，单次 `dsh-apply` 内容上限 128 MiB
