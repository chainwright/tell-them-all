#!/usr/bin/env python3
"""Captures only the Even Hub simulator window (not the rest of the desktop) to a PNG.
Usage: python3 scripts/window-shot.py out.png"""
import subprocess, sys
import Quartz

wins = Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionOnScreenOnly, Quartz.kCGNullWindowID)
ids = [w['kCGWindowNumber'] for w in wins if 'evenhub' in str(w.get('kCGWindowOwnerName', '')).lower()
       and w.get('kCGWindowLayer', 1) == 0]
if not ids:
    sys.exit('simulator window not found')
subprocess.run(['screencapture', '-x', '-o', '-l', str(ids[0]), sys.argv[1]], check=True)
print(sys.argv[1])
