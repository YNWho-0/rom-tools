// Desktop test harness: runs the same FTP core on Linux so the protocol can be
// tested with real clients (WinSCP, FileZilla, curl...) without a DSi.
//
//   host_ftp <root dir> [port] [pasv_ip] [pasv_min] [pasv_max]
//
// <root dir>/sd and <root dir>/fat are exposed as /sd and /fat.
#include <arpa/inet.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include "../source/ftp.h"
#include "../source/vfs.h"

void ftp_log(const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    printf("[log] ");
    vprintf(fmt, ap);
    printf("\n");
    fflush(stdout);
    va_end(ap);
}

uint64_t ftp_clock_us(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000u + (uint64_t)ts.tv_nsec / 1000u;
}

uint32_t ftp_frame(void)
{
    return (uint32_t)(ftp_clock_us() / 16667u);
}

int main(int argc, char **argv)
{
    if (argc < 2) {
        fprintf(stderr, "usage: %s <root> [port] [pasv_ip] [pasv_min] [pasv_max]\n", argv[0]);
        return 1;
    }
    signal(SIGPIPE, SIG_IGN);

    static char sd[512], fat[512];
    snprintf(sd, sizeof(sd), "%s/sd/", argv[1]);
    snprintf(fat, sizeof(fat), "%s/fat/", argv[1]);
    mkdir(sd, 0777);
    mkdir(fat, 0777);
    vfs_drive drives[] = { { "sd", sd }, { "fat", fat } };
    vfs_set_drives(drives, 2);

    ftp_config cfg = { 0 };
    cfg.port = argc > 2 ? atoi(argv[2]) : 2121;
    if (argc > 3)
        inet_pton(AF_INET, argv[3], &cfg.pasv_ip);
    if (argc > 5) {
        cfg.pasv_port_min = atoi(argv[4]);
        cfg.pasv_port_max = atoi(argv[5]);
    }
    const char *u = getenv("FTP_USER"), *p = getenv("FTP_PASS");
    if (u)
        snprintf(cfg.user, sizeof(cfg.user), "%s", u);
    if (p)
        snprintf(cfg.pass, sizeof(cfg.pass), "%s", p);

    if (!ftp_start(&cfg)) {
        perror("ftp_start");
        return 1;
    }
    // SCPDS_POLL_DELAY_US slows every poll down, so tests can interrupt long
    // operations (a PC is far faster than a DSi).
    const char *d = getenv("SCPDS_POLL_DELAY_US");
    int delay = d ? atoi(d) : 0;

    ftp_log("listening on %d", cfg.port);
    for (;;) {
        bool busy = ftp_poll();
        if (delay > 0)
            usleep((useconds_t)delay);
        else if (!busy)
            usleep(2000);
    }
}
