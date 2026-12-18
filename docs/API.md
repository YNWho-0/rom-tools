# ROM Tools app — UI ⇄ backend contract

The app is a local web UI (`ui/`) served by `rom_tools_app.py` on `http://127.0.0.1:<port>/`
and shown in an Edge `--app` window (or pywebview when installed).

* All endpoints are under `/api/` and return JSON (except images and the event stream).
* Every `/api/` request must send the header `X-Token: <token>`. The server injects the token
  into `index.html` as `<meta name="api-token" content="...">`. `EventSource` cannot send
  headers, so the event stream takes it as a query parameter: `/api/events?token=...`.
  Image URLs returned by the API already contain `?token=...`.
* Errors: HTTP 4xx/5xx with `{"error": "human readable message"}`.
* Only one *task* (long job) runs at a time. Starting another returns HTTP 409
  `{"error": "...", "task": {...running task...}}`.
* Paths are Windows paths (strings). Sizes are bytes. Times are local `"YYYY-MM-DD HH:MM"` strings.

---

## GET `/api/state`
Everything the Home page and the sidebar need. Cheap; refetch after any `state_changed` event.

```json
{
  "app": {"name": "ROM Tools", "version": "1.0.0"},
  "settings": {
    "base_dir": "F:\\roms",            // ROM folder on the SD card
    "downloads": "C:\\Users\\x\\Downloads", // for SORT
    "connections": 4,                  // 1-8 parallel connections per file
    "delete_archives": true,
    "region": "ALL",                   // "ALL" | "USA"
    "source": "both",                  // "vimm" | "wikipedia" | "both"
    "max": "30",                       // number as string, or "all"
    "systems": ["DS"],
    "theme": "auto",                   // "auto" | "light" | "dark"
    "style": "flat",                   // "flat" (default) | "glass"
    "accent": "",                      // "#RRGGBB", or "" = the style's own colour
    "auto_backup": true,               // back up saves before downloads/restores
    "boxart_after_download": true
  },
  "sd": {
    "present": true,
    "root": "F:\\",
    "label": "NDSXL",
    "fs": "FAT32",
    "cluster": 32768,
    "total": 255768657920,
    "free": 243151994880,
    "twilight":  {"installed": "v27.25.1", "latest": "v27.25.1", "update": false},
    "bootstrap": {"installed": "v2.17.0",  "latest": "v2.17.0",  "update": false},
    "cheats": {"installed": true, "name": "DeadSkullzJr's NDS(i) Cheat Database", "date": "2026-10-31", "games": 4320},
    "gba_bios": false
  },
  "counts": {
    "games": 109, "homebrew": 5, "saves": 12,
    "boxart_have": 110, "boxart_missing": 2,
    "cheats_covered": 106,
    "queue_pending": 0, "queue_installed": 101, "queue_unmatched": 2,
    "backups": 3, "last_backup": "2026-12-05 18:07",
    "library_size": 12884901888
  },
  "task": null,                        // or the running task object (see Tasks)
  "systems": [
    {"code": "DS", "name": "Nintendo DS", "folder": "nds", "wikipedia": true, "lolroms": true}
  ],
  "region_choices": ["ALL", "USA"],
  "source_choices": ["vimm", "wikipedia", "both"]
}
```
`latest` values may be `null` until an update check has run (task `check_updates`).
When `sd.present` is false, most other `sd` fields are `null` and counts are 0.

## GET `/api/library`
Games on the SD card (DS/DSi folders, including subfolders such as `Homebrew`).

