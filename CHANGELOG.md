# 更新日志

## v3.6.3

- 修复 WebUI「任务」面板再次显示“读取任务失败：exit 1”的问题：
  SukiSU WebUI 的 `ksu.exec` 复用同一个 root shell，脚本中的顶层 `exit` 会结束该
  shell，导致结果码变成 1；现在 WebUI 的 shell 脚本统一放在子 shell 中执行
- 读取任务失败时显示 errno 与 stderr / stdout 摘要，便于定位真机环境差异
- WebUI 资源引用带上版本号查询参数，避免 WebView 缓存旧脚本
- WebUI 版本显示升至 v3.6.3
- `module.prop` 版本升为 v3.6.3（versionCode 30063）

## v3.6.1

- 修复 WebUI「任务」面板在已完成任务少于 20 条时显示“读取任务失败：exit 1”的问题：
  任务查询脚本中最后一个 `[ ... ] && break` 判断为假时把脚本退出码带成了 1
- 任务查询脚本改用 `if` 判断并以 `exit 0` 收尾，正常列表和空列表都返回 0
- WebUI 版本显示升至 v3.6.1
- `module.prop` 版本升为 v3.6.1（versionCode 30061）

## v3.6

- 修复系统提示词插件未包含“禁用 `mcp__phone__android_shell`”规则的问题：
  `share/root-bridge-prompt.js` 更新为 README 中描述的 230 字符提示词
- 提示词插件版本标记升为 v3.6，worker 启动和运行期间补齐插件时会用新规则
  覆盖旧版 v3.3 提示词文件
- 卸载脚本同步支持清理 v3.6 的 profile patch 标记
- WebUI 视觉重做：渐变品牌头、带状态色调的卡片、终端风格日志区以及更清晰的
  设置与按钮布局
- WebUI 交互优化：状态自动刷新（页面在后台时暂停）、读取失败标记“未知/过期”、
  未保存的超时输入不再被刷新覆盖、5/15/60 分钟快捷超时、回车保存、测试结果摘要、
  测试任务读完即清理、日志行数/更新时间/关键字高亮/复制、页面内二次确认清空、
  处理中按钮禁用、缺失 SukiSU 接口时禁用全部控件以及 aria-live 提示
- 新增任务视图：列出排队、运行中和最近 20 个已完成任务，显示状态、类型、耗时和
  退出码；点开查看 stdout/stderr；支持二次确认清理已完成记录
- 新增 Worker 日志面板：显示 worker.log 最后 8 KB，支持复制，并随自动刷新更新
- 新增“复制诊断”按钮：汇总版本、uid、SELinux 上下文、worker/supervisor 状态、
  队列数量、超时、Overlay 与日志大小
- 自动刷新扩展为状态、任务和 Worker 日志，页面在后台时暂停
- `module.prop` 版本升为 v3.6（versionCode 30060）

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
