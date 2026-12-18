#!/usr/bin/env python3
"""
Vimm's Lair ROM helper
======================

Three tools in one script:

  1. LIST     - Builds a queue of top games per system from Vimm's Lair (monthly
                download ranking), Wikipedia (all-time best sellers) or both
                merged. Skips games you already have, keeps one entry per game,
                optionally filters by region, and writes download_list.html.

  2. DOWNLOAD - For every queued game, finds the matching No-Intro file in the
                lolroms.com directory listing (best region, no betas/demos/bad
                dumps, newest revision), downloads it with resume support,
                verifies it, and extracts it into the right ROM folder.

  3. SORT     - Scans a Downloads folder for .zip/.7z archives you downloaded
                yourself, works out which system each belongs to, extracts it into
                the right ROM folder (e.g. F:\\roms\\nds), and optionally deletes it.

Vimm's game pages are protected by a human check, so nothing is downloaded from
Vimm; only its public listing pages are read, slowly.

Usage:
    python vimm_rom_helper.py                 # interactive menu
    python vimm_rom_helper.py list --systems DS,GBA --max 30 --region USA
    python vimm_rom_helper.py list --systems DS --source wikipedia --max all
    python vimm_rom_helper.py download --dry-run
    python vimm_rom_helper.py download --systems DS --max 5
    python vimm_rom_helper.py sort --downloads "%USERPROFILE%\\Downloads" --dry-run
    python vimm_rom_helper.py boxart          # covers for TWiLight Menu++
    python vimm_rom_helper.py backup          # zip SD card saves to save_backups\

Requires:  pip install requests beautifulsoup4 py7zr
"""

import argparse
import hashlib
import html
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import unicodedata
import zipfile
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import PurePosixPath
from urllib.parse import quote, unquote, urljoin

import requests
from bs4 import BeautifulSoup

try:
    import py7zr  # only needed for .7z archives
except ImportError:  # pragma: no cover
    py7zr = None

# Windows consoles using cp1252 crash on emoji / accented titles without this.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(errors="replace")
    except (AttributeError, ValueError):
        pass

# --------------------------------------------------------------------------- #
# Hooks for the GUI (rom_tools_app.py): structured events and cancellation.
# Without a handler these do nothing, so the CLI behaves exactly as before.
# --------------------------------------------------------------------------- #
_event_handler = None
CANCEL = threading.Event()


class Cancelled(Exception):
    """Raised inside a long job when the user pressed Stop."""


def set_event_handler(handler):
    global _event_handler
    _event_handler = handler


def emit(event, **data):
    if _event_handler is not None:
        try:
            _event_handler(event, data)
        except Exception:
            pass


def check_cancel():
    if CANCEL.is_set():
        raise Cancelled()


def nap(seconds):
    """time.sleep that wakes up immediately when Stop is pressed."""
    if seconds > 0 and CANCEL.wait(seconds):
        raise Cancelled()


# --------------------------------------------------------------------------- #
# Constants
# --------------------------------------------------------------------------- #
BASE_URL = "https://vimm.net"
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9",
}
TIMEOUT = 20            # seconds per request
REQUEST_DELAY = 3.0     # minimum seconds between requests (Vimm rate-limits bursts)
MAX_RETRIES = 3
RETRY_DELAY = 5
RATE_LIMIT_WAIT = 60    # seconds to back off after HTTP 429 if no Retry-After
TOP_LIST_MAX_PAGES = 10  # Vimm serves at most 10 pages x 10 games
HUMAN_CHECK_MARKER = "Checking if you are human"

# FROZEN: running as the bundled Windows .exe (PyInstaller). Then the app's own files
# (ui/, ...) are unpacked to a temporary folder (RESOURCE_DIR), and everything the app
# writes (queue, settings, save backups, removed files) goes to a folder the user can
# find: Documents\ROM Tools, or ROM_TOOLS_HOME if set. Run from source, both are the
# script's folder, as before.
FROZEN = bool(getattr(sys, "frozen", False))
RESOURCE_DIR = getattr(sys, "_MEIPASS", None) or os.path.dirname(os.path.abspath(__file__))


def _documents_dir():
    if os.name == "nt":
        try:
            import ctypes
            buf = ctypes.create_unicode_buffer(260)
            if ctypes.windll.shell32.SHGetFolderPathW(None, 5, None, 0, buf) == 0 and buf.value:  # CSIDL_PERSONAL
                return buf.value
        except Exception:
            pass
    docs = os.path.join(os.path.expanduser("~"), "Documents")
    return docs if os.path.isdir(docs) else os.path.expanduser("~")


def _data_dir():
    if os.environ.get("ROM_TOOLS_HOME"):
        return os.path.abspath(os.environ["ROM_TOOLS_HOME"])
    if FROZEN:
        return os.path.join(_documents_dir(), "ROM Tools")
    return os.path.dirname(os.path.abspath(__file__))


SCRIPT_DIR = _data_dir()
QUEUE_DIR = os.path.join(SCRIPT_DIR, "vimm_queue")
MANIFEST_PATH = os.path.join(QUEUE_DIR, "queue.json")
HTML_PATH = os.path.join(QUEUE_DIR, "download_list.html")
SETTINGS_PATH = os.path.join(QUEUE_DIR, "settings.json")

DEFAULT_BASE_DIR = ""  # empty = find the SD card automatically (see find_sd_cards)
DEFAULT_DOWNLOADS = os.path.join(os.path.expanduser("~"), "Downloads")

# Wikipedia "best-selling" lists, read through the official API. Wikimedia asks
# scripts to identify themselves with a descriptive User-Agent.
WIKI_API = "https://en.wikipedia.org/w/api.php"
WIKI_HEADERS = {"User-Agent": "rom-tools/1.1 (+https://github.com/YNWho-0/rom-tools; python-requests)"}
WIKI_DELAY = 1.0
LIST_SOURCES = ["vimm", "wikipedia", "both"]

# Box art for TWiLight Menu++: GameTDB's small DS covers are 128x115 PNGs, the
# size TWiLight shows. Saved as sd:/_nds/TWiLightMenu/boxart/<GAMECODE>.png.
GAMETDB_COVER_URL = "https://art.gametdb.com/ds/coverS/{region}/{code}.png"
GAMETDB_BOX_URL = "https://art.gametdb.com/ds/box/{region}/{code}.png"  # big scan, shrunk
BOXART_SIZE = (128, 115)
GAMETDB_HEADERS = {"User-Agent": "rom-tools/1.0 (personal box-art script)"}
GAMETDB_DELAY = 0.5
# Last letter of a DS game code -> GameTDB cover regions to try, in order.
GAMETDB_REGIONS = {
    "E": ["US", "EN"], "O": ["US", "EN"], "T": ["US", "EN"], "P": ["EN", "US"],
    "U": ["AU", "EN"], "J": ["JA", "US"], "K": ["KO", "US"], "C": ["ZH", "EN"],
    "D": ["DE", "EN"], "F": ["FR", "EN"], "S": ["ES", "EN"], "I": ["IT", "EN"],
    "H": ["NL", "EN"], "V": ["EN", "US"], "X": ["EN", "US"], "Y": ["EN", "US"],
}
BOXART_ROM_FOLDERS = ("nds", "dsi")

# Save backups: zips of the SD card's saves, kept on the PC.
BACKUP_DIR = os.path.join(SCRIPT_DIR, "save_backups")
SAVE_EXTS = (".sav", ".srm", ".dsv", ".eep", ".fla", ".sra", ".ssv", ".mpk") + tuple(f".sav{i}" for i in range(10))
# Other things worth keeping, relative to the SD card root (folders or files).
BACKUP_EXTRAS = [
    "roms/nds/terrarias",                        # TerrariaDS characters/worlds
    "_nds/TWiLightMenu/settings.ini",            # TWiLight Menu++ settings
    "_nds/TWiLightMenu/gamesettings",            # per-game settings
    "_nds/TWiLightMenu/extras/recentlyplayed.ini",
    "_nds/TWiLightMenu/extras/timesplayed.ini",
    "_nds/nds-bootstrap.ini",
]

# lolroms.com: plain directory listings of No-Intro named files.
LOLROMS_URL = "https://lolroms.com"
LOLROMS_DELAY = 2.0          # seconds between requests / downloads
LOLROMS_FILE_EXTS = (".7z", ".zip", ".chd")
DOWNLOAD_DIR = os.path.join(QUEUE_DIR, "downloads")  # staging for in-progress files
CHUNK_SIZE = 1 << 20
DEFAULT_CONNECTIONS = 4      # parallel connections per file (1 = off, max 8)
MAX_CONNECTIONS = 8
SEGMENT_MIN_SIZE = 8 << 20   # files smaller than 8 MB use one connection
SEGMENT_CHUNK = 256 << 10


@dataclass(frozen=True)
class System:
    folder: str
    name: str
    exts: frozenset = frozenset()  # unambiguous ROM extensions for auto-detect


# Vimm vault codes (case matters in URLs) -> your handheld folder layout.
# Disc systems have no unique extension (.iso/.bin/.cue/.chd), so archives for
# them are matched using the queue built by LIST.
# Only systems a DSi can play through TWiLight Menu++ (its own emulators:
# nesDS, SNEmulDS, GameYob, GBARunner, S8DS, jEnesisDS/PicoDriveTWL,
# NitroGrafx, StellaDS, A5200DS, A7800DS).
SYSTEMS = {
    "Atari2600": System("a26", "Atari 2600", frozenset({".a26"})),
    "Atari5200": System("a52", "Atari 5200", frozenset({".a52"})),
    "Atari7800": System("a78", "Atari 7800", frozenset({".a78"})),
    "NES":       System("nes", "NES", frozenset({".nes", ".fds", ".unf"})),
    "SMS":       System("sms", "Master System", frozenset({".sms"})),
    "TG16":      System("tg16", "TurboGrafx-16", frozenset({".pce"})),
    "Genesis":   System("gen", "Genesis", frozenset({".md", ".gen", ".smd"})),
    "SNES":      System("snes", "Super Nintendo", frozenset({".sfc", ".smc"})),
    "GB":        System("gb", "Game Boy", frozenset({".gb"})),
    "GBC":       System("gb", "Game Boy Color", frozenset({".gbc"})),
    "GBA":       System("gba", "Game Boy Advance", frozenset({".gba"})),
    "DS":        System("nds", "Nintendo DS", frozenset({".nds"})),
    "GG":        System("gg", "Game Gear", frozenset({".gg"})),
}

# Extra spellings people commonly type.
_EXTRA_ALIASES = {
    "2600": "Atari2600", "5200": "Atari5200", "7800": "Atari7800",
    "megadrive": "Genesis", "md": "Genesis", "pce": "TG16", "nds": "DS",
    "pcengine": "TG16", "mastersystem": "SMS", "gamegear": "GG",
}
NOT_ON_VIMM = {"ws", "wonderswan", "colecovision", "col", "ngp", "neogeopocket"}
# Systems the DSi can't play (no TWiLight Menu++ emulator), with names people type.
NOT_ON_DSI = {
    "n64", "nintendo64", "3ds", "vb", "virtualboy", "lynx", "32x", "sega32x", "segacd", "megacd",
    "tgcd", "pcecd", "saturn", "dreamcast", "dc", "ps1", "psx", "ps", "playstation", "ps2", "psp",
    "gamecube", "gc", "gcn", "ngc", "wii", "wiiu", "switch",
}

