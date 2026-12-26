# DSH Root Bridge

**A trustworthy real-root entrance for the agent inside DSH Go: queued commands, reversible edits, and automatic acceleration for heavy work.**

[简体中文](README.md) · [Changelog](CHANGELOG.md) · [Development and tests](DEVELOPMENT.md)

[![简体中文](https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-README-7c5cfc?style=flat-square)](README.md)
[![Version](https://img.shields.io/github/v/release/KunLunZhu/DSH-Root-Bridge?style=flat-square&color=7c5cfc)](https://github.com/KunLunZhu/DSH-Root-Bridge/releases)
[![Downloads](https://img.shields.io/github/downloads/KunLunZhu/DSH-Root-Bridge/total?style=flat-square&color=2bb8e6)](https://github.com/KunLunZhu/DSH-Root-Bridge/releases)
[![Platform](https://img.shields.io/badge/platform-KernelSU%20%2F%20SukiSU-6d5dfc?style=flat-square)](#installation)

Author: KunLunZhu (渣男) · Current version: v3.19.0

> **v3.19.0 update:** fixes the “channel unavailable” case when DSH Go starts with classic proot. The module used to look for the `dev-view` directory created by the other launch mode (tawcroot/Direct), which classic proot does not create, so the worker never found DSH Go. Both modes are now recognized and the root channel lives at `/root/.dsh-root.v3` inside Ubuntu; upgrades migrate the old channel automatically. Defaults are unchanged — flash and reboot.

## 🎯 At a glance

| What you worry about | How the module answers |
| --- | --- |
| An agent with root goes rogue | **One serial queue + restricted root**: one job at a time; restricted root keeps only the capabilities package tools need and blocks ptrace, bpf, io_uring and similar operations |
| A bad edit cannot be undone | **Transactional rollback**: back up first, check mode, owner and security label, then roll back by transaction ID; read-only files can be staged and are disabled automatically if a boot goes wrong |
| Package installs, builds and tests are slow | **Automatic fast lane**: heavy commands take chroot automatically, ordinary commands stay on proot, and the module falls back automatically when chroot is unavailable |
| No idea what the agent did | **Audit + error log + WebUI**: job summaries, error output and live status can be browsed, searched and copied |
| It breaks when DSH Go starts differently | **Both modes recognized**: tawcroot/Direct and classic proot both find DSH Go; the root channel lives at `/root/.dsh-root.v3` inside Ubuntu |

> **In one sentence:** it gives the agent a **root operator** that queues work, keeps a way back, and chooses its own road.

### 📊 Capability radar

![DSH Root Bridge capability radar: root safety, rollback, auto acceleration, task order, audit trail, DSH integration](https://cdn.jsdelivr.net/gh/KunLunZhu/DSH-Root-Bridge@main/.github/assets/advantage-radar-en.png)

> Qualitative illustration by capability, not a benchmark; higher is better.

### 📏 Key numbers

| Metric | Value |
| --- | --- |
| Background worker | **1**, one serial queue |
| Auto-accelerated commands | **47 command classes** |
| Idle for 60 seconds | about **0.08%** of one core (author's test phone) |
| File rollback | **transactional**, with content-hash checks |
| Runtime modes | **tawcroot/Direct + classic proot** |
| Local regression | **25 suites** passing |

## 💪 Why it is worth installing

| Advantage | What it actually does |
| --- | --- |
| 🛡️ **Real root, but held back** | Inspect the system, install APKs and edit system files without detours; restricted root keeps only package-management capabilities and blocks ptrace, bpf, io_uring and similar operations; chroot enters the rootfs through the module's trusted helper and drops privileges first, without running rootfs `setpriv` / `env` before the drop, and restores file ownership and security context afterwards. |
| 🚦 **One at a time, time-limited, cancellable** | A single background worker runs root, file-transaction and acceleration jobs one by one; timeouts clean up the whole process group; a running job can be cancelled in the WebUI; after a reboot, queued jobs are marked “not executed” and interrupted jobs “state unknown” — nothing is silently re-run. |
| 🧯 **A way back for edits** | `dsh-apply` backs up first, checks permissions, owner and security label before writing, verifies after replacing, and rolls back by transaction ID. Read-only files can be staged for the next boot; if boot fails, the next boot disables the whole batch. After a worker crash, startup reconciles unfinished transactions by content hash; the WebUI blocks restart while a transaction is running. |
| ⚡ **Heavy work gets a fast lane** | Package installs, builds and tests automatically use chroot; ordinary commands, interactive terminals and piped input stay on proot. Both share the same Ubuntu tree, and if chroot is unavailable the command falls back to proot; supplementary groups are rediscovered if the App starts after the worker, so `/sdcard` works in chroot. |
| 🔍 **Visible errors and history** | Error output is shown and recorded in the error log; every root, chroot and file-transaction job leaves an audit summary; logs can be filtered, searched and copied, with an optional hash chain; verification catches missing chain entries, a missing anchor, and a truncated chain start. |
| 🌙 **Quiet background that recovers** | Idle time waits on events instead of polling; on the author's test phone, 60 idle seconds used about 5 CPU ticks (about 0.08% of one core). A missing state directory or channel subdirectory is rebuilt, and logs and backups have retention limits. |
| 🧭 **Finds its way in a new environment** | Auto-detection only trusts known DSH Go package names, so another app cannot impersonate DSH Go by faking directories. The app data directory, Ubuntu rootfs and busybox are auto-detected and can be configured under `config/`. DSH Go is recognized whether it starts in tawcroot or classic proot, and the root channel lives at `/root/.dsh-root.v3` inside Ubuntu. The prompt is installed in every DSH profile, including profiles created later. |
| 🖥️ **A plain-language web console** | Status, Settings, Logs, Maintenance and About pages, with a small question-mark help button for each status and setting. Test the root bridge, restart the service, copy diagnostics, undo a staged file, or roll back a change. |
| 📴 **Local first, nothing sneaky** | Module scripts do not access the network and never self-upgrade. Updates are only suggested in the UI and are applied by you in SukiSU. |

## Installation

1. Download `DSH-Root-Bridge-v3.19.0.zip` from [Releases](https://github.com/KunLunZhu/DSH-Root-Bridge/releases/latest)
2. Flash it in KernelSU / SukiSU
3. Reboot the phone
4. Start or restart DSH Go
5. In KernelSU / SukiSU, open **DSH Root Bridge → WebUI → Test Root** and check for `uid=0(root)`

**Requirements**

- Rooted with KernelSU / SukiSU, with busybox available
- DSH Go installed with at least one profile initialized. If the module is flashed before that, start DSH Go and reboot once.
- The module auto-detects the app directory, rootfs and busybox for trusted DSH Go packages. For a renamed build, multiple DSH Go installations, or custom paths, set `config/app-package`, `config/app-data-dir`, `config/rootfs-dir`, or `config/busybox`.

> Flashing or upgrading the module zip still requires a phone reboot. After the reboot, the DSH Go engine usually does not need another restart: the worker writes the prompt plugin into every profile and DSH hot-reloads it. If a new conversation still has no root prompt, restart the DSH Go engine once. DSH Go can start in either tawcroot/Direct or classic proot mode.

## 💬 Everyday use

No need to memorize commands — just ask the agent in DSH Go:

| Scenario | What you say |
| --- | --- |
| Inspect the system and modules | “Use root to list the modules installed on my phone.” |
| Install an APK | “Install this APK.” |
| Edit a system file | “Change this system file, but back it up first so I can roll back.” |
| Swap the hosts file on a system partition | “Stage this hosts file for the system partition; I want it active after the next reboot.” |
| Install dependencies, build, run tests | “Install the dependencies / build the project / run the tests.” |

The agent automatically uses `dsh-root`, `dsh-apply`, or `dsh-run`. You can also run commands yourself:

```sh
dsh-root 'id'                    # run one Android command
dsh-apply replace /data/... --from ./new.conf
dsh-apply rollback TXID
dsh-run 'npm ci'                 # choose proot or chroot automatically
dsh-chroot 'make -j8'            # force chroot
```

- `dsh-apply` works on one file at a time; `stage` only stages an existing file on a read-only partition, it cannot add new files
- To install an APK, put it in `/data/local/tmp/` first and ask the agent to run `pm install -r`
- If acceleration is not what you want, force proot with `dsh-run --proot -- 'command'`
- `dsh-run --root -- 'command'` runs in a restricted-root chroot; if the root probe is unavailable it fails instead of silently staying on proot's fake root; `--proot` and `--root` cannot be used together

## 🚫 What it does not do

- **It does not get you root**: the phone must already have KernelSU / SukiSU.
- **It is not a brick rescue tool**: if an edit prevents the system from booting, you still need recovery or a rescue plan; boot protection only covers cases where the module can still start.
- **It is not a complete sandbox**: DSH Go's Ubuntu environment is still proot by default; chroot is an on-demand acceleration path, not a security sandbox. The trusted helper only guarantees that rootfs programs do not run before the drop; it does not defend against a malicious rootfs.
- **It does not make decisions for you**: which commands to run and which files to change are up to you or the agent.
- Primarily verified on KernelSU / SukiSU; other root managers can auto-detect busybox, but their full behavior has not been verified.

## 🩺 Troubleshooting

| Symptom | What to do |
| --- | --- |
| Channel not ready / test failed | In the WebUI, tap “Restart background”; if it still fails, reboot the phone |
| Acceleration shows unavailable | Read the reason under the status bar or `/data/adb/dsh-ksu-bridge/chroot-probe.log`; heavy commands stay on proot automatically and `dsh-root` still works |
| A new conversation has no root prompt | First check that `profiles/*/cordis.patch.yml` points to `index-v2.js`; if it still does not appear, restart the DSH Go engine once |
| An update is not shown | Pull to refresh the module list in SukiSU; right after a release a cache may be stale (clear the SukiSU cache, not its data) |
| Overlays did not apply | Make sure the phone was rebooted; if boot protection fired, the whole staged batch was disabled and must be staged again |
| An edit went wrong and I want it back | Find the transaction in the WebUI's Maintenance page, or run `dsh-apply rollback TXID` |
| I want to see what ran before | Open the WebUI's Logs → Audit log; audit summaries remain after job records are pruned |

## 🧹 Uninstall

Uninstall the module in KernelSU / SukiSU and reboot. Uninstall stops the background processes, removes the root clients and prompt plugin, deletes the app-private queue directory, and restores command entries such as `npm` / `pnpm` / `apt` that were shadowed by acceleration; transaction backups and audit logs remain under `/data/adb/dsh-ksu-bridge/` for troubleshooting or recovery.

> If you find it useful, a Star is appreciated. You can also scan the QR codes on the WebUI's About page to support the author. It is entirely optional; the module works the same without it.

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
