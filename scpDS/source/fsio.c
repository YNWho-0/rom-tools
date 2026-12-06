#include "fsio.h"

#include <unistd.h>

#include "ftp.h"

static uint64_t g_busy_us;

int fsio_read(int fd, void *buf, size_t len)
{
    uint64_t t0 = ftp_clock_us();
    int r = read(fd, buf, len);
    g_busy_us += ftp_clock_us() - t0;
    return r;
}

bool fsio_write_all(int fd, const void *buf, size_t len)
{
    uint64_t t0 = ftp_clock_us();
    const char *p = buf;
    while (len > 0) {
        int w = write(fd, p, len);
        if (w <= 0)
            break;
        p += w;
        len -= (size_t)w;
    }
    g_busy_us += ftp_clock_us() - t0;
    return len == 0;
}

uint64_t fsio_busy_us(void)
{
    return g_busy_us;
}
