# 更新日志

## v3.3（首个公开发布版本）

- 单 worker 串行 root 通道（FIFO），任务超时自动清理进程组
- 任务只执行一次：worker 重启后不自动重跑未完成任务
- `dsh-apply` 事务式文件修改：备份、保留元数据与 SELinux 上下文、原子替换、SHA-256 校验、失败恢复、按 TXID 回滚
- 只读分区 `stage` + 开机 bind mount + 启动保护（boot guard）
- 自动注入系统提示词 root 规则，新会话自动生效
- 命令输出默认上限 8 MiB，单次 `dsh-apply` 内容上限 128 MiB
