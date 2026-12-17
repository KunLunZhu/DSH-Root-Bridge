# 更新日志

## v3.5

- 修复 WebUI「测试 Root 通道」在 root 正常时仍显示失败：
  - 测试命令不再直接 `exit`，避免杀掉 `ksu.exec` 的 libsu shell 导致 `errno=1`
  - 读取 `/proc/self/attr/current` 时去掉末尾 NUL，并补齐输出换行
- 更新地址改为 `raw.githubusercontent.com`（缓存 5 分钟），避免 jsDelivr 分支地址
  的 7 天客户端缓存被 SukiSU 的 OkHttp 长期复用
- 保留 GitHub Actions 清理 jsDelivr 服务端缓存，兼容仍使用旧地址的 v3.3 / v3.4 安装
- 文档补充 SukiSU 检查模块更新的触发方式与缓存说明；旧版如果一直看不到更新，
  需要在系统设置中清除 SukiSU 的缓存（不是数据）后重新下拉刷新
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
