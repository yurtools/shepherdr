"""Explicit ACP v1 initialization observation, not an agent/session launcher.

Only a single literal "acp" transport argument is supported. The executable
runs with a private bounded filesystem, no inherited environment or provider
home, isolated PID/user/IPC/UTS namespaces and a socket-denying seccomp filter.
No auth, session/new, session/prompt, permission or tool request is sent.
"""
import json
import os
from pathlib import Path
import selectors
import signal
import stat
import subprocess
import time

MAX_FRAME = 64 * 1024
TIMEOUT = 12
BWRAP = "/usr/bin/bwrap"
PYTHON = "/usr/bin/python3"
INIT = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
    "protocolVersion": 1, "clientInfo": {"name": "yurherdr-metadata-probe", "version": "0.1"},
    "clientCapabilities": {}}}

# This bootstrap runs *inside* bubblewrap, before the executable. Outer
# sandboxes may prevent bringing an isolated network namespace's loopback up;
# instead deny socket creation/connect and io_uring in the child. No less
# restrictive network fallback is permitted. All file descriptors except
# stdin/stdout/stderr are closed by the launching process.
BOOTSTRAP = r'''
import ctypes, errno, os, resource, socket, sys
for q,value in (
    (resource.RLIMIT_CORE,0),(resource.RLIMIT_CPU,10),
    (resource.RLIMIT_AS,4*1024**3),(resource.RLIMIT_NOFILE,128),
    (resource.RLIMIT_FSIZE,8*1024**2),(resource.RLIMIT_NPROC,128),
):
    old=resource.getrlimit(q)[1]
    bound=value if old==resource.RLIM_INFINITY else min(old,value)
    resource.setrlimit(q,(bound,bound))
s=ctypes.CDLL("libseccomp.so.2",use_errno=True)
s.seccomp_init.argtypes=[ctypes.c_uint32];s.seccomp_init.restype=ctypes.c_void_p
s.seccomp_syscall_resolve_name.argtypes=[ctypes.c_char_p];s.seccomp_syscall_resolve_name.restype=ctypes.c_int
s.seccomp_rule_add.argtypes=[ctypes.c_void_p,ctypes.c_uint32,ctypes.c_int,ctypes.c_uint];s.seccomp_rule_add.restype=ctypes.c_int
s.seccomp_load.argtypes=[ctypes.c_void_p];s.seccomp_load.restype=ctypes.c_int
s.seccomp_release.argtypes=[ctypes.c_void_p]
ctx=s.seccomp_init(0x7fff0000)
if not ctx: raise SystemExit("ACP isolation unavailable")
for name in ("socket","connect","bind","listen","accept","accept4","sendto","sendmsg","sendmmsg","io_uring_setup","io_uring_enter","io_uring_register"):
    nr=s.seccomp_syscall_resolve_name(name.encode())
    if nr<0 or s.seccomp_rule_add(ctx,0x00050000|errno.EPERM,nr,0)!=0:
        raise SystemExit("ACP isolation unavailable")
if s.seccomp_load(ctx)!=0: raise SystemExit("ACP isolation unavailable")
s.seccomp_release(ctx)
try: socket.socket(socket.AF_INET,socket.SOCK_STREAM)
except PermissionError: pass
else: raise SystemExit("ACP isolation unavailable")
try: socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
except PermissionError: pass
else: raise SystemExit("ACP isolation unavailable")
os.execv(sys.argv[1],[sys.argv[1],"acp"])
'''


class AcpMetadataError(ValueError):
    """A fixed, non-secret reason. Provider stdout/stderr is never forwarded."""


def unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate ACP member.")
        result[key] = value
    return result


def clean_text(value):
    return isinstance(value, str) and 0 < len(value) <= 120 and all(c.isprintable() for c in value)


def receipt(raw):
    """Decode only the one matched initialize response and selected metadata."""
    try:
        if len(raw) > MAX_FRAME:
            raise ValueError()
        obj = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_pairs)
        if not isinstance(obj, dict) or set(obj) != {"jsonrpc", "id", "result"} or obj["jsonrpc"] != "2.0" or type(obj["id"]) is not int or obj["id"] != 1:
            raise ValueError()
        result = obj["result"]
        if not isinstance(result, dict) or type(result.get("protocolVersion")) is not int or result["protocolVersion"] != 1:
            raise ValueError()
        info = result.get("agentInfo")
        if not isinstance(info, dict) or not clean_text(info.get("name")) or info.get("version") is not None and not clean_text(info["version"]):
            raise ValueError()
        caps = result.get("agentCapabilities", {})
        if not isinstance(caps, dict):
            raise ValueError()
        sessions, prompt, mcp = (caps.get(k, {}) for k in ("sessionCapabilities", "promptCapabilities", "mcpCapabilities"))
        if any(not isinstance(v, dict) for v in (sessions,prompt,mcp)):
            raise ValueError()
        auth = result.get("authMethods", [])
        if not isinstance(auth, list) or len(auth) > 32:
            raise ValueError()
        return {"protocolVersion": 1, "agentInfo": {"name": info["name"], "version": info.get("version")},
                "capabilities": {
                    "loadSession": caps.get("loadSession") is True,
                    "sessionList": isinstance(sessions.get("list"),dict),
                    "sessionResume": isinstance(sessions.get("resume"),dict),
                    "sessionFork": isinstance(sessions.get("fork"),dict),
                    "sessionClose": isinstance(sessions.get("close"),dict),
                    "sessionDelete": isinstance(sessions.get("delete"),dict),
                    "additionalDirectories": isinstance(sessions.get("additionalDirectories"),dict),
                    "image": prompt.get("image") is True, "audio": prompt.get("audio") is True,
                    "embeddedContext": prompt.get("embeddedContext") is True,
                    "mcpHttp": mcp.get("http") is True, "mcpSse": mcp.get("sse") is True},
                "authMethodCount": len(auth), "agentFormVerified": False}
    except (UnicodeError, ValueError, TypeError, KeyError, RecursionError):
        raise AcpMetadataError("No matching supported ACP v1 initialization receipt.") from None


