// Virtual filesystem: the FTP client sees "/" with one folder per storage
// device ("/sd" = DSi internal SD card, "/fat" = flashcard SD), and paths are
// mapped onto the real device paths ("sd:/...", "fat:/...").
#ifndef SCPDS_VFS_H
#define SCPDS_VFS_H

#include <stdbool.h>
#include <stddef.h>

#define VPATH_MAX 768
#define VFS_MAX_DRIVES 4

typedef struct {
    const char *name;   // folder name shown to the client, e.g. "sd"
    const char *prefix; // real path prefix ending in '/', e.g. "sd:/"
} vfs_drive;

typedef enum {
    VFS_NONE = -1,      // path does not map to any drive
    VFS_ROOT = 0,       // the virtual "/" that lists the drives
    VFS_DRIVE_ROOT = 1, // "/sd" itself
    VFS_PATH = 2,       // something inside a drive
} vfs_kind;

void vfs_set_drives(const vfs_drive *drives, int count);
int vfs_drive_count(void);
const vfs_drive *vfs_drive_at(int i);

// Combines cwd and arg into a normalized absolute virtual path ("." and ".."
// resolved, duplicate slashes removed). Returns false if it doesn't fit.
bool vfs_resolve(const char *cwd, const char *arg, char *out, size_t outsz);

// Maps a normalized virtual path to a real path.
vfs_kind vfs_real(const char *vpath, char *out, size_t outsz);

// Returns the last component of a virtual path ("/" for the root).
const char *vfs_basename(const char *vpath);

#endif
