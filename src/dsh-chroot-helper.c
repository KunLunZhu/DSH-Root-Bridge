/*
 * dsh-chroot-helper — trusted chroot privilege boundary for DSH Root Bridge.
 *
 * The module installs this binary outside the app-writable Ubuntu rootfs. The
 * worker runs it as root; it chroots first and only then drops credentials
 * (App UID for app jobs, package-management capabilities for root jobs)
 * before exec'ing anything from the rootfs. No rootfs program (setpriv, env,
 * bash, ...) is ever executed with full root capabilities.
 *
 * Modes:
 *   exec    --mode app|root --rootfs DIR -- [PROGRAM [ARGS...]]
 *           Optional: --uid U --gid G --groups CSV --report
 *   resolve --rootfs DIR --path GUEST_PATH
 *   fix-links --rootfs DIR [--uid U --gid G]
 *           Convert tawcroot token symlinks in the rootfs to real hard links.
 *   protect -- PROGRAM [ARGS...]
 */

#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <limits.h>
#include <linux/audit.h>
#include <linux/capability.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>

#ifndef SECCOMP_RET_KILL_PROCESS
#define SECCOMP_RET_KILL_PROCESS 0x80000000U
#endif
#ifndef PR_CAP_AMBIENT
#define PR_CAP_AMBIENT 47
#endif
#ifndef PR_CAP_AMBIENT_CLEAR_ALL
#define PR_CAP_AMBIENT_CLEAR_ALL 4
#endif

#define DSH_HELPER_PREFIX "dsh-chroot-helper: "
#define DSH_TAWCROOT_LINK_PREFIX "tawcroot:link:"
#define DSH_TAWCROOT_LINK_PREFIX_LEN (sizeof(DSH_TAWCROOT_LINK_PREFIX) - 1)

#if defined(__aarch64__)
#define DSH_AUDIT_ARCH AUDIT_ARCH_AARCH64
#elif defined(__x86_64__)
#define DSH_AUDIT_ARCH AUDIT_ARCH_X86_64
#elif defined(__i386__)
#define DSH_AUDIT_ARCH AUDIT_ARCH_I386
#elif defined(__ritm__) || (defined(__arm__) && __ARM_ARCH >= 7)
#define DSH_AUDIT_ARCH AUDIT_ARCH_ARM
#else
#error unsupported architecture
#endif

static const int allowed_caps[] = {
  CAP_CHOWN, CAP_DAC_OVERRIDE, CAP_FOWNER, CAP_FSETID, CAP_SETGID, CAP_SETUID,
};
static const char allowed_caps_report[] =
  "chown,dac_override,fowner,fsetid,setgid,setuid";
#define ALLOWED_CAP_COUNT ((int)(sizeof(allowed_caps) / sizeof(allowed_caps[0])))

#define DSH_DENY_SYSCALL(nr) \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (nr), 0, 1), \
  BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA))

static int report_creds = 0;

static void die(const char *msg) {
  fprintf(stderr, DSH_HELPER_PREFIX "%s\n", msg);
  exit(1);
}

static void die_errno(const char *what) {
  fprintf(stderr, DSH_HELPER_PREFIX "%s: %s\n", what, strerror(errno));
  exit(1);
}

static int cap_index(int cap) {
  int i;
  for (i = 0; i < ALLOWED_CAP_COUNT; i++) {
    if (allowed_caps[i] == cap) return i;
  }
  return -1;
}

static int parse_ulong(const char *s, unsigned long *out) {
  char *end = NULL;
  unsigned long v;
  if (!s || !*s) return -1;
  errno = 0;
  v = strtoul(s, &end, 10);
  if (errno != 0 || !end || *end != '\0') return -1;
  *out = v;
  return 0;
}

