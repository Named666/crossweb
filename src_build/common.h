#ifndef COMMON_H_
#define COMMON_H_

#include <stdbool.h>
#include <stddef.h>
#ifndef NOB_H_
#include "../thirdparty/nob.h"
#endif

// File system utilities
bool is_dir(const char *path);
bool mkdir_recursive(const char *path);
bool copy_template_dir(const char *src, const char *dst);
bool remove_dir_recursive(const char *path);
bool replace_all_in_file(const char *path, const char *old_str, const char *new_str);

// String utilities
void mangle_package_name(char *mangled, const char *package_name);
void slash_package_name(char *slashed, const char *package_name);

// Build/project helpers (moved from config.c)
const char *get_package_name(void);
bool is_plugin_enabled(const char *plugin_name);
bool validate_android_init(void);
void append_build_defines(Nob_Cmd *cmd);
void append_cli_hotreload_define(Nob_Cmd *cmd);

extern bool cli_hotreload_enabled;
extern int cli_argc;
extern char **cli_argv;

// Command helpers
bool run_npm_command(const char *npm_cmd, bool background);
bool ensure_android_device(void);

// Android build mode helpers
typedef enum {
	ANDROID_BUILD_RELEASE,
	ANDROID_BUILD_DEV,
} Android_Build_Mode;

void android_set_build_mode(Android_Build_Mode mode);

#endif // COMMON_H_
