#!/usr/bin/env python3
"""Builds the Windows app: dist/ROM Tools.exe and dist/ROM-Tools-Windows.zip.

The .exe is one file with Python and everything ROM Tools needs inside, so the
person you give it to doesn't have to install anything. It keeps its data
(queue, settings, save backups, removed files) in Documents\\ROM Tools.

    python -m pip install -r requirements.txt pyinstaller
    python build_exe.py

The zip holds the .exe, scpDS.nds (the DSi app for the Wireless page), the
licence and a short read-me. Build it from a clean checkout of what you
want to share: everything imported by rom_tools_app.py goes into the .exe.
"""
import os
import re
import shutil
import subprocess
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
NAME = "ROM Tools"
DIST = os.path.join(HERE, "dist")
WORK = os.path.join(HERE, "build")

README = """ROM Tools {version}
=================

Double-click "ROM Tools.exe" to start it. Nothing to install.
New to it? Click "Guide" in the app's sidebar: it explains everything step by step.

The first time, Windows may say "Windows protected your PC" because the app
isn't signed: click "More info", then "Run anyway".

* Insert your SD card (with TWiLight Menu++ on it): ROM Tools finds it by itself.
* No card reader? Use the Wireless page with scpDS: copy scpDS.nds to your SD card
  (for example into roms/nds), start it on the DSi, then click "Find my DSi".
* Its own files (download queue, settings, save backups and anything it removed
  from the card) are kept in Documents\\ROM Tools.
* Want a desktop icon? Run: "ROM Tools.exe" --shortcut

More: https://github.com/YNWho-0/rom-tools
"""


def app_version():
    text = open(os.path.join(HERE, "rom_tools_app.py"), encoding="utf-8").read()
    return re.search(r'APP_VERSION = "([^"]+)"', text).group(1)


def main():
    try:
        import PyInstaller  # noqa: F401
    except ImportError:
        sys.exit("PyInstaller is missing: python -m pip install pyinstaller")
    version = app_version()
    sep = os.pathsep  # PyInstaller's --add-data separator
    cmd = [
        sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--onefile", "--windowed",
        "--name", NAME,
        "--icon", os.path.join(HERE, "ui", "app.ico"),
        "--add-data", f"{os.path.join(HERE, 'ui')}{sep}ui",
        "--distpath", DIST, "--workpath", WORK, "--specpath", WORK,
        # Not used by the app; keeps the .exe smaller.
        "--exclude-module", "matplotlib", "--exclude-module", "numpy", "--exclude-module", "pytest",
        os.path.join(HERE, "rom_tools_app.py"),
    ]
    print(" ".join(f'"{c}"' if " " in c else c for c in cmd))
    subprocess.run(cmd, check=True, cwd=HERE)

    exe = os.path.join(DIST, f"{NAME}.exe")
    if not os.path.isfile(exe):
        sys.exit(f"Build finished but {exe} is missing")
    zip_path = os.path.join(DIST, "ROM-Tools-Windows.zip")
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.write(exe, f"ROM Tools/{NAME}.exe")
        nds = os.path.join(HERE, "scpDS", "scpDS.nds")
        if os.path.isfile(nds):
            zf.write(nds, "ROM Tools/scpDS.nds")
        zf.write(os.path.join(HERE, "LICENSE"), "ROM Tools/LICENSE.txt")
        zf.writestr("ROM Tools/Read me.txt", README.format(version=version).replace("\n", "\r\n"))
    shutil.rmtree(WORK, ignore_errors=True)
    size = os.path.getsize(exe) / 1e6
    print(f"\nBuilt {exe} ({size:.0f} MB)\n      {zip_path} ({os.path.getsize(zip_path) / 1e6:.0f} MB)")


if __name__ == "__main__":
    main()