static int parse_groups(const char *spec, gid_t **out, size_t *count) {
  char *copy;
  char *save = NULL;
  char *tok;
  size_t n = 0;
  gid_t *list = NULL;
  size_t cap = 0;

  *out = NULL;
  *count = 0;
  if (!spec || !*spec) return 0;
  copy = strdup(spec);
  if (!copy) return -1;
  for (tok = strtok_r(copy, ",", &save); tok; tok = strtok_r(NULL, ",", &save)) {
    unsigned long v;
    if (parse_ulong(tok, &v) != 0 || v > (unsigned long)UINT32_MAX) {
      free(copy);
      free(list);
      return -1;
    }
    if (n == cap) {
      size_t newcap = cap ? cap * 2 : 8;
      gid_t *nl = realloc(list, newcap * sizeof(*list));
      if (!nl) {
        free(copy);
        free(list);
        return -1;
      }
      list = nl;
      cap = newcap;
    }
    list[n++] = (gid_t)v;
  }
  free(copy);
  *out = list;
  *count = n;
  return 0;
}

static int set_caps(uint64_t effective, uint64_t permitted, uint64_t inheritable) {
  struct __user_cap_header_struct hdr;
  struct __user_cap_data_struct data[2];
  memset(&hdr, 0, sizeof(hdr));
  memset(data, 0, sizeof(data));
  hdr.version = _LINUX_CAPABILITY_VERSION_3;
  data[0].effective = (uint32_t)(effective & 0xffffffffU);
  data[0].permitted = (uint32_t)(permitted & 0xffffffffU);
  data[0].inheritable = (uint32_t)(inheritable & 0xffffffffU);
  data[1].effective = (uint32_t)(effective >> 32);
  data[1].permitted = (uint32_t)(permitted >> 32);
  data[1].inheritable = (uint32_t)(inheritable >> 32);
  return (int)syscall(SYS_capset, &hdr, data);
}

static int get_caps(uint64_t *effective, uint64_t *permitted, uint64_t *inheritable) {
  struct __user_cap_header_struct hdr;
  struct __user_cap_data_struct data[2];
  memset(&hdr, 0, sizeof(hdr));
  memset(data, 0, sizeof(data));
  hdr.version = _LINUX_CAPABILITY_VERSION_3;
  if (syscall(SYS_capget, &hdr, data) != 0) return -1;
  *effective = ((uint64_t)data[1].effective << 32) | data[0].effective;
  *permitted = ((uint64_t)data[1].permitted << 32) | data[0].permitted;
  *inheritable = ((uint64_t)data[1].inheritable << 32) | data[0].inheritable;
  return 0;
}

static uint64_t allowed_cap_mask(void) {
  uint64_t mask = 0;
  int i;
  for (i = 0; i < ALLOWED_CAP_COUNT; i++) mask |= (uint64_t)1 << allowed_caps[i];
  return mask;
}

static void verify_groups(const gid_t *want, size_t want_count) {
  int n = getgroups(0, NULL);
  gid_t *have;
  int i;
  size_t j;
  if (n < 0) die_errno("getgroups");
  have = calloc((size_t)(n > 0 ? n : 1), sizeof(*have));
  if (!have) die("out of memory");
  if (n > 0 && getgroups(n, have) < 0) die_errno("getgroups");
  if ((size_t)n != want_count) {
    free(have);
    die("supplementary group verification failed");
  }
  for (i = 0; i < n; i++) {
    int found = 0;
    for (j = 0; j < want_count; j++) {
      if (have[i] == want[j]) { found = 1; break; }
    }
    if (!found) {
      free(have);
      die("supplementary group verification failed");
    }
  }
  free(have);
}

static void report_groups(const gid_t *groups, size_t count) {
  int n = getgroups(0, NULL);
  gid_t *have;
  int i;
  if (n < 0) n = 0;
  have = calloc((size_t)(n > 0 ? n : 1), sizeof(*have));
  if (!have) die("out of memory");
  if (n > 0 && getgroups(n, have) < 0) n = 0;
  fprintf(stderr, DSH_HELPER_PREFIX "groups=");
  for (i = 0; i < n; i++) fprintf(stderr, "%s%lu", i ? "," : "", (unsigned long)have[i]);
  fprintf(stderr, " requested=%zu\n", count);
  free(have);
  (void)groups;
}

