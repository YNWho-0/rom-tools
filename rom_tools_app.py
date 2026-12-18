#!/usr/bin/env python3
"""
ROM Tools - desktop app for vimm_rom_helper.py
==============================================

Serves the glass UI in ui/ on http://127.0.0.1:<random port>/ (this PC only,
protected by a random per-launch token) and opens it in its own window:
pywebview if installed, otherwise Edge/Chrome/Chromium/Brave in app mode,
otherwise the default browser.

    python rom_tools_app.py              # open the app
    python rom_tools_app.py --no-window  # just serve; prints the URL (for testing)
    python rom_tools_app.py --shortcut   # add a desktop / app-menu shortcut

The API is documented in docs/API.md.
"""

import argparse
import configparser
import contextlib
import ctypes
import hashlib
import hmac
import io
import json
import mimetypes
import os
import queue
import re
import secrets
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import webbrowser
import zipfile
import zlib
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse

import requests

import vimm_rom_helper as core
import file_manager as fm
import scpds_client as scp
import wifi_tasks as wifi

APP_NAME = "ROM Tools"
APP_VERSION = "1.1.1"
APP_DIR = core.SCRIPT_DIR
UI_DIR = os.path.join(core.RESOURCE_DIR, "ui")
CACHE_PATH = os.path.join(core.QUEUE_DIR, "app_cache.json")
ACTIVITY_LOG = os.path.join(core.QUEUE_DIR, "activity.log")  # what tasks did, kept across restarts
ACTIVITY_MAX = 2_000_000  # bytes; the older half moves to activity.log.1
WIFI_BACKUP_EVERY = 20 * 3600  # seconds between automatic save backups before Wi-Fi sends
REMOVED_DIR = os.path.join(APP_DIR, "removed")
CLEANUP_DIR = os.path.join(APP_DIR, "sd-cleanup-backup")

DEFAULT_SETTINGS = {
    "base_dir": core.DEFAULT_BASE_DIR,
    "downloads": core.DEFAULT_DOWNLOADS,
    "connections": core.DEFAULT_CONNECTIONS,
    "delete_archives": True,
    "region": "ALL",
    "source": "both",
    "max": "30",
    "systems": ["DS"],
    "theme": "auto",
    "style": "flat",        # "flat" (default) or "glass"
    "accent": "",           # "" = the style's own colour
    "auto_backup": True,
    "boxart_after_download": True,
    "wifi_host": "",
    "wifi_port": 21,
    "wifi_user": "",
    "wifi_pass": "",
    "wifi_root": "/sd",
}

ROM_EXTS = (".nds", ".dsi", ".srl")
LIBRARY_FOLDERS = ("nds", "dsi")
SKIP_DIRS = {"saves", "terrarias"}


# Card jobs that have a Wi-Fi twin: with no SD card in this PC and a DSi set up
# in Wireless, these run over Wi-Fi instead (see storage_target).
FALLBACK_TASKS = {"download": "wifi_send", "backup": "wifi_backup", "restore": "wifi_restore",
                  "boxart": "wifi_boxart", "cheats_install": "wifi_cheats", "sort": "wifi_sort"}


def storage_target(settings=None):
    """'card' (SD card in this PC), 'wifi' (no card, so use the DSi over Wi-Fi) or 'none'."""
    s = settings or load_settings()
    if s["base_dir"] and os.path.isdir(s["base_dir"]):
        return "card"
    return "wifi" if s["wifi_host"] else "none"


def now_hm():
    return time.strftime("%Y-%m-%d %H:%M")


def stamp_to_hm(ts):
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(ts))


# --------------------------------------------------------------------------- #
# Settings (shared with the command-line tool's settings.json)
# --------------------------------------------------------------------------- #
_settings_lock = threading.Lock()


def load_settings():
    raw = core.load_json(core.SETTINGS_PATH, {})
    s = dict(DEFAULT_SETTINGS)
    for key in DEFAULT_SETTINGS:
        if key in raw:
            s[key] = raw[key]
    if isinstance(s["systems"], str):
        s["systems"] = [x for x in (p.strip() for p in s["systems"].split(",")) if x]
    s["systems"] = [c for c in (core.resolve_system(x) for x in s["systems"]) if c] or ["DS"]
    try:
        s["connections"] = max(1, min(int(s["connections"]), core.MAX_CONNECTIONS))
    except (TypeError, ValueError):
        s["connections"] = core.DEFAULT_CONNECTIONS
    s["max"] = str(s["max"])
    if s["style"] not in ("flat", "glass"):
        s["style"] = "flat"
    if "style" not in raw and str(s["accent"]).upper() == "#0A84FF":
        s["accent"] = ""  # the old built-in default, from before styles existed
    s["base_dir_auto"] = False
    if not s["base_dir"] or not os.path.isdir(s["base_dir"]):
        found = core.guess_base_dir()
        if found:
            s["base_dir"], s["base_dir_auto"] = found, True
    return s


def save_settings(changes):
    with _settings_lock:
        raw = core.load_json(core.SETTINGS_PATH, {})
        current = load_settings()
        for key, value in changes.items():
            if key not in DEFAULT_SETTINGS:
                continue
            if key == "systems":
                value = [c for c in (core.resolve_system(str(x)) for x in value) if c] or ["DS"]
            elif key == "connections":
                try:
                    value = max(1, min(int(value), core.MAX_CONNECTIONS))
                except (TypeError, ValueError):
                    continue
            elif key in ("base_dir", "downloads"):
                value = os.path.abspath(str(value)) if str(value or "").strip() else ""
            elif key == "region" and value not in core.REGION_CHOICES:
                continue
            elif key == "source" and value not in core.LIST_SOURCES:
                continue
            elif key == "theme" and value not in ("auto", "light", "dark"):
                continue
            elif key == "style" and value not in ("flat", "glass"):
                continue
            elif key == "accent" and not re.fullmatch(r"(#[0-9A-Fa-f]{6})?", str(value or "")):
                continue
            elif key == "wifi_port":
                try:
                    value = int(value)
                except (TypeError, ValueError):
                    continue
                if not 0 < value < 65536:
                    continue
            elif key == "wifi_root" and value not in ("/sd", "/fat"):
                continue
            elif key in ("wifi_host", "wifi_user", "wifi_pass"):
                value = str(value).strip()
            current[key] = value
        current.pop("base_dir_auto", None)
        if "base_dir" not in changes:  # keep "find it automatically" unless the user picked one
            current["base_dir"] = raw.get("base_dir", DEFAULT_SETTINGS["base_dir"])
        raw.update(current)
        raw["systems"] = ",".join(current["systems"])  # the CLI stores a string
        core.save_json(core.SETTINGS_PATH, raw)
    return load_settings()


# --------------------------------------------------------------------------- #
# Event bus, log capture and the task runner
# --------------------------------------------------------------------------- #
class Bus:
    def __init__(self):
        self.subscribers = set()
        self.ever_connected = False  # an app window has connected at least once
        self.lock = threading.Lock()
        self.recent_logs = deque(maxlen=400)

    def subscribe(self):
        q = queue.Queue(maxsize=2000)
        with self.lock:
            self.subscribers.add(q)
            self.ever_connected = True
        return q

    def unsubscribe(self, q):
        with self.lock:
            self.subscribers.discard(q)

    def clients(self):
        """How many app windows are connected (each holds one event stream)."""
        with self.lock:
            return len(self.subscribers)

    def publish(self, event, data):
        if event == "log":
            self.recent_logs.append(data)
            activity(f"[{data.get('level', 'info')}] {data.get('line', '')}")
        with self.lock:
            subs = list(self.subscribers)
        for q in subs:
            try:
                q.put_nowait((event, data))
            except queue.Full:
                pass


BUS = Bus()


_activity_lock = threading.Lock()


def activity(text):
    """Appends to the activity log (never raises: logging must not break a task)."""
    try:
        with _activity_lock:
            os.makedirs(core.QUEUE_DIR, exist_ok=True)
            if os.path.isfile(ACTIVITY_LOG) and os.path.getsize(ACTIVITY_LOG) > ACTIVITY_MAX:
                os.replace(ACTIVITY_LOG, ACTIVITY_LOG + ".1")
            with open(ACTIVITY_LOG, "a", encoding="utf-8") as fh:
                stamp = time.strftime("%Y-%m-%d %H:%M:%S")
                fh.write("".join(f"{stamp} {line}\n" for line in str(text).splitlines() or [""]))
    except OSError:
        pass


class LogWriter(io.TextIOBase):
    """Turns the core's print() output into 'log' events, one per line.
    Carriage-return progress redraws keep only their final text."""

    def __init__(self):
        self.buffer = ""

    def writable(self):
        return True

    def write(self, text):
        self.buffer += text
        while "\n" in self.buffer:
            line, self.buffer = self.buffer.split("\n", 1)
            self._emit(line)
        return len(text)

    def flush(self):
        pass

    def close_line(self):
        if self.buffer.strip():
            self._emit(self.buffer)
        self.buffer = ""

    @staticmethod
    def _emit(line):
        line = line.split("\r")[-1].rstrip()
        if not line.strip() or set(line.strip()) <= set("=#-"):
            return
        level = "info"
        if any(m in line for m in ("❌", "⛔", "Traceback", "Error")):
            level = "error"
        elif "⚠️" in line:
            level = "warn"
        elif any(m in line for m in ("✅", "🖼️", "➕", "🎯")):
            level = "ok"
        BUS.publish("log", {"line": line, "level": level, "time": time.strftime("%H:%M:%S")})


class Busy(Exception):
    def __init__(self, task):
        super().__init__("Another task is running")
        self.task = task