```json
{
  "games": [
    {
      "id": "nds/Pokemon - Black Version 2 (USA, Europe) (NDSi Enhanced).nds", // path relative to base_dir, unique
      "file": "Pokemon - Black Version 2 (USA, Europe) (NDSi Enhanced).nds",
      "folder": "nds",                        // "nds" | "nds/Homebrew" | "dsi" ...
      "title": "Pokemon - Black Version 2",   // cleaned No-Intro title (tags removed)
      "banner_title": "Pokémon Black Version 2\nGAME FREAK inc.", // from the ROM banner, may be ""
      "code": "IREO",                         // 4-char game code, null for homebrew
      "regions": ["USA", "Europe"],
      "tags": ["NDSi Enhanced"],              // other (...) tags from the file name
      "size": 536870912,
      "homebrew": false,
      "boxart_url": "/api/boxart/IREO.png?token=...",   // null when missing
      "icon_url": "/api/icon?id=...&token=...",         // 32x32 banner icon (PNG, scale it up pixelated)
      "save": {"exists": true, "size": 524288, "modified": "2026-12-05 16:20"},  // exists:false when none
      "cheats": true,
      "played": 11,                           // TWiLight "times played", 0 if never
      "recent_rank": 1                        // 1 = most recently played, null if not in the list
    }
  ]
}
```

## GET `/api/boxart/<file name>` → `image/png`
## GET `/api/icon?id=<library id>` → `image/png` (32×32)

## GET `/api/queue`
```json
{
  "updated": "2026-12-05 17:23",
  "entries": [
    {
      "id": "wiki:DS:pokemonblackversion2",
      "system": "DS",
      "title": "Pokemon - Black Version 2",
      "status": "pending",          // "pending" | "sorted" (installed) | "duplicate" | "no-match"
      "list_source": "wikipedia",   // "vimm" | "wikipedia" | null (older entries)
      "rank": 12,                   // position in that source's ranking, may be null
      "regions": ["USA", "Europe"],
      "url": "https://...",         // download page / file
      "info_url": "https://en.wikipedia.org/wiki/...", // may be null
      "list_title": "Pokémon Black 2 and White 2"      // title as the list shows it, may be null
    }
  ]
}
```

## POST `/api/queue/remove`  body `{"ids": ["..."]}` → `{"removed": 2}`

## GET `/api/lolroms/search?system=DS&q=mario+kart`
Searches the system's lolroms folder (read once, then kept for 6 hours). Every word must be
in the file name; the exact title comes first, then normal releases before betas/demos.
```json
{"system": "DS", "query": "mario kart", "more": false,
 "results": [{"file": "Mario Kart DS (USA, Australia) (En,Fr,De,Es,It).7z", "url": "https://lolroms.com/...",
              "title": "Mario Kart DS", "system": "DS", "regions": ["USA", "Australia"],
              "tags": ["En,Fr,De,Es,It"], "size": "13.1 MB", "unusual": false,
              "have": true, "queued": false, "installed": false}]}
```
At most 200 results (`more` is true when there were more). `have`: a game with that title is
on the card (or the DSi when it stands in). 400 for fewer than 2 letters or a system lolroms
doesn't have; 502 when lolroms can't be read.

## POST `/api/queue/add`  body `{"items": [{"system": "DS", "file": "...", "url": "https://lolroms.com/..."}]}`
→ `{"added": 1, "already": 0}`. Queues exactly those files (`list_source: "search"`); they
download even if another version of the game is on the card, survive rebuilding the list,
and win over chart entries for the same title. 409 while a list, download or Wi-Fi send runs.

## GET `/api/backups`
```json
{"folder": "D:\\Projects\\rom-tools\\save_backups",
 "backups": [{"name": "saves-2026-12-05_180757.zip", "created": "2026-12-05 18:07", "size": 41234, "files": 18}]}
```
Newest first.

## GET `/api/backups/<name>`
```json
{"name": "...", "created": "...",
 "files": [{"path": "roms/nds/saves/Tetris DS (USA, Australia).sav", "size": 8192,
            "on_card": true, "same_as_card": false}]}
```

## GET `/api/settings` → `{"settings": {...}}`  •  POST `/api/settings` body = partial settings → `{"settings": {...}}`

## POST `/api/pick`  body `{"kind": "folder" | "file", "title": "...", "filetypes": [["Cheat database", "*.dat *.zip"]]}`
Opens a native file dialog (tkinter). → `{"path": "F:\\roms"}` or `{"path": null}` if cancelled.