ALIASES = {code.lower(): code for code in SYSTEMS}
for _code, _sys in SYSTEMS.items():
    ALIASES.setdefault(_sys.folder.lower(), _code)
ALIASES.update(_EXTRA_ALIASES)

EXT_TO_SYSTEMS = {}
for _code, _sys in SYSTEMS.items():
    for _ext in _sys.exts:
        EXT_TO_SYSTEMS.setdefault(_ext, set()).add(_code)

# Vimm code -> lolroms.com folder.
LOLROMS_PATHS = {
    "Atari2600": "Atari/2600",
    "Atari5200": "Atari/5200",
    "Atari7800": "Atari/7800",
    "NES":       "Nintendo/Nintendo Entertainment System/NES2.0",
    "SNES":      "Nintendo/Super Famicom",
    "GB":        "Nintendo/Game Boy",
    "GBC":       "Nintendo/Game Boy Color",
    "GBA":       "Nintendo/Game Boy Advance",
    "DS":        "Nintendo/DS/Decrypted",
    "SMS":       "SEGA/Master System - Mark III",
    "Genesis":   "SEGA/Mega Drive - Genesis",
    "GG":        "SEGA/Game Gear",
    "TG16":      "NEC/PC-Engine/TurboGrafx-16",
}

# Vimm code -> Wikipedia article ranking that system's games by copies sold.
# The Game Boy list includes Game Boy Color games; only titles that exist in
# the system's lolroms folder get queued, so each system keeps its own games.
WIKI_LISTS = {
    "DS":       "List of best-selling Nintendo DS video games",
    "GBA":      "List of best-selling Game Boy Advance video games",
    "GB":       "List of best-selling Game Boy video games",
    "GBC":      "List of best-selling Game Boy video games",
    "NES":      "List of best-selling Nintendo Entertainment System video games",
    "SNES":     "List of best-selling Super Nintendo Entertainment System video games",
    "Genesis":  "List of best-selling Sega Genesis games",
}

# Fallback region order when picking between several releases of one game.
REGION_PREFERENCE = ["USA", "World", "Canada", "Europe", "United Kingdom", "Australia", "Japan"]
# No-Intro tags that mean "not the normal retail game".
BAD_RELEASE_TAG = re.compile(
    r"\b(beta|demo|proto|prototype|kiosk|sample|preview|debug|pirate|test program|competition cart)\b",
    re.I,
)
# Re-release dumps (Switch Online, Virtual Console, collections...): used only
# when no original cartridge/disc dump exists for the preferred region.
RERELEASE_TAG = re.compile(
    r"\b(switch|virtual console|wii u|wii|gamecube|3ds|dsi ware|collection|classic mini|"
    r"e-reader|evercade|steam|gog|retro-bit|limited run|nso|online)\b",
    re.I,
)

# Flags shown on Vimm's list pages that count as a match for each filter.
# Only USA is offered: Vimm's top list and A-Z pages show USA/Canada/World
# releases by default, so a EUR or JPN filter would reject nearly everything
# (Europe/Japan releases are separate vault entries that never appear there).
REGION_FLAGS = {
    "USA": {"USA", "Canada", "World"},
}
REGION_CHOICES = ["ALL", *REGION_FLAGS]


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
class HumanCheckError(RuntimeError):
    """Vimm served its 'are you human' page; scripted access must stop."""


def norm_title(text):
    """Comparable key: drops accents, (tags)/[tags], punctuation and case.

    'Pokemon: Platinum Version' and 'Pokemon - Platinum Version (USA) (Rev 1)'
    both become 'pokemonplatinumversion'. A moved article is put back in front,
    so 'Legend of Zelda, The - X' matches 'The Legend of Zelda: X'.
    """
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    text = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", text).strip()
    text = re.sub(r"^(.*?),\s*(The|A|An)\b", r"\2 \1", text, flags=re.I)
    text = text.lower().replace("&", "and")
    return re.sub(r"[^a-z0-9]", "", text)


def resolve_system(raw):
    """Maps user input (any case / alias) to a Vimm code, or None."""
    return ALIASES.get(raw.strip().lower())


def parse_systems(text):
    systems, problems = [], []
    for part in (p.strip() for p in text.split(",")):
        if not part:
            continue
        code = resolve_system(part)
        if code:
            if code not in systems:
                systems.append(code)
        elif part.lower().replace(" ", "") in NOT_ON_DSI:
            problems.append(f"{part} (the DSi can't play it)")
        elif part.lower() in NOT_ON_VIMM:
            problems.append(f"{part} (not available on Vimm's Lair)")
        else:
            problems.append(f"{part} (unknown code)")
    return systems, problems


def prune_unsupported_queue():
    """Drops queue entries for systems ROM Tools no longer handles (older
    versions also listed N64, PlayStation...). Returns how many."""
    manifest = load_json(MANIFEST_PATH, None)
    if not manifest or not manifest.get("entries"):
        return 0
    keep = [e for e in manifest["entries"] if e.get("system") in SYSTEMS]
    dropped = len(manifest["entries"]) - len(keep)
    if dropped:
        manifest["entries"] = keep
        save_json(MANIFEST_PATH, manifest)
        write_html(manifest)
        print(f"ℹ️  Removed {dropped} queued game(s) for systems the DSi can't play.")
    return dropped


def retry_locked(func, *args, tries=12):
    """Runs a file operation, retrying for a few seconds while Windows reports the file
    as locked: antivirus (Defender) and the search indexer open new files right after
    they're written, which makes an immediate rename/delete fail with 'Access is denied'
    or 'being used by another process'."""
    delay = 0.25
    for attempt in range(tries):
        try:
            return func(*args)
        except PermissionError:
            if attempt == tries - 1:
                raise
        except OSError as exc:
            if getattr(exc, "winerror", None) not in (5, 32, 33) or attempt == tries - 1:
                raise
        time.sleep(delay)
        delay = min(delay * 1.6, 1.5)


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def save_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)
    os.replace(tmp, path)


def ask(prompt, default=""):
    try:
        value = input(f"{prompt} [Default: {default}]: ").strip()
    except EOFError:
        value = ""
    return value or str(default)


def ask_yes_no(prompt, default):
    hint = "Y/n" if default else "y/N"
    value = ask(f"{prompt} ({hint})", "Y" if default else "N").lower()
    return value.startswith("y")


def _candidate_roots():
    """Drives (Windows) or mounted volumes (macOS/Linux) an SD card could be on."""
    if os.name == "nt":
        import ctypes
        import string
        roots = []
        mask = ctypes.windll.kernel32.GetLogicalDrives()
        for i, letter in enumerate(string.ascii_uppercase):
            root = f"{letter}:\\"
            # 2 = removable (card readers), 3 = fixed (some USB readers report this)
            if mask & (1 << i) and ctypes.windll.kernel32.GetDriveTypeW(root) in (2, 3):
                roots.append(root)
        return roots
    user = os.environ.get("USER") or os.environ.get("LOGNAME") or ""
    roots = []
    for parent in ("/Volumes", f"/media/{user}", f"/run/media/{user}", "/media", "/mnt"):
        try:
            roots += [os.path.join(parent, d) for d in sorted(os.listdir(parent))]
        except OSError:
            pass
    return roots


_card_cache = {"time": -99.0, "cards": []}


def find_sd_cards():
    """Roots of every connected SD card that has TWiLight Menu++ on it (cached for a few seconds)."""
    now = time.monotonic()
    if now - _card_cache["time"] > 5:
        cards = []
        for root in _candidate_roots():
            try:
                if os.path.isdir(os.path.join(root, "_nds", "TWiLightMenu")):
                    cards.append(root)
            except OSError:
                pass
        _card_cache.update(time=now, cards=cards)
    return list(_card_cache["cards"])


def guess_base_dir():
    """<card>/roms on the first SD card with TWiLight Menu++, or "" if none is connected."""
    cards = find_sd_cards()
    return os.path.join(cards[0], "roms") if cards else ""


def resolve_base_dir(given=None):
    """The ROM folder to use: --base-dir, else the saved one if it's there, else a detected
    SD card, else the saved one anyway (so the error message names it)."""
    if given:
        return os.path.abspath(given)
    saved = load_json(SETTINGS_PATH, {}).get("base_dir") or ""
    if saved and os.path.isdir(saved):
        return os.path.abspath(saved)
    found = guess_base_dir()
    if found:
        return found
    if saved:
        return os.path.abspath(saved)
    sys.exit("No SD card with TWiLight Menu++ found. Insert it, or pass --base-dir <card>/roms")


class HttpClient:
    """Throttled GET with retries, timeouts and HTTP 429 back-off."""

    site = "site"
    delay = REQUEST_DELAY
    timeout = TIMEOUT
    human_check_marker = None

    def __init__(self):
        self.session = requests.Session()
        self.session.headers.update(HEADERS)
        self._last = 0.0

    def throttle(self):
        wait = self.delay - (time.monotonic() - self._last)
        nap(wait)
        self._last = time.monotonic()

    def get(self, url, params=None):
        last_error = None
        for attempt in range(1, MAX_RETRIES + 1):
            self.throttle()
            try:
                res = self.session.get(url, params=params, timeout=self.timeout)
            except requests.RequestException as exc:
                last_error = exc
            else:
                if self.human_check_marker and self.human_check_marker in res.text:
                    raise HumanCheckError(res.url)
                if res.status_code == 200:
                    return res
                last_error = f"HTTP {res.status_code}"
                if res.status_code in (403, 404, 410):
                    break  # retrying will not help
                if res.status_code == 429 and attempt < MAX_RETRIES:
                    retry_after = res.headers.get("Retry-After", "")
                    wait = int(retry_after) if retry_after.isdigit() else RATE_LIMIT_WAIT * attempt
                    print(f"   ⏳ Rate limited by {self.site}; waiting {wait}s...")
                    nap(wait)
                    continue
            if attempt < MAX_RETRIES:
                print(f"   ⚠️  {last_error}; retrying in {RETRY_DELAY * attempt}s...")
                nap(RETRY_DELAY * attempt)
        raise RuntimeError(f"{url} failed: {last_error}")


