# How to use ROM Tools

The same guide is in the app: click **Guide** at the bottom of the sidebar.

## 1. Before you start

ROM Tools looks after a Nintendo DS or DSi SD card that runs
[TWiLight Menu++](https://github.com/DS-Homebrew/TWiLightMenu). It handles the systems a DSi can
play: DS, Game Boy Advance, Game Boy (Color), NES, SNES, Genesis, Master System, Game Gear,
TurboGrafx-16 and Atari 2600/5200/7800.

1. **Start it.** Download `ROM-Tools-Windows.zip` from the
   [latest release](https://github.com/YNWho-0/rom-tools/releases/latest), unzip it and
   double-click **ROM Tools.exe**. The
   first time, Windows may say *"Windows protected your PC"* because the app isn't signed:
   click **More info**, then **Run anyway**. (Running from the source code instead? See the
   [README](README.md#setup).)
2. **Put your SD card in the PC.** ROM Tools finds any card with TWiLight Menu++ on it by
   itself; the Home page shows it.
3. Card not found? Pick its folder in **Settings → ROM folder**.
4. No card reader? Use the DSi over Wi-Fi instead: see [Wireless](#9-wireless-no-card-reader-needed).

ROM Tools keeps its own files (download queue, settings, save backups, anything removed from
the card) on the PC, so nothing is lost by accident: in **Documents\ROM Tools** for the .exe,
or in the ROM Tools folder when run from source.

## 2. Get games: build a list

Let ROM Tools pick popular games for you.

1. Open **Discover** and choose one or more systems (DS, GBA…).
2. Choose a source: **Wikipedia** (all-time best sellers), **Vimm** (most downloaded this
   month) or both, plus a region and how many games.
3. Click **Build list**. Games you already have are skipped; the rest go to the download queue.

## 3. Get games: search by name

Know exactly what you want? Search for it.

1. On **Discover**, in **Search lolroms**, pick the system and type part of the name (for
   example *mario kart*), then press Enter. The first search for a system takes a few seconds
   while it reads that system's list; after that searches are instant.
2. Every version is listed with its region, revision and size. Normal releases come first;
   betas, demos and pirate copies are marked.
3. Click **Add** on the one you want, or tick several and click **Add to queue**.
   *Have it* means the game is already on your card.

The version you pick is the one that's downloaded, even if you already have another version
of the game.

## 4. Download

Everything you queued waits on the **Downloads** page.

1. Click **Download all pending**.
2. Each game is downloaded, unpacked and put in the right folder on the card (for example
   `roms/nds`). Your saves are backed up first (over Wi-Fi, at most once a day).
3. You can stop at any time; the next run carries on where it left off. To drop games from
   the queue, tick them and remove them. **Dry run** shows what would be downloaded without
   downloading anything.

## 5. Your games

* **Library** shows every game on the card with its box art, save, cheats and how often you
  played it.
* Click a game for details. Removing a game moves it to a folder on the PC; it's never deleted.

## 6. Saves

* On **Saves**, click **Back up now**. A backup is only made when something changed.
* To go back, open a backup, tick the saves you want and click **Restore selected…**.
  A safety backup is made first.

## 7. SD card care

* **Box art** fills in missing covers for your games.
* **Cheats** installs the cheat database (`usrcheat.dat`, or the zip it comes in).
* **Clean-up** finds leftovers, empty folders and stray files. Anything removed is backed up
  on the PC first.

## 8. Files

A file manager for the card, or for the DSi over Wi-Fi.

* Browse folders, make new ones, rename, delete (deleted items are kept on the PC) and unzip
  archives.
* Drag files or folders from Windows onto the list to copy them in, or onto a folder to put
  them there. Drag items onto a folder or the path bar to move them.
* Use **Copy to this PC** to get files off the card.

## 9. Wireless: no card reader needed

Send games and manage saves on the DSi over your home Wi-Fi.

1. Copy `scpDS.nds` (it comes with ROM Tools) to your SD card once, for example into
   `roms/nds`.
2. On the DSi, open **scpDS** from TWiLight Menu++ and keep the lid open. It uses the Wi-Fi
   connection saved in the DSi's System Settings.
3. On **Wireless**, click **Find my DSi** (or type the IP shown on the DSi's top screen).
4. With no card in the PC, the whole app switches to the DSi by itself: downloads, saves, box
   art and cheats go over Wi-Fi. It's slower than a card reader (about a minute and a half for
   a 64 MB game).

## 10. Make it yours

**Settings** has the style (Flat or Glass), light/dark theme, accent colour, download speed
and the automatic steps (backups, box art, deleting archives after install).

## If something goes wrong

* **"Not found on lolroms"**: the exact title isn't there. Search for it by name and pick a
  version yourself.
* **DSi not found**: the PC and the DSi must be on the same Wi-Fi, scpDS must be open and the
  lid open. Try typing the IP.
* **Windows warns about the app** the first time: click *More info*, then *Run anyway*.
* Open the **Activity log** at the bottom of the window to see what happened; its copy button
  helps when asking for help. Everything is also saved in `activity.log`, in the `vimm_queue`
  folder of ROM Tools' data (`Documents\ROM Tools` for the .exe), so errors are still there
  after a restart.

Only download games you have the right to.
