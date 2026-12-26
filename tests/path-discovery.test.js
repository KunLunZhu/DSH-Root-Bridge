#!/usr/bin/env node
'use strict';

// Compatibility checks for auto-detected paths and multi-profile prompt setup.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-path-test-'));
const shell = spawnSync('mksh', ['-c', 'echo ok'], { encoding: 'utf8' }).status === 0 ? 'mksh' : 'sh';

function runFile(file) {
  const result = spawnSync(shell, [file], { encoding: 'utf8' });
  assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || ''));
  return result.stdout;
}

function workerFunction(name) {
  const source = fs.readFileSync(path.join(repoRoot, 'lib', 'worker-sync.sh'), 'utf8');
  const match = source.match(new RegExp(name + '\\(\\) \\{[\\s\\S]*?\\n\\}'));
  assert.ok(match, name + ' missing from lib/worker-sync.sh');
  return match[0];
}

try {
  // 1) busybox detection priority, trusted app-data scanning, config/env
  //    overrides, and state alias symlinks.
  {
    const base = path.join(tmpRoot, 'paths');
    const state = path.join(base, 'state');
    fs.mkdirSync(path.join(state, 'config'), { recursive: true });
    const trustedPkg = 'io.github.ccch1mneyyy.dsh_app';
    const mkAppData = (scan, pkg, opts = {}) => {
      fs.mkdirSync(path.join(base, scan, pkg, 'files', 'runtime', 'rootfs', 'root'), { recursive: true });
      if (opts.devView !== false) {
        fs.mkdirSync(path.join(base, scan, pkg, 'files', 'runtime', 'dev-view'), { recursive: true });
      }
    };
    mkAppData('scan-trusted', trustedPkg);
    mkAppData('scan-proot', trustedPkg, { devView: false });
    mkAppData('scan-untrusted', 'com.evil.app', { devView: false });
    mkAppData('scan-mixed', trustedPkg);
    mkAppData('scan-mixed', 'com.evil.one');
    mkAppData('scan-mixed', 'com.evil.two');
    mkAppData('scan-two', 'com.example.one');
    mkAppData('scan-two', 'com.example.two');
    const bbEnv = path.join(base, 'bb-env');
    const bbCfg = path.join(base, 'bb-cfg');
    fs.writeFileSync(bbEnv, '#!/bin/sh\n', { mode: 0o755 });
    fs.writeFileSync(bbCfg, '#!/bin/sh\n', { mode: 0o755 });
    const appData = path.join(base, 'custom-app-data');
    const appDir = path.join(base, 'custom-app-dir');
    const rootfsDir = path.join(base, 'custom-rootfs');

    const script = path.join(base, 'harness.sh');
    fs.writeFileSync(script, [
      `. ${JSON.stringify(path.join(repoRoot, 'lib', 'paths.sh'))}`,
      `STATEDIR=${JSON.stringify(state)}`,
      `PATH=${JSON.stringify(path.join(base, 'bin'))}:/usr/bin:/bin`,
      `DSH_ROOT_BUSYBOX=${JSON.stringify(bbEnv)}`,
      'echo "bb_env=$(dsh_busybox_path)"',
      'unset DSH_ROOT_BUSYBOX',
      `printf '%s\\n' ${JSON.stringify(bbCfg)} > "$STATEDIR/config/busybox"`,
      'echo "bb_config=$(dsh_busybox_path)"',
      'rm -f "$STATEDIR/config/busybox"',
      `echo "scan_trusted=$(dsh_find_app_data ${JSON.stringify(path.join(base, 'scan-trusted'))})"`,
      `echo "scan_proot=$(dsh_find_app_data ${JSON.stringify(path.join(base, 'scan-proot'))})"`,
      `if dsh_find_app_data ${JSON.stringify(path.join(base, 'scan-untrusted'))} >/dev/null; then echo "scan_untrusted=yes"; else echo "scan_untrusted=no"; fi`,
      `echo "scan_mixed=$(dsh_find_app_data ${JSON.stringify(path.join(base, 'scan-mixed'))})"`,
      `if dsh_find_app_data ${JSON.stringify(path.join(base, 'scan-two'))} >/dev/null; then echo "scan_two_default=yes"; else echo "scan_two_default=no"; fi`,
      'DSH_TRUSTED_APP_PACKAGES="com.example.one com.example.two"',
      `if dsh_find_app_data ${JSON.stringify(path.join(base, 'scan-two'))} >/dev/null; then echo "scan_two_trusted=yes"; else echo "scan_two_trusted=no"; fi`,
      `echo "scan_two_count=$(dsh_app_data_candidates ${JSON.stringify(path.join(base, 'scan-two'))} | wc -l | tr -d ' ')"`,
      `DSH_ROOT_APP_DATA=${JSON.stringify(path.join(base, 'scan-proot', trustedPkg))}`,
      'DSH_ROOT_APPDIR="" DSH_ROOT_ROOTFS=""',
      'if dsh_runtime_paths; then echo "proot_appdir=$DSH_APPDIR"; echo "proot_rootfs=$DSH_ROOTFS"; else echo "proot_fail=$DSH_APP_DATA_ERROR"; fi',
      'unset DSH_ROOT_APP_DATA',
      `printf '%s\\n' com.example.dsh > "$STATEDIR/config/app-package"`,
      'unset DSH_ROOT_APP_DATA DSH_ROOT_APPDIR DSH_ROOT_ROOTFS',
      'if dsh_runtime_paths; then echo "pkg_appdir=$DSH_APPDIR"; echo "pkg_rootfs=$DSH_ROOTFS"; fi',
      `printf '%s\\n' ${JSON.stringify(appData)} > "$STATEDIR/config/app-data-dir"`,
      'if dsh_runtime_paths; then echo "data_appdir=$DSH_APPDIR"; fi',
      `printf '%s\\n' ${JSON.stringify(appDir)} > "$STATEDIR/config/dev-view-dir"`,
      `printf '%s\\n' ${JSON.stringify(rootfsDir)} > "$STATEDIR/config/rootfs-dir"`,
      'if dsh_runtime_paths; then echo "dir_appdir=$DSH_APPDIR"; echo "dir_rootfs=$DSH_ROOTFS"; fi',
      'DSH_ROOT_APP_DATA=/env/app-data DSH_ROOT_APPDIR=/env/app-dir DSH_ROOT_ROOTFS=/env/rootfs dsh_runtime_paths',
      'echo "env_paths=$DSH_APPDIR|$DSH_ROOTFS"',
      `dsh_state_link ${JSON.stringify(path.join(state, 'channel'))} /target/one`,
      `echo "link_one=$(readlink ${JSON.stringify(path.join(state, 'channel'))})"`,
      `dsh_state_link ${JSON.stringify(path.join(state, 'channel'))} /target/two`,
      `echo "link_two=$(readlink ${JSON.stringify(path.join(state, 'channel'))})"`,
      '',
    ].join('\n'));
    const out = runFile(script);
    assert.match(out, new RegExp('^bb_env=' + bbEnv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'm'));
    assert.match(out, new RegExp('^bb_config=' + bbCfg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'm'));
    assert.match(out, new RegExp('^scan_trusted=' + path.join(base, 'scan-trusted', trustedPkg).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'm'));
    assert.match(out, new RegExp('^scan_proot=' + path.join(base, 'scan-proot', trustedPkg).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'm'));
    assert.match(out, /^scan_untrusted=no$/m);
    assert.match(out, new RegExp('^scan_mixed=' + path.join(base, 'scan-mixed', trustedPkg).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'm'));
    assert.match(out, /^scan_two_default=no$/m);
    assert.match(out, /^scan_two_trusted=no$/m);
    assert.match(out, /^scan_two_count=2$/m);
    assert.match(out, new RegExp('^proot_appdir=' + path.join(base, 'scan-proot', trustedPkg, 'files', 'runtime', 'dev-view').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'm'));
    assert.match(out, new RegExp('^proot_rootfs=' + path.join(base, 'scan-proot', trustedPkg, 'files', 'runtime', 'rootfs').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'm'));
    assert.match(out, /^pkg_appdir=\/data\/user\/0\/com\.example\.dsh\/files\/runtime\/dev-view$/m);
    assert.match(out, /^pkg_rootfs=\/data\/user\/0\/com\.example\.dsh\/files\/runtime\/rootfs$/m);
    assert.match(out, new RegExp('^data_appdir=' + appData.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/files/runtime/dev-view$', 'm'));
    assert.match(out, new RegExp('^dir_appdir=' + appDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'm'));
    assert.match(out, new RegExp('^dir_rootfs=' + rootfsDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'm'));
    assert.match(out, /^env_paths=\/env\/app-dir\|\/env\/rootfs$/m);
    assert.match(out, /^link_one=\/target\/one$/m);
    assert.match(out, /^link_two=\/target\/two$/m);
  }

  // 2) The prompt plugin is patched into every existing profile, idempotently.
  {
    const base = path.join(tmpRoot, 'profiles');
    const state = path.join(base, 'state');
    const rootfs = path.join(base, 'rootfs');
    for (const profile of ['web', 'work']) {
      const dir = path.join(rootfs, 'root', '.dsh', 'profiles', profile);
      fs.mkdirSync(dir, { recursive: true });
      if (profile === 'work') {
        fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), [
          '# user config',
          '# dsh-root-bridge:v3.3:begin',
          '- insert:',
          '    - id: dsh-root-bridge-prompt',
          '      name: /root/.dsh/root-bridge-prompt/index.js',
          '- id: keep-me',
          '  name: "@example/keep"',
          '# dsh-root-bridge:v3.3:end',
          '',
        ].join('\n'));
        fs.chmodSync(path.join(dir, 'cordis.patch.yml'), 0o600);
      } else {
        fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), '# existing\n');
      }
    }
    const oldPluginDir = path.join(rootfs, 'root', '.dsh', 'root-bridge-prompt');
    fs.mkdirSync(oldPluginDir, { recursive: true });
    fs.writeFileSync(path.join(oldPluginDir, 'index.js'), 'old plugin\n');
    const script = path.join(base, 'harness.sh');
    fs.writeFileSync(script, [
      `ROOTFS=${JSON.stringify(rootfs)}`,
      `STATEDIR=${JSON.stringify(state)}`,
      `MODDIR=${JSON.stringify(repoRoot)}`,
      'APP_UID=$(id -u)',
      'ROOTFS_CONTEXT=""',
      'log_msg() { :; }',
      'chcon_rootfs_paths() { :; }',
      workerFunction('preserve_install_meta'),
      workerFunction('install_prompt_plugin'),
      'install_prompt_plugin 1',
      'echo "plugin_file=$([ -f "$ROOTFS/root/.dsh/root-bridge-prompt/index-v2.js" ] && echo yes || echo no)"',
      'echo "plugin_text=$([ -f "$ROOTFS/root/.dsh/root-bridge-prompt/prompt.txt" ] && echo yes || echo no)"',
      'echo "old_plugin_file=$([ -f "$ROOTFS/root/.dsh/root-bridge-prompt/index.js" ] && echo yes || echo no)"',
      'for p in web work; do',
      '  echo "patch_$p=$(grep -c -F "id: dsh-root-bridge-prompt" "$ROOTFS/root/.dsh/profiles/$p/cordis.patch.yml")"',
      'done',
      'echo "work_keep=$(grep -c -F "id: keep-me" "$ROOTFS/root/.dsh/profiles/work/cordis.patch.yml")"',
      'echo "work_old_id=$(grep -c -E "^[[:space:]]*- id: dsh-root-bridge-prompt[[:space:]]*$" "$ROOTFS/root/.dsh/profiles/work/cordis.patch.yml")"',
      'echo "work_new_id=$(grep -c -F "id: dsh-root-bridge-prompt-v2" "$ROOTFS/root/.dsh/profiles/work/cordis.patch.yml")"',
      'echo "work_mode=$(stat -c %a "$ROOTFS/root/.dsh/profiles/work/cordis.patch.yml")"',
      'echo "backups=$(ls -1 "$STATEDIR/backups" 2>/dev/null | wc -l | tr -d " ")"',
      'install_prompt_plugin 1',
      'for p in web work; do',
      '  echo "patch_again_$p=$(grep -c -F "id: dsh-root-bridge-prompt" "$ROOTFS/root/.dsh/profiles/$p/cordis.patch.yml")"',
      'done',
      '',
    ].join('\n'));
    const out = runFile(script);
    assert.match(out, /^plugin_file=yes$/m);
    assert.match(out, /^plugin_text=yes$/m);
    assert.match(out, /^old_plugin_file=no$/m);
    assert.match(out, /^patch_web=1$/m);
    assert.match(out, /^patch_work=1$/m);
    assert.match(out, /^work_keep=1$/m);
    assert.match(out, /^work_old_id=0$/m);
    assert.match(out, /^work_new_id=1$/m);
    assert.match(out, /^work_mode=600$/m);
    assert.match(out, /^backups=2$/m);
    assert.match(out, /^patch_again_web=1$/m);
    assert.match(out, /^patch_again_work=1$/m);
  }

  // 3) DSH initializes a profile patch with a top-level `[]`. Adding our
  //    sequence entry after it makes the file invalid YAML. New profiles and
  //    files already broken by old module versions must both be repaired.
  {
    const base = path.join(tmpRoot, 'empty-patch');
    const state = path.join(base, 'state');
    const rootfs = path.join(base, 'rootfs');
    const template = [
      '# Your patch layer for this dsh profile, applied after every bundle layer:',
      '# a top-level YAML array of loader patch entries (id-targeted config',
      '# overrides, disables, and insert lists; `!!js` expressions allowed).',
      '[]',
      '',
    ].join('\n');
    const profiles = {
      fresh: '',
      broken: [
        '',
        '# dsh-root-bridge:v3.6:begin',
        '- insert:',
        '    - id: dsh-root-bridge-prompt',
        '      name: /root/.dsh/root-bridge-prompt/index.js',
        '# dsh-root-bridge:v3.6:end',
        '',
      ].join('\n'),
      newbroken: [
        '',
        '# dsh-root-bridge:v3.17:begin',
        '- insert:',
        '    - id: dsh-root-bridge-prompt-v2',
        '      name: /root/.dsh/root-bridge-prompt/index-v2.js',
        '# dsh-root-bridge:v3.17:end',
        '',
      ].join('\n'),
    };
    for (const [profile, extra] of Object.entries(profiles)) {
      const dir = path.join(rootfs, 'root', '.dsh', 'profiles', profile);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), template + extra);
    }
    const commentedDir = path.join(rootfs, 'root', '.dsh', 'profiles', 'commented');
    fs.mkdirSync(commentedDir, { recursive: true });
    fs.writeFileSync(path.join(commentedDir, 'cordis.patch.yml'),
      template.replace('[]\n', '[] # empty\n'));
    const spacedDir = path.join(rootfs, 'root', '.dsh', 'profiles', 'spaced');
    fs.mkdirSync(spacedDir, { recursive: true });
    fs.writeFileSync(path.join(spacedDir, 'cordis.patch.yml'),
      template.replace('[]\n', '[ ]\n'));
    const disabledDir = path.join(rootfs, 'root', '.dsh', 'profiles', 'disabled');
    fs.mkdirSync(disabledDir, { recursive: true });
    fs.writeFileSync(path.join(disabledDir, 'cordis.patch.yml'),
      template.replace('[]\n', [
        '# dsh-root-bridge:v3.6:begin',
        '# - insert:',
        '#     - id: dsh-root-bridge-prompt-v2',
        '#       name: /root/.dsh/root-bridge-prompt/index-v2.js',
        '# dsh-root-bridge:v3.6:end',
        '[]',
        '',
      ].join('\n')));
    const oldPluginDir = path.join(rootfs, 'root', '.dsh', 'root-bridge-prompt');
    fs.mkdirSync(oldPluginDir, { recursive: true });
    fs.writeFileSync(path.join(oldPluginDir, 'index.js'), 'old plugin\n');
    const script = path.join(base, 'harness.sh');
    fs.writeFileSync(script, [
      `ROOTFS=${JSON.stringify(rootfs)}`,
      `STATEDIR=${JSON.stringify(state)}`,
      `MODDIR=${JSON.stringify(repoRoot)}`,
      'APP_UID=$(id -u)',
      'ROOTFS_CONTEXT=""',
      'log_msg() { :; }',
      'chcon_rootfs_paths() { :; }',
      workerFunction('preserve_install_meta'),
      workerFunction('install_prompt_plugin'),
      'install_prompt_plugin 1',
      'echo "old_plugin_file=$([ -f "$ROOTFS/root/.dsh/root-bridge-prompt/index.js" ] && echo yes || echo no)"',
      'for p in fresh broken newbroken commented spaced disabled; do',
      '  f="$ROOTFS/root/.dsh/profiles/$p/cordis.patch.yml"',
      '  echo "${p}_empty=$(grep -c -E "^\\[[[:space:]]*\\][[:space:]]*(#|$)" "$f")"',
      '  echo "${p}_new=$(grep -c -F "id: dsh-root-bridge-prompt-v2" "$f")"',
      '  echo "${p}_old=$(grep -c -E "^[[:space:]]*- id: dsh-root-bridge-prompt[[:space:]]*$" "$f")"',
      '  echo "${p}_path=$(grep -c -F "name: /root/.dsh/root-bridge-prompt/index-v2.js" "$f")"',
      'done',
      'install_prompt_plugin 1',
      'for p in fresh broken newbroken commented spaced disabled; do',
      '  f="$ROOTFS/root/.dsh/profiles/$p/cordis.patch.yml"',
      '  echo "again_${p}_new=$(grep -c -F "id: dsh-root-bridge-prompt-v2" "$f")"',
      'done',
      '',
    ].join('\n'));
    const out = runFile(script);
    assert.match(out, /^old_plugin_file=no$/m);
    for (const profile of ['fresh', 'broken', 'newbroken', 'commented', 'spaced']) {
      assert.match(out, new RegExp('^' + profile + '_empty=0$', 'm'));
      assert.match(out, new RegExp('^' + profile + '_new=1$', 'm'));
      assert.match(out, new RegExp('^' + profile + '_old=0$', 'm'));
      assert.match(out, new RegExp('^' + profile + '_path=1$', 'm'));
      assert.match(out, new RegExp('^again_' + profile + '_new=1$', 'm'));
    }
    assert.match(out, /^disabled_empty=1$/m);
    assert.match(out, /^disabled_new=1$/m);
    assert.match(out, /^disabled_old=0$/m);
    assert.match(out, /^disabled_path=1$/m);
    assert.match(out, /^again_disabled_new=1$/m);
  }

  console.log('passed path discovery and profile checks (' + shell + ')');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