class Vimm(HttpClient):
    """Reads Vimm's public listing pages (never game pages or downloads)."""

    site = "Vimm"
    human_check_marker = HUMAN_CHECK_MARKER

    def __init__(self):
        super().__init__()
        self._section_cache = {}

    @staticmethod
    def _games_in(soup):
        """Yields (vault_id, title) for every game link (absolute or relative)."""
        for a_tag in soup.find_all("a", href=True):
            match = re.fullmatch(r"(?:/vault/)?(\d+)", a_tag["href"].strip())
            title = a_tag.get_text(" ", strip=True)
            if match and title:
                yield match.group(1), title

    def top_games(self, system):
        """Yields (vault_id, title) from the monthly Top list, best first."""
        res = self.get(f"{BASE_URL}/vault/{system}")
        soup = BeautifulSoup(res.text, "html.parser")
        top = soup.find(id="topTen")
        if top is None:
            print("   ⚠️  Top list not found; falling back to the rating tables.")
            top = soup
        seen = set()
        for gid, title in self._games_in(top):
            if gid not in seen:
                seen.add(gid)
                yield gid, title
        for page in range(2, TOP_LIST_MAX_PAGES + 1):
            res = self.get(f"{BASE_URL}/vault/ajax/loadTopTen.php",
                           params={"system": system, "page": page})
            if not res.text.strip():
                return
            new = [(g, t) for g, t in self._games_in(BeautifulSoup(res.text, "html.parser"))
                   if g not in seen]
            if not new:
                return
            for gid, title in new:
                seen.add(gid)
                yield gid, title

    def region_flags(self, system, gid, title):
        """Region flag names for a game, read from its A-Z list page (cached)."""
        first = title[:1].upper()
        section = first if "A" <= first <= "Z" else "number"
        key = (system, section)
        if key not in self._section_cache:
            flags_by_id = {}
            res = self.get(f"{BASE_URL}/vault/",
                           params={"p": "list", "system": system, "section": section})
            soup = BeautifulSoup(res.text, "html.parser")
            for row in soup.find_all("tr"):
                link = row.find("a", href=re.compile(r"^/vault/\d+$"))
                if link:
                    flags = {img.get("title", "") for img in row.find_all("img", class_="flag")}
                    flags_by_id[link["href"].rsplit("/", 1)[1]] = flags
            self._section_cache[key] = flags_by_id
        return self._section_cache[key].get(gid)


def local_index(folder):
    """Normalized names of everything already in a ROM folder."""
    if not os.path.isdir(folder):
        return set()
    names = set()
    for item in os.listdir(folder):
        stem = item if os.path.isdir(os.path.join(folder, item)) else os.path.splitext(item)[0]
        key = norm_title(stem)
        if len(key) >= 3:  # ignore junk like '_' or '.nomedia'
            names.add(key)
    return names


