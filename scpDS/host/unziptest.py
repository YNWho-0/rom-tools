"""Tests SITE UNZIP / UNZIPDIR against a running scpDS (host build or DSi).

    python host/unziptest.py [host] [port]
"""
import ftplib, io, os, socket, sys, time, zipfile

HOST = sys.argv[1] if len(sys.argv) > 1 else "127.0.0.1"
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 2121
fails = 0


def check(name, cond, extra=""):
    global fails
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else "  " + str(extra)))
    if not cond:
        fails += 1


def get(f, path):
    out = io.BytesIO()
    f.retrbinary("RETR " + path, out.write)
    return out.getvalue()


def make_zip(entries, compression=zipfile.ZIP_DEFLATED):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression) as z:
        for name, data in entries:
            if data is None:
                z.writestr(zipfile.ZipInfo(name), b"")  # directory entry
            else:
                z.writestr(name, data)
    return buf.getvalue()


f = ftplib.FTP()
f.connect(HOST, PORT, timeout=30)
f.login("u", "p")
f.cwd("/sd")
for n in f.nlst():
    if n.startswith("uz"):
        print("leftover from a previous run:", n, "- delete it first")
        sys.exit(2)
f.mkd("uz")
f.cwd("uz")

big = os.urandom(3 * 1024 * 1024 + 7)
small = {f"_nds/app/data/f{i:03}.txt": (f"file {i}\n" * (i + 1)).encode() for i in range(300)}
entries = [("_nds/", None), ("_nds/app/", None), ("roms/nds/game.nds", big),
           ("empty.txt", b""), ("Ünïcode name.txt", b"utf8"), ("emptydir/", None)]
entries += list(small.items())
entries += [("../evil.txt", b"x"), ("/abs.txt", b"x"), ("__MACOSX/._game.nds", b"x"),
            ("roms/.DS_Store", b"x"), ("a/../../escape.txt", b"x")]
f.storbinary("STOR pack.zip", io.BytesIO(make_zip(entries)))

t = time.time()
resp = f.sendcmd("SITE UNZIP pack.zip")
print(f"SITE UNZIP took {time.time() - t:.2f}s; last line: {resp.splitlines()[-1]}")
check("unzip final line", resp.splitlines()[-1].startswith("250 Done: 303 files"), resp.splitlines()[-1])
check("per-file progress lines", " roms/nds/game.nds" in resp.splitlines())
check("big file", get(f, "roms/nds/game.nds") == big)
check("empty file", get(f, "empty.txt") == b"")
check("unicode name", get(f, "Ünïcode name.txt") == b"utf8")
check("empty dir created", "emptydir" in f.nlst())
check("300 small files", all(get(f, n) == d for n, d in list(small.items())[::37])
      and len(f.nlst("_nds/app/data")) == 300)
check("zip-slip blocked", "evil.txt" not in f.nlst("/sd") and "escape.txt" not in f.nlst("/sd")
      and "abs.txt" not in f.nlst("/sd") and "abs.txt" not in f.nlst())
check("junk skipped", "__MACOSX" not in f.nlst() and ".DS_Store" not in f.nlst("roms"))
check("skip count reported", "5 unsafe or junk entries skipped" in resp, resp.splitlines()[-1])

# overwrite: extracting again replaces files
resp = f.sendcmd("SITE UNZIP /sd/uz/pack.zip")
check("re-extract overwrites", resp.splitlines()[-1].startswith("250 Done: 303"))

# UNZIPDIR + stored (uncompressed) zip + quoted path with spaces
f.storbinary("STOR my pack.zip", io.BytesIO(make_zip([("a.txt", b"A"), ("d/b.txt", b"B")],
                                                      zipfile.ZIP_STORED)))
resp = f.sendcmd('SITE UNZIPDIR "my pack.zip"')
check("unzipdir", resp.splitlines()[-1].startswith("250 Done: 2 files extracted to /sd/uz/my pack"),
      resp.splitlines()[-1])
check("unzipdir contents", get(f, "my pack/d/b.txt") == b"B")

# errors
f.storbinary("STOR notazip.zip", io.BytesIO(b"hello, not a zip"))
for cmd, code in [("SITE UNZIP notazip.zip", "550"), ("SITE UNZIP missing.zip", "550"),
                  ("SITE UNZIP", "501"), ("SITE FOO x", "504")]:
    try:
        r = f.sendcmd(cmd)
        check(cmd, False, r)
    except ftplib.error_perm as e:
        check(cmd + " -> " + code, str(e).startswith(code), e)
check("site help", "UNZIPDIR" in f.sendcmd("SITE HELP"))

# corrupt data: flip bytes inside the compressed big file -> checksum error
z = bytearray(make_zip([("ok.txt", b"fine"), ("bad.bin", os.urandom(200000))]))
mid = len(z) // 2
z[mid:mid + 16] = bytes(16)
f.storbinary("STOR corrupt.zip", io.BytesIO(bytes(z)))
resp = f.sendcmd("SITE UNZIPDIR corrupt.zip")
check("corrupt zip reports error", "ERROR" in resp.splitlines()[-1], resp.splitlines()[-1])
check("partial file deleted", "bad.bin" not in f.nlst("corrupt"))

# ABOR in the middle of a big extraction, using a raw control connection
f.storbinary("STOR huge.zip", io.BytesIO(make_zip([(f"h/{i}.bin", os.urandom(512 * 1024))
                                                    for i in range(40)], zipfile.ZIP_STORED)))
s = socket.create_connection((HOST, PORT), timeout=30)
rf = s.makefile("rb")
rf.readline()
for c in (b"USER u", b"PASS p", b"CWD /sd/uz"):
    s.sendall(c + b"\r\n")
    while not rf.readline()[3:4] == b" ":
        pass
s.sendall(b"SITE UNZIPDIR huge.zip\r\n")
lines = [rf.readline(), rf.readline()]  # 250- header + first file
s.sendall(b"ABOR\r\n")
while True:
    l = rf.readline()
    lines.append(l)
    if l.startswith(b"250 "):
        break
abor = rf.readline()
check("ABOR ends unzip", lines[-1].startswith(b"250 Aborted"), lines[-1])
check("ABOR reply", abor.startswith(b"226"), abor)
s.sendall(b"NOOP\r\n")
check("session usable after ABOR", rf.readline().startswith(b"200"))
s.sendall(b"QUIT\r\n")
s.close()
n_huge = len(f.nlst("huge/h"))
check("abort stopped early", n_huge < 40, n_huge)

# cleanup
def rmtree(path):
    for name, facts in list(f.mlsd(path)):
        p = path + "/" + name
        if facts["type"] == "dir":
            rmtree(p)
        else:
            f.delete(p)
    f.rmd(path)

f.cwd("/sd")
rmtree("/sd/uz")
check("cleanup", "uz" not in f.nlst())
f.quit()
print("FAILURES:", fails)
sys.exit(1 if fails else 0)
