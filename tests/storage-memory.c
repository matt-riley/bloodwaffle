// Read the peak physical footprint of our disposable Mac server. Linux
// exposes a process high-water mark directly in /proc/<pid>/status.
#include <libproc.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>

int main(int argc, char **argv) {
    if (argc != 2) return 1;
    struct rusage_info_v4 info = {0};
    int pid = atoi(argv[1]);
    if (pid <= 0 || proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&info) != 0) return 2;
    printf("%llu\n", (unsigned long long)info.ri_lifetime_max_phys_footprint);
    return 0;
}
