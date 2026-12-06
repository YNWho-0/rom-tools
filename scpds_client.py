"""
Client for scpDS, the DSi FTP server in scpDS/.

scpDS serves the DSi's SD card as /sd (and a flashcard as /fat) over plain FTP
with MLSD, SIZE, MDTM/MFMT, REST/APPE, RNFR/RNTO and SITE UNZIP. Its greeting
is "220 scpDS FTP server ready.", which discover() uses to find it on the LAN.

Wi-Fi on the DSi is slow (~0.7 MB/s up), so uploads go to "<name>.part",
resume with APPE after an interruption, and are renamed into place only once
complete, so TWiLight Menu++ never sees half a game.
"""

import ftplib
import ipaddress
import os
import posixpath
import socket
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import vimm_rom_helper as core

GREETING_MARK = "scpDS"
DEFAULT_PORT = 21
CHUNK = 32 * 1024


class ScpDSError(Exception):
    """Something the user can act on (can't connect, login refused...)."""


def _unreachable(host, port, exc):
    return ScpDSError(f"Can't reach scpDS at {host}:{port}. Is scpDS open on the DSi, with the lid open, "
                      f"and on the same Wi-Fi as this PC? ({exc})")


class ScpDS:
    def __init__(self, host, port=DEFAULT_PORT, user="", password="", timeout=20):
        if not host:
            raise ScpDSError("Set the DSi's IP address first (it's on the top screen of scpDS), "
                             "or use Find my DSi.")
        self.host, self.port = host, int(port or DEFAULT_PORT)
        self.user, self.password, self.timeout = user, password, timeout
        self.ftp = None
        self.greeting = ""

    # -- connection --------------------------------------------------------
    def connect(self):
        ftp = ftplib.FTP(timeout=self.timeout)
        ftp.encoding = "utf-8"
        try:
            self.greeting = ftp.connect(self.host, self.port, timeout=self.timeout)
        except OSError as exc:
            raise _unreachable(self.host, self.port, exc)
        try:
            ftp.login(self.user or "anonymous", self.password or "romtools@")
        except ftplib.error_perm as exc:
            ftp.close()
            raise ScpDSError(f"scpDS refused the login ({exc}). Check the user name and password "
                             "in Wireless settings and in sd:/scpDS/config.txt.")
        except OSError as exc:
            raise _unreachable(self.host, self.port, exc)
        try:
            ftp.sendcmd("OPTS UTF8 ON")
        except ftplib.Error:
            pass
        ftp.set_pasv(True)
        ftp.voidcmd("TYPE I")
        self.ftp = ftp
        return self

    def close(self):
        if self.ftp:
            try:
                self.ftp.quit()
            except (ftplib.Error, OSError):
                self.ftp.close()
            self.ftp = None

    def __enter__(self):
        return self.connect()

    def __exit__(self, *exc):
        self.close()

    @property
    def is_scpds(self):
        return GREETING_MARK in (self.greeting or "")

    def ping(self):
        start = time.perf_counter()
        self.ftp.voidcmd("NOOP")
        return (time.perf_counter() - start) * 1000

    # -- listing -------------------------------------------------------------
    def listdir(self, path):
        """[{name, type: 'file'|'dir', size, modify}] for one folder; [] if missing."""
        try:
            entries = list(self.ftp.mlsd(path, facts=["type", "size", "modify"]))
        except ftplib.error_perm:
            return []
        out = []
        for name, facts in entries:
            kind = facts.get("type", "")
            if name in (".", "..") or kind in ("cdir", "pdir"):
                continue
            out.append({"name": name, "type": "dir" if kind == "dir" else "file",
                        "size": int(facts.get("size", 0) or 0), "modify": facts.get("modify")})
        return out

    def walk(self, top):
        """Like os.walk over FTP: yields (dirpath, dir_entries, file_entries)."""
        core.check_cancel()
        entries = self.listdir(top)
        dirs = [e for e in entries if e["type"] == "dir"]
        files = [e for e in entries if e["type"] == "file"]
        yield top, dirs, files
        for d in dirs:
            yield from self.walk(posixpath.join(top, d["name"]))

    def size(self, path):
        try:
            return self.ftp.size(path)
        except ftplib.error_perm:
            return None

    def exists(self, path):
        return self.size(path) is not None

    # -- changes -------------------------------------------------------------
    def mkdirs(self, path):
        parts = [p for p in path.split("/") if p]
        current = ""
        for part in parts:
            current += "/" + part
            if len(parts) and current.count("/") == 1:
                continue  # /sd or /fat always exists
            try:
                self.ftp.mkd(current)
            except ftplib.error_perm:
                pass  # already there

    def delete(self, path):
        try:
            self.ftp.delete(path)
            return True
        except ftplib.error_perm:
            return False

    def rename(self, src, dst):
        self.ftp.rename(src, dst)

    def rmdir(self, path):
        try:
            self.ftp.rmd(path)
        except ftplib.error_perm as exc:
            raise ScpDSError(f"Couldn't remove the folder {path} on the DSi ({exc})")

    def site_unzip(self, zip_path, into_folder=False, timeout=600):
        """Extracts a zip on the DSi itself (scpDS SITE UNZIP / UNZIPDIR). Returns the reply."""
        old = self.ftp.sock.gettimeout()
        self.ftp.sock.settimeout(timeout)  # the DSi unzips slowly; it reports progress as it goes
        try:
            return self.ftp.sendcmd(f'SITE {"UNZIPDIR" if into_folder else "UNZIP"} "{zip_path}"')
        except ftplib.error_perm as exc:
            raise ScpDSError(f"The DSi couldn't extract it ({exc})")
        finally:
            self.ftp.sock.settimeout(old)

    def set_mtime(self, path, timestamp):
        stamp = time.strftime("%Y%m%d%H%M%S", time.gmtime(timestamp))
        try:
            self.ftp.sendcmd(f"MFMT {stamp} {path}")
        except ftplib.Error:
            pass

    # -- transfers -------------------------------------------------------------
    def upload(self, local, remote, label=None):
        """Sends local to remote via remote.part (resumable), then renames it into place.
        Returns bytes sent."""
        total = os.path.getsize(local)
        part = remote + ".part"
        self.mkdirs(posixpath.dirname(remote))
        have = self.size(part) or 0
        if have > total:
            self.delete(part)
            have = 0
        progress = core.Progress(total, have, connections=1, label=label or os.path.basename(local),
                                 direction="up")
        sent = 0
        if have < total:
            with open(local, "rb") as fh:
                fh.seek(have)
                conn = self.ftp.transfercmd(("APPE " if have else "STOR ") + part)
                try:
                    while True:
                        core.check_cancel()
                        block = fh.read(CHUNK)
                        if not block:
                            break
                        conn.sendall(block)
                        sent += len(block)
                        progress.add(len(block))
                        progress.render()
                finally:
                    conn.close()
                self.ftp.voidresp()
        progress.render(final=True)
        got = self.size(part)
        if got != total:
            raise ScpDSError(f"{os.path.basename(local)}: the DSi has {got} of {total} bytes; "
                             "run it again to resume")
        if self.exists(remote):
            self.delete(remote)
        self.rename(part, remote)
        self.set_mtime(remote, os.path.getmtime(local))
        return sent

    def download(self, remote, local, label=None):
        """Copies remote to local (via local.part). Returns bytes received."""
        total = self.size(remote) or 0
        os.makedirs(os.path.dirname(local) or ".", exist_ok=True)
        tmp = local + ".part"
        progress = core.Progress(total, 0, connections=1, label=label or posixpath.basename(remote),
                                 direction="down")
        got = 0
        with open(tmp, "wb") as fh:
            conn = self.ftp.transfercmd("RETR " + remote)
            try:
                while True:
                    core.check_cancel()
                    block = conn.recv(CHUNK)
                    if not block:
                        break
                    fh.write(block)
                    got += len(block)
                    progress.add(len(block))
                    if total > 256 * 1024:
                        progress.render()
            finally:
                conn.close()
            self.ftp.voidresp()
        if total and got != total:
            os.remove(tmp)
            raise ScpDSError(f"{posixpath.basename(remote)}: received {got} of {total} bytes")
        os.replace(tmp, local)
        return got

    def read_head(self, remote, length=0x200):
        """First bytes of a file (e.g. a ROM header) without fetching the rest."""
        data = bytearray()
        conn = self.ftp.transfercmd("RETR " + remote)
        try:
            while len(data) < length:
                block = conn.recv(length - len(data))
                if not block:
                    break
                data.extend(block)
        finally:
            conn.close()
        # The server notices the closed data connection and answers 226 or 426.
        try:
            self.ftp.voidresp()
        except (ftplib.error_temp, ftplib.error_perm, ftplib.error_reply):
            pass
        return bytes(data)