static void drop_bounding_and_caps(void) {
  uint64_t mask = allowed_cap_mask();
  uint64_t eff = 0, perm = 0, inh = 0;
  int cap;

  if (getuid() != 0 || geteuid() != 0) die("root mode requires uid 0");
  if (prctl(PR_CAP_AMBIENT, PR_CAP_AMBIENT_CLEAR_ALL, 0, 0, 0) != 0 && errno != EINVAL) {
    die_errno("clear ambient capabilities");
  }
  for (cap = 0; cap <= 63; cap++) {
    if (cap_index(cap) >= 0) continue;
    if (prctl(PR_CAPBSET_DROP, cap, 0, 0, 0) != 0 && errno != EINVAL) {
      die_errno("drop capability bounding set");
    }
  }
  if (set_caps(mask, mask, 0) != 0) die_errno("capset");
  if (get_caps(&eff, &perm, &inh) != 0) die_errno("capget");
  if (eff != mask || perm != mask || inh != 0) {
    die("capability verification failed");
  }
  for (cap = 0; cap <= 63; cap++) {
    int r = prctl(PR_CAPBSET_READ, cap, 0, 0, 0);
    if (cap_index(cap) >= 0) {
      if (r != 1) die("allowed capability missing from bounding set");
    } else if (r == 1) {
      die("capability bounding set verification failed");
    }
  }
}

static void install_seccomp(void) {
  /*
   * Root-mode jobs get UID 0 with only package-management capabilities. The
   * kernel allows same-UID ptrace when dumpable is set, so drop ptrace-like
   * entry points with seccomp as well, together with unprivileged kernel
   * attack-surface syscalls that package scripts never need. This does not
   * depend on user/PID namespaces (which some Android kernels disable).
   */
  struct sock_filter filter[] = {
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, (uint32_t)offsetof(struct seccomp_data, arch)),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, DSH_AUDIT_ARCH, 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, (uint32_t)offsetof(struct seccomp_data, nr)),
    DSH_DENY_SYSCALL(__NR_ptrace),
    DSH_DENY_SYSCALL(__NR_process_vm_readv),
    DSH_DENY_SYSCALL(__NR_process_vm_writev),
#ifdef __NR_kcmp
    DSH_DENY_SYSCALL(__NR_kcmp),
#endif
#ifdef __NR_pidfd_getfd
    DSH_DENY_SYSCALL(__NR_pidfd_getfd),
#endif
#ifdef __NR_userfaultfd
    DSH_DENY_SYSCALL(__NR_userfaultfd),
#endif
#ifdef __NR_bpf
    DSH_DENY_SYSCALL(__NR_bpf),
#endif
#ifdef __NR_perf_event_open
    DSH_DENY_SYSCALL(__NR_perf_event_open),
#endif
#ifdef __NR_keyctl
    DSH_DENY_SYSCALL(__NR_keyctl),
#endif
#ifdef __NR_io_uring_setup
    DSH_DENY_SYSCALL(__NR_io_uring_setup),
#endif
#ifdef __NR_open_by_handle_at
    DSH_DENY_SYSCALL(__NR_open_by_handle_at),
#endif
#ifdef __NR_unshare
    DSH_DENY_SYSCALL(__NR_unshare),
#endif
#ifdef __NR_setns
    DSH_DENY_SYSCALL(__NR_setns),
#endif
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
  };
  struct sock_fprog prog;
  prog.len = (unsigned short)(sizeof(filter) / sizeof(filter[0]));
  prog.filter = filter;
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) die_errno("no_new_privs");
  if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &prog) != 0) die_errno("seccomp filter");
}

static void chroot_into(const char *rootfs) {
  if (!rootfs || rootfs[0] != '/') die("--rootfs must be absolute");
  if (chroot(rootfs) != 0) die_errno("chroot");
  if (chdir("/") != 0) die_errno("chdir /");
}

static void exec_program(char *const *argv) {
  char *const envp[] = {
    (char *)"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    (char *)"HOME=/root",
    NULL,
  };
  if (!argv || !argv[0]) die("missing program");
  execve(argv[0], argv, envp);
  fprintf(stderr, DSH_HELPER_PREFIX "exec %s: %s\n", argv[0], strerror(errno));
  exit(127);
}

/* Apply the App's SELinux domain after dropping UID/GID. The worker passes
 * this only when the App process context has the same categories as the
 * rootfs, so files created by the job get the right labels without a full
 * rootfs relabel scan afterwards. */
