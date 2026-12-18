"""
Wireless (scpDS) jobs for ROM Tools: the same things the app does with a card
reader, done over Wi-Fi to a DSi running scpDS.

Layout on the DSi mirrors the card: <root>/roms/nds, <root>/_nds/TWiLightMenu/...
where <root> is /sd (DSi SD card) or /fat (flashcard).
"""

import ftplib
import os
import posixpath
import shutil
import tempfile
import zipfile

import scpds_client as scp
import vimm_rom_helper as core

STAGING_DIR = os.path.join(core.QUEUE_DIR, "wifi_staging")   # mirror of the SD root, waiting to be sent
MIRROR_DIR = os.path.join(core.QUEUE_DIR, "wifi_mirror")     # temporary copy of the DSi's saves
COVER_DIR = os.path.join(core.QUEUE_DIR, "wifi_covers")      # copies of the DSi's covers, for the Library
RETRYABLE = (OSError, EOFError, ftplib.error_temp, ftplib.error_reply)
LOCAL_ERRORS = (FileNotFoundError, PermissionError, IsADirectoryError, NotADirectoryError)  # this PC, not Wi-Fi


class Session:
    """A scpDS connection that reconnects (and so resumes) after Wi-Fi hiccups."""

    def __init__(self, settings, attempts=4):
        self.s = settings
        self.attempts = attempts
        self.client = None

    @property
    def root(self):
        return self.s.get("wifi_root") or "/sd"

    def open(self):
        self.close()
        self.client = scp.ScpDS(self.s.get("wifi_host"), self.s.get("wifi_port") or 21,
                                self.s.get("wifi_user") or "", self.s.get("wifi_pass") or "").connect()
        return self.client

    def close(self):
        if self.client:
            self.client.close()
            self.client = None

    def run(self, fn):
        last = None
        for attempt in range(1, self.attempts + 1):
            core.check_cancel()
            try:
                if self.client is None:
                    self.open()
                return fn(self.client)
            except (core.Cancelled, scp.ScpDSError):
                raise
            except ftplib.error_perm as exc:
                raise scp.ScpDSError(f"The DSi refused that ({exc}). Is the SD card full or read-only?")
            except LOCAL_ERRORS:
                raise
            except RETRYABLE as exc:
                last = exc
                print(f"   ⚠️  Wi-Fi hiccup ({exc}); reconnecting ({attempt}/{self.attempts})...")
                self.close()
                core.nap(2 * attempt)
        raise scp.ScpDSError(f"Lost the connection to the DSi and couldn't get it back ({last}).")

    def __enter__(self):
        self.run(lambda c: None)  # connect now so errors surface early
        return self

    def __exit__(self, *exc):
        self.close()


def remote_path(root, rel):
    return posixpath.join(root, rel.replace("\\", "/").lstrip("/"))


def staged_files():
    out = []
    if os.path.isdir(STAGING_DIR):
        for dirpath, _d, files in os.walk(STAGING_DIR):
            for name in files:
                if not name.endswith((".part", ".tmp")):
                    out.append(os.path.join(dirpath, name))
    # games before covers
    return sorted(out, key=lambda p: (0 if os.sep + "roms" + os.sep in p else 1, p))


def staged_summary():
    files = staged_files()
    return len(files), sum(os.path.getsize(f) for f in files)


def prune_empty(top):
    for dirpath, _dirs, _files in os.walk(top, topdown=False):
        if dirpath != top and not os.listdir(dirpath):
            os.rmdir(dirpath)


def drop_staged(path):
    """Deletes a staged file that reached the DSi. If Windows keeps it locked (antivirus),
    it's left for the next send, which sees it's already there; never fails the send."""
    try:
        core.retry_locked(os.remove, path)
    except OSError as exc:
        print(f"   ⚠️  Sent, but couldn't delete the PC's copy yet ({exc}); it's cleaned up next time.")


