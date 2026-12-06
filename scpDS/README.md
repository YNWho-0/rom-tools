# scpDS

A WiFi file manager for the Nintendo DSi (and DS). It runs an **FTP server** on
the console, so you can browse, upload, download, rename and delete files on the
SD card from your PC with **WinSCP** (or FileZilla, Windows Explorer, etc.),
without taking the SD card out.

Why FTP and not SCP/SFTP? SCP and SFTP run over SSH, which needs heavy
encryption the DSi's 133 MHz CPU would struggle with. WinSCP supports plain FTP
just as well and gives you the same two-pane interface.

## Install

1. Build `scpDS.nds` (see below) or use the one in this folder.
2. Copy `scpDS.nds` anywhere on your SD card, e.g. `sd:/_nds/scpDS.nds`.
3. Optional: copy the `sdcard/scpDS` folder to the SD card root to set a
   password or change the port (`sd:/scpDS/config.txt`).
4. Launch it from **TWiLight Menu++** (or Unlaunch / hiyaCFW).

### WiFi setup

scpDS connects to the access points saved in the console's own settings:

- **DSi mode** (normal when launched from TWiLight Menu++ on the SD card):
  supports **WPA/WPA2** networks. In *System Settings → Internet → Connection
  Settings*, set your network up under **Advanced Setup (connections 4–6)**.
  Connections 1–3 only support open/WEP networks.
- **DS mode** (e.g. booted from a flashcard): only open/WEP networks.

## Connect with WinSCP

1. Start scpDS. The top screen shows `Server: ftp://<IP address>`.
2. In WinSCP click **New Session** and set:
   - **File protocol:** FTP
   - **Encryption:** No encryption
   - **Host name:** the IP address on the top screen
   - **Port:** 21 (or what you set in `config.txt`)
   - **User name / password:** anything (or what you set in `config.txt`)
3. Click **Save** so you can reconnect in one click next time, then **Login**.

The DSi's storage shows up as folders:

| Folder | What it is                       |
|--------|----------------------------------|
| `/sd`  | DSi internal SD card             |
| `/fat` | Flashcard SD card (if inserted)  |

Drag files between panes as usual. Uploads keep the file's modification time,
interrupted transfers can be resumed, and WinSCP's background transfers work
(up to 4 connections at once).

## Installing zips (extract on the DSi)

Uploading one `.zip` and unpacking it on the console is much faster than
uploading hundreds of small files, since every file costs several FTP round
trips. scpDS adds two FTP commands for this:

| Command | Extracts to |
|---------|-------------|
| `SITE UNZIP <file.zip>` | the folder the zip is in ("extract here") |
| `SITE UNZIPDIR <file.zip>` | a new folder named after the zip |

Existing files are overwritten. Entries that would land outside the target
folder (`../`, absolute paths) and macOS junk (`__MACOSX`, `.DS_Store`) are
skipped. If extraction fails or you cancel, the half-written file is deleted.
Password-protected zips aren't supported.

### Add them to WinSCP's right-click menu (once)

1. **Options → Preferences → Commands → Add… → Add Custom Command**.
2. Description: `Extract here (scpDS)`
   Custom command: `SITE UNZIP "!/!"`
   Select **Remote command** and tick **Show results in terminal**.
   Leave *Apply to directories* and *Execute recursively* unticked. **OK**.
3. Add a second one: `Extract to folder (scpDS)` with `SITE UNZIPDIR "!/!"`
   and the same options.

Now upload a zip, right-click it, and choose **Custom Commands → Extract here
(scpDS)**. A window lists each file as it's extracted. You can also type the
command in WinSCP's console (**Commands → Open Terminal**), or in FileZilla
(**Server → Enter custom command**).

A typical homebrew zip is laid out for the SD card root (`_nds/…`,
`roms/…`), so upload it to `/sd` and use *Extract here*. Then delete the zip.

## Controls

| Button | Action |
|--------|--------|
| START  | Quit |
| SELECT | Turn the screens off to save battery (any button turns them back on) |

**Keep the lid open.** Closing it puts the console to sleep and drops WiFi.

## Notes

- Plain FTP is unencrypted. On your home network that's fine, but with no
  password set, anyone on the same WiFi can read and write your SD card while
  scpDS is running. Set `user=` and `pass=` in `config.txt` if that matters.
