#include "vfs.h"

#include <stdio.h>
#include <string.h>

static vfs_drive g_drives[VFS_MAX_DRIVES];
static int g_drive_count;

void vfs_set_drives(const vfs_drive *drives, int count)
{
    if (count > VFS_MAX_DRIVES)
        count = VFS_MAX_DRIVES;
    for (int i = 0; i < count; i++)
        g_drives[i] = drives[i];
    g_drive_count = count;
}

int vfs_drive_count(void)
{
    return g_drive_count;
}

const vfs_drive *vfs_drive_at(int i)
{
    return (i >= 0 && i < g_drive_count) ? &g_drives[i] : NULL;
}

bool vfs_resolve(const char *cwd, const char *arg, char *out, size_t outsz)
{
    char tmp[VPATH_MAX * 2];
    int n;

    if (outsz < 2)
        return false;
    if (arg == NULL || arg[0] == '\0')
        arg = ".";

    if (arg[0] == '/')
        n = snprintf(tmp, sizeof(tmp), "%s", arg);
    else
        n = snprintf(tmp, sizeof(tmp), "%s/%s", cwd, arg);
    if (n < 0 || (size_t)n >= sizeof(tmp))
        return false;

    size_t len = 0;
    out[0] = '\0';
    const char *p = tmp;

    while (*p) {
        while (*p == '/' || *p == '\\')
            p++;
        if (*p == '\0')
            break;

        const char *start = p;
        while (*p && *p != '/' && *p != '\\')
            p++;
        size_t clen = (size_t)(p - start);

        if (clen == 1 && start[0] == '.')
            continue;

        if (clen == 2 && start[0] == '.' && start[1] == '.') {
            // Pop the last component (never above the root).
            while (len > 0 && out[len - 1] != '/')
                len--;
            if (len > 0)
                len--;
            out[len] = '\0';
            continue;
        }

        if (len + 1 + clen + 1 > outsz)
            return false;
        out[len++] = '/';
        memcpy(out + len, start, clen);
        len += clen;
        out[len] = '\0';
    }

    if (len == 0) {
        out[0] = '/';
        out[1] = '\0';
    }
    return true;
}

vfs_kind vfs_real(const char *vpath, char *out, size_t outsz)
{
    if (vpath[0] != '/')
        return VFS_NONE;
    if (vpath[1] == '\0')
        return VFS_ROOT;

    const char *name = vpath + 1;
    const char *slash = strchr(name, '/');
    size_t nlen = slash ? (size_t)(slash - name) : strlen(name);

    for (int i = 0; i < g_drive_count; i++) {
        const vfs_drive *d = &g_drives[i];
        if (strlen(d->name) != nlen || strncmp(d->name, name, nlen) != 0)
            continue;

        const char *rest = slash ? slash + 1 : "";
        int n = snprintf(out, outsz, "%s%s", d->prefix, rest);
        if (n < 0 || (size_t)n >= outsz)
            return VFS_NONE;
        return rest[0] ? VFS_PATH : VFS_DRIVE_ROOT;
    }
    return VFS_NONE;
}

const char *vfs_basename(const char *vpath)
{
    const char *s = strrchr(vpath, '/');
    if (s == NULL)
        return vpath;
    if (s[1] == '\0')
        return vpath; // "/"
    return s + 1;
}