def send_staged(session):
    """Sends everything waiting in the staging folder. Returns (sent, bytes, failed)."""
    files = staged_files()
    sent = total = failed = 0
    for index, path in enumerate(files):
        core.check_cancel()
        core.emit("task_progress", done=index, total=len(files))
        rel = os.path.relpath(path, STAGING_DIR).replace("\\", "/")
        dest = remote_path(session.root, rel)
        name = os.path.basename(path)
        is_cover = "/boxart/" in rel
        core.emit("item", kind="wifi", key=rel, title=name, system="DS", state="sending", detail=dest)
        try:
            if is_cover and session.run(lambda c: c.exists(dest)):
                drop_staged(path)
                core.emit("item", kind="wifi", key=rel, title=name, system="DS", state="skipped",
                          detail="cover already on the DSi")
                continue
            if not is_cover and session.run(lambda c: c.size(dest)) == os.path.getsize(path):
                drop_staged(path)  # sent before (its PC copy just couldn't be deleted then)
                core.emit("item", kind="wifi", key=rel, title=name, system="DS", state="skipped",
                          detail="already on the DSi")
                continue
            if not is_cover:
                print(f"📶 Sending {name} ({core.human_size(os.path.getsize(path))}) to {dest}")
            n = session.run(lambda c: c.upload(path, dest, label=name))
        except core.Cancelled:
            raise
        except scp.ScpDSError as exc:
            failed += 1
            print(f"   ❌ {name}: {exc}")
            core.emit("item", kind="wifi", key=rel, title=name, system="DS", state="failed", detail=str(exc))
            continue
        drop_staged(path)  # it's on the DSi now
        sent += 1
        total += n
        core.emit("item", kind="wifi", key=rel, title=name, system="DS", state="sent", detail=dest)
        if not is_cover:
            print(f"   ✅ On the DSi: {dest}")
    if os.path.isdir(STAGING_DIR):
        prune_empty(STAGING_DIR)
    core.emit("task_progress", done=len(files), total=len(files))
    return sent, total, failed


# --------------------------------------------------------------------------- #
# Listing the DSi
# --------------------------------------------------------------------------- #
ROM_EXTS = (".nds", ".dsi", ".srl")


def list_remote_games(client, root):
    """Games, saves and covers on the DSi, from MLSD listings."""
    games, saves = [], set()
    for folder in ("nds", "dsi"):
        top = posixpath.join(root, "roms", folder)
        for dirpath, dirs, files in client.walk(top):
            base = posixpath.basename(dirpath).lower()
            if base == "saves":
                parent = posixpath.dirname(dirpath)
                saves.update(f"{parent}/{os.path.splitext(f['name'])[0]}".lower() for f in files)
                continue
            if base in ("terrarias",):
                continue
            for f in files:
                if f["name"].lower().endswith(ROM_EXTS):
                    rel_folder = posixpath.relpath(dirpath, posixpath.join(root, "roms"))
                    games.append({"path": posixpath.join(dirpath, f["name"]), "file": f["name"],
                                  "folder": rel_folder, "size": f["size"], "_dir": dirpath})
    boxart = {f["name"].lower(): f["name"]
              for f in client.listdir(posixpath.join(root, "_nds", "TWiLightMenu", "boxart"))}
    return games, saves, boxart


def read_game_code(session, remote):
    """The 4-character game code from a ROM header on the DSi (first 16 bytes only)."""
    head = session.run(lambda c: c.read_head(remote, 0x10))
    raw = head[0x0C:0x10].decode("ascii", "replace")
    return raw if len(raw) == 4 and raw.isalnum() else None


def fill_codes(session, games, codes):
    """Learns the game code of every official dump not seen before (cached by name and size),
    so covers saved as <code>.png are recognised."""
    todo = [g for g in games if core.OFFICIAL_DUMP.search(g["file"]) and f"{g['file']}|{g['size']}" not in codes]
    if todo:
        print(f"   Reading game codes for {len(todo)} game(s) (first time only)...")
    for index, g in enumerate(todo):
        core.check_cancel()
        core.emit("task_progress", done=index, total=len(todo))
        codes[f"{g['file']}|{g['size']}"] = read_game_code(session, g["path"])
    return len(todo)


