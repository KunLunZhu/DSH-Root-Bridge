# DSH Root Bridge

**给 DSH Go 搭一座通往 root 的小桥。**

作者：渣男 · 当前版本：v3.7.1

DSH Go 的 Ubuntu 环境像一间舒服的小屋，但平时碰不到手机真正的系统。这个模块在门口搭了一座桥：助手可以把需要 root 权限的活交给它，它会排队、限时、留好退路。刷入后，新对话里的助手会自动知道这座桥怎么走。

## 它能帮你做什么

- **执行 Android root 命令**：`dsh-root '命令'`，支持超时自动收工。
- **改系统文件留后路**：`dsh-apply` 修改前会自动备份，写坏了可以回滚。
- **只读分区也能试**：`/system` 这类分区上的已有文件，可以先暂存，重启后生效；启动异常会自动停用这批改动。
- **自带网页控制台**：在 SukiSU 的模块列表里点「打开」就能看状态、测试通道、重启通道、看日志、处理事务。
- **新对话会自己开窍**：自动告诉助手“这台手机有 root 桥”，不用每次从零解释。
- **本机运行，不偷偷升级**：模块脚本不联网；更新由你在 SukiSU 里确认。

## 适合谁

- 已经装了 DSH Go，手机上有 KernelSU / SukiSU 的人。
- 想让助手帮忙装 APK、看系统文件、改配置，又怕把手机改坏的人。
- 愿意在动启动相关文件前留好救砖方案的人。root 权限不是玩具，这一点要先说清楚。

## 安装

1. 在 KernelSU / SukiSU 里刷入 `DSH-Root-Bridge-v3.7.1.zip`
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

## WebUI 五个页面

底部导航从左到右是「状态 / 设置 / 日志 / 维护 / 关于」。

- **状态**：看 worker 和 supervisor 是否在运行、通道是否就绪、Overlay 数量。可以「测试 Root 通道」「重启通道」「复制诊断」，测试结果还能单独复制。
- **设置**：默认任务超时（有 5 分钟 / 15 分钟 / 1 小时快捷按钮）、异常日志开关、自动刷新状态、界面主题（跟随系统 / 浅色 / 深色）。
- **日志**：看最近的异常日志，也可以复制或清空（清空要二次确认）。
- **维护**：有暂存到 Overlay 的文件时才显示 Overlay 卡片，可以逐项撤销；最近 5 条修改记录折叠展示，已提交的可以回滚。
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
- 只读分区暂存：`/data/adb/dsh-ksu-bridge/overlay/`
- 客户端：`/usr/local/bin/dsh-root`、`/usr/local/bin/dsh-apply`

**系统提示词自动注入**

模块会在 DSH 的 `web` profile 里挂一个很小的提示词插件，告诉新对话 root 桥怎么用。内容是：

```text
本机有 DSH Root Bridge（真 root）：Android shell 用 `dsh-root '<命令>'`，改系统文件用 `dsh-apply`；禁用 `mcp__phone__android_shell`。装 APK 先复制到 `/data/local/tmp/` 再 `dsh-root 'pm install -r <apk>'`。`dsh-root 'id'` 应为 uid=0、u:r:ksu:s0；proot 的 id/su 不算。
```

卸载模块时会一并清理；正常使用不需要手动改它。

## 卸载

在 KernelSU / SukiSU 中卸载模块并重启。卸载会停掉后台进程、移除 `dsh-root` / `dsh-apply` 客户端和提示词插件；事务备份会留在 `/data/adb/dsh-ksu-bridge/` 下，方便排查或恢复。

## 打赏作者

如果这个模块帮你省了事，可以在 WebUI 的「关于 → 打赏作者」里扫码支持一下，支付宝 / 微信都行。纯自愿，不打赏也照样用。

## 开发与测试

- `node tests/webui-persistent-shell.test.js`：在同一个持久 shell 里回归测试 WebUI 用到的命令
- 更详细的约束、真机验收清单和发布检查见 [DEVELOPMENT.md](DEVELOPMENT.md)
