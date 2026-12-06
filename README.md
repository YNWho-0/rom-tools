# ROM Tools

A desktop app for managing a Nintendo DS/DSi SD card running **TWiLight Menu++**:
find popular games, download and install them, add box art and cheats, back up
and restore saves, and keep the card tidy, all from one glass-style window.

## Start it

Double-click **`ROM Tools.bat`**, or run:

```powershell
python rom_tools_app.py
```

The app opens in its own window (Microsoft Edge in app mode; it uses
[pywebview](https://pywebview.flowrl.com/) instead if you `pip install pywebview`).
Closing the window quits the app.

Requirements: Python 3.10+ with `requests beautifulsoup4 py7zr pillow`
(`pip install requests beautifulsoup4 py7zr pillow`).

## What it does

| Page | Features |
|---|---|
| **Home** | SD card status (label, FAT32, cluster size, space), TWiLight Menu++ / nds-bootstrap versions with update check, counts, recently played, quick actions |
| **Discover** | Builds a download list of top games from Vimm's Lair (monthly downloads), Wikipedia (all-time best sellers) or both, per system, with region filter and limit. Skips games you already have and keeps one entry per game |
| **Downloads** | The queue: download everything pending from lolroms.com with 4 parallel connections, live speed/ETA, resume after interruptions, automatic install to the right folder, dry run, remove entries |
| **Library** | Every game on the card with box art or its banner icon, save / cheats / play-count badges, search, sort, filters, details, and "remove from card" (moved to `removed\` on the PC, never deleted) |
| **Saves** | Zipped, verified save backups (skipped when nothing changed), automatic backup before downloads and restores, restore individual saves |
| **SD Card** | Fill missing box art (GameTDB), install/replace the cheat database (`usrcheat.dat` or the zip it comes in), clean-up scan (placeholders, empty folders, orphan saves, stray archives, leftovers) with backup of anything removed, sort manually downloaded archives |
| **Wireless** | Works with the DSi over Wi-Fi through **scpDS** (the FTP server in `scpDS\`), no card reader needed: find the DSi on your network, send queued games (and their covers) straight to it, back up and restore saves, fill missing box art, install the cheat database, send any files, and browse what's on the console |
| **Settings** | ROM folder, downloads folder, theme (auto/light/dark), accent color, connections, and automation toggles |

### Wireless with scpDS

1. On the DSi, open **scpDS** from TWiLight Menu++ (it's in `roms\nds\Homebrew`). Keep the lid open.
2. In ROM Tools → **Wireless**, click **Find my DSi** (or type the IP shown on the DSi's top screen).
3. Use the actions on that page. Games are downloaded on the PC first, then sent to the DSi;
   anything that can't be sent stays queued in `vimm_queue\wifi_staging\` and goes with the next send.
   Interrupted transfers resume, and files only appear on the DSi once they're complete.

The DSi's Wi-Fi manages about 0.7 MB/s to the DSi (a 64 MB game takes around a minute and a half)
and about 0.2 MB/s back to the PC (a save backup takes under half a minute); for dozens of big
games the card reader is still faster. If you set a user/password in
`sd:/scpDS/config.txt`, enter the same ones in Wireless settings.

Only one job runs at a time; the activity panel shows progress and has a Stop button
(partial downloads are kept and resume next time).

## Command line

Everything also works without the app:

```powershell
python vimm_rom_helper.py                       # interactive menu
python vimm_rom_helper.py list --systems DS --source wikipedia --max all
python vimm_rom_helper.py download --dry-run
python vimm_rom_helper.py boxart
python vimm_rom_helper.py backup
python vimm_rom_helper.py sort --downloads "%USERPROFILE%\Downloads"
```

## Files

| Path | What |
|---|---|
| `rom_tools_app.py` | the app (local server + window) |
| `vimm_rom_helper.py` | the engine and command-line tool |
| `scpds_client.py`, `wifi_tasks.py` | Wi-Fi support (talks to scpDS on the DSi) |
| `scpDS\` | the DSi FTP server app itself |
| `ui\` | the app's interface (HTML/CSS/JS, works offline) |
| `docs\API.md` | the interface between `ui\` and the app |
| `vimm_queue\` | queue, settings, download staging, `app.log` |
| `save_backups\` | save backups (`saves-<date>_<time>.zip`) |
| `sd-cleanup-backup\` | files the clean-up moved off the card |
| `removed\` | games removed from the card |

## Privacy and safety

* The app listens on `127.0.0.1` only, with a new random token every launch, and rejects
  requests for any other host name.
* Nothing on the SD card is deleted outright: removed games, cleaned-up files and replaced
  cheat databases are copied to the PC first, and restores make a safety backup first.
* Downloads come from third-party sites; you are responsible for having the right to
  the games you download.
