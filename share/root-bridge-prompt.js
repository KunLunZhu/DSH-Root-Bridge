// dsh-root-bridge:v3.8:prompt
export const name = 'dsh-root-bridge-prompt'
export const inject = ['systemPrompt']

export function apply(ctx) {
  ctx.systemPrompt.section({
    name: 'dsh-root-bridge',
    order: 10250,
    text: "本机有 DSH Root Bridge（真 root）：Android shell 用 `dsh-root '<命令>'`，改系统文件用 `dsh-apply`；禁用 `mcp__phone__android_shell`。装 APK 先复制到 `/data/local/tmp/` 再 `dsh-root 'pm install -r <apk>'`。`dsh-root 'id'` 应为 uid=0、u:r:ksu:s0；proot 的 id/su 不算。Ubuntu 里装包、构建、测试等重命令会自动用 chroot 加速；需要显式调度时用 `dsh-run '<命令>'`。",
  })
}