static int write_self_context(const char *ctx) {
  int fd;
  ssize_t n;
  if (!ctx || !*ctx) return -1;
  fd = open("/proc/self/attr/current", O_WRONLY | O_CLOEXEC);
  if (fd < 0) return -1;
  n = write(fd, ctx, strlen(ctx));
  close(fd);
  return n == (ssize_t)strlen(ctx) ? 0 : -1;
}

static int parse_exec(int argc, char **argv) {
  const char *mode = NULL;
  const char *rootfs = NULL;
  const char *groups_spec = NULL;
  const char *app_context = NULL;
  const char *context_status = NULL;
  unsigned long uid = 0, gid = 0;
  int have_uid = 0, have_gid = 0;
  int context_fd = -1;
  gid_t *groups = NULL;
  size_t group_count = 0;
  int i = 2;
  char **prog = NULL;

  for (; i < argc; i++) {
    if (strcmp(argv[i], "--mode") == 0 && i + 1 < argc) {
      mode = argv[++i];
    } else if (strcmp(argv[i], "--rootfs") == 0 && i + 1 < argc) {
      rootfs = argv[++i];
    } else if (strcmp(argv[i], "--uid") == 0 && i + 1 < argc) {
      if (parse_ulong(argv[++i], &uid) != 0 || uid > 65535) die("invalid --uid");
      have_uid = 1;
    } else if (strcmp(argv[i], "--gid") == 0 && i + 1 < argc) {
      if (parse_ulong(argv[++i], &gid) != 0 || gid > 65535) die("invalid --gid");
      have_gid = 1;
    } else if (strcmp(argv[i], "--groups") == 0 && i + 1 < argc) {
      groups_spec = argv[++i];
    } else if (strcmp(argv[i], "--report") == 0) {
      report_creds = 1;
    } else if (strcmp(argv[i], "--context") == 0 && i + 1 < argc) {
      app_context = argv[++i];
    } else if (strcmp(argv[i], "--context-status") == 0 && i + 1 < argc) {
      context_status = argv[++i];
    } else if (strcmp(argv[i], "--") == 0) {
      prog = &argv[i + 1];
      break;
    } else {
      die("usage: exec --mode app|root --rootfs DIR [--uid N --gid N --groups CSV] [--report] [--context CTX --context-status FILE] -- PROGRAM [ARGS...]");
    }
  }
  if (!mode || !rootfs || !prog) die("exec: missing --mode, --rootfs or program");

  if (parse_groups(groups_spec, &groups, &group_count) != 0) die("invalid --groups");
  if (app_context != NULL || context_status != NULL) {
    int flags = O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC;
    if (strcmp(mode, "app") != 0) die("--context is only valid in app mode");
    if (app_context == NULL || context_status == NULL) {
      die("--context and --context-status must be used together");
    }
    if (strlen(app_context) < 4 || strlen(app_context) > 255 ||
        strchr(app_context, '\n') != NULL) {
      die("invalid --context");
    }
#ifdef O_NOFOLLOW
    flags |= O_NOFOLLOW;
#endif
    context_fd = open(context_status, flags, 0600);
    if (context_fd < 0) die_errno("open context status");
  }

  if (strcmp(mode, "root") == 0) {
    chroot_into(rootfs);
    drop_bounding_and_caps();
    if (prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) != 0) die_errno("set dumpable");
    install_seccomp();
    if (report_creds) {
      fprintf(stderr, DSH_HELPER_PREFIX "uid=0 gid=0 caps=%s\n", allowed_caps_report);
    }
  } else if (strcmp(mode, "app") == 0) {
    if (!have_uid || !have_gid) die("app mode requires --uid and --gid");
    chroot_into(rootfs);
    if (setgroups(group_count, group_count ? groups : NULL) != 0) die_errno("setgroups");
    if (setresgid((gid_t)gid, (gid_t)gid, (gid_t)gid) != 0) die_errno("setresgid");
    if (setresuid((uid_t)uid, (uid_t)uid, (uid_t)uid) != 0) die_errno("setresuid");
    if (getuid() != (uid_t)uid || geteuid() != (uid_t)uid ||
        getgid() != (gid_t)gid || getegid() != (gid_t)gid) {
      die("uid/gid verification failed");
    }
    verify_groups(groups, group_count);
    if (context_fd >= 0) {
      if (write_self_context(app_context) == 0) {
        (void)write(context_fd, "app\n", 4);
      } else {
        (void)write(context_fd, "fallback\n", 9);
      }
      close(context_fd);
      context_fd = -1;
    }
    if (report_creds) {
      uint64_t eff = 0, perm = 0, inh = 0;
      if (get_caps(&eff, &perm, &inh) != 0) die_errno("capget");
      fprintf(stderr, DSH_HELPER_PREFIX "uid=%lu gid=%lu caps=%s\n",
              (unsigned long)uid, (unsigned long)gid,
              (eff == 0 && perm == 0) ? "none" : "unexpected");
      report_groups(groups, group_count);
    }
  } else {
    die("invalid mode (expected app or root)");
  }
  free(groups);
  exec_program(prog);
  return 127;
}

