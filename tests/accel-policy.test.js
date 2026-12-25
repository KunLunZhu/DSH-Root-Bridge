#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const channelDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-accel-policy-test-'));
fs.writeFileSync(path.join(channelDir, 'chroot-root-ready'), '1 test\n');

const cases = [
  ['npm ci', 'chroot', '0'],
  ['npm --version', 'proot', '0'],
  ['npm run dev', 'proot', '0'],
  ['npm run build', 'chroot', '0'],
  ['pnpm dev', 'proot', '0'],
  ['pnpm install', 'chroot', '0'],
  ['apt-get update', 'chroot', '1'],
  ['apt-get -h', 'proot', '0'],
  ['dpkg -l', 'proot', '0'],
  ['dpkg -i /tmp/x.deb', 'chroot', '1'],
  ['make -n', 'proot', '0'],
  ['make', 'chroot', '0'],
  ['gcc -c main.c', 'chroot', '0'],
  ['gcc --version', 'proot', '0'],
  ['g++ -O2 main.cpp', 'chroot', '0'],
  ['rustc main.rs', 'chroot', '0'],
  ['javac Main.java', 'chroot', '0'],
  ['tsc -p .', 'chroot', '0'],
  ['gradle build', 'chroot', '0'],
  ['mvn package', 'chroot', '0'],
  ['git status', 'proot', '0'],
  ['git diff --stat', 'proot', '0'],
  ['git log -1 --oneline', 'proot', '0'],
  ['git show HEAD', 'proot', '0'],
  ['git blame README.md', 'proot', '0'],
  ['git grep foo', 'proot', '0'],
  ['git add file.txt', 'proot', '0'],
  ['git commit -m test', 'proot', '0'],
  ['git checkout main', 'chroot', '0'],
  ['git fetch', 'chroot', '0'],
  ['git pull', 'chroot', '0'],
  ['python -m pip install x', 'chroot', '0'],
  ['python -m pip list', 'proot', '0'],
  ['python -m pytest', 'chroot', '0'],
  ['python -m pytest --version', 'proot', '0'],
  ['python3 -m pip install x', 'chroot', '0'],
  ['python3 -m pip download x', 'chroot', '0'],
  ['python3 -m pip list', 'proot', '0'],
  ['python3 -m pip --help', 'proot', '0'],
  ['python3 -m pytest', 'chroot', '0'],
  ['python3 -u -m pytest -q', 'chroot', '0'],
  ['python3 -m unittest', 'chroot', '0'],
  ['python3 -m unittest --help', 'proot', '0'],
  ['python3 -m build', 'chroot', '0'],
  ['python3 -m venv .venv', 'chroot', '0'],
  ['python3 -m not_a_real_module', 'proot', '0'],
  ['python3 script.py', 'proot', '0'],
  ['python3 -c "print(1)"', 'proot', '0'],
  ['python3 --version', 'proot', '0'],
  ['python3.12 -m pip install x', 'chroot', '0'],
  ['pytest', 'chroot', '0'],
  ['pytest -q', 'chroot', '0'],
  ['pytest --version', 'proot', '0'],
  ['py.test', 'chroot', '0'],
  ['tox -e py312', 'chroot', '0'],
  ['nox -s tests', 'chroot', '0'],
  ['rsync --daemon', 'proot', '0'],
  ['rsync --list-only host:/x/', 'proot', '0'],
  ['rsync -av src/ dst/', 'chroot', '0'],
  ['rsync --server . dst/', 'proot', '0'],
  ['tar -xzf x.tar.gz', 'chroot', '0'],
  ['tar -tf x.tar', 'proot', '0'],
  ['tar --list --file x.tar', 'proot', '0'],
  ['tar --version', 'proot', '0'],
  ['unzip x.zip', 'chroot', '0'],
  ['unzip -l x.zip', 'proot', '0'],
  ['unzip -v x.zip', 'proot', '0'],
  ['zip -r x.zip dir/', 'chroot', '0'],
  ['zip -sf x.zip', 'proot', '0'],
  ['cmake -S . -B build', 'chroot', '0'],
  ['ninja', 'chroot', '0'],
  ['meson setup build', 'chroot', '0'],
  ['cargo build', 'chroot', '0'],
  ['cargo --version', 'proot', '0'],
  ['go test ./...', 'chroot', '0'],
  ['go version', 'proot', '0'],
  ['npm run start', 'proot', '0'],
  ['npm run build --tag dsh-root', 'chroot', '0'],
  ['pnpm run dev', 'proot', '0'],
  ['yarn install', 'chroot', '0'],
  ['yarn dev', 'proot', '0'],
  ['yarnpkg install', 'chroot', '0'],
  ['pip install x', 'chroot', '0'],
  ['pip list', 'proot', '0'],
  ['python3 -m pip download x', 'chroot', '0'],
  ['python3 -m pip --help', 'proot', '0'],
  ['python -m unittest', 'chroot', '0'],
  ['make --dry-run', 'proot', '0'],
  ['make -q', 'proot', '0'],
  ['uv sync', 'chroot', '0'],
  ['uv pip install x', 'chroot', '0'],
  ['uv run pytest', 'chroot', '0'],
  ['uv run dev', 'proot', '0'],
  ['uv --version', 'proot', '0'],
  ['uvx ruff check', 'chroot', '0'],
  ['uvx vite dev', 'proot', '0'],
  ['poetry install', 'chroot', '0'],
  ['poetry run pytest', 'chroot', '0'],
  ['poetry run start', 'proot', '0'],
  ['poetry --version', 'proot', '0'],
  ['bun install', 'chroot', '0'],
  ['bun run build', 'chroot', '0'],
  ['bun run dev', 'proot', '0'],
  ['bun test', 'chroot', '0'],
  ['bun --version', 'proot', '0'],
  ['bunx vite build', 'chroot', '0'],
  ['deno test', 'chroot', '0'],
  ['deno run main.ts', 'chroot', '0'],
  ['deno run --watch main.ts', 'proot', '0'],
  ['deno --version', 'proot', '0'],
  ['composer install', 'chroot', '0'],
  ['composer run-script dev', 'proot', '0'],
  ['composer --version', 'proot', '0'],
  ['dotnet build', 'chroot', '0'],
  ['dotnet test', 'chroot', '0'],
  ['dotnet run', 'proot', '0'],
  ['dotnet --version', 'proot', '0'],
  ['bazel build //...', 'chroot', '0'],
  ['bazel test //...', 'chroot', '0'],
  ['bazel --version', 'proot', '0'],
  ['sbt compile', 'chroot', '0'],
  ['sbt --version', 'proot', '0'],
  ['echo hello', 'proot', '0'],
  ["dsh-root 'id'", 'proot', '0'],
];

