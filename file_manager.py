"""
File manager for ROM Tools: browse and change the SD card, either in this PC's
card reader ("card") or inside the DSi over Wi-Fi through scpDS ("dsi").

Paths are virtual and always relative to the SD card root, written with "/"
("/" is the root, "/roms/nds" a folder). Nothing on the card is deleted
outright: deleting moves things into removed/<date>/ on this PC (on the DSi,
a copy is downloaded first unless you say otherwise).
"""

import os
import posixpath
import re
import shutil
import time

import vimm_rom_helper as core

TRASH_DIR = os.path.join(core.SCRIPT_DIR, "removed")
DROP_DIR = os.path.join(core.QUEUE_DIR, "dropped")   # files dragged onto the Files page, before they're sent
DROP_BATCH = re.compile(r"^[a-z0-9]{8,40}$")
CHUNK = 1 << 20
# Characters FAT32 / Windows don't allow in a name.
BAD_NAME = re.compile(r'[\\/:*?"<>|\x00-\x1f]')
ARCHIVES = (".zip", ".7z")


class FileError(Exception):
    """A problem the user can act on (bad name, already exists, not found...)."""


# --------------------------------------------------------------------------- #
# Paths and names
# --------------------------------------------------------------------------- #
def clean_rel(path):
    """'/roms//nds/' -> 'roms/nds' ('' is the root). Refuses '..' and drive letters."""
    parts = [p for p in str(path or "").replace("\\", "/").split("/") if p not in ("", ".")]
    if any(p == ".." for p in parts) or (parts and re.match(r"^[A-Za-z]:$", parts[0])):
        raise FileError("That path isn't allowed")
    return "/".join(parts)


def check_name(name):
    name = str(name or "").strip()
    if not name or name in (".", ".."):
        raise FileError("Type a name")
    if BAD_NAME.search(name):
        raise FileError('Names can\'t contain \\ / : * ? " < > |')
    if name.endswith((".", " ")):
        raise FileError("Names can't end with a dot or a space on an SD card")
    if len(name.encode("utf-8")) > 255:
        raise FileError("That name is too long")
    return name


def drop_path(batch, rel):
    """Where a dropped file is kept until it's sent: DROP_DIR/<batch>/<rel>, with every name checked."""
    if not DROP_BATCH.match(str(batch or "")):
        raise FileError("Bad upload batch")
    rel = clean_rel(rel)
    if not rel:
        raise FileError("Missing file name")
    parts = [check_name(p) for p in rel.split("/")]
    return os.path.join(DROP_DIR, batch, *parts)


def drop_items(batch):
    """The top-level files and folders of a dropped batch (what was dragged in)."""
    folder = os.path.join(DROP_DIR, batch)
    if not DROP_BATCH.match(str(batch or "")) or not os.path.isdir(folder):
        raise FileError("Those dropped files are gone; drop them again")
    return [os.path.join(folder, n) for n in sorted(os.listdir(folder))]


def clean_drops(max_age_hours=12):
    """Removes dropped batches left behind (e.g. the app closed mid-upload)."""
    if not os.path.isdir(DROP_DIR):
        return
    for name in os.listdir(DROP_DIR):
        path = os.path.join(DROP_DIR, name)
        try:
            if time.time() - os.path.getmtime(path) > max_age_hours * 3600:
                shutil.rmtree(path, ignore_errors=True)
        except OSError:
            pass


def stamp_local(ts):
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(ts))


def stamp_ftp(modify):
    """MLSD 'modify' (UTC, YYYYMMDDHHMMSS) -> local 'YYYY-MM-DD HH:MM'."""
    if not modify or len(modify) < 14:
        return None
    try:
        import calendar
        ts = calendar.timegm(time.strptime(modify[:14], "%Y%m%d%H%M%S"))
        return stamp_local(ts)
    except (ValueError, OverflowError):
        return None


def check_move(rel, dest_rel):
    """A folder can't go inside itself."""
    if dest_rel == rel or dest_rel.startswith(rel + "/"):
        raise FileError(f"Can't move /{rel} into itself")


def sort_entries(entries):
    return sorted(entries, key=lambda e: (e["type"] != "dir", e["name"].lower()))


def trash_folder(source):
    return os.path.join(TRASH_DIR, time.strftime("%Y-%m-%d"), "files-" + source)


def unique_path(path):
    if not os.path.exists(path):
        return path
    stem, ext = os.path.splitext(path)
    n = 2
    while os.path.exists(f"{stem} ({n}){ext}"):
        n += 1
    return f"{stem} ({n}){ext}"


