// scpDS - WiFi FTP server for Nintendo DSi / DS.
//
// Top screen: connection info and transfer progress.
// Bottom screen: activity log.

#include <dirent.h>
#include <fat.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#include "ftp.h"
#include "platform.h"
#include "vfs.h"

#define APP_VERSION "1.2.0"

static PrintConsole g_top, g_bottom;
static volatile u32 g_frames;
static char g_ip[20] = "-";
static ftp_config g_cfg;
static const char *g_config_path = NULL;

static void vblank_handler(void)
{
    g_frames++;
}

uint32_t ftp_frame(void)
{
    return g_frames;
}

// Microseconds from the frame counter plus the current scanline (each of the
// 263 lines takes ~63.5 us), so no hardware timer is needed.
uint64_t ftp_clock_us(void)
{
    u32 f, line;
    do {
        f = g_frames;
        line = REG_VCOUNT;
    } while (f != g_frames);
    return (uint64_t)f * 16715u + (uint64_t)line * 16715u / 263u;
}

void ftp_log(const char *fmt, ...)
{
    char line[128];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line, sizeof(line), fmt, ap);
    va_end(ap);

    consoleSelect(&g_bottom);
    // Trim to the screen width so lines don't wrap mid-word.
    line[31] = '\0';
    printf("%s\n", line);
}

static bool dir_exists(const char *path)
{
    DIR *d = opendir(path);
    if (d) {
        closedir(d);
        return true;
    }
    return false;
}

static void trim(char *s)
{
    char *p = s;
    while (*p == ' ' || *p == '\t')
        p++;
    memmove(s, p, strlen(p) + 1);
    size_t n = strlen(s);
    while (n > 0 && (s[n - 1] == ' ' || s[n - 1] == '\t' || s[n - 1] == '\r' || s[n - 1] == '\n'))
        s[--n] = '\0';
}

// Reads key=value pairs from scpDS/config.txt on the SD card (optional).
static void load_config(void)
{
    static const char *paths[] = { "sd:/scpDS/config.txt", "fat:/scpDS/config.txt" };

    g_cfg.port = 21;
    for (size_t i = 0; i < sizeof(paths) / sizeof(paths[0]); i++) {
        FILE *f = fopen(paths[i], "r");
        if (f == NULL)
            continue;
        g_config_path = paths[i];
        char line[160];
        while (fgets(line, sizeof(line), f)) {
            trim(line);
            if (line[0] == '#' || line[0] == ';' || line[0] == '\0')
                continue;
            char *eq = strchr(line, '=');
            if (eq == NULL)
                continue;
            *eq = '\0';
            char *key = line, *val = eq + 1;
            trim(key);
            trim(val);
            if (strcasecmp(key, "port") == 0)
                g_cfg.port = atoi(val);
            else if (strcasecmp(key, "user") == 0)
                snprintf(g_cfg.user, sizeof(g_cfg.user), "%s", val);
            else if (strcasecmp(key, "pass") == 0 || strcasecmp(key, "password") == 0)
                snprintf(g_cfg.pass, sizeof(g_cfg.pass), "%s", val);
            else if (strcasecmp(key, "pasv_min") == 0)
                g_cfg.pasv_port_min = atoi(val);
            else if (strcasecmp(key, "pasv_max") == 0)
                g_cfg.pasv_port_max = atoi(val);
        }
        fclose(f);
        break;
    }
    if (g_cfg.port <= 0 || g_cfg.port > 65535)
        g_cfg.port = 21;
}

static void format_size(long long v, char *out, size_t outsz)
{
    if (v < 1024)
        snprintf(out, outsz, "%lldB", v);
    else if (v < 1024 * 1024)
        snprintf(out, outsz, "%lld.%lldK", v / 1024, (v % 1024) * 10 / 1024);
    else
        snprintf(out, outsz, "%lld.%lldM", v / (1024 * 1024), (v % (1024 * 1024)) * 10 / (1024 * 1024));
}

static const char *wifi_status_text(int st)
{
    switch (st) {
    case ASSOCSTATUS_DISCONNECTED: return "Disconnected";
    case ASSOCSTATUS_SEARCHING: return "Searching for AP";
    case ASSOCSTATUS_AUTHENTICATING: return "Authenticating";
    case ASSOCSTATUS_ASSOCIATING: return "Associating";
    case ASSOCSTATUS_ACQUIRINGDHCP: return "Getting IP (DHCP)";
    case ASSOCSTATUS_ASSOCIATED: return "Connected";
    case ASSOCSTATUS_CANNOTCONNECT: return "Can't connect";
    default: return "?";
    }
}

// Prints a line at a fixed row, padded to clear old text.
static void top_line(int row, const char *fmt, ...)
{
    char line[40];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line, sizeof(line), fmt, ap);
    va_end(ap);
    line[32] = '\0';
    printf("\x1b[%d;0H%-32s", row, line);
}

