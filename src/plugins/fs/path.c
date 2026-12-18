#define _XOPEN_SOURCE 700

#include "path.h"

#include "models.h"
#include "../../safe_open.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#ifdef _WIN32
#include <direct.h>
#include <windows.h>
#else
#include <pthread.h>
#include <unistd.h>
static pthread_mutex_t g_root_mu = PTHREAD_MUTEX_INITIALIZER;
#define ROOT_LOCK() pthread_mutex_lock(&g_root_mu)
#define ROOT_UNLOCK() pthread_mutex_unlock(&g_root_mu)
#endif

#ifdef _WIN32
#define ROOT_LOCK() ((void)0)
#define ROOT_UNLOCK() ((void)0)
#endif

static char g_root[SAFE_OPEN_PATH_MAX];
static int g_root_fd = -1;

bool fs_set_root(const char *root) {
    char resolved[SAFE_OPEN_PATH_MAX];
    struct stat st;
    if (root == NULL || root[0] == '\0') return false;
#ifdef _WIN32
    if (GetFullPathNameA(root, sizeof(resolved), resolved, NULL) == 0) return false;
    if (stat(resolved, &st) != 0 || !S_ISDIR(st.st_mode)) return false;
    ROOT_LOCK();
    if (snprintf(g_root, sizeof(g_root), "%s", resolved) >= (int)sizeof(g_root)) {
        g_root[0] = '\0';
        ROOT_UNLOCK();
        return false;
    }
    ROOT_UNLOCK();
    return true;
#else
    {
        int fd;
        if (realpath(root, resolved) == NULL) return false;
        fd = open(resolved, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        if (fd < 0) return false;
        if (fstat(fd, &st) != 0 || !S_ISDIR(st.st_mode)) {
            close(fd);
            return false;
        }
        ROOT_LOCK();
        if (g_root_fd >= 0) close(g_root_fd);
        g_root_fd = fd;
        if (snprintf(g_root, sizeof(g_root), "%s", resolved) >= (int)sizeof(g_root)) {
            close(g_root_fd);
            g_root_fd = -1;
            g_root[0] = '\0';
            ROOT_UNLOCK();
            return false;
        }
        ROOT_UNLOCK();
        return true;
    }
#endif
}

const char *fs_get_root(void) {
    return g_root[0] ? g_root : NULL;
}

void fs_clear_root(void) {
    ROOT_LOCK();
#ifndef _WIN32
    if (g_root_fd >= 0) close(g_root_fd);
    g_root_fd = -1;
#endif
    g_root[0] = '\0';
    ROOT_UNLOCK();
}

#ifndef _WIN32
static int borrow_root_fd(void) {
    int fd = -1;
    ROOT_LOCK();
    if (g_root_fd >= 0) fd = dup(g_root_fd);
    ROOT_UNLOCK();
    return fd;
}
#endif

static bool mkdir_one(const char *path) {
#ifdef _WIN32
    if (_mkdir(path) == 0 || errno == EEXIST) return true;
#else
    if (mkdir(path, 0700) == 0 || errno == EEXIST) return true;
#endif
    return false;
}

static bool mkdir_p(const char *path) {
    char tmp[SAFE_OPEN_PATH_MAX];
    size_t len;
    size_t i;
    if (snprintf(tmp, sizeof(tmp), "%s", path) >= (int)sizeof(tmp)) return false;
    len = strlen(tmp);
    if (len == 0) return false;
    for (i = 1; i < len; ++i) {
        if (tmp[i] == '/' || tmp[i] == '\\') {
            tmp[i] = '\0';
            if (!mkdir_one(tmp)) return false;
            tmp[i] = '/';
        }
    }
    return mkdir_one(tmp);
}

bool fs_ensure_user_root(void) {
    char path[SAFE_OPEN_PATH_MAX];
    const char *base = getenv("XDG_DATA_HOME");
    if (base != NULL && base[0] != '\0') {
        if (snprintf(path, sizeof(path), "%s/crossweb", base) >= (int)sizeof(path)) return false;
    } else {
#ifdef _WIN32
        const char *local = getenv("LOCALAPPDATA");
        if (local == NULL || local[0] == '\0') local = getenv("USERPROFILE");
        if (local == NULL || local[0] == '\0') return false;
        if (snprintf(path, sizeof(path), "%s\\Crossweb", local) >= (int)sizeof(path)) return false;
#else
        const char *home = getenv("HOME");
        if (home == NULL || home[0] == '\0') return false;
        if (snprintf(path, sizeof(path), "%s/.local/share/crossweb", home) >= (int)sizeof(path)) return false;
#endif
    }
    if (!mkdir_p(path)) return false;
    return fs_set_root(path);
}

FsError fs_read_file(const ReadFileRequest *req, char **content, size_t *size) {
    char relative[SAFE_OPEN_PATH_MAX];
    unsigned char *data = NULL;
    size_t len = 0;
    if (content) *content = NULL;
    if (size) *size = 0;
    if (req == NULL || req->path == NULL || content == NULL || size == NULL) return FS_ERROR_INVALID_PATH;
    if (g_root[0] == '\0') return FS_ERROR_PERMISSION_DENIED;
    if (!safe_relative_path(req->path, relative, sizeof(relative))) return FS_ERROR_INVALID_PATH;
#ifndef _WIN32
    {
        int rootfd = borrow_root_fd();
        int read_ok;
        if (rootfd < 0) return FS_ERROR_PERMISSION_DENIED;
        read_ok = safe_read_at(rootfd, relative, &data, &len, 1024 * 1024);
        close(rootfd);
        if (!read_ok) {
            if (errno == ENOENT) return FS_ERROR_FILE_NOT_FOUND;
            if (errno == ELOOP || errno == EACCES || errno == EPERM) return FS_ERROR_PERMISSION_DENIED;
            return FS_ERROR_IO_ERROR;
        }
    }
#else
    if (!safe_read_file(g_root, relative, &data, &len, 1024 * 1024)) {
        if (errno == ENOENT) return FS_ERROR_FILE_NOT_FOUND;
        if (errno == ELOOP || errno == EACCES || errno == EPERM) return FS_ERROR_PERMISSION_DENIED;
        return FS_ERROR_IO_ERROR;
    }
#endif
    *content = (char *)data;
    *size = len;
    return FS_ERROR_NONE;
}

FsError fs_write_file(const WriteFileRequest *req) {
    char relative[SAFE_OPEN_PATH_MAX];
    int fd;
    const char *text;
    size_t len;
    size_t off = 0;
    if (req == NULL || req->path == NULL || req->content == NULL) return FS_ERROR_INVALID_PATH;
    if (g_root[0] == '\0') return FS_ERROR_PERMISSION_DENIED;
    if (!safe_relative_path(req->path, relative, sizeof(relative))) return FS_ERROR_INVALID_PATH;
#ifndef _WIN32
    {
        int rootfd = borrow_root_fd();
        if (rootfd < 0) return FS_ERROR_PERMISSION_DENIED;
        fd = safe_open_at(rootfd, relative, O_CREAT | O_WRONLY | O_TRUNC, 0600);
        close(rootfd);
    }
#else
    fd = safe_open_relative(g_root, relative, O_CREAT | O_WRONLY | O_TRUNC, 0600);
#endif
    if (fd < 0) {
        if (errno == ELOOP || errno == EACCES || errno == EPERM) return FS_ERROR_PERMISSION_DENIED;
        return FS_ERROR_IO_ERROR;
    }
    text = req->content;
    len = strlen(text);
    while (off < len) {
#ifdef _WIN32
        int n = _write(fd, text + off, (unsigned)(len - off));
#else
        ssize_t n = write(fd, text + off, len - off);
#endif
        if (n < 0) {
#ifdef _WIN32
            _close(fd);
#else
            close(fd);
#endif
            return FS_ERROR_IO_ERROR;
        }
        off += (size_t)n;
    }
#ifdef _WIN32
    _close(fd);
#else
    close(fd);
#endif
    return FS_ERROR_NONE;
}