static int parse_resolve(int argc, char **argv) {
  const char *rootfs = NULL;
  const char *path = NULL;
  char resolved[PATH_MAX];
  int i;
  for (i = 2; i < argc; i++) {
    if (strcmp(argv[i], "--rootfs") == 0 && i + 1 < argc) {
      rootfs = argv[++i];
    } else if (strcmp(argv[i], "--path") == 0 && i + 1 < argc) {
      path = argv[++i];
    } else {
      die("usage: resolve --rootfs DIR --path GUEST_PATH");
    }
  }
  if (!rootfs || !path || path[0] != '/') die("resolve: missing --rootfs or absolute --path");
  chroot_into(rootfs);
  if (!realpath(path, resolved)) die_errno("realpath");
  printf("%s\n", resolved);
  return 0;
}

struct fix_link_stats {
  unsigned long fixed;
  unsigned long missing;
  unsigned long errors;
  unsigned long unreadable;
  unsigned long cleaned;
};

static int fix_token_ok(const char *token) {
  const unsigned char *p = (const unsigned char *)token;
  if (!token || !*token) return 0;
  if (strcmp(token, ".") == 0 || strcmp(token, "..") == 0) return 0;
  for (; *p; p++) {
    if ((*p >= 'a' && *p <= 'z') || (*p >= 'A' && *p <= 'Z') ||
        (*p >= '0' && *p <= '9') || *p == '.' || *p == '_' || *p == '-') {
      continue;
    }
    return 0;
  }
  return 1;
}

static int fix_temp_name(const char *name) {
  const char *p;
  if (strncmp(name, ".dshfix.", 8) != 0) return 0;
  p = name + 8;
  if (!(*p >= '0' && *p <= '9')) return 0;
  while (*p >= '0' && *p <= '9') p++;
  if (*p != '.') return 0;
  p++;
  if (!(*p >= '0' && *p <= '9')) return 0;
  while (*p >= '0' && *p <= '9') p++;
  return *p == '\0';
}

static void make_fix_temp(char *buf, size_t len, unsigned long *counter) {
  snprintf(buf, len, ".dshfix.%ld.%lu", (long)getpid(), (*counter)++);
}