def copy_file(src, dst, label=None):
    """Copies with progress events, via dst.part so a failure leaves nothing half-written."""
    total = os.path.getsize(src)
    os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
    part = dst + ".part"
    progress = core.Progress(total, 0, connections=1, label=label or os.path.basename(src), direction="local")
    with open(src, "rb") as fin, open(part, "wb") as fout:
        while True:
            core.check_cancel()
            block = fin.read(CHUNK)
            if not block:
                break
            fout.write(block)
            progress.add(len(block))
            progress.render()
    progress.render(final=True)
    shutil.copystat(src, part)
    core.retry_locked(os.replace, part, dst)
    return total


def local_tree(paths):
    """[(local file, path relative to the picked item's parent)] for files and folders picked on the PC."""
    out = []
    for p in paths:
        p = os.path.abspath(p)
        if os.path.isfile(p):
            out.append((p, os.path.basename(p)))
        elif os.path.isdir(p):
            base = os.path.dirname(p.rstrip("\\/"))
            for dirpath, _dirs, files in os.walk(p):
                for name in files:
                    full = os.path.join(dirpath, name)
                    out.append((full, os.path.relpath(full, base).replace("\\", "/")))
    return out


# --------------------------------------------------------------------------- #
# The SD card in this PC
# --------------------------------------------------------------------------- #
class CardFS:
    source = "card"

    def __init__(self, root):
        if not root or not os.path.isdir(root):
            raise FileError("The SD card isn't connected to this PC")
        self.root = os.path.abspath(root)

    def abs(self, rel):
        rel = clean_rel(rel)
        path = os.path.normpath(os.path.join(self.root, *rel.split("/"))) if rel else self.root
        real_root = os.path.realpath(self.root)
        if os.path.realpath(path) != real_root and not os.path.realpath(path).startswith(real_root.rstrip("\\/") + os.sep):
            raise FileError("That path isn't on the SD card")
        return path

    def list(self, rel):
        path = self.abs(rel)
        if not os.path.isdir(path):
            raise FileError(f"No such folder: /{clean_rel(rel)}")
        entries = []
        with os.scandir(path) as it:
            for e in it:
                try:
                    st = e.stat()
                except OSError:
                    continue
                is_dir = e.is_dir()
                entries.append({"name": e.name, "type": "dir" if is_dir else "file",
                                "size": None if is_dir else st.st_size, "modified": stamp_local(st.st_mtime)})
        return sort_entries(entries)

    def exists(self, rel):
        return os.path.exists(self.abs(rel))

    def mkdir(self, rel):
        path = self.abs(rel)
        if os.path.exists(path):
            raise FileError(f"“{os.path.basename(path)}” already exists")
        os.makedirs(path)

    def rename(self, rel, new_name):
        src = self.abs(rel)
        dst = os.path.join(os.path.dirname(src), check_name(new_name))
        if not os.path.exists(src):
            raise FileError("It isn't there any more")
        if os.path.exists(dst) and os.path.normcase(dst) != os.path.normcase(src):
            raise FileError(f"“{new_name}” already exists here")
        os.rename(src, dst)

    def move(self, rels, dest_rel):
        dest = self.abs(dest_rel)
        if not os.path.isdir(dest):
            raise FileError("The destination folder isn't there")
        moved = 0
        for rel in rels:
            core.check_cancel()
            rel = clean_rel(rel)
            src = self.abs(rel)
            if not rel or not os.path.exists(src):
                continue
            check_move(rel, clean_rel(dest_rel))
            target = os.path.join(dest, os.path.basename(src))
            if os.path.normcase(os.path.dirname(src)) == os.path.normcase(dest):
                continue  # already there
            if os.path.exists(target):
                raise FileError(f"“{os.path.basename(src)}” already exists in /{clean_rel(dest_rel)}")
            os.rename(src, target)
            print(f"✅ Moved /{rel} → /{clean_rel(dest_rel)}")
            moved += 1
        return {"moved": moved, "dest": clean_rel(dest_rel)}

    def delete(self, rels, keep_copy=True):
        """Moves items off the card into removed/<date>/files-card/ (always kept on this PC)."""
        folder = trash_folder("card")
        done = 0
        for rel in rels:
            core.check_cancel()
            src = self.abs(rel)
            if not clean_rel(rel):
                raise FileError("The whole card can't be deleted")
            if not os.path.exists(src):
                continue
            dst = unique_path(os.path.join(folder, *clean_rel(rel).split("/")))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            print(f"🗑️  Moving /{clean_rel(rel)} off the card...")
            shutil.move(src, dst)
            done += 1
        return {"deleted": done, "folder": folder, "kept": True}

    def upload(self, local_paths, dest_rel):
        dest = self.abs(dest_rel)
        if not os.path.isdir(dest):
            raise FileError("The destination folder isn't there")
        items = local_tree(local_paths)
        sent = nbytes = 0
        for index, (local, rel) in enumerate(items):
            core.check_cancel()
            core.emit("task_progress", done=index, total=len(items))
            target = os.path.join(dest, *rel.split("/"))
            print(f"📥 {rel}")
            nbytes += copy_file(local, target, label=os.path.basename(local))
            sent += 1
        return {"sent": sent, "bytes": nbytes}

    def download(self, rels, to_dir):
        got = nbytes = 0
        for rel in rels:
            core.check_cancel()
            src = self.abs(rel)
            name = os.path.basename(src) or "SD card"
            if os.path.isdir(src):
                for dirpath, _dirs, files in os.walk(src):
                    for f in files:
                        full = os.path.join(dirpath, f)
                        target = os.path.join(to_dir, name, os.path.relpath(full, src))
                        nbytes += copy_file(full, target)
                        got += 1
            elif os.path.isfile(src):
                nbytes += copy_file(src, unique_path(os.path.join(to_dir, name)))
                got += 1
        return {"copied": got, "bytes": nbytes, "folder": to_dir}

    def extract(self, rel, into_folder=False):
        path = self.abs(rel)
        if not path.lower().endswith(ARCHIVES) or not os.path.isfile(path):
            raise FileError("Only .zip and .7z files can be extracted")
        members = core.archive_members(path)
        if not core.members_are_safe(members):
            raise FileError("That archive has unsafe paths inside; it was left alone")
        target = os.path.dirname(path)
        if into_folder:
            target = unique_path(os.path.join(target, os.path.splitext(os.path.basename(path))[0]))
        print(f"📦 Extracting {os.path.basename(path)}...")
        moved, skipped = core.extract_into(path, target)
        for r in skipped:
            print(f"   ⏩ already there: {r}")
        return {"extracted": len(moved), "skipped": len(skipped)}


