#include "unzip_job.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "fsio.h"
#include "minizip/unzip.h"

// Error messages quote entry names and are cut short on purpose.
#pragma GCC diagnostic ignored "-Wformat-truncation"

#ifndef O_BINARY
#define O_BINARY 0
#endif

#define UZ_PATH_MAX 768
#define UZ_OUT_BUF (32 * 1024) // collected before each SD write, see ftp.c

struct uz_job {
    unzFile zf;
    char dest[UZ_PATH_MAX];      // real destination dir, ends in '/'
    unsigned long entries, index;
    bool in_file;
    int out_fd;
    char cur_rel[UZ_PATH_MAX];   // entry path inside the archive
    char cur_real[UZ_PATH_MAX];  // where it is being written
    char *buf;
    size_t buf_len;
    unsigned files_done, skipped;
    uint64_t bytes_done, bytes_total;
    char err[128];
};

bool uz_sanitize_name(const char *in, char *out, size_t outsz, bool *is_dir)
{
    size_t n = strlen(in);
    *is_dir = n > 0 && (in[n - 1] == '/' || in[n - 1] == '\\');

    if (n == 0 || in[0] == '/' || in[0] == '\\' || strchr(in, ':'))
        return false;

    size_t o = 0;
    const char *p = in;
    while (*p) {
        while (*p == '/' || *p == '\\')
            p++;
        if (*p == '\0')
            break;
        const char *s = p;
        while (*p && *p != '/' && *p != '\\')
            p++;
        size_t clen = (size_t)(p - s);

        if (clen == 1 && s[0] == '.')
            continue;
        if (clen == 2 && s[0] == '.' && s[1] == '.')
            return false; // would escape the destination
        if (o == 0 && clen == 8 && memcmp(s, "__MACOSX", 8) == 0)
            return false; // macOS resource forks: junk on a DSi
        if (clen == 9 && memcmp(s, ".DS_Store", 9) == 0)
            return false;

        if (o + clen + 2 > outsz)
            return false;
        if (o > 0)
            out[o++] = '/';
        memcpy(out + o, s, clen);
        o += clen;
    }
    out[o] = '\0';
    return o > 0;
}

// Creates every directory in `path` up to (not including) the last component,
// or including it if `whole` is set. Existing directories are fine.
static bool make_dirs(const char *path, size_t skip, bool whole)
{
    char tmp[UZ_PATH_MAX];
    snprintf(tmp, sizeof(tmp), "%s", path);
    size_t n = strlen(tmp);

    for (size_t i = skip; i <= n; i++) {
        if (tmp[i] != '/' && !(whole && tmp[i] == '\0'))
            continue;
        if (i == 0 || tmp[i - 1] == '/' || tmp[i - 1] == ':')
            continue; // empty component, or a drive root like "sd:/"
        char c = tmp[i];
        tmp[i] = '\0';
        struct stat st;
        if (stat(tmp, &st) != 0) {
            if (mkdir(tmp, 0777) != 0 && errno != EEXIST)
                return false;
        } else if (!S_ISDIR(st.st_mode)) {
            return false; // a file is in the way
        }
        tmp[i] = c;
    }
    return true;
}

static void set_err(uz_job *j, const char *fmt, const char *arg)
{
    snprintf(j->err, sizeof(j->err), fmt, arg);
}

uz_job *uz_open(const char *zip_real, const char *dest_real, char *err, size_t errsz)
{
    uz_job *j = calloc(1, sizeof(*j));
    if (j == NULL) {
        snprintf(err, errsz, "Out of memory.");
        return NULL;
    }
    j->out_fd = -1;
    snprintf(j->dest, sizeof(j->dest), "%s", dest_real);

    j->zf = unzOpen64(zip_real);
    if (j->zf == NULL) {
        snprintf(err, errsz, "Not a zip file (or it is damaged).");
        free(j);
        return NULL;
    }

    unz_global_info64 gi;
    if (unzGetGlobalInfo64(j->zf, &gi) != UNZ_OK) {
        snprintf(err, errsz, "Can't read the zip directory.");
        uz_close(j);
        return NULL;
    }
    j->entries = (unsigned long)gi.number_entry;

    // Sum the uncompressed sizes for the progress bar.
    if (j->entries > 0 && unzGoToFirstFile(j->zf) == UNZ_OK) {
        do {
            unz_file_info64 fi;
            if (unzGetCurrentFileInfo64(j->zf, &fi, NULL, 0, NULL, 0, NULL, 0) == UNZ_OK)
                j->bytes_total += fi.uncompressed_size;
        } while (unzGoToNextFile(j->zf) == UNZ_OK);
    }

    if (j->entries > 0 && unzGoToFirstFile(j->zf) != UNZ_OK) {
        snprintf(err, errsz, "Can't read the zip directory.");
        uz_close(j);
        return NULL;
    }

    if (!make_dirs(j->dest, strcspn(j->dest, "/") + 1, true)) {
        snprintf(err, errsz, "Can't create the destination folder.");
        uz_close(j);
        return NULL;
    }

    j->buf = malloc(UZ_OUT_BUF);
    if (j->buf == NULL) {
        snprintf(err, errsz, "Out of memory.");
        uz_close(j);
        return NULL;
    }
    return j;
}