class TaskRunner:
    def __init__(self):
        self.lock = threading.Lock()
        self.current = None
        self.counter = 0

    def snapshot(self):
        with self.lock:
            return dict(self.current) if self.current else None

    def start(self, name, label, fn, params):
        with self.lock:
            if self.current:
                raise Busy(dict(self.current))
            self.counter += 1
            task = {"id": f"t{self.counter}", "name": name, "label": label,
                    "started": time.strftime("%H:%M:%S"), "status": "running", "progress": None}
            self.current = task
        core.CANCEL.clear()
        BUS.publish("task_start", dict(task))
        threading.Thread(target=self._run, args=(task, fn, params), daemon=True, name=f"task-{name}").start()
        return dict(task)

    def _run(self, task, fn, params):
        writer = LogWriter()
        summary, error = {}, None
        activity(f"=== {task['label']} [{task['name']}] (ROM Tools {APP_VERSION})")
        try:
            with contextlib.redirect_stdout(writer), contextlib.redirect_stderr(writer):
                summary = fn(params) or {}
            task["status"] = "done"
        except core.Cancelled:
            task["status"] = "cancelled"
            writer.close_line()
            LogWriter._emit("⏹️  Stopped. Partial downloads are kept and resume next time.")
        except Exception as exc:  # report, never crash the server
            task["status"] = "error"
            error = str(exc) or exc.__class__.__name__
            writer.close_line()
            full = traceback.format_exc()
            activity(full)  # the whole traceback; the window shows the end of it
            for line in full.splitlines()[-6:]:
                LogWriter._emit(f"❌ {line}")
        finally:
            writer.close_line()
            with self.lock:
                self.current = None
            invalidate_caches()
            activity(f"=== {task['status']}{f': {error}' if error else ''}")
            BUS.publish("task_end", {"task": dict(task), "summary": summary, "error": error})
            BUS.publish("state_changed", {"what": ["state", "library", "queue", "backups"]})

    def on_core_event(self, event, data):
        if event == "task_progress":
            with self.lock:
                if self.current:
                    self.current["progress"] = {"done": data.get("done", 0), "total": data.get("total", 0)}
        if event == "state_changed":
            invalidate_caches()
        BUS.publish(event, data)


RUNNER = TaskRunner()
core.set_event_handler(RUNNER.on_core_event)


# --------------------------------------------------------------------------- #
# SD card inspection
# --------------------------------------------------------------------------- #
def sd_root_of(base_dir):
    root = os.path.dirname(os.path.abspath(base_dir).rstrip("\\/"))
    return root if root.endswith(os.sep) else root + os.sep


def volume_info(root):
    """(label, file system, cluster size) on Windows; Nones elsewhere."""
    if os.name != "nt":
        return None, None, None
    try:
        label = ctypes.create_unicode_buffer(261)
        fs = ctypes.create_unicode_buffer(261)
        ok = ctypes.windll.kernel32.GetVolumeInformationW(
            ctypes.c_wchar_p(root), label, 261, None, None, None, fs, 261)
        spc, bps = ctypes.c_ulong(), ctypes.c_ulong()
        free_c, total_c = ctypes.c_ulong(), ctypes.c_ulong()
        ok2 = ctypes.windll.kernel32.GetDiskFreeSpaceW(
            ctypes.c_wchar_p(root), ctypes.byref(spc), ctypes.byref(bps),
            ctypes.byref(free_c), ctypes.byref(total_c))
        cluster = spc.value * bps.value if ok2 else None
        return (label.value if ok else None), (fs.value if ok else None), cluster
    except Exception:
        return None, None, None


def installed_versions(root):
    twl = boot = None
    try:
        data = open(os.path.join(root, "_nds", "TWiLightMenu", "settings.srldr"), "rb").read()
        found = re.findall(rb"v\d+\.\d+\.\d+", data)
        twl = found[0].decode() if found else None
    except OSError:
        pass
    try:
        text = open(os.path.join(root, "_nds", "release-bootstrap.ver"), encoding="utf-8", errors="replace").read()
        m = re.search(r"v\d+\.\d+\.\d+", text)
        boot = m.group(0) if m else None
    except OSError:
        pass
    return twl, boot


def version_tuple(v):
    return tuple(int(x) for x in re.findall(r"\d+", v or ""))


_cheat_cache = {"key": None, "info": None}


def cheat_db_info(path):
    """Header + index of an R4 usrcheat.dat: name, date, games, {(code, crc)}."""
    try:
        st = os.stat(path)
    except OSError:
        return None
    key = (path, st.st_mtime, st.st_size)
    if _cheat_cache["key"] == key:
        return _cheat_cache["info"]
    info = parse_cheat_db(path)
    _cheat_cache.update(key=key, info=info)
    return info


def parse_cheat_db(path):
    with open(path, "rb") as fh:
        head = fh.read(0x100)
        if head[:12] != b"R4 CheatCode":
            raise ValueError("not an R4 cheat database (usrcheat.dat)")
        size = os.fstat(fh.fileno()).st_size
        entries, pairs = 0, set()
        while True:
            block = fh.read(16)
            if len(block) < 16:
                raise ValueError("cheat database index is truncated")
            code, crc, offset = struct.unpack("<4sIQ", block)
            if offset == 0:
                break
            if not 0 < offset < size:
                raise ValueError("cheat database index points outside the file")
            pairs.add((code.decode("latin-1"), crc))
            entries += 1
    name = head[0x10:0x4C].split(b"\0")[0].decode("utf-8", "replace").strip()
    m = re.search(r"\((\d{4})(\d{2})(\d{2})\)", name)
    date = f"{m.group(1)}-{m.group(2)}-{m.group(3)}" if m else None
    clean = re.sub(r"\s*\(\d{8}\)\s*$", "", name)
    return {"name": clean or "Cheat database", "date": date, "games": entries, "pairs": pairs}


def rom_header_crc(header512):
    """The CRC usrcheat.dat stores for a game: inverted CRC32 of the header."""
    return (zlib.crc32(header512) & 0xFFFFFFFF) ^ 0xFFFFFFFF


def load_cache():
    return core.load_json(CACHE_PATH, {})


def save_cache(data):
    core.save_json(CACHE_PATH, data)


# --------------------------------------------------------------------------- #
# Library scan (cached; invalidated after tasks)
# --------------------------------------------------------------------------- #
_lib_cache = {"time": 0, "base": None, "games": None}
_icon_cache = {}


def invalidate_caches():
    _lib_cache["time"] = 0


def read_ini_sections(path):
    parser = configparser.RawConfigParser(strict=False, delimiters=("=",), interpolation=None)
    parser.optionxform = str
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            parser.read_file(fh)
    except (OSError, configparser.Error):
        return {}
    return {section: dict(parser.items(section)) for section in parser.sections()}


def banner_title(path, header):
    try:
        offset = struct.unpack_from("<I", header, 0x68)[0]
        if not offset:
            return ""
        with open(path, "rb") as fh:
            fh.seek(offset + 0x340)  # English title, UTF-16LE, 0x100 bytes
            raw = fh.read(0x100)
        return raw.decode("utf-16-le", "ignore").split("\0")[0].strip()
    except (OSError, struct.error):
        return ""


