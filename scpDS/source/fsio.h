// File I/O helpers that also measure how long the SD card is busy (shown on
// the top screen to tell an SD bottleneck from a WiFi one).
#ifndef SCPDS_FSIO_H
#define SCPDS_FSIO_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

int fsio_read(int fd, void *buf, size_t len);
bool fsio_write_all(int fd, const void *buf, size_t len);

// Total microseconds spent inside fsio_read()/fsio_write_all().
uint64_t fsio_busy_us(void);

#endif
