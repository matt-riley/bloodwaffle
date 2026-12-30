// Both directories live in build/. A signal before or after this single
// operation leaves a complete app at the published name.
#include <errno.h>
#include <stdio.h>

int main(int argc, char **argv) {
    if (argc != 3) return 2;
    if (!renamex_np(argv[1], argv[2], RENAME_EXCL)) return 0;
    if (errno == EEXIST && !renamex_np(argv[1], argv[2], RENAME_SWAP)) return 0;
    perror("Cannot publish the Mac app");
    return 1;
}
