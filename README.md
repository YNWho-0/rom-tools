# ROM Tools

A desktop app for managing a Nintendo DS/DSi SD card running **TWiLight Menu++**:
find popular games, download and install them, add box art and cheats, back up
and restore saves, and keep the card tidy, all from one window, in a clean flat style (or the translucent Glass style, if you prefer).

**Systems:** everything a DSi plays through TWiLight Menu++: DS, Game Boy Advance, Game Boy,
Game Boy Color, NES, SNES, Genesis/Mega Drive, Master System, Game Gear, TurboGrafx-16 and
Atari 2600/5200/7800.

Works on Windows, macOS and Linux. New to it? Read the **[guide](GUIDE.md)** (also in the app,
under **Guide**).

## Setup

**Windows, without installing Python:** download `ROM-Tools-Windows.zip` from the
[latest release](https://github.com/YNWho-0/rom-tools/releases/latest), unzip it and
double-click **ROM Tools.exe**.

**From the source code** (Windows, macOS, Linux):

1. **Install Python 3.10 or newer** from [python.org](https://www.python.org/downloads/)
   (on Windows, tick *Add python.exe to PATH* in the installer).
2. **Get ROM Tools:** download it from GitHub (*Code → Download ZIP*, then unzip it), or
   ```bash
   git clone https://github.com/YNWho-0/rom-tools.git
   ```
3. **Install what it needs,** in the ROM Tools folder:
   ```bash
   python -m pip install -r requirements.txt
   ```
   (on macOS/Linux use `python3`; on Linux you may also need your distro's `python3-tk`
   package for the folder pickers).
4. **Your SD card** needs [TWiLight Menu++](https://github.com/DS-Homebrew/TWiLightMenu)
   installed the usual way (`_nds` folder and `roms` folder at the root of the card).

## Start it

| System | How |
|---|---|
| Windows | double-click **`ROM Tools.bat`** |
| macOS | double-click **`ROM Tools.command`** (the first time: right-click → Open) |
| Linux | run `./"ROM Tools.command"` |
| any | `python rom_tools_app.py` |

Want an icon? Run `python rom_tools_app.py --shortcut` once: it adds **ROM Tools** to your
desktop (Windows, macOS) or app menu (Linux).

The app opens in its own window (Edge, Chrome, Chromium or Brave in app mode, or
[pywebview](https://pywebview.flowrl.com/) if you `pip install pywebview`; otherwise a normal
browser tab). Closing the window quits the app.

**First run:** insert your SD card. Any card with TWiLight Menu++ on it is found
automatically, whatever drive letter or volume name it gets. To use a different folder,
pick it in **Settings → ROM folder** (clear the field to go back to automatic).

## What it does

| Page | Features |
|---|---|
| **Home** | SD card status (label, FAT32, cluster size, space), TWiLight Menu++ / nds-bootstrap versions with update check, counts, recently played, quick actions |
| **Discover** | Builds a download list of top games from Vimm's Lair (monthly downloads), Wikipedia (all-time best sellers) or both, per system, with region filter and limit. Skips games you already have and keeps one entry per game. **Search lolroms**: find any game by name and queue exactly the version you want (region, revision), with sizes and betas/demos marked |
| **Downloads** | The queue: download everything pending from lolroms.com with 4 parallel connections, live speed/ETA, resume after interruptions, automatic install to the right folder, dry run, remove entries |
| **Library** | Every game on the card with box art or its banner icon, save / cheats / play-count badges, search, sort, filters, details, and "remove from card" (moved to `removed/` on the PC, never deleted) |
| **Saves** | Zipped, verified save backups (skipped when nothing changed), automatic backup before downloads and restores, restore individual saves |
| **SD Card** | Fill missing box art (GameTDB), install/replace the cheat database (`usrcheat.dat` or the zip it comes in), clean-up scan (placeholders, empty folders, orphan saves, stray archives, leftovers) with backup of anything removed, sort manually downloaded archives |
| **Files** | A file manager for the SD card, either in this PC or inside the DSi over Wi-Fi: browse folders, drag files and folders in from Windows to upload them (onto the list or onto a folder), drag items onto a folder or the path bar to move them, upload files and folders from the PC, copy to the PC, new folder, rename, delete (moved to `removed/` on the PC, or copied there first on the DSi), extract .zip (and .7z on the card) — the DSi unzips by itself |
| **Wireless** | Works with the DSi over Wi-Fi through **scpDS** (the FTP server in `scpDS/`), no card reader needed: find the DSi on your network, send queued games (and their covers) straight to it, back up and restore saves, fill missing box art, install the cheat database, send any files, and browse what's on the console |
| **Settings** | ROM folder, downloads folder, style (Flat or Glass), theme (auto/light/dark), accent color, connections, and automation toggles |
| **Guide** | How to use everything, step by step (same as [GUIDE.md](GUIDE.md)) |

### Wireless with scpDS

1. Copy `scpDS/scpDS.nds` to your SD card (for example into `roms/nds`), then on the DSi open
   **scpDS** from TWiLight Menu++. It uses the Wi-Fi connection saved in the DSi's System
   Settings (see `scpDS/README.md`). Keep the lid open.
2. In ROM Tools → **Wireless**, click **Find my DSi** (or type the IP shown on the DSi's top screen).
3. Use the actions on that page. Games are downloaded on the PC first, then sent to the DSi;
   anything that can't be sent stays queued in `vimm_queue/wifi_staging/` and goes with the next send.
   Interrupted transfers resume, and files only appear on the DSi once they're complete.

**No card reader? It switches over by itself.** When no SD card is plugged into the PC and a
DSi is set up on the Wireless page, the whole app works with the DSi instead: Home, Library
(with covers and play counts read from the DSi) and Saves show what's on the console, and
*Download*, *Back up*, *Restore*, *Fill box art*, *Install cheats* and *Sort downloads* run over
Wi-Fi. Building a list skips games already on the DSi. Clean-up, storage details and removing
games still need the card in the PC. Plug the card in and everything goes back to the card reader.

The DSi's Wi-Fi manages about 0.7 MB/s to the DSi (a 64 MB game takes around a minute and a half)
and about 0.2 MB/s back to the PC (a save backup takes under half a minute); for dozens of big
games the card reader is still faster. If you set a user/password in
`sd:/scpDS/config.txt`, enter the same ones in Wireless settings.

Only one job runs at a time; the activity panel shows progress and has a Stop button
(partial downloads are kept and resume next time).

## Command line

Everything also works without the app:

```bash
python vimm_rom_helper.py                       # interactive menu
python vimm_rom_helper.py list --systems DS --source wikipedia --max all
python vimm_rom_helper.py download --dry-run
python vimm_rom_helper.py boxart
python vimm_rom_helper.py backup
python vimm_rom_helper.py sort --downloads ~/Downloads
```

The SD card is found automatically; add `--base-dir <card>/roms` to use a specific folder.

## Files

| Path | What |
|---|---|
| `rom_tools_app.py` | the app (local server + window) |
| `vimm_rom_helper.py` | the engine and command-line tool |
| `scpds_client.py`, `wifi_tasks.py` | Wi-Fi support (talks to scpDS on the DSi) |
| `file_manager.py` | the Files page's operations (card and DSi) |
| `scpDS/` | the DSi FTP server app (`scpDS.nds` is ready to copy; source and build steps inside) |
| `ui/` | the app's interface (HTML/CSS/JS, works offline) |
| `docs/API.md` | the interface between `ui/` and the app |
| `ROM Tools.bat`, `ROM Tools.command` | launchers for Windows and macOS/Linux |
| `build_exe.py` | builds the Windows .exe |
| `GUIDE.md` | how to use the app |

Created as you use it (kept out of git, private to you):

| Path | What |
|---|---|
| `vimm_queue/` | queue, settings, download staging, `app.log` |
| `save_backups/` | save backups (`saves-<date>_<time>.zip`) |
| `sd-cleanup-backup/` | files the clean-up moved off the card |
| `removed/` | games removed from the card |

The Windows .exe keeps these in **Documents\ROM Tools** instead. To keep them somewhere else
(either way of running it), set the `ROM_TOOLS_HOME` environment variable to a folder.

## Windows .exe

Make a single `ROM Tools.exe` that runs on any Windows 10/11 PC without Python:

```bash
python -m pip install -r requirements.txt pyinstaller
python build_exe.py
```

It writes `dist/ROM Tools.exe` and `dist/ROM-Tools-Windows.zip` (the .exe, `scpDS.nds`, the
licence and a short read-me): the zip is what you give to other people. The .exe isn't
code-signed, so Windows SmartScreen asks once (*More info → Run anyway*).

## Privacy and safety

* The app listens on `127.0.0.1` only, with a new random token every launch, and rejects
  requests for any other host name.
* Nothing on the SD card is deleted outright: removed games, cleaned-up files and replaced
  cheat databases are copied to the PC first, and restores make a safety backup first.
* Downloads come from third-party sites; you are responsible for having the right to
  the games you download.

## License

[MIT](LICENSE). Parts of `scpDS/` come from other projects and keep their own licences:
minizip and zlib (zlib licence) and code from
[DSi FTP](https://github.com/nuraghex/dsi-ftp-nand-sd) (MIT); see `scpDS/README.md`.
