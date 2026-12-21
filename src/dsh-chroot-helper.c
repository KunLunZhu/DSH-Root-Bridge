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
 *   protect -- PROGRAM [ARGS...]
 */

#define _GNU_SOURCE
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
   * entry points with seccomp as well. This does not depend on user/PID
   * namespaces (which some Android kernels disable).
   */
  struct sock_filter filter[] = {
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, (uint32_t)offsetof(struct seccomp_data, arch)),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, DSH_AUDIT_ARCH, 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, (uint32_t)offsetof(struct seccomp_data, nr)),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_ptrace, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA)),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_process_vm_readv, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA)),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_process_vm_writev, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA)),
#ifdef __NR_kcmp
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_kcmp, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA)),
#endif
#ifdef __NR_pidfd_getfd
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_pidfd_getfd, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA)),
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

static int parse_exec(int argc, char **argv) {
  const char *mode = NULL;
  const char *rootfs = NULL;
  const char *groups_spec = NULL;
  unsigned long uid = 0, gid = 0;
  int have_uid = 0, have_gid = 0;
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
    } else if (strcmp(argv[i], "--") == 0) {
      prog = &argv[i + 1];
      break;
    } else {
      die("usage: exec --mode app|root --rootfs DIR [--uid N --gid N --groups CSV] [--report] -- PROGRAM [ARGS...]");
    }
  }
  if (!mode || !rootfs || !prog) die("exec: missing --mode, --rootfs or program");

  if (parse_groups(groups_spec, &groups, &group_count) != 0) die("invalid --groups");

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
  if (argc < 2) die("usage: exec|resolve|protect ...");
  if (strcmp(argv[1], "--version") == 0) {
    printf("dsh-chroot-helper 1\n");
    return 0;
  }
  if (strcmp(argv[1], "exec") == 0) return parse_exec(argc, argv);
  if (strcmp(argv[1], "resolve") == 0) return parse_resolve(argc, argv);
  if (strcmp(argv[1], "protect") == 0) return parse_protect(argc, argv);
  die("unknown command (expected exec, resolve or protect)");
  return 2;
}
