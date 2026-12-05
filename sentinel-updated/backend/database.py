from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Optional

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = Path(os.environ.get("SENTINEL_DB_PATH", str(DATA_DIR / "sentinel_twin.db")))
REGISTER_KEY_PATH = DATA_DIR / ".sentinel_register_key"


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def get_or_create_register_key() -> str:
    env_key = os.environ.get("SENTINEL_AGENT_REGISTER_KEY", "").strip()
    if env_key:
        return env_key
    if REGISTER_KEY_PATH.exists():
        stored = REGISTER_KEY_PATH.read_text(encoding="utf-8").strip()
        if stored:
            return stored
    generated = f"streg_{secrets.token_urlsafe(24)}"
    REGISTER_KEY_PATH.write_text(generated, encoding="utf-8")
    try:
        os.chmod(REGISTER_KEY_PATH, 0o600)
    except OSError:
        pass
    return generated


def verify_register_key(provided: str) -> bool:
    expected = get_or_create_register_key()
    return hmac.compare_digest(provided.strip(), expected)


@contextmanager
def get_conn() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False, timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    get_or_create_register_key()
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS servers (
                server_id TEXT PRIMARY KEY,
                hostname TEXT NOT NULL,
                os_name TEXT NOT NULL,
                os_version TEXT NOT NULL DEFAULT '',
                agent_version TEXT NOT NULL DEFAULT '1.0.0',
                environment TEXT NOT NULL DEFAULT 'controlled_test',
                token_hash TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'online',
                registered_at TEXT NOT NULL,
                last_seen_at TEXT NOT NULL,
                capabilities_json TEXT NOT NULL DEFAULT '[]',
                latest_metrics_json TEXT NOT NULL DEFAULT '{}'
            );

            CREATE TABLE IF NOT EXISTS events (
                event_id TEXT PRIMARY KEY,
                server_id TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                received_at TEXT NOT NULL,
                category TEXT NOT NULL,
                severity TEXT NOT NULL,
                title TEXT NOT NULL,
                description TEXT NOT NULL,
                component TEXT NOT NULL DEFAULT 'system',
                metadata_json TEXT NOT NULL DEFAULT '{}',
                metrics_snapshot_json TEXT,
                ai_status TEXT NOT NULL DEFAULT 'pending',
                ai_analysis_json TEXT,
                ai_error TEXT,
                incident_id TEXT,
                FOREIGN KEY (server_id) REFERENCES servers(server_id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_events_server_ts ON events(server_id, timestamp DESC);
            CREATE INDEX IF NOT EXISTS idx_events_incident ON events(incident_id);
            CREATE INDEX IF NOT EXISTS idx_events_severity ON events(severity);
            CREATE INDEX IF NOT EXISTS idx_events_category ON events(category);

            CREATE TABLE IF NOT EXISTS incidents (
                incident_id TEXT PRIMARY KEY,
                server_id TEXT NOT NULL,
                title TEXT NOT NULL,
                summary TEXT NOT NULL,
                severity TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'open',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                confirmed_facts_json TEXT NOT NULL DEFAULT '[]',
                suspected_relationships_json TEXT NOT NULL DEFAULT '[]',
                timeline_json TEXT NOT NULL DEFAULT '[]',
                recommended_strategy_id TEXT,
                FOREIGN KEY (server_id) REFERENCES servers(server_id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_incidents_server_status ON incidents(server_id, status, updated_at DESC);

            CREATE TABLE IF NOT EXISTS simulations (
                simulation_id TEXT PRIMARY KEY,
                server_id TEXT NOT NULL,
                incident_id TEXT,
                event_id TEXT,
                strategy_id TEXT NOT NULL,
                strategy_name TEXT NOT NULL,
                is_simulated INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                before_metrics_json TEXT NOT NULL,
                after_metrics_json TEXT NOT NULL,
                dependency_impact_json TEXT NOT NULL,
                risk_level TEXT NOT NULL,
                estimated_rto_seconds INTEGER NOT NULL,
                expected_benefits_json TEXT NOT NULL,
                risks_json TEXT NOT NULL,
                disclaimer TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS recoveries (
                recovery_id TEXT PRIMARY KEY,
                server_id TEXT NOT NULL,
                incident_id TEXT,
                event_id TEXT,
                simulation_id TEXT,
                strategy_id TEXT NOT NULL,
                strategy_name TEXT NOT NULL,
                decision TEXT NOT NULL,
                approver_name TEXT NOT NULL,
                rationale TEXT NOT NULL DEFAULT '',
                target_environment TEXT NOT NULL DEFAULT 'controlled_test',
                execution_status TEXT NOT NULL,
                execution_output_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                audit_id TEXT PRIMARY KEY,
                timestamp TEXT NOT NULL,
                actor TEXT NOT NULL,
                action TEXT NOT NULL,
                resource_type TEXT NOT NULL,
                resource_id TEXT NOT NULL,
                details_json TEXT NOT NULL DEFAULT '{}'
            );

            CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(timestamp DESC);

            CREATE TABLE IF NOT EXISTS process_snapshots (
                process_uid TEXT PRIMARY KEY,
                server_id TEXT NOT NULL,
                pid INTEGER NOT NULL,
                ppid INTEGER NOT NULL DEFAULT 0,
                name TEXT NOT NULL,
                cpu_percent REAL NOT NULL DEFAULT 0.0,
                memory_percent REAL NOT NULL DEFAULT 0.0,
                memory_mb REAL NOT NULL DEFAULT 0.0,
                status TEXT NOT NULL DEFAULT 'running',
                start_time TEXT NOT NULL,
                is_running INTEGER NOT NULL DEFAULT 1,
                last_seen_at TEXT NOT NULL,
                anomaly_flag INTEGER NOT NULL DEFAULT 0,
                anomaly_reason TEXT,
                ai_explanation_json TEXT,
                FOREIGN KEY (server_id) REFERENCES servers(server_id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_proc_server_running ON process_snapshots(server_id, is_running, cpu_percent DESC);
            CREATE INDEX IF NOT EXISTS idx_proc_pid ON process_snapshots(server_id, pid);

            CREATE TABLE IF NOT EXISTS process_history (
                history_id TEXT PRIMARY KEY,
                server_id TEXT NOT NULL,
                process_uid TEXT NOT NULL,
                pid INTEGER NOT NULL,
                ppid INTEGER NOT NULL DEFAULT 0,
                name TEXT NOT NULL,
                event_type TEXT NOT NULL,
                cpu_percent REAL NOT NULL DEFAULT 0.0,
                memory_percent REAL NOT NULL DEFAULT 0.0,
                memory_mb REAL NOT NULL DEFAULT 0.0,
                status TEXT NOT NULL DEFAULT 'running',
                start_time TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                details_json TEXT NOT NULL DEFAULT '{}',
                FOREIGN KEY (server_id) REFERENCES servers(server_id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_proc_hist_server_ts ON process_history(server_id, timestamp DESC);
            CREATE INDEX IF NOT EXISTS idx_proc_hist_uid ON process_history(process_uid, timestamp DESC);

            CREATE TABLE IF NOT EXISTS process_actions (
                action_id TEXT PRIMARY KEY,
                server_id TEXT NOT NULL,
                pid INTEGER NOT NULL,
                process_name TEXT NOT NULL,
                action_type TEXT NOT NULL,
                decision TEXT NOT NULL,
                approver_name TEXT NOT NULL,
                rationale TEXT NOT NULL DEFAULT '',
                target_environment TEXT NOT NULL DEFAULT 'controlled_test',
                execution_status TEXT NOT NULL,
                result_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS process_thresholds (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                cpu_threshold REAL NOT NULL DEFAULT 75.0,
                ram_threshold REAL NOT NULL DEFAULT 50.0,
                updated_at TEXT NOT NULL
            );

            INSERT OR IGNORE INTO process_thresholds (id, cpu_threshold, ram_threshold, updated_at)
            VALUES (1, 75.0, 50.0, '2026-01-01T00:00:00+00:00');

            CREATE TABLE IF NOT EXISTS server_metrics_history (
                sample_id TEXT PRIMARY KEY,
                server_id TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                cpu_percent REAL NOT NULL,
                ram_percent REAL NOT NULL,
                disk_percent REAL NOT NULL,
                net_bytes_sent INTEGER NOT NULL DEFAULT 0,
                net_bytes_recv INTEGER NOT NULL DEFAULT 0,
                process_count INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'online',
                FOREIGN KEY (server_id) REFERENCES servers(server_id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_srv_metrics_hist ON server_metrics_history(server_id, timestamp DESC);

            CREATE TABLE IF NOT EXISTS control_policy (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                cpu_threshold REAL NOT NULL DEFAULT 82.0,
                ram_threshold REAL NOT NULL DEFAULT 85.0,
                err_threshold REAL NOT NULL DEFAULT 5.0,
                answer_style TEXT NOT NULL DEFAULT 'Detailed',
                auto_investigate INTEGER NOT NULL DEFAULT 1,
                auto_heal_low_risk INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );

            INSERT OR IGNORE INTO control_policy (
                id, cpu_threshold, ram_threshold, err_threshold, answer_style,
                auto_investigate, auto_heal_low_risk, updated_at
            ) VALUES (1, 82.0, 85.0, 5.0, 'Detailed', 1, 0, '2026-01-01T00:00:00+00:00');
            """
        )


def append_audit_log(
    actor: str,
    action: str,
    resource_type: str,
    resource_id: str,
    details: dict[str, Any],
    conn: Optional[sqlite3.Connection] = None,
) -> dict[str, Any]:
    audit_id = f"aud_{secrets.token_hex(6)}"
    ts = utc_now_iso()
    row_dict = {
        "audit_id": audit_id,
        "timestamp": ts,
        "actor": actor,
        "action": action,
        "resource_type": resource_type,
        "resource_id": resource_id,
        "details": details,
    }
    if conn is not None:
        conn.execute(
            """
            INSERT INTO audit_logs (audit_id, timestamp, actor, action, resource_type, resource_id, details_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (audit_id, ts, actor, action, resource_type, resource_id, json.dumps(details)),
        )
    else:
        with get_conn() as local_conn:
            local_conn.execute(
                """
                INSERT INTO audit_logs (audit_id, timestamp, actor, action, resource_type, resource_id, details_json)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (audit_id, ts, actor, action, resource_type, resource_id, json.dumps(details)),
            )
    return row_dict


def verify_server_token(server_id: str, bearer_token: str) -> bool:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT token_hash FROM servers WHERE server_id = ?",
            (server_id,),
        ).fetchone()
        if not row:
            return False
        provided_hash = hash_token(bearer_token)
        return hmac.compare_digest(provided_hash, row["token_hash"])


def serialize_server(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "server_id": row["server_id"],
        "hostname": row["hostname"],
        "os_name": row["os_name"],
        "os_version": row["os_version"],
        "agent_version": row["agent_version"],
        "environment": row["environment"],
        "status": row["status"],
        "registered_at": row["registered_at"],
        "last_seen_at": row["last_seen_at"],
        "capabilities": json.loads(row["capabilities_json"] or "[]"),
        "latest_metrics": json.loads(row["latest_metrics_json"] or "{}"),
    }


def serialize_event(row: sqlite3.Row, server_hostname: Optional[str] = None, server_status: Optional[str] = None) -> dict[str, Any]:
    return {
        "event_id": row["event_id"],
        "server_id": row["server_id"],
        "server_hostname": server_hostname,
        "server_status": server_status,
        "timestamp": row["timestamp"],
        "received_at": row["received_at"],
        "category": row["category"],
        "severity": row["severity"],
        "title": row["title"],
        "description": row["description"],
        "component": row["component"],
        "metadata": json.loads(row["metadata_json"] or "{}"),
        "metrics_snapshot": json.loads(row["metrics_snapshot_json"]) if row["metrics_snapshot_json"] else None,
        "ai_status": row["ai_status"],
        "ai_analysis": json.loads(row["ai_analysis_json"]) if row["ai_analysis_json"] else None,
        "ai_error": row["ai_error"],
        "incident_id": row["incident_id"],
    }


def serialize_incident(row: sqlite3.Row, events: Optional[list[dict[str, Any]]] = None) -> dict[str, Any]:
    return {
        "incident_id": row["incident_id"],
        "server_id": row["server_id"],
        "title": row["title"],
        "summary": row["summary"],
        "severity": row["severity"],
        "status": row["status"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "confirmed_facts": json.loads(row["confirmed_facts_json"] or "[]"),
        "suspected_relationships": json.loads(row["suspected_relationships_json"] or "[]"),
        "timeline": json.loads(row["timeline_json"] or "[]"),
        "recommended_strategy_id": row["recommended_strategy_id"],
        "events": events if events is not None else [],
    }


def serialize_process_snapshot(row: sqlite3.Row, server_hostname: Optional[str] = None) -> dict[str, Any]:
    return {
        "process_uid": row["process_uid"],
        "server_id": row["server_id"],
        "server_hostname": server_hostname,
        "pid": row["pid"],
        "ppid": row["ppid"],
        "name": row["name"],
        "cpu_percent": row["cpu_percent"],
        "memory_percent": row["memory_percent"],
        "memory_mb": row["memory_mb"],
        "status": row["status"],
        "start_time": row["start_time"],
        "is_running": bool(row["is_running"]),
        "last_seen_at": row["last_seen_at"],
        "anomaly_flag": bool(row["anomaly_flag"]),
        "anomaly_reason": row["anomaly_reason"],
        "ai_explanation": json.loads(row["ai_explanation_json"]) if row["ai_explanation_json"] else None,
    }


def serialize_process_history(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "history_id": row["history_id"],
        "server_id": row["server_id"],
        "process_uid": row["process_uid"],
        "pid": row["pid"],
        "ppid": row["ppid"],
        "name": row["name"],
        "event_type": row["event_type"],
        "cpu_percent": row["cpu_percent"],
        "memory_percent": row["memory_percent"],
        "memory_mb": row["memory_mb"],
        "status": row["status"],
        "start_time": row["start_time"],
        "timestamp": row["timestamp"],
        "details": json.loads(row["details_json"] or "{}"),
    }


def serialize_server_metric(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "sample_id": row["sample_id"],
        "server_id": row["server_id"],
        "timestamp": row["timestamp"],
        "cpu_percent": float(row["cpu_percent"]),
        "ram_percent": float(row["ram_percent"]),
        "disk_percent": float(row["disk_percent"]),
        "net_bytes_sent": int(row["net_bytes_sent"]),
        "net_bytes_recv": int(row["net_bytes_recv"]),
        "process_count": int(row["process_count"]),
        "status": row["status"],
    }


def serialize_control_policy(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "cpu_threshold": float(row["cpu_threshold"]),
        "ram_threshold": float(row["ram_threshold"]),
        "err_threshold": float(row["err_threshold"]),
        "answer_style": str(row["answer_style"]),
        "auto_investigate": bool(row["auto_investigate"]),
        "auto_heal_low_risk": bool(row["auto_heal_low_risk"]),
        "updated_at": row["updated_at"],
    }
