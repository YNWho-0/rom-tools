// Small compatibility layer so the FTP core builds both for the DS (BlocksDS +
// dswifi) and for a desktop host (used to test the protocol with real clients).
#ifndef SCPDS_PLATFORM_H
#define SCPDS_PLATFORM_H

#include <errno.h>
#include <stdint.h>

#ifdef PLATFORM_NDS
#include <nds.h>
#include <dswifi9.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <sys/ioctl.h>
#define sock_close(fd) closesocket(fd)
#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif
#else
#include <sys/types.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <arpa/inet.h>
#include <sys/ioctl.h>
#include <unistd.h>
#define sock_close(fd) close(fd)
#endif

#ifndef SHUT_WR
#define SHUT_WR 1
#endif

static inline int sock_would_block(void)
{
    return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINPROGRESS;
}

static inline int sock_set_nonblocking(int fd, int on)
{
    unsigned long v = on ? 1 : 0;
    return ioctl(fd, FIONBIO, &v);
}

#endif