# --------------------------------------------------------------------------- #
# Finding the DSi on the local network
# --------------------------------------------------------------------------- #
def local_networks():
    """Private IPv4 /24 networks this PC is on (Wi-Fi/Ethernet first)."""
    addrs = []
    try:  # the address used for outbound traffic (no packet is sent)
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        probe.connect(("192.0.2.1", 9))
        addrs.append(probe.getsockname()[0])
        probe.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            addrs.append(info[4][0])
    except OSError:
        pass
    nets, seen = [], set()
    for a in addrs:
        ip = ipaddress.ip_address(a)
        if not ip.is_private or ip.is_loopback or ip.is_link_local:
            continue
        net = ipaddress.ip_network(f"{a}/24", strict=False)
        if net not in seen:
            seen.add(net)
            nets.append((net, a))
    return nets


def probe_scpds(host, port=DEFAULT_PORT, timeout=1.5):
    # The DSi usually answers in 10-150 ms, but its Wi-Fi power saving can add
    # a lot more, so the limits are generous (the scan runs in parallel anyway).
    try:
        with socket.create_connection((host, port), timeout=timeout) as s:
            s.settimeout(3)
            banner = s.recv(256).decode("utf-8", "replace")
            return GREETING_MARK in banner
    except OSError:
        return False


def discover(port=DEFAULT_PORT, extra_hosts=(), passes=2):
    """Finds scpDS servers on the local /24 networks. Returns [host, ...].
    Scans twice if needed: a DSi that is still joining the Wi-Fi shows up late."""
    targets = [h for h in extra_hosts if h]
    for net, own in local_networks():
        targets += [str(ip) for ip in net.hosts() if str(ip) != own]
    targets = list(dict.fromkeys(targets))
    found = []
    for attempt in range(passes):
        if attempt:
            print("   Nothing yet; scanning once more in case the DSi is still joining the Wi-Fi...")
            core.nap(3)
        with ThreadPoolExecutor(max_workers=128) as pool:
            futures = {pool.submit(probe_scpds, host, port): host for host in targets}
            done = 0
            for fut in as_completed(futures):
                done += 1
                if done % 32 == 0:
                    core.emit("task_progress", done=done + attempt * len(futures), total=passes * len(futures))
                    if core.CANCEL.is_set():
                        for f in futures:
                            f.cancel()
                        raise core.Cancelled()
                if fut.result():
                    found.append(futures[fut])
        if found:
            break
    return sorted(found, key=_host_key)


def _host_key(host):
    try:
        return (0, tuple(int(x) for x in host.split(".")))
    except ValueError:
        return (1, host)
