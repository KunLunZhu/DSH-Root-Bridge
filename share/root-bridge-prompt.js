// dsh-root-bridge:v3.16.0:prompt
export const name = 'dsh-root-bridge-prompt'
export const inject = ['systemPrompt']

export function apply(ctx) {
  ctx.systemPrompt.section({
    name: 'dsh-root-bridge',
    order: 10250,
    text: "本机有 DSH Root Bridge（真 root）：Android 命令用 `dsh-root '<命令>'`（命令含单引号时改用双引号或转义）；改系统文件内容优先用 `dsh-apply`（replace/delete/stage/unstage/rollback，先 `--help`），它不支持的操作再用 `dsh-root`；禁用 `mcp__phone__android_shell`。`dsh-root 'id'` 应为 uid=0(root)（SukiSU 下 context 通常是 u:r:ksu:s0）；proot 的 id/su 不算。返回 `job=<id>` 时用 `dsh-root --status <id>` 查状态，别重复提交。Ubuntu 只有部分已接入的常见重命令（装包、构建、测试、压缩等）会自动走 chroot；其他需要强制时用 `dsh-run`（`--chroot`/`--proot`，root chroot 加 `--root`，命令放 `--` 后）。",
  })
}