## POST `/api/open`  body `{"path": "..."}` → opens a folder/file in Explorer. `{"ok": true}`

---

## Tasks (long-running jobs)

### POST `/api/tasks/<name>` body = params → `{"task": {...}}` (HTTP 202) or 409 when busy
### POST `/api/tasks/cancel` → `{"ok": true}`
### GET  `/api/tasks/current` → `{"task": null | {...}}`

Task object:
```json
{"id": "t7", "name": "download", "label": "Downloading 27 games", "started": "18:20:04",
 "status": "running",                       // "running" | "done" | "error" | "cancelled"
 "progress": {"done": 3, "total": 27}}      // overall item progress, may be null
```

| name | params | what it does | `summary` in `task_end` |
|---|---|---|---|
| `list` | `{"systems": ["DS"], "source": "both", "region": "ALL", "max": "30"}` | builds the queue | `{"queued": 12, "duplicate": 51, "have": 0, "region": 0, "unmatched": 2, "errors": 0}` |
| `download` | `{"systems": ["DS"] \| null, "max": 0, "dry_run": false}` | downloads pending queue entries and installs them | `{"installed": 27, "owned": 0, "missing": 0, "failed": 0, "matched": 27}` |
| `boxart` | `{}` | fills missing covers | `{"added": 3, "had": 106, "missing": 0, "skipped": 3}` |
| `backup` | `{"force": false}` | zips saves to the PC | `{"file": "saves-....zip", "skipped_unchanged": false, "files": 18}` |
| `restore` | `{"backup": "saves-....zip", "files": ["roms/nds/saves/X.sav"]}` | backs up current saves first, then copies the chosen files back to the card | `{"restored": 1, "safety_backup": "saves-....zip"}` |
| `sort` | `{"downloads": "C:\\...", "dry_run": false}` | extracts archives the user downloaded by hand | `{"sorted": 2, "skipped": 1, "failed": 0}` |
| `cheats_install` | `{"path": "D:\\Downloads\\Cheat Databases.zip"}` | validates and installs usrcheat.dat | `{"name": "...", "date": "2026-10-31", "games": 4320, "covered": 106}` |
| `check_updates` | `{}` | asks GitHub for the latest TWiLight / nds-bootstrap versions | `{"twilight": "v27.25.1", "bootstrap": "v2.17.0"}` |
| `tidy_scan` | `{}` | looks for clutter (placeholders, empty folders, orphan saves, stray archives, leftover .part files) | `{"findings": [Finding, ...]}` |
| `tidy_apply` | `{"ids": ["f1", "f3"]}` | moves the chosen findings into a dated backup folder on the PC | `{"moved": 2, "folder": "D:\\...\\sd-cleanup-backup\\2026-12-05"}` |
| `delete_games` | `{"ids": ["nds/X.nds"], "keep_saves": true}` | moves games off the card into `removed\<date>\` on the PC (not permanent) | `{"moved": 1, "folder": "..."}` |

Finding:
```json
{"id": "f1", "kind": "placeholder" | "empty_folder" | "orphan_save" | "stray_archive" | "partial_download",
 "path": "roms/gba/Place GBA ROMs here", "detail": "TWiLight placeholder file", "size": 0, "recommended": true}
