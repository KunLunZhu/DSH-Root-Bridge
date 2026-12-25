// dsh-root-bridge:v3.18.0:prompt
import { readFileSync } from 'node:fs'

const PROMPT_FILE = process.env.DSH_ROOT_BRIDGE_PROMPT_FILE || '/root/.dsh/root-bridge-prompt/prompt.txt'
const FALLBACK = '本机有 DSH Root Bridge（真 root）：Android 命令用 `dsh-root`；改系统文件优先用 `dsh-apply`；Ubuntu 重活用 `dsh-run`。'

export const name = 'dsh-root-bridge-prompt-v2'
export const inject = ['systemPrompt']

function readPrompt() {
  try {
    const text = readFileSync(PROMPT_FILE, 'utf8').trim()
    if (text) return text
  } catch {}
  return FALLBACK
}

export function apply(ctx) {
  ctx.systemPrompt.section({
    name: 'dsh-root-bridge',
    order: 10250,
    text: readPrompt,
  })
}