# --------------------------------------------------------------------------- #
# The DSi over Wi-Fi (scpDS)
# --------------------------------------------------------------------------- #
class DsiFS:
    source = "dsi"

    def __init__(self, session):
        self.s = session

    @property
    def root(self):
        return self.s.root

    def remote(self, rel):
        rel = clean_rel(rel)
        return posixpath.join(self.root, rel) if rel else self.root

    def list(self, rel):
        path = self.remote(rel)
        parent, name = posixpath.split(path.rstrip("/"))
        if clean_rel(rel):  # MLSD of a missing folder is just empty, so check it's there
            names = {e["name"]: e for e in self.s.run(lambda c: c.listdir(parent))}
            if name not in names or names[name]["type"] != "dir":
                raise FileError(f"No such folder on the DSi: /{clean_rel(rel)}")
        entries = [{"name": e["name"], "type": e["type"], "size": None if e["type"] == "dir" else e["size"],
                    "modified": stamp_ftp(e.get("modify"))}
                   for e in self.s.run(lambda c: c.listdir(path))]
        return sort_entries(entries)

    def _entry(self, rel):
        path = self.remote(rel)
        parent, name = posixpath.split(path)
        return next((e for e in self.s.run(lambda c: c.listdir(parent)) if e["name"] == name), None)

    def exists(self, rel):
        return self._entry(rel) is not None

    def mkdir(self, rel):
        if self.exists(rel):
            raise FileError(f"“{posixpath.basename(self.remote(rel))}” already exists")
        path = self.remote(rel)
        self.s.run(lambda c: c.mkdirs(path))

    def rename(self, rel, new_name):
        src = self.remote(rel)
        new_name = check_name(new_name)
        dst = posixpath.join(posixpath.dirname(src), new_name)
        if self._entry(rel) is None:
            raise FileError("It isn't there any more")
        if new_name.lower() != posixpath.basename(src).lower() and self.exists(posixpath.join(posixpath.dirname(clean_rel(rel)), new_name)):
            raise FileError(f"“{new_name}” already exists here")
        self.s.run(lambda c: c.rename(src, dst))

    def _walk(self, path):
        return self.s.run(lambda c: list(c.walk(path)))

    def move(self, rels, dest_rel):
        dest_rel = clean_rel(dest_rel)
        if dest_rel:
            entry = self._entry(dest_rel)
            if entry is None or entry["type"] != "dir":
                raise FileError("The destination folder isn't there")
        dest = self.remote(dest_rel)
        there = {e["name"].lower() for e in self.s.run(lambda c: c.listdir(dest))}
        moved = 0
        for rel in rels:
            core.check_cancel()
            rel = clean_rel(rel)
            if not rel or self._entry(rel) is None:
                continue
            check_move(rel, dest_rel)
            name = posixpath.basename(rel)
            if posixpath.dirname(rel) == dest_rel:
                continue  # already there
            if name.lower() in there:
                raise FileError(f"“{name}” already exists in /{dest_rel}")
            src, target = self.remote(rel), posixpath.join(dest, name)
            self.s.run(lambda c: c.rename(src, target))
            there.add(name.lower())
            print(f"✅ Moved /{rel} → /{dest_rel}")
            moved += 1
        return {"moved": moved, "dest": dest_rel}

    def delete(self, rels, keep_copy=True):
        """Deletes on the DSi; with keep_copy, everything is downloaded to removed/<date>/ first."""
        folder = trash_folder("dsi")
        done = 0
        for rel in rels:
            core.check_cancel()
            if not clean_rel(rel):
                raise FileError("The whole card can't be deleted")
            entry = self._entry(rel)
            if entry is None:
                continue
            path = self.remote(rel)
            local_base = unique_path(os.path.join(folder, *clean_rel(rel).split("/")))
            if entry["type"] == "file":
                if keep_copy:
                    print(f"💾 Copying /{clean_rel(rel)} to this PC first...")
                    self.s.run(lambda c: c.download(path, local_base))
                self.s.run(lambda c: c.delete(path))
            else:
                tree = self._walk(path)
                if keep_copy:
                    print(f"💾 Copying /{clean_rel(rel)} to this PC first...")
                    for dirpath, _dirs, files in tree:
                        sub = posixpath.relpath(dirpath, path)
                        os.makedirs(os.path.join(local_base, *([] if sub == "." else sub.split("/"))), exist_ok=True)
                        for f in files:
                            core.check_cancel()
                            remote = posixpath.join(dirpath, f["name"])
                            local = os.path.join(local_base, *posixpath.relpath(remote, path).split("/"))
                            self.s.run(lambda c: c.download(remote, local))
                for dirpath, _dirs, files in tree:
                    for f in files:
                        core.check_cancel()
                        remote = posixpath.join(dirpath, f["name"])
                        self.s.run(lambda c: c.delete(remote))
                for dirpath, _dirs, _files in reversed(tree):  # deepest folders first
                    self.s.run(lambda c: c.rmdir(dirpath))
            print(f"🗑️  Deleted /{clean_rel(rel)} on the DSi")
            done += 1
        return {"deleted": done, "folder": folder if keep_copy else None, "kept": keep_copy}

    def upload(self, local_paths, dest_rel):
        dest = self.remote(dest_rel)
        items = local_tree(local_paths)
        sent = nbytes = 0
        for index, (local, rel) in enumerate(items):
            core.check_cancel()
            core.emit("task_progress", done=index, total=len(items))
            target = posixpath.join(dest, rel)
            print(f"📶 {rel} → {target}")
            nbytes += self.s.run(lambda c: c.upload(local, target, label=os.path.basename(local)))
            sent += 1
        return {"sent": sent, "bytes": nbytes}

    def download(self, rels, to_dir):
        got = nbytes = 0
        for rel in rels:
            core.check_cancel()
            entry = self._entry(rel)
            if entry is None:
                continue
            path = self.remote(rel)
            name = posixpath.basename(path)
            if entry["type"] == "file":
                local = unique_path(os.path.join(to_dir, name))
                nbytes += self.s.run(lambda c: c.download(path, local))
                got += 1
            else:
                for dirpath, _dirs, files in self._walk(path):
                    for f in files:
                        core.check_cancel()
                        remote = posixpath.join(dirpath, f["name"])
                        local = os.path.join(to_dir, name, *posixpath.relpath(remote, path).split("/"))
                        nbytes += self.s.run(lambda c: c.download(remote, local))
                        got += 1
        return {"copied": got, "bytes": nbytes, "folder": to_dir}

    def extract(self, rel, into_folder=False):
        path = self.remote(rel)
        if not path.lower().endswith(".zip"):
            raise FileError("scpDS can extract .zip files (not .7z)")
        print(f"📦 Extracting {posixpath.basename(path)} on the DSi (this runs on the DSi; big zips take a while)...")
        reply = self.s.run(lambda c: c.site_unzip(path, into_folder))
        last = reply.splitlines()[-1] if reply else ""
        m = re.search(r"(\d+)\s+files?", last)
        print(f"   ✅ {last[4:] if len(last) > 4 else last}")
        return {"extracted": int(m.group(1)) if m else None, "skipped": 0}


# --------------------------------------------------------------------------- #
# Opening the right one
# --------------------------------------------------------------------------- #
def open_card(base_dir):
    root = os.path.dirname(os.path.abspath(base_dir).rstrip("\\/")) if base_dir else ""
    if root and not root.endswith(os.sep):
        root += os.sep
    return CardFS(root if base_dir and os.path.isdir(base_dir) else "")