def describe_games(games, saves, boxart, codes):
    out = []
    for g in games:
        official = bool(core.OFFICIAL_DUMP.search(g["file"]))
        stem = os.path.splitext(g["file"])[0]
        code = codes.get(f"{g['file']}|{g['size']}")
        cover = boxart.get(f"{g['file']}.png".lower()) if isinstance(boxart, dict) else None
        if not cover and code and official and isinstance(boxart, dict):
            cover = boxart.get(f"{code}.png".lower())
        out.append({
            "path": g["path"], "file": g["file"], "folder": g["folder"], "dir": g["_dir"],
            "title": core.no_intro_title(g["file"]) if official else stem,
            "size": g["size"], "homebrew": not official, "code": code if official else None,
            "save": f"{g['_dir']}/{stem}".lower() in saves,
            "boxart": bool(cover) or (not isinstance(boxart, dict) and (
                f"{g['file']}.png".lower() in boxart or bool(code and f"{code}.png".lower() in boxart))),
            "cover": cover,
        })
    return out


def fetch_covers(session, items):
    """Copies the DSi's covers for these games to COVER_DIR (once each) so the Library can show them."""
    os.makedirs(COVER_DIR, exist_ok=True)
    have = set(os.listdir(COVER_DIR))
    todo = sorted({g["cover"] for g in items if g.get("cover") and g["cover"] not in have})
    if todo:
        print(f"   Copying {len(todo)} cover(s) from the DSi for the Library (first time only)...")
    art_dir = posixpath.join(session.root, "_nds", "TWiLightMenu", "boxart")
    for index, name in enumerate(todo):
        core.check_cancel()
        core.emit("task_progress", done=index, total=len(todo))
        session.run(lambda c: c.download(posixpath.join(art_dir, name), os.path.join(COVER_DIR, name)))
    return len(todo)


def read_play_history(session):
    """TWiLight's timesplayed.ini / recentlyplayed.ini from the DSi, as text (or "")."""
    out = {}
    extras = posixpath.join(session.root, "_nds", "TWiLightMenu", "extras")
    work = tempfile.mkdtemp(prefix="romtools-ini-")
    try:
        for name in ("timesplayed.ini", "recentlyplayed.ini"):
            remote = posixpath.join(extras, name)
            if session.run(lambda c: c.size(remote)) is None:
                out[name] = ""
                continue
            local = os.path.join(work, name)
            session.run(lambda c: c.download(remote, local))
            out[name] = open(local, encoding="utf-8", errors="replace").read()
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return out


def remote_have(session, systems):
    """{system: {normalized title}} of the games already in each system's folder on the DSi."""
    have = {}
    for system in systems:
        folder = posixpath.join(session.root, "roms", core.SYSTEMS[system].folder)
        names = session.run(lambda c: c.listdir(folder))
        have[system] = {core.norm_title(os.path.splitext(f["name"])[0]) for f in names if f["type"] == "file"}
    return have


# --------------------------------------------------------------------------- #
# Saves
# --------------------------------------------------------------------------- #
def pull_saves(session, mirror):
    """Copies the DSi's saves and the backup extras into mirror (an SD-root layout)."""
    root = session.root
    count = 0

    def fetch(remote_file, size):
        nonlocal count
        rel = posixpath.relpath(remote_file, root)
        local = os.path.join(mirror, *rel.split("/"))
        session.run(lambda c: c.download(remote_file, local))
        count += 1

    print("📶 Reading saves from the DSi...")
    for dirpath, _dirs, files in session.run(lambda c: list(c.walk(posixpath.join(root, "roms")))):
        in_saves = "saves" in posixpath.relpath(dirpath, root).lower().split("/")
        for f in files:
            if in_saves or f["name"].lower().endswith(core.SAVE_EXTS):
                fetch(posixpath.join(dirpath, f["name"]), f["size"])
    for extra in core.BACKUP_EXTRAS:
        remote = remote_path(root, extra)
        size = session.run(lambda c: c.size(remote))
        if size is not None:
            fetch(remote, size)
            continue
        for dirpath, _dirs, files in session.run(lambda c: list(c.walk(remote))):
            for f in files:
                fetch(posixpath.join(dirpath, f["name"]), f["size"])
    print(f"   ✅ Copied {count} file(s) from the DSi")
    return count


def backup_over_wifi(settings, force=False):
    shutil.rmtree(MIRROR_DIR, ignore_errors=True)
    os.makedirs(os.path.join(MIRROR_DIR, "roms"), exist_ok=True)
    try:
        with Session(settings) as session:
            pull_saves(session, MIRROR_DIR)
        before = set(core.list_backups(core.BACKUP_DIR))
        path = core.backup_saves(os.path.join(MIRROR_DIR, "roms"), core.BACKUP_DIR, 0, force)
    finally:
        shutil.rmtree(MIRROR_DIR, ignore_errors=True)
    if not path:
        raise scp.ScpDSError("No saves found on the DSi")
    with zipfile.ZipFile(path) as zf:
        files = len([n for n in zf.namelist() if n != "backup-manifest.json"])
    return {"file": os.path.basename(path), "skipped_unchanged": path in before, "files": files}


