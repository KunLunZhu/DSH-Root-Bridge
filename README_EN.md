# DSH Root Bridge

**A trustworthy real-root entrance for the agent inside DSH Go: queued commands, reversible edits, and automatic acceleration for heavy work.**

[简体中文](README.md) · [Changelog](CHANGELOG.md) · [Development and tests](DEVELOPMENT.md)

[![简体中文](https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-README-7c5cfc?style=flat-square)](README.md)
[![Version](https://img.shields.io/github/v/release/KunLunZhu/DSH-Root-Bridge?style=flat-square&color=7c5cfc)](https://github.com/KunLunZhu/DSH-Root-Bridge/releases)
[![Downloads](https://img.shields.io/github/downloads/KunLunZhu/DSH-Root-Bridge/total?style=flat-square&color=2bb8e6)](https://github.com/KunLunZhu/DSH-Root-Bridge/releases)
[![Platform](https://img.shields.io/badge/platform-KernelSU%20%2F%20SukiSU-6d5dfc?style=flat-square)](#installation)

Author: KunLunZhu (渣男) · Current version: v3.19.0

> **v3.19.0 update:** fixes the “channel unavailable” case when DSH Go starts with classic proot. The module used to look for the `dev-view` directory created by the other launch mode (tawcroot/Direct), which classic proot does not create, so the worker never found DSH Go. Both modes are now recognized and the root channel lives at `/root/.dsh-root.v3` inside Ubuntu; upgrades migrate the old channel automatically. Defaults are unchanged — flash and reboot.

> **v3.18.1 update:** fixes a problem that could stop DSH Go from reaching model services. After installing a large package set in root Chroot, the post-job ownership restore could fail when there were too many files, leaving `/etc/resolv.conf` owned by root so DSH Go could not read it. The restore now runs in batches; failures are logged and retried automatically; and key files such as `resolv.conf` and `hosts` are restored first, so a failed full restore no longer breaks networking immediately. Chroot teardown and app-mode jobs are also a bit faster, and each Chroot job now records phase timings. Defaults are unchanged.

> **v3.18.0 update:** long jobs can now be submitted in the background: add `--detach` to `dsh-root` / `dsh-chroot` / `dsh-apply` and get a job number immediately, then check it with `dsh-root --status`. The WebUI has two new settings: a chroot timeout (default 1 hour, up to 24 hours) and a per-file write limit (default 512 MB, up to 16 GB), applied to new jobs. Auto-acceleration adds uv, bun, deno, poetry, composer, dotnet, bazel, and sbt; restricted-root chroot blocks a few more high-risk syscalls. Defaults are unchanged, so upgrading needs no configuration changes.

> **v3.17.2 update:** fixes a problem that could stop DSH Go from starting. A new profile's config file contains a single `[]`; the module used to append its prompt entry after it, which broke the YAML. It now removes that line first, and profiles broken by older versions are repaired automatically. Uninstall also leaves other plugin rows that DSH added to the same insert list alone.

## What it lets you do

With this module, the agent inside DSH Go can:

- inspect Android apps, modules, and system files with real root
- install APKs and edit system files as root, with an automatic backup and rollback
- stage files on read-only partitions for the next boot, with automatic disablement if boot goes wrong
- run package installs, builds, and tests on a faster route while ordinary commands stay unchanged
- queue every job, with time limits, cancellation, and a record of what ran

In one sentence: it gives the agent a **root operator that queues work, keeps a way back, and knows which road to take**.

## Why it is worth installing

- **Real root with limits**: inspect the system, install APKs, and edit system files without detours. Package tasks such as `apt` / `dpkg` keep only the capabilities they need, run in a private environment, and restore file ownership and security context afterwards. Chroot enters the rootfs through a trusted helper shipped with the module and drops privileges before running anything from the rootfs; root mode also blocks ptrace, bpf, io_uring, and similar operations with seccomp.
- **One at a time, time-limited, cancellable**: a single background worker runs root, file-transaction, and acceleration jobs one by one, so nothing fights over the same files. Timeouts clean up the whole process group; a running job can be cancelled in the WebUI. After a reboot, queued jobs are marked “not executed” and interrupted jobs “state unknown”; nothing silently re-runs.
- **A way back for edits**: `dsh-apply` backs up before changing, checks permissions, owner, and security label before writing, verifies after replacing, and supports rollback by transaction ID. Read-only files can be staged for the next boot; if boot fails, the next boot disables the whole staged batch. After a worker crash, startup reconciles unfinished transactions by target hash; the WebUI blocks restart while a transaction is running.
- **Heavy work gets a fast lane**: package installs, builds, and tests automatically use chroot; ordinary commands, interactive terminals, and piped input stay on proot. Both share the same Ubuntu tree, and if chroot is unavailable the command falls back to proot without breaking normal use. Supplementary groups are rediscovered if the App starts after the worker, so `/sdcard` works in chroot.
- **Visible errors and history**: error output written by a command is now shown and recorded in the error log. Every root, chroot, and file-transaction job leaves an audit summary; logs can be filtered, searched, and copied, and an optional hash chain is available. Verification now catches missing chain fields, a missing anchor, and truncated chain starts.
- **Quiet background that recovers**: an idle worker sleeps on events instead of polling; on this phone, 60 idle seconds used about 5 CPU ticks (about 0.08% of one core). While a job runs, the monitor uses shell built-ins for waiting/timing and one `stat` per 100ms for both stdout/stderr caps instead of forking `sleep`/`date` every tick. A missing state directory or channel subdirectory is rebuilt, and logs, backups, and job records have retention limits.
- **Finds its way in a new environment**: auto-detection only trusts known DSH Go package names, so another app cannot impersonate DSH Go by faking directories. The app data directory, Ubuntu rootfs, and busybox are auto-detected and can be configured under `config/`. DSH Go is recognized whether it starts in tawcroot or classic proot, and the root channel lives at `/root/.dsh-root.v3` inside Ubuntu. The prompt is installed in every DSH profile, including profiles created later.
- **A plain-language web console**: Status, Settings, Logs, Maintenance, and About pages, with a small question-mark help button for each status and setting. Test the root bridge, restart the service, copy diagnostics, undo a staged file, or roll back a change without learning jargon.
- **Local first, nothing sneaky**: module scripts do not access the network and never self-upgrade. Updates are only suggested in the UI and are applied by you in SukiSU.

## Installation

1. Download `DSH-Root-Bridge-v3.19.0.zip` from [Releases](https://github.com/KunLunZhu/DSH-Root-Bridge/releases/latest)
2. Flash it in KernelSU / SukiSU
3. Reboot the phone
4. Start or restart DSH Go
5. In SukiSU, open **DSH Root Bridge → WebUI → Test Root** and check for `uid=0(root)`

**Requirements**

- Rooted with KernelSU / SukiSU, with busybox available
- DSH Go installed with at least one profile initialized. If the module is flashed before that, start DSH Go and reboot once.
- The module auto-detects the app directory, rootfs, and busybox for trusted DSH Go packages. For a renamed build, multiple DSH Go installations, or custom paths, set `config/app-package`, `config/app-data-dir`, `config/rootfs-dir`, or `config/busybox`.

After the phone reboots, the DSH Go engine usually does not need another restart: the worker writes the prompt plugin into every profile and DSH hot-reloads it. If a new conversation still has no root prompt, restart the DSH Go engine once.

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
- `dsh-run --root -- 'command'` forces the restricted-root chroot; it fails instead of falling back to proot fake root, and cannot be combined with `--proot`.

## What it does not do

- **It does not give you root**: KernelSU / SukiSU must already be installed.
- **It is not a brick rescue tool**: if Android cannot boot, you still need recovery / a rescue plan. Boot protection only covers the case where the module starts normally.
- **It is not a full sandbox**: the DSH Go Ubuntu environment is still proot by default; chroot is an on-demand acceleration route, not a security box. The trusted helper keeps rootfs programs from running before the privilege drop, but it is not isolation against a malicious rootfs.
- **It does not decide for you**: which command to run and which file to change is still your decision or your agent’s.
- Primarily tested on KernelSU / SukiSU. Other root managers can still be detected through busybox, but full behavior has not been verified everywhere.

## Troubleshooting

- **Bridge not ready / test fails**: tap **Restart background service** in the WebUI; if that does not help, reboot the phone.
- **Acceleration unavailable**: check the reason under the status rows or `/data/adb/dsh-ksu-bridge/chroot-probe.log`; heavy commands stay on proot and `dsh-root` keeps working.
- **No root prompt in a new conversation**: first check that `profiles/*/cordis.patch.yml` points to `index-v2.js`; if it still does not appear, restart the DSH Go engine.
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
- The queue lives in DSH Go's app-private Ubuntu rootfs (host `files/runtime/rootfs/root/.dsh-root.v3`, guest `/root/.dsh-root.v3`); `queue/` and `queue-chroot/` only set priority. The worker wakes on `inotifyd` events plus a FIFO and does not poll at high frequency while idle.
- File transactions are handled by `bin/dsh-txn`: the original is backed up with hash, mode, owner, SELinux context, and xattrs; new content is written to a temporary file and atomically renamed; rollback refuses to overwrite a target that changed after the transaction. Startup reconciles `prepared` transactions (new target → committed, old target → aborted, otherwise conflict with backup kept); a running transaction blocks WebUI restart.
- Read-only partitions use staged Overlay files: `dsh-apply stage` writes `overlay/files/` and the `manifest`; `post-fs-data.sh` writes `pending` before mounting, `boot-confirm.sh` waits for `sys.boot_completed=1`, and an unconfirmed or interrupted boot disables the whole batch next time.
- Chroot jobs run under `chroot-run.sh` in a private mount namespace, then enter the rootfs through the module-owned `bin/dsh-chroot-helper`, which drops privileges first: app mode becomes the App UID and keeps supplementary groups, and switches to the App's SELinux domain when available (it falls back automatically and still restores file contexts afterwards); root mode keeps only package-management capabilities (chown/dac_override/fowner/fsetid/setgid/setuid), blocks ptrace, userfaultfd, bpf, perf_event_open, keyctl, io_uring, open_by_handle_at, unshare, and setns with seccomp, and does not mount the host `/proc`, `/sys`, or `/sdcard`; root mode restores ownership and SELinux contexts afterwards. No rootfs `setpriv`, `env`, or `readlink` runs before the drop.
- Auto-acceleration policy lives in one table, `client/accel-policy`. The shim, `dsh-run`, and installer all read it; commands outside the table, interactive ones, and piped-input commands stay on proot.

### Paths, configuration, and environment

The module keeps three stable aliases in its state directory; the WebUI and scripts use them:

```text
/data/adb/dsh-ksu-bridge/channel  -> current DSH Go .dsh-root.v3 queue
/data/adb/dsh-ksu-bridge/rootfs   -> current Ubuntu rootfs
/data/adb/dsh-ksu-bridge/busybox  -> current busybox
```

Path resolution order:

- DSH Go app data: `DSH_ROOT_APP_DATA` > `config/app-data-dir` > `config/app-package` > auto-scan `/data/user/0/*/files/runtime` (trusted package names only; requires `rootfs` and `rootfs/root`; tawcroot/Direct mode has `dev-view`, classic proot mode does not, and both are supported; exactly one trusted candidate is auto-selected; directories from other apps are ignored)
- dev-view: `DSH_ROOT_APPDIR` > `config/dev-view-dir` > derived from app data; this is the legacy channel location, consulted only to migrate an old channel during upgrades
- channel: fixed at `$ROOTFS/root/.dsh-root.v3` (guest `/root/.dsh-root.v3`); if a legacy dev-view channel exists and the new one does not, the worker moves it over on upgrade
- rootfs: `DSH_ROOT_ROOTFS` > `config/rootfs-dir` > derived from app data
- busybox: `DSH_ROOT_BUSYBOX` > `config/busybox` > common root-manager paths > `command -v busybox`

Common configuration under `/data/adb/dsh-ksu-bridge/config/`:

| File | Purpose |
| --- | --- |
| `app-package` / `app-data-dir` / `rootfs-dir` | Manual DSH Go package name or paths (for renamed builds); legacy `dev-view-dir` is only consulted when migrating an old channel |
| `busybox` | Manual busybox path |
| `accel` | `0` disables auto-acceleration; missing or `1` enables it |
| `txn-keep` / `done-keep` / `done-max-mb` | Transaction backup count, task-record count and size limits |
| `audit-max-kb` / `audit-rotations` / `audit-full-cmd` / `audit-chain` | Audit size, rotation, full commands, hash chain |
| `worker-log-kb` / `error-log` | Worker log cap and error logging toggle |
| `file-limit-kb` | Per-file write cap for root/chroot jobs (KiB); default 524288 (512 MiB), range 1024-16777216 |
| `chroot-timeout` | WebUI chroot timeout (seconds, 1-86400), default 3600; mirrored by the worker to the same-named file in the channel directory |
| `chroot-root-allow` | Optional root-chroot command-prefix allowlist; scripts are capped at 4096 bytes and submitted environment variables are ignored for root jobs when active |

Environment: `DSH_ROOT_TIMEOUT` (one-off root timeout override; defaults to the WebUI setting of 300 s, queue time excluded), `DSH_CHROOT_TIMEOUT` (one-off chroot timeout override; defaults to the WebUI setting of 3600 s), `DSH_JOB_DETACH=1` (submit in background), `DSH_ACCEL_DISABLE=1` (stay on proot for one run), `DSH_ROOT_STATEDIR`, `DSH_ROOT_CHANNEL_NAME`, plus the path overrides and limits below:

| Variable | Default | Purpose |
| --- | --- | --- |
| `DSH_ROOT_APP_DATA` | auto-detected | DSH Go app data directory |
| `DSH_ROOT_APPDIR` | auto-detected | Legacy DSH Go `dev-view` directory (migration only; may be omitted) |
| `DSH_ROOT_ROOTFS` | auto-detected | Ubuntu rootfs directory |
| `DSH_ROOT_BUSYBOX` | auto-detected | busybox path |
| `DSH_ROOT_MAX_OUTPUT_BYTES` | `8388608` | Per-stream output cap (8 MiB) |
| `DSH_ROOT_SCRIPT_MAX_BYTES` | `1048576` | Root/chroot script cap (1 MiB) |
| `DSH_ROOT_PAYLOAD_MAX_BYTES` | `134217728` | File-transaction payload cap (128 MiB) |
| `DSH_ROOT_FILE_LIMIT_KB` | `524288` | Per-file write cap for root/chroot jobs (KiB); `config/file-limit-kb` takes precedence |

### Commands and exit codes

| Command | Purpose |
| --- | --- |
| `dsh-root [--detach] 'command'` | Run an Android root command; `--status JOB` checks a result |
| `dsh-apply [--detach] replace/delete/stage/unstage/rollback` | Edit files, stage read-only partitions, roll back transactions |
| `dsh-run 'command'` | Auto-select proot/chroot; `--root` forces the restricted-root chroot and conflicts with `--proot` |
| `dsh-chroot [--root] [--detach] 'command'` | Explicit chroot; App UID by default, restricted root with `--root` |

For long tasks (downloads, package installs, builds), add `--detach` before `dsh-root` / `dsh-chroot` / `dsh-apply`, or set `DSH_JOB_DETACH=1`. Submission prints `job=<id>` immediately and exits 0; query it later with `dsh-root --status <id>`. The worker still runs one job at a time, so other jobs queue while a long task runs, and the usual timeout still applies.

| Exit code | Meaning |
| --- | --- |
| `0` | Success; with `--detach` it means the job was submitted |
| Other | The command’s own exit code |
| `124` | Timed out; process group cleaned up |
| `125` | Output limit exceeded, worker restarted while the job was running (state unknown), or client wait expired (use the job id to check) |
| `126` | Module not ready, or worker restarted while the job was queued (not executed) |
| `143` | Cancelled in the WebUI; process group cleaned up |

### Prompt injection

There is one prompt plugin file, with the prompt text next to it:

```text
/root/.dsh/root-bridge-prompt/index-v2.js
/root/.dsh/root-bridge-prompt/prompt.txt
```

The plugin reads `prompt.txt` each time it assembles the system prompt, so changing the prompt text does not need an engine restart. The worker adds a reference to it in every found `root/.dsh/profiles/*/cordis.patch.yml` (once per profile; an old `index.js` reference is replaced in place with `index-v2.js`, which DSH hot-reloads), with backups under `/data/adb/dsh-ksu-bridge/backups/`. A newly created DSH Go profile starts with only `[]` in its patch file; the worker removes that line before adding the prompt so the YAML stays valid, and profiles broken by older versions are repaired automatically on worker start or maintenance. A new profile or a changed profile configuration triggers full maintenance; uninstalling removes only the module's two prompt lines, keeps the other profile configuration, and restores `[]` if only comments remain. A conversation loads only its own profile, so the prompt is not stacked from multiple profiles.

### Security boundaries

- The premise of this module is that **code inside the DSH Go app can submit root jobs**. That is a design premise, not a sandbox boundary.
- Restricted root in chroot reduces what package scripts can do: before the drop it runs only the trusted helper shipped with the module, not rootfs `setpriv`/`env`/`readlink`; it still runs as UID 0 and executes rootfs bash after the drop. Do not treat it as strong isolation against a malicious rootfs or kernel.
- Input validation, the managed-file self-check, the optional audit hash chain, and the optional `chroot-root-allow` allowlist reduce accidents and add traceability; they are not a sandbox. The allowlist is a shell prefix check, not a complete command audit; while it is active, root-mode chroot jobs ignore the submitted environment file and keep only a minimal PATH/HOME plus `DEBIAN_FRONTEND=noninteractive`, so environment assignments cannot bypass the script check.
- By default the audit log stores only a command hash and redacted summary, without environment variables, stdin, or file contents; full commands require opting in. The hash chain detects edits, missing chain fields, middle-record deletion, a missing anchor, a truncated chain start, and rotation anomalies; legacy unchained records before enabling are allowed by enable time, and re-enabling starts a new segment. Someone with root can rewrite the chain state, so it is not external audit evidence.
- Module scripts do not access the network. The WebUI’s update check only requests the GitHub API when clicked; updates are confirmed by you in SukiSU and never installed automatically.

### Tests and development

- Run all local Node test suites with `sh tests/run-all.sh`; they cover the persistent WebUI shell, log rendering, audit and hash chain, acceleration policy, queues, transaction reconciliation and delete races, uninstall ownership, the chroot security boundary, late-starting App groups and App-context matching, large Chroot cleanup and retry, boot guard, fake-link cache, worker units and recovery validation, path compatibility, prompt hot reload, and version consistency.
- Release packages are built with `python3 scripts/package-release.py` (a clean working tree is required by default), which derives the file list from Git, fixes permissions, and prints the file count and `.sha256`.
- The on-device script `tests/device-live-check.sh` covers 30-plus end-to-end checks: single worker, timeout, cancel, stdout/stderr, chroot/proot, supplementary groups and `/sdcard`, `dsh-run --root`, ptrace boundaries, input limits, audit chain, allowlist, transaction reconciliation, path aliases, channel self-heal, security self-check, cgroup, and restart recovery.
- The release zip includes `DEVELOPMENT.md` and `tests/` for local verification.
- See [DEVELOPMENT.md](DEVELOPMENT.md) for constraints, the full device acceptance checklist, release steps, and the security model.
