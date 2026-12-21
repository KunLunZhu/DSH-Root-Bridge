# DSH Root Bridge

**A trustworthy real-root entrance for the agent inside DSH Go: queued commands, reversible edits, and automatic acceleration for heavy work.**

[简体中文](README.md) · [Changelog](CHANGELOG.md) · [Development and tests](DEVELOPMENT.md)

[![简体中文](https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-README-7c5cfc?style=flat-square)](README.md)
[![Version](https://img.shields.io/github/v/release/KunLunZhu/DSH-Root-Bridge?style=flat-square&color=7c5cfc)](https://github.com/KunLunZhu/DSH-Root-Bridge/releases)
[![Downloads](https://img.shields.io/github/downloads/KunLunZhu/DSH-Root-Bridge/total?style=flat-square&color=2bb8e6)](https://github.com/KunLunZhu/DSH-Root-Bridge/releases)
[![Platform](https://img.shields.io/badge/platform-KernelSU%20%2F%20SukiSU-6d5dfc?style=flat-square)](#installation)

Author: KunLunZhu (渣男) · Current version: v3.15.0

> **v3.15.0 update:** DSH Go, its Ubuntu rootfs, and busybox are found automatically, so a renamed package or moved path still works. Missing channel subdirectories repair themselves. Error output from commands is no longer lost. The prompt is installed in every DSH profile. The root test no longer requires one specific root manager’s security context. The allowlist and automated tests were also strengthened.

## What it lets you do

With this module, the agent inside DSH Go can:

- inspect Android apps, modules, and system files with real root
- install APKs and edit system files as root, with an automatic backup and rollback
- stage files on read-only partitions for the next boot, with automatic disablement if boot goes wrong
- run package installs, builds, and tests on a faster route while ordinary commands stay unchanged
- queue every job, with time limits, cancellation, and a record of what ran

In one sentence: it gives the agent a **root operator that queues work, keeps a way back, and knows which road to take**.

## Why it is worth installing

- **Real root with limits**: inspect the system, install APKs, and edit system files without detours. Package tasks such as `apt` / `dpkg` keep only the capabilities they need, run in a private environment, and restore file ownership and security context afterwards.
- **One at a time, time-limited, cancellable**: a single background worker runs root, file-transaction, and acceleration jobs one by one, so nothing fights over the same files. Timeouts clean up the whole process group; a running job can be cancelled in the WebUI. After a reboot, queued jobs are marked “not executed” and interrupted jobs “state unknown”; nothing silently re-runs.
- **A way back for edits**: `dsh-apply` backs up before changing, checks permissions, owner, and security label before writing, verifies after replacing, and supports rollback by transaction ID. Read-only files can be staged for the next boot; if boot fails, the next boot disables the whole staged batch.
- **Heavy work gets a fast lane**: package installs, builds, and tests automatically use chroot; ordinary commands, interactive terminals, and piped input stay on proot. Both share the same Ubuntu tree, and if chroot is unavailable the command falls back to proot without breaking normal use.
- **Visible errors and history**: error output written by a command is now shown and recorded in the error log. Every root, chroot, and file-transaction job leaves an audit summary; logs can be filtered, searched, and copied, and an optional hash chain is available.
- **Quiet background that recovers**: an idle worker sleeps on events instead of polling; on this phone, 60 idle seconds used about 2 CPU ticks (about 0.03% of one core). A missing state directory or channel subdirectory is rebuilt, and logs, backups, and job records have retention limits.
- **Finds its way in a new environment**: DSH Go’s package name and install paths are no longer hardcoded. The app data directory, Ubuntu rootfs, and busybox are auto-detected and can be configured under `config/`. The prompt is installed in every DSH profile, including profiles created later.
- **A plain-language web console**: Status, Settings, Logs, Maintenance, and About pages, with a small question-mark help button for each status and setting. Test the root bridge, restart the service, copy diagnostics, undo a staged file, or roll back a change without learning jargon.
- **Local first, nothing sneaky**: module scripts do not access the network and never self-upgrade. Updates are only suggested in the UI and are applied by you in SukiSU.

## Installation

1. Download `DSH-Root-Bridge-v3.15.0.zip` from [Releases](https://github.com/KunLunZhu/DSH-Root-Bridge/releases/latest)
2. Flash it in KernelSU / SukiSU
3. Reboot the phone
4. Start or restart DSH Go
5. In SukiSU, open **DSH Root Bridge → WebUI → Test Root** and check for `uid=0(root)`

**Requirements**

- Rooted with KernelSU / SukiSU, with busybox available
- DSH Go installed with at least one profile initialized. If the module is flashed before that, start DSH Go and reboot once.
- The module auto-detects the DSH Go app directory, rootfs, and busybox. With multiple DSH Go installations or custom paths, set `config/app-package`, `config/app-data-dir`, `config/rootfs-dir`, or `config/busybox`.

If a new conversation does not have the root prompt yet, restart the DSH Go engine (or reboot the phone).

## Everyday use

No need to memorize commands — just ask the agent in DSH Go:

- “Use root to list the modules installed on my phone.”
- “Install this APK.”
- “Change this system file, but back it up first so I can roll back.”
- “Stage this hosts file for `/system`; I want it active after the next reboot.”
- “Install the dependencies / build the project / run the tests.”

The agent automatically uses `dsh-root`, `dsh-apply`, or `dsh-run`. You can also run commands yourself:

```sh
dsh-root 'id'                    # run an Android command
dsh-apply replace /data/... --from ./new.conf
dsh-apply rollback TXID
dsh-run 'npm ci'                 # auto-select proot or chroot
dsh-chroot 'make -j8'            # explicitly run in chroot
```

- `dsh-apply` handles single files only; `stage` requires an existing file on a read-only partition and cannot add new files.
- To install an APK, copy it to `/data/local/tmp/` first, then ask the agent to run `pm install -r`.
- To force proot for one command: `dsh-run --proot -- 'command'`.

## What it does not do

- **It does not give you root**: KernelSU / SukiSU must already be installed.
- **It is not a brick rescue tool**: if Android cannot boot, you still need recovery / a rescue plan. Boot protection only covers the case where the module starts normally.
- **It is not a full sandbox**: the DSH Go Ubuntu environment is still proot by default; chroot is an on-demand acceleration route, not a security box.
- **It does not decide for you**: which command to run and which file to change is still your decision or your agent’s.
- Primarily tested on KernelSU / SukiSU. Other root managers can still be detected through busybox, but full behavior has not been verified everywhere.

## Troubleshooting

- **Bridge not ready / test fails**: tap **Restart background service** in the WebUI; if that does not help, reboot the phone.
- **Acceleration unavailable**: check the reason under the status rows or `/data/adb/dsh-ksu-bridge/chroot-probe.log`; heavy commands stay on proot and `dsh-root` keeps working.
- **No root prompt in a new conversation**: restart the DSH Go engine; the prompt is installed in every `profiles/*/cordis.patch.yml`.
- **Update check shows no new version**: refresh the module list in SukiSU; if a new release is still hidden, clear SukiSU’s cache (not data).
- **A staged file did not take effect**: make sure you rebooted. If boot protection triggered, the whole staged batch was disabled and must be staged again.
- **Need to roll back a change**: use the change record on the WebUI Maintenance page or `dsh-apply rollback TXID`.
- **Want to see what ran before**: open **Logs → Audit log** in the WebUI; summaries remain even after task records are cleaned.

## Uninstall

Uninstall the module in KernelSU / SukiSU and reboot. Uninstalling stops background processes, removes the root clients and the prompt plugin, clears the app-private queue directory, and restores the original `npm` / `pnpm` / `apt` command entry points that were shadowed by acceleration. Transaction backups and the audit log remain under `/data/adb/dsh-ksu-bridge/` for debugging or recovery.

If it saves you some trouble, a Star is welcome; you can also scan the QR code under **About** in the WebUI to support the author. Completely optional.

---

## Professional notes (for developers and tinkerers)

### How it works

- `service.sh` starts one supervisor held by `supervisor.lock`; inside it, `watchdog.sh` uses `worker.lock` to keep exactly one `dsh-rootd.sh` running. Jobs are taken from the root, file-transaction, and chroot queues one at a time.
- The queue lives in the app-private `.dsh-root.v3/` directory; `queue/` and `queue-chroot/` only set priority. The worker wakes on `inotifyd` events plus a FIFO and does not poll at high frequency while idle.
- File transactions are handled by `bin/dsh-txn`: the original is backed up with hash, mode, owner, SELinux context, and xattrs; new content is written to a temporary file and atomically renamed; rollback refuses to overwrite a target that changed after the transaction.
- Read-only partitions use staged Overlay files: `dsh-apply stage` writes `overlay/files/` and the `manifest`; `post-fs-data.sh` writes `pending` before mounting, `boot-confirm.sh` waits for `sys.boot_completed=1`, and an unconfirmed or interrupted boot disables the whole batch next time.
- Chroot jobs run under `chroot-run.sh` in a private mount namespace: app mode drops to the App UID; root mode keeps only the capabilities package management needs (chown/dac_override/fowner/fsetid/setgid/setuid) and does not mount the host `/proc`, `/sys`, or `/sdcard`; ownership and SELinux contexts are restored afterwards.
- Auto-acceleration policy lives in one table, `client/accel-policy`. The shim, `dsh-run`, and installer all read it; commands outside the table, interactive ones, and piped-input commands stay on proot.

### Paths, configuration, and environment

The module keeps three stable aliases in its state directory; the WebUI and scripts use them:

```text
/data/adb/dsh-ksu-bridge/channel  -> current DSH Go .dsh-root.v3 queue
/data/adb/dsh-ksu-bridge/rootfs   -> current Ubuntu rootfs
/data/adb/dsh-ksu-bridge/busybox  -> current busybox
```

Path resolution order:

- DSH Go app data: `DSH_ROOT_APP_DATA` > `config/app-data-dir` > `config/app-package` > auto-scan `/data/user/0/*/files/runtime` (requires both `rootfs` and `dev-view`, and exactly one candidate)
- dev-view: `DSH_ROOT_APPDIR` > `config/dev-view-dir` > derived from app data
- rootfs: `DSH_ROOT_ROOTFS` > `config/rootfs-dir` > derived from app data
- busybox: `DSH_ROOT_BUSYBOX` > `config/busybox` > common root-manager paths > `command -v busybox`

Common configuration under `/data/adb/dsh-ksu-bridge/config/`:

| File | Purpose |
| --- | --- |
| `app-package` / `app-data-dir` / `dev-view-dir` / `rootfs-dir` | Manual DSH Go paths |
| `busybox` | Manual busybox path |
| `accel` | `0` disables auto-acceleration; missing or `1` enables it |
| `txn-keep` / `done-keep` / `done-max-mb` | Transaction backup count, task-record count and size limits |
| `audit-max-kb` / `audit-rotations` / `audit-full-cmd` / `audit-chain` | Audit size, rotation, full commands, hash chain |
| `worker-log-kb` / `error-log` | Worker log cap and error logging toggle |
| `chroot-root-allow` | Optional root-chroot command-prefix allowlist; scripts are capped at 4096 bytes when active |

Environment: `DSH_ROOT_TIMEOUT` (root job timeout, default 300 s, queue time excluded), `DSH_CHROOT_TIMEOUT` (chroot timeout, default 3600 s), `DSH_ACCEL_DISABLE=1` (stay on proot for one run), `DSH_ROOT_STATEDIR`, `DSH_ROOT_CHANNEL_NAME`, plus the path overrides and limits below:

| Variable | Default | Purpose |
| --- | --- | --- |
| `DSH_ROOT_APP_DATA` | auto-detected | DSH Go app data directory |
| `DSH_ROOT_APPDIR` | auto-detected | DSH Go `dev-view` directory |
| `DSH_ROOT_ROOTFS` | auto-detected | Ubuntu rootfs directory |
| `DSH_ROOT_BUSYBOX` | auto-detected | busybox path |
| `DSH_ROOT_MAX_OUTPUT_BYTES` | `8388608` | Per-stream output cap (8 MiB) |
| `DSH_ROOT_SCRIPT_MAX_BYTES` | `1048576` | Root/chroot script cap (1 MiB) |
| `DSH_ROOT_PAYLOAD_MAX_BYTES` | `134217728` | File-transaction payload cap (128 MiB) |

### Commands and exit codes

| Command | Purpose |
| --- | --- |
| `dsh-root 'command'` | Run an Android root command; `--status JOB` checks a result |
| `dsh-apply replace/delete/stage/unstage/rollback` | Edit files, stage read-only partitions, roll back transactions |
| `dsh-run 'command'` | Auto-select proot/chroot; also accepts `--proot`, `--chroot`, `--root` |
| `dsh-chroot [--root] 'command'` | Explicit chroot; App UID by default, restricted root with `--root` |

| Exit code | Meaning |
| --- | --- |
| `0` | Success |
| Other | The command’s own exit code |
| `124` | Timed out; process group cleaned up |
| `125` | Output limit exceeded, worker restarted while the job was running (state unknown), or client wait expired (use the job id to check) |
| `126` | Module not ready, or worker restarted while the job was queued (not executed) |
| `143` | Cancelled in the WebUI; process group cleaned up |

### Prompt injection

There is exactly one prompt plugin file:

```text
/root/.dsh/root-bridge-prompt/index.js
```

The worker adds a reference to it in every found `root/.dsh/profiles/*/cordis.patch.yml` (once per profile; an existing `dsh-root-bridge-prompt` is skipped), with backups under `/data/adb/dsh-ksu-bridge/backups/`. A new profile or a changed profile configuration triggers full maintenance; uninstalling removes the entries from all profiles. A conversation loads only its own profile, so the prompt is not stacked from multiple profiles.

### Security boundaries

- The premise of this module is that **code inside the DSH Go app can submit root jobs**. That is a design premise, not a sandbox boundary.
- Restricted root in chroot reduces what package scripts can do, but those jobs still run as root and trust boot programs from the rootfs; do not treat it as strong isolation against a malicious rootfs.
- Input validation, the managed-file self-check, the optional audit hash chain, and the optional `chroot-root-allow` allowlist reduce accidents and add traceability; they are not a sandbox. The allowlist is a shell prefix check, not a complete command audit.
- By default the audit log stores only a command hash and redacted summary, without environment variables, stdin, or file contents; full commands require opting in. The hash chain can detect edits, middle-record deletion, and anchor mismatches, but someone with root can rewrite the chain state, so it is not external audit evidence.
- Module scripts do not access the network. The WebUI’s update check only requests the GitHub API when clicked; updates are confirmed by you in SukiSU and never installed automatically.

### Tests and development

- There are 15 local Node test suites covering the persistent WebUI shell, log rendering, audit and hash chain, acceleration policy, queues, transaction-related logic, boot guard, fake-link cache, worker units, path compatibility, and version consistency.
- The on-device script `tests/device-live-check.sh` covers 28 end-to-end checks: single worker, timeout, cancel, stdout/stderr, chroot/proot, input limits, audit chain, allowlist, file transactions, path aliases, channel self-heal, security self-check, cgroup, and restart recovery.
- See [DEVELOPMENT.md](DEVELOPMENT.md) for constraints, the full device acceptance checklist, release steps, and the security model.