- Speed: the DSi's WiFi is slow. DSi FTP, which uses the same WiFi library
  patch, measured about 700-800 KB/s uploading and 600 KB/s downloading, so a
  512 MB file takes around 11 minutes; for big batches a card reader is still
  faster. The top screen shows the speed and how much of the time the SD card
  is busy (near 100% = the card is the bottleneck, low = the WiFi is).
- File times come from the console's clock. If WinSCP shows times shifted by
  a few hours, set the time zone offset in WinSCP's session settings
  (*Advanced → Environment → Time zone offset*).

## Building

Needs Docker, nothing else to install:

```powershell
.\build.ps1
```

The first build creates the `scpds-builder` image (official BlocksDS image +
zlib, `docker/Dockerfile`). It also downloads the BlocksDS 1.25.0 source inside the container
and builds a patched DSWiFi into `dswifi-patched/` (`tools/build_dswifi.sh`);
later builds reuse it. `.\build.ps1 stock` builds with the unmodified library.

With a local [BlocksDS](https://blocksds.skylyrac.net/) 1.25.0 install:
`bash tools/build_dswifi.sh && make`.

## Credits

Zip extraction uses [zlib](https://zlib.net/) and minizip by Gilles Vollant
(zlib licence, `source/minizip/`, taken from the Kekatsu port to BlocksDS).

The speed and stability fixes come from
[DSi FTP](https://github.com/nuraghex/dsi-ftp-nand-sd) (MIT licence,
Copyright (c) 2026 DSi FTP contributors), which measured them on hardware:

- `patches/dswifi-1.25.0-dsiftp.patch`: TCP receive window from 4 to 16
  segments and bigger receive buffers (uploads about 460 → 700-800 KB/s), plus
  two small DSWiFi bug fixes.
- `source/sdlock.c`: blocks WiFi transmits while the SD card is busy, which
  otherwise can freeze the console (both run on the ARM7).
- Download pacing in `source/ftp.c`: sending faster than about one network
  send buffer per frame freezes the console.

### Testing without a DSi

The FTP code is platform-independent. `host/host_main.c` runs the same server on
Linux. `host/ftptest.py` tests the protocol and `host/unziptest.py` tests zip
extraction, both with Python's `ftplib`. `SCPDS_POLL_DELAY_US` slows the
server down so the tests can cancel operations midway (a PC is much faster
than a DSi):

```powershell
docker run -d --name scpds-test -e SCPDS_POLL_DELAY_US=1000 -p 2121:2121 -p 50000-50009:50000-50009 -v "${PWD}:/work" -w /work ubuntu:24.04 bash -c "apt-get update -qq && apt-get install -y -qq gcc zlib1g-dev >/dev/null; gcc -O1 -g -DUSE_FILE32API -fsanitize=address,undefined -o /tmp/host_ftp host/host_main.c source/ftp.c source/vfs.c source/sdlock.c source/fsio.c source/unzip_job.c source/minizip/unzip.c source/minizip/ioapi.c -lz && mkdir -p /tmp/root && exec /tmp/host_ftp /tmp/root 2121 127.0.0.1 50000 50009"
```

```powershell
python host/ftptest.py
```

```powershell
python host/unziptest.py
```

`unziptest.py` also works against a real DSi: `python host/unziptest.py <DSi IP> 21`.

## Source layout

| File | Purpose |
|------|---------|
| `source/main.c` | DS app: WiFi connection, screens, buttons, config file |
| `source/ftp.c`  | Non-blocking FTP server (RFC 959 + MLSD/MLST/SIZE/MDTM/MFMT/REST/EPSV) |
| `source/vfs.c`  | Maps `/sd`, `/fat` to the real `sd:/`, `fat:/` devices |
| `source/sdlock.c` | Keeps WiFi from transmitting during SD card access |
| `source/unzip_job.c` | Step-by-step zip extraction for `SITE UNZIP` |
| `source/fsio.c` | File reads/writes that measure SD card busy time |
| `docker/Dockerfile` | Builder image: BlocksDS + zlib |
| `patches/`, `tools/build_dswifi.sh` | Patched DSWiFi build |
| `host/`         | Desktop test harness and protocol tests |
