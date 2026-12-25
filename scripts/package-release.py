#!/usr/bin/env python3
"""Build the DSH Root Bridge release zip from the Git working tree.

The release file list comes from Git instead of a hand-maintained list:
tracked files are always used, and --allow-dirty also includes untracked,
non-ignored files so a new file can be tested before it is committed. A clean
working tree is required by default so published zips match a commit.

Permissions follow the Git index, except tests/*.test.js are always 0644.
Zip timestamps use the HEAD commit time (or SOURCE_DATE_EPOCH) so rebuilding
the same tree gives the same zip bytes.

The script validates the version files, checks the generated zip (contents,
permissions, CRC), and writes <zip>.sha256 next to the output.
"""

import argparse
import hashlib
import os
import shutil
import stat
import subprocess
import sys
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Files whose absence would make the release unusable. The zip contents are
# still derived from Git; this is only a last line of defence.
REQUIRED = (
    "CHANGELOG.md",
    "DEVELOPMENT.md",
    "README.md",
    "README_EN.md",
    "bin/dsh-chroot-helper",
    "client/dsh-apply",
    "client/dsh-chroot",
    "client/dsh-root",
    "client/dsh-run",
    "client/lib.sh",
    "customize.sh",
    "dsh-rootd.sh",
    "lib/paths.sh",
    "lib/worker-core.sh",
    "lib/worker-job.sh",
    "lib/worker-sync.sh",
    "module.prop",
    "scripts/check-version.js",
    "scripts/package-release.py",
    "share/root-bridge-prompt.js",
    "share/root-bridge-prompt.txt",
    "src/dsh-chroot-helper.c",
    "tests/package-release.test.js",
    "tests/run-all.sh",
    "uninstall.sh",
    "update.json",
    "watchdog.sh",
    "webroot/app.js",
    "webroot/index.html",
    "webroot/style.css",
)


def fail(message):
    print(f"package-release: {message}", file=sys.stderr)
    raise SystemExit(1)


