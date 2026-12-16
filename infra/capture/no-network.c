#include <errno.h>
#include <seccomp.h>
#include <stdio.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>

/* Chrome and its children inherit this filter; only local Unix IPC is allowed. */
static int restrict_network(void) {
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) return -1;
  scmp_filter_ctx ctx = seccomp_init(SCMP_ACT_ALLOW);
  if (!ctx) return -1;
  if (seccomp_rule_add(ctx, SCMP_ACT_ERRNO(EPERM), SCMP_SYS(socket), 1, SCMP_A0(SCMP_CMP_NE, AF_UNIX)) != 0 ||
      seccomp_rule_add(ctx, SCMP_ACT_ERRNO(EPERM), SCMP_SYS(socketpair), 1, SCMP_A0(SCMP_CMP_NE, AF_UNIX)) != 0) { seccomp_release(ctx); return -1; }
#ifdef __NR_io_uring_setup
  if (seccomp_rule_add(ctx, SCMP_ACT_ERRNO(EPERM), SCMP_SYS(io_uring_setup), 0) != 0) { seccomp_release(ctx); return -1; }
#endif
#ifdef __NR_io_uring_enter
  if (seccomp_rule_add(ctx, SCMP_ACT_ERRNO(EPERM), SCMP_SYS(io_uring_enter), 0) != 0) { seccomp_release(ctx); return -1; }
#endif
#ifdef __NR_io_uring_register
  if (seccomp_rule_add(ctx, SCMP_ACT_ERRNO(EPERM), SCMP_SYS(io_uring_register), 0) != 0) { seccomp_release(ctx); return -1; }
#endif
  int result = seccomp_load(ctx); seccomp_release(ctx); return result;
}

static int probe(void) {
  int ipv4 = socket(AF_INET, SOCK_STREAM, 0); int ipv4_error = errno;
  int ipv6 = socket(AF_INET6, SOCK_STREAM, 0); int ipv6_error = errno;
  int local = socket(AF_UNIX, SOCK_STREAM, 0);
  if (ipv4 >= 0) close(ipv4);
  if (ipv6 >= 0) close(ipv6);
  if (local >= 0) close(local);
  if (ipv4 >= 0 || ipv4_error != EPERM || ipv6 >= 0 || ipv6_error != EPERM || local < 0) return 1;
#ifdef __NR_io_uring_setup
  errno = 0;
  long ring = syscall(__NR_io_uring_setup, 1, NULL);
  int ring_error = errno;
  if (ring >= 0) close((int)ring);
  if (ring >= 0 || ring_error != EPERM) return 1;
#endif
  puts("socket-filter-ok"); return 0;
}

int main(int argc, char **argv) {
  if (geteuid() == 0 || argc < 2 || restrict_network() != 0) { fputs("capture boundary unavailable\n", stderr); return 1; }
  if (strcmp(argv[1], "--probe") == 0) return probe();
  execvp(argv[1], &argv[1]); perror("execvp"); return 1;
}
