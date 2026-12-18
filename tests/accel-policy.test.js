#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');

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
  ['git status', 'chroot', '0'],
  ['git commit -m test', 'proot', '0'],
  ['python -m pip install x', 'chroot', '0'],
  ['python -m pip list', 'proot', '0'],
  ['python -m pytest', 'chroot', '0'],
  ['python -m pytest --version', 'proot', '0'],
  ['pytest', 'chroot', '0'],
  ['pytest -q', 'chroot', '0'],
  ['pytest --version', 'proot', '0'],
  ['py.test', 'chroot', '0'],
  ['tox -e py312', 'chroot', '0'],
  ['nox -s tests', 'chroot', '0'],
  ['rsync --daemon', 'proot', '0'],
  ['tar -xzf x.tar.gz', 'chroot', '0'],
  ['echo hello', 'proot', '0'],
  ["dsh-root 'id'", 'proot', '0'],
];

const script = `
dsh_channel=/tmp/dsh-accel-test-no-channel
. "$1" || exit 1
shift
for cmd in "$@"; do
  dsh_accel_decide_command "$cmd"
  printf '%s\\t%s\\t%s\\n' "$cmd" "$DSH_ACCEL_BACKEND" "$DSH_ACCEL_AS_ROOT"
done
`;

const output = execFileSync(
  'bash',
  ['-c', script, 'dsh-accel-test', path.join(repoRoot, 'client', 'accel.sh'), ...cases.map((item) => item[0])],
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