def git(args, check=True):
    result = subprocess.run(
        ["git", "-C", str(ROOT), *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if check and result.returncode != 0:
        fail("git " + " ".join(args) + ": " + result.stderr.decode("utf-8", "replace").strip())
    return result


def read_version():
    prop = (ROOT / "module.prop").read_text(encoding="utf-8")
    for line in prop.splitlines():
        if line.startswith("version="):
            version = line.split("=", 1)[1].strip()
            if version:
                return version
    fail("module.prop has no version=")
    return ""


def release_path(path):
    parts = path.split("/")
    if any(part.startswith(".") for part in parts):
        return False
    if parts[0] in ("node_modules", "__pycache__"):
        return False
    if path.endswith((".zip", ".sha256", ".pyc")):
        return False
    return True


def git_tracked_modes():
    entries = git(["ls-files", "-s", "-z"]).stdout.split(b"\0")
    modes = {}
    for entry in entries:
        if not entry:
            continue
        meta, path = entry.split(b"\t", 1)
        fields = meta.split()
        name = path.decode("utf-8")
        if fields[0] == b"160000":
            fail(f"submodule not supported in release package: {name}")
        if fields[0] not in (b"100644", b"100755"):
            fail(f"unsupported Git mode {fields[0].decode()} for {name}")
        modes[name] = 0o755 if fields[0] == b"100755" else 0o644
    return modes


def collect_files(allow_dirty, output):
    modes = git_tracked_modes()
    if allow_dirty:
        others = git(["ls-files", "--others", "--exclude-standard", "-z"]).stdout.split(b"\0")
        for raw in others:
            if not raw:
                continue
            name = raw.decode("utf-8")
            if name in modes:
                continue
            mode = os.stat(ROOT / name).st_mode
            modes[name] = 0o755 if mode & 0o111 else 0o644

    output_rel = None
    try:
        output_rel = output.resolve().relative_to(ROOT).as_posix()
    except ValueError:
        pass
    excluded = {output_rel, output_rel + ".sha256"} if output_rel else set()

    files = {}
    for name, mode in modes.items():
        if name in excluded or not release_path(name):
            continue
        full = ROOT / name
        if full.is_symlink():
            fail(f"release file must not be a symlink: {name}")
        if not full.is_file():
            fail(f"release file is missing: {name}")
        if name.startswith("tests/") and name.endswith(".test.js"):
            mode = 0o644
        files[name] = mode
    return files


def zip_date_time(epoch):
    stamp = time.gmtime(max(0, epoch))
    if stamp.tm_year < 1980:
        return (1980, 1, 1, 0, 0, 0)
    if stamp.tm_year > 2107:
        return (2107, 12, 31, 23, 59, 58)
    return (stamp.tm_year, stamp.tm_mon, stamp.tm_mday,
            stamp.tm_hour, stamp.tm_min, stamp.tm_sec)


def commit_epoch():
    override = os.environ.get("SOURCE_DATE_EPOCH")
    if override:
        try:
            return int(override)
        except ValueError:
            fail("SOURCE_DATE_EPOCH must be an epoch timestamp")
    result = git(["log", "-1", "--format=%ct"], check=False)
    text = result.stdout.decode("ascii", "replace").strip()
    if result.returncode == 0 and text.isdigit():
        return int(text)
    return int(time.time())


def build_zip(files, output, epoch):
    date_time = zip_date_time(epoch)
    tmp = output.with_name(f".{output.name}.tmp.{os.getpid()}")
    try:
        with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name in sorted(files):
                data = (ROOT / name).read_bytes()
                info = zipfile.ZipInfo(name, date_time=date_time)
                info.create_system = 3
                info.compress_type = zipfile.ZIP_DEFLATED
                info.external_attr = (stat.S_IFREG | files[name]) << 16
                info.flag_bits |= 0x800
                archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
        with zipfile.ZipFile(tmp) as archive:
            bad = archive.testzip()
            if bad is not None:
                fail(f"zip CRC check failed for {bad}")
            infos = archive.infolist()
            names = [info.filename for info in infos]
            if names != sorted(files):
                fail("zip file list differs from the Git file list")
            for info in infos:
                mode = (info.external_attr >> 16) & 0o777
                if mode != files[info.filename]:
                    fail(f"zip permission mismatch for {info.filename}: {mode:o}")
        os.replace(tmp, output)
    finally:
        if tmp.exists():
            tmp.unlink()
    os.chmod(output, 0o644)


def main():
    parser = argparse.ArgumentParser(
        description="Build DSH-Root-Bridge-<version>.zip from Git-tracked files.",
    )
    parser.add_argument("-o", "--output", help="output zip path (default: repo parent directory)")
    parser.add_argument("--allow-dirty", action="store_true",
                        help="allow a dirty tree and include untracked non-ignored files (local only)")
    parser.add_argument("--force", action="store_true", help="overwrite an existing output zip")
    args = parser.parse_args()

    if not shutil.which("node"):
        fail("node is required to run scripts/check-version.js")
    if not shutil.which("git"):
        fail("git is required to build the release file list")
    if git(["rev-parse", "--is-inside-work-tree"], check=False).returncode != 0:
        fail("not a Git working tree")

    # Refuse to package a version whose files disagree.
    checked = subprocess.run(["node", "scripts/check-version.js"], cwd=ROOT)
    if checked.returncode != 0:
        fail("version consistency check failed")

    version = read_version()
    output = Path(args.output).expanduser() if args.output else ROOT.parent / f"DSH-Root-Bridge-{version}.zip"
    output = output.resolve()

    status = git(["status", "--porcelain", "--untracked-files=all"]).stdout.decode("utf-8")
    dirty = bool(status.strip())
    if dirty and not args.allow_dirty:
        fail("working tree is dirty; commit first (or pass --allow-dirty for a local build)")
    if args.allow_dirty and dirty:
        print("warning: working tree is dirty; packaging working tree contents", file=sys.stderr)

    if output.exists() and not args.force:
        fail(f"output already exists: {output} (use --force to replace it)")
    if output.exists() and output.is_dir():
        fail(f"output is a directory: {output}")
    output.parent.mkdir(parents=True, exist_ok=True)

    files = collect_files(args.allow_dirty, output)
    missing = [name for name in REQUIRED if name not in files]
    if missing:
        fail("required release file missing: " + ", ".join(missing))

    if args.allow_dirty and dirty:
        tracked = set(git_tracked_modes())
        extra = sorted(name for name in files if name not in tracked)
        if extra:
            print("warning: included untracked files: " + ", ".join(extra), file=sys.stderr)

    build_zip(files, output, commit_epoch())
    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    sidecar = output.with_name(output.name + ".sha256")
    sidecar.write_text(f"{digest}  {output.name}\n", encoding="utf-8")
    os.chmod(sidecar, 0o644)

    print(f"version: {version}")
    print(f"files: {len(files)}")
    print(f"zip: {output}")
    print(f"zip_bytes: {output.stat().st_size}")
    print(f"sha256: {digest}")
    print(f"sha256_file: {sidecar}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
