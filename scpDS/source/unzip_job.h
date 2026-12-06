// Incremental zip extraction: uz_step() does a small slice of work so the FTP
// server and the network stack keep running while a big archive is unpacked.
#ifndef SCPDS_UNZIP_JOB_H
#define SCPDS_UNZIP_JOB_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct uz_job uz_job;

typedef enum {
    UZ_MORE,  // call uz_step() again
    UZ_DONE,  // everything extracted
    UZ_ERROR, // stopped; see uz_error()
} uz_result;

// Opens zip_real (a real path like "sd:/x.zip") for extraction into the
// directory dest_real (must end in '/'). Returns NULL and fills err on error.
uz_job *uz_open(const char *zip_real, const char *dest_real, char *err, size_t errsz);

// Extracts up to about `budget` bytes. If a new file was started, *started is
// set to its path inside the archive (valid until the next call).
uz_result uz_step(uz_job *j, size_t budget, const char **started);

// Stops the job. A file that was only partly written is deleted.
void uz_close(uz_job *j);

const char *uz_error(const uz_job *j);
unsigned uz_files_done(const uz_job *j);
unsigned uz_skipped(const uz_job *j);
uint64_t uz_bytes_done(const uz_job *j);
uint64_t uz_bytes_total(const uz_job *j);

// Makes an archive entry name safe to join to the destination directory.
// Returns false for names that must be skipped (absolute paths, "..",
// macOS metadata). Exposed for tests.
bool uz_sanitize_name(const char *in, char *out, size_t outsz, bool *is_dir);

#endif
