#include "common.h"
#include "plugins.h"

bool build_dist(void)
{
    bool result = true;
    Cmd cmd = {0};
    const char *header = getenv("CROSSWEB_APP_HEADER");
    const char *debug = getenv("CROSSWEB_DEBUG");
    const char *optimization = debug && strcmp(debug, "0") == 0 ? "-O2" : "-ggdb";
    Procs procs = {0};
    
    // Collect plugin source files automatically
    Nob_File_Paths plugin_sources = {0};
    if (!collect_plugin_sources(PLATFORM_DESKTOP, &plugin_sources)) {
        nob_log(NOB_ERROR, "Failed to collect plugin sources");
        return false;
    }
    
    // Collect plugin library dependencies
    Nob_File_Paths plugin_libs = {0};
    collect_plugin_libs(&plugin_libs);

#ifdef CROSSWEB_HOTRELOAD
    cmd_append(&cmd, "node", "src_build/cached_gcc.mjs");
    cmd_append(&cmd, "-Wall", "-Wextra", optimization);
    cmd_append(&cmd, "-I.");
    cmd_append(&cmd, "-I", "src_build");
    cmd_append(&cmd, "-I", "thirdparty");
    append_build_defines(&cmd);
    if (header) cmd_append(&cmd, "-include", header);
    cmd_append(&cmd, "-DCROSSWEB_BUILDING_PLUG=1");
    cmd_append(&cmd, "-DWEBVIEW_WINAPI");
    cmd_append(&cmd, "-fPIC", "-shared");
    cmd_append(&cmd, "-static-libgcc");
    cmd_append(&cmd, "-Wno-implicit-function-declaration");
    cmd_append(&cmd, "-o", "./build/libplug.dll");
    cmd_append(&cmd, "./src/plug.c");
    
    // Add all discovered plugin sources
    for (size_t i = 0; i < plugin_sources.count; ++i) {
        cmd_append(&cmd, plugin_sources.items[i]);
    }
    
    cmd_append(&cmd, "-lole32", "-loleaut32");
    
    // Add plugin-specific libraries
    for (size_t i = 0; i < plugin_libs.count; ++i) {
        cmd_append(&cmd, plugin_libs.items[i]);
    }
    
    if (!cmd_run(&cmd)) return_defer(false);

    cmd_append(&cmd, "node", "src_build/cached_gcc.mjs");
    cmd_append(&cmd, "-Wall", "-Wextra", optimization, "-Wno-unused-parameter", "-Wno-format", "-Wunknown-pragmas", "-Wunused-function", "-Wunused-variable");
    cmd_append(&cmd, "-I.");
    cmd_append(&cmd, "-I", "src_build");
    cmd_append(&cmd, "-I", "thirdparty");
    append_build_defines(&cmd);
    if (header) cmd_append(&cmd, "-include", header);
    cmd_append(&cmd, "-DWEBVIEW_WINAPI");
    cmd_append(&cmd, "-isystem", "thirdparty/webview-c/ms.webview2/include");
    cmd_append(&cmd, "-Wno-implicit-function-declaration");
    cmd_append(&cmd, "-o", "./build/crossweb");
    cmd_append(&cmd,
        "./src/webview.c", "./src/webview_backend.c",
        "./src/ipc.c",
        "./src/hotreload_windows.c",
        "./src_build/nob_impl.c",
        "./src_build/common.c",
        "./src_build/plugins.c");
    cmd_append(&cmd, "-lole32", "-lcomctl32", "-loleaut32", "-luuid", "-lgdi32", "-ladvapi32");
    
    // Add plugin-specific libraries
    for (size_t i = 0; i < plugin_libs.count; ++i) {
        cmd_append(&cmd, plugin_libs.items[i]);
    }
    
    if (!cmd_run(&cmd)) {
        if (header) return_defer(false);
        nob_log(NOB_WARNING, "Could not build crossweb.exe (it might be running).");
    }

    // Ensure WebView2Loader.dll is available at runtime (otherwise WebView2 init
    // fails and the app falls back to the legacy IE engine).
    {
        const char *dst = "./build/WebView2Loader.dll";
        const char *src1 = "./thirdparty/webview-c/ms.webview2/x64/WebView2Loader.dll";
        const char *src2 = "../thirdparty/webview-c/ms.webview2/x64/WebView2Loader.dll";
        if (file_exists(src1) == 1) {
            if (!copy_file(src1, dst)) {
                nob_log(NOB_WARNING, "Could not copy WebView2Loader.dll (it might be running).");
            }
        } else if (file_exists(src2) == 1) {
            if (!copy_file(src2, dst)) {
                nob_log(NOB_WARNING, "Could not copy WebView2Loader.dll (it might be running).");
            }
        } else {
            nob_log(NOB_WARNING, "WebView2Loader.dll not found at '%s' or '%s'. WebView2 may not start.", src1, src2);
        }
    }
#else
    cmd_append(&cmd, "node", "src_build/cached_gcc.mjs");
    cmd_append(&cmd, "-Wall", "-Wextra", optimization);
    cmd_append(&cmd, "-I.");
    cmd_append(&cmd, "-I", "src_build");
    cmd_append(&cmd, "-I", "thirdparty");
    append_build_defines(&cmd);
    if (header) cmd_append(&cmd, "-include", header);
    cmd_append(&cmd, "-DWEBVIEW_WINAPI=1");
    cmd_append(&cmd, "-isystem", "thirdparty/webview-c/ms.webview2/include");
    cmd_append(&cmd, "-o", "./build/crossweb");
    cmd_append(&cmd, "./src/plug.c", "./src/ipc.c", "./src/webview.c", "./src/webview_backend.c");
    
    // Add all discovered plugin sources
    for (size_t i = 0; i < plugin_sources.count; ++i) {
        cmd_append(&cmd, plugin_sources.items[i]);
    }
    
    cmd_append(&cmd, "-lole32", "-lcomctl32", "-loleaut32", "-luuid", "-lgdi32", "-ladvapi32");
    
    // Add plugin-specific libraries
    for (size_t i = 0; i < plugin_libs.count; ++i) {
        cmd_append(&cmd, plugin_libs.items[i]);
    }
    
    if (!cmd_run(&cmd)) return_defer(false);

    // Ensure WebView2Loader.dll is available at runtime (otherwise WebView2 init
    // fails and the app falls back to the legacy IE engine).
    {
        const char *dst = "./build/WebView2Loader.dll";
        const char *src1 = "./thirdparty/webview-c/ms.webview2/x64/WebView2Loader.dll";
        const char *src2 = "../thirdparty/webview-c/ms.webview2/x64/WebView2Loader.dll";
        if (file_exists(src1) == 1) {
            if (!copy_file(src1, dst)) return_defer(false);
        } else if (file_exists(src2) == 1) {
            if (!copy_file(src2, dst)) return_defer(false);
        } else {
            nob_log(NOB_WARNING, "WebView2Loader.dll not found at '%s' or '%s'. WebView2 may not start.", src1, src2);
        }
    }
#endif // CROSSWEB_HOTRELOAD

defer:
    nob_cmd_free(cmd);
    nob_da_free(procs);
    nob_da_free(plugin_sources);
    nob_da_free(plugin_libs);
    return result;
}