```

---

## GET `/api/events?token=...` — Server-Sent Events
Each message is `event: <type>` + `data: <json>`.

| event | data |
|---|---|
| `hello` | `{"task": null \| Task}` (sent on connect) |
| `task_start` | Task |
| `task_end` | `{"task": Task, "summary": {...}, "error": "message" \| null}` |
| `log` | `{"line": "text", "level": "info" \| "ok" \| "warn" \| "error"}` |
| `progress` | `{"label": "Pokemon - Black Version 2 (USA, Europe).7z", "done": 1048576, "total": 24300000, "speed": 6200000, "eta": 3, "connections": 4}` (bytes; speed in bytes/s; eta seconds or null) — for the file currently downloading |
| `item` | `{"kind": "download" \| "list" \| "boxart" \| "sort", "key": "<queue id or file>", "title": "...", "system": "DS", "state": "...", "detail": "..."}` |
| `task_progress` | `{"done": 3, "total": 27}` overall |
| `state_changed` | `{"what": ["library", "queue", "backups", "state"]}` — refetch those |

`item.state` values:
* download: `matching` → `downloading` → `installing` → `done`; or `owned`, `missing`, `failed`, `skipped`
* list: `queued`, `duplicate`, `owned`, `region`, `unmatched`
* boxart: `added`, `missing`, `skipped`
* sort: `sorted`, `skipped`, `failed`

A `: ping` comment is sent every 15 s to keep the connection alive.

---

## Files (file manager)

Paths are relative to the SD card root, written with `/` (`""` is the root). `src` is
`"card"` (the SD card in this PC) or `"dsi"` (the DSi over Wi-Fi).

* `GET /api/files?src=card&path=roms/nds` → `{"src", "path", "root", "entries": [{"name", "type": "dir"|"file", "size" (null for folders), "modified": "YYYY-MM-DD HH:MM"}]}`, folders first. 400 for a bad or missing path, 409 while a Wi-Fi job is using the DSi, 502 if the DSi can't be reached.
* `POST /api/files/stage?batch=<8-40 a-z0-9>&path=<relative path>` with the raw file as the body: keeps one file dragged onto the page in `vimm_queue/dropped/<batch>/` (the browser can't tell the server where dropped files are). Then start `files_upload` with that `batch`.
* Tasks (`POST /api/tasks/<name>`):

| Task | Body | Summary |
|---|---|---|
| `files_mkdir` | `{"src", "path", "name"}` | `{"path"}` |
| `files_rename` | `{"src", "path", "name"}` | `{"path", "name"}` |
| `files_delete` | `{"src", "paths": [...], "keep_copy": true}` | `{"deleted", "folder", "kept"}` (card: always moved to `removed/<date>/files-card`) |
| `files_upload` | `{"src", "dest", "paths": [PC files or folders]}` | `{"sent", "bytes"}` |
| `files_download` | `{"src", "paths": [...], "to": PC folder}` | `{"copied", "bytes", "folder"}` |
| `files_move` | `{"src", "paths": [...], "dest"}` | `{"moved", "dest"}` (a folder can't go inside itself) |
| `files_upload` with `"batch"` | `{"src", "dest", "batch"}` | uploads the files dropped with `/api/files/stage`, then deletes them |
| `files_extract` | `{"src", "path", "into_folder": bool}` | `{"extracted", "skipped"}` (DSi: .zip only, unzipped by scpDS) |

## Wireless (scpDS) — added in 1.1

scpDS is the FTP server app for the DSi in `scpDS/`. While it runs on
the console, ROM Tools can work on the DSi's SD card over Wi-Fi instead of a card reader.
The DSi's SD card is the FTP folder `/sd` (a flashcard would be `/fat`). Wi-Fi is slow
(~0.7 MB/s to the DSi, ~0.2 MB/s back), so the UI should set expectations (e.g. "a 64 MB game takes ~1.5 min").

### Automatic fallback (no card in the PC)
`GET /api/state` has `"target": "card" | "wifi" | "none"`: `wifi` when the ROM folder isn't
there but `wifi_host` is set. Then:
* `POST /api/tasks/{download,backup,restore,boxart,cheats_install,sort}` run
  `wifi_send`, `wifi_backup`, `wifi_restore`, `wifi_boxart`, `wifi_cheats`, `wifi_sort` instead
  (the returned `task.name` is the one that runs). `download` with `dry_run` stays `download`
  and matches against the games already on the DSi.
* `list` skips games already on the DSi (read over Wi-Fi, or the last scan if it's offline).
* `GET /api/library` returns the last Wi-Fi scan in the Library shape, plus `"remote": true`
  and `"path"` (FTP path); `source` is `"wifi"`. Covers are copies served by `/api/boxart/…`.
* `counts` (games, homebrew, saves = games with a save, box art, library size) come from that scan.
* Backup details have `on_card: null` (nothing to compare with).
* `wifi_scan` also copies the DSi's covers and TWiLight play history; `wifi_send`, `wifi_sort` and
  `wifi_boxart` rescan when they changed something.

### New settings (flat keys in `settings`)
`wifi_host` (string, "" = not set), `wifi_port` (int, default 21), `wifi_user` (string, "" = anonymous),
`wifi_pass` (string), `wifi_root` ("/sd" | "/fat", default "/sd").

### `GET /api/state` gains
```json
"wifi": {
  "configured": true,                 // wifi_host is set
  "host": "192.168.1.23", "port": 21,
  "online": true,                     // result of the last wifi_check/scan/discover; null = never checked
  "checked": "2026-12-05 19:40",      // when that was, or null
  "staged": 2, "staged_size": 134217728, // files downloaded but not yet sent to the DSi (a retry sends them)
  "last_scan": "2026-12-05 19:41"     // when /api/wifi/library was last refreshed, or null
}
```

### `GET /api/wifi/library`
The DSi's games from the last `wifi_scan` (no live network call).
```json
{"scanned": "2026-12-05 19:41" | null, "host": "192.168.1.23",
 "games": [{"path": "/sd/roms/nds/Tetris DS (USA, Australia).nds", "file": "Tetris DS (USA, Australia).nds",
            "folder": "nds", "title": "Tetris DS", "size": 33554432, "homebrew": false,
            "save": true, "boxart": true}]}