# --------------------------------------------------------------------------- #
# lolroms.com: find and fetch files
# --------------------------------------------------------------------------- #
class Lolroms(HttpClient):
    site = "lolroms"
    delay = LOLROMS_DELAY
    timeout = 60  # system listings are large (DS is ~1.6 MB of HTML)
    quiet = False  # True: don't print progress (searches from the app)

    def __init__(self):
        super().__init__()
        self._listing_cache = {}
        self.sizes = {}  # filename -> size as lolroms shows it ('6.9 MB')

    def listing(self, system):
        """{normalized title: [(filename, url), ...]} for a system, or None if
        lolroms has no folder for it."""
        path = LOLROMS_PATHS.get(system)
        if not path:
            return None
        if system not in self._listing_cache:
            folder_url = f"{LOLROMS_URL}/{quote(path)}/"
            if not self.quiet:
                print(f"   📂 Reading lolroms listing: {path}")
            res = self.get(folder_url)
            soup = BeautifulSoup(res.text, "html.parser")
            index = {}
            for a_tag in soup.select("div.row > a[href]"):
                href = a_tag["href"]
                filename = unquote(href.rstrip("/").rsplit("/", 1)[-1])
                if filename.lower().endswith(LOLROMS_FILE_EXTS):
                    key = norm_title(os.path.splitext(filename)[0])
                    index.setdefault(key, []).append((filename, urljoin(folder_url, href)))
                    meta = a_tag.find_next_sibling("span", class_="file-meta")
                    m = re.search(r"(\d[\d.,]*\s*[KMGT]?B)\b", meta.get_text()) if meta else None
                    if m:
                        self.sizes[filename] = m.group(1)
            if not index:
                raise RuntimeError(f"no games in lolroms folder '{path}' (the site may have moved it)")
            if not self.quiet:
                print(f"   📂 {sum(map(len, index.values()))} files listed")
            self._listing_cache[system] = index
        return self._listing_cache[system]

    def download(self, url, dest_path, connections=1):
        """Downloads url to dest_path. With connections > 1 and a server that
        accepts byte ranges, the file is split into that many parts fetched at
        once (like a download manager). Both ways resume after interruptions."""
        self.throttle()
        if connections > 1 and not os.path.exists(dest_path + ".part"):
            try:
                head = self.session.head(url, allow_redirects=True, timeout=(15, 30))
                size = int(head.headers.get("Content-Length") or 0)
                ranged = head.headers.get("Accept-Ranges", "").lower() == "bytes"
            except (requests.RequestException, ValueError):
                size, ranged = 0, False
            if ranged and size >= SEGMENT_MIN_SIZE:
                return self._download_segmented(url, dest_path, size, connections)
        return self._download_single(url, dest_path)

    def _new_session(self):
        session = requests.Session()
        session.headers.update(self.session.headers)
        return session

    def _download_single(self, url, dest_path):
        part = dest_path + ".part"
        last_error = None
        for attempt in range(1, MAX_RETRIES + 1):
            have = os.path.getsize(part) if os.path.exists(part) else 0
            headers = {"Range": f"bytes={have}-"} if have else {}
            try:
                with self.session.get(url, headers=headers, stream=True, timeout=(15, 120)) as res:
                    if res.status_code == 416:  # stale .part; start over
                        os.remove(part)
                        last_error = "HTTP 416"
                        continue
                    if res.status_code not in (200, 206):
                        raise RuntimeError(f"HTTP {res.status_code}")
                    if "text/html" in res.headers.get("Content-Type", ""):
                        raise RuntimeError("server sent a web page instead of the file")
                    resume = have > 0 and res.status_code == 206
                    if not resume:
                        have = 0
                    total = have + int(res.headers.get("Content-Length") or 0)
                    progress = Progress(total, have, connections=1, label=os.path.basename(dest_path))
                    with open(part, "ab" if resume else "wb") as fh:
                        for chunk in res.iter_content(CHUNK_SIZE):
                            fh.write(chunk)
                            progress.add(len(chunk))
                            progress.render()
                            check_cancel()
                    progress.render(final=True)
                size = os.path.getsize(part)
                if total and size != total:
                    raise RuntimeError(f"incomplete download ({size} of {total} bytes)")
                retry_locked(os.replace, part, dest_path)
                return dest_path
            except (requests.RequestException, RuntimeError, OSError) as exc:
                print()
                last_error = exc
                if attempt < MAX_RETRIES:
                    print(f"    ⚠️  {exc}; retrying in {RETRY_DELAY * attempt}s (download resumes)...")
                    nap(RETRY_DELAY * attempt)
        raise RuntimeError(f"download failed: {last_error}")

    def _download_segmented(self, url, dest_path, size, connections):
        seg_len = -(-size // connections)  # ceiling division
        segments = [(i, start, min(start + seg_len, size) - 1)
                    for i, start in enumerate(range(0, size, seg_len))]
        part_name = lambda i: f"{dest_path}.part{i}of{len(segments)}"
        already = sum(min(os.path.getsize(part_name(i)), end - start + 1)
                      for i, start, end in segments if os.path.exists(part_name(i)))
        progress = Progress(size, already, connections=len(segments), label=os.path.basename(dest_path))
        stop = threading.Event()

        def fetch(i, start, end):
            part, want = part_name(i), end - start + 1
            session = self._new_session()
            last_error = None
            for attempt in range(1, MAX_RETRIES + 1):
                have = os.path.getsize(part) if os.path.exists(part) else 0
                if have > want:
                    os.remove(part)
                    have = 0
                if have == want:
                    return
                try:
                    with session.get(url, headers={"Range": f"bytes={start + have}-{end}"},
                                     stream=True, timeout=(15, 120)) as res:
                        if res.status_code != 206:
                            raise RuntimeError(f"HTTP {res.status_code} instead of a partial response")
                        with open(part, "ab") as fh:
                            for chunk in res.iter_content(SEGMENT_CHUNK):
                                if stop.is_set():
                                    return
                                fh.write(chunk)
                                progress.add(len(chunk))
                    if os.path.getsize(part) == want:
                        return
                    raise RuntimeError("connection ended early")
                except (requests.RequestException, RuntimeError, OSError) as exc:
                    last_error = exc
                    if attempt < MAX_RETRIES and not stop.is_set():
                        stop.wait(RETRY_DELAY * attempt)
            raise RuntimeError(f"part {i + 1}/{len(segments)} failed: {last_error}")

        with ThreadPoolExecutor(max_workers=len(segments)) as pool:
            futures = [pool.submit(fetch, *seg) for seg in segments]
            try:
                while not all(f.done() for f in futures):
                    progress.render()
                    if CANCEL.wait(0.5):
                        raise Cancelled()
            except (KeyboardInterrupt, Cancelled):
                stop.set()  # parts on disk are kept, so the next run resumes
                raise
            progress.render(final=True)
            errors = [f.exception() for f in futures if f.exception()]
        if errors:
            raise RuntimeError(f"download failed: {errors[0]}")

        joined = dest_path + ".joining"
        with open(joined, "wb") as out:
            for i, _start, _end in segments:
                with open(part_name(i), "rb") as fh:
                    shutil.copyfileobj(fh, out, CHUNK_SIZE)
        if os.path.getsize(joined) != size:
            os.remove(joined)
            raise RuntimeError("joined file has the wrong size")
        retry_locked(os.replace, joined, dest_path)
        for i, _start, _end in segments:
            os.remove(part_name(i))
        return dest_path


class Progress:
    """Thread-safe byte counter that prints size, speed and time left."""

    def __init__(self, total, done=0, connections=1, label="", direction="down"):
        self.total, self.done, self.connections, self.label = total, done, connections, label
        self.direction = direction
        self.lock = threading.Lock()
        self.samples = deque([(time.monotonic(), done)], maxlen=64)
        self.started = time.monotonic()
        self.start_done = done
        self._last_render = 0.0

    def add(self, n):
        with self.lock:
            self.done += n

    def render(self, final=False):
        now = time.monotonic()
        if not final and now - self._last_render < 0.5:
            return
        self._last_render = now
        with self.lock:
            done = self.done
        self.samples.append((now, done))
        while len(self.samples) > 2 and now - self.samples[0][0] > 5:  # 5 s window
            self.samples.popleft()
        if final:
            t0, d0 = self.started, self.start_done
        else:
            t0, d0 = self.samples[0]
        speed = (done - d0) / max(now - t0, 1e-6)
        mb = 1048576
        line = f"{done / mb:,.1f}/{self.total / mb:,.1f} MB" if self.total else f"{done / mb:,.1f} MB"
        if self.total:
            line += f" ({done * 100 // self.total}%)"
        line += f"  {speed / mb:,.2f} MB/s"
        if final:
            line += f" avg, {now - self.started:,.0f}s"
        elif self.total and speed > 0:
            left = int((self.total - done) / speed)
            line += f"  ~{left // 60}m{left % 60:02d}s left"
        if self.connections > 1:
            line += f"  [{self.connections} connections]"
        eta = int((self.total - done) / speed) if self.total and speed > 0 and not final else None
        emit("progress", label=self.label, done=done, total=self.total, speed=speed,
             eta=eta, connections=self.connections, final=final, direction=self.direction)
        if (_event_handler is None or final) and (self.total or 0) >= 256 * 1024:  # GUI draws its own bar
            arrow = {"up": "⬆️", "local": "📄"}.get(self.direction, "⬇️")
            print(f"\r    {arrow}  {line}    ", end="\n" if final else "", flush=True)


def release_tags(filename):
    stem = os.path.splitext(filename)[0]
    return re.findall(r"\(([^)]*)\)", stem), bool(re.search(r"\[[^\]]*\]", stem))


def release_regions(filename):
    """Regions from a No-Intro name's first tag: '(USA, Europe)' -> ['USA', 'Europe']."""
    tags, _ = release_tags(filename)
    return [r.strip() for r in tags[0].split(",")] if tags else []


def release_score(filename, preferred_regions=()):
    """Sort key for releases of one title; lower is better. Element 0 is True
    for betas/demos/bad dumps."""
    prefs = [r for r in preferred_regions if r] + [r for r in REGION_PREFERENCE if r not in preferred_regions]
    tags, has_bracket = release_tags(filename)
    bad = has_bracket or any(BAD_RELEASE_TAG.search(t) for t in tags)
    rank = min((prefs.index(r) for r in release_regions(filename) if r in prefs), default=len(prefs))
    rerelease = any(RERELEASE_TAG.search(t) for t in tags[1:])
    rev = max((int(m.group(1)) for t in tags if (m := re.fullmatch(r"Rev (\d+)", t))), default=0)
    return (bad, rank, rerelease, -rev, len(filename))


def pick_release(candidates, preferred_regions=()):
    """Chooses the best (filename, url) among releases of one title: a retail
    dump, in the preferred region, newest revision. None if only betas/demos/
    bad dumps exist."""
    if not candidates:
        return None
    best = min(candidates, key=lambda item: release_score(item[0], preferred_regions))
    return None if release_score(best[0], preferred_regions)[0] else best


def search_listing(index, query, limit=200):
    """Files in a lolroms listing whose name contains every word of query
    (ignoring case, accents and punctuation). Best matches first: the exact
    title, then titles that start with the query, then the rest; within a
    title, the release download would pick comes first.
    Returns [(filename, url)] and whether more matched than limit."""
    words = [w for w in (norm_title(x) for x in query.split()) if w]
    if not words:
        return [], False
    whole = norm_title(query)
    hits = []
    for key, files in index.items():
        for filename, url in files:
            hay = key + "|" + re.sub(r"[^a-z0-9]", "", unicodedata.normalize("NFKD", filename)
                                      .encode("ascii", "ignore").decode().lower().replace("&", "and"))
            if all(w in hay for w in words):
                group = 0 if key == whole else 1 if key.startswith(whole) else 2
                score = release_score(filename)
                # exact title first, then normal releases before betas/demos/pirate dumps
                hits.append(((min(group, 1), score[0], group, key, score), (filename, url)))
    hits.sort(key=lambda h: h[0])
    return [h[1] for h in hits[:limit]], len(hits) > limit


def no_intro_title(filename):
    """'Pokemon - Diamond Version (USA) (Rev 5).7z' -> 'Pokemon - Diamond Version'."""
    return re.sub(r"\s*[(\[].*$", "", os.path.splitext(filename)[0]).strip()


def safe_filename(name):
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .") or "download"


# --------------------------------------------------------------------------- #
# Wikipedia: best-selling games lists
# --------------------------------------------------------------------------- #
class Wikipedia(HttpClient):
    site = "Wikipedia"
    delay = WIKI_DELAY

    def __init__(self):
        super().__init__()
        self.session.headers.update(WIKI_HEADERS)

    def best_sellers(self, system):
        """[(rank, title, article_url)] from the system's best-selling table,
        in table order (most copies first). Empty if there is no list."""
        page = WIKI_LISTS.get(system)
        if not page:
            return []
        res = self.get(WIKI_API, params={"action": "parse", "page": page, "prop": "text",
                                         "redirects": 1, "format": "json", "formatversion": 2})
        data = res.json()
        if "error" in data:
            raise RuntimeError(data["error"].get("info", "Wikipedia API error"))
        soup = BeautifulSoup(data["parse"]["text"], "html.parser")
        for table in soup.select("table.wikitable"):
            header = [th.get_text(" ", strip=True).lower() for th in table.find("tr").find_all("th")]
            if not header or not header[0].startswith(("game", "title")):
                continue
            games = []
            for row in table.find_all("tr")[1:]:
                cell = row.find(["th", "td"])
                if cell is None:
                    continue
                for sup in cell.find_all("sup"):
                    sup.decompose()  # footnote markers like [3]
                title = cell.get_text(" ", strip=True)
                link = cell.find("a", href=True)
                url = urljoin("https://en.wikipedia.org/", link["href"]) if link else ""
                if title:
                    games.append((len(games) + 1, title, url))
            return games
        raise RuntimeError(f"no game table found on '{page}'")


def _title_keys(title):
    """Lookup keys to try for one title: as is, with ' Version', and with
    'Version' before a trailing number ('Pokemon Black 2' -> 'Black Version 2')."""
    yield norm_title(title)
    yield norm_title(title + " Version")
    match = re.fullmatch(r"(.*\D)\s+(\d+)", title.strip())
    if match:
        yield norm_title(f"{match.group(1)} Version {match.group(2)}")


def _title_groups(title):
    """The title itself, then, for paired releases such as 'Pokemon Diamond and
    Pearl', the two games ('Pokemon Diamond', 'Pokemon Pearl')."""
    yield [title]
    match = re.fullmatch(r"(.*)\s+(?:and|&|/)\s+(.+)", title)
    if match:
        left, right = match.group(1), match.group(2)
        words = left.split()
        n = len(right.split())
        if len(words) > n:
            yield [left, " ".join(words[:-n] + [right])]


def resolve_wiki_title(title, index, region):
    """Maps a Wikipedia title to lolroms index keys. Returns (keys, why)."""
    prefs = ["USA"] if region == "USA" else []
    allowed = REGION_FLAGS.get(region)

    def usable(key, check_region=True):
        best = pick_release(index.get(key, []), prefs)
        if not best:
            return False
        return not (check_region and allowed) or bool(set(release_regions(best[0])) & allowed)

    base = re.sub(r"\s*\((?:all )?versions?\)", "", title, flags=re.I).strip()
    for group in _title_groups(base):
        keys = []
        for part in group:
            key = next((k for k in _title_keys(part) if usable(k)), None)
            if key and key not in keys:
                keys.append(key)
        if keys:
            return keys, "matched"

    # One game with a subtitle on lolroms ('Nintendogs' -> 'Nintendogs - Lab &
    # Friends'). Ambiguous prefixes are only accepted for '(all versions)'
    # rows, and then just the best-ranked one is taken.
    prefix = norm_title(base)
    if len(prefix) >= 6:
        matches = [k for k in index if k.startswith(prefix) and usable(k)]
        if len(matches) == 1 or (matches and base != title):
            best = min(matches, key=lambda k: (release_score(pick_release(index[k], prefs)[0], prefs), k))
            return [best], "matched"

    if allowed and any(usable(k, check_region=False) for g in _title_groups(base) for p in g for k in _title_keys(p)):
        return [], f"no {region} release on lolroms"
    return [], "not found on lolroms"


def wiki_candidates(wiki, lol, system, region):
    """Yields queue candidates from Wikipedia's best-seller list for a system."""
    games = wiki.best_sellers(system)
    if not games:
        print(f"   ℹ️  Wikipedia has no best-selling list for {system}.")
        return
    index = lol.listing(system)
    if index is None:
        print(f"   ℹ️  lolroms has no {system} folder, so Wikipedia titles can't be matched.")
        return
    print(f"   📖 Wikipedia: {len(games)} best sellers")
    prefs = ["USA"] if region == "USA" else []
    for rank, title, article in games:
        keys, why = resolve_wiki_title(title, index, region)
        if not keys:
            yield {"unresolved": True, "title": title, "why": why, "rank": rank, "list_source": "wikipedia"}
            continue
        for key in keys:
            filename, url = pick_release(index[key], prefs)
            yield {
                "id": f"wiki:{system}:{key}", "title": no_intro_title(filename), "url": url,
                "regions": release_regions(filename), "rank": rank, "list_source": "wikipedia",
                "list_title": title, "info_url": article,
            }


def vimm_candidates(vimm, system):
    for rank, (gid, title) in enumerate(vimm.top_games(system), 1):
        if not title.startswith("[BIOS]"):
            yield {"id": gid, "title": title, "url": f"{BASE_URL}/vault/{gid}",
                   "regions": [], "rank": rank, "list_source": "vimm"}


def guarded(gen, label, report, system):
    """Runs a candidate generator; on failure reports it and stops just that
    source, so the other list source can carry on."""
    try:
        yield from gen
    except Cancelled:
        raise
    except HumanCheckError as exc:
        print(f"\n ⛔ Vimm answered with its human check ({exc}); skipping Vimm. Nothing is bypassed.")
        report.errors.append((system, "Vimm human check"))
    except Exception as exc:
        print(f" ❌ {label} list for {system}: {exc}")
        report.errors.append((system, f"{label}: {exc}"))


def interleave(*gens):
    """Round-robin merge, so 'both' mixes the two rankings."""
    active = list(gens)
    while active:
        for gen in list(active):
            try:
                yield next(gen)
            except StopIteration:
                active.remove(gen)


# --------------------------------------------------------------------------- #
# LIST: build the download queue
# --------------------------------------------------------------------------- #
@dataclass
class Report:
    queued: list = field(default_factory=list)
    have: list = field(default_factory=list)
    region: list = field(default_factory=list)
    duplicate: list = field(default_factory=list)
    unmatched: list = field(default_factory=list)
    errors: list = field(default_factory=list)


DONE_STATUSES = ("sorted", "duplicate")


def dedupe_manifest(manifest):
    """Vimm's top list ranks each release separately (e.g. Spirit Tracks USA 1.0
    and USA 1.1 have different vault IDs), but every release of a title maps to
    the same lolroms file. Keeps one entry per title and marks the rest
    'duplicate'. Returns how many entries changed."""
    groups = {}
    for e in manifest["entries"]:
        groups.setdefault((e["system"], norm_title(e["title"])), []).append(e)
    changed = 0
    for entries in groups.values():
        if len(entries) < 2:
            continue
        keeper = (next((e for e in entries if e.get("source")), None)
                  or next((e for e in entries if e.get("status") == "sorted"), None)
                  or next((e for e in entries if e.get("file")), None)
                  or entries[0])
        for e in entries:
            if e is keeper or e.get("status") == "duplicate" or e.get("source") or e.get("file"):
                continue
            e["status"] = "duplicate"
            e["duplicate_of"] = keeper["id"]
            changed += 1
    return changed


def queue_files(picks):
    """Adds lolroms files picked by hand ([{system, file, url}]) to the queue.
    Returns (added, already) counts."""
    manifest = load_json(MANIFEST_PATH, {"entries": []})
    ids = {e["id"] for e in manifest["entries"]}
    added = already = 0
    for pick in picks:
        system, filename, url = pick.get("system"), pick.get("file") or "", pick.get("url") or ""
        if system not in SYSTEMS or not filename.lower().endswith(LOLROMS_FILE_EXTS):
            raise ValueError(f"Not a lolroms game file: {filename or '?'}")
        if not url.startswith(LOLROMS_URL + "/"):
            raise ValueError("Only lolroms.com files can be queued")
        gid = f"lol:{system}:{filename}"
        if gid in ids:
            # Picked again after it was installed or marked: queue it again.
            for e in manifest["entries"]:
                if e["id"] == gid and e.get("status") in ("pending",):
                    already += 1
                elif e["id"] == gid:
                    e["status"] = "pending"
                    added += 1
            continue
        manifest["entries"].append({
            "id": gid, "system": system, "title": no_intro_title(filename), "file": filename, "url": url,
            "regions": release_regions(filename), "rank": None, "list_source": "search", "status": "pending",
        })
        ids.add(gid)
        added += 1
    manifest["updated"] = time.strftime("%Y-%m-%d %H:%M")
    save_json(MANIFEST_PATH, manifest)
    write_html(manifest)
    return added, already


def build_list(systems, max_per_system, region, base_dir, source="both", extra_have=None):
    vimm = Vimm()
    wiki = Wikipedia()
    lol = Lolroms()
    manifest = load_json(MANIFEST_PATH, {"entries": []})
    # Keep installed entries, plus everything for systems not refreshed this time.
    # ('duplicate' entries are dropped and re-checked against the fresh list.)
    kept = [e for e in manifest["entries"]
            if e["system"] not in systems or e.get("status") == "sorted" or e.get("list_source") == "search"]
    kept_ids = {e["id"] for e in kept}
    # Titles already queued or installed, so other releases of them are skipped
    # even after you move the files out of the ROM folder.
    kept_titles = {(e["system"], norm_title(e["title"])) for e in kept}
    report = Report()
    label = {"vimm": "Vimm top list", "wikipedia": "Wikipedia best sellers",
             "both": "Wikipedia best sellers + Vimm top list"}[source]

    for idx, system in enumerate(systems, 1):
        info = SYSTEMS[system]
        target = os.path.join(base_dir, info.folder)
        # extra_have: titles already on a DSi reached over Wi-Fi (scpDS)
        have = local_index(target) | set((extra_have or {}).get(system, ()))
        print(f"\n{'#' * 60}\n SYSTEM [{idx}/{len(systems)}]: {info.name} ({system}) -> {target}"
              f"\n Source: {label}\n{'#' * 60}")
        gens = []
        if source in ("wikipedia", "both"):
            gens.append(guarded(wiki_candidates(wiki, lol, system, region), "Wikipedia", report, system))
        if source in ("vimm", "both"):
            gens.append(guarded(vimm_candidates(vimm, system), "Vimm", report, system))
        count = 0
        for cand in interleave(*gens):
            check_cancel()
            if max_per_system and count >= max_per_system:
                break
            tag = "wiki" if cand["list_source"] == "wikipedia" else "vimm"
            title = cand["title"]
            if cand.get("unresolved"):
                print(f" ❔ [{tag} #{cand['rank']}] {title}: {cand['why']}")
                report.unmatched.append((system, title, cand["why"]))
                emit("item", kind="list", key=f"{tag}:{cand['rank']}:{title}", title=title, system=system,
                     state="unmatched", detail=cand["why"])
                continue
            if cand["id"] in kept_ids:
                continue
            key = norm_title(title)
            if (system, key) in kept_titles:
                print(f" ♊ [{tag} #{cand['rank']}] Already listed or installed: {title}")
                report.duplicate.append((system, title))
                emit("item", kind="list", key=cand["id"], title=title, system=system,
                     state="duplicate", detail=f"{tag} #{cand['rank']}")
                continue
            if key in have:
                print(f" ⏩ [{tag} #{cand['rank']}] Have it already: {title}")
                report.have.append((system, title))
                emit("item", kind="list", key=cand["id"], title=title, system=system,
                     state="owned", detail=f"{tag} #{cand['rank']}")
                continue
            regions = cand["regions"]
            if region != "ALL" and cand["list_source"] == "vimm":
                try:
                    flags = vimm.region_flags(system, cand["id"], title)
                except Exception as exc:
                    flags = None
                    print(f"   ⚠️  Region lookup failed: {exc}")
                if not flags or not (flags & REGION_FLAGS[region]):
                    shown = ", ".join(sorted(flags)) if flags else "unknown"
                    print(f" 🌐 [{tag} #{cand['rank']}] Region {shown}: {title}")
                    report.region.append((system, title, shown))
                    emit("item", kind="list", key=cand["id"], title=title, system=system,
                         state="region", detail=shown)
                    continue
                regions = sorted(flags)
            count += 1
            print(f" ➕ [{count}] {title}   ({tag} #{cand['rank']})")
            entry = {k: v for k, v in cand.items() if k not in ("unresolved", "why")}
            entry.update(system=system, regions=regions, status="pending")
            kept.append(entry)
            kept_ids.add(cand["id"])
            kept_titles.add((system, key))
            report.queued.append((system, title))
            emit("item", kind="list", key=cand["id"], title=title, system=system,
                 state="queued", detail=f"{tag} #{cand['rank']}")
            if max_per_system:
                emit("task_progress", done=count, total=max_per_system)
        if max_per_system and count < max_per_system:
            print(f" ℹ️  Only {count} new game(s) available from the {label.lower()} for {system}.")

    manifest["entries"] = kept
    manifest["updated"] = time.strftime("%Y-%m-%d %H:%M")
    dedupe_manifest(manifest)
    save_json(MANIFEST_PATH, manifest)
    write_html(manifest)

    print(f"\n{'=' * 60}\n LIST SUMMARY\n{'=' * 60}")
    print(f"  ➕ Queued:            {len(report.queued)}")
    print(f"  ♊ Listed/installed:  {len(report.duplicate)}")
    print(f"  ⏩ Already owned:     {len(report.have)}")
    print(f"  🌐 Region filtered:   {len(report.region)}")
    print(f"  ❔ Not on lolroms:    {len(report.unmatched)}")
    print(f"  ❌ Errors:            {len(report.errors)}")
    print(f"\n  Queue page: {HTML_PATH}")
    print("  Next: DOWNLOAD fetches these from lolroms.com (or download by hand and run SORT).\n")
    return report


def write_html(manifest):
    entries = manifest["entries"]
    sections = []
    for system in sorted({e["system"] for e in entries}, key=list(SYSTEMS).index):
        rows = []
        for e in (x for x in entries if x["system"] == system):
            done = e.get("status") in DONE_STATUSES
            note = {"sorted": " &middot; installed", "no-match": " &middot; not on lolroms",
                    "duplicate": " &middot; other release of a listed game"}.get(e.get("status"), "")
            regions = html.escape(", ".join(e.get("regions") or [])) or "&mdash;"
            if e.get("rank"):
                where = "Wikipedia" if e.get("list_source") == "wikipedia" else "Vimm"
                regions = f"{where} #{e['rank']} &middot; {regions}"
            rows.append(
                f'<li class="{"done" if done else ""}">'
                f'<input type="checkbox" data-id="{html.escape(e["id"])}"{" checked disabled" if done else ""}>'
                f'<a href="{html.escape(e["url"])}" target="_blank" rel="noopener">{html.escape(e["title"])}</a>'
                f'<span class="meta">{regions}{note}</span></li>'
            )
        info = SYSTEMS.get(system)
        name = html.escape(info.name if info else system)
        folder = html.escape(info.folder if info else system.lower())
        sections.append(f"<section><h2>{name} <small>&rarr; {folder}</small></h2><ul>{''.join(rows)}</ul></section>")

    page = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ROM Download List</title>
<style>
:root {{ --bg:#f6f6f4; --fg:#1d1d1f; --muted:#6b6b70; --card:#fff; --line:#e3e3e0; --accent:#2f5bd3; }}
@media (prefers-color-scheme: dark) {{ :root {{ --bg:#141416; --fg:#ececee; --muted:#9a9aa2; --card:#1e1e22; --line:#2e2e34; --accent:#8aa8ff; }} }}
body {{ margin:0; padding:24px 16px; background:var(--bg); color:var(--fg); font:15px/1.5 system-ui, sans-serif; }}
main {{ max-width:760px; margin:auto; }}
h1 {{ margin:0 0 4px; font-size:22px; }} p {{ color:var(--muted); margin:0 0 20px; }}
section {{ background:var(--card); border:1px solid var(--line); border-radius:10px; padding:12px 16px; margin-bottom:16px; }}
h2 {{ font-size:16px; margin:4px 0 8px; }} h2 small {{ color:var(--muted); font-weight:normal; }}
ul {{ list-style:none; margin:0; padding:0; }}
li {{ display:flex; gap:10px; align-items:baseline; padding:6px 0; border-top:1px solid var(--line); }}
li:first-child {{ border-top:0; }}
a {{ color:var(--accent); text-decoration:none; flex:1; }} a:visited {{ color:var(--muted); }}
.meta {{ color:var(--muted); font-size:13px; white-space:nowrap; }}
li.ticked a, li.done a {{ text-decoration:line-through; color:var(--muted); }}
</style></head><body><main>
<h1>ROM download list</h1>
<p>{len(entries)} games &middot; updated {html.escape(manifest.get("updated", ""))}. Tick a game once it's downloaded; run SORT afterwards.</p>
{''.join(sections) or "<p>Nothing queued.</p>"}
</main>
<script>
const KEY = "vimm-ticked";
let ticked = {{}};
try {{ ticked = JSON.parse(localStorage.getItem(KEY) || "{{}}"); }} catch (e) {{}}
document.querySelectorAll("input[data-id]").forEach(box => {{
  const li = box.closest("li");
  if (ticked[box.dataset.id]) {{ box.checked = true; li.classList.add("ticked"); }}
  box.addEventListener("change", () => {{
    ticked[box.dataset.id] = box.checked;
    li.classList.toggle("ticked", box.checked);
    try {{ localStorage.setItem(KEY, JSON.stringify(ticked)); }} catch (e) {{}}
  }});
}});
</script></body></html>"""
    os.makedirs(QUEUE_DIR, exist_ok=True)
    with open(HTML_PATH, "w", encoding="utf-8") as fh:
        fh.write(page)


# --------------------------------------------------------------------------- #
# SORT: extract downloaded archives into ROM folders
# --------------------------------------------------------------------------- #
def archive_members(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".zip":
        with zipfile.ZipFile(path) as zf:
            return [i.filename for i in zf.infolist() if not i.is_dir()]
    if ext == ".7z":
        if py7zr is None:
            raise RuntimeError("py7zr is not installed (pip install py7zr)")
        with py7zr.SevenZipFile(path, mode="r") as zf:
            return [i.filename for i in zf.list() if not i.is_directory]
    raise RuntimeError(f"unsupported archive type {ext}")


def members_are_safe(names):
    """Rejects absolute paths, drive letters and '..' (path traversal)."""
    for name in names:
        clean = name.replace("\\", "/")
        if clean.startswith("/") or re.match(r"^[A-Za-z]:", clean) or ".." in PurePosixPath(clean).parts:
            return False
    return True


def detect_system(archive_path, members, title_index):
    """Returns (system_code, how) or (None, reason)."""
    stem = os.path.splitext(os.path.basename(archive_path))[0]
    from_queue = title_index.get(norm_title(stem), set())
    from_ext = set()
    for name in members:
        from_ext |= EXT_TO_SYSTEMS.get(os.path.splitext(name)[1].lower(), set())

    for candidates, how in ((from_queue, "queue"), (from_ext, "file type")):
        if not candidates:
            continue
        if len(candidates) > 1 and from_ext and how == "queue":
            candidates = (candidates & from_ext) or candidates
        if len({SYSTEMS[c].folder for c in candidates}) == 1:  # e.g. GB+GBC share 'gb'
            return sorted(candidates)[0], how
        return None, "ambiguous: " + ", ".join(sorted(candidates))
    return None, "not in queue and no recognizable ROM inside"


def extract_into(archive_path, target_dir):
    """Extracts via a temp folder so a failure never leaves half a game behind.
    Returns (moved, skipped_existing)."""
    os.makedirs(target_dir, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix=".extract_", dir=target_dir)
    moved, skipped = [], []
    try:
        if archive_path.lower().endswith(".zip"):
            with zipfile.ZipFile(archive_path) as zf:
                zf.extractall(tmp)
        else:
            with py7zr.SevenZipFile(archive_path, mode="r") as zf:
                zf.extractall(path=tmp)
        for root, _dirs, files in os.walk(tmp):
            for fname in files:
                src = os.path.join(root, fname)
                rel = os.path.relpath(src, tmp)
                dst = os.path.join(target_dir, rel)
                if os.path.exists(dst):
                    skipped.append(rel)
                    continue
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                retry_locked(shutil.move, src, dst)
                moved.append(rel)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return moved, skipped


def install_file(path, system, base_dir, delete_after):
    """Puts one downloaded file into its ROM folder.
    Returns (status, detail) where status is 'ok', 'skipped' or 'failed'."""
    name = os.path.basename(path)
    target = os.path.join(base_dir, SYSTEMS[system].folder)

    if name.lower().endswith(".chd"):  # disc image, used as-is
        dst = os.path.join(target, name)
        if os.path.exists(dst):
            return "skipped", "already present"
        os.makedirs(target, exist_ok=True)
        retry_locked(shutil.move, path, dst)
        print(f"    ✅ {name}")
        return "ok", target

    try:
        members = archive_members(path)
    except Exception as exc:
        return "failed", f"cannot read archive ({exc})"
    if not members:
        return "skipped", "empty archive"
    if not members_are_safe(members):
        return "failed", "unsafe paths inside archive, left untouched"
    print(f"    📦 Extracting to {target} ...", end="", flush=True)
    started = time.monotonic()
    try:
        moved, existing = extract_into(path, target)
    except Exception as exc:
        print()
        return "failed", f"extraction failed: {exc}"
    print(f" done in {time.monotonic() - started:,.1f}s")
    for rel in moved:
        print(f"    ✅ {rel}")
    for rel in existing:
        print(f"    ⏩ already there: {rel}")
    if not moved:
        return "skipped", "all files already present"
    if delete_after:
        try:
            retry_locked(os.remove, path)
            print("    🗑️  Archive deleted")
        except OSError as exc:
            print(f"    ⚠️  Could not delete archive: {exc}")
    return "ok", target


def sort_downloads(downloads_dir, base_dir, delete_after, dry_run):
    manifest = load_json(MANIFEST_PATH, {"entries": []})
    title_index, entry_by_key = {}, {}
    for e in manifest["entries"]:
        key = norm_title(e["title"])
        title_index.setdefault(key, set()).add(e["system"])
        entry_by_key.setdefault((key, e["system"]), e)

    if not os.path.isdir(downloads_dir):
        print(f" ❌ Downloads folder not found: {downloads_dir}")
        return {"sorted": 0, "skipped": 0, "failed": 0, "error": "Downloads folder not found"}
    archives = sorted(
        os.path.join(downloads_dir, f) for f in os.listdir(downloads_dir)
        if f.lower().endswith((".zip", ".7z")) and os.path.isfile(os.path.join(downloads_dir, f))
    )
    print(f"\nFound {len(archives)} archive(s) in {downloads_dir}{'  (DRY RUN)' if dry_run else ''}\n")

    ok, skipped, failed = [], [], []
    for index, path in enumerate(archives):
        check_cancel()
        emit("task_progress", done=index, total=len(archives))
        name = os.path.basename(path)
        try:
            members = archive_members(path)
        except Exception as exc:
            print(f" ❌ {name}: cannot read archive ({exc})")
            failed.append((name, str(exc)))
            continue
        if not members:
            print(f" ⏩ {name}: empty archive")
            skipped.append((name, "empty"))
            continue
        if not members_are_safe(members):
            print(f" ⛔ {name}: unsafe paths inside archive, left untouched")
            failed.append((name, "unsafe paths"))
            continue

        system, how = detect_system(path, members, title_index)
        if not system:
            print(f" ⏩ {name}: {how}")
            skipped.append((name, how))
            continue

        target = os.path.join(base_dir, SYSTEMS[system].folder)
        if dry_run:
            print(f" 🔎 {name} -> {target}  ({system}, matched by {how})")
            ok.append((name, target))
            continue

        print(f" 📦 {name} -> {target}  ({system}, matched by {how})")
        status, detail = install_file(path, system, base_dir, delete_after)
        if status == "failed":
            print(f"    ❌ {detail}")
            failed.append((name, detail))
            continue
        if status == "skipped":
            print(f"    ⏩ {detail}; archive kept so you can compare it yourself")
            skipped.append((name, detail))
            continue
        ok.append((name, target))
        entry = entry_by_key.get((norm_title(os.path.splitext(name)[0]), system))
        if entry:
            entry["status"] = "sorted"

    if not dry_run and ok:
        save_json(MANIFEST_PATH, manifest)
        write_html(manifest)

    for name, target in ok:
        emit("item", kind="sort", key=name, title=name, system="", state="sorted", detail=target)
    for name, why in skipped:
        emit("item", kind="sort", key=name, title=name, system="", state="skipped", detail=why)
    for name, why in failed:
        emit("item", kind="sort", key=name, title=name, system="", state="failed", detail=why)
    print(f"\n{'=' * 60}\n SORT SUMMARY{'  (DRY RUN)' if dry_run else ''}\n{'=' * 60}")
    print(f"  ✅ Sorted:   {len(ok)}")
    print(f"  ⏩ Skipped:  {len(skipped)}")
    print(f"  ❌ Failed:   {len(failed)}")
    for name, why in failed:
        print(f"     - {name}: {why}")
    print()
    return {"sorted": len(ok), "skipped": len(skipped), "failed": len(failed), "dry_run": dry_run}


# --------------------------------------------------------------------------- #
# BOXART: covers for TWiLight Menu++
# --------------------------------------------------------------------------- #
class GameTDB(HttpClient):
    site = "GameTDB"
    delay = GAMETDB_DELAY

    def __init__(self):
        super().__init__()
        self.session.headers.update(GAMETDB_HEADERS)

    def _get_png(self, url):
        self.throttle()
        try:
            res = self.session.get(url, timeout=TIMEOUT)
        except requests.RequestException:
            return None
        if res.status_code == 200 and res.content[:8] == b"\x89PNG\r\n\x1a\n":
            return res.content
        return None

    def cover(self, code):
        """PNG bytes of a game's DS cover sized for TWiLight, or None. Tries the
        128x115 'coverS' art first, then shrinks GameTDB's full box scan."""
        regions = GAMETDB_REGIONS.get(code[-1], ["US", "EN"])
        for region in regions:
            png = self._get_png(GAMETDB_COVER_URL.format(region=region, code=code))
            if png:
                return png
        for region in regions:
            png = self._get_png(GAMETDB_BOX_URL.format(region=region, code=code))
            if png:
                return shrink_png(png, BOXART_SIZE)
        return None


def shrink_png(data, size):
    """Fits a PNG inside size (w, h) keeping its shape; None without Pillow."""
    try:
        from io import BytesIO
        from PIL import Image
    except ImportError:
        return None
    with Image.open(BytesIO(data)) as img:
        img = img.convert("RGB")
        img.thumbnail(size, Image.LANCZOS)
        out = BytesIO()
        img.save(out, "PNG", optimize=True)
        return out.getvalue()


# '(USA)', '(Europe) (En,Fr)', '(USA, Australia)': an official No-Intro dump.
# Hacks and homebrew often reuse another game's code, so they get no cover.
OFFICIAL_DUMP = re.compile(
    r"\((?:[^)]*\b)?(?:USA|Europe|Japan|World|Australia|Korea|China|Asia|Canada|France|Germany|"
    r"Spain|Italy|Netherlands|Sweden|Scandinavia|United Kingdom|Brazil|Taiwan|Hong Kong)\b[^)]*\)")


def nds_game_code(path):
    """The 4-character game code from an .nds header (offset 0x0C), or None
    for homebrew, which uses '####' or blanks."""
    try:
        with open(path, "rb") as fh:
            header = fh.read(0x10)
    except OSError:
        return None
    code = header[0x0C:0x10].decode("ascii", "replace")
    return code if re.fullmatch(r"[A-Z0-9]{4}", code) else None


def default_boxart_dir(base_dir):
    """F:\\roms -> F:\\_nds\\TWiLightMenu\\boxart (TWiLight's layout)."""
    return os.path.join(os.path.dirname(os.path.abspath(base_dir).rstrip("\\/")),
                        "_nds", "TWiLightMenu", "boxart")


def fetch_boxart(base_dir, boxart_dir=None, quiet=False):
    """Adds a cover for every DS/DSi game in base_dir that has none yet."""
    boxart_dir = boxart_dir or default_boxart_dir(base_dir)
    if not os.path.isdir(os.path.dirname(boxart_dir)):
        print(f" ❌ TWiLight Menu++ folder not found: {os.path.dirname(boxart_dir)}")
        print("    Pass --boxart-dir if your SD card is laid out differently.")
        return None
    os.makedirs(boxart_dir, exist_ok=True)
    existing = {f.lower() for f in os.listdir(boxart_dir)}

    games = []
    for folder in BOXART_ROM_FOLDERS:
        rom_dir = os.path.join(base_dir, folder)
        if os.path.isdir(rom_dir):
            games += [os.path.join(rom_dir, f) for f in sorted(os.listdir(rom_dir))
                      if f.lower().endswith((".nds", ".dsi", ".srl"))]
    if not quiet:
        print(f"\n🖼️  Box art for {len(games)} DS/DSi file(s) -> {boxart_dir}\n")

    tdb = GameTDB()
    added, had, missing, homebrew = [], [], [], []
    done_codes = set()
    for index, path in enumerate(games):
        check_cancel()
        emit("task_progress", done=index, total=len(games))
        name = os.path.basename(path)
        code = nds_game_code(path)
        if not code or not OFFICIAL_DUMP.search(name):
            homebrew.append(name)
            emit("item", kind="boxart", key=name, title=name, system="DS", state="skipped",
                 detail="hack or homebrew")
            continue
        if f"{code}.png".lower() in existing or f"{name}.png".lower() in existing or code in done_codes:
            had.append(name)
            continue
        png = tdb.cover(code)
        if not png:
            print(f" ❔ {code}  no cover on GameTDB: {name}")
            missing.append(name)
            emit("item", kind="boxart", key=name, title=name, system="DS", state="missing", detail=code)
            continue
        tmp = os.path.join(boxart_dir, f"{code}.png.tmp")
        with open(tmp, "wb") as fh:
            fh.write(png)
        os.replace(tmp, os.path.join(boxart_dir, f"{code}.png"))
        done_codes.add(code)
        added.append(name)
        print(f" 🖼️  {code}  {name}")
        emit("item", kind="boxart", key=name, title=name, system="DS", state="added", detail=code)

    print(f"\n BOX ART: 🖼️ added {len(added)} · ✅ already had {len(had)} · "
          f"❔ none on GameTDB {len(missing)} · 🛠️ hacks/homebrew skipped {len(homebrew)}\n")
    if homebrew and not quiet:
        print("    Skipped (not an official dump, so the header code may belong to another game):")
        for name in homebrew:
            print(f"      - {name}")
        print(f"    For one of these, drop a 128x115 PNG named '<file name>.png' into {boxart_dir}\n")
    return added, had, missing, homebrew


# --------------------------------------------------------------------------- #
# BACKUP: zip the SD card's saves to the PC
# --------------------------------------------------------------------------- #
def collect_backup_files(base_dir):
    """{path inside the zip: full path} for every save and extra worth keeping.
    Paths are relative to the SD card root, so a restore is a plain copy back."""
    sd_root = os.path.dirname(os.path.abspath(base_dir).rstrip("\\/"))
    found = {}

    def add(path):
        rel = os.path.relpath(path, sd_root).replace("\\", "/")
        found[rel] = path

    for root, dirs, files in os.walk(base_dir):
        in_saves = "saves" in {part.lower() for part in os.path.relpath(root, base_dir).split(os.sep)}
        for name in files:
            if in_saves or name.lower().endswith(SAVE_EXTS):
                add(os.path.join(root, name))
    for extra in BACKUP_EXTRAS:
        path = os.path.join(sd_root, *extra.split("/"))
        if os.path.isfile(path):
            add(path)
        elif os.path.isdir(path):
            for root, _dirs, files in os.walk(path):
                for name in files:
                    add(os.path.join(root, name))
    return sd_root, dict(sorted(found.items()))


def human_size(n):
    return f"{n / 1048576:,.1f} MB" if n >= 1048576 else f"{n / 1024:,.0f} KB"


def file_sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def list_backups(backup_dir=BACKUP_DIR):
    if not os.path.isdir(backup_dir):
        return []
    return sorted(os.path.join(backup_dir, f) for f in os.listdir(backup_dir)
                  if f.startswith("saves-") and f.endswith(".zip"))


def backup_saves(base_dir, backup_dir=BACKUP_DIR, keep=0, force=False):
    """Zips every save (and the extras above) into backup_dir. Skips when
    nothing changed since the last backup, unless force. keep > 0 deletes the
    oldest backups beyond that many."""
    if not os.path.isdir(base_dir):
        print(f" ❌ ROM folder not found: {base_dir} (is the SD card plugged in?)")
        return None
    sd_root, files = collect_backup_files(base_dir)
    if not files:
        print(f" ℹ️  No saves found under {base_dir}.")
        return None
    hashes = {rel: file_sha256(path) for rel, path in files.items()}
    saves = sum(1 for rel in files if rel.lower().endswith(SAVE_EXTS))
    size = sum(os.path.getsize(p) for p in files.values())
    print(f"\n💾 {saves} save file(s) + {len(files) - saves} other file(s), "
          f"{human_size(size)} from {sd_root}")

    previous = list_backups(backup_dir)
    if previous and not force:
        try:
            with zipfile.ZipFile(previous[-1]) as zf:
                last = json.loads(zf.read("backup-manifest.json"))["sha256"]
        except (KeyError, ValueError, OSError, zipfile.BadZipFile):
            last = None
        if last == hashes:
            print(f" ✅ Nothing changed since {os.path.basename(previous[-1])}; no new backup needed.\n")
            return previous[-1]
        if last:
            new = sorted(set(hashes) - set(last))
            changed = sorted(r for r in hashes if r in last and hashes[r] != last[r])
            gone = sorted(set(last) - set(hashes))
            for label, items in (("new", new), ("changed", changed), ("no longer on card", gone)):
                for rel in items:
                    print(f"    {label:>17}: {rel}")

    os.makedirs(backup_dir, exist_ok=True)
    stamp = time.strftime("%Y-%m-%d_%H%M%S")
    target = os.path.join(backup_dir, f"saves-{stamp}.zip")
    n = 2
    while os.path.exists(target):  # never overwrite a backup made in the same second
        target = os.path.join(backup_dir, f"saves-{stamp}_{n}.zip")
        n += 1
    tmp = target + ".tmp"
    manifest = {"created": time.strftime("%Y-%m-%d %H:%M:%S"), "sd_root": sd_root, "sha256": hashes}
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for rel, path in files.items():
            zf.write(path, rel)
        zf.writestr("backup-manifest.json", json.dumps(manifest, indent=2))
    with zipfile.ZipFile(tmp) as zf:  # verify before keeping it
        bad = zf.testzip()
        stored = set(zf.namelist()) - {"backup-manifest.json"}
    if bad or stored != set(files):
        os.remove(tmp)
        raise RuntimeError(f"backup failed verification ({bad or 'file list mismatch'})")
    os.replace(tmp, target)
    print(f" ✅ Backup saved and verified: {target} ({human_size(os.path.getsize(target))})")

    if keep > 0:
        for old in list_backups(backup_dir)[:-keep]:
            os.remove(old)
            print(f" 🗑️  Removed old backup {os.path.basename(old)} (keeping {keep})")
    print("    To restore, copy files from the zip back to the same paths on the SD card.\n")
    return target


# --------------------------------------------------------------------------- #
# DOWNLOAD: fetch queued games from lolroms.com and install them
# --------------------------------------------------------------------------- #
def download_queue(base_dir, delete_after, systems=None, max_games=None, dry_run=False,
                   connections=DEFAULT_CONNECTIONS, boxart_after=True, extra_have=None):
    """Downloads pending queue entries from lolroms and installs them.
    Returns a summary dict (also used by the GUI)."""
    connections = max(1, min(int(connections), MAX_CONNECTIONS))
    manifest = load_json(MANIFEST_PATH, {"entries": []})
    dupes = dedupe_manifest(manifest)
    if dupes:
        print(f"\n ♊ {dupes} queued entr{'y is another release' if dupes == 1 else 'ies are other releases'}"
              " of games already listed or installed; skipping them.")
        if not dry_run:
            save_json(MANIFEST_PATH, manifest)
    pending = [e for e in manifest["entries"]
               if e.get("status") not in DONE_STATUSES and (not systems or e["system"] in systems)]
    summary = {"installed": 0, "matched": 0, "owned": 0, "missing": 0, "failed": 0, "dry_run": dry_run}
    if not pending:
        print("\nNothing pending in the queue. Run LIST first.\n")
        return summary
    total = min(len(pending), max_games) if max_games else len(pending)
    print(f"\n{len(pending)} queued game(s) to fetch from lolroms.com{'  (DRY RUN)' if dry_run else ''}\n")

    lol = Lolroms()
    have_cache = {}
    ok, owned, missing, failed = [], [], [], []
    started = 0

    def item(entry, state, detail=""):
        emit("item", kind="download", key=entry["id"], title=entry["title"],
             system=entry["system"], state=state, detail=detail)

    try:
        for entry in pending:
            check_cancel()
            if max_games and started >= max_games:
                break
            emit("task_progress", done=len(ok) + len(owned) + len(missing) + len(failed), total=total)
            system, title = entry["system"], entry["title"]
            target = os.path.join(base_dir, SYSTEMS[system].folder)
            print(f"[{system}] {title}")
            item(entry, "matching")

            if system not in have_cache:
                # extra_have: titles already on a DSi reached over Wi-Fi (scpDS)
                have_cache[system] = local_index(target) | set((extra_have or {}).get(system, ()))
            # (a version you picked from a search is fetched even if you have another one)
            if not entry.get("file") and norm_title(title) in have_cache[system]:
                print("    ⏩ Already in your ROM folder")
                entry["status"] = "sorted"
                owned.append((system, title))
                item(entry, "owned", "already on the SD card")
                continue

            try:
                listing = lol.listing(system)
            except Cancelled:
                raise
            except Exception as exc:
                print(f"    ❌ Could not read the lolroms listing: {exc}")
                failed.append((system, title, str(exc)))
                item(entry, "failed", f"lolroms listing: {exc}")
                continue
            if listing is None:
                print("    ⏩ lolroms has no folder for this system; download it from the list page")
                missing.append((system, title, "system not on lolroms"))
                item(entry, "missing", "system not on lolroms")
                continue

            if entry.get("file"):  # picked from a lolroms search: exactly that file
                choice = next((c for files in [listing.get(norm_title(title), [])] + list(listing.values())
                               for c in files if c[0] == entry["file"]), None)
            else:
                choice = pick_release(listing.get(norm_title(title), []), entry.get("regions") or [])
            if not choice:
                print("    ❔ No retail release with this exact title on lolroms")
                entry["status"] = "no-match"
                missing.append((system, title, "no match"))
                item(entry, "missing", "no retail release with this title on lolroms")
                continue
            filename, url = choice
            print(f"    🎯 {filename}")
            started += 1
            if dry_run:
                ok.append((system, title))
                item(entry, "done", f"would download {filename}")
                continue

            dest = os.path.join(DOWNLOAD_DIR, safe_filename(filename))
            os.makedirs(DOWNLOAD_DIR, exist_ok=True)
            item(entry, "downloading", filename)
            try:
                if os.path.exists(dest):
                    print("    ♻️  Using the earlier completed download")
                else:
                    lol.download(url, dest, connections)
            except Cancelled:
                raise
            except Exception as exc:
                print(f"    ❌ {exc}")
                failed.append((system, title, str(exc)))
                item(entry, "failed", str(exc))
                continue

            item(entry, "installing", target)
            status, detail = install_file(dest, system, base_dir, delete_after)
            if status == "failed":
                print(f"    ❌ {detail}")
                if detail.startswith("cannot read archive"):
                    os.remove(dest)  # corrupt download; fetch fresh next time
                failed.append((system, title, detail))
                item(entry, "failed", detail)
                continue
            if status == "skipped":
                print(f"    ⏩ {detail}")
                if delete_after and os.path.exists(dest):
                    os.remove(dest)
            entry["status"] = "sorted"
            entry["source"] = url
            have_cache[system].add(norm_title(title))
            ok.append((system, title))
            item(entry, "done", filename)
            save_json(MANIFEST_PATH, manifest)  # progress survives Ctrl+C / Stop
            emit("state_changed", what=["library", "queue", "state"])
    finally:
        if not dry_run:
            save_json(MANIFEST_PATH, manifest)
            write_html(manifest)
    emit("task_progress", done=total, total=total)

    if not dry_run and boxart_after:
        # New DS games get their covers straight away (only if TWiLight is there).
        if any(system == "DS" for system, _ in ok) and os.path.isdir(os.path.dirname(default_boxart_dir(base_dir))):
            try:
                fetch_boxart(base_dir, quiet=True)
            except Cancelled:
                raise
            except Exception as exc:
                print(f" ⚠️  Box art step failed: {exc}")

    print(f"\n{'=' * 60}\n DOWNLOAD SUMMARY{'  (DRY RUN)' if dry_run else ''}\n{'=' * 60}")
    print(f"  {'🎯 Matched' if dry_run else '✅ Installed'}:       {len(ok)}")
    print(f"  ⏩ Already owned:   {len(owned)}")
    print(f"  ❔ Not on lolroms:  {len(missing)}")
    print(f"  ❌ Failed:          {len(failed)}")
    for system, title, why in missing:
        print(f"     ❔ [{system}] {title} ({why})")
    for system, title, why in failed:
        print(f"     ❌ [{system}] {title}: {why}")
    if missing:
        print(f"\n  Games not found stay on the list page for manual download:\n  {HTML_PATH}")
    print()
    summary.update(installed=0 if dry_run else len(ok), matched=len(ok), owned=len(owned),
                   missing=len(missing), failed=len(failed))
    return summary


# --------------------------------------------------------------------------- #
# Entry points
# --------------------------------------------------------------------------- #
def interactive():
    settings = load_json(SETTINGS_PATH, {})
    print("=" * 60)
    print("            Vimm's Lair ROM Helper")
    print("=" * 60)
    print("  1) LIST            - build a list of top games (Vimm's Lair / Wikipedia)")
    print("  2) DOWNLOAD        - fetch queued games from lolroms.com and install them")
    print("  3) LIST + DOWNLOAD - both, one after the other")
    print("  4) SORT            - extract archives you downloaded yourself")
    print("  5) BOXART          - add missing TWiLight Menu++ covers from GameTDB")
    print("  6) BACKUP          - zip your SD card saves to this PC")
    choice = ask("Choose 1-6", settings.get("mode", "3"))[:1]
    if choice not in "123456":
        choice = "3"
    settings["mode"] = choice

    saved = settings.get("base_dir") or ""
    suggestion = saved if saved and os.path.isdir(saved) else (guess_base_dir() or saved)
    base_dir = ask("ROM folder on your SD card (e.g. E:\\roms or /Volumes/SD/roms)", suggestion)
    while not base_dir:
        base_dir = ask("Please enter the roms folder on your SD card", "")
    base_dir = os.path.abspath(base_dir)
    settings["base_dir"] = base_dir

    if choice == "5":
        save_json(SETTINGS_PATH, settings)
        fetch_boxart(base_dir)
        return
    if choice == "6":
        save_json(SETTINGS_PATH, settings)
        backup_saves(base_dir)
        return

    if choice == "4":
        downloads = os.path.abspath(ask("Downloads folder", settings.get("downloads", DEFAULT_DOWNLOADS)))
        delete_after = ask_yes_no("Delete archives after successful extraction?", True)
        dry_run = ask_yes_no("Dry run (only show what would happen)?", False)
        settings["downloads"] = downloads
        save_json(SETTINGS_PATH, settings)
        sort_downloads(downloads, base_dir, delete_after, dry_run)
        return

    if choice == "2":
        delete_after = ask_yes_no("Delete archives after successful extraction?", True)
        dry_run = ask_yes_no("Dry run (show matches, download nothing)?", False)
        save_json(SETTINGS_PATH, settings)
        download_queue(base_dir, delete_after, dry_run=dry_run,
                       connections=settings.get("connections", DEFAULT_CONNECTIONS))
        return

    print("\nSystems: " + ", ".join(SYSTEMS))
    while True:
        systems, problems = parse_systems(ask("Systems, comma separated", settings.get("systems", "DS")))
        for p in problems:
            print(f"  ⚠️  Skipping {p}")
        if systems:
            break
        print("  Please enter at least one valid system.")
    source = ask("List source (vimm = monthly downloads, wikipedia = all-time sales, both)",
                 settings.get("source", "both")).lower()
    if source not in LIST_SOURCES:
        print("  ⚠️  Unknown source, using both")
        source = "both"
    region = ask(f"Region filter ({', '.join(REGION_CHOICES)})", settings.get("region", "ALL")).upper()
    if region not in REGION_CHOICES:
        print("  ⚠️  Unknown region, using ALL")
        region = "ALL"
    raw_max = ask("New games to queue per system (number, or 'all')", settings.get("max", "30")).lower()
    max_per_system = None if raw_max in ("all", "0") else (int(raw_max) if raw_max.isdigit() else 30)

    delete_after = dry_run = False
    if choice == "3":
        delete_after = ask_yes_no("Delete archives after successful extraction?", True)
        dry_run = ask_yes_no("Dry run (show matches, download nothing)?", False)

    settings.update(systems=",".join(systems), region=region, max=raw_max, source=source)
    save_json(SETTINGS_PATH, settings)
    build_list(systems, max_per_system, region, base_dir, source)
    if choice == "3":
        download_queue(base_dir, delete_after, systems=systems, dry_run=dry_run,
                       connections=settings.get("connections", DEFAULT_CONNECTIONS))


BASE_DIR_HELP = ("the roms folder on your SD card, e.g. E:\\roms or /Volumes/SD/roms "
                 "(default: the saved one, else the SD card with TWiLight Menu++ on it)")


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Top-games list from Vimm's Lair, downloads from lolroms.com, ROM sorter.")
    sub = parser.add_subparsers(dest="cmd")

    p_list = sub.add_parser("list", help="build the download list")
    p_list.add_argument("--systems", default="DS", help="comma separated, e.g. DS,GBA,SNES")
    p_list.add_argument("--max", default="30", help="new games per system, or 'all'")
    p_list.add_argument("--region", default="ALL", choices=REGION_CHOICES, type=str.upper)
    p_list.add_argument("--source", default="both", choices=LIST_SOURCES, type=str.lower,
                        help="vimm (monthly downloads), wikipedia (all-time sales) or both (merged)")
    p_list.add_argument("--base-dir", default=None, help=BASE_DIR_HELP)

    p_dl = sub.add_parser("download", help="fetch queued games from lolroms.com and install them")
    p_dl.add_argument("--systems", default="", help="only these systems (default: whole queue)")
    p_dl.add_argument("--max", type=int, default=0, help="stop after this many downloads (0 = no limit)")
    p_dl.add_argument("--base-dir", default=None, help=BASE_DIR_HELP)
    p_dl.add_argument("--keep-archives", action="store_true")
    p_dl.add_argument("--dry-run", action="store_true", help="show matches, download nothing")
    p_dl.add_argument("--connections", type=int, default=DEFAULT_CONNECTIONS,
                      help=f"parallel connections per file, 1-{MAX_CONNECTIONS} (default {DEFAULT_CONNECTIONS})")

    p_art = sub.add_parser("boxart", help="add missing TWiLight Menu++ covers from GameTDB")
    p_art.add_argument("--base-dir", default=None, help=BASE_DIR_HELP)
    p_art.add_argument("--boxart-dir", default=None,
                       help="default: <SD root>\\_nds\\TWiLightMenu\\boxart next to the ROM folder")

    p_bak = sub.add_parser("backup", help="zip the SD card's saves to this PC")
    p_bak.add_argument("--base-dir", default=None, help=BASE_DIR_HELP)
    p_bak.add_argument("--to", default=BACKUP_DIR, help=f"backup folder (default {BACKUP_DIR})")
    p_bak.add_argument("--keep", type=int, default=0, help="keep only the newest N backups (0 = keep all)")
    p_bak.add_argument("--force", action="store_true", help="back up even if nothing changed")
    p_bak.add_argument("--list", action="store_true", help="list existing backups and exit")

    p_sort = sub.add_parser("sort", help="extract downloaded archives into ROM folders")
    p_sort.add_argument("--downloads", default=DEFAULT_DOWNLOADS)
    p_sort.add_argument("--base-dir", default=None, help=BASE_DIR_HELP)
    p_sort.add_argument("--keep-archives", action="store_true")
    p_sort.add_argument("--dry-run", action="store_true")

    args = parser.parse_args(argv)
    prune_unsupported_queue()
    if args.cmd and not (args.cmd == "backup" and args.list):
        args.base_dir = resolve_base_dir(args.base_dir)
    try:
        if args.cmd == "list":
            systems, problems = parse_systems(args.systems)
            for p in problems:
                print(f"⚠️  Skipping {p}")
            if not systems:
                parser.error("no valid systems given")
            max_n = None if args.max.lower() in ("all", "0") else int(args.max)
            build_list(systems, max_n, args.region, os.path.abspath(args.base_dir), args.source)
        elif args.cmd == "download":
            systems = None
            if args.systems:
                systems, problems = parse_systems(args.systems)
                for p in problems:
                    print(f"⚠️  Skipping {p}")
            download_queue(os.path.abspath(args.base_dir), not args.keep_archives,
                           systems=systems, max_games=args.max or None, dry_run=args.dry_run,
                           connections=args.connections)
        elif args.cmd == "backup":
            if args.list:
                found = list_backups(args.to)
                for path in found:
                    print(f"  {os.path.basename(path)}  {human_size(os.path.getsize(path))}")
                print(f"{len(found)} backup(s) in {args.to}")
            else:
                backup_saves(os.path.abspath(args.base_dir), args.to, args.keep, args.force)
        elif args.cmd == "boxart":
            fetch_boxart(os.path.abspath(args.base_dir), args.boxart_dir)
        elif args.cmd == "sort":
            sort_downloads(os.path.abspath(args.downloads), os.path.abspath(args.base_dir),
                           not args.keep_archives, args.dry_run)
        else:
            interactive()
    except KeyboardInterrupt:
        print("\nStopped.")
        return 130
    return 0


if __name__ == "__main__":
    sys.exit(main())