static int copy_fix_fallback(int dirfd, const char *name, int backfd, const char *token,
                             const struct stat *bst, int have_ids, uid_t uid, gid_t gid,
                             unsigned long *counter) {
  char tmp[64];
  int attempts = 0;

  for (;;) {
    int fd;
    make_fix_temp(tmp, sizeof(tmp), counter);
    if (S_ISLNK(bst->st_mode)) {
      char target[PATH_MAX];
      ssize_t n = readlinkat(backfd, token, target, sizeof(target) - 1);
      if (n < 0) return -1;
      target[n] = '\0';
      if (symlinkat(target, dirfd, tmp) != 0) {
        if (errno == EEXIST && ++attempts < 1000) continue;
        return -1;
      }
      if (renameat(dirfd, tmp, dirfd, name) != 0) {
        unlinkat(dirfd, tmp, 0);
        return -1;
      }
      return 0;
    }
    if (!S_ISREG(bst->st_mode)) return -1;
    fd = openat(backfd, token, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return -1;
    for (;;) {
      int out = openat(dirfd, tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
      if (out >= 0) {
        char buf[65536];
        ssize_t got;
        int failed = 0;
        while ((got = read(fd, buf, sizeof(buf))) > 0) {
          ssize_t done = 0;
          while (done < got) {
            ssize_t n = write(out, buf + done, (size_t)(got - done));
            if (n <= 0) { failed = 1; break; }
            done += n;
          }
          if (failed) break;
        }
        if (got < 0) failed = 1;
        (void)fchown(out, have_ids ? uid : bst->st_uid, have_ids ? gid : bst->st_gid);
        if (!failed && fchmod(out, bst->st_mode & 07777) != 0) failed = 1;
        {
          struct timespec times[2];
          times[0] = bst->st_atim;
          times[1] = bst->st_mtim;
          if (!failed && futimens(out, times) != 0) failed = 1;
        }
        if (close(out) != 0) failed = 1;
        if (failed) {
          unlinkat(dirfd, tmp, 0);
          close(fd);
          return -1;
        }
        break;
      }
      if (errno == EEXIST && ++attempts < 1000) continue;
      close(fd);
      return -1;
    }
    close(fd);
    if (renameat(dirfd, tmp, dirfd, name) != 0) {
      unlinkat(dirfd, tmp, 0);
      return -1;
    }
    return 0;
  }
}

static int convert_fix_link(int dirfd, const char *name, int backfd, const char *token,
                            const struct stat *bst, int have_ids, uid_t uid, gid_t gid,
                            unsigned long *counter) {
  char tmp[64];
  int attempts = 0;

  for (;;) {
    make_fix_temp(tmp, sizeof(tmp), counter);
    if (linkat(backfd, token, dirfd, tmp, 0) == 0) break;
    if (errno == EEXIST && ++attempts < 1000) continue;
    return copy_fix_fallback(dirfd, name, backfd, token, bst, have_ids, uid, gid, counter);
  }
  if (renameat(dirfd, tmp, dirfd, name) != 0) {
    unlinkat(dirfd, tmp, 0);
    return -1;
  }
  return 0;
}

static void walk_fix_links(int dirfd, dev_t rootdev, int backfd, int have_ids,
                           uid_t uid, gid_t gid, unsigned long *counter,
                           struct fix_link_stats *stats) {
  DIR *dir;
  struct dirent *entry;

  dir = fdopendir(dup(dirfd));
  if (!dir) {
    stats->unreadable++;
    return;
  }
  errno = 0;
  while ((entry = readdir(dir)) != NULL) {
    const char *name = entry->d_name;
    struct stat sb;
    if (strcmp(name, ".") == 0 || strcmp(name, "..") == 0) continue;
    if (fstatat(dirfd, name, &sb, AT_SYMLINK_NOFOLLOW) != 0) {
      if (errno != ENOENT) stats->errors++;
      continue;
    }
    if (S_ISDIR(sb.st_mode)) {
      int sub;
      if (sb.st_dev != rootdev) continue;
      sub = openat(dirfd, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
      if (sub < 0) {
        if (errno != ENOENT) stats->unreadable++;
        continue;
      }
      walk_fix_links(sub, rootdev, backfd, have_ids, uid, gid, counter, stats);
      close(sub);
      continue;
    }
    if (fix_temp_name(name)) {
      if ((S_ISREG(sb.st_mode) || S_ISLNK(sb.st_mode)) &&
          unlinkat(dirfd, name, 0) == 0) {
        stats->cleaned++;
      }
      continue;
    }
    if (!S_ISLNK(sb.st_mode)) continue;
    {
      char target[PATH_MAX];
      const char *token;
      struct stat bst;
      ssize_t n = readlinkat(dirfd, name, target, sizeof(target) - 1);
      if (n < 0) {
        if (errno != ENOENT) stats->errors++;
        continue;
      }
      target[n] = '\0';
      if (strncmp(target, DSH_TAWCROOT_LINK_PREFIX, DSH_TAWCROOT_LINK_PREFIX_LEN) != 0) continue;
      token = target + DSH_TAWCROOT_LINK_PREFIX_LEN;
      if (!fix_token_ok(token)) continue;
      if (fstatat(backfd, token, &bst, AT_SYMLINK_NOFOLLOW) != 0) {
        if (errno == ENOENT) stats->missing++;
        else stats->errors++;
        continue;
      }
      if (!S_ISREG(bst.st_mode) && !S_ISLNK(bst.st_mode)) {
        stats->missing++;
        continue;
      }
      if (convert_fix_link(dirfd, name, backfd, token, &bst, have_ids, uid, gid, counter) == 0) {
        stats->fixed++;
      } else {
        stats->errors++;
      }
    }
  }
  closedir(dir);
}

static int parse_fix_links(int argc, char **argv) {
  const char *rootfs = NULL;
  unsigned long uid = 0, gid = 0;
  int have_uid = 0, have_gid = 0;
  char root[PATH_MAX];
  char backing[PATH_MAX];
  int rootfd, backfd;
  struct stat rst;
  struct fix_link_stats stats;
  unsigned long counter = 0;
  int i;

  for (i = 2; i < argc; i++) {
    if (strcmp(argv[i], "--rootfs") == 0 && i + 1 < argc) {
      rootfs = argv[++i];
    } else if (strcmp(argv[i], "--uid") == 0 && i + 1 < argc) {
      if (parse_ulong(argv[++i], &uid) != 0 || uid > 65535) die("invalid --uid");
      have_uid = 1;
    } else if (strcmp(argv[i], "--gid") == 0 && i + 1 < argc) {
      if (parse_ulong(argv[++i], &gid) != 0 || gid > 65535) die("invalid --gid");
      have_gid = 1;
    } else {
      die("usage: fix-links --rootfs DIR [--uid N --gid N]");
    }
  }
  if (!rootfs || rootfs[0] != '/') die("fix-links: --rootfs must be absolute");
  if (have_uid != have_gid) die("fix-links: --uid and --gid must be used together");
  if (strlen(rootfs) >= sizeof(root)) die("fix-links: rootfs path too long");
  strcpy(root, rootfs);
  while (strlen(root) > 1 && root[strlen(root) - 1] == '/') root[strlen(root) - 1] = '\0';
  if (strcmp(root, "/") == 0) die("fix-links: refusing the root filesystem");
  if (snprintf(backing, sizeof(backing), "%s/../tawcroot/link", root) >= (int)sizeof(backing)) {
    die("fix-links: backing path too long");
  }
  rootfd = open(root, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (rootfd < 0) die_errno("fix-links: open rootfs");
  if (fstat(rootfd, &rst) != 0) die_errno("fix-links: stat rootfs");
  backfd = open(backing, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (backfd < 0) {
    if (errno == ENOENT) {
      close(rootfd);
      return 0;
    }
    die_errno("fix-links: open backing store");
  }
  memset(&stats, 0, sizeof(stats));
  walk_fix_links(rootfd, rst.st_dev, backfd, have_uid, (uid_t)uid, (gid_t)gid, &counter, &stats);
  close(backfd);
  close(rootfd);
  printf("fix-links: fixed=%lu missing=%lu errors=%lu cleaned=%lu unreadable=%lu\n",
         stats.fixed, stats.missing, stats.errors, stats.cleaned, stats.unreadable);
  return (stats.unreadable || stats.errors || stats.missing) ? 1 : 0;
}

static int parse_protect(int argc, char **argv) {
  int i;
  for (i = 2; i < argc; i++) {
    if (strcmp(argv[i], "--") == 0) {
      if (prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) != 0) die_errno("set dumpable");
      if (!argv[i + 1]) die("missing program");
      execv(argv[i + 1], &argv[i + 1]);
      fprintf(stderr, DSH_HELPER_PREFIX "exec %s: %s\n", argv[i + 1], strerror(errno));
      exit(127);
    }
  }
  die("usage: protect -- PROGRAM [ARGS...]");
  return 2;
}

int main(int argc, char **argv) {
  if (argc < 2) die("usage: exec|resolve|fix-links|protect ...");
  if (strcmp(argv[1], "--version") == 0) {
    printf("dsh-chroot-helper 3\n");
    return 0;
  }
  if (strcmp(argv[1], "exec") == 0) return parse_exec(argc, argv);
  if (strcmp(argv[1], "resolve") == 0) return parse_resolve(argc, argv);
  if (strcmp(argv[1], "fix-links") == 0) return parse_fix_links(argc, argv);
  if (strcmp(argv[1], "protect") == 0) return parse_protect(argc, argv);
  die("unknown command (expected exec, resolve, fix-links or protect)");
  return 2;
}