def command(executable):
    # No host /home, /run, /etc, provider config, project or task store is
    # available. Read-only OS binaries/libs only, plus the exact selected file.
    base = Path(executable)
    target = "/selected/" + base.name
    cmd = [BWRAP, "--unshare-user", "--disable-userns", "--unshare-pid",
           "--unshare-ipc", "--unshare-uts", "--die-with-parent", "--new-session",
           "--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib",
           "--ro-bind", "/lib64", "/lib64", "--ro-bind", "/bin", "/bin",
           "--size", "1048576", "--tmpfs", "/usr/local",
           "--dev", "/dev", "--proc", "/proc", "--dir", "/selected",
           "--ro-bind", executable, target, "--size", "33554432", "--tmpfs", "/private",
           "--size", "8388608", "--tmpfs", "/tmp"]
    for name in ("home","project","tmp","config","cache","data","state"):
        cmd += ["--dir", "/private/"+name]
    cmd += ["--clearenv"]
    env = {"HOME":"/private/home","PATH":"/usr/bin:/bin","USER":"fixture",
           "TMPDIR":"/private/tmp","TEMP":"/private/tmp","TMP":"/private/tmp",
           "XDG_CONFIG_HOME":"/private/config","XDG_CACHE_HOME":"/private/cache",
           "XDG_DATA_HOME":"/private/data","XDG_STATE_HOME":"/private/state"}
    for key,value in env.items():
        cmd += ["--setenv",key,value]
    return [*cmd,"--chdir","/private/project",PYTHON,"-I","-c",BOOTSTRAP,target]


def stop_own(proc):
    # Closing stdin gives a well-behaved ACP binary a chance to exit. On
    # timeout, reap only the exact process group we started; bubblewrap PID
    # isolation and die-with-parent stop its descendants.
    try:
        if proc.stdin:
            proc.stdin.close()
    except OSError:
        pass
    try:
        proc.wait(timeout=1)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            raise AcpMetadataError("ACP metadata process cleanup could not be confirmed.") from None
    finally:
        if proc.stdout: proc.stdout.close()
        if proc.stderr: proc.stderr.close()


def probe(executable, args):
    """Return sanitized *advertised* metadata; no runtime/question proof."""
    if args != ["acp"] or not isinstance(executable,str) or not os.path.isabs(executable):
        raise AcpMetadataError("ACP verification requires the literal acp transport argument.")
    try:
        binary = Path(executable).resolve(strict=True)
        original = binary.stat()
        if not stat.S_ISREG(original.st_mode) or not os.access(binary,os.X_OK):
            raise ValueError()
        if not all(Path(p).is_dir() for p in ("/usr","/lib","/lib64","/bin","/proc/self")) or not os.access(BWRAP,os.X_OK) or not os.access(PYTHON,os.X_OK):
            raise ValueError()
        proc = subprocess.Popen(command(str(binary)), stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True,
            close_fds=True, env={"PATH":"/usr/bin:/bin","HOME":"/nonexistent"})
    except (OSError,ValueError,RuntimeError):
        raise AcpMetadataError("ACP offline executable isolation is unavailable.") from None
    sel = selectors.DefaultSelector()
    output, diagnostic = bytearray(), bytearray()
    response = None
    try:
        proc.stdin.write((json.dumps(INIT,separators=(",",":"))+"\n").encode())
        proc.stdin.flush()
        sel.register(proc.stdout,selectors.EVENT_READ,"out")
        sel.register(proc.stderr,selectors.EVENT_READ,"err")
        deadline = time.monotonic()+TIMEOUT
        while time.monotonic()<deadline and sel.get_map():
            done=False
            for key,_ in sel.select(max(0,deadline-time.monotonic())):
                block=os.read(key.fileobj.fileno(),4096)
                if not block:
                    sel.unregister(key.fileobj);continue
                data=output if key.data=="out" else diagnostic
                data.extend(block)
                if len(data)>MAX_FRAME:
                    raise AcpMetadataError("ACP metadata probe exceeded its output limit.")
                if key.data=="out" and b"\n" in output:
                    line,remaining=output.split(b"\n",1)
                    if remaining.strip():
                        raise AcpMetadataError("Unexpected ACP metadata traffic; verification refused.")
                    response=receipt(bytes(line));done=True;break
            if done:break
        if response is None:
            if b"Standalone server exited before reporting readiness" in diagnostic:
                raise AcpMetadataError("The ACP standalone server did not become ready in offline isolation.")
            raise AcpMetadataError("The agent did not initialize in offline isolation.")
        final = binary.stat()
        if binary != Path(executable).resolve(strict=True) or (original.st_dev,original.st_ino,original.st_size,original.st_mtime_ns,original.st_ctime_ns)!=(final.st_dev,final.st_ino,final.st_size,final.st_mtime_ns,final.st_ctime_ns):
            raise AcpMetadataError("The selected ACP executable changed during verification.")
        return response
    except AcpMetadataError:
        raise
    except (OSError,ValueError,subprocess.SubprocessError):
        raise AcpMetadataError("ACP metadata transport failed in offline isolation.") from None
    finally:
        sel.close()
        stop_own(proc)
