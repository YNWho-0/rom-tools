#include "ftp.h"

#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#include <utime.h>

#include "fsio.h"
#include "platform.h"
#include "unzip_job.h"
#include "vfs.h"

#ifndef O_BINARY
#define O_BINARY 0
#endif

#define MAX_SESSIONS 4
#define CMD_MAX 1024
// Data is collected into this buffer and written to the SD card in one go:
// many small writes are slow, and WiFi can't acknowledge packets while the SD
// card is busy (see sdlock.c), so very long writes stall TCP. 32 KB is the
// size DSi FTP measured at 700-800 KB/s.
#define XFER_BUF_SIZE (32 * 1024)

// Download pacing: after this many "send buffer full" results, wait for the
// next frame before sending more. Sending faster than about one lwIP send
// buffer per frame freezes the DSi (measured by DSi FTP with BlocksDS 1.25).
#define TX_SPINS_PER_FRAME 64
#define DATA_CONNECT_TIMEOUT 20 // seconds
#define IDLE_TIMEOUT 900        // seconds
#define STEPS_PER_POLL 8        // socket operations per session per poll
#define UNZIP_BUDGET (64 * 1024) // bytes extracted per poll

typedef enum { X_NONE, X_LIST, X_RETR, X_STOR, X_UNZIP } xfer_kind;

typedef struct {
    int ctrl;
    char rbuf[CMD_MAX];
    int rlen;
    bool closing;

    bool logged_in;
    char user[64];
    char cwd[VPATH_MAX];
    char rnfr[VPATH_MAX];
    bool has_rnfr;
    long long rest;

    int pasv_fd;
    int data_fd;
    bool port_set;
    struct sockaddr_in port_addr;

    xfer_kind kind;
    bool waiting_data;
    time_t wait_start;
    int file_fd;
    char *buf;
    size_t buf_len, buf_pos;
    char *list;
    size_t list_len, list_pos;
    long long done, total;
    char xname[64];

    unsigned tx_spins;      // download pacing, see TX_SPINS_PER_FRAME
    bool tx_hold;
    uint32_t tx_hold_frame;

    uz_job *uz;             // SITE UNZIP in progress
    char uz_dest[VPATH_MAX];

    time_t last_act;
} session;

static int g_listen = -1;
static session g_s[MAX_SESSIONS];
static ftp_config g_cfg;
static uint64_t g_bytes_total;
static unsigned g_files_up, g_files_down;
static int g_next_pasv_port;
static unsigned g_files_extracted;

#define timed_read fsio_read
#define timed_write_all fsio_write_all

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

static void ip_to_str(uint32_t ip_net, char *out, size_t outsz)
{
    const uint8_t *b = (const uint8_t *)&ip_net;
    snprintf(out, outsz, "%u.%u.%u.%u", b[0], b[1], b[2], b[3]);
}

static bool send_all(int fd, const void *data, size_t len)
{
    const char *p = data;
    time_t deadline = time(NULL) + 10;
    unsigned spins = 0;

    while (len > 0) {
        int n = send(fd, p, len, MSG_NOSIGNAL);
        if (n > 0) {
            p += n;
            len -= (size_t)n;
            continue;
        }
        if (n < 0 && sock_would_block()) {
            if (time(NULL) > deadline)
                return false;
#ifdef PLATFORM_NDS
            // Let the network stack drain the send buffer; never retry
            // faster than the pacing limit (see TX_SPINS_PER_FRAME).
            if (++spins >= TX_SPINS_PER_FRAME) {
                spins = 0;
                cothread_yield_irq(IRQ_VBLANK);
            } else {
                cothread_yield();
            }
#else
            (void)spins;
            usleep(1000);
#endif
            continue;
        }
        return false;
    }
    return true;
}