def restore_over_wifi(settings, backup_name, wanted):
    path = os.path.join(core.BACKUP_DIR, os.path.basename(backup_name or ""))
    if not os.path.isfile(path) or not wanted:
        raise ValueError("Choose a backup and at least one file")
    print("💾 Safety backup of the DSi's current saves first...")
    safety = backup_over_wifi(settings, force=True)
    restored = 0
    work = tempfile.mkdtemp(prefix="romtools-restore-")
    try:
        with Session(settings) as session, zipfile.ZipFile(path) as zf:
            names = set(zf.namelist())
            for rel in wanted:
                core.check_cancel()
                clean = rel.replace("\\", "/")
                if rel not in names or rel == "backup-manifest.json" or clean.startswith("/") or ".." in clean.split("/"):
                    print(f"⚠️  Skipped {rel} (not in this backup)")
                    continue
                local = os.path.join(work, *clean.split("/"))
                os.makedirs(os.path.dirname(local), exist_ok=True)
                with zf.open(rel) as src, open(local, "wb") as out:
                    shutil.copyfileobj(src, out)
                dest = remote_path(session.root, clean)
                core.emit("item", kind="wifi", key=clean, title=os.path.basename(clean), system="DS",
                          state="sending", detail=dest)
                session.run(lambda c: c.upload(local, dest))
                core.emit("item", kind="wifi", key=clean, title=os.path.basename(clean), system="DS",
                          state="sent", detail=dest)
                print(f"✅ Restored {clean} on the DSi")
                restored += 1
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return {"restored": restored, "safety_backup": safety.get("file")}


# --------------------------------------------------------------------------- #
# Box art
# --------------------------------------------------------------------------- #
def boxart_over_wifi(settings, codes_cache):
    added = had = missing = skipped = 0
    tdb = core.GameTDB()
    with Session(settings) as session:
        root = session.root
        art_dir = posixpath.join(root, "_nds", "TWiLightMenu", "boxart")
        games = []
        for folder in ("nds", "dsi"):
            top = posixpath.join(root, "roms", folder)
            games += [(top, f) for f in session.run(lambda c: c.listdir(top))
                      if f["type"] == "file" and f["name"].lower().endswith(ROM_EXTS)]
        art = {f["name"].lower() for f in session.run(lambda c: c.listdir(art_dir))}
        work = tempfile.mkdtemp(prefix="romtools-art-")
        try:
            for index, (top, f) in enumerate(games):
                core.check_cancel()
                core.emit("task_progress", done=index, total=len(games))
                name = f["name"]
                if not core.OFFICIAL_DUMP.search(name):
                    skipped += 1
                    continue
                if f"{name}.png".lower() in art:
                    had += 1
                    continue
                key = f"{name}|{f['size']}"
                code = codes_cache.get(key)
                if not code:
                    code = read_game_code(session, posixpath.join(top, name))
                    codes_cache[key] = code
                if not code:
                    skipped += 1
                    continue
                if f"{code}.png".lower() in art:
                    had += 1
                    continue
                png = tdb.cover(code)
                if not png:
                    missing += 1
                    print(f" ❔ {code}  no cover on GameTDB: {name}")
                    core.emit("item", kind="boxart", key=name, title=name, system="DS", state="missing", detail=code)
                    continue
                local = os.path.join(work, f"{code}.png")
                with open(local, "wb") as fh:
                    fh.write(png)
                session.run(lambda c: c.upload(local, posixpath.join(art_dir, f"{code}.png"), label=f"{code}.png"))
                art.add(f"{code}.png".lower())
                added += 1
                print(f" 🖼️  {code}  {name}")
                core.emit("item", kind="boxart", key=name, title=name, system="DS", state="added", detail=code)
        finally:
            shutil.rmtree(work, ignore_errors=True)
    return {"added": added, "had": had, "missing": missing, "skipped": skipped}
