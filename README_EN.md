# DSH Root Bridge

**Give DSH GO the phone's real root with guardrails: queued commands, least-privilege root, backups before edits and rollback when something breaks; boot protection disables bad startup changes; installs, builds, and tests (including `python -m pip`) are accelerated automatically — plus a web console and audit log.**

[![简体中文](https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-README-7c5cfc?style=flat-square)](README.md)
[![Version](https://img.shields.io/github/v/release/KunLunZhu/DSH-Root-Bridge?style=flat-square&color=7c5cfc)](https://github.com/KunLunZhu/DSH-Root-Bridge/releases)
[![Downloads](https://img.shields.io/github/downloads/KunLunZhu/DSH-Root-Bridge/total?style=flat-square&color=2bb8e6)](https://github.com/KunLunZhu/DSH-Root-Bridge/releases)
[![Platform](https://img.shields.io/badge/platform-KernelSU%20%2F%20SukiSU-6d5dfc?style=flat-square)](#installation)

Author: KunLunZhu (渣男) · Current version: v3.14.0

> **v3.14.0 update:** The watchdog now recreates a missing state directory and brings the worker back automatically; the audit log page has a Verify chain button; every WebUI page has a purpose note and every setting explains its job, impact, and recommendation in plain language; the device test script now covers job limits, the chroot-root allowlist, the audit chain, and the security self-check.

## Why it stands out

> With root, what matters most is not flashy features — it is **reliability** and **safety**.

### First, peace of mind: reliable and safe

| Strength | What it gives you |
| --- | --- |
| Concurrency | 🔒 **Single-worker queue**: root, chroot, and transaction jobs run one at a time, never concurrently; root goes first |
| Permissions | 🧱 **Restricted root**: `apt` / `dpkg` keep only the few capabilities they need; private mounts with no host `/proc`, `/sys`, or `/sdcard`; ownership and SELinux restored afterwards |
| Fallback | ⏱️ The timer starts only when a job runs; on timeout TERM then KILL the whole process group; after a reboot queued jobs are “not executed”, interrupted jobs “state unknown”, and nothing auto-re-runs |
| Rollback | 🛡️ Backup before edits, verify after replacement, recover on failure, roll back by transaction ID; read-only files can be staged for the next boot with boot protection |
| Network | 🚫 All logic is local; module scripts never access the network; updates only prompt you for confirmation in SukiSU |
| Audit | 🕵️ Every root / chroot / transaction job goes to the audit log and survives task-record cleanup; by default only a hash and redacted summary are stored, without environment variables, stdin, or file contents; full commands need opting in |

### Then the nice part: smooth and fast

| Strength | What it gives you |
| --- | --- |
| Real root | 👑 Inspect the system, install APKs, and edit system files without detours |
| Acceleration | ⚡ Package installs, builds, and tests automatically go to chroot; ordinary commands and terminals stay on proot |
| Console | 🖥️ Web console for status, logs, changes, and transactions; test the root bridge, restart the service, copy diagnostics |
| Lean | 🧹 Transaction backups, task records, audit logs, and the worker log all have retention limits and rotation, with automatic cleanup and adjustable defaults |

## What it helps you do

With this module, the assistant in DSH can:

- inspect Android apps, modules, and system files
- install APKs as root and edit system files, with automatic backups and rollback
- stage files on read-only partitions for the next boot, with automatic rollback if boot fails
- automatically use the faster route for package installs, builds, and tests in Ubuntu, while ordinary commands stay unchanged
- run jobs one at a time in a queue, with a built-in web console for status, logs, and changes
- keep an audit summary for every root / chroot / transaction job; environment variables, stdin, and file contents are not recorded by default

> **Starting with v3.8, it is not just one more root command. It is a root operator that queues work, keeps a way back, and knows which road to take.**

## At a glance

| What you get | Before | Now in v3.14.0 |
| --- | --- | --- |
| Heavy commands | Everything took the slower proot route | Package installs, builds, tests, and `python -m pip` automatically take the **Chroot fast lane** |
| Light commands / terminal | You had to pick a route yourself | Automatically stay on proot; interactive I/O keeps working normally |
| Transaction backups | One copy per change, growing forever | Keep the latest 20 by default; older ones are cleaned up automatically, with a configurable limit and a manual cleanup button |
| Task records | Completed jobs stayed in the queue forever | Keep the latest 100 and at most 200 MB by default; older jobs are cleaned up automatically |
| Interface | Looked like a debug panel, hard to read | Alien spaceship console layout with chamfered panels, raised buttons, dark instrument-style status strips, and plain-language settings |
| Permissions | Individual root commands | One queue, time limits, restricted root, and automatic ownership / security-context restoration |
| When something goes wrong | Fix it yourself | If acceleration is unavailable, commands stay on proot; `dsh-root` / `dsh-apply` keep working |
| Looking back at history | Successful jobs disappeared after cleanup | The audit log keeps summaries and hashes, merges rotated files, and supports keyword search |
| Running now | Only a number | The status page shows the current job, type, mode, and elapsed time, and can cancel it |
| Boot guard | No idea how often it triggered | The status page shows count, state, and reason; the Maintenance page lists the newest 20 disabled manifests |
| Reading logs | Status, command, and hashes jammed into one block | Terminal-style rows with status / command / error output separated and secondary details folded away |
| Idle background | Woke every 0.1 s even with no jobs, keeping the CPU busy | Sleeps until a job arrives; idle CPU drops from about 30% of one core to nearly zero |
| Light palette | Status rows, navigation, and header were still dark blocks in light mode | All use light glass panels close to the background while keeping chamfers, status colors, and heartbeat lines |
| Idle maintenance | Still spawned more than twenty child processes every minute | Full sync only runs on change; otherwise it checks a signature and log size, cutting idle maintenance further |
| Security boundaries | No input size limits or audit chain | Job input validation and limits, optional audit hash chain, rootfs self-check, and optional chroot-root command prefix allowlist |
| Understandability | Status, settings, and buttons were all jargon | Each page has a purpose note, every setting lists job / impact / recommendation, and status rows use plain names |

The Ubuntu environment inside DSH Go is a comfortable room, but normally it cannot touch the real Android system. This module builds a bridge: your assistant can hand root-required work to it, and the module queues it, limits its runtime, and keeps a way back. Heavy Ubuntu work is automatically placed on the chroot fast lane.

## Chroot auto-scheduling: keeping the fast lane for heavy work

Previously there was only the proot route: every file operation went through a layer of translation. Now the module checks whether a command is worth taking the fast lane before choosing a route:

```mermaid
flowchart TD
    A[You ask the assistant to run a command] --> B{Automatic scheduler}
    B -->|Package install / build / test / bulk file work| C[Chroot fast lane]
    B -->|Ordinary command / interactive terminal / piped input| D[Original proot route]
    B -->|Android system operation| E[dsh-root / dsh-apply]
    C -.->|Unavailable or acceleration disabled| D
```

### Three approaches at a glance

| | proot only | Force everything into chroot | This module: auto-scheduling |
| --- | --- | --- | --- |
| Ordinary commands and interactive terminals | Works | May not be appropriate | **Stay on proot** |
| Package installs, builds, tests | Slower route | Fast, but you have to manage it | **Automatically sent to chroot** |
| Ubuntu files | One copy | May need a second copy | **Shared Ubuntu rootfs** |
| Manual selection | No need to choose | You must remember to switch | Ignore it by default, control it when you want |
| Failure handling | Up to you | Can affect interactive use | If unavailable at startup, stay on proot |

### What takes the fast lane

| What you are doing | Route | Why |
| --- | --- | --- |
| `npm / pnpm / pip` package installs | chroot | Heavy on file, process, and path operations |
| `python -m pip` / `python -m pytest` modules | chroot | Direct calls use the same policy table; ordinary scripts stay on proot |
| `make / cmake / ninja / cargo / go` builds | chroot | Builds repeatedly read and write many files |
| `pytest / tox / nox` or bulk file processing | chroot | Long-running, syscall-intensive work |
| `apt / dpkg` package management | chroot (restricted root) | Needs real root while avoiding sensitive host areas |
| Small ordinary commands and interactive terminals | proot | Keeps immediate output and the original environment |
| Commands with piped input, a TTY, or special directories | proot | Play it safe; do not switch blindly |
| Modules, system files, APKs | `dsh-root` / `dsh-apply` | Android-side root work, kept separate from Ubuntu scheduling |

### Five reasons to trust the scheduler

1. **No configuration**: you do not need to rewrite commands; the module picks the route.
2. **No blind switching**: light commands, interactive terminals, piped input, and special directories stay on proot.
3. **No second system**: chroot and proot share the same Ubuntu directory, so packages installed in one are visible in the other.
4. **No mess**: chroot runs in a private mount environment that disappears when the job ends; file ownership and security context are restored automatically.
5. **Graceful fallback**: if chroot is unavailable or auto-acceleration is turned off, commands stay on proot; `dsh-root` and `dsh-apply` are unaffected.

You can still control it yourself:

```sh
dsh-run 'npm ci'          # auto-select proot or chroot
dsh-run 'apt-get update'  # package managers use restricted root automatically
dsh-chroot 'make -j8'     # explicitly run in chroot (App UID)
dsh-chroot --root 'apt-get install -y hello'  # explicitly run as restricted root
```

How much faster a command runs depends on the command and the device; the module’s job is to **send suitable heavy work into the fast lane and keep delicate commands on the safe route** — smart acceleration, not blindly switching everything.

## Why it is reliable

Many people are not afraid of root itself; they are afraid of breaking something. This module closes the most dangerous gaps in advance:

| Concern | How it protects you |
| --- | --- |
| Concurrency | Two root commands fighting over the same files? No. Root commands and automatic chroot jobs use two queues, but a single background worker runs them one at a time; root goes first, never concurrently |
| Hangs | A command hanging, heating up the phone, or leaving stray processes? Queued jobs do not spend their timeout; the timer starts when they actually run, and timeout sends TERM then KILLs the whole process group |
| Reboot | A pending job silently running again after a reboot? Queued jobs are marked “not executed”, interrupted jobs “state unknown”, and nothing is automatically re-run |
| Power loss | Failure or power loss halfway through editing a system file? The original is backed up first; the new content is written to a temporary file and permissions, owner, and SELinux label are checked before an atomic replacement, then verified again; if anything goes wrong, the backup is restored |
| Undo | Want to undo a change? Replace/delete operations leave a transaction record that can be rolled back by transaction ID (TXID); recent records are visible in the WebUI |
| Read-only | A read-only system partition change prevents booting? Changes can be staged for the next boot with individual rollback; if boot does not complete within 600 seconds, the whole staged set is disabled next time, and the status page shows the trigger count and reason |
| Backups | Old transaction backups piling up? Only the latest 20 committed or rolled-back backups are kept by default; failed or unfinished backups are retained. The limit is configurable and the Maintenance page has a manual cleanup button |
| Records | Completed task records piling up? Keep the latest 100 and at most 200 MB by default, deleting from the oldest end; the newest five and anything finished in the last minute are kept |
| Prompt | The assistant does not know root is available? A short prompt is injected into new conversations, explaining `dsh-root`, `dsh-apply`, and `dsh-run` |
| Heavy work | Heavy commands are slow in proot? The scheduler sends common package installs, builds, and tests to chroot while light commands stay on proot |
| Background | Cannot tell what the background service is doing? A built-in web console shows status, tests, restart, logs, staged changes, and transaction rollback |
| Network | Hidden network access or forced upgrades? All logic is local; module scripts do not access the network; updates only prompt you and are applied by you |
| Output | One noisy command filling storage? Command output has a size cap (8 MiB per output stream by default); file edits are capped at 128 MiB; jobs stop with a clear error when exceeded |
| Errors | Exceptions going unnoticed? Optional error logging records failed, timed-out, output-limited, or interrupted jobs and shows them in the WebUI |
| History | Want to know what ran before? The audit log records the summary, hash, and result of every root / chroot / transaction job; it merges rotated files, stays after task records are cleaned, and supports search, filtering, and copy |

A plain root shell can also run commands. What this module adds is discipline around the riskiest parts: **queuing, time limits, backups, verification, rollback, and visibility**.

## Feature list

- **Run Android root commands**: `dsh-root 'command'`, with automatic timeout cleanup.
- **Schedule heavy Ubuntu commands**: `dsh-run` chooses between proot and chroot automatically; heavy work goes to chroot, ordinary commands stay as they were.
- **Manual acceleration**: `dsh-chroot 'command'` runs in chroot; `dsh-chroot --root` uses restricted root.
- **Python module acceleration**: direct `python -m pip install`, `python3 -m pytest`, and similar module calls use the same policy table; ordinary `python script.py`, `-c`, and `--help` stay on proot.
- **Visible boot guard**: the status page shows boot-guard state, total trigger count, latest reason, and disabled file count; the Maintenance page lists the newest 20 disabled manifests with paths and can clear them; the worker also confirms a late successful boot, so slow boots are not misclassified; the total count does not get lost when old manifests are pruned.
- **Cancel long jobs**: while a job is running, the status page offers a two-step Cancel button; the same worker terminates the job group and records `cancelled` in the audit log.
- **Bounded worker log**: `worker.log` rotates to `worker.log.1` when it exceeds the configured KB limit (default 1 MB, adjustable in Settings).
- **Idle power saving**: when there are no jobs the worker no longer polls on a timer; it watches the queue directories with the system `inotifyd` and wakes as soon as a job arrives. Acceleration entry points are only reinstalled on startup, rootfs changes, or module updates.
- **No unnecessary idle maintenance**: the worker only compares a rootfs/module signature; when nothing changed it skips re-installing clients, rewriting config, or re-probing chroot. The status page shows wake mode, maintenance interval, and last maintenance time.
- **Bounded job inputs**: before running a job the worker rejects symlinks, wrong file types, and scripts, env files, metadata, or transaction payloads over their limits, with a clear error message.
- **Security self-check**: on startup and configuration changes it checks ownership, permissions, and SELinux context of managed client/shim files and reports problems on the status page.
- **Optional audit hash chain**: enable it in Settings; each audit record then carries a sequence number and hash chain that can be checked with `dsh-audit verify`. It detects edits or deletions, though someone with root can also rewrite the chain state.
- **Optional chroot-root allowlist**: configure command prefixes in `config/chroot-root-allow` and chroot root mode will only run matching single-line commands without shell control operators.
- **A way back for system edits**: `dsh-apply` backs up files before changing them and supports rollback.
- **Try read-only partition changes safely**: files on `/system` and similar partitions can be staged for the next boot; startup protection disables a bad batch.
- **Transaction backup cleanup**: keep the latest 20 by default, clean old transaction backups automatically, and clean manually at any time.
- **Task record cleanup**: keep the latest 100 and at most 200 MB by default, clean automatically, and clean manually from the Maintenance page; removed jobs can no longer be queried with `--status`.
- **Long-term privileged-task audit**: successful, failed, timed-out, output-limited, expired-while-queued, and worker-restart-interrupted jobs all get a record in `audit.log`; the Logs page merges rotated files and can search across all rotated audit files; by default only a command hash and redacted summary are stored, without environment variables, stdin, or file contents.
- **A built-in WebUI**: Status, Settings, Logs, Maintenance, and About pages, all explained in plain language; the interface uses an alien spaceship console style with chamfered panels, light/dark palettes, and flowing light.
- **Visible background diagnostics**: the status page shows wake mode, maintenance interval, last maintenance time, and security self-check result; copied diagnostics include the same fields.
- **Safe after WebUI restarts**: the watchdog moves the supervisor and itself out of the SukiSU app cgroup, so the worker keeps running when the manager goes to background or is cleaned up.
- **Friendly to new users**: the small ? button next to a section or setting opens a modal with the purpose and job / impact / recommendation details without taking page height; settings keep one short hint; status rows use plain names such as “Acceleration (normal)” and “Acceleration (package install)”; the Help section starts with a first-time guide.
- **Newest log entries first**: both the audit log and the error log render newest to oldest, so the latest record is visible as soon as the page opens; refreshing scrolls back to the top, and auto-refresh no longer interrupts reading position.
- **New conversations know the rules**: the assistant is told how the root bridge works without repeating the explanation.
- **Local-first**: module scripts do not access the network; updates are confirmed by you in SukiSU.

## What it does not do

- **It does not give you root**: you need KernelSU / SukiSU already installed.
- **It does not decide for you**: which command to run and which file to change is still your decision or your assistant’s.
- **It is not a brick rescue tool**: if a change makes Android unbootable, you still need recovery / a rescue plan. Boot protection only covers a module that is already running.
- **It is not a full Linux container**: the DSH Go Ubuntu environment is still proot by default. chroot is an on-demand acceleration route, not a security sandbox.

## Who it is for

- People who use DSH Go on a phone rooted with KernelSU / SukiSU.
- People who want their assistant to install APKs, inspect system files, or edit configuration without breaking the phone.
- People who regularly install packages, build projects, or run tests inside Ubuntu and want heavy work to avoid unnecessary detours.
- People who keep a recovery plan before changing boot-related files. Root is powerful; treat it with respect.

## Installation

1. Flash `DSH-Root-Bridge-v3.14.0.zip` in KernelSU / SukiSU.
2. Reboot the phone.
3. Start (or restart) DSH Go.
4. In SukiSU, open DSH Root Bridge → WebUI → tap **Test Root**.
5. See `uid=0(root)` and `u:r:ksu:s0`; the bridge is ready.

**Requirements**

- A phone rooted with KernelSU / SukiSU (with busybox available).
- DSH Go installed with the default package name `io.github.ccch1mneyyy.dsh_app`.
- The DSH Go `web` profile initialized. If the module is flashed before DSH Go has initialized it, start DSH Go and reboot once.

Restart the DSH Go engine once after installation (or simply reboot the phone) so new conversations load the updated system prompt.

## Everyday use

You do not need to memorize commands. Just ask DSH, for example:

- “Use root to list the modules installed on my phone.”
- “Install this APK.”
- “Change this system file, but back it up first so I can roll back.”
- “Stage this hosts file for `/system`; I want it active after the next reboot.”
- “Install the dependencies / build the project / run the tests.”

The assistant automatically uses `dsh-root`, `dsh-apply`, or `dsh-run`. You can also type commands yourself:

```sh
dsh-root 'id'                       # run an Android command
dsh-root 'ls /data/adb/modules'     # list the module directory
dsh-root --status JOB_ID            # check a job result
```

Use `dsh-apply` for files:

```sh
dsh-apply replace /data/... --from ./new.conf
dsh-apply rollback TXID

dsh-apply stage /system/... --from ./new.conf
dsh-apply unstage /system/...
```

- `replace`: edit a file on a writable partition with a backup, failure recovery, and TXID rollback.
- `stage`: stage a file on a read-only partition for the next boot; startup protection disables the batch if boot gets into trouble.
- Single files only; no whole-directory replacement or adding new files to read-only partitions.

To install an APK, copy it to `/data/local/tmp/` first:

```sh
dsh-root 'pm install -r /data/local/tmp/app.apk'
```

For split APKs (base + split), use `pm install-multiple`. A normal user can also open the system installer; root is not always required.

### Ubuntu auto-acceleration

After flashing the module, heavy Ubuntu commands such as package installs, builds, and tests are automatically routed to chroot when appropriate; you do not need to change anything. To choose a route manually or debug:

```sh
dsh-run 'npm ci'          # auto-select proot or chroot
dsh-run 'apt-get update'  # package managers use restricted root automatically
dsh-chroot 'make -j8'     # explicitly run in chroot (App UID)
dsh-chroot --root 'apt-get install -y hello'  # explicitly use restricted root
```

- Only non-interactive commands without piped input are switched automatically; your interactive terminal stays on proot, so output does not get buffered until the end.
- Light git operations such as `git status`, `diff`, `log`, `show`, `blame`, `grep`, and `add` stay in proot instead of paying the chroot startup cost; listing-only operations such as `tar -tf` and `unzip -l` stay in proot too; only bulk operations such as `clone`, `fetch`, `checkout`, `reset`, real extraction, and archive creation run under chroot automatically.
- chroot and proot share the same Ubuntu directory, so packages are visible in both.
- `Chroot (app)` and `Chroot (root)` are probed and shown separately. A failed root probe only affects `apt` / `dpkg`: they stay on proot with a clear “root acceleration unavailable, package installs may fail” warning, while app-mode acceleration keeps working. Details are in `chroot-probe.log`.
- If chroot is unavailable, a command is unsuitable, or auto-acceleration is disabled, the command stays on proot; `dsh-root` and `dsh-apply` are unaffected.
- `apt` / `dpkg` jobs automatically return changed file ownership to the app at the end, so proot can still write to those files.
- Auto-acceleration waits up to one hour by default; adjust with the `DSH_CHROOT_TIMEOUT` environment variable. `DSH_ACCEL_DISABLE=1` disables auto-routing for one command.
- Root commands do not time out while they are queued. If the client stops waiting, it prints a job id that can be checked with `dsh-root --status <id>`; do not submit the same job again.

## WebUI: five tabs

Bottom navigation, from left to right: **Status / Settings / Logs / Maintenance / About**.

- **Status**: one full-width row each for Background Worker, Auto Supervisor, root bridge, Chroot (app), Chroot (root), error logging, boot guard, command timeout, and staged changes. Rows and spacing are tighter so the nine status bars fit on one screen more easily. While a job runs, the current job type, mode, and elapsed time are shown with a Cancel button; if boot protection triggered, the count, latest reason, and disabled file count are shown. Buttons: Test Root, Restart background service, Copy diagnostics. A failed probe shows a reason line under the status rows.
- **Settings**: split into **Common / Appearance / Logs and retention** tabs; command timeout, auto-acceleration, error logging, and auto-refresh live in Common; Appearance offers theme and font style (Modern / Serif); transaction backup, task record, audit log, worker log, and full-command settings live in Logs and retention.
- **Logs**: switch between **Audit log** and **Error log** at the top; the last choice is remembered. Both use a dark terminal-style viewer: each record shows time, status, type, and duration first, then the command with a `$` prompt; error output is marked and highlighted separately, while job ids, command fingerprints, sources, and transaction ids fold into Details. Without a search the audit log merges rotated files with the current file and shows the last 64 KB; with a search it scans all rotated audit files and shows up to the newest 200 matches. It supports success / failure / root / chroot / transaction filters, keyword search for commands, job ids, paths, or transaction ids, refresh, copy, and clear (clear requires confirmation). The error log only records failures, timeouts, and other exceptions (toggle in Settings; may contain command output). Clearing error logs does not affect the audit log.
- **Maintenance**: shows staged changes only when present, with individual undo; the **Boot guard** card lists the newest 20 disabled manifests with paths and can clear them; recent 5 change records are expandable and committed records can be rolled back; **Clean transaction backups** applies the current retention limit immediately; the **Task records** card shows the completed-job count and disk usage, with a manual cleanup action.
- **About**: version, author, project home, changelog, update check, support the author, join the feedback QQ group (524244143, answer: root极限玩家), star on GitHub, and help.

## Safety notes

- Root is powerful and dangerous. Before changing boot-related files, make sure you have recovery / a rescue plan.
- The module handles queuing, timeouts, cleanup, backups, and rollback; it does not decide whether a command or file change is a good idea.
- Background processes started by a job are cleaned up when the job ends; unfinished jobs are not automatically re-run after a reboot.
- Boot protection for staged changes only works if the module starts normally. If Android cannot boot at all, you still need recovery.
- Error logs may contain command summaries and error output. The audit log stores redacted command summaries and transaction target paths by default; enabling “record full command” adds the first 300 bytes of the raw command, which may contain tokens, passwords, or private-key paths. Review before sharing.
- The audit log supports traceability. The optional hash chain detects direct log edits, deleted records, or a mismatching old chain state, but the app UID can already run root operations through the bridge and can also rewrite the chain state; it is not a strong isolation boundary. The submission source is self-reported and informational only.
- Job input validation (symlink/type/size checks), the managed-file self-check, and the optional `chroot-root-allow` allowlist reduce accidental mistakes and attack surface; they are not a sandbox. Callers that can run root commands still have broad power. See “Security model and threat boundaries” in `DEVELOPMENT.md`.
- Only KernelSU / SukiSU and the default DSH Go package are supported; other package names or profile paths need adaptation.
- Auto-acceleration is not magic: speed depends on the command and device. Ordinary commands, interactive terminals, and uncertain operations stay on proot.

## Troubleshooting

- **Bridge not ready / test fails**: tap **Restart background service** in the WebUI; if that fails, reboot the phone.
- **Chroot (app) shows unavailable**: confirm you still have real root; check `/data/adb/dsh-ksu-bridge/chroot-probe.log`. When unavailable, heavy commands stay on proot and `dsh-root` still works.
- **Chroot (root) shows failed**: read the reason under the status rows or `chroot-probe.log`. Automatic `apt` / `dpkg` stay on proot and warn that package installs may fail; app-mode chroot, `dsh-root`, and `dsh-apply` remain available. The worker re-probes after the rootfs is repaired.
- **No root prompt in a new conversation**: restart the DSH Go engine (or reboot the phone); the prompt depends on the `web` profile and Cordis loading.
- **Update check does not show a new version**: refresh the module list in SukiSU; clear SukiSU's cache (not data) if a fresh release is still hidden.
- **Staged change did not take effect**: make sure you rebooted; if boot protection triggered, the whole staged batch is disabled and needs to be staged again.
- **Boot guard shows previous triggers**: check the count and reason under **Boot guard** on the Status page; `timeout` means boot did not confirm within 600 seconds, and `interrupted` means the phone rebooted or lost power before confirmation. Full details are in `/data/adb/dsh-ksu-bridge/overlay/boot.log`.
- **Cancel a running job**: the Status page shows **Cancel** while a job runs; tap it twice to confirm. The worker terminates the job group and records `cancelled` in the audit log.
- **`worker.log` is too large**: lower **Worker log max size** in Settings; the next worker check rotates the current file to `worker.log.1`.
- **Transaction backups are taking space**: lower **Backup retention** in Settings, then tap **Clean transaction backups** on the Maintenance page.
- **Task records are taking space**: lower **Task record retention** or **Task record maximum size** in Settings, then tap **Clean old task records** on the Maintenance page; removed jobs can no longer be queried with `dsh-root --status`.
- **More detailed errors**: enable error logging on the Logs page, reproduce the issue, then check again.
- **Want to see what ran before**: open the audit log on the WebUI Logs page; summaries remain in `audit.log` after task records are cleaned. Enable full commands in Settings first if you need the raw prefix, and check for sensitive data.

## For tinkerers (technical reference)

**Exit codes**

| Code | Meaning |
| --- | --- |
| `0` | Job succeeded |
| Other | The command’s own exit code |
| `124` | Timed out; process group has been cleaned up |
| `125` | Output exceeded the limit, the worker restarted while the job was running (state unknown), or the client wait expired (the job may still be queued/running; check its job id) |
| `126` | Root bridge not ready, or worker restarted while the job was queued (not executed) |
| `143` | Cancelled by the WebUI Cancel button; job group has been cleaned up |

**Environment variables**

| Name | Default | Description |
| --- | --- | --- |
| `DSH_ROOT_TIMEOUT` | `300` | Execution timeout for `dsh-root` / `dsh-apply` jobs in seconds, 1–86400; queue time is not counted |
| `DSH_CHROOT_TIMEOUT` | `3600` | chroot job timeout in seconds, 1–86400 |
| `DSH_ACCEL_DISABLE` | unset | Set to `1` to make auto-routing stay on proot for this command |
| `DSH_ROOT_MAX_OUTPUT_BYTES` | `8388608` | Per-stream output cap (8 MiB) |
| `DSH_ROOT_FILE_LIMIT_KB` | `524288` | Per-file write limit for ordinary jobs (about 256 MiB) |
| `DSH_ROOT_ERROR_LOG_BYTES` | `262144` | Error-log rotation threshold (about 256 KiB) |
| `DSH_ROOT_SCRIPT_MAX_BYTES` | `1048576` | Maximum script size for root/chroot jobs (1 MiB); larger jobs are rejected |
| `DSH_ROOT_ENV_MAX_BYTES` | `1048576` | Maximum chroot env file size (1 MiB) |
| `DSH_ROOT_META_MAX_BYTES` | `65536` | Maximum size of job metadata files such as kind, target, cwd (64 KiB) |
| `DSH_ROOT_PAYLOAD_MAX_BYTES` | `134217728` | Transaction payload limit (128 MiB), matching dsh-txn |
| `DSH_ROOT_SOURCE` | `cli` | Self-reported submission source (for example `cli` or `assistant`), written to the audit record for information only |
| `DSH_ROOT_STATEDIR` | `/data/adb/dsh-ksu-bridge` | State, transactions, staged files, and logs |
| `DSH_ROOT_CHANNEL_NAME` | `.dsh-root.v3` | Queue channel name inside the app-private directory |
| `DSH_FAKE_LINKS_TTL` | `600` | Cache lifetime for the fake-link scan (seconds); expiration forces a rescan |

**Common paths**

- State directory: `/data/adb/dsh-ksu-bridge/`
- Error log: `/data/adb/dsh-ksu-bridge/error.log`
- Error logging toggle: `/data/adb/dsh-ksu-bridge/config/error-log` (`1` on, `0` off)
- Audit log: `/data/adb/dsh-ksu-bridge/audit.log` (0600, JSON Lines, size-based rotation)
- Audit-log file size: `/data/adb/dsh-ksu-bridge/config/audit-max-kb` (64–16384 KB, default 1024)
- Audit-log rotations: `/data/adb/dsh-ksu-bridge/config/audit-rotations` (1–10, default 3)
- Audit full-command toggle: `/data/adb/dsh-ksu-bridge/config/audit-full-cmd` (`1` on, off by default)
- Audit hash-chain toggle: `/data/adb/dsh-ksu-bridge/config/audit-chain` (`1` on, off by default); chain state in `audit.chain`
- Transaction backups: `/data/adb/dsh-ksu-bridge/transactions/<txid>/`
- Backup retention: `/data/adb/dsh-ksu-bridge/config/txn-keep` (1–500, default 20)
- Task record count limit: `/data/adb/dsh-ksu-bridge/config/done-keep` (20–2000, default 100)
- Task record size limit: `/data/adb/dsh-ksu-bridge/config/done-max-mb` (20–2000 MB, default 200)
- Worker log size cap: `/data/adb/dsh-ksu-bridge/config/worker-log-kb` (64–16384 KB, default 1024); current `worker.log`, old `worker.log.1`
- Fake-link scan cache marker: `/data/adb/dsh-ksu-bridge/fake-links.marker`
- Staged read-only files: `/data/adb/dsh-ksu-bridge/overlay/` (`manifest`, `pending`, `pending.timeout`, `boot.log`)
- Boot-guard counter: `/data/adb/dsh-ksu-bridge/overlay/boot-guard.count`; latest info: `last-guard`; history: `boot-guard.history`; disabled manifests: `manifest.disabled.*` (newest 20 kept)
- Clients: `/usr/local/bin/dsh-root`, `/usr/local/bin/dsh-apply`, `/usr/local/bin/dsh-run`, `/usr/local/bin/dsh-chroot`
- Acceleration config: `/data/adb/dsh-ksu-bridge/config/accel` (`0` disables auto-acceleration; missing or `1` enables it)
- Optional chroot-root command prefix allowlist: `/data/adb/dsh-ksu-bridge/config/chroot-root-allow` (one prefix per line; an empty file or comments only leaves it unrestricted)
- Idle diagnostics state: `/data/adb/dsh-ksu-bridge/worker.state` (wake mode / maintenance interval), `worker.maint` (last maintenance time), `security.state` (self-check)
- chroot probe log: `/data/adb/dsh-ksu-bridge/chroot-probe.log`
- chroot probe failure reasons: `/data/adb/dsh-ksu-bridge/chroot-probe-app.reason` and `/data/adb/dsh-ksu-bridge/chroot-probe-root.reason`
- chroot ready markers: `chroot-ready` (app) and `chroot-root-ready` (root) in the channel directory
- Scheduler: `/usr/local/lib/dshroot/accel.sh`; single policy table: `/usr/local/lib/dshroot/accel-policy`; command entry mapping under `/usr/local/lib/dsh-accel/`

**Injected system prompt**

The module installs a tiny prompt plugin into DSH’s `web` profile so new conversations know how to use the root bridge:

```text
This device has DSH Root Bridge (real root): use `dsh-root '<command>'` for Android commands (if the command contains a single quote, switch to double quotes or escape it); for system-file content changes, prefer `dsh-apply` (replace/delete/stage/unstage/rollback; run `--help` first), and use `dsh-root` only for operations it does not support; do not use `mcp__phone__android_shell`. `dsh-root 'id'` should report uid=0 and context=u:r:ksu:s0; proot's id/su does not count. If it returns `job=<id>`, use `dsh-root --status <id>` to check its state; do not submit it again. Only a subset of module-enabled common heavy Ubuntu commands (package installs, builds, tests, archives, etc.) automatically run under chroot; when you need to force a route, use `dsh-run` (`--chroot`/`--proot`, add `--root` for root chroot; put the command after `--`).
```

It is removed automatically when the module is uninstalled; normal use requires no manual editing.

**Shared rootfs notes**

- After a chroot job ends, ownership of files changed by the job is restored to the app and SELinux contexts are repaired. Real-root tasks such as `apt` / `dpkg` receive only the capabilities needed for package management and do not see the host’s `/proc`, `/sys`, or `/sdcard`.
- The root-mode probe uses the same private mount namespace, minimal `/dev`, and restricted capabilities as real root jobs and never mounts the host `/proc` or `/sys`; it checks the capability set with `setpriv --dump` and verifies that a `chroot` operation is denied.
- DSH Go’s proot/tawcroot represents some hard links as `tawcroot:link:*` symbolic links. Before a chroot job, the module turns these back into real hard links so both chroot and proot can read them (for example, Git repositories). Scan results are cached; metadata changes in `runtime/tawcroot/link` invalidate the cache, and the scan is forced every 10 minutes.

## Uninstall

Uninstall the module in KernelSU / SukiSU and reboot. Uninstalling stops background processes, removes the root clients and prompt plugin, clears the app-private `.dsh-root.v3` queue directory, and restores the original `npm` / `pnpm` / `apt` command entry points that auto-acceleration shadowed. Transaction backups and the audit log remain under `/data/adb/dsh-ksu-bridge/` for debugging or recovery.

## Support the author

If this module saves you some trouble, you can support the author by scanning the Alipay / WeChat QR code in the WebUI under **About → Support the author**. It is completely optional; the module works the same without it.

## Development and tests

- `node tests/webui-persistent-shell.test.js`: regression tests for commands used by the WebUI in one persistent shell
- `node tests/webui-log-render.test.js`: checks terminal log parsing, grouping, escaping, and folded fields
- `node tests/audit-log.test.js`: checks audit fields, redaction, privacy defaults, transaction records, and rotation bounds
- `node tests/accel-policy.test.js`: checks that the auto-scheduler does not send commands down the wrong route
- `node tests/queue-lanes.test.js`: checks that root and chroot jobs are submitted to the correct queues
- `node tests/dsh-run-proot.test.js`: checks that `dsh-run --proot` really stays on proot
- `node tests/fake-links-cache.test.js`: checks that the fake-link scan cache skips unchanged scans and refreshes after a tawcroot change or TTL expiry
- `node tests/boot-guard.test.js`: checks Overlay boot-guard confirmation, timeout, interruption, counting, and pruning of old manifests
- `node tests/worker-log-rotate.test.js`: checks worker.log thresholds, invalid-config fallback, dynamic changes, and keeping one old file
- `node tests/worker-idle-wake.test.js`: checks event-driven wake start/stop and that acceleration entry points are only reinstalled when the rootfs or module changes
- `node tests/worker-units.test.js`: checks watchdog state-directory self-healing, the maintenance signature fast path, rootfs stamp, job input validation, queue priority, and chroot-root allowlist under mksh
- `node tests/audit-chain.test.js`: checks the audit hash chain, verify command, and tamper/state-anchor detection
- `node tests/version-consistency.test.js`: checks version consistency across runtime and doc files and exercises `scripts/set-version.js`
- `node tests/shell-syntax.test.js`: checks all shell scripts with mksh / bash and runs error-level shellcheck when installed
- `node scripts/check-version.js`: standalone version consistency check
- `tests/device-idle-check.sh`: on-device idle measurement (run in an Android root shell; 60 seconds by default, 0.2% single-core budget)
- `tests/device-live-check.sh`: end-to-end device check for single worker, timeout, cancel, chroot/proot paths, job limits, audit chain verification, chroot-root allowlist, security self-check, and optional restart recovery
- See [DEVELOPMENT.md](DEVELOPMENT.md) for constraints, the device test checklist, and release checks
