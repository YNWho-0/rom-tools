import ftplib, io, os, sys, hashlib

HOST, PORT = "127.0.0.1", 2121
PORT_TEST = "--port" in sys.argv
fails = 0

def check(name, cond, extra=""):
    global fails
    print(("PASS " if cond else "FAIL ") + name + (" " + str(extra) if extra and not cond else ""))
    if not cond:
        fails += 1

def expect_error(name, fn):
    try:
        fn()
        check(name, False, "no error")
    except ftplib.error_perm as e:
        check(name, True)

f = ftplib.FTP()
f.connect(HOST, PORT, timeout=10)
print(f.getwelcome())
f.login("anon", "x")
check("syst", "UNIX" in f.sendcmd("SYST"))
check("feat", "MLST" in f.sendcmd("FEAT"))
check("pwd root", f.pwd() == "/")
names = f.nlst()
check("root lists drives", set(names) >= {"sd", "fat"}, names)
f.cwd("/sd")
check("cwd sd", f.pwd() == "/sd")
expect_error("cwd missing", lambda: f.cwd("/sd/nope"))
expect_error("cwd bad drive", lambda: f.cwd("/zzz"))
expect_error("stor in root", lambda: f.storbinary("STOR /x.bin", io.BytesIO(b"x")))

# clean leftovers
for n in f.nlst():
    pass

f.mkd("test dir é")
f.cwd("test dir é")
check("pwd unicode", f.pwd() == "/sd/test dir é", f.pwd())

datas = {
    "empty.bin": b"",
    "one.bin": b"A",
    "small.txt": b"hello\r\nworld\n",
    "big.bin": os.urandom(5 * 1024 * 1024 + 123),
}
for name, data in datas.items():
    f.storbinary("STOR " + name, io.BytesIO(data))
for name, data in datas.items():
    out = io.BytesIO()
    f.retrbinary("RETR " + name, out.write)
    check("roundtrip " + name, out.getvalue() == data, len(out.getvalue()))
    check("size " + name, f.size(name) == len(data))

# resume download
out = io.BytesIO()
f.retrbinary("RETR big.bin", out.write, rest=1000)
check("REST retr", out.getvalue() == datas["big.bin"][1000:])

# resume upload: upload first half then rest
half = datas["big.bin"][: 2 * 1024 * 1024]
f.storbinary("STOR resume.bin", io.BytesIO(half))
f.storbinary("STOR resume.bin", io.BytesIO(datas["big.bin"][len(half):]), rest=len(half))
out = io.BytesIO()
f.retrbinary("RETR resume.bin", out.write)
check("REST stor", out.getvalue() == datas["big.bin"])

# append
f.storbinary("APPE small.txt", io.BytesIO(b"more"))
out = io.BytesIO(); f.retrbinary("RETR small.txt", out.write)
check("APPE", out.getvalue() == datas["small.txt"] + b"more")

# listings
lines = []
f.retrlines("LIST", lines.append)
check("LIST", any(l.endswith(" big.bin") and str(len(datas["big.bin"])) in l for l in lines), lines)
lines = []
f.retrlines("LIST -la", lines.append)
check("LIST -la", any(l.endswith(" big.bin") for l in lines), lines)
mlsd = dict(f.mlsd())
check("MLSD", mlsd.get("big.bin", {}).get("size") == str(len(datas["big.bin"])), mlsd.get("big.bin"))
check("MLST", "type=file" in f.sendcmd("MLST big.bin"))
check("MLST dir", "type=dir" in f.sendcmd("MLST /sd"))

# times
check("MFMT", f.sendcmd("MFMT 20200102030405 small.txt").startswith("213"))
check("MDTM", f.sendcmd("MDTM small.txt") == "213 20200102030405")

# rename / delete
f.rename("one.bin", "renamed.bin")
check("rename", "renamed.bin" in f.nlst() and "one.bin" not in f.nlst())
f.mkd("sub")
f.rename("renamed.bin", "sub/renamed.bin")
check("move into subdir", "renamed.bin" in f.nlst("sub"))
f.cwd("sub"); f.cwd(".."); check("cdup", f.pwd() == "/sd/test dir é")
f.sendcmd("CDUP"); check("CDUP", f.pwd() == "/sd")
f.sendcmd("CWD /sd/test dir é")
expect_error("rmd nonempty", lambda: f.rmd("sub"))
f.delete("sub/renamed.bin")
f.rmd("sub")
expect_error("delete missing", lambda: f.delete("nope.bin"))
expect_error("rnto without rnfr", lambda: f.sendcmd("RNTO x"))
expect_error("dotdot escape stays in root", lambda: f.delete("../../../../etc/passwd"))

# abort mid-download
conn = f.transfercmd("RETR big.bin")
conn.recv(1000)
conn.close()
try:
    resp = f.abort()
except Exception as e:
    resp = str(e)
print("abort resp:", resp)
if str(resp).startswith("426"):
    check("226 after 426", f.getresp().startswith("226"))
check("noop after abort", f.voidcmd("NOOP").startswith("200"))

# ABOR while the data connection stays open (the server must act on it)
conn = f.transfercmd("RETR big.bin")
conn.recv(1000)
f.sock.sendall(b"ABOR\r\n")
r1 = f.getmultiline()  # raw lines: getresp() would raise on the 426
r2 = f.getmultiline()
conn.close()
check("ABOR mid-download 426+226", r1.startswith("426") and r2.startswith("226"), (r1, r2))
check("noop after real abort", f.voidcmd("NOOP").startswith("200"))

# active mode
if PORT_TEST:
    f.set_pasv(False)
    out = io.BytesIO(); f.retrbinary("RETR small.txt", out.write)
    check("PORT mode", out.getvalue() == datas["small.txt"] + b"more")
    f.set_pasv(True)

# cleanup
for n in list(datas) + ["resume.bin"]:
    if n != "one.bin":
        f.delete(n)
f.cwd("/sd")
f.rmd("test dir é")
check("cleanup", "test dir é" not in f.nlst())
f.quit()

# concurrent sessions
cs = [ftplib.FTP() for _ in range(4)]
for c in cs:
    c.connect(HOST, PORT, timeout=10); c.login()
ok = True
try:
    x = ftplib.FTP(); x.connect(HOST, PORT, timeout=5); x.login()
    ok = False
except Exception as e:
    print("5th session refused:", e)
check("max sessions", ok)
for c in cs:
    c.quit()

print("FAILURES:", fails)
sys.exit(1 if fails else 0)
