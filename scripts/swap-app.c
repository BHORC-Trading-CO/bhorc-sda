// Built with the macOS package. A power loss between two ordinary renames could
// leave no app at the user's launch path. Both bundles live on the same volume.
#include <stdio.h>

int main(int argc, char **argv) {
    if (argc != 3) return 2;
    if (renamex_np(argv[1], argv[2], RENAME_SWAP) != 0) {
        perror("swap-app");
        return 1;
    }
    return 0;
}
