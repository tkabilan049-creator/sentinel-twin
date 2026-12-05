#!/usr/bin/env python3
"""
SENTINEL TWIN – Real-Time Server Monitoring Agent
Collects strictly non-sensitive host, process, file, service, and approved-log metadata.
Never collects passwords, private file contents, environment secrets, or unnecessary PII.
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import re
import shutil
import signal
import socket
import sqlite3
import subprocess
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import httpx
import psutil

try:
    from watchdog.events import FileSystemEventHandler
    from watchdog.observers import Observer

    WATCHDOG_AVAILABLE = True
except ImportError:
    WATCHDOG_AVAILABLE = False

SENSITIVE_REDACT_PATTERNS = [
    re.compile(r"(?i)(password|passwd|secret|token|api_key|apikey|authorization)\s*[:=]\s*\S+"),
    re.compile(r"(?i)bearer\s+[A-Za-z0-9\-_\.=]+"),
]


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def redact_metadata_line(line: str) -> str:
    cleaned = line.strip()[:300]
    for pat in SENSITIVE_REDACT_PATTERNS:
        cleaned = pat.sub("[REDACTED]", cleaned)
    return cleaned


class LocalEventQueue:
    """SQLite-backed retry queue so events survive temporary backend disconnections."""

    def __init__(self, db_path: Path) -> None:
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self.db_path = db_path
        self._lock = threading.Lock()
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS queued_events (
                    event_id TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                )
                """
            )

    def _connect(self) -> sqlite3.Connection:
        return sqlite3.connect(str(self.db_path), timeout=10.0)

    def enqueue(self, event: dict[str, Any]) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT OR IGNORE INTO queued_events (event_id, payload_json, attempts, created_at)
                VALUES (?, ?, 0, ?)
                """,
                (event["event_id"], json.dumps(event), utc_now_iso()),
            )
            conn.commit()

    def peek_batch(self, limit: int = 25) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT payload_json FROM queued_events ORDER BY created_at ASC LIMIT ?",
                (limit,),
            ).fetchall()
            return [json.loads(r[0]) for r in rows]

    def mark_sent(self, event_ids: list[str]) -> None:
        if not event_ids:
            return
        with self._lock, self._connect() as conn:
            placeholders = ",".join("?" for _ in event_ids)
            conn.execute(
                f"DELETE FROM queued_events WHERE event_id IN ({placeholders})",
                event_ids,
            )
            conn.commit()

    def increment_attempts(self, event_ids: list[str]) -> None:
        if not event_ids:
            return
        with self._lock, self._connect() as conn:
            placeholders = ",".join("?" for _ in event_ids)
            conn.execute(
                f"UPDATE queued_events SET attempts = attempts + 1 WHERE event_id IN ({placeholders})",
                event_ids,
            )
            conn.commit()

    def count(self) -> int:
        with self._lock, self._connect() as conn:
            return int(conn.execute("SELECT COUNT(*) FROM queued_events").fetchone()[0])


class SafeFileWatcher:
    """Monitors approved directories for create/modify/delete & config changes (metadata only)."""

    def __init__(self, watch_dir: Path, on_event) -> None:
        self.watch_dir = watch_dir.resolve()
        self.watch_dir.mkdir(parents=True, exist_ok=True)
        self.on_event = on_event
        self.observer = None
        self._recent_keys: dict[str, float] = {}

    def _is_config(self, path: Path) -> bool:
        return path.suffix.lower() in {".conf", ".cfg", ".ini", ".yaml", ".yml", ".json", ".toml", ".env"}

    def _emit(self, action: str, src_path: str) -> None:
        p = Path(src_path)
        try:
            rel = str(p.resolve().relative_to(self.watch_dir))
        except Exception:
            rel = p.name

        if rel.endswith(("-wal", "-shm", "-journal", ".db", ".sqlite3")):
            return

        now = time.monotonic()
        dedupe_key = f"{action}:{rel}"
        if now - self._recent_keys.get(dedupe_key, 0.0) < 1.0:
            return
        self._recent_keys[dedupe_key] = now

        is_cfg = self._is_config(p)
        category = "config_change" if is_cfg else "file_event"
        size_bytes = None
        mtime_iso = None
        if action != "deleted" and p.exists() and p.is_file():
            try:
                st = p.stat()
                size_bytes = st.st_size
                mtime_iso = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat()
            except OSError:
                pass

        severity = "MEDIUM" if (is_cfg or action == "deleted") else "INFO"
        self.on_event(
            category=category,
            severity=severity,
            title=f"{'Config' if is_cfg else 'File'} {action}: {rel}",
            description=f"Detected filesystem {action} event in approved directory for '{rel}' (metadata only).",
            component="filesystem_watcher",
            metadata={
                "action": action,
                "relative_path": rel,
                "is_config": is_cfg,
                "size_bytes": size_bytes,
                "modified_at": mtime_iso,
            },
        )

    def start(self) -> bool:
        if not WATCHDOG_AVAILABLE:
            return False

        watcher = self

        class Handler(FileSystemEventHandler):
            def on_created(self, event):
                if not event.is_directory:
                    watcher._emit("created", event.src_path)

            def on_modified(self, event):
                if not event.is_directory:
                    watcher._emit("modified", event.src_path)

            def on_deleted(self, event):
                if not event.is_directory:
                    watcher._emit("deleted", event.src_path)

        obs = Observer()
        obs.schedule(Handler(), str(self.watch_dir), recursive=True)
        obs.daemon = True
        obs.start()
        self.observer = obs
        return True

    def stop(self) -> None:
        if self.observer is not None:
            self.observer.stop()
            self.observer.join(timeout=2)


class SentinelAgent:
    def __init__(self, args: argparse.Namespace) -> None:
        self.server_url = args.server_url.rstrip("/")
        self.hostname = args.hostname or socket.gethostname()
        self.server_id = args.server_id
        self.register_key = args.register_key
        self.watch_dir = Path(args.watch_dir).resolve()
        self.watch_processes = [p.strip().lower() for p in args.watch_process.split(",") if p.strip()]
        self.watch_services = [s.strip() for s in args.watch_service.split(",") if s.strip()]
        self.watch_urls = [u.strip() for u in args.watch_url.split(",") if u.strip()]
        self.db_log_path = Path(args.db_log).resolve() if args.db_log else None
        self.auth_log_path = Path(args.auth_log).resolve() if args.auth_log else None
        self.system_log_path = Path(args.system_log).resolve() if args.system_log else self._detect_default_system_log()
        self.win_eventlog_enabled = bool(args.win_eventlog and platform.system() == "Windows" and shutil.which("wevtutil"))
        self.once = bool(args.once)
        self.poll_interval = max(1.0, args.interval)
        self.cpu_threshold = args.cpu_threshold
        self.ram_threshold = args.ram_threshold
        self.disk_threshold = args.disk_threshold
        self.proc_cpu_threshold = args.proc_cpu_threshold
        self.proc_ram_threshold = args.proc_ram_threshold
        self.verify_tls = not args.insecure

        data_dir = Path(args.state_dir).resolve()
        data_dir.mkdir(parents=True, exist_ok=True)
        self.creds_path = data_dir / "agent_credentials.json"
        self.queue = LocalEventQueue(data_dir / "agent_queue.db")

        self.agent_token: Optional[str] = None
        self.running = True
        self._known_processes: dict[int, dict[str, Any]] = {}
        self._all_proc_snapshot: dict[tuple[int, str], dict[str, Any]] = {}
        self._proc_handles: dict[int, psutil.Process] = {}
        self._known_services: dict[str, str] = {}
        self._missing_services_warned: set[str] = set()
        self._known_url_states: dict[str, str] = {}
        self._seen_win_events: set[str] = set()
        self._db_log_offset = self.db_log_path.stat().st_size if (self.db_log_path and self.db_log_path.exists()) else 0
        self._auth_log_offset = self.auth_log_path.stat().st_size if (self.auth_log_path and self.auth_log_path.exists()) else 0
        self._sys_log_offset = self.system_log_path.stat().st_size if (self.system_log_path and self.system_log_path.exists()) else 0
        self._last_threshold_alert: dict[str, float] = {}
        self._last_proc_spike_alert: dict[int, float] = {}
        self._latest_metrics: dict[str, Any] = {}
        self._file_watcher: Optional[SafeFileWatcher] = None

        self.service_backend = self._detect_service_backend()
        self.systemd_active = self.service_backend == "systemd"
        self.capabilities = self._build_capabilities()

    def _detect_default_system_log(self) -> Optional[Path]:
        if platform.system() == "Windows":
            candidates = (self.watch_dir / "system_crash.log",)
        elif platform.system() == "Linux":
            candidates = (Path("/var/log/syslog"), Path("/var/log/messages"), self.watch_dir / "system_crash.log")
        else:
            candidates = (self.watch_dir / "system_crash.log",)
        for candidate in candidates:
            try:
                if candidate.exists() and candidate.is_file() and os.access(candidate, os.R_OK):
                    return candidate
            except OSError:
                continue
        return None

    def _detect_service_backend(self) -> str:
        if platform.system() == "Windows" and hasattr(psutil, "win_service_get"):
            return "windows_scm"
        if shutil.which("systemctl") is not None and Path("/run/systemd/system").exists():
            return "systemd"
        return ""

    def _build_capabilities(self) -> list[dict[str, Any]]:
        return [
            {
                "name": "system_resources",
                "supported": True,
                "active": True,
                "mechanism": "psutil (CPU, RAM, Disk, Network I/O)",
                "note": "Real-time OS telemetry via psutil",
            },
            {
                "name": "process_lifecycle",
                "supported": True,
                "active": True,
                "mechanism": "psutil process table diff",
                "note": f"Watching patterns: {', '.join(self.watch_processes)}",
            },
            {
                "name": "file_and_config_events",
                "supported": WATCHDOG_AVAILABLE,
                "active": WATCHDOG_AVAILABLE,
                "mechanism": "watchdog FileSystemEventHandler" if WATCHDOG_AVAILABLE else "unavailable",
                "note": f"Approved dir: {self.watch_dir}",
            },
            {
                "name": "service_status",
                "supported": bool(self.service_backend),
                "active": bool(self.service_backend and self.watch_services),
                "mechanism": (
                    "psutil.win_service_get (Windows SCM)"
                    if self.service_backend == "windows_scm"
                    else ("systemctl is-active" if self.service_backend == "systemd" else "unavailable")
                ),
                "note": (
                    f"Windows SCM watching: {', '.join(self.watch_services)}"
                    if self.service_backend == "windows_scm" and self.watch_services
                    else (
                        "Supported via Windows SCM; pass --watch-service Name1,Name2"
                        if self.service_backend == "windows_scm"
                        else (
                            f"systemd watching: {', '.join(self.watch_services)}"
                            if self.service_backend == "systemd" and self.watch_services
                            else (
                                "systemd available; pass --watch-service unit1,unit2"
                                if self.service_backend == "systemd"
                                else "Unavailable: no Windows SCM or systemd PID 1 detected"
                            )
                        )
                    )
                ),
            },
            {
                "name": "windows_event_log",
                "supported": bool(platform.system() == "Windows" and shutil.which("wevtutil")),
                "active": self.win_eventlog_enabled,
                "mechanism": "wevtutil qe Application (read-only metadata)",
                "note": (
                    "Active: read-only tailing Windows Application Error/Critical Event Log"
                    if self.win_eventlog_enabled
                    else (
                        "Supported on Windows; pass --win-eventlog (or -WinEventLog) to enable"
                        if platform.system() == "Windows" and shutil.which("wevtutil")
                        else "Unavailable: Windows Application Event Log requires Windows + wevtutil"
                    )
                ),
            },
            {
                "name": "application_availability",
                "supported": True,
                "active": bool(self.watch_processes or self.watch_urls),
                "mechanism": "psutil watched process lifecycle + optional HTTP probe",
                "note": (
                    f"HTTP probes: {', '.join(self.watch_urls)}"
                    if self.watch_urls
                    else f"Process availability patterns: {', '.join(self.watch_processes)}"
                ),
            },
            {
                "name": "database_events",
                "supported": True,
                "active": bool(self.db_log_path and self.db_log_path.exists()),
                "mechanism": "approved_log_metadata_reader",
                "note": str(self.db_log_path) if self.db_log_path else "Not configured; pass --db-log <path>",
            },
            {
                "name": "auth_events",
                "supported": True,
                "active": bool(self.auth_log_path and self.auth_log_path.exists()),
                "mechanism": "approved_auth_log_reader",
                "note": str(self.auth_log_path) if self.auth_log_path else "Not configured; pass --auth-log <path>",
            },
            {
                "name": "process_intelligence",
                "supported": True,
                "active": True,
                "mechanism": f"psutil full process table + tree ({platform.system()})",
                "note": "Metadata-only PID, PPID, CPU, RAM, status, start time (no keystrokes or secrets)",
            },
            {
                "name": "system_crash_logs",
                "supported": True,
                "active": bool(self.system_log_path and self.system_log_path.exists()),
                "mechanism": "approved_system_crash_log_reader",
                "note": str(self.system_log_path) if self.system_log_path else "Not configured; pass --system-log <path>",
            },
        ]

    def _load_or_register(self, client: httpx.Client) -> None:
        if self.creds_path.exists():
            try:
                saved = json.loads(self.creds_path.read_text(encoding="utf-8"))
                if saved.get("server_url") == self.server_url and saved.get("agent_token") and saved.get("server_id"):
                    self.server_id = saved["server_id"]
                    self.agent_token = saved["agent_token"]
                    return
            except Exception:
                pass

        reg_key = self.register_key
        if not reg_key:
            default_key_file = Path(__file__).resolve().parent.parent / "backend" / "data" / ".sentinel_register_key"
            if default_key_file.exists():
                reg_key = default_key_file.read_text(encoding="utf-8").strip()

        if not reg_key:
            raise RuntimeError("No --register-key provided and backend/data/.sentinel_register_key not found.")

        payload = {
            "hostname": self.hostname,
            "server_id": self.server_id,
            "os_name": platform.system(),
            "os_version": platform.release(),
            "agent_version": "1.0.0",
            "environment": "controlled_test",
            "registration_key": reg_key,
            "capabilities": self.capabilities,
        }
        resp = client.post(f"{self.server_url}/api/agent/register", json=payload)
        resp.raise_for_status()
        data = resp.json()
        self.server_id = data["server_id"]
        self.agent_token = data["agent_token"]
        self.creds_path.write_text(
            json.dumps(
                {
                    "server_url": self.server_url,
                    "server_id": self.server_id,
                    "agent_token": self.agent_token,
                    "registered_at": utc_now_iso(),
                },
                indent=2,
            ),
            encoding="utf-8",
        )
        try:
            os.chmod(self.creds_path, 0o600)
        except OSError:
            pass
        print(f"[sentinel-agent] Registered server_id={self.server_id} with {self.server_url}")

    def collect_metrics(self) -> dict[str, Any]:
        cpu = psutil.cpu_percent(interval=None)
        vm = psutil.virtual_memory()
        disk_target = (os.environ.get("SystemDrive", "C:") + "\\") if platform.system() == "Windows" else "/"
        disk = psutil.disk_usage(disk_target)
        net = psutil.net_io_counters()
        try:
            conns = len(psutil.net_connections(kind="inet"))
        except Exception:
            conns = 0
        try:
            load_1m = os.getloadavg()[0]
        except Exception:
            load_1m = 0.0

        top_procs: list[dict[str, Any]] = []
        procs: list[psutil.Process] = []
        for p in psutil.process_iter(["pid", "name", "cpu_percent", "memory_percent", "status"]):
            try:
                info = p.info
                procs.append(p)
                top_procs.append(
                    {
                        "pid": info["pid"],
                        "name": info.get("name") or "unknown",
                        "cpu_percent": round(float(info.get("cpu_percent") or 0.0), 1),
                        "memory_percent": round(float(info.get("memory_percent") or 0.0), 1),
                        "status": info.get("status") or "running",
                    }
                )
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue

        top_procs.sort(key=lambda x: (x["cpu_percent"], x["memory_percent"]), reverse=True)
        metrics = {
            "cpu_percent": round(float(cpu), 1),
            "ram_percent": round(float(vm.percent), 1),
            "ram_used_mb": round(vm.used / (1024 * 1024), 1),
            "ram_total_mb": round(vm.total / (1024 * 1024), 1),
            "disk_percent": round(float(disk.percent), 1),
            "disk_free_gb": round(disk.free / (1024 * 1024 * 1024), 2),
            "net_bytes_sent": int(net.bytes_sent),
            "net_bytes_recv": int(net.bytes_recv),
            "net_connections": int(conns),
            "process_count": len(procs),
            "load_avg_1m": round(float(load_1m), 2),
            "uptime_seconds": round(max(0.0, time.time() - psutil.boot_time()), 1),
            "top_processes": top_procs[:8],
        }
        self._latest_metrics = metrics
        return metrics

    def emit_event(
        self,
        category: str,
        severity: str,
        title: str,
        description: str,
        component: str,
        metadata: dict[str, Any],
    ) -> None:
        if not self.server_id:
            return
        event = {
            "event_id": f"evt_{uuid.uuid4().hex[:14]}",
            "server_id": self.server_id,
            "timestamp": utc_now_iso(),
            "category": category,
            "severity": severity,
            "title": title[:240],
            "description": description[:2000],
            "component": component[:160],
            "metadata": metadata,
            "metrics_snapshot": self._latest_metrics or None,
        }
        self.queue.enqueue(event)

    def _matches_watched_process(self, name: str, script_name: str) -> bool:
        haystack = f"{name} {script_name}".lower()
        return any(pat in haystack for pat in self.watch_processes)

    def _scan_processes_lifecycle(self, initial: bool = False) -> None:
        current: dict[int, dict[str, Any]] = {}
        for p in psutil.process_iter(["pid", "name", "status", "create_time", "memory_info", "cpu_percent"]):
            try:
                info = p.info
                if info.get("status") == psutil.STATUS_ZOMBIE:
                    continue
                pid = int(info["pid"])
                name = str(info.get("name") or "unknown")
                script_label = name
                try:
                    cmdline = p.cmdline()
                    if cmdline:
                        basenames = [Path(tok).name for tok in cmdline[:2] if not tok.startswith("-")]
                        if basenames:
                            script_label = " ".join(basenames)
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    pass

                if not self._matches_watched_process(name, script_label):
                    continue
                if pid == os.getpid():
                    continue

                mem_mb = round((info["memory_info"].rss / (1024 * 1024)), 1) if info.get("memory_info") else 0.0
                current[pid] = {
                    "pid": pid,
                    "name": name,
                    "label": script_label,
                    "status": info.get("status") or "running",
                    "rss_mb": mem_mb,
                    "cpu_percent": round(float(info.get("cpu_percent") or 0.0), 1),
                    "last_seen": utc_now_iso(),
                }
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue

        if initial:
            self._known_processes = current
            return

        for pid, proc in current.items():
            if pid not in self._known_processes:
                self.emit_event(
                    category="app_lifecycle",
                    severity="INFO",
                    title=f"Application started: {proc['label']} (PID {pid})",
                    description=f"Detected new process start for '{proc['label']}' (PID {pid}) using {proc['rss_mb']} MB RSS.",
                    component=proc["label"],
                    metadata={"lifecycle_state": "started", **proc},
                )

        for pid, prev in self._known_processes.items():
            if pid not in current:
                crash_marker = self.watch_dir / f"exit_{pid}.json"
                exit_code = None
                if crash_marker.exists():
                    try:
                        marker_data = json.loads(crash_marker.read_text(encoding="utf-8"))
                        exit_code = marker_data.get("exit_code")
                    except Exception:
                        pass

                is_crash = exit_code is not None and exit_code != 0
                if is_crash:
                    self.emit_event(
                        category="app_crash",
                        severity="CRITICAL",
                        title=f"Application crashed: {prev['label']} (PID {pid}, exit={exit_code})",
                        description=f"Monitored process '{prev['label']}' (PID {pid}) terminated unexpectedly with non-zero exit code {exit_code}.",
                        component=prev["label"],
                        metadata={"lifecycle_state": "crashed", "exit_code": exit_code, **prev},
                    )
                else:
                    self.emit_event(
                        category="app_lifecycle",
                        severity="MEDIUM",
                        title=f"Application stopped: {prev['label']} (PID {pid})",
                        description=f"Detected monitored process termination for '{prev['label']}' (PID {pid}).",
                        component=prev["label"],
                        metadata={"lifecycle_state": "stopped", **prev},
                    )

        self._known_processes = current

    def _check_resource_thresholds(self, metrics: dict[str, Any]) -> None:
        now = time.monotonic()
        checks = [
            ("cpu", metrics["cpu_percent"], self.cpu_threshold, f"High CPU usage: {metrics['cpu_percent']}%"),
            ("ram", metrics["ram_percent"], self.ram_threshold, f"High RAM usage: {metrics['ram_percent']}%"),
            ("disk", metrics["disk_percent"], self.disk_threshold, f"High Disk usage: {metrics['disk_percent']}%"),
        ]
        for cat, val, thresh, title in checks:
            if val >= thresh and (now - self._last_threshold_alert.get(cat, 0.0)) > 60.0:
                self._last_threshold_alert[cat] = now
                sev = "CRITICAL" if val >= min(98.0, thresh + 10.0) else "HIGH"
                self.emit_event(
                    category=cat,
                    severity=sev,
                    title=title,
                    description=f"System {cat.upper()} utilization reached {val}% (threshold {thresh}%).",
                    component=f"host_{cat}",
                    metadata={"metric": cat, "value_percent": val, "threshold_percent": thresh},
                )

    def _scan_services(self) -> None:
        if not self.service_backend or not self.watch_services:
            return
        for svc in self.watch_services:
            if not re.match(r"^[A-Za-z0-9_.-]+$", svc):
                continue
            try:
                if self.service_backend == "windows_scm":
                    service_obj = psutil.win_service_get(svc)
                    state = str(service_obj.status()).lower()
                else:
                    res = subprocess.run(
                        ["systemctl", "is-active", svc],
                        capture_output=True,
                        text=True,
                        timeout=3,
                    )
                    state = res.stdout.strip() or "unknown"
                prev = self._known_services.get(svc)
                if prev is not None and prev != state:
                    sev = "CRITICAL" if state in {"failed", "inactive", "stopped", "stop_pending"} else "INFO"
                    self.emit_event(
                        category="service_status",
                        severity=sev,
                        title=f"Service '{svc}' transitioned {prev} -> {state}",
                        description=f"Service '{svc}' ({self.service_backend}) changed state from '{prev}' to '{state}'.",
                        component=svc,
                        metadata={"service": svc, "backend": self.service_backend, "previous_state": prev, "current_state": state},
                    )
                self._known_services[svc] = state
            except Exception as exc:
                if svc not in self._missing_services_warned:
                    self._missing_services_warned.add(svc)
                    self.emit_event(
                        category="service_status",
                        severity="LOW",
                        title=f"Configured service '{svc}' not readable or not found",
                        description=f"Unable to query service '{svc}' via {self.service_backend}: {str(exc)[:180]}",
                        component=svc,
                        metadata={"service": svc, "backend": self.service_backend, "state": "not_found"},
                    )
                continue

    def _scan_app_urls(self, client: httpx.Client) -> None:
        for url in self.watch_urls:
            if not url.startswith(("http://", "https://")):
                continue
            t0 = time.monotonic()
            state = "down"
            status_code: Optional[int] = None
            err_text: Optional[str] = None
            try:
                resp = client.get(url, timeout=3.5)
                status_code = resp.status_code
                state = "up" if resp.status_code < 500 else "degraded"
            except Exception as exc:
                err_text = str(exc)[:180]
                state = "down"
            latency_ms = round((time.monotonic() - t0) * 1000.0, 1)
            prev = self._known_url_states.get(url)
            if prev is not None and prev != state:
                sev = "HIGH" if state in {"down", "degraded"} else "INFO"
                self.emit_event(
                    category="network" if state == "down" else "app_lifecycle",
                    severity=sev,
                    title=f"Endpoint availability changed ({prev} -> {state}): {url}",
                    description=(
                        f"HTTP check for '{url}' transitioned from '{prev}' to '{state}' "
                        f"(status={status_code}, latency={latency_ms}ms)."
                    ),
                    component=url,
                    metadata={"url": url, "previous_state": prev, "state": state, "status_code": status_code, "latency_ms": latency_ms, "error": err_text},
                )
            elif prev is None and state == "down":
                self.emit_event(
                    category="network",
                    severity="HIGH",
                    title=f"Watched application endpoint unreachable: {url}",
                    description=f"HTTP availability probe failed for '{url}': {err_text or f'HTTP {status_code}'}",
                    component=url,
                    metadata={"url": url, "state": state, "status_code": status_code, "latency_ms": latency_ms, "error": err_text},
                )
            self._known_url_states[url] = state

    def _scan_windows_event_log(self) -> None:
        if not self.win_eventlog_enabled:
            return
        try:
            res = subprocess.run(
                [
                    "wevtutil",
                    "qe",
                    "Application",
                    "/q:*[System[(Level=1 or Level=2)]]",
                    "/c:5",
                    "/rd:true",
                    "/f:text",
                ],
                capture_output=True,
                text=True,
                timeout=4,
            )
            if res.returncode != 0 or not res.stdout.strip():
                return
            for block in res.stdout.split("Event[")[1:6]:
                first_lines = " | ".join(line.strip() for line in block.splitlines()[:6] if line.strip())
                sig = str(hash(first_lines))
                if sig in self._seen_win_events:
                    continue
                self._seen_win_events.add(sig)
                if len(self._seen_win_events) > 200:
                    self._seen_win_events.clear()
                clean = redact_metadata_line(first_lines)
                if clean:
                    self.emit_event(
                        category="app_crash",
                        severity="HIGH",
                        title="Windows Application Error Event Log entry detected",
                        description=clean,
                        component="windows_event_log",
                        metadata={"log_source": "Windows Application EventLog", "summary": clean},
                    )
        except Exception:
            return

    def _tail_approved_log(self, log_path: Optional[Path], offset_attr: str, category: str, component: str) -> None:
        if not log_path or not log_path.exists() or not log_path.is_file():
            return
        offset = getattr(self, offset_attr)
        size = log_path.stat().st_size
        if size < offset:
            offset = 0
        if size == offset:
            return
        with log_path.open("r", encoding="utf-8", errors="replace") as fh:
            fh.seek(offset)
            lines = fh.readlines()
            setattr(self, offset_attr, fh.tell())
        for raw in lines[-20:]:
            clean = redact_metadata_line(raw)
            if not clean:
                continue
            low = clean.lower()
            sev = "HIGH" if any(k in low for k in ["error", "fatal", "failed", "denied", "refused", "timeout"]) else "INFO"
            self.emit_event(
                category=category,
                severity=sev,
                title=f"{component} event detected in approved log",
                description=clean,
                component=component,
                metadata={"log_source": log_path.name, "summary": clean},
            )

    def _collect_all_processes(self, initial: bool = False) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        now_iso = utc_now_iso()
        now_mono = time.monotonic()
        current_map: dict[tuple[int, str], dict[str, Any]] = {}
        active_pids: set[int] = set()
        transitions: list[dict[str, Any]] = []

        for p in psutil.process_iter(["pid", "ppid", "name", "memory_percent", "memory_info", "status", "create_time"]):
            try:
                info = p.info
                if info.get("status") == psutil.STATUS_ZOMBIE:
                    continue
                pid = int(info["pid"])
                active_pids.add(pid)
                handle = self._proc_handles.get(pid)
                if handle is None:
                    handle = p
                    self._proc_handles[pid] = handle
                cpu_val = float(handle.cpu_percent(interval=None) or 0.0)

                raw_name = str(info.get("name") or "unknown")[:160]
                ppid = int(info.get("ppid") or 0)
                mem_pct = round(float(info.get("memory_percent") or 0.0), 2)
                mem_mb = round((info["memory_info"].rss / (1024 * 1024)), 2) if info.get("memory_info") else 0.0
                status = str(info.get("status") or "running")[:40]
                ctime = float(info.get("create_time") or time.time())
                start_iso = datetime.fromtimestamp(ctime, tz=timezone.utc).isoformat()

                key = (pid, start_iso)
                rec = {
                    "pid": pid,
                    "ppid": ppid,
                    "name": raw_name,
                    "cpu_percent": round(cpu_val, 1),
                    "memory_percent": mem_pct,
                    "memory_mb": mem_mb,
                    "status": status,
                    "start_time": start_iso,
                }
                current_map[key] = rec

                if not initial:
                    if key not in self._all_proc_snapshot:
                        transitions.append({
                            "event_type": "started",
                            **rec,
                            "timestamp": now_iso,
                            "reason": f"Detected new process start: {raw_name} (PID {pid}, PPID {ppid})",
                        })
                    else:
                        reasons = []
                        if rec["cpu_percent"] >= self.proc_cpu_threshold:
                            reasons.append(f"CPU {rec['cpu_percent']}% >= {self.proc_cpu_threshold}%")
                        if rec["memory_percent"] >= self.proc_ram_threshold:
                            reasons.append(f"RAM {rec['memory_percent']}% >= {self.proc_ram_threshold}%")
                        if reasons and (now_mono - self._last_proc_spike_alert.get(pid, 0.0)) > 45.0:
                            self._last_proc_spike_alert[pid] = now_mono
                            reason_str = "; ".join(reasons)
                            transitions.append({
                                "event_type": "resource_spike",
                                **rec,
                                "timestamp": now_iso,
                                "reason": f"Threshold alert on {raw_name} (PID {pid}): {reason_str}",
                            })
                            self.emit_event(
                                category="process",
                                severity="HIGH",
                                title=f"High resource usage by {raw_name} (PID {pid})",
                                description=f"Process '{raw_name}' (PID {pid}) exceeded configured threshold ({reason_str}). More investigation is needed.",
                                component=raw_name,
                                metadata={"pid": pid, "ppid": ppid, "cpu_percent": rec["cpu_percent"], "memory_percent": rec["memory_percent"], "memory_mb": mem_mb},
                            )
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue

        for cached_pid in list(self._proc_handles.keys()):
            if cached_pid not in active_pids:
                self._proc_handles.pop(cached_pid, None)

        if not initial:
            for key, prev in self._all_proc_snapshot.items():
                if key not in current_map:
                    pid = prev["pid"]
                    crash_marker = self.watch_dir / f"exit_{pid}.json"
                    exit_code = None
                    if crash_marker.exists():
                        try:
                            exit_code = json.loads(crash_marker.read_text(encoding="utf-8")).get("exit_code")
                        except Exception:
                            pass
                    is_crash = exit_code is not None and exit_code != 0
                    transitions.append({
                        "event_type": "crashed" if is_crash else "stopped",
                        **prev,
                        "status": "crashed" if is_crash else "stopped",
                        "timestamp": now_iso,
                        "reason": f"Process exited with code {exit_code}" if is_crash else "Process stopped or exited",
                    })

        self._all_proc_snapshot = current_map
        ordered = sorted(current_map.values(), key=lambda x: (x["cpu_percent"], x["memory_percent"]), reverse=True)
        return ordered, transitions

    def _scan_system_crash_logs(self) -> None:
        if not self.system_log_path or not self.system_log_path.exists() or not self.system_log_path.is_file():
            return
        try:
            size = self.system_log_path.stat().st_size
            if size < self._sys_log_offset:
                self._sys_log_offset = 0
            if size == self._sys_log_offset:
                return
            with self.system_log_path.open("r", encoding="utf-8", errors="replace") as fh:
                fh.seek(self._sys_log_offset)
                lines = fh.readlines()
                self._sys_log_offset = fh.tell()
            crash_keywords = ("segfault", "oom-killer", "killed process", "core dumped", "panic", "fatal", "crash", "sigsegv", "sigkill", "unhandled exception")
            for raw in lines[-25:]:
                clean = redact_metadata_line(raw)
                if not clean:
                    continue
                low = clean.lower()
                if any(k in low for k in crash_keywords):
                    self.emit_event(
                        category="app_crash",
                        severity="HIGH",
                        title="Application crash / fault detected in system log",
                        description=clean,
                        component="system_crash_log",
                        metadata={"log_source": self.system_log_path.name, "summary": clean},
                    )
        except OSError:
            return

    def _send_processes(self, client: httpx.Client, processes: list[dict[str, Any]], transitions: list[dict[str, Any]]) -> None:
        if not self.agent_token or not self.server_id:
            return
        headers = {
            "Authorization": f"Bearer {self.agent_token}",
            "X-Server-ID": self.server_id,
        }
        payload = {
            "server_id": self.server_id,
            "timestamp": utc_now_iso(),
            "processes": processes[:1000],
            "transitions": transitions[:200],
            "cpu_threshold": self.proc_cpu_threshold,
            "ram_threshold": self.proc_ram_threshold,
        }
        resp = client.post(f"{self.server_url}/api/agent/processes", json=payload, headers=headers)
        if resp.status_code == 401:
            self.agent_token = None
            return
        resp.raise_for_status()
        body = resp.json()
        if isinstance(body.get("cpu_threshold"), (int, float)):
            self.proc_cpu_threshold = float(body["cpu_threshold"])
        if isinstance(body.get("ram_threshold"), (int, float)):
            self.proc_ram_threshold = float(body["ram_threshold"])

    def _flush_queue(self, client: httpx.Client) -> None:
        if not self.agent_token or not self.server_id:
            return
        batch = self.queue.peek_batch(25)
        if not batch:
            return
        headers = {
            "Authorization": f"Bearer {self.agent_token}",
            "X-Server-ID": self.server_id,
        }
        try:
            resp = client.post(
                f"{self.server_url}/api/agent/events",
                json={"events": batch},
                headers=headers,
            )
            if resp.status_code == 401:
                self.agent_token = None
                if self.creds_path.exists():
                    self.creds_path.unlink()
                return
            resp.raise_for_status()
            self.queue.mark_sent([e["event_id"] for e in batch])
            print(f"[sentinel-agent] Flushed {len(batch)} event(s) -> {self.server_url}")
        except Exception as exc:
            self.queue.increment_attempts([e["event_id"] for e in batch])
            print(f"[sentinel-agent] Transmission retry queued ({self.queue.count()} pending): {exc}")

    def _send_heartbeat(self, client: httpx.Client, metrics: dict[str, Any]) -> None:
        if not self.agent_token or not self.server_id:
            return
        headers = {"Authorization": f"Bearer {self.agent_token}"}
        status = "critical" if metrics["cpu_percent"] > 95 or metrics["ram_percent"] > 95 else (
            "degraded" if metrics["cpu_percent"] > self.cpu_threshold or metrics["ram_percent"] > self.ram_threshold else "online"
        )
        client.post(
            f"{self.server_url}/api/agent/heartbeat",
            json={
                "server_id": self.server_id,
                "timestamp": utc_now_iso(),
                "status": status,
                "metrics": metrics,
                "capabilities": self.capabilities,
            },
            headers=headers,
        ).raise_for_status()

    def run(self) -> None:
        psutil.cpu_percent(interval=None)
        self.collect_metrics()
        self._scan_processes_lifecycle(initial=True)
        self._collect_all_processes(initial=True)

        self._file_watcher = SafeFileWatcher(self.watch_dir, self.emit_event)
        watcher_started = self._file_watcher.start()
        print(f"[sentinel-agent] Starting on host={self.hostname} watch_dir={self.watch_dir} watchdog={watcher_started}")

        backoff = 1.0
        with httpx.Client(timeout=8.0, verify=self.verify_tls) as client:
            while self.running:
                try:
                    if not self.agent_token:
                        self._load_or_register(client)

                    metrics = self.collect_metrics()
                    self._scan_processes_lifecycle(initial=False)
                    processes, transitions = self._collect_all_processes(initial=False)
                    self._check_resource_thresholds(metrics)
                    self._scan_services()
                    self._scan_app_urls(client)
                    self._scan_system_crash_logs()
                    self._scan_windows_event_log()
                    self._tail_approved_log(self.db_log_path, "_db_log_offset", "database", "database_integration")
                    self._tail_approved_log(self.auth_log_path, "_auth_log_offset", "auth", "auth_log_monitor")

                    self._send_heartbeat(client, metrics)
                    self._send_processes(client, processes, transitions)
                    self._flush_queue(client)
                    backoff = 1.0
                    if self.once:
                        self.running = False
                        break
                except Exception as exc:
                    print(f"[sentinel-agent] Connection/sync warning (retrying in {backoff:.0f}s): {exc}")
                    if self.once:
                        raise
                    time.sleep(backoff)
                    backoff = min(30.0, backoff * 2.0)
                    continue

                time.sleep(self.poll_interval)

        if self._file_watcher:
            self._file_watcher.stop()


def _app_dir() -> Path:
    """Folder containing the .exe (when packaged) or this script."""
    import sys

    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent


def load_conf_defaults() -> dict[str, str]:
    """Read simple `key = value` lines from sentinel-agent.conf next to the program.

    Lets a non-technical user double-click the .exe: they only edit the conf file.
    Keys match the command-line options (server-url, register-key, watch-service, ...).
    """
    conf = _app_dir() / "sentinel-agent.conf"
    values: dict[str, str] = {}
    if not conf.exists():
        return values
    for raw in conf.read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        values[k.strip().lower().replace("-", "_")] = v.strip().strip('"').strip("'")
    return values


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="SENTINEL TWIN Python Server Monitoring Agent")
    parser.add_argument("--server-url", default="http://127.0.0.1:3000", help="Backend HTTPS/HTTP URL")
    parser.add_argument("--register-key", default=os.environ.get("SENTINEL_AGENT_REGISTER_KEY", ""), help="Agent registration key")
    parser.add_argument("--server-id", default=None, help="Optional fixed server ID")
    parser.add_argument("--hostname", default=None, help="Override hostname label")
    parser.add_argument("--watch-dir", default="backend/data/test_env", help="Approved directory to watch for file/config changes")
    parser.add_argument("--watch-process", default="sample_test_app,uvicorn,node,nginx,postgres,redis", help="Comma-separated process patterns for lifecycle events")
    parser.add_argument("--watch-service", default="", help="Comma-separated Windows Service names or systemd unit names")
    parser.add_argument("--watch-url", default="", help="Comma-separated HTTP URLs for real application availability checks")
    parser.add_argument("--db-log", default="", help="Optional approved database log path")
    parser.add_argument("--auth-log", default="", help="Optional approved auth log path")
    parser.add_argument("--system-log", default="", help="Optional approved system crash log path")
    parser.add_argument("--win-eventlog", action="store_true", help="Enable read-only Windows Application Error Event Log metadata tailing")
    parser.add_argument("--state-dir", default="agent/data", help="Local state & offline retry queue directory")
    parser.add_argument("--interval", type=float, default=2.0, help="Polling interval in seconds")
    parser.add_argument("--cpu-threshold", type=float, default=85.0, help="Host CPU alert threshold percentage")
    parser.add_argument("--ram-threshold", type=float, default=88.0, help="Host RAM alert threshold percentage")
    parser.add_argument("--disk-threshold", type=float, default=90.0, help="Disk alert threshold percentage")
    parser.add_argument("--proc-cpu-threshold", type=float, default=75.0, help="Per-process CPU alert threshold percentage")
    parser.add_argument("--proc-ram-threshold", type=float, default=50.0, help="Per-process RAM alert threshold percentage")
    parser.add_argument("--insecure", action="store_true", help="Skip TLS cert verification (local self-signed dev only)")
    parser.add_argument("--once", action="store_true", help="Collect and send one telemetry cycle then exit")
    conf = load_conf_defaults()
    if conf:
        known = {a.dest for a in parser._actions}
        parser.set_defaults(**{k: v for k, v in conf.items() if k in known and v != ""})
    args = parser.parse_args()
    # When packaged as an .exe keep state next to it, not in whatever folder it was launched from.
    if getattr(__import__("sys"), "frozen", False):
        if args.state_dir == "agent/data":
            args.state_dir = str(_app_dir() / "agent-data")
        if args.watch_dir == "backend/data/test_env":
            args.watch_dir = str(_app_dir() / "agent-data" / "watched")
    Path(args.watch_dir).mkdir(parents=True, exist_ok=True)
    return args


def main() -> None:
    try:
        _main()
    except Exception as exc:  # keep the console open so a beginner can read the error
        print(f"\n[sentinel-agent] STOPPED: {exc}")
        if getattr(__import__("sys"), "frozen", False):
            input("Press Enter to close...")
        raise SystemExit(1)


def _main() -> None:
    args = parse_args()
    agent = SentinelAgent(args)

    def _handle_sig(_signum, _frame):
        print("\n[sentinel-agent] Shutting down cleanly...")
        agent.running = False

    signal.signal(signal.SIGINT, _handle_sig)
    try:
        signal.signal(signal.SIGTERM, _handle_sig)
    except (AttributeError, ValueError):
        pass
    agent.run()


if __name__ == "__main__":
    main()
