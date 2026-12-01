"""Run a command under a Linux subreaper in containers without a reaping init."""

import ctypes
import os
import signal
import sys


def main(argv):
    if not argv or sys.platform != 'linux':
        sys.exit('Usage on Linux: python3 scripts/reap-command.py COMMAND [ARGS ...]')

    # PR_SET_CHILD_SUBREAPER reparents orphaned grandchildren here instead of PID 1.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), 'Could not enable Linux child subreaping')

    pid = os.fork()
    if pid == 0:
        os.setsid()
        os.execvp(argv[0], argv)

    status = None

    def forward(signum, _frame):
        if status is None:
            try:
                os.killpg(pid, signum)
            except ProcessLookupError:
                # Before setsid the child does not have its own group yet.
                try:
                    os.kill(pid, signum)
                except ProcessLookupError:
                    pass

    for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(signum, forward)

    while True:
        try:
            child, result = os.waitpid(-1, 0)
        except ChildProcessError:
            break
        if child == pid:
            status = os.waitstatus_to_exitcode(result)

    return 128 - status if status < 0 else status


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