static void draw_top(int wifi_state, bool server_ok, unsigned speed_bps, int sd_pct)
{
    ftp_status st;
    ftp_get_status(&st);

    consoleSelect(&g_top);
    top_line(0, "  scpDS v" APP_VERSION " - WiFi FTP");
    top_line(1, "--------------------------------");
    top_line(2, "WiFi:   %s", wifi_status_text(wifi_state));
    if (wifi_state == ASSOCSTATUS_ASSOCIATED && server_ok) {
        top_line(3, "Server: ftp://%s", g_ip);
        top_line(4, "Port:   %d", g_cfg.port);
    } else {
        top_line(3, "Server: %s", wifi_state == ASSOCSTATUS_ASSOCIATED ? "failed to start" : "waiting for WiFi");
        top_line(4, "");
    }
    if (g_cfg.user[0])
        top_line(5, "Login:  user '%s'", g_cfg.user);
    else
        top_line(5, "Login:  anonymous (any user)");
    top_line(6, "Clients: %d", st.clients);
    top_line(7, "--------------------------------");

    if (st.transferring) {
        char done[24], total[24], spd[24];
        format_size(st.done, done, sizeof(done));
        format_size(speed_bps, spd, sizeof(spd));
        top_line(8, "%s", st.extracting ? "Extracting" : st.upload ? "Receiving" : "Sending");
        top_line(9, " %s", st.name);
        if (st.total > 0) {
            int pct = (int)(st.done * 100 / st.total);
            if (pct > 100)
                pct = 100;
            char bar[25];
            int fill = pct * 24 / 100;
            for (int i = 0; i < 24; i++)
                bar[i] = i < fill ? '#' : '.';
            bar[24] = '\0';
            format_size(st.total, total, sizeof(total));
            top_line(10, "[%s]%3d%%", bar, pct);
            top_line(11, " %s / %s  %s/s", done, total, spd);
        } else {
            top_line(10, "");
            top_line(11, " %s  %s/s", done, spd);
        }
    } else {
        top_line(8, "Idle");
        top_line(9, "");
        top_line(10, "");
        top_line(11, "");
    }
    top_line(12, "--------------------------------");
    top_line(13, "Received %u  Sent %u  Unzipped %u", st.files_up, st.files_down,
             st.files_extracted);
    top_line(14, "");
    top_line(15, "Config: %s", g_config_path ? g_config_path : "(defaults)");
    // How much of the transfer time the SD card was busy: near 100% means the
    // card is the bottleneck, low means the WiFi is.
    if (st.transferring && sd_pct >= 0)
        top_line(16, "SD card busy: %d%% of the time", sd_pct);
    else
        top_line(16, "");
    top_line(17, "In WinSCP: protocol FTP,");
    top_line(18, "no encryption, host above.");
    top_line(19, "");
    top_line(20, "--------------------------------");
    top_line(21, "START: quit   SELECT: screens");
    top_line(22, "Keep the lid open (sleep stops");
    top_line(23, "WiFi).");
}