def banner_icon_png(path):
    """32x32 PNG from the ROM banner (4bpp 8x8 tiles + BGR555 palette)."""
    from PIL import Image
    with open(path, "rb") as fh:
        header = fh.read(0x200)
        offset = struct.unpack_from("<I", header, 0x68)[0]
        if not offset:
            return None
        fh.seek(offset + 0x20)
        bitmap = fh.read(0x200)
        palette_raw = fh.read(0x20)
    if len(bitmap) < 0x200 or len(palette_raw) < 0x20:
        return None
    palette = []
    for i in range(16):
        c = struct.unpack_from("<H", palette_raw, i * 2)[0]
        r, g, b = (c & 31) * 255 // 31, ((c >> 5) & 31) * 255 // 31, ((c >> 10) & 31) * 255 // 31
        palette.append((r, g, b, 0 if i == 0 else 255))
    img = Image.new("RGBA", (32, 32))
    px = img.load()
    for tile in range(16):
        tx, ty = (tile % 4) * 8, (tile // 4) * 8
        for i in range(32):
            byte = bitmap[tile * 32 + i]
            y, x = i // 4, (i % 4) * 2
            px[tx + x, ty + y] = palette[byte & 0xF]
            px[tx + x + 1, ty + y] = palette[byte >> 4]
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


def scan_library(base_dir, token):
    now = time.monotonic()
    if _lib_cache["games"] is not None and _lib_cache["base"] == base_dir and now - _lib_cache["time"] < 15:
        return _lib_cache["games"]
    root = sd_root_of(base_dir)
    boxart_dir = core.default_boxart_dir(base_dir)
    try:
        boxart = {f.lower(): f for f in os.listdir(boxart_dir)}
    except OSError:
        boxart = {}
    cheats = None
    try:
        cheats = cheat_db_info(os.path.join(root, "_nds", "TWiLightMenu", "extras", "usrcheat.dat"))
    except ValueError:
        cheats = None
    extras = os.path.join(root, "_nds", "TWiLightMenu", "extras")
    played = read_ini_sections(os.path.join(extras, "timesplayed.ini"))
    recent = read_ini_sections(os.path.join(extras, "recentlyplayed.ini")).get("RECENT", {})

    games = []
    for folder in LIBRARY_FOLDERS:
        top = os.path.join(base_dir, folder)
        if not os.path.isdir(top):
            continue
        for dirpath, dirnames, filenames in os.walk(top):
            dirnames[:] = sorted(d for d in dirnames if d.lower() not in SKIP_DIRS and not d.startswith("."))
            rel_dir = os.path.relpath(dirpath, base_dir).replace("\\", "/")
            sd_dir = "sd:/" + os.path.relpath(dirpath, root).replace("\\", "/")
            plays = {k.lower(): v for k, v in played.get(sd_dir, {}).items()}
            recent_list = [x for x in recent.get(sd_dir, "").split(":") if x]
            for name in sorted(filenames):
                if not name.lower().endswith(ROM_EXTS):
                    continue
                path = os.path.join(dirpath, name)
                try:
                    with open(path, "rb") as fh:
                        header = fh.read(0x200)
                    size = os.path.getsize(path)
                except OSError:
                    continue
                official = bool(core.OFFICIAL_DUMP.search(name))
                code = core.nds_game_code(path)
                stem = os.path.splitext(name)[0]
                tags, _ = core.release_tags(name)
                art = boxart.get(f"{name}.png".lower()) or (boxart.get(f"{code}.png".lower()) if code and official else None)
                save_path = next((p for p in (os.path.join(dirpath, "saves", stem + ".sav"),
                                              os.path.join(dirpath, stem + ".sav")) if os.path.isfile(p)), None)
                save = {"exists": False}
                if save_path:
                    st = os.stat(save_path)
                    save = {"exists": True, "size": st.st_size, "modified": stamp_to_hm(st.st_mtime)}
                gid = f"{rel_dir}/{name}"
                try:
                    times = int(plays.get(name.lower(), 0))
                except ValueError:
                    times = 0
                games.append({
                    "id": gid,
                    "file": name,
                    "folder": rel_dir,
                    "title": core.no_intro_title(name) if official else stem,
                    "banner_title": banner_title(path, header),
                    "code": code if official else (code or None),
                    "regions": core.release_regions(name) if official else [],
                    "tags": tags[1:] if official else tags,
                    "size": size,
                    "homebrew": not official,
                    "boxart_url": f"/api/boxart/{quote(art)}?token={token}" if art else None,
                    "icon_url": f"/api/icon?id={quote(gid)}&token={token}",
                    "save": save,
                    "cheats": bool(cheats and code and (code, rom_header_crc(header)) in cheats["pairs"]),
                    "played": times,
                    "recent_rank": (recent_list.index(name) + 1) if name in recent_list else None,
                    "_path": path,
                })
    _lib_cache.update(time=now, base=base_dir, games=games)
    return games


def wifi_library_games(s, token):
    """The DSi's games (from the last Wi-Fi scan) in the same shape as the card Library."""
    lib = load_cache().get("wifi_library") or {}
    if lib.get("host") != s["wifi_host"]:
        return []
    history = lib.get("history") or {}
    played, recent = {}, {}
    with tempfile.TemporaryDirectory(prefix="romtools-ini-") as work:
        for name, store in (("timesplayed.ini", played), ("recentlyplayed.ini", recent)):
            path = os.path.join(work, name)
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(history.get(name, ""))
            store.update(read_ini_sections(path))
    recent = recent.get("RECENT", {})
    try:
        covers = set(os.listdir(wifi.COVER_DIR))
    except OSError:
        covers = set()
    out = []
    for g in lib.get("games", []):
        d = g.get("dir") or os.path.dirname(g["path"])
        drive, _, rest = d.lstrip("/").partition("/")
        sd_dir = f"{drive}:/{rest}"
        plays = {k.lower(): v for k, v in played.get(sd_dir, {}).items()}
        recent_list = [x for x in recent.get(sd_dir, "").split(":") if x]
        try:
            times = int(plays.get(g["file"].lower(), 0))
        except ValueError:
            times = 0
        tags, _ = core.release_tags(g["file"])
        official = not g["homebrew"]
        cover = g.get("cover") if g.get("cover") in covers else None
        out.append({
            "id": g["path"], "file": g["file"], "folder": g["folder"], "path": g["path"],
            "title": g["title"], "banner_title": "", "code": g.get("code"),
            "regions": core.release_regions(g["file"]) if official else [],
            "tags": tags[1:] if official else tags, "size": g["size"], "homebrew": g["homebrew"],
            "boxart_url": f"/api/boxart/{quote(cover)}?token={token}" if cover else None,
            "icon_url": None, "save": {"exists": bool(g["save"])}, "cheats": False,
            "played": times, "recent_rank": (recent_list.index(g["file"]) + 1) if g["file"] in recent_list else None,
            "remote": True,
        })
    return out


def public_game(g):
    return {k: v for k, v in g.items() if not k.startswith("_")}


# --------------------------------------------------------------------------- #
# State
# --------------------------------------------------------------------------- #
def build_state(token):
    settings = load_settings()
    base = settings["base_dir"]
    root = sd_root_of(base)
    present = os.path.isdir(base)
    cache = load_cache()
    sd = {"present": present, "root": root, "label": None, "fs": None, "cluster": None,
          "total": None, "free": None, "twilight": None, "bootstrap": None,
          "cheats": {"installed": False}, "gba_bios": False,
          "boxart_dir": core.default_boxart_dir(base)}
    counts = {"games": 0, "homebrew": 0, "saves": 0, "boxart_have": 0, "boxart_missing": 0,
              "cheats_covered": 0, "queue_pending": 0, "queue_installed": 0, "queue_unmatched": 0,
              "backups": 0, "last_backup": None, "library_size": 0}
    if present:
        label, fs, cluster = volume_info(root)
        usage = shutil.disk_usage(root)
        twl, boot = installed_versions(root)
        latest = cache.get("latest", {})
        sd.update(label=label, fs=fs, cluster=cluster, total=usage.total, free=usage.free,
                  twilight={"installed": twl, "latest": latest.get("twilight"),
                            "update": bool(twl and latest.get("twilight")
                                           and version_tuple(latest["twilight"]) > version_tuple(twl))},
                  bootstrap={"installed": boot, "latest": latest.get("bootstrap"),
                             "update": bool(boot and latest.get("bootstrap")
                                            and version_tuple(latest["bootstrap"]) > version_tuple(boot))},
                  gba_bios=any(os.path.isfile(os.path.join(root, *p.split("/")))
                               for p in ("_gba/bios.bin", "bios.bin")))
        try:
            info = cheat_db_info(os.path.join(root, "_nds", "TWiLightMenu", "extras", "usrcheat.dat"))
            if info:
                sd["cheats"] = {"installed": True, "name": info["name"], "date": info["date"], "games": info["games"]}
        except ValueError as exc:
            sd["cheats"] = {"installed": False, "error": str(exc)}
        games = scan_library(base, token)
        official = [g for g in games if not g["homebrew"]]
        counts.update(
            games=len(official), homebrew=len(games) - len(official),
            boxart_have=sum(1 for g in games if g["boxart_url"]),
            boxart_missing=sum(1 for g in official if not g["boxart_url"]),
            cheats_covered=sum(1 for g in games if g["cheats"]),
            library_size=sum(g["size"] for g in games))
        try:
            _r, files = core.collect_backup_files(base)
            counts["saves"] = sum(1 for rel in files if rel.lower().endswith(core.SAVE_EXTS))
        except OSError:
            pass
    target = storage_target(settings)
    if target == "wifi":
        lib = cache.get("wifi_library") or {}
        if lib.get("host") == settings["wifi_host"]:
            items = lib.get("games", [])
            official = [g for g in items if not g["homebrew"]]
            counts.update(games=len(official), homebrew=len(items) - len(official),
                          saves=sum(1 for g in items if g["save"]),
                          boxart_have=sum(1 for g in items if g["boxart"]),
                          boxart_missing=sum(1 for g in official if not g["boxart"]),
                          library_size=sum(g["size"] for g in items))
    entries = core.load_json(core.MANIFEST_PATH, {"entries": []}).get("entries", [])
    counts["queue_pending"] = sum(1 for e in entries if e.get("status") == "pending")
    counts["queue_installed"] = sum(1 for e in entries if e.get("status") == "sorted")
    counts["queue_unmatched"] = sum(1 for e in entries if e.get("status") == "no-match")
    backups = core.list_backups(core.BACKUP_DIR)
    counts["backups"] = len(backups)
    if backups:
        counts["last_backup"] = backup_created(backups[-1])
    systems = [{"code": code, "name": s.name, "folder": s.folder,
                "wikipedia": code in core.WIKI_LISTS, "lolroms": code in core.LOLROMS_PATHS}
               for code, s in core.SYSTEMS.items()]
    wstat = cache.get("wifi", {})
    same_host = wstat.get("host") == settings["wifi_host"]
    staged, staged_size = wifi.staged_summary()
    wlib = cache.get("wifi_library") or {}
    wifi_state = {"configured": bool(settings["wifi_host"]), "host": settings["wifi_host"] or None,
                  "port": settings["wifi_port"],
                  "online": wstat.get("online") if same_host else None,
                  "checked": wstat.get("checked") if same_host else None,
                  "staged": staged, "staged_size": staged_size,
                  "last_scan": wlib.get("scanned") if wlib.get("host") == settings["wifi_host"] else None}
    return {"app": {"name": APP_NAME, "version": APP_VERSION}, "settings": settings, "sd": sd,
            "wifi": wifi_state, "target": target,
            "counts": counts, "task": RUNNER.snapshot(), "systems": systems,
            "region_choices": core.REGION_CHOICES, "source_choices": core.LIST_SOURCES}


def backup_created(path):
    m = re.search(r"saves-(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})(\d{2})", os.path.basename(path))
    return f"{m.group(1)} {m.group(2)}:{m.group(3)}" if m else stamp_to_hm(os.path.getmtime(path))


# --------------------------------------------------------------------------- #
# Tasks
# --------------------------------------------------------------------------- #
def task_list(p):
    s = load_settings()
    systems = [c for c in (core.resolve_system(x) for x in (p.get("systems") or s["systems"])) if c]
    if not systems:
        raise ValueError("Pick at least one system")
    source = p.get("source") or s["source"]
    region = (p.get("region") or s["region"]).upper()
    raw_max = str(p.get("max") or s["max"]).lower()
    max_n = None if raw_max in ("all", "0") else int(raw_max)
    save_settings({"systems": systems, "source": source, "region": region, "max": raw_max})
    extra = wifi_owned(s, systems) if storage_target(s) == "wifi" else None
    report = core.build_list(systems, max_n, region, s["base_dir"], source, extra_have=extra)
    return {"queued": len(report.queued), "duplicate": len(report.duplicate), "have": len(report.have),
            "region": len(report.region), "unmatched": len(report.unmatched), "errors": len(report.errors)}


def wifi_owned(s, systems):
    """Games already on the DSi, per system: read over Wi-Fi, or from the last scan if it's offline."""
    try:
        with wifi.Session(s) as session:
            print("📶 Checking which games are already on the DSi...")
            return wifi.remote_have(session, systems)
    except scp.ScpDSError as exc:
        print(f"   ⚠️  {exc}")
        print("   Using the DSi's game list from the last scan instead.")
        lib = load_cache().get("wifi_library") or {}
        have = {}
        for system in systems:
            folder = core.SYSTEMS[system].folder
            have[system] = {core.norm_title(os.path.splitext(g["file"])[0])
                            for g in lib.get("games", []) if g["folder"].split("/")[0] == folder}
        return have


# --------------------------------------------------------------------------- #
# lolroms search (Discover page)
# --------------------------------------------------------------------------- #
class LolromsSearch:
    """Keeps each system's lolroms listing for a while, so searching again is
    instant (a listing is up to a few MB and takes a few seconds to fetch)."""
    TTL = 6 * 3600

    def __init__(self):
        self.lock = threading.Lock()
        self.client = None
        self.fetched = {}  # system -> time

    def listing(self, system):
        with self.lock:
            if self.client is None:
                self.client = core.Lolroms()
                self.client.quiet = True  # don't print into a running task's log
            if time.time() - self.fetched.get(system, 0) > self.TTL:
                self.client._listing_cache.pop(system, None)
                self.fetched.pop(system, None)
            index = self.client.listing(system)
            if index is not None and system not in self.fetched:
                self.fetched[system] = time.time()
            return index, self.client.sizes


LOL_SEARCH = LolromsSearch()


def owned_titles(s, system):
    """Normalized titles of the system's games on the card (or on the DSi when it stands in)."""
    target = storage_target(s)
    folder = core.SYSTEMS[system].folder
    if target == "card":
        return core.local_index(os.path.join(s["base_dir"], folder))
    if target == "wifi":
        lib = load_cache().get("wifi_library") or {}
        return {core.norm_title(os.path.splitext(g["file"])[0])
                for g in lib.get("games", []) if g["folder"].split("/")[0] == folder}
    return set()


def lolroms_search(system, query):
    system = core.resolve_system(system or "") or ""
    if system not in core.LOLROMS_PATHS:
        raise ApiError(400, "lolroms has no folder for that system")
    query = (query or "").strip()
    if len(core.norm_title(query)) < 2:
        raise ApiError(400, "Type at least 2 letters")
    try:
        index, sizes = LOL_SEARCH.listing(system)
    except requests.RequestException as exc:
        raise ApiError(502, f"Couldn't reach lolroms.com: {exc}")
    except RuntimeError as exc:
        raise ApiError(502, str(exc))
    hits, more = core.search_listing(index, query)
    s = load_settings()
    have = owned_titles(s, system)
    queued = {e["id"]: e.get("status") for e in
              core.load_json(core.MANIFEST_PATH, {"entries": []}).get("entries", [])}
    results = []
    for filename, url in hits:
        title = core.no_intro_title(filename)
        status = queued.get(f"lol:{system}:{filename}")
        results.append({
            "file": filename, "url": url, "title": title, "system": system,
            "regions": core.release_regions(filename),
            "tags": core.release_tags(filename)[0][1:],
            "size": sizes.get(filename, ""),
            "unusual": bool(core.release_score(filename)[0]),  # beta, demo, prototype, bad dump...
            "have": core.norm_title(title) in have,
            "queued": status == "pending", "installed": status == "sorted",
        })
    return {"system": system, "query": query, "results": results, "more": more}


def task_download(p):
    s = load_settings()
    dry = bool(p.get("dry_run"))
    if dry and storage_target(s) == "wifi":  # no card here: match against what's on the DSi
        systems = [c for c in (core.resolve_system(x) for x in (p.get("systems") or [])) if c] or None
        entries = core.load_json(core.MANIFEST_PATH, {"entries": []}).get("entries", [])
        wanted = sorted({e["system"] for e in entries if e.get("status") not in core.DONE_STATUSES})
        return core.download_queue(os.path.join(wifi.STAGING_DIR, "roms"), True, systems=systems,
                                   max_games=int(p.get("max") or 0) or None, dry_run=True,
                                   extra_have=wifi_owned(s, wanted))
    if s["auto_backup"] and not dry and os.path.isdir(s["base_dir"]):
        print("💾 Backing up saves before downloading (skipped if nothing changed)...")
        core.backup_saves(s["base_dir"])
    systems = [c for c in (core.resolve_system(x) for x in (p.get("systems") or [])) if c] or None
    return core.download_queue(s["base_dir"], s["delete_archives"], systems=systems,
                               max_games=int(p.get("max") or 0) or None, dry_run=dry,
                               connections=s["connections"], boxart_after=s["boxart_after_download"])


def task_boxart(p):
    s = load_settings()
    result = core.fetch_boxart(s["base_dir"])
    if result is None:
        raise RuntimeError("TWiLight Menu++ folder not found on the SD card")
    added, had, missing, skipped = result
    return {"added": len(added), "had": len(had), "missing": len(missing), "skipped": len(skipped)}


def task_backup(p):
    s = load_settings()
    before = set(core.list_backups(core.BACKUP_DIR))
    path = core.backup_saves(s["base_dir"], core.BACKUP_DIR, 0, bool(p.get("force")))
    if not path:
        raise RuntimeError("No saves found, or the SD card is not connected")
    with zipfile.ZipFile(path) as zf:
        files = len([n for n in zf.namelist() if n != "backup-manifest.json"])
    return {"file": os.path.basename(path), "skipped_unchanged": path in before, "files": files}


def safe_member(name):
    clean = name.replace("\\", "/")
    return not (clean.startswith("/") or re.match(r"^[A-Za-z]:", clean) or ".." in clean.split("/"))


def task_restore(p):
    s = load_settings()
    name = os.path.basename(p.get("backup") or "")
    path = os.path.join(core.BACKUP_DIR, name)
    wanted = list(p.get("files") or [])
    if not os.path.isfile(path) or not wanted:
        raise ValueError("Choose a backup and at least one file")
    root = sd_root_of(s["base_dir"])
    if not os.path.isdir(s["base_dir"]):
        raise RuntimeError("SD card is not connected")
    print("💾 Safety backup of the current saves first...")
    safety = core.backup_saves(s["base_dir"], core.BACKUP_DIR, 0, True)
    restored = 0
    with zipfile.ZipFile(path) as zf:
        names = set(zf.namelist())
        for rel in wanted:
            core.check_cancel()
            if rel not in names or rel == "backup-manifest.json" or not safe_member(rel):
                print(f"⚠️  Skipped {rel} (not in this backup)")
                continue
            dst = os.path.join(root, *rel.split("/"))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            tmp = dst + ".restoring"
            with zf.open(rel) as src, open(tmp, "wb") as out:
                shutil.copyfileobj(src, out)
            os.replace(tmp, dst)
            restored += 1
            print(f"✅ Restored {rel}")
    return {"restored": restored, "safety_backup": os.path.basename(safety) if safety else None}


def task_sort(p):
    s = load_settings()
    downloads = os.path.abspath(p.get("downloads") or s["downloads"])
    if not os.path.isdir(downloads):
        raise ValueError(f"Downloads folder not found: {downloads}")
    if p.get("downloads"):
        save_settings({"downloads": downloads})
    return core.sort_downloads(downloads, s["base_dir"], s["delete_archives"], bool(p.get("dry_run")))


def task_cheats_install(p):
    s = load_settings()
    src = os.path.abspath(p.get("path") or "")
    if not os.path.isfile(src):
        raise ValueError("Choose a usrcheat.dat file or a .zip that contains one")
    root = sd_root_of(s["base_dir"])
    extras = os.path.join(root, "_nds", "TWiLightMenu", "extras")
    if not os.path.isdir(extras):
        raise RuntimeError("TWiLight Menu++ extras folder not found on the SD card")
    work = tempfile.mkdtemp(prefix="romtools-cheats-")
    try:
        candidate, db = prepare_cheat_db(src, work)
        target = os.path.join(extras, "usrcheat.dat")
        if os.path.isfile(target):
            keep = os.path.join(CLEANUP_DIR, time.strftime("%Y-%m-%d"), "usrcheat.dat.previous")
            os.makedirs(os.path.dirname(keep), exist_ok=True)
            shutil.copy2(target, keep)
            print(f"💾 Previous database saved to {keep}")
        tmp = target + ".installing"
        shutil.copyfile(candidate, tmp)
        if file_sha(tmp) != file_sha(candidate):
            os.remove(tmp)
            raise RuntimeError("copy to the SD card did not verify")
        os.replace(tmp, target)
        print(f"✅ Installed to {target}")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    invalidate_caches()
    games = scan_library(s["base_dir"], "")
    return {"name": db["name"], "date": db["date"], "games": db["games"],
            "covered": sum(1 for g in games if g["cheats"])}


def prepare_cheat_db(src, work):
    """usrcheat.dat (or a zip holding one) -> (checked local path, header info)."""
    candidate = src
    if src.lower().endswith(".zip"):
        with zipfile.ZipFile(src) as zf:
            members = [i for i in zf.infolist() if i.filename.lower().endswith("usrcheat.dat")]
            if not members:
                raise ValueError("That zip has no usrcheat.dat in it")
            info = members[0]
            candidate = os.path.join(work, "usrcheat.dat")
            print(f"📦 Extracting {info.filename} ({info.file_size / 1048576:,.1f} MB)...")
            with zf.open(info) as fin, open(candidate, "wb") as fout:
                shutil.copyfileobj(fin, fout, 1 << 20)
            if zlib.crc32(open(candidate, "rb").read()) & 0xFFFFFFFF != info.CRC:
                raise ValueError("usrcheat.dat failed its checksum inside the zip")
    db = parse_cheat_db(candidate)
    print(f"✅ Valid cheat database: {db['name']} ({db['date'] or 'no date'}), {db['games']:,} games")
    return candidate, db


def file_sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def task_check_updates(p):
    found = {}
    for key, repo in (("twilight", "DS-Homebrew/TWiLightMenu"), ("bootstrap", "DS-Homebrew/nds-bootstrap")):
        res = requests.get(f"https://api.github.com/repos/{repo}/releases/latest",
                           headers={"User-Agent": "rom-tools", "Accept": "application/vnd.github+json"},
                           timeout=20)
        res.raise_for_status()
        found[key] = res.json().get("tag_name")
        print(f"🔎 {repo}: latest {found[key]}")
    cache = load_cache()
    cache["latest"] = dict(found, checked=now_hm())
    save_cache(cache)
    return found


_findings = {}


def task_tidy_scan(p):
    s = load_settings()
    base = s["base_dir"]
    root = sd_root_of(base)
    if not os.path.isdir(base):
        raise RuntimeError("SD card is not connected")
    findings = []

    def add(kind, path, detail, recommended, size=0):
        rel = os.path.relpath(path, root).replace("\\", "/") if path.startswith(root) else path
        findings.append({"id": f"f{len(findings) + 1}", "kind": kind, "path": rel, "detail": detail,
                         "size": size, "recommended": recommended, "_abs": path})

    for dirpath, dirnames, filenames in os.walk(base, topdown=False):
        rel = os.path.relpath(dirpath, base).replace("\\", "/")
        depth = 0 if rel == "." else rel.count("/") + 1
        names = set(os.listdir(dirpath))
        for name in filenames:
            path = os.path.join(dirpath, name)
            low = name.lower()
            size = os.path.getsize(path)
            if re.fullmatch(r"place .+ here", low) and size < 4096:
                add("placeholder", path, "TWiLight placeholder file", True, size)
            elif low.endswith(core.SAVE_EXTS):
                stem = os.path.splitext(name)[0]
                rom_dir = os.path.dirname(dirpath) if os.path.basename(dirpath).lower() == "saves" else dirpath
                try:
                    roms = {os.path.splitext(f)[0] for f in os.listdir(rom_dir)
                            if not f.lower().endswith(core.SAVE_EXTS)}
                except OSError:
                    roms = set()
                if stem not in roms:
                    add("orphan_save", path, "Save with no matching game next to it", False, size)
            elif low.endswith((".zip", ".7z", ".rar")) and rel.split("/")[0] in ("nds", "dsi"):
                add("stray_archive", path, "Archive in a DS folder (TWiLight can't open it)", True, size)
            elif low.endswith((".part", ".tmp", ".installing", ".restoring")):
                add("partial_download", path, "Leftover temporary file", True, size)
        # Top-level folders are TWiLight's system folders (empty is normal), so
        # only nested empty folders are clutter.
        if depth >= 2 and not names and os.path.basename(dirpath).lower() != "saves":
            add("empty_folder", dirpath, "Empty folder", True)
    staging = core.DOWNLOAD_DIR
    if os.path.isdir(staging):
        for name in os.listdir(staging):
            path = os.path.join(staging, name)
            if os.path.isfile(path):
                add("partial_download", path, "Unfinished download on this PC (resumes if kept)", False,
                    os.path.getsize(path))
    _findings.clear()
    _findings.update({f["id"]: f for f in findings})
    print(f"🔎 Found {len(findings)} item(s) worth a look")
    return {"findings": [{k: v for k, v in f.items() if k != "_abs"} for f in findings]}


def task_tidy_apply(p):
    ids = list(p.get("ids") or [])
    if not ids:
        raise ValueError("Nothing selected")
    folder = os.path.join(CLEANUP_DIR, time.strftime("%Y-%m-%d"))
    log_lines, moved = [], 0
    for fid in ids:
        f = _findings.get(fid)
        if not f:
            continue
        path = f["_abs"]
        try:
            if f["kind"] == "empty_folder":
                if os.path.isdir(path) and not os.listdir(path):
                    os.rmdir(path)
                    log_lines.append(f"removed empty folder  {f['path']}")
                    moved += 1
                    print(f"✅ {log_lines[-1]}")
                continue
            if not os.path.isfile(path):
                continue
            if path.startswith(core.DOWNLOAD_DIR):
                os.remove(path)
                log_lines.append(f"deleted unfinished download  {f['path']}")
                moved += 1
                print(f"✅ {log_lines[-1]}")
                continue
            dst = os.path.join(folder, *f["path"].split("/"))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            if os.path.exists(dst):
                dst += f".{int(time.time())}"
            shutil.copy2(path, dst)
            if os.path.getsize(dst) != os.path.getsize(path):
                raise OSError("backup copy has the wrong size")
            os.remove(path)
            log_lines.append(f"backed up + removed  {f['path']}")
            moved += 1
        except OSError as exc:
            print(f"⚠️  {f['path']}: {exc}")
        else:
            print(f"✅ {log_lines[-1]}")
    if log_lines:
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, "cleanup-log.txt"), "a", encoding="utf-8") as fh:
            fh.write(f"Tidy-up {now_hm()}\n" + "\n".join(log_lines) + "\n")
    for fid in ids:
        _findings.pop(fid, None)
    return {"moved": moved, "folder": folder}


