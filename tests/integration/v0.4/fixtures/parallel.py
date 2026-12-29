"""Runs a function on many jobs at once, for the generators here."""

import ctypes
import os
import signal
from concurrent.futures import ProcessPoolExecutor


def _end_with_parent():
    """Without this, the workers of a generator that was stopped live on and keep its output open,
    and a test that fails never ends. 1 is PR_SET_PDEATHSIG of Linux."""
    ctypes.CDLL(None).prctl(1, signal.SIGKILL)


def run(function, jobs, chunksize=1):
    """The results, in the order of the jobs."""
    with ProcessPoolExecutor(min(8, os.cpu_count() or 1), initializer=_end_with_parent) as pool:
        yield from pool.map(function, jobs, chunksize=chunksize)
