"""Runs a command in a pseudo-terminal and drives it like a person: wait until the output shows some text, then press keys.

Usage: python3 -I drive_tty.py '<json>'   with {"argv": [...], "env": {...}, "cwd": "...", "steps": [[wait, send], ...]}
`wait` is text to see on the screen, colors left out, or a list of texts to see in that order.
Prints {"output": ..., "code": ..., "failed": <the step that timed out, or null>} as JSON. POSIX only.
"""
import fcntl, json, os, pty, re, select, struct, sys, termios, time

spec = json.loads(sys.argv[1])
TIMEOUT = spec.get('timeout', 10)

pid, fd = pty.fork()
if pid == 0:
    os.chdir(spec.get('cwd') or '.')
    os.execve(spec['argv'][0], spec['argv'], spec['env'])

# A terminal 100 columns wide and 40 rows high, so menus are laid out as they would be.
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 100, 0, 0))
out = b''
seen = 0  # each wait looks only at what came after the text the previous one waited for
ANSI = re.compile(r'\x1b\[[0-9;?]*[A-Za-z]')


def screen():
    """What was shown so far, as a person reads it: no colors or cursor moves."""
    return ANSI.sub('', out.decode('utf-8', 'replace')).replace('\r', '')


def read(timeout):
    global out
    r, _, _ = select.select([fd], [], [], timeout)
    if not r:
        return False
    try:
        chunk = os.read(fd, 65536)
    except OSError:
        return None  # the command ended
    if not chunk:
        return None
    out += chunk
    return True


failed = None
for wait, send in spec['steps']:
    for want in [wait] if isinstance(wait, str) else wait:
        deadline = time.time() + TIMEOUT
        while want not in screen()[seen:]:
            if time.time() > deadline or read(0.1) is None:
                failed = want
                break
        if failed is not None:
            break
        seen = screen().index(want, seen) + len(want)
    if failed is not None:
        break
    # Let the command settle on its prompt (raw mode on) before the keys arrive.
    time.sleep(0.15)
    os.write(fd, send.encode())

# Then wait for it to end, reading what is left; one that does not end in time (or whose step timed out) is killed.
deadline = time.time() + TIMEOUT
status = None
while status is None:
    if failed is None and read(0.1) is not None and time.time() < deadline:
        continue
    done, st = os.waitpid(pid, os.WNOHANG)
    if done:
        status = st
    elif failed is not None or time.time() >= deadline:
        failed = failed or '(the command did not end)'
        os.kill(pid, 9)
        _, status = os.waitpid(pid, 0)
print(json.dumps({'output': out.decode('utf-8', 'replace'), 'code': os.waitstatus_to_exitcode(status), 'failed': failed}))