const script = `
dsh_channel=$1
. "$2" || exit 1
shift 2
for cmd in "$@"; do
  dsh_accel_decide_command "$cmd"
  printf '%s\\t%s\\t%s\\n' "$cmd" "$DSH_ACCEL_BACKEND" "$DSH_ACCEL_AS_ROOT"
done
`;

const output = execFileSync(
  'bash',
  ['-c', script, 'dsh-accel-test', channelDir, path.join(repoRoot, 'client', 'accel.sh'), ...cases.map((item) => item[0])],
  { encoding: 'utf8' },
);

const lines = output.trim().split('\n');
assert.equal(lines.length, cases.length, 'unexpected classifier output:\n' + output);

for (let index = 0; index < cases.length; index += 1) {
  const [command, backend, root] = cases[index];
  const [gotCommand, gotBackend, gotRoot] = lines[index].split('\t');
  assert.equal(gotCommand, command);
  assert.equal(gotBackend, backend, command + ' backend');
  assert.equal(gotRoot, root, command + ' root flag');
}

console.log('passed ' + cases.length + ' accelerator policy checks');

const fallbackScript = `
dsh_channel=$1
. "$2" || exit 1
shift 2
for cmd in "$@"; do
  dsh_accel_decide_command "$cmd"
  printf '%s\\t%s\\t%s\\t%s\\n' "$cmd" "$DSH_ACCEL_BACKEND" "$DSH_ACCEL_AS_ROOT" "$DSH_ACCEL_ROOT_UNAVAILABLE"
done
`;
const fallbackOutput = execFileSync(
  'bash',
  ['-c', fallbackScript, 'dsh-accel-fallback-test', path.join(channelDir, 'missing'),
    path.join(repoRoot, 'client', 'accel.sh'), 'apt-get update', 'dpkg -i /tmp/x.deb', 'npm ci'],
  { encoding: 'utf8' },
);
const fallbackLines = fallbackOutput.trim().split('\n');
assert.deepEqual(fallbackLines, [
  'apt-get update\tproot\t0\t1',
  'dpkg -i /tmp/x.deb\tproot\t0\t1',
  'npm ci\tchroot\t0\t0',
]);
console.log('passed root-mode probe fallback checks');

const guardCases = [
  ["dsh-root 'id'", '1'],
  ['git grep -n dsh-root -- README.md', '0'],
  ['npm run build --tag dsh-root', '0'],
  ['true && dsh-root "id"', '1'],
  ["FOO=1 dsh-root 'id'", '1'],
  ["echo $(dsh-root 'id')", '1'],
  ['echo dsh-root', '0'],
  ["/usr/local/bin/dsh-root 'id'", '1'],
  ['npm run dsh-root', '0'],
];
const guardScript = `
dsh_channel=$1
. "$2" || exit 1
shift 2
for cmd in "$@"; do
  if _dsh_accel_uses_root_channel "$cmd"; then echo 1; else echo 0; fi
done
`;
const guardOutput = execFileSync(
  'bash',
  ['-c', guardScript, 'dsh-accel-guard-test', channelDir, path.join(repoRoot, 'client', 'accel.sh'), ...guardCases.map((item) => item[0])],
  { encoding: 'utf8' },
);
const guardLines = guardOutput.trim().split('\n');
assert.equal(guardLines.length, guardCases.length, 'unexpected guard output:\n' + guardOutput);
for (let index = 0; index < guardCases.length; index += 1) {
  assert.equal(guardLines[index], guardCases[index][1], 'root-channel guard: ' + guardCases[index][0]);
}
console.log('passed ' + guardCases.length + ' root-channel guard checks');

const policyPath = path.join(repoRoot, 'client', 'accel-policy');
const policyLines = fs.readFileSync(policyPath, 'utf8').split(/\r?\n/)
  .filter((line) => line && !line.startsWith('#'));
const policyNames = policyLines.map((line) => line.split('|')[0]);
assert.equal(new Set(policyNames).size, policyNames.length, 'duplicate command in accel-policy');
for (const line of policyLines) {
  const fields = line.split('|');
  assert.ok(fields.length >= 3 && fields.length <= 5, 'bad accel-policy row: ' + line);
  assert.match(fields[0], /^[A-Za-z0-9._+-]+$/, 'bad command name: ' + fields[0]);
  assert.ok(fields[1] === '0' || fields[1] === '1', 'bad root flag: ' + line);
  assert.ok(['subcommand', 'any', 'options', 'module'].includes(fields[2]), 'bad rule: ' + line);
}
console.log('policy table: ' + policyNames.length + ' commands, no duplicates');
fs.rmSync(channelDir, { recursive: true, force: true });