int main(int argc, char **argv)
{
    (void)argc;
    (void)argv;

    videoSetMode(MODE_0_2D);
    videoSetModeSub(MODE_0_2D);
    vramSetBankA(VRAM_A_MAIN_BG);
    vramSetBankC(VRAM_C_SUB_BG);
    consoleInit(&g_top, 0, BgType_Text4bpp, BgSize_T_256x256, 31, 0, true, true);
    consoleInit(&g_bottom, 0, BgType_Text4bpp, BgSize_T_256x256, 31, 0, false, true);

    irqSet(IRQ_VBLANK, vblank_handler);
    irqEnable(IRQ_VBLANK);

    consoleSelect(&g_bottom);
    printf("scpDS " APP_VERSION "\n");

    if (!fatInitDefault())
        printf("SD card init failed!\n");

    vfs_drive drives[2];
    int ndrives = 0;
    if (dir_exists("sd:/")) {
        drives[ndrives++] = (vfs_drive){ "sd", "sd:/" };
        printf("Found SD card -> /sd\n");
    }
    if (dir_exists("fat:/")) {
        drives[ndrives++] = (vfs_drive){ "fat", "fat:/" };
        printf("Found flashcard -> /fat\n");
    }
    if (ndrives == 0)
        printf("No storage found!\n");
    vfs_set_drives(drives, ndrives);

    load_config();

    // The DSi's ARM9 can run at twice the DS speed; the network stack, FTP
    // code and memory copies all run on it.
    if (isDSiMode()) {
        setCpuClock(true);
        printf("CPU: 134 MHz (DSi mode)\n");
    } else {
        printf("DS mode: WEP/open WiFi only\n");
    }

    printf("Starting WiFi...\n");
    draw_top(ASSOCSTATUS_DISCONNECTED, false, 0, -1);
    if (!Wifi_InitDefault(INIT_ONLY | WIFI_ATTEMPT_DSI_MODE)) {
        printf("WiFi init failed.\nPress START to exit.\n");
        for (;;) {
            cothread_yield_irq(IRQ_VBLANK);
            scanKeys();
            if (keysDown() & KEY_START)
                return 0;
        }
    }
    Wifi_AutoConnect();
    printf("Connecting to saved AP...\n");

    bool server_ok = false;
    bool backlight = true;
    int last_state = -1;
    u32 last_frame = 0xFFFFFFFF, last_draw = 0, last_speed_frame = 0, retry_frame = 0;
    uint64_t last_bytes = 0, last_fs_us = 0, last_us = 0;
    unsigned speed = 0;
    int sd_pct = -1;

    for (;;) {
        bool busy = server_ok ? ftp_poll() : false;

        // While a PC is connected, poll continuously instead of once per
        // frame: WinSCP sends 5-10 commands per file, and waiting up to a
        // frame for each one makes folders of small files crawl.
        ftp_status cur;
        ftp_get_status(&cur);
        bool spin = busy || cur.clients > 0;

        u32 now = g_frames;
        if (now == last_frame && spin) {
            // DSWiFi runs its network stack in a cothread: it only gets CPU
            // time when we yield, so do that between every chunk of work.
            cothread_yield();
            continue; // keep pumping data; do UI work once per frame
        }
        last_frame = now;

        int state = Wifi_AssocStatus();
        if (state != last_state) {
            if (state == ASSOCSTATUS_ASSOCIATED) {
                struct in_addr gw, mask, dns1, dns2;
                struct in_addr ip = Wifi_GetIPInfo(&gw, &mask, &dns1, &dns2);
                const uint8_t *b = (const uint8_t *)&ip.s_addr;
                snprintf(g_ip, sizeof(g_ip), "%u.%u.%u.%u", b[0], b[1], b[2], b[3]);
                ftp_log("WiFi connected: %s", g_ip);
                if (!server_ok) {
                    server_ok = ftp_start(&g_cfg);
                    if (server_ok)
                        ftp_log("FTP listening on port %d", g_cfg.port);
                    else
                        ftp_log("Can't open port %d!", g_cfg.port);
                }
            } else if (state == ASSOCSTATUS_CANNOTCONNECT) {
                ftp_log("Can't connect. Check the");
                ftp_log("WiFi settings in System");
                ftp_log("Settings. Retrying...");
                retry_frame = now + 60 * 5;
            } else if (last_state == ASSOCSTATUS_ASSOCIATED) {
                ftp_log("WiFi lost, reconnecting...");
                retry_frame = now + 60 * 2;
            }
            last_state = state;
        }
        if ((state == ASSOCSTATUS_CANNOTCONNECT || state == ASSOCSTATUS_DISCONNECTED) &&
            retry_frame != 0 && (s32)(now - retry_frame) >= 0) {
            retry_frame = 0;
            Wifi_AutoConnect();
        }

        scanKeys();
        u32 down = keysDown();
        if (down & KEY_START)
            break;
        if (down & KEY_SELECT) {
            backlight = !backlight;
            if (backlight)
                powerOn(PM_BACKLIGHT_TOP | PM_BACKLIGHT_BOTTOM);
            else
                powerOff(PM_BACKLIGHT_TOP | PM_BACKLIGHT_BOTTOM);
        }
        if (backlight == false && (down & ~KEY_SELECT)) {
            backlight = true;
            powerOn(PM_BACKLIGHT_TOP | PM_BACKLIGHT_BOTTOM);
        }

        if (now - last_speed_frame >= 60) {
            ftp_status st;
            ftp_get_status(&st);
            u32 frames = now - last_speed_frame;
            speed = (unsigned)((st.bytes_total - last_bytes) * 60 / (frames ? frames : 1));
            last_bytes = st.bytes_total;
            last_speed_frame = now;

            uint64_t us = ftp_clock_us();
            if (last_us != 0 && us > last_us) {
                sd_pct = (int)((st.fs_us - last_fs_us) * 100 / (us - last_us));
                if (sd_pct > 100)
                    sd_pct = 100;
            }
            last_us = us;
            last_fs_us = st.fs_us;
        }
        if (now - last_draw >= 6 || last_draw == 0) {
            draw_top(state, server_ok, speed, sd_pct);
            last_draw = now ? now : 1;
        }

        // Never use swiWaitForVBlank() here: it halts the CPU without letting
        // the DSWiFi cothread run, so DHCP and TCP would never progress.
        if (spin)
            cothread_yield();
        else
            cothread_yield_irq(IRQ_VBLANK);
    }

    ftp_stop();
    Wifi_DisconnectAP();
    Wifi_DisableWifi();
    return 0;
}
