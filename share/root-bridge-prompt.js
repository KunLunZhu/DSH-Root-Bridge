// dsh-root-bridge:v3.3:prompt
export const name = 'dsh-root-bridge-prompt'
export const inject = ['systemPrompt']

export function apply(ctx) {
  ctx.systemPrompt.section({
    name: 'dsh-root-bridge',
    order: 10250,
    text: "本机已启用 DSH Root Bridge：需要真 root 时执行 `dsh-root 'id'`（预期 uid=0、u:r:ksu:s0）；修改系统文件优先使用 `dsh-apply`（replace/delete/rollback/stage/unstage）。proot 的 `id` 与 `/system/bin/su` 不代表这条通道。",
  })
}