```

### `POST /api/pick` gains `"multiple": true` (only with `kind: "file"`) → `{"paths": ["C:\...", ...]}` (empty list if cancelled).

### New tasks
| name | params | what it does | `summary` |
|---|---|---|---|
| `wifi_discover` | `{}` | scans the local network for scpDS (FTP greeting "scpDS"); if exactly one is found it is saved as `wifi_host` | `{"found": [{"host": "192.168.1.23", "port": 21}]}` |
| `wifi_check` | `{}` | connects and logs in | `{"online": true, "latency_ms": 42}` |
| `wifi_scan` | `{}` | lists the DSi's games, saves and covers (fills `/api/wifi/library`) | `{"games": 112, "saves": 12, "missing_boxart": 1}` |
| `wifi_send` | `{"systems": null, "max": 0}` | downloads pending queue entries on the PC, then sends the games (and their covers) to the DSi; anything that fails to send stays staged for the next run | `{"sent": 3, "bytes": 201326592, "owned": 0, "missing": 0, "failed": 0, "staged_left": 0}` |
| `wifi_upload` | `{"paths": ["C:\...\x.nds"], "dest": "/sd/roms/nds"}` | sends any files from the PC | `{"sent": 2, "bytes": 1048576}` |
| `wifi_backup` | `{"force": false}` | copies the DSi's saves to the PC and zips them like `backup` (same backups list) | same as `backup` |
| `wifi_restore` | `{"backup": "saves-....zip", "files": ["roms/nds/saves/X.sav"]}` | safety backup over Wi-Fi first, then sends the chosen files to the DSi | `{"restored": 1, "safety_backup": "saves-....zip"}` |
| `wifi_boxart` | `{}` | adds missing covers on the DSi (reads each game's code over Wi-Fi) | `{"added": 2, "had": 108, "missing": 0, "skipped": 3}` |
| `wifi_cheats` | `{"path": "D:\Downloads\Cheat Databases.zip"}` | validates and sends usrcheat.dat to the DSi (~44 MB, about a minute) | `{"name": "...", "date": "2026-10-31", "games": 4320}` |

Wi-Fi transfers emit the usual `progress` events (with `"direction": "up" | "down"`) and
`item` events with `kind: "wifi"` and states `sending` → `sent`, or `failed`, `skipped`.
Errors when the DSi isn't reachable come back as a task error such as
"Can't reach scpDS at 192.168.1.23:21. Is scpDS open on the DSi and on the same Wi-Fi?".