static bool flush_out(uz_job *j)
{
    if (j->buf_len == 0)
        return true;
    bool ok = fsio_write_all(j->out_fd, j->buf, j->buf_len);
    j->buf_len = 0;
    return ok;
}

static void advance(uz_job *j)
{
    j->index++;
    if (j->index < j->entries)
        unzGoToNextFile(j->zf);
}

static void close_current(uz_job *j, bool delete_it)
{
    if (j->out_fd >= 0) {
        close(j->out_fd);
        j->out_fd = -1;
        if (delete_it)
            unlink(j->cur_real);
    }
    if (j->in_file) {
        unzCloseCurrentFile(j->zf);
        j->in_file = false;
    }
    j->buf_len = 0;
}

// Opens the entry at the current position. Returns UZ_MORE when there is
// nothing to read for it (directory or skipped).
static uz_result start_entry(uz_job *j, const char **started)
{
    char raw[UZ_PATH_MAX];
    unz_file_info64 fi;
    if (unzGetCurrentFileInfo64(j->zf, &fi, raw, sizeof(raw), NULL, 0, NULL, 0) != UNZ_OK) {
        set_err(j, "Can't read entry %s.", "info");
        return UZ_ERROR;
    }

    bool is_dir;
    if (!uz_sanitize_name(raw, j->cur_rel, sizeof(j->cur_rel), &is_dir)) {
        j->skipped++;
        advance(j);
        return UZ_MORE;
    }

    int n = snprintf(j->cur_real, sizeof(j->cur_real), "%s%s", j->dest, j->cur_rel);
    if (n < 0 || (size_t)n >= sizeof(j->cur_real)) {
        j->skipped++;
        advance(j);
        return UZ_MORE;
    }

    size_t skip = strlen(j->dest);
    if (is_dir) {
        if (!make_dirs(j->cur_real, skip, true)) {
            set_err(j, "Can't create folder %s.", j->cur_rel);
            return UZ_ERROR;
        }
        advance(j);
        return UZ_MORE;
    }

    if (!make_dirs(j->cur_real, skip, false)) {
        set_err(j, "Can't create the folders for %s.", j->cur_rel);
        return UZ_ERROR;
    }
    if (unzOpenCurrentFile(j->zf) != UNZ_OK) {
        set_err(j, "Can't unpack %s (unsupported compression or password?).", j->cur_rel);
        return UZ_ERROR;
    }
    j->in_file = true;
    j->out_fd = open(j->cur_real, O_WRONLY | O_CREAT | O_TRUNC | O_BINARY, 0666);
    if (j->out_fd < 0) {
        set_err(j, "Can't create %s.", j->cur_rel);
        close_current(j, false);
        return UZ_ERROR;
    }
    *started = j->cur_rel;
    return UZ_MORE;
}

uz_result uz_step(uz_job *j, size_t budget, const char **started)
{
    *started = NULL;

    while (!j->in_file) {
        if (j->index >= j->entries)
            return UZ_DONE;
        uz_result r = start_entry(j, started);
        if (r == UZ_ERROR)
            return r;
        if (j->in_file)
            break;
        if (budget < 4096)
            return UZ_MORE; // directories/skips: keep each step short
        budget -= 4096;
    }

    while (budget > 0) {
        size_t room = UZ_OUT_BUF - j->buf_len;
        int n = unzReadCurrentFile(j->zf, j->buf + j->buf_len, (unsigned)room);
        if (n < 0) {
            set_err(j, "%s is damaged.", j->cur_rel);
            close_current(j, true);
            return UZ_ERROR;
        }
        if (n == 0) {
            if (!flush_out(j)) {
                set_err(j, "Write error on %s (card full?).", j->cur_rel);
                close_current(j, true);
                return UZ_ERROR;
            }
            close(j->out_fd);
            j->out_fd = -1;
            int crc = unzCloseCurrentFile(j->zf);
            j->in_file = false;
            if (crc != UNZ_OK) {
                unlink(j->cur_real);
                set_err(j, "%s failed its checksum.", j->cur_rel);
                return UZ_ERROR;
            }
            j->files_done++;
            advance(j);
            return UZ_MORE;
        }
        j->buf_len += (size_t)n;
        j->bytes_done += (uint64_t)n;
        budget = (size_t)n >= budget ? 0 : budget - (size_t)n;
        if (j->buf_len == UZ_OUT_BUF && !flush_out(j)) {
            set_err(j, "Write error on %s (card full?).", j->cur_rel);
            close_current(j, true);
            return UZ_ERROR;
        }
    }
    return UZ_MORE;
}

void uz_close(uz_job *j)
{
    if (j == NULL)
        return;
    close_current(j, true);
    if (j->zf)
        unzClose(j->zf);
    free(j->buf);
    free(j);
}

const char *uz_error(const uz_job *j) { return j->err[0] ? j->err : "Unknown error."; }
unsigned uz_files_done(const uz_job *j) { return j->files_done; }
unsigned uz_skipped(const uz_job *j) { return j->skipped; }
uint64_t uz_bytes_done(const uz_job *j) { return j->bytes_done; }
uint64_t uz_bytes_total(const uz_job *j) { return j->bytes_total; }