static void reply(session *s, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static void reply(session *s, const char *fmt, ...)
{
    char line[VPATH_MAX + 128];
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(line, sizeof(line) - 2, fmt, ap);
    va_end(ap);
    if (n < 0)
        return;
    if ((size_t)n > sizeof(line) - 3)
        n = sizeof(line) - 3;
    line[n++] = '\r';
    line[n++] = '\n';
    if (!send_all(s->ctrl, line, (size_t)n))
        s->closing = true;
}

// Quotes a path for a 257 reply: embedded '"' are doubled (RFC 959).
static void quote_path(const char *in, char *out, size_t outsz)
{
    size_t o = 0;
    for (; *in && o + 3 < outsz; in++) {
        if (*in == '"')
            out[o++] = '"';
        out[o++] = *in;
    }
    out[o] = '\0';
}

typedef struct {
    char *p;
    size_t len, cap;
} sbuf;

static bool sb_printf(sbuf *b, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static bool sb_printf(sbuf *b, const char *fmt, ...)
{
    for (;;) {
        size_t avail = b->cap - b->len;
        va_list ap;
        va_start(ap, fmt);
        int n = vsnprintf(b->p ? b->p + b->len : NULL, b->p ? avail : 0, fmt, ap);
        va_end(ap);
        if (n < 0)
            return false;
        if (b->p && (size_t)n < avail) {
            b->len += (size_t)n;
            return true;
        }
        size_t ncap = b->cap ? b->cap * 2 : 4096;
        while (ncap < b->len + (size_t)n + 1)
            ncap *= 2;
        char *np = realloc(b->p, ncap);
        if (np == NULL)
            return false;
        b->p = np;
        b->cap = ncap;
    }
}

static void fmt_mlst_time(time_t t, char *out, size_t outsz)
{
    struct tm tm;
    gmtime_r(&t, &tm);
    snprintf(out, outsz, "%04d%02d%02d%02d%02d%02d", tm.tm_year + 1900,
             tm.tm_mon + 1, tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_sec);
}

static void fmt_list_time(time_t t, time_t now, char *out, size_t outsz)
{
    static const char *mon[12] = { "Jan", "Feb", "Mar", "Apr", "May", "Jun",
                                   "Jul", "Aug", "Sep", "Oct", "Nov", "Dec" };
    struct tm tm;
    gmtime_r(&t, &tm);
    long long diff = (long long)now - (long long)t;
    if (diff < 0)
        diff = -diff;
    if (diff < 180LL * 24 * 3600)
        snprintf(out, outsz, "%s %2d %02d:%02d", mon[tm.tm_mon], tm.tm_mday,
                 tm.tm_hour, tm.tm_min);
    else
        snprintf(out, outsz, "%s %2d  %4d", mon[tm.tm_mon], tm.tm_mday,
                 tm.tm_year + 1900);
}

// Days since 1970-01-01 for a proleptic Gregorian date (timegm without libc).
static long long days_from_civil(int y, unsigned m, unsigned d)
{
    y -= m <= 2;
    const long long era = (y >= 0 ? y : y - 399) / 400;
    const unsigned yoe = (unsigned)(y - era * 400);
    const unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + (long long)doe - 719468;
}

static bool parse_mlst_time(const char *s, time_t *out)
{
    int Y, M, D, h, m, sec;
    if (strlen(s) < 14)
        return false;
    for (int i = 0; i < 14; i++)
        if (!isdigit((unsigned char)s[i]))
            return false;
    if (sscanf(s, "%4d%2d%2d%2d%2d%2d", &Y, &M, &D, &h, &m, &sec) != 6)
        return false;
    if (M < 1 || M > 12 || D < 1 || D > 31 || h > 23 || m > 59 || sec > 60)
        return false;
    *out = (time_t)(days_from_civil(Y, (unsigned)M, (unsigned)D) * 86400LL +
                    h * 3600 + m * 60 + sec);
    return true;
}

static bool real_is_dir(const char *real)
{
    struct stat st;
    if (stat(real, &st) == 0)
        return S_ISDIR(st.st_mode);
    // Some FAT drivers can't stat() the root of a volume.
    DIR *d = opendir(real);
    if (d) {
        closedir(d);
        return true;
    }
    return false;
}

static bool drive_available(int i)
{
    const vfs_drive *d = vfs_drive_at(i);
    return d && real_is_dir(d->prefix);
}

// Resolves a client argument. Fills vpath and real; returns the kind.
static vfs_kind resolve_arg(session *s, const char *arg, char *vpath, char *real)
{
    if (!vfs_resolve(s->cwd, arg, vpath, VPATH_MAX))
        return VFS_NONE;
    return vfs_real(vpath, real, VPATH_MAX);
}

// ---------------------------------------------------------------------------
// Data connections
// ---------------------------------------------------------------------------

static void close_fd(int *fd, bool sock)
{
    if (*fd >= 0) {
        if (sock)
            sock_close(*fd);
        else
            close(*fd);
    }
    *fd = -1;
}

static void end_transfer(session *s)
{
    close_fd(&s->data_fd, true);
    close_fd(&s->pasv_fd, true);
    close_fd(&s->file_fd, false);
    free(s->buf);
    s->buf = NULL;
    s->buf_len = s->buf_pos = 0;
    free(s->list);
    s->list = NULL;
    s->list_len = s->list_pos = 0;
    uz_close(s->uz); // deletes a half-written file if extraction was cut short
    s->uz = NULL;
    s->kind = X_NONE;
    s->waiting_data = false;
    s->port_set = false;
    s->tx_hold = false;
    s->tx_spins = 0;
}

static int open_pasv_socket(session *s, int *port_out)
{
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0)
        return -1;

    int one = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));

    struct sockaddr_in a;
    bool bound = false;

    if (g_cfg.pasv_port_min > 0 && g_cfg.pasv_port_max >= g_cfg.pasv_port_min) {
        int range = g_cfg.pasv_port_max - g_cfg.pasv_port_min + 1;
        for (int tries = 0; tries < range && !bound; tries++) {
            int port = g_cfg.pasv_port_min + (g_next_pasv_port++ % range);
            memset(&a, 0, sizeof(a));
            a.sin_family = AF_INET;
            a.sin_port = htons((uint16_t)port);
            a.sin_addr.s_addr = htonl(INADDR_ANY);
            if (bind(fd, (struct sockaddr *)&a, sizeof(a)) == 0)
                bound = true;
        }
    } else {
        memset(&a, 0, sizeof(a));
        a.sin_family = AF_INET;
        a.sin_port = 0;
        a.sin_addr.s_addr = htonl(INADDR_ANY);
        bound = bind(fd, (struct sockaddr *)&a, sizeof(a)) == 0;
    }

    if (!bound || listen(fd, 1) != 0) {
        sock_close(fd);
        return -1;
    }

    socklen_t alen = sizeof(a);
    if (getsockname(fd, (struct sockaddr *)&a, &alen) != 0 || a.sin_port == 0) {
        sock_close(fd);
        return -1;
    }
    sock_set_nonblocking(fd, 1);
    *port_out = ntohs(a.sin_port);
    (void)s;
    return fd;
}

static uint32_t local_ip(session *s)
{
    if (g_cfg.pasv_ip)
        return g_cfg.pasv_ip;
    struct sockaddr_in a;
    socklen_t alen = sizeof(a);
    if (getsockname(s->ctrl, (struct sockaddr *)&a, &alen) == 0)
        return a.sin_addr.s_addr;
    return 0;
}

// Called by commands that need a data connection, after setting s->kind.
static bool begin_data(session *s, const char *msg)
{
    if (s->pasv_fd < 0 && s->data_fd < 0 && !s->port_set) {
        reply(s, "425 Use PASV or PORT first.");
        end_transfer(s);
        return false;
    }

    if (s->port_set && s->data_fd < 0) {
        int fd = socket(AF_INET, SOCK_STREAM, 0);
        if (fd < 0 || connect(fd, (struct sockaddr *)&s->port_addr, sizeof(s->port_addr)) != 0) {
            if (fd >= 0)
                sock_close(fd);
            reply(s, "425 Can't open data connection.");
            end_transfer(s);
            return false;
        }
        sock_set_nonblocking(fd, 1);
        s->data_fd = fd;
    }

    reply(s, "150 %s", msg);
    s->waiting_data = s->data_fd < 0;
    s->wait_start = time(NULL);
    return true;
}

// ---------------------------------------------------------------------------
// Directory listings
// ---------------------------------------------------------------------------

typedef enum { LIST_LONG, LIST_NAMES, LIST_MLSD } list_fmt;

static void list_entry(sbuf *b, list_fmt fmt, const char *name, bool is_dir,
                       long long size, time_t mtime, time_t now)
{
    char t[32];
    switch (fmt) {
    case LIST_NAMES:
        sb_printf(b, "%s\r\n", name);
        break;
    case LIST_MLSD:
        fmt_mlst_time(mtime, t, sizeof(t));
        if (is_dir)
            sb_printf(b, "type=dir;modify=%s;perm=cdeflmp;UNIX.mode=0777; %s\r\n", t, name);
        else
            sb_printf(b, "type=file;size=%lld;modify=%s;perm=adfrw;UNIX.mode=0666; %s\r\n", size, t, name);
        break;
    case LIST_LONG:
    default:
        fmt_list_time(mtime, now, t, sizeof(t));
        sb_printf(b, "%s 1 dsi dsi %13lld %s %s\r\n",
                  is_dir ? "drwxrwxrwx" : "-rw-rw-rw-", is_dir ? 0LL : size, t, name);
        break;
    }
}