def task_delete_games(p):
    s = load_settings()
    base = s["base_dir"]
    ids = list(p.get("ids") or [])
    keep_saves = p.get("keep_saves", True)
    folder = os.path.join(REMOVED_DIR, time.strftime("%Y-%m-%d"))
    moved = 0
    games = {g["id"]: g for g in scan_library(base, "")}
    for gid in ids:
        core.check_cancel()
        g = games.get(gid)
        if not g:
            print(f"⚠️  Not found: {gid}")
            continue
        items = [g["_path"]]
        if not keep_saves:
            stem = os.path.splitext(g["file"])[0]
            folder_of_game = os.path.dirname(g["_path"])
            items += [q for q in (os.path.join(folder_of_game, "saves", stem + ".sav"),
                                  os.path.join(folder_of_game, stem + ".sav")) if os.path.isfile(q)]
        for path in items:
            rel = os.path.relpath(path, base)
            dst = os.path.join(folder, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            if os.path.exists(dst):
                dst += f".{int(time.time())}"
            print(f"📤 Moving {rel} to this PC...")
            shutil.move(path, dst)
            moved += 1
        print(f"✅ Removed from card: {g['file']}")
    invalidate_caches()
    return {"moved": moved, "folder": folder}


# --------------------------------------------------------------------------- #
# Wireless (scpDS) tasks
# --------------------------------------------------------------------------- #
def set_wifi_status(online, host=None):
    cache = load_cache()
    cache["wifi"] = {"online": online, "checked": now_hm(), "host": host or load_settings()["wifi_host"]}
    save_cache(cache)


def wifi_guard(fn):
    """Records online/offline for the status pill around a Wi-Fi task."""
    def run(p):
        try:
            result = fn(p)
        except scp.ScpDSError:
            set_wifi_status(False)
            raise
        set_wifi_status(True)
        return result
    return run


def task_wifi_discover(p):
    s = load_settings()
    print(f"🔎 Looking for scpDS on your network (port {s['wifi_port']})...")
    nets = scp.local_networks()
    for net, own in nets:
        print(f"   scanning {net} (this PC is {own})")
    found = scp.discover(s["wifi_port"], extra_hosts=[s["wifi_host"]])
    if not found:
        set_wifi_status(False)
        raise scp.ScpDSError("No DSi running scpDS found. Open scpDS on the DSi (lid open), make sure "
                             "it shows an IP address and is on the same Wi-Fi, then try again.")
    for host in found:
        print(f"   ✅ scpDS at {host}")
    if len(found) == 1:
        save_settings({"wifi_host": found[0]})
        set_wifi_status(True, found[0])
    return {"found": [{"host": h, "port": s["wifi_port"]} for h in found]}


@wifi_guard
def task_wifi_check(p):
    s = load_settings()
    with scp.ScpDS(s["wifi_host"], s["wifi_port"], s["wifi_user"], s["wifi_pass"], timeout=8) as c:
        ms = c.ping()
        kind = "scpDS" if c.is_scpds else "an FTP server (not scpDS?)"
        print(f"✅ Connected to {kind} at {s['wifi_host']}:{s['wifi_port']} ({ms:.0f} ms)")
    return {"online": True, "latency_ms": round(ms)}


def refresh_wifi_library(session, s):
    """Reads the DSi's games, saves, covers and play history into the app cache."""
    codes = load_cache().get("wifi_codes", {})
    games, saves, boxart = session.run(lambda c: wifi.list_remote_games(c, session.root))
    try:
        wifi.fill_codes(session, games, codes)
    finally:
        cache = load_cache()
        cache["wifi_codes"] = codes
        save_cache(cache)
    items = wifi.describe_games(games, saves, boxart, codes)
    wifi.fetch_covers(session, items)
    history = wifi.read_play_history(session)
    cache = load_cache()
    cache["wifi_library"] = {"scanned": now_hm(), "host": s["wifi_host"], "root": session.root,
                             "games": items, "history": history}
    save_cache(cache)
    return items


@wifi_guard
def task_wifi_scan(p):
    s = load_settings()
    with wifi.Session(s) as session:
        items = refresh_wifi_library(session, s)
    summary = {"games": len(items), "saves": sum(1 for g in items if g["save"]),
               "missing_boxart": sum(1 for g in items if not g["boxart"] and not g["homebrew"])}
    print(f"✅ DSi has {summary['games']} game(s), {summary['saves']} with saves")
    return summary


@wifi_guard
def task_wifi_send(p):
    s = load_settings()
    staging_roms = os.path.join(wifi.STAGING_DIR, "roms")
    os.makedirs(os.path.join(wifi.STAGING_DIR, "_nds", "TWiLightMenu", "boxart"), exist_ok=True)
    os.makedirs(staging_roms, exist_ok=True)
    systems = [c for c in (core.resolve_system(x) for x in (p.get("systems") or [])) if c] or None
    summary = {"sent": 0, "bytes": 0, "owned": 0, "missing": 0, "failed": 0, "staged_left": 0}
    with wifi.Session(s) as session:
        if s["auto_backup"]:
            cache = load_cache()
            ago = time.time() - float(cache.get("wifi_autobackup_at") or 0)
            if ago < WIFI_BACKUP_EVERY:
                when = "less than an hour" if ago < 3600 else f"{round(ago / 3600)} h"
                print(f"💾 The DSi's saves were backed up {when} ago; "
                      "the automatic backup runs once a day (Saves → Back up now any time).")
            else:
                print("💾 Backing up the DSi's saves first (once a day; skipped if nothing changed)...")
                try:
                    wifi.backup_over_wifi(s)
                    cache = load_cache()
                    cache["wifi_autobackup_at"] = time.time()
                    save_cache(cache)
                except scp.ScpDSError as exc:
                    print(f"   ⚠️  Backup skipped: {exc}")
        # Games already on the DSi count as owned, so they're not downloaded again.
        entries = core.load_json(core.MANIFEST_PATH, {"entries": []}).get("entries", [])
        wanted = {e["system"] for e in entries if e.get("status") not in core.DONE_STATUSES}
        remote_have = {}
        for system in wanted:
            folder = posixpath_join(session.root, "roms", core.SYSTEMS[system].folder)
            names = session.run(lambda c: c.listdir(folder))
            remote_have[system] = {core.norm_title(os.path.splitext(f["name"])[0]) for f in names if f["type"] == "file"}
        if wanted:
            result = core.download_queue(staging_roms, True, systems=systems,
                                         max_games=int(p.get("max") or 0) or None,
                                         connections=s["connections"], boxart_after=False,
                                         extra_have=remote_have)
            summary.update(owned=result["owned"], missing=result["missing"], failed=result["failed"])
            if s["boxart_after_download"] and result["installed"]:
                core.fetch_boxart(staging_roms, os.path.join(wifi.STAGING_DIR, "_nds", "TWiLightMenu", "boxart"),
                                  quiet=True)
        count, size = wifi.staged_summary()
        if count:
            print(f"📶 Sending {count} file(s), {core.human_size(size)}, to the DSi over Wi-Fi "
                  f"(about {max(1, round(size / 700_000 / 60))} min)...")
        sent, nbytes, failed = wifi.send_staged(session)
        if sent:
            try:
                refresh_wifi_library(session, s)
            except scp.ScpDSError as exc:
                print(f"   ⚠️  Couldn't refresh the DSi's game list: {exc}")
    summary.update(sent=sent, bytes=nbytes, failed=summary["failed"] + failed,
                   staged_left=wifi.staged_summary()[0])
    return summary


def posixpath_join(*parts):
    import posixpath
    return posixpath.join(*parts)


@wifi_guard
def task_wifi_upload(p):
    s = load_settings()
    paths = [os.path.abspath(x) for x in (p.get("paths") or []) if x]
    dest = (p.get("dest") or f"{s['wifi_root']}/roms/nds").rstrip("/")
    if not paths:
        raise ValueError("Choose at least one file")
    if not dest.startswith(("/sd", "/fat")):
        raise ValueError("The destination must start with /sd or /fat")
    sent = nbytes = 0
    with wifi.Session(s) as session:
        for index, path in enumerate(paths):
            core.check_cancel()
            core.emit("task_progress", done=index, total=len(paths))
            if not os.path.isfile(path):
                print(f"⚠️  Not a file: {path}")
                continue
            name = os.path.basename(path)
            target = f"{dest}/{name}"
            core.emit("item", kind="wifi", key=target, title=name, system="", state="sending", detail=target)
            nbytes += session.run(lambda c: c.upload(path, target, label=name))
            sent += 1
            core.emit("item", kind="wifi", key=target, title=name, system="", state="sent", detail=target)
            print(f"✅ Sent {name} → {target}")
    return {"sent": sent, "bytes": nbytes}


@wifi_guard
def task_wifi_sort(p):
    s = load_settings()
    downloads = os.path.abspath(p.get("downloads") or s["downloads"])
    if not os.path.isdir(downloads):
        raise ValueError(f"Downloads folder not found: {downloads}")
    staging_roms = os.path.join(wifi.STAGING_DIR, "roms")
    os.makedirs(staging_roms, exist_ok=True)
    dry = bool(p.get("dry_run"))
    result = core.sort_downloads(downloads, staging_roms, s["delete_archives"], dry)
    if dry or not result.get("sorted"):
        return result
    with wifi.Session(s) as session:
        count, size = wifi.staged_summary()
        print(f"📶 Sending {count} file(s), {core.human_size(size)}, to the DSi over Wi-Fi...")
        sent, nbytes, failed = wifi.send_staged(session)
        if sent:
            refresh_wifi_library(session, s)
    result.update(sent=sent, bytes=nbytes, failed=result.get("failed", 0) + failed,
                  staged_left=wifi.staged_summary()[0])
    return result


@wifi_guard
def task_wifi_backup(p):
    return wifi.backup_over_wifi(load_settings(), bool(p.get("force")))


@wifi_guard
def task_wifi_restore(p):
    return wifi.restore_over_wifi(load_settings(), p.get("backup"), list(p.get("files") or []))


@wifi_guard
def task_wifi_boxart(p):
    cache = load_cache()
    codes = cache.setdefault("wifi_codes", {})
    try:
        result = wifi.boxart_over_wifi(load_settings(), codes)
    finally:
        cache = load_cache()
        cache["wifi_codes"] = codes
        save_cache(cache)
    if result.get("added"):
        s = load_settings()
        with wifi.Session(s) as session:
            refresh_wifi_library(session, s)
    return result


@wifi_guard
def task_wifi_cheats(p):
    s = load_settings()
    src = os.path.abspath(p.get("path") or "")
    if not os.path.isfile(src):
        raise ValueError("Choose a usrcheat.dat file or a .zip that contains one")
    work = tempfile.mkdtemp(prefix="romtools-cheats-")
    try:
        candidate, db = prepare_cheat_db(src, work)
        with wifi.Session(s) as session:
            dest = f"{session.root}/_nds/TWiLightMenu/extras/usrcheat.dat"
            print(f"📶 Sending usrcheat.dat ({core.human_size(os.path.getsize(candidate))}) to {dest}...")
            session.run(lambda c: c.upload(candidate, dest, label="usrcheat.dat"))
        print("✅ Cheat database installed on the DSi")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return {"name": db["name"], "date": db["date"], "games": db["games"]}


# --------------------------------------------------------------------------- #
# File manager (the Files page): the SD card in this PC, or the DSi over Wi-Fi
# --------------------------------------------------------------------------- #
def with_fs(src, fn):
    s = load_settings()
    if src == "card":
        return fn(fm.open_card(s["base_dir"]))
    if src != "dsi":
        raise ValueError("Choose the SD card or the DSi")
    try:
        with wifi.Session(s) as session:
            result = fn(fm.DsiFS(session))
    except scp.ScpDSError:
        set_wifi_status(False)
        raise
    set_wifi_status(True)
    return result


def fs_paths(p):
    return [fm.clean_rel(x) for x in (p.get("paths") or []) if fm.clean_rel(x)]


def task_files_mkdir(p):
    rel = fm.clean_rel(posixpath_join(fm.clean_rel(p.get("path")), fm.check_name(p.get("name"))))
    with_fs(p.get("src"), lambda f: f.mkdir(rel))
    print(f"✅ New folder /{rel}")
    return {"path": rel}


def task_files_rename(p):
    rel, name = fm.clean_rel(p.get("path")), fm.check_name(p.get("name"))
    if not rel:
        raise ValueError("Choose something to rename")
    with_fs(p.get("src"), lambda f: f.rename(rel, name))
    print(f"✅ Renamed /{rel} → {name}")
    return {"path": rel, "name": name}


def task_files_delete(p):
    rels = fs_paths(p)
    if not rels:
        raise ValueError("Nothing selected")
    return with_fs(p.get("src"), lambda f: f.delete(rels, keep_copy=p.get("keep_copy", True) is not False))


def task_files_upload(p):
    batch = p.get("batch")
    paths = fm.drop_items(batch) if batch else [os.path.abspath(x) for x in (p.get("paths") or []) if x]
    if not paths:
        raise ValueError("Choose files or a folder to send")
    dest = fm.clean_rel(p.get("dest"))
    try:
        return with_fs(p.get("src"), lambda f: f.upload(paths, dest))
    finally:
        if batch:  # dragged-in files were only kept here until sent
            shutil.rmtree(os.path.join(fm.DROP_DIR, batch), ignore_errors=True)


def task_files_move(p):
    rels = fs_paths(p)
    if not rels:
        raise ValueError("Nothing selected")
    return with_fs(p.get("src"), lambda f: f.move(rels, p.get("dest") or ""))


def task_files_download(p):
    rels = fs_paths(p)
    to_dir = os.path.abspath(p.get("to") or load_settings()["downloads"])
    if not rels:
        raise ValueError("Nothing selected")
    os.makedirs(to_dir, exist_ok=True)
    return with_fs(p.get("src"), lambda f: f.download(rels, to_dir))


def task_files_extract(p):
    rel = fm.clean_rel(p.get("path"))
    return with_fs(p.get("src"), lambda f: f.extract(rel, bool(p.get("into_folder"))))


TASKS = {
    "list": (task_list, lambda p: "Building game list"),
    "download": (task_download, lambda p: "Dry run: matching downloads" if p.get("dry_run") else "Downloading games"),
    "boxart": (task_boxart, lambda p: "Fetching box art"),
    "backup": (task_backup, lambda p: "Backing up saves"),
    "restore": (task_restore, lambda p: "Restoring saves"),
    "sort": (task_sort, lambda p: "Sorting downloads"),
    "cheats_install": (task_cheats_install, lambda p: "Installing cheat database"),
    "check_updates": (task_check_updates, lambda p: "Checking for updates"),
    "tidy_scan": (task_tidy_scan, lambda p: "Scanning SD card"),
    "tidy_apply": (task_tidy_apply, lambda p: "Cleaning up SD card"),
    "delete_games": (task_delete_games, lambda p: "Removing games from card"),
    "wifi_discover": (task_wifi_discover, lambda p: "Looking for your DSi"),
    "wifi_check": (task_wifi_check, lambda p: "Connecting to the DSi"),
    "wifi_scan": (task_wifi_scan, lambda p: "Reading the DSi's games"),
    "wifi_send": (task_wifi_send, lambda p: "Sending games to the DSi"),
    "wifi_upload": (task_wifi_upload, lambda p: "Sending files to the DSi"),
    "wifi_backup": (task_wifi_backup, lambda p: "Backing up DSi saves over Wi-Fi"),
    "wifi_restore": (task_wifi_restore, lambda p: "Restoring saves over Wi-Fi"),
    "wifi_boxart": (task_wifi_boxart, lambda p: "Adding box art over Wi-Fi"),
    "wifi_cheats": (task_wifi_cheats, lambda p: "Sending cheat database"),
    "wifi_sort": (task_wifi_sort, lambda p: "Sorting downloads to the DSi"),
    "files_mkdir": (task_files_mkdir, lambda p: "Making a folder"),
    "files_rename": (task_files_rename, lambda p: "Renaming"),
    "files_delete": (task_files_delete, lambda p: "Deleting"),
    "files_upload": (task_files_upload, lambda p: "Sending files to the DSi" if p.get("src") == "dsi" else "Copying files to the card"),
    "files_download": (task_files_download, lambda p: "Copying to this PC"),
    "files_extract": (task_files_extract, lambda p: "Extracting"),
    "files_move": (task_files_move, lambda p: "Moving"),
}


# --------------------------------------------------------------------------- #
# Native dialogs and Explorer
# --------------------------------------------------------------------------- #
_dialog_lock = threading.Lock()


def pick_path(kind, title, filetypes, initial, multiple=False):
    import tkinter
    from tkinter import filedialog
    with _dialog_lock:
        root = tkinter.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        try:
            if kind == "folder":
                path = filedialog.askdirectory(parent=root, title=title or "Choose a folder",
                                               initialdir=initial or None, mustexist=True)
            else:
                types = [tuple(t) for t in (filetypes or []) if tuple(t) != ("All files", "*.*")]
                types.append(("All files", "*.*"))
                if multiple:
                    paths = filedialog.askopenfilenames(parent=root, title=title or "Choose files",
                                                        initialdir=initial or None, filetypes=types)
                    return [os.path.normpath(x) for x in (paths or ())]
                path = filedialog.askopenfilename(parent=root, title=title or "Choose a file",
                                                  initialdir=initial or None, filetypes=types)
        finally:
            root.destroy()
    return os.path.normpath(path) if path else None


def open_in_explorer(path):
    path = os.path.abspath(path)
    if not os.path.exists(path):
        raise ValueError("That path doesn't exist")
    if os.name == "nt":
        if os.path.isdir(path):
            os.startfile(path)
        else:
            subprocess.Popen(["explorer", "/select,", path])
    elif sys.platform == "darwin":
        subprocess.Popen(["open", path] if os.path.isdir(path) else ["open", "-R", path])
    else:
        folder = path if os.path.isdir(path) else os.path.dirname(path)
        opener = shutil.which("xdg-open")
        if opener:
            subprocess.Popen([opener, folder])
        else:
            webbrowser.open(f"file://{folder}")


# --------------------------------------------------------------------------- #
# HTTP server
# --------------------------------------------------------------------------- #
class ApiError(Exception):
    def __init__(self, status, message, extra=None):
        super().__init__(message)
        self.status, self.message, self.extra = status, message, extra or {}


class Handler(BaseHTTPRequestHandler):
    server_version = "ROMTools/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # quiet
        pass

    # -- plumbing ----------------------------------------------------------
    @property
    def app(self):
        return self.server.app

    def _send(self, status, body, ctype, extra_headers=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, data, status=200):
        self._send(status, json.dumps(data, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not length:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except ValueError:
            raise ApiError(400, "Request body is not valid JSON")
        if not isinstance(data, dict):
            raise ApiError(400, "Request body must be a JSON object")
        return data

    def _host_ok(self):
        host = (self.headers.get("Host") or "").lower()
        return host in (f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}")

    def _token_ok(self, query):
        given = self.headers.get("X-Token") or (query.get("token") or [""])[0]
        return hmac.compare_digest(given.encode(), self.app.token.encode())

    def _dispatch(self, method):
        if not self._host_ok():
            return self._send(403, b"Forbidden", "text/plain")
        url = urlparse(self.path)
        query = parse_qs(url.query)
        path = unquote(url.path)
        try:
            if not path.startswith("/api/"):
                if method != "GET":
                    raise ApiError(405, "Method not allowed")
                return self._static(path)
            if not self._token_ok(query):
                raise ApiError(401, "Missing or wrong token")
            return self._api(method, path, query)
        except ApiError as exc:
            self._json(dict({"error": exc.message}, **exc.extra), exc.status)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except Exception as exc:
            traceback.print_exc()
            try:
                self._json({"error": f"{exc.__class__.__name__}: {exc}"}, 500)
            except OSError:
                pass

    def do_GET(self):
        self._dispatch("GET")

    def do_HEAD(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    # -- static UI -----------------------------------------------------------
    def _static(self, path):
        rel = path.lstrip("/") or "index.html"
        full = os.path.realpath(os.path.join(UI_DIR, *rel.split("/")))
        if not full.startswith(os.path.realpath(UI_DIR) + os.sep) or not os.path.isfile(full):
            raise ApiError(404, "Not found")
        data = open(full, "rb").read()
        if rel == "index.html":
            data = data.replace(b"{{TOKEN}}", self.app.token.encode())
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith(("javascript", "json")):
            ctype += "; charset=utf-8"
        self._send(200, data, ctype, {"Content-Security-Policy":
                   "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
                   "script-src 'self' 'unsafe-inline'; connect-src 'self'"} if rel == "index.html" else None)

    # -- API -------------------------------------------------------------------
    def _api(self, method, path, query):
        token = self.app.token
        if method == "GET" and path == "/api/events":
            return self._events()
        if method == "GET" and path == "/api/state":
            return self._json(build_state(token))
        if method == "GET" and path == "/api/library":
            s = load_settings()
            target = storage_target(s)
            if target == "wifi":
                return self._json({"games": wifi_library_games(s, token), "source": "wifi"})
            games = scan_library(s["base_dir"], token) if target == "card" else []
            return self._json({"games": [public_game(g) for g in games], "source": target})
        if method == "GET" and path.startswith("/api/boxart/"):
            return self._boxart(path[len("/api/boxart/"):])
        if method == "GET" and path == "/api/icon":
            return self._icon((query.get("id") or [""])[0])
        if method == "GET" and path == "/api/queue":
            m = core.load_json(core.MANIFEST_PATH, {"entries": []})
            keys = ("id", "system", "title", "status", "list_source", "rank", "regions", "url", "info_url", "list_title")
            return self._json({"updated": m.get("updated"),
                               "entries": [{k: e.get(k) for k in keys} for e in m.get("entries", [])]})
        if method == "GET" and path == "/api/lolroms/search":
            return self._json(lolroms_search((query.get("system") or [""])[0], (query.get("q") or [""])[0]))
        if method == "POST" and path == "/api/queue/add":
            picks = self._body().get("items") or []
            if not isinstance(picks, list) or not picks:
                raise ApiError(400, "Nothing to add")
            task = RUNNER.snapshot()
            if task and task.get("name") in ("list", "download", "wifi_send"):
                raise ApiError(409, "Wait for the running task to finish", {"task": task})
            try:
                added, already = core.queue_files(picks[:500])
            except ValueError as exc:
                raise ApiError(400, str(exc))
            BUS.publish("state_changed", {"what": ["queue", "state"]})
            return self._json({"added": added, "already": already})
        if method == "POST" and path == "/api/queue/remove":
            ids = set(self._body().get("ids") or [])
            if RUNNER.snapshot():
                raise ApiError(409, "Wait for the running task to finish", {"task": RUNNER.snapshot()})
            m = core.load_json(core.MANIFEST_PATH, {"entries": []})
            before = len(m.get("entries", []))
            m["entries"] = [e for e in m.get("entries", []) if e.get("id") not in ids]
            core.save_json(core.MANIFEST_PATH, m)
            core.write_html(m)
            BUS.publish("state_changed", {"what": ["queue", "state"]})
            return self._json({"removed": before - len(m["entries"])})
        if method == "GET" and path == "/api/backups":
            items = []
            for p in reversed(core.list_backups(core.BACKUP_DIR)):
                try:
                    with zipfile.ZipFile(p) as zf:
                        n = len([x for x in zf.namelist() if x != "backup-manifest.json"])
                except (zipfile.BadZipFile, OSError):
                    n = 0
                items.append({"name": os.path.basename(p), "created": backup_created(p),
                              "size": os.path.getsize(p), "files": n})
            return self._json({"folder": core.BACKUP_DIR, "backups": items})
        if method == "GET" and path.startswith("/api/backups/"):
            return self._backup_detail(os.path.basename(path[len("/api/backups/"):]))
        if method == "POST" and path == "/api/files/stage":
            return self._stage((query.get("batch") or [""])[0], (query.get("path") or [""])[0])
        if method == "GET" and path == "/api/files":
            return self._files((query.get("src") or ["card"])[0], (query.get("path") or [""])[0])
        if method == "GET" and path == "/api/wifi/library":
            lib = load_cache().get("wifi_library") or {}
            return self._json({"scanned": lib.get("scanned"), "host": lib.get("host"),
                               "games": lib.get("games", [])})
        if method == "GET" and path == "/api/settings":
            return self._json({"settings": load_settings()})
        if method == "POST" and path == "/api/settings":
            settings = save_settings(self._body())
            invalidate_caches()
            BUS.publish("state_changed", {"what": ["state", "library"]})
            return self._json({"settings": settings})
        if method == "POST" and path == "/api/pick":
            b = self._body()
            initial = b.get("initial") or None
            if b.get("multiple") and b.get("kind") == "file":
                return self._json({"paths": pick_path("file", b.get("title"), b.get("filetypes"), initial, True)})
            return self._json({"path": pick_path(b.get("kind", "folder"), b.get("title"),
                                                 b.get("filetypes"), initial)})
        if method == "POST" and path == "/api/open":
            try:
                open_in_explorer(self._body().get("path") or "")
            except ValueError as exc:
                raise ApiError(400, str(exc))
            return self._json({"ok": True})
        if method == "GET" and path == "/api/tasks/current":
            return self._json({"task": RUNNER.snapshot()})
        if method == "POST" and path == "/api/tasks/cancel":
            core.CANCEL.set()
            return self._json({"ok": True})
        if method == "POST" and path.startswith("/api/tasks/"):
            name = path[len("/api/tasks/"):]
            if name not in TASKS:
                raise ApiError(404, f"Unknown task '{name}'")
            params = self._body()
            if name in FALLBACK_TASKS and storage_target() == "wifi" \
                    and not (name == "download" and params.get("dry_run")):
                name = FALLBACK_TASKS[name]  # no SD card here: do it on the DSi over Wi-Fi
            fn, label = TASKS[name]
            try:
                task = RUNNER.start(name, label(params), fn, params)
            except Busy as busy:
                raise ApiError(409, f"Busy: {busy.task['label']}", {"task": busy.task})
            return self._json({"task": task}, 202)
        raise ApiError(404, "Not found")

    def _stage(self, batch, rel):
        """Receives one file dragged onto the Files page (raw body) into the drop folder."""
        try:
            target = fm.drop_path(batch, rel)
        except fm.FileError as exc:
            raise ApiError(400, str(exc))
        length = int(self.headers.get("Content-Length") or 0)
        if length < 0:
            raise ApiError(400, "Bad length")
        os.makedirs(os.path.dirname(target), exist_ok=True)
        part, left = target + ".part", length
        try:
            with open(part, "wb") as out:
                while left:
                    block = self.rfile.read(min(left, 1 << 20))
                    if not block:
                        raise ApiError(400, "The upload stopped early")
                    out.write(block)
                    left -= len(block)
            os.replace(part, target)
        finally:
            if os.path.exists(part):
                os.remove(part)
        return self._json({"ok": True, "size": length})

    def _files(self, src, rel):
        try:
            rel = fm.clean_rel(rel)
            if src == "dsi":
                running = RUNNER.snapshot()
                if running and (running["name"].startswith("wifi_") or running["name"].startswith("files_")):
                    raise ApiError(409, "The DSi is busy with another job; the list will refresh when it's done",
                                   {"task": running})
            entries = with_fs(src, lambda f: f.list(rel))
        except (fm.FileError, ValueError) as exc:
            raise ApiError(400, str(exc))
        except scp.ScpDSError as exc:
            raise ApiError(502, str(exc))
        s = load_settings()
        root = fm.open_card(s["base_dir"]).root if src == "card" else (s["wifi_root"] or "/sd")
        return self._json({"src": src, "path": rel, "root": root, "entries": entries})

    def _boxart(self, name):
        s = load_settings()
        folder = wifi.COVER_DIR if storage_target(s) == "wifi" else core.default_boxart_dir(s["base_dir"])
        name = os.path.basename(name)
        full = os.path.join(folder, name)
        if not name.lower().endswith(".png") or not os.path.isfile(full):
            raise ApiError(404, "No box art")
        self._send(200, open(full, "rb").read(), "image/png", {"Cache-Control": "max-age=300"})

    def _icon(self, gid):
        s = load_settings()
        games = {g["id"]: g for g in scan_library(s["base_dir"], self.app.token)} if os.path.isdir(s["base_dir"]) else {}
        g = games.get(gid)
        if not g:
            raise ApiError(404, "Unknown game")
        key = (g["_path"], g["size"])
        if key not in _icon_cache:
            try:
                _icon_cache[key] = banner_icon_png(g["_path"])
            except Exception:
                _icon_cache[key] = None
        png = _icon_cache[key]
        if not png:
            raise ApiError(404, "No icon")
        self._send(200, png, "image/png", {"Cache-Control": "max-age=3600"})

    def _backup_detail(self, name):
        path = os.path.join(core.BACKUP_DIR, name)
        if not name.endswith(".zip") or not os.path.isfile(path):
            raise ApiError(404, "No such backup")
        s = load_settings()
        root = sd_root_of(s["base_dir"])
        with zipfile.ZipFile(path) as zf:
            try:
                hashes = json.loads(zf.read("backup-manifest.json")).get("sha256", {})
            except (KeyError, ValueError):
                hashes = {}
            files = []
            for info in zf.infolist():
                if info.filename == "backup-manifest.json" or info.is_dir():
                    continue
                card = os.path.join(root, *info.filename.split("/"))
                on_card = os.path.isfile(card) if os.path.isdir(s["base_dir"]) else None
                same = bool(on_card and hashes.get(info.filename) and core.file_sha256(card) == hashes[info.filename])
                files.append({"path": info.filename, "size": info.file_size, "on_card": on_card, "same_as_card": same})
        return self._json({"name": name, "created": backup_created(path), "files": files})

    def _events(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "keep-alive")
        self.end_headers()
        q = BUS.subscribe()

        def send(event, data):
            self.wfile.write(f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode("utf-8"))
            self.wfile.flush()

        try:
            send("hello", {"task": RUNNER.snapshot(), "logs": list(BUS.recent_logs)[-200:]})
            while not self.app.stopping.is_set():
                try:
                    event, data = q.get(timeout=5)  # ping often: a closed window is noticed sooner
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
                    continue
                send(event, data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            BUS.unsubscribe(q)
            self.close_connection = True


class QuietServer(ThreadingHTTPServer):
    """Doesn't log a traceback when the window drops a connection (closing or reloading it)."""
    daemon_threads = True

    def handle_error(self, request, client_address):
        if isinstance(sys.exc_info()[1], (ConnectionResetError, ConnectionAbortedError, BrokenPipeError)):
            return
        super().handle_error(request, client_address)


class App:
    def __init__(self, port=0):
        self.token = secrets.token_urlsafe(24)
        self.stopping = threading.Event()
        self.httpd = QuietServer(("127.0.0.1", port), Handler)
        self.httpd.daemon_threads = True
        self.httpd.app = self
        self.port = self.httpd.server_address[1]
        self.url = f"http://127.0.0.1:{self.port}/"

    def serve_in_background(self):
        threading.Thread(target=self.httpd.serve_forever, daemon=True, name="http").start()

    def shutdown(self):
        self.stopping.set()
        core.CANCEL.set()
        self.httpd.shutdown()


# --------------------------------------------------------------------------- #
# Window
# --------------------------------------------------------------------------- #
def find_app_browser():
    """A Chromium-based browser that can open the UI as an app window (Edge, Chrome,
    Chromium or Brave), or None."""
    if os.name == "nt":
        bases = [os.environ.get(v, "") for v in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA")]
        rels = [("Microsoft", "Edge", "Application", "msedge.exe"),
                ("Google", "Chrome", "Application", "chrome.exe"),
                ("BraveSoftware", "Brave-Browser", "Application", "brave.exe")]
        candidates = [os.path.join(b, *r) for r in rels for b in bases if b]
    elif sys.platform == "darwin":
        candidates = [f"/Applications/{app}.app/Contents/MacOS/{app}" for app in
                      ("Microsoft Edge", "Google Chrome", "Chromium", "Brave Browser")]
    else:
        candidates = []
    found = next((c for c in candidates if os.path.isfile(c)), None)
    if found:
        return found
    for name in ("msedge", "microsoft-edge", "google-chrome", "google-chrome-stable", "chromium",
                 "chromium-browser", "brave-browser"):
        path = shutil.which(name)
        if path:
            return path
    return None


def open_window(app):
    try:
        import webview  # optional: pip install pywebview
    except ImportError:
        webview = None
    if webview is not None:
        webview.create_window(APP_NAME, app.url, width=1320, height=860, min_size=(1000, 680),
                              background_color="#0b0d18")
        webview.start()
        return
    browser = find_app_browser()
    if browser:
        print(f"Opening the window with {browser}")
        started = time.monotonic()
        proc = subprocess.Popen([
            browser, f"--app={app.url}", f"--user-data-dir={window_profile()}", "--window-size=1320,860",
            "--no-first-run", "--no-default-browser-check", "--disable-features=Translate,msEdgeSidebarV2",
            "--disable-sync",
        ])
        # The browser we started can hand the window to another copy of itself and exit
        # (Edge does this on a fresh profile, or when started as administrator), so its
        # exit doesn't mean the window closed. Keep going while the page is connected.
        proc.wait()
        if BUS.clients() or time.monotonic() - started < 30:
            print(f"The browser process ended after {time.monotonic() - started:.0f}s; "
                  "staying open while the window is connected.")
            wait_for_window_close(app)
        return
    webbrowser.open(app.url)
    print(f"{APP_NAME} is running at {app.url}  (close its browser tab to quit)")
    wait_for_window_close(app)


def window_profile():
    """Browser profile for the app window. The .exe keeps it in Local AppData, not
    Documents (which is often synced to OneDrive)."""
    if core.FROZEN and os.environ.get("LOCALAPPDATA") and not os.environ.get("ROM_TOOLS_HOME"):
        return os.path.join(os.environ["LOCALAPPDATA"], "ROM Tools", "window")
    return os.path.join(APP_DIR, ".app-window")


def wait_for_window_close(app, first_wait=90, gone_after=10):
    """Returns once no app window has been connected for gone_after seconds (a reload
    reconnects within a second or two), or if none connects within first_wait seconds.
    Counts seconds the PC is awake, so sleep/hibernate doesn't close the app."""
    seen, idle = BUS.ever_connected, 0
    while not app.stopping.is_set():
        time.sleep(1)
        if BUS.clients():
            seen, idle = True, 0
            continue
        idle += 1
        if idle >= (gone_after if seen else first_wait):
            print("The window was closed." if seen else "No window connected; quitting.")
            return


def create_shortcut():
    """Adds a ROM Tools shortcut to the desktop (Windows, macOS) or the app menu (Linux)."""
    script = os.path.join(core.RESOURCE_DIR, "rom_tools_app.py")
    if os.name == "nt":
        if core.FROZEN:  # the .exe: point at it directly (the icon is built in)
            target, arguments, workdir, icon = sys.executable, "", os.path.dirname(sys.executable), sys.executable
        else:
            pythonw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
            target = pythonw if os.path.isfile(pythonw) else sys.executable
            arguments, workdir, icon = f'"{script}"', core.RESOURCE_DIR, os.path.join(UI_DIR, "app.ico")
        env = dict(os.environ, RT_TARGET=target, RT_ARGS=arguments, RT_DIR=workdir, RT_ICON=icon)
        ps = ("$d=[Environment]::GetFolderPath('Desktop'); $l=Join-Path $d 'ROM Tools.lnk'; "
              "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($l); $s.TargetPath=$env:RT_TARGET; "
              "$s.Arguments=$env:RT_ARGS; $s.WorkingDirectory=$env:RT_DIR; $s.IconLocation=$env:RT_ICON; "
              "$s.Description='ROM Tools'; $s.Save(); Write-Output $l")
        out = subprocess.run(["powershell", "-NoProfile", "-Command", ps], env=env, capture_output=True,
                             text=True, check=True,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout.strip()
        return out
    if sys.platform == "darwin":
        path = os.path.join(os.path.expanduser("~"), "Desktop", "ROM Tools.command")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(f'#!/bin/bash\ncd "{core.RESOURCE_DIR}" && exec "{sys.executable}" rom_tools_app.py\n')
        os.chmod(path, 0o755)
        return path
    apps = os.path.join(os.path.expanduser("~"), ".local", "share", "applications")
    os.makedirs(apps, exist_ok=True)
    icon = os.path.join(core.QUEUE_DIR, "rom-tools.png")
    try:
        from PIL import Image
        os.makedirs(core.QUEUE_DIR, exist_ok=True)
        Image.open(os.path.join(UI_DIR, "app.ico")).save(icon)
    except Exception:
        icon = ""
    path = os.path.join(apps, "rom-tools.desktop")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("[Desktop Entry]\nType=Application\nName=ROM Tools\n"
                 "Comment=Manage a DS/DSi SD card running TWiLight Menu++\n"
                 f'Exec="{sys.executable}" "{script}"\nPath={core.RESOURCE_DIR}\nIcon={icon}\nTerminal=false\n'
                 "Categories=Utility;Game;\n")
    os.chmod(path, 0o755)
    return path


LOCK_PATH = os.path.join(core.QUEUE_DIR, "app.lock")


def running_instance():
    """URL of an already running ROM Tools (from its lock file), or None."""
    info = core.load_json(LOCK_PATH, None)
    if not info:
        return None
    url = f"http://127.0.0.1:{info.get('port')}/"
    try:
        res = requests.get(url + "api/tasks/current", headers={"X-Token": info.get("token", "")}, timeout=1.5)
        return url if res.status_code == 200 else None
    except requests.RequestException:
        return None


def main(argv=None):
    parser = argparse.ArgumentParser(description=f"{APP_NAME} desktop app")
    parser.add_argument("--no-window", action="store_true", help="only run the server and print its URL")
    parser.add_argument("--port", type=int, default=0, help="fixed port (default: a free one)")
    parser.add_argument("--shortcut", action="store_true",
                        help="add a ROM Tools shortcut to the desktop (or the app menu on Linux) and exit")
    args = parser.parse_args(argv)
    if args.shortcut:
        print(f"Shortcut created: {create_shortcut()}")
        return
    if sys.stdout is None or sys.stderr is None:  # started with pythonw: keep a log file
        os.makedirs(core.QUEUE_DIR, exist_ok=True)
        log = open(os.path.join(core.QUEUE_DIR, "app.log"), "a", encoding="utf-8", buffering=1)
        sys.stdout = sys.stderr = log
        print(f"--- {APP_NAME} {APP_VERSION} started {now_hm()}")
    if not args.no_window and not os.path.isfile(os.path.join(UI_DIR, "index.html")):
        sys.exit(f"UI files are missing: {UI_DIR}")
    if not args.no_window:
        existing = running_instance()
        if existing:
            # One app at a time: open another window on the running one and exit.
            browser = find_app_browser()
            if browser:
                subprocess.Popen([browser, f"--app={existing}", f"--user-data-dir={window_profile()}"])
            else:
                webbrowser.open(existing)
            return
    fm.clean_drops()
    core.prune_unsupported_queue()
    app = App(args.port)
    app.serve_in_background()
    if not args.no_window:
        core.save_json(LOCK_PATH, {"pid": os.getpid(), "port": app.port, "token": app.token})
    try:
        if args.no_window:
            print(f"{APP_NAME} {APP_VERSION} serving {app.url}?token={app.token}", flush=True)
            print(f"TOKEN={app.token}", flush=True)
            while True:
                time.sleep(3600)
        else:
            open_window(app)
    except KeyboardInterrupt:
        pass
    finally:
        app.shutdown()
        if not args.no_window and core.load_json(LOCK_PATH, {}).get("port") == app.port:
            with contextlib.suppress(OSError):
                os.remove(LOCK_PATH)


if __name__ == "__main__":
    main()
