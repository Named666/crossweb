#define NOB_IMPLEMENTATION
#define NOB_STRIP_PREFIX
// #define NOB_EXPERIMENTAL_DELETE_OLD // Doesn't work on Windows
// #define NOB_WARN_DEPRECATED
#include "./thirdparty/nob.h"
#include "./src_build/configurer.c"
#include "./src_build/nob_cli.c"

int main(int argc, char **argv)
{
    NOB_GO_REBUILD_URSELF_PLUS(argc, argv, "./thirdparty/nob.h", "./src_build/configurer.c", "./src_build/nob_cli.c",
        "./src_build/common.h", "./src_build/common.c", "./src_build/templates.c", "./src_build/templates.h",
        "./src_build/plugins.c", "./src_build/plugins.h");
    int cli_result = nob_cli_main(argc, argv);
    if (cli_result != 2) return cli_result;

    Cmd cmd = {0};
    const char *stage2_binary = "build/nob_stage2";
    // First rebuild the stage2 binary
    append_stage2_build(&cmd, stage2_binary, "CROSSWEB_TARGET_WIN64_GCC");
    if (!cmd_run(&cmd)) return 1;

    // Then invoke the freshly built stage2 binary with the original argv
    cmd_append(&cmd, stage2_binary);
    da_append_many(&cmd, cli_argv, cli_argc);
    if (!cmd_run(&cmd)) return 1;

    return 0;
}
