#!/usr/bin/env bash
# Starts ROM Tools on macOS or Linux. On macOS you can double-click this file;
# on Linux run it from a terminal:  ./"ROM Tools.command"
cd "$(dirname "$0")" || exit 1
PY="$(command -v python3 || command -v python)"
if [ -z "$PY" ]; then
    echo "Python 3 is not installed. Get it from https://www.python.org/downloads/"
    exit 1
fi
exec "$PY" rom_tools_app.py "$@"
