#!/usr/bin/env python3
"""
Controlled Test Application for SENTINEL TWIN Milestone 1 & Correlation Verification.
Runs safely inside backend/data/test_env to demonstrate real start, stop, config, and crash detection.
"""
from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import time
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description="Harmless controlled test worker for SENTINEL TWIN")
    parser.add_argument("--duration", type=int, default=15, help="Run duration in seconds")
    parser.add_argument("--crash", action="store_true", help="Simulate an unexpected non-zero crash exit (code 137)")
    parser.add_argument("--cpu-burst", action="store_true", help="Run brief CPU math loop before exit")
    args = parser.parse_args()

    pid = os.getpid()
    test_env = Path(__file__).resolve().parent.parent / "backend" / "data" / "test_env"
    test_env.mkdir(parents=True, exist_ok=True)
    running = True

    def _stop(_sig, _frame):
        nonlocal running
        running = False

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)

    print(f"[sample_test_app] Started PID={pid} duration={args.duration}s crash={args.crash}")
    start = time.monotonic()
    while running and (time.monotonic() - start) < args.duration:
        if args.cpu_burst:
            _ = sum(i * i for i in range(50000))
        time.sleep(0.25)

    if args.crash:
        marker = test_env / f"exit_{pid}.json"
        marker.write_text(json.dumps({"pid": pid, "exit_code": 137, "reason": "Simulated worker crash"}), encoding="utf-8")
        print(f"[sample_test_app] Simulating crash exit code 137 (PID={pid})")
        sys.exit(137)

    print(f"[sample_test_app] Graceful stop PID={pid}")
    sys.exit(0)


if __name__ == "__main__":
    main()
