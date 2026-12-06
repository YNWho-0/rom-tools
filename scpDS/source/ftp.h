// Minimal, non-blocking FTP server (RFC 959 + RFC 3659 extensions) designed
// for a single-threaded main loop. Works with WinSCP, FileZilla, Windows
// Explorer and command line clients.
#ifndef SCPDS_FTP_H
#define SCPDS_FTP_H

#include <stdbool.h>
#include <stdint.h>

typedef struct {
    int port;              // control port (default 21)
    char user[64];         // empty = accept any user name / password
    char pass[64];
    uint32_t pasv_ip;      // network byte order; 0 = use the control socket's address
    int pasv_port_min;     // 0 = let the network stack choose
    int pasv_port_max;
} ftp_config;

typedef struct {
    int clients;           // connected control sessions
    bool transferring;     // a file transfer is running
    bool upload;           // direction of the transfer below (PC -> DS)
    bool extracting;       // the "transfer" below is a SITE UNZIP
    char name[64];         // file being transferred
    long long done;        // bytes moved so far in this transfer
    long long total;       // total size (-1 if unknown, e.g. uploads)
    uint64_t bytes_total;  // all file bytes moved since start (for speed)
    unsigned files_up;
    unsigned files_down;
    uint64_t fs_us;        // total microseconds spent reading/writing files
    unsigned files_extracted;
} ftp_status;

// Opens the listening socket. Returns false on error.
bool ftp_start(const ftp_config *cfg);

// Closes every connection and the listening socket.
void ftp_stop(void);

// Does as much non-blocking work as it can. Call it continuously from the main
// loop. Returns true while there is ongoing data transfer work, so the caller
// should call it again immediately instead of sleeping.
bool ftp_poll(void);

void ftp_get_status(ftp_status *st);

// Provided by the platform (main.c / host_main.c).
void ftp_log(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
uint64_t ftp_clock_us(void); // monotonic microseconds
uint32_t ftp_frame(void);    // counter that increases once per frame (60 Hz)

#endif