// Builds a listing for vpath. Returns false (and sets *err) on failure.
static bool build_listing(const char *vpath, list_fmt fmt, sbuf *b, const char **err)
{
    char real[VPATH_MAX];
    time_t now = time(NULL);
    vfs_kind k = vfs_real(vpath, real, sizeof(real));

    if (k == VFS_ROOT) {
        for (int i = 0; i < vfs_drive_count(); i++) {
            if (drive_available(i))
                list_entry(b, fmt, vfs_drive_at(i)->name, true, 0, now, now);
        }
        return true;
    }
    if (k == VFS_NONE) {
        *err = "No such file or directory.";
        return false;
    }

    struct stat st;
    bool have_st = stat(real, &st) == 0;
    if (have_st && !S_ISDIR(st.st_mode)) {
        // Listing a single file
        list_entry(b, fmt, vfs_basename(vpath), false, (long long)st.st_size, st.st_mtime, now);
        return true;
    }

    DIR *d = opendir(real);
    if (d == NULL) {
        *err = "Can't open directory.";
        return false;
    }

    size_t rlen = strlen(real);
    bool need_slash = rlen > 0 && real[rlen - 1] != '/';
    char full[VPATH_MAX + 256];
    struct dirent *e;

    while ((e = readdir(d)) != NULL) {
        if (strcmp(e->d_name, ".") == 0 || strcmp(e->d_name, "..") == 0)
            continue;
        snprintf(full, sizeof(full), "%s%s%s", real, need_slash ? "/" : "", e->d_name);
        bool is_dir;
        long long size = 0;
        time_t mtime = now;
        if (stat(full, &st) == 0) {
            is_dir = S_ISDIR(st.st_mode);
            size = (long long)st.st_size;
            mtime = st.st_mtime;
        } else {
            is_dir = e->d_type == DT_DIR;
        }
        list_entry(b, fmt, e->d_name, is_dir, size, mtime, now);
    }
    closedir(d);
    return true;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

typedef void (*cmd_fn)(session *s, char *arg);

static void cmd_user(session *s, char *arg)
{
    snprintf(s->user, sizeof(s->user), "%s", arg);
    s->logged_in = false;
    if (g_cfg.user[0] == '\0')
        reply(s, "331 Any password will do.");
    else
        reply(s, "331 Password required.");
}

static void cmd_pass(session *s, char *arg)
{
    if (g_cfg.user[0] == '\0' ||
        (strcmp(s->user, g_cfg.user) == 0 && strcmp(arg, g_cfg.pass) == 0)) {
        s->logged_in = true;
        reply(s, "230 Logged in.");
        ftp_log("Login: %s", s->user[0] ? s->user : "(anonymous)");
    } else {
        reply(s, "530 Login incorrect.");
        ftp_log("Bad login for '%s'", s->user);
    }
}

static void cmd_syst(session *s, char *arg)
{
    (void)arg;
    reply(s, "215 UNIX Type: L8");
}

static void cmd_feat(session *s, char *arg)
{
    (void)arg;
    static const char feat[] =
        "211-Features:\r\n"
        " UTF8\r\n"
        " MLST type*;size*;modify*;perm*;UNIX.mode*;\r\n"
        " SIZE\r\n"
        " MDTM\r\n"
        " MFMT\r\n"
        " REST STREAM\r\n"
        " EPSV\r\n"
        " PASV\r\n"
        "211 End\r\n";
    if (!send_all(s->ctrl, feat, sizeof(feat) - 1))
        s->closing = true;
}

static void cmd_opts(session *s, char *arg)
{
    if (strncasecmp(arg, "UTF8", 4) == 0 || strncasecmp(arg, "MLST", 4) == 0)
        reply(s, "200 OK.");
    else
        reply(s, "501 Option not understood.");
}

static void cmd_noop(session *s, char *arg)
{
    (void)arg;
    reply(s, "200 OK.");
}

static void cmd_pwd(session *s, char *arg)
{
    (void)arg;
    char q[VPATH_MAX * 2];
    quote_path(s->cwd, q, sizeof(q));
    reply(s, "257 \"%s\" is the current directory.", q);
}

static void cmd_cwd(session *s, char *arg)
{
    char vpath[VPATH_MAX], real[VPATH_MAX];
    vfs_kind k = resolve_arg(s, arg, vpath, real);
    if (k == VFS_ROOT || (k != VFS_NONE && real_is_dir(real))) {
        snprintf(s->cwd, sizeof(s->cwd), "%s", vpath);
        reply(s, "250 Directory changed.");
    } else {
        reply(s, "550 No such directory.");
    }
}

static void cmd_cdup(session *s, char *arg)
{
    (void)arg;
    char up[] = "..";
    cmd_cwd(s, up);
}

static void cmd_type(session *s, char *arg)
{
    char t = (char)toupper((unsigned char)arg[0]);
    if (t == 'A' || t == 'I' || t == 'L')
        reply(s, "200 Type set to %c.", t);
    else
        reply(s, "504 Type not supported.");
}

static void cmd_mode(session *s, char *arg)
{
    if (toupper((unsigned char)arg[0]) == 'S')
        reply(s, "200 OK.");
    else
        reply(s, "504 Only stream mode is supported.");
}

static void cmd_stru(session *s, char *arg)
{
    if (toupper((unsigned char)arg[0]) == 'F')
        reply(s, "200 OK.");
    else
        reply(s, "504 Only file structure is supported.");
}

static void prepare_pasv(session *s, bool extended)
{
    end_transfer(s);
    int port;
    s->pasv_fd = open_pasv_socket(s, &port);
    if (s->pasv_fd < 0) {
        reply(s, "425 Can't open passive connection.");
        return;
    }
    if (extended) {
        reply(s, "229 Entering Extended Passive Mode (|||%d|)", port);
    } else {
        uint32_t ip = local_ip(s);
        const uint8_t *b = (const uint8_t *)&ip;
        reply(s, "227 Entering Passive Mode (%u,%u,%u,%u,%d,%d)", b[0], b[1], b[2], b[3],
              port >> 8, port & 0xFF);
    }
}

static void cmd_pasv(session *s, char *arg)
{
    (void)arg;
    prepare_pasv(s, false);
}

static void cmd_epsv(session *s, char *arg)
{
    if (strncasecmp(arg, "ALL", 3) == 0) {
        reply(s, "200 OK.");
        return;
    }
    if (arg[0] && strcmp(arg, "1") != 0) {
        reply(s, "522 Network protocol not supported, use (1)");
        return;
    }
    prepare_pasv(s, true);
}

static void cmd_port(session *s, char *arg)
{
    unsigned h1, h2, h3, h4, p1, p2;
    end_transfer(s);
    if (sscanf(arg, "%u,%u,%u,%u,%u,%u", &h1, &h2, &h3, &h4, &p1, &p2) != 6 ||
        h1 > 255 || h2 > 255 || h3 > 255 || h4 > 255 || p1 > 255 || p2 > 255) {
        reply(s, "501 Bad PORT argument.");
        return;
    }
    memset(&s->port_addr, 0, sizeof(s->port_addr));
    s->port_addr.sin_family = AF_INET;
    s->port_addr.sin_port = htons((uint16_t)((p1 << 8) | p2));
    uint8_t *b = (uint8_t *)&s->port_addr.sin_addr.s_addr;
    b[0] = (uint8_t)h1;
    b[1] = (uint8_t)h2;
    b[2] = (uint8_t)h3;
    b[3] = (uint8_t)h4;
    s->port_set = true;
    reply(s, "200 PORT command successful.");
}

static void cmd_eprt(session *s, char *arg)
{
    // |1|a.b.c.d|port|
    end_transfer(s);
    char d = arg[0];
    unsigned proto, h1, h2, h3, h4, port;
    char fmt[64];
    snprintf(fmt, sizeof(fmt), "%c%%u%c%%u.%%u.%%u.%%u%c%%u%c", d, d, d, d);
    if (d == '\0' || sscanf(arg, fmt, &proto, &h1, &h2, &h3, &h4, &port) != 6 || proto != 1 ||
        h1 > 255 || h2 > 255 || h3 > 255 || h4 > 255 || port > 65535) {
        reply(s, "522 Network protocol not supported, use (1)");
        return;
    }
    memset(&s->port_addr, 0, sizeof(s->port_addr));
    s->port_addr.sin_family = AF_INET;
    s->port_addr.sin_port = htons((uint16_t)port);
    uint8_t *b = (uint8_t *)&s->port_addr.sin_addr.s_addr;
    b[0] = (uint8_t)h1;
    b[1] = (uint8_t)h2;
    b[2] = (uint8_t)h3;
    b[3] = (uint8_t)h4;
    s->port_set = true;
    reply(s, "200 EPRT command successful.");
}

// Skips "-la" style options some clients send with LIST/NLST.
static char *skip_list_options(char *arg)
{
    while (arg[0] == '-') {
        while (*arg && *arg != ' ')
            arg++;
        while (*arg == ' ')
            arg++;
    }
    return arg;
}

static void do_list(session *s, char *arg, list_fmt fmt)
{
    char vpath[VPATH_MAX];
    if (fmt != LIST_MLSD)
        arg = skip_list_options(arg);
    if (!vfs_resolve(s->cwd, arg, vpath, sizeof(vpath))) {
        reply(s, "550 Bad path.");
        end_transfer(s);
        return;
    }

    sbuf b = { 0 };
    const char *err = "Error.";
    if (!build_listing(vpath, fmt, &b, &err)) {
        free(b.p);
        reply(s, "550 %s", err);
        end_transfer(s);
        return;
    }

    s->list = b.p;
    s->list_len = b.len;
    s->list_pos = 0;
    s->kind = X_LIST;
    begin_data(s, "Here comes the directory listing.");
}

static void cmd_list(session *s, char *arg) { do_list(s, arg, LIST_LONG); }
static void cmd_nlst(session *s, char *arg) { do_list(s, arg, LIST_NAMES); }
static void cmd_mlsd(session *s, char *arg) { do_list(s, arg, LIST_MLSD); }

static void cmd_mlst(session *s, char *arg)
{
    char vpath[VPATH_MAX], real[VPATH_MAX];
    vfs_kind k = resolve_arg(s, arg, vpath, real);
    char t[32];
    struct stat st;

    if (k == VFS_ROOT || (k == VFS_DRIVE_ROOT && real_is_dir(real))) {
        fmt_mlst_time(time(NULL), t, sizeof(t));
        reply(s, "250-Listing %s\r\n type=dir;modify=%s;perm=cdeflmp;UNIX.mode=0777; %s\r\n250 End", vpath, t,
              vpath);
        return;
    }
    if (k == VFS_NONE || stat(real, &st) != 0) {
        reply(s, "550 No such file or directory.");
        return;
    }
    fmt_mlst_time(st.st_mtime, t, sizeof(t));
    if (S_ISDIR(st.st_mode))
        reply(s, "250-Listing %s\r\n type=dir;modify=%s;perm=cdeflmp;UNIX.mode=0777; %s\r\n250 End", vpath, t,
              vpath);
    else
        reply(s, "250-Listing %s\r\n type=file;size=%lld;modify=%s;perm=adfrw;UNIX.mode=0666; %s\r\n250 End",
              vpath, (long long)st.st_size, t, vpath);
}

static void set_xname(session *s, const char *vpath)
{
    snprintf(s->xname, sizeof(s->xname), "%s", vfs_basename(vpath));
}

static void cmd_retr(session *s, char *arg)
{
    char vpath[VPATH_MAX], real[VPATH_MAX];
    struct stat st;
    vfs_kind k = resolve_arg(s, arg, vpath, real);
    long long rest = s->rest; // REST applies to this command only
    s->rest = 0;

    if (k != VFS_PATH || stat(real, &st) != 0 || S_ISDIR(st.st_mode)) {
        reply(s, "550 No such file.");
        end_transfer(s);
        return;
    }
    int fd = open(real, O_RDONLY | O_BINARY);
    if (fd < 0) {
        reply(s, "550 Can't open file.");
        end_transfer(s);
        return;
    }
    if (rest > 0 && lseek(fd, (off_t)rest, SEEK_SET) < 0) {
        close(fd);
        reply(s, "550 Can't seek.");
        end_transfer(s);
        return;
    }
    s->buf = malloc(XFER_BUF_SIZE);
    if (s->buf == NULL) {
        close(fd);
        reply(s, "451 Out of memory.");
        end_transfer(s);
        return;
    }
    s->file_fd = fd;
    s->kind = X_RETR;
    s->done = 0;
    s->total = (long long)st.st_size - (rest > 0 ? rest : 0);
    s->buf_len = s->buf_pos = 0;
    set_xname(s, vpath);
    ftp_log("Send %s", s->xname);
    begin_data(s, "Opening data connection.");
}

static void do_store(session *s, char *arg, bool append)
{
    char vpath[VPATH_MAX], real[VPATH_MAX];
    vfs_kind k = resolve_arg(s, arg, vpath, real);
    long long rest = s->rest; // REST applies to this command only
    s->rest = 0;

    if (k != VFS_PATH) {
        reply(s, "553 Can't create a file here.");
        end_transfer(s);
        return;
    }

    int flags = O_WRONLY | O_CREAT | O_BINARY;
    if (append)
        flags |= O_APPEND;
    else if (rest <= 0)
        flags |= O_TRUNC;

    int fd = open(real, flags, 0666);
    if (fd < 0) {
        reply(s, "553 Can't create file: %s", strerror(errno));
        end_transfer(s);
        return;
    }
    if (!append && rest > 0) {
        if (lseek(fd, (off_t)rest, SEEK_SET) < 0 || ftruncate(fd, (off_t)rest) != 0) {
            close(fd);
            reply(s, "550 Can't seek.");
            end_transfer(s);
            return;
        }
    }
    s->buf = malloc(XFER_BUF_SIZE);
    if (s->buf == NULL) {
        close(fd);
        reply(s, "451 Out of memory.");
        end_transfer(s);
        return;
    }
    s->file_fd = fd;
    s->kind = X_STOR;
    s->done = 0;
    s->total = -1;
    s->buf_len = s->buf_pos = 0;
    set_xname(s, vpath);
    ftp_log("Receive %s", s->xname);
    begin_data(s, "Ready to receive.");
}

static void cmd_stor(session *s, char *arg) { do_store(s, arg, false); }
static void cmd_appe(session *s, char *arg) { do_store(s, arg, true); }

static void cmd_rest(session *s, char *arg)
{
    char *end;
    long long v = strtoll(arg, &end, 10);
    if (end == arg || v < 0) {
        reply(s, "501 Bad offset.");
        return;
    }
    s->rest = v;
    reply(s, "350 Restarting at %lld.", v);
}

static void cmd_dele(session *s, char *arg)
{
    char vpath[VPATH_MAX], real[VPATH_MAX];
    if (resolve_arg(s, arg, vpath, real) != VFS_PATH || unlink(real) != 0) {
        reply(s, "550 Can't delete: %s", strerror(errno));
        return;
    }
    ftp_log("Deleted %s", vfs_basename(vpath));
    reply(s, "250 Deleted.");
}

static void cmd_mkd(session *s, char *arg)
{
    char vpath[VPATH_MAX], real[VPATH_MAX];
    if (resolve_arg(s, arg, vpath, real) != VFS_PATH || mkdir(real, 0777) != 0) {
        reply(s, "550 Can't create directory: %s", strerror(errno));
        return;
    }
    char q[VPATH_MAX * 2];
    quote_path(vpath, q, sizeof(q));
    ftp_log("Created %s", vfs_basename(vpath));
    reply(s, "257 \"%s\" created.", q);
}

static void cmd_rmd(session *s, char *arg)
{
    char vpath[VPATH_MAX], real[VPATH_MAX];
    if (resolve_arg(s, arg, vpath, real) != VFS_PATH || rmdir(real) != 0) {
        reply(s, "550 Can't remove directory: %s", strerror(errno));
        return;
    }
    // Don't leave the session inside a directory that no longer exists.
    size_t n = strlen(vpath);
    if (strncmp(s->cwd, vpath, n) == 0 && (s->cwd[n] == '\0' || s->cwd[n] == '/'))
        vfs_resolve(vpath, "..", s->cwd, sizeof(s->cwd));
    ftp_log("Removed %s", vfs_basename(vpath));
    reply(s, "250 Directory removed.");
}

static void cmd_rnfr(session *s, char *arg)
{
    char vpath[VPATH_MAX], real[VPATH_MAX];
    struct stat st;
    s->has_rnfr = false;
    if (resolve_arg(s, arg, vpath, real) != VFS_PATH || stat(real, &st) != 0) {
        reply(s, "550 No such file or directory.");
        return;
    }
    snprintf(s->rnfr, sizeof(s->rnfr), "%s", vpath);
    s->has_rnfr = true;
    reply(s, "350 Ready for RNTO.");
}

static void cmd_rnto(session *s, char *arg)
{
    char vpath[VPATH_MAX], real_to[VPATH_MAX], real_from[VPATH_MAX];
    if (!s->has_rnfr) {
        reply(s, "503 Send RNFR first.");
        return;
    }
    s->has_rnfr = false;
    if (resolve_arg(s, arg, vpath, real_to) != VFS_PATH ||
        vfs_real(s->rnfr, real_from, sizeof(real_from)) != VFS_PATH) {
        reply(s, "553 Bad destination.");
        return;
    }
    if (rename(real_from, real_to) != 0) {
        reply(s, "550 Rename failed: %s", strerror(errno));
        return;
    }
    ftp_log("Renamed %s", vfs_basename(vpath));
    reply(s, "250 Renamed.");
}

static void cmd_size(session *s, char *arg)
{
    char vpath[VPATH_MAX], real[VPATH_MAX];
    struct stat st;
    if (resolve_arg(s, arg, vpath, real) != VFS_PATH || stat(real, &st) != 0 ||
        S_ISDIR(st.st_mode)) {
        reply(s, "550 No such file.");
        return;
    }
    reply(s, "213 %lld", (long long)st.st_size);
}

static void cmd_mdtm(session *s, char *arg)
{
    char vpath[VPATH_MAX], real[VPATH_MAX];
    struct stat st;
    if (resolve_arg(s, arg, vpath, real) != VFS_PATH || stat(real, &st) != 0) {
        reply(s, "550 No such file.");
        return;
    }
    char t[32];
    fmt_mlst_time(st.st_mtime, t, sizeof(t));
    reply(s, "213 %s", t);
}

static void cmd_mfmt(session *s, char *arg)
{
    char *sp = strchr(arg, ' ');
    time_t t;
    if (sp == NULL || !parse_mlst_time(arg, &t)) {
        reply(s, "501 Syntax: MFMT YYYYMMDDHHMMSS path");
        return;
    }
    char vpath[VPATH_MAX], real[VPATH_MAX];
    if (resolve_arg(s, sp + 1, vpath, real) != VFS_PATH) {
        reply(s, "550 No such file.");
        return;
    }
    struct utimbuf ut = { .actime = t, .modtime = t };
    if (utime(real, &ut) != 0) {
        reply(s, "550 Can't set time: %s", strerror(errno));
        return;
    }
    char ts[32];
    fmt_mlst_time(t, ts, sizeof(ts));
    reply(s, "213 Modify=%s; %s", ts, vpath);
}

static void cmd_abor(session *s, char *arg)
{
    (void)arg;
    if (s->kind == X_UNZIP) {
        // Close the open "250-" reply before answering the ABOR.
        unsigned files = uz_files_done(s->uz);
        g_files_extracted += files;
        ftp_log("Unzip aborted");
        end_transfer(s);
        reply(s, "250 Aborted after %u files.", files);
    } else if (s->kind != X_NONE) {
        ftp_log("Aborted %s", s->kind == X_LIST ? "listing" : s->xname);
        end_transfer(s);
        reply(s, "426 Transfer aborted.");
    } else {
        end_transfer(s);
    }
    reply(s, "226 ABOR successful.");
}

static void cmd_quit(session *s, char *arg)
{
    (void)arg;
    reply(s, "221 Bye.");
    s->closing = true;
}

static void cmd_allo(session *s, char *arg)
{
    (void)arg;
    reply(s, "202 No storage allocation necessary.");
}

static void cmd_stat(session *s, char *arg)
{
    (void)arg;
    if (s->kind == X_RETR || s->kind == X_STOR || s->kind == X_UNZIP)
        reply(s, "211 Transferring %s: %lld bytes.", s->xname, s->done);
    else
        reply(s, "211 scpDS FTP server ready.");
}

static void cmd_help(session *s, char *arg)
{
    (void)arg;
    reply(s, "214-Commands:\r\n"
             " USER PASS QUIT SYST FEAT OPTS NOOP PWD CWD CDUP TYPE MODE STRU\r\n"
             " PASV EPSV PORT EPRT LIST NLST MLSD MLST RETR STOR APPE REST\r\n"
             " DELE MKD RMD RNFR RNTO SIZE MDTM MFMT ABOR STAT ALLO SITE HELP\r\n"
             "214 OK.");
}

static void strip_quotes(char *a)
{
    size_t n = strlen(a);
    while (n > 0 && a[n - 1] == ' ')
        a[--n] = '\0';
    if (n >= 2 && a[0] == '"' && a[n - 1] == '"') {
        memmove(a, a + 1, n - 2);
        a[n - 2] = '\0';
    }
}

// SITE UNZIP <zip>     extracts next to the zip ("extract here")
// SITE UNZIPDIR <zip>  extracts into a new folder named after the zip
static void cmd_site(session *s, char *arg)
{
    char *sub = arg;
    char *rest = strchr(arg, ' ');
    if (rest) {
        *rest++ = '\0';
        while (*rest == ' ')
            rest++;
    } else {
        rest = arg + strlen(arg);
    }

    bool to_folder;
    if (strcasecmp(sub, "UNZIP") == 0) {
        to_folder = false;
    } else if (strcasecmp(sub, "UNZIPDIR") == 0) {
        to_folder = true;
    } else if (strcasecmp(sub, "HELP") == 0) {
        reply(s, "214-SITE commands:\r\n"
                 " SITE UNZIP <file.zip>     extract into the zip's folder\r\n"
                 " SITE UNZIPDIR <file.zip>  extract into a new folder named after it\r\n"
                 "214 OK.");
        return;
    } else {
        reply(s, "504 SITE %s is not supported (try SITE HELP).", sub);
        return;
    }

    strip_quotes(rest);
    if (rest[0] == '\0') {
        reply(s, "501 Usage: SITE %s <file.zip>", to_folder ? "UNZIPDIR" : "UNZIP");
        return;
    }

    char vzip[VPATH_MAX], rzip[VPATH_MAX];
    struct stat st;
    if (resolve_arg(s, rest, vzip, rzip) != VFS_PATH || stat(rzip, &st) != 0 ||
        S_ISDIR(st.st_mode)) {
        reply(s, "550 No such file: %s", rest);
        return;
    }

    // Destination, as a virtual path: the zip's folder, or a subfolder of it.
    char vdest[VPATH_MAX];
    vfs_resolve(vzip, "..", vdest, sizeof(vdest));
    if (to_folder) {
        char name[256];
        snprintf(name, sizeof(name), "%s", vfs_basename(vzip));
        char *dot = strrchr(name, '.');
        if (dot && dot != name && strcasecmp(dot, ".zip") == 0)
            *dot = '\0';
        else
            strncat(name, "_files", sizeof(name) - strlen(name) - 1);
        char tmp[VPATH_MAX];
        if (!vfs_resolve(vdest, name, tmp, sizeof(tmp))) {
            reply(s, "553 Path too long.");
            return;
        }
        snprintf(vdest, sizeof(vdest), "%s", tmp);
    }

    char rdest[VPATH_MAX];
    vfs_kind dk = vfs_real(vdest, rdest, sizeof(rdest) - 1);
    if (dk != VFS_PATH && dk != VFS_DRIVE_ROOT) {
        reply(s, "553 Can't extract there.");
        return;
    }
    size_t dl = strlen(rdest);
    if (dl == 0 || rdest[dl - 1] != '/') {
        rdest[dl] = '/';
        rdest[dl + 1] = '\0';
    }

    char err[128];
    s->uz = uz_open(rzip, rdest, err, sizeof(err));
    if (s->uz == NULL) {
        reply(s, "550 %s", err);
        return;
    }
    s->kind = X_UNZIP;
    s->done = 0;
    s->total = (long long)uz_bytes_total(s->uz);
    snprintf(s->xname, sizeof(s->xname), "%s", vfs_basename(vzip));
    snprintf(s->uz_dest, sizeof(s->uz_dest), "%s", vdest);
    ftp_log("Extracting %s", s->xname);
    // A multi-line reply: one line per file as it is extracted, which also
    // keeps the client from timing out on big archives.
    reply(s, "250-Extracting %s to %s", vzip, vdest);
}

typedef struct {
    const char *name;
    cmd_fn fn;
    bool needs_login;
    bool needs_arg;
    bool during_transfer; // may run while a transfer is in progress
} cmd_def;

static const cmd_def g_cmds[] = {
    { "USER", cmd_user, false, false, false },
    { "PASS", cmd_pass, false, false, false },
    { "QUIT", cmd_quit, false, false, true },
    { "SYST", cmd_syst, false, false, false },
    { "FEAT", cmd_feat, false, false, false },
    { "OPTS", cmd_opts, false, true, false },
    { "NOOP", cmd_noop, false, false, true },
    { "HELP", cmd_help, false, false, false },
    { "PWD", cmd_pwd, true, false, false },
    { "XPWD", cmd_pwd, true, false, false },
    { "CWD", cmd_cwd, true, false, false },
    { "XCWD", cmd_cwd, true, false, false },
    { "CDUP", cmd_cdup, true, false, false },
    { "XCUP", cmd_cdup, true, false, false },
    { "TYPE", cmd_type, true, true, false },
    { "MODE", cmd_mode, true, true, false },
    { "STRU", cmd_stru, true, true, false },
    { "PASV", cmd_pasv, true, false, false },
    { "EPSV", cmd_epsv, true, false, false },
    { "PORT", cmd_port, true, true, false },
    { "EPRT", cmd_eprt, true, true, false },
    { "LIST", cmd_list, true, false, false },
    { "NLST", cmd_nlst, true, false, false },
    { "MLSD", cmd_mlsd, true, false, false },
    { "MLST", cmd_mlst, true, false, false },
    { "RETR", cmd_retr, true, true, false },
    { "STOR", cmd_stor, true, true, false },
    { "APPE", cmd_appe, true, true, false },
    { "REST", cmd_rest, true, true, false },
    { "DELE", cmd_dele, true, true, false },
    { "MKD", cmd_mkd, true, true, false },
    { "XMKD", cmd_mkd, true, true, false },
    { "RMD", cmd_rmd, true, true, false },
    { "XRMD", cmd_rmd, true, true, false },
    { "RNFR", cmd_rnfr, true, true, false },
    { "RNTO", cmd_rnto, true, true, false },
    { "SIZE", cmd_size, true, true, false },
    { "MDTM", cmd_mdtm, true, true, false },
    { "MFMT", cmd_mfmt, true, true, false },
    { "ABOR", cmd_abor, true, false, true },
    { "STAT", cmd_stat, true, false, true },
    { "ALLO", cmd_allo, true, false, false },
    { "SITE", cmd_site, true, true, false },
};

static const cmd_def *find_cmd(const char *name)
{
    for (size_t i = 0; i < sizeof(g_cmds) / sizeof(g_cmds[0]); i++)
        if (strcasecmp(g_cmds[i].name, name) == 0)
            return &g_cmds[i];
    return NULL;
}

// Splits a raw line into command and argument (in place).
static void split_line(char *line, char **cmd, char **arg)
{
    // Drop Telnet IAC sequences some clients send before ABOR.
    unsigned char *u = (unsigned char *)line;
    while (u[0] == 0xFF && u[1] != '\0')
        u += 2;
    line = (char *)u;
    while (*line == ' ')
        line++;

    *cmd = line;
    char *sp = strchr(line, ' ');
    if (sp) {
        *sp = '\0';
        *arg = sp + 1;
    } else {
        *arg = line + strlen(line);
    }
}

// Returns false if the line can't run yet (a transfer is in progress).
static bool handle_line(session *s, char *line)
{
    char *cmd, *arg;
    char peek[16];

    // Peek at the command name without modifying the line.
    {
        const unsigned char *u = (const unsigned char *)line;
        while (u[0] == 0xFF && u[1] != '\0')
            u += 2;
        while (*u == ' ')
            u++;
        size_t i = 0;
        while (u[i] && u[i] != ' ' && i < sizeof(peek) - 1) {
            peek[i] = (char)u[i];
            i++;
        }
        peek[i] = '\0';
    }

    const cmd_def *def = find_cmd(peek);
    bool busy = s->kind != X_NONE;
    if (busy && !(def && def->during_transfer))
        return false;
    // During SITE UNZIP a multi-line reply is open: any other reply now would
    // end up inside it, so only ABOR and QUIT run.
    if (s->kind == X_UNZIP && def->fn != cmd_abor && def->fn != cmd_quit)
        return false;

    split_line(line, &cmd, &arg);
    if (cmd[0] == '\0')
        return true;

    if (def == NULL) {
        reply(s, "502 Command not implemented.");
        return true;
    }
    if (def->needs_login && !s->logged_in) {
        reply(s, "530 Please log in with USER and PASS.");
        return true;
    }
    if (def->needs_arg && arg[0] == '\0') {
        reply(s, "501 Missing argument.");
        return true;
    }

    // RNFR must be immediately followed by RNTO.
    bool was_rnfr = s->has_rnfr;
    def->fn(s, arg);
    if (was_rnfr && def->fn != cmd_rnto && def->fn != cmd_rnfr)
        s->has_rnfr = false;
    return true;
}

// ---------------------------------------------------------------------------
// Session loop
// ---------------------------------------------------------------------------

static void close_session(session *s)
{
    end_transfer(s);
    close_fd(&s->ctrl, true);
    s->rlen = 0;
    s->closing = false;
}

static void finish_transfer_ok(session *s)
{
    xfer_kind k = s->kind;
    if (k == X_STOR) {
        g_files_up++;
        ftp_log("Received %s (%lld KB)", s->xname, s->done / 1024);
    } else if (k == X_RETR) {
        g_files_down++;
        ftp_log("Sent %s (%lld KB)", s->xname, s->done / 1024);
    }
    end_transfer(s);
    reply(s, "226 Transfer complete.");
}

static void fail_transfer(session *s, const char *msg)
{
    ftp_log("Transfer failed: %s", s->xname[0] ? s->xname : "listing");
    end_transfer(s);
    reply(s, "%s", msg);
}

// True while a download must wait for the next frame before sending more.
static bool tx_paused(session *s)
{
    if (!s->tx_hold)
        return false;
    if (ftp_frame() != s->tx_hold_frame) {
        s->tx_hold = false;
        return false;
    }
    return true;
}

// Call when a send() on the data socket would block.
static void tx_would_block(session *s)
{
    if (++s->tx_spins >= TX_SPINS_PER_FRAME) {
        s->tx_spins = 0;
        s->tx_hold = true;
        s->tx_hold_frame = ftp_frame();
    }
}

// Extracts one slice of a SITE UNZIP.
static bool step_unzip(session *s)
{
    const char *started;
    uz_result r = uz_step(s->uz, UNZIP_BUDGET, &started);

    uint64_t now_done = uz_bytes_done(s->uz);
    g_bytes_total += now_done - (uint64_t)s->done;
    s->done = (long long)now_done;

    if (started) {
        // Continuation line; control characters could fake the final line.
        char name[VPATH_MAX];
        size_t i = 0;
        for (; started[i] && i < sizeof(name) - 1; i++)
            name[i] = (unsigned char)started[i] < 0x20 ? '?' : started[i];
        name[i] = '\0';
        reply(s, " %s", name);
    }
    if (r == UZ_MORE)
        return true;

    unsigned files = uz_files_done(s->uz), skipped = uz_skipped(s->uz);
    g_files_extracted += files;
    if (r == UZ_DONE) {
        ftp_log("Extracted %u files", files);
        if (skipped)
            reply(s, "250 Done: %u files extracted to %s (%u unsafe or junk entries skipped).",
                  files, s->uz_dest, skipped);
        else
            reply(s, "250 Done: %u files extracted to %s.", files, s->uz_dest);
    } else {
        ftp_log("Unzip failed after %u files", files);
        reply(s, "250 ERROR after %u files: %s", files, uz_error(s->uz));
    }
    end_transfer(s);
    return true;
}

// Moves data for an active transfer. Returns true if work was done.
static bool step_transfer(session *s)
{
    if (s->kind == X_NONE)
        return false;
    if (s->kind == X_UNZIP)
        return step_unzip(s);

    if (s->waiting_data) {
        if (s->pasv_fd >= 0) {
            int fd = accept(s->pasv_fd, NULL, NULL);
            if (fd >= 0) {
                sock_set_nonblocking(fd, 1);
                s->data_fd = fd;
                close_fd(&s->pasv_fd, true);
                s->waiting_data = false;
            } else if (!sock_would_block()) {
                fail_transfer(s, "425 Can't open data connection.");
                return false;
            }
        }
        if (s->waiting_data) {
            if (time(NULL) - s->wait_start > DATA_CONNECT_TIMEOUT)
                fail_transfer(s, "425 Data connection timed out.");
            return false;
        }
    }

    bool worked = false;

    for (int step = 0; step < STEPS_PER_POLL; step++) {
        if (s->kind == X_LIST) {
            if (s->list_pos >= s->list_len) {
                finish_transfer_ok(s);
                return true;
            }
            if (tx_paused(s))
                break;
            int n = send(s->data_fd, s->list + s->list_pos, s->list_len - s->list_pos,
                         MSG_NOSIGNAL);
            if (n > 0) {
                s->list_pos += (size_t)n;
                worked = true;
                continue;
            }
            if (n < 0 && sock_would_block()) {
                tx_would_block(s);
                break;
            }
            fail_transfer(s, "426 Connection closed; transfer aborted.");
            return true;
        }

        if (s->kind == X_RETR) {
            if (s->buf_pos >= s->buf_len) {
                int r = timed_read(s->file_fd, s->buf, XFER_BUF_SIZE);
                if (r < 0) {
                    fail_transfer(s, "451 Read error.");
                    return true;
                }
                if (r == 0) {
                    finish_transfer_ok(s);
                    return true;
                }
                s->buf_len = (size_t)r;
                s->buf_pos = 0;
            }
            if (tx_paused(s))
                break;
            int n = send(s->data_fd, s->buf + s->buf_pos, s->buf_len - s->buf_pos, MSG_NOSIGNAL);
            if (n > 0) {
                s->buf_pos += (size_t)n;
                s->done += n;
                g_bytes_total += (uint64_t)n;
                worked = true;
                continue;
            }
            if (n < 0 && sock_would_block()) {
                tx_would_block(s);
                break;
            }
            fail_transfer(s, "426 Connection closed; transfer aborted.");
            return true;
        }

        if (s->kind == X_STOR) {
            size_t space = XFER_BUF_SIZE - s->buf_len;
            int n = recv(s->data_fd, s->buf + s->buf_len, space, 0);
            if (n > 0) {
                s->buf_len += (size_t)n;
                s->done += n;
                g_bytes_total += (uint64_t)n;
                worked = true;
                if (s->buf_len == XFER_BUF_SIZE) {
                    if (!timed_write_all(s->file_fd, s->buf, s->buf_len)) {
                        fail_transfer(s, "452 Write error (card full?).");
                        return true;
                    }
                    s->buf_len = 0;
                }
                continue;
            }
            if (n < 0 && sock_would_block())
                break;
            if (n == 0) {
                if (s->buf_len > 0 && !timed_write_all(s->file_fd, s->buf, s->buf_len)) {
                    fail_transfer(s, "452 Write error (card full?).");
                    return true;
                }
                s->buf_len = 0;
                finish_transfer_ok(s);
                return true;
            }
            fail_transfer(s, "426 Connection closed; transfer aborted.");
            return true;
        }
    }
    return worked;
}

static void process_ctrl(session *s)
{
    // Read whatever arrived.
    if (s->rlen < CMD_MAX - 1) {
        int n = recv(s->ctrl, s->rbuf + s->rlen, (size_t)(CMD_MAX - 1 - s->rlen), 0);
        if (n > 0) {
            s->rlen += n;
            s->last_act = time(NULL);
        } else if (n == 0 || !sock_would_block()) {
            s->closing = true;
            return;
        }
    }
    s->rbuf[s->rlen] = '\0';

    // Execute complete lines.
    for (;;) {
        // Lines end in CRLF, but accept a lone CR or LF too: clients that send
        // ABOR as TCP urgent data can lose the final byte of the line.
        char *nl = NULL;
        for (int i = 0; i < s->rlen; i++) {
            if (s->rbuf[i] == '\n' || s->rbuf[i] == '\r') {
                nl = s->rbuf + i;
                break;
            }
        }
        if (nl == NULL) {
            if (s->rlen >= CMD_MAX - 1) {
                reply(s, "500 Line too long.");
                s->rlen = 0;
            }
            return;
        }
        size_t linelen = (size_t)(nl - s->rbuf);
        size_t consumed = linelen + 1;
        // Swallow the "\n" of a "\r\n" together with its line. Left behind,
        // it would read as an empty command that has to wait for the running
        // transfer, and every command after it (ABOR!) would wait too.
        if (*nl == '\r' && consumed < (size_t)s->rlen && nl[1] == '\n')
            consumed++;

        if (linelen > 0) {
            char line[CMD_MAX];
            memcpy(line, s->rbuf, linelen);
            line[linelen] = '\0';
            if (!handle_line(s, line))
                return; // wait until the transfer finishes
        }

        memmove(s->rbuf, s->rbuf + consumed, (size_t)s->rlen - consumed);
        s->rlen -= (int)consumed;
        s->rbuf[s->rlen] = '\0';
        if (s->closing || s->ctrl < 0)
            return;
    }
}

static void accept_clients(void)
{
    for (;;) {
        struct sockaddr_in peer;
        socklen_t plen = sizeof(peer);
        int fd = accept(g_listen, (struct sockaddr *)&peer, &plen);
        if (fd < 0)
            return;

        session *s = NULL;
        for (int i = 0; i < MAX_SESSIONS; i++) {
            if (g_s[i].ctrl < 0) {
                s = &g_s[i];
                break;
            }
        }
        if (s == NULL) {
            static const char full[] = "421 Too many connections.\r\n";
            send(fd, full, sizeof(full) - 1, MSG_NOSIGNAL);
            sock_close(fd);
            continue;
        }

        int one = 1;
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
        sock_set_nonblocking(fd, 1);

        memset(s, 0, sizeof(*s));
        s->ctrl = fd;
        s->pasv_fd = s->data_fd = s->file_fd = -1;
        strcpy(s->cwd, "/");
        s->last_act = time(NULL);

        char ip[20];
        ip_to_str(peer.sin_addr.s_addr, ip, sizeof(ip));
        ftp_log("Client connected: %s", ip);
        reply(s, "220 scpDS FTP server ready.");
    }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

bool ftp_start(const ftp_config *cfg)
{
    g_cfg = *cfg;
    if (g_cfg.port <= 0)
        g_cfg.port = 21;

    for (int i = 0; i < MAX_SESSIONS; i++) {
        memset(&g_s[i], 0, sizeof(g_s[i]));
        g_s[i].ctrl = g_s[i].pasv_fd = g_s[i].data_fd = g_s[i].file_fd = -1;
    }

    g_listen = socket(AF_INET, SOCK_STREAM, 0);
    if (g_listen < 0)
        return false;

    int one = 1;
    setsockopt(g_listen, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));

    struct sockaddr_in a;
    memset(&a, 0, sizeof(a));
    a.sin_family = AF_INET;
    a.sin_port = htons((uint16_t)g_cfg.port);
    a.sin_addr.s_addr = htonl(INADDR_ANY);

    if (bind(g_listen, (struct sockaddr *)&a, sizeof(a)) != 0 || listen(g_listen, 4) != 0) {
        sock_close(g_listen);
        g_listen = -1;
        return false;
    }
    sock_set_nonblocking(g_listen, 1);
    return true;
}

void ftp_stop(void)
{
    for (int i = 0; i < MAX_SESSIONS; i++)
        if (g_s[i].ctrl >= 0)
            close_session(&g_s[i]);
    close_fd(&g_listen, true);
}

bool ftp_poll(void)
{
    bool busy = false;
    if (g_listen < 0)
        return false;

    accept_clients();

    time_t now = time(NULL);
    for (int i = 0; i < MAX_SESSIONS; i++) {
        session *s = &g_s[i];
        if (s->ctrl < 0)
            continue;

        if (step_transfer(s))
            s->last_act = now;
        if (!s->closing)
            process_ctrl(s);

        if (s->kind == X_NONE && now - s->last_act > IDLE_TIMEOUT) {
            reply(s, "421 Idle timeout.");
            s->closing = true;
        }
        if (s->closing) {
            ftp_log("Client disconnected");
            close_session(s);
            continue;
        }
        // A download held until the next frame has nothing to do right now.
        if (s->kind != X_NONE && !tx_paused(s))
            busy = true;
    }
    return busy;
}

void ftp_get_status(ftp_status *st)
{
    memset(st, 0, sizeof(*st));
    for (int i = 0; i < MAX_SESSIONS; i++) {
        session *s = &g_s[i];
        if (s->ctrl < 0)
            continue;
        st->clients++;
        if (!st->transferring &&
            (s->kind == X_RETR || s->kind == X_STOR || s->kind == X_UNZIP)) {
            st->transferring = true;
            st->upload = s->kind == X_STOR;
            st->extracting = s->kind == X_UNZIP;
            snprintf(st->name, sizeof(st->name), "%s", s->xname);
            st->done = s->done;
            st->total = s->total;
        }
    }
    st->bytes_total = g_bytes_total;
    st->files_up = g_files_up;
    st->files_down = g_files_down;
    st->fs_us = fsio_busy_us();
    st->files_extracted = g_files_extracted;
}
