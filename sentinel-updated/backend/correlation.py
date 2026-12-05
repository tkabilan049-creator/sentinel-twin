from __future__ import annotations

import json
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from backend.database import append_audit_log, utc_now_iso

SEVERITY_RANK = {
    "INFO": 0,
    "LOW": 1,
    "MEDIUM": 2,
    "HIGH": 3,
    "CRITICAL": 4,
}


def _parse_iso(ts: str) -> datetime:
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return datetime.now(timezone.utc)


def _suggest_strategy(category: str, severity: str, _component: str) -> str:
    cat = category.lower()
    if cat in {"app_crash", "app_lifecycle", "service_status"}:
        return "restart_test_app"
    if cat in {"cpu", "ram"}:
        return "scale_test_workers" if severity in {"HIGH", "CRITICAL"} else "restart_test_app"
    if cat in {"config_change", "file_event"}:
        return "rollback_test_config"
    if cat in {"network", "database"}:
        return "isolate_test_route"
    if cat == "disk":
        return "clear_test_temp_cache"
    return "restart_test_app"


def correlate_event_to_incident(
    conn: sqlite3.Connection,
    event: dict[str, Any],
) -> Optional[dict[str, Any]]:
    severity = event["severity"]
    category = event["category"]
    server_id = event["server_id"]
    component = event.get("component") or "system"
    event_dt = _parse_iso(event["timestamp"])
    window_start = (event_dt - timedelta(minutes=10)).isoformat()

    open_inc = conn.execute(
        """
        SELECT * FROM incidents
        WHERE server_id = ? AND status = 'open' AND updated_at >= ?
        ORDER BY updated_at DESC LIMIT 1
        """,
        (server_id, window_start),
    ).fetchone()

    should_correlate_new = severity in {"MEDIUM", "HIGH", "CRITICAL"} or category in {
        "app_crash",
        "database",
        "service_status",
        "config_change",
    }

    prior_events = conn.execute(
        """
        SELECT event_id, timestamp, category, severity, title, component, incident_id
        FROM events
        WHERE server_id = ? AND event_id != ? AND timestamp >= ?
        ORDER BY timestamp DESC LIMIT 10
        """,
        (server_id, event["event_id"], (event_dt - timedelta(minutes=5)).isoformat()),
    ).fetchall()

    if open_inc is None and not should_correlate_new:
        related_prior = [
            p for p in prior_events
            if p["severity"] in {"MEDIUM", "HIGH", "CRITICAL"}
            or (p["component"] == component and category in {"app_lifecycle", "app_crash"})
        ]
        if not related_prior:
            return None

    now_iso = utc_now_iso()
    fact_entry = f"[{event['timestamp']}] Confirmed event on {server_id} ({component}): {event['title']} [severity={severity}]"

    if open_inc is not None:
        inc_id = open_inc["incident_id"]
        confirmed = json.loads(open_inc["confirmed_facts_json"] or "[]")
        suspected = json.loads(open_inc["suspected_relationships_json"] or "[]")
        timeline = json.loads(open_inc["timeline_json"] or "[]")

        if fact_entry not in confirmed:
            confirmed.append(fact_entry)

        existing_cats = {
            row["category"]
            for row in conn.execute("SELECT category FROM events WHERE incident_id = ?", (inc_id,)).fetchall()
        }
        if category != "agent_heartbeat" and existing_cats and category not in existing_cats:
            chain_str = " + ".join(sorted(existing_cats | {category}))
            suspicion = (
                f"Suspected relationship (unconfirmed): Temporal sequence within 10 minutes on {server_id} "
                f"combining [{chain_str}] may indicate an upstream resource or configuration cascade; "
                f"additional inspection required to confirm direct causality."
            )
            if suspicion not in suspected:
                suspected.append(suspicion)

        timeline.append(
            {
                "timestamp": event["timestamp"],
                "event_id": event["event_id"],
                "category": category,
                "severity": severity,
                "component": component,
                "text": event["title"],
                "evidence_type": "confirmed_fact",
            }
        )

        cur_sev = open_inc["severity"]
        new_sev = severity if SEVERITY_RANK.get(severity, 0) > SEVERITY_RANK.get(cur_sev, 0) else cur_sev
        strategy = _suggest_strategy(category, new_sev, component)

        conn.execute("UPDATE events SET incident_id = ? WHERE event_id = ?", (inc_id, event["event_id"]))
        conn.execute(
            """
            UPDATE incidents
            SET severity = ?, updated_at = ?, confirmed_facts_json = ?, suspected_relationships_json = ?,
                timeline_json = ?, recommended_strategy_id = ?,
                summary = ?
            WHERE incident_id = ?
            """,
            (
                new_sev,
                now_iso,
                json.dumps(confirmed[-30:]),
                json.dumps(suspected[-20:]),
                json.dumps(timeline[-50:]),
                strategy,
                f"Correlated {len(timeline)} observed event(s) on {server_id}. Latest: {event['title']}",
                inc_id,
            ),
        )

        row = conn.execute("SELECT * FROM incidents WHERE incident_id = ?", (inc_id,)).fetchone()
        return {
            "incident_id": row["incident_id"],
            "server_id": row["server_id"],
            "title": row["title"],
            "summary": row["summary"],
            "severity": row["severity"],
            "status": row["status"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "confirmed_facts": json.loads(row["confirmed_facts_json"]),
            "suspected_relationships": json.loads(row["suspected_relationships_json"]),
            "timeline": json.loads(row["timeline_json"]),
            "recommended_strategy_id": row["recommended_strategy_id"],
        }

    inc_id = f"INC-LIVE-{secrets.token_hex(3).upper()}"
    strategy = _suggest_strategy(category, severity, component)
    confirmed = [fact_entry]
    suspected: list[str] = []
    timeline = [
        {
            "timestamp": event["timestamp"],
            "event_id": event["event_id"],
            "category": category,
            "severity": severity,
            "component": component,
            "text": event["title"],
            "evidence_type": "confirmed_fact",
        }
    ]

    cutoff_3m = (event_dt - timedelta(minutes=3)).isoformat()
    unlinked_recent = conn.execute(
        """
        SELECT * FROM events
        WHERE server_id = ? AND incident_id IS NULL AND event_id != ? AND timestamp >= ?
          AND severity IN ('MEDIUM', 'HIGH', 'CRITICAL')
        ORDER BY timestamp ASC LIMIT 5
        """,
        (server_id, event["event_id"], cutoff_3m),
    ).fetchall()

    for prev in unlinked_recent:
        conn.execute("UPDATE events SET incident_id = ? WHERE event_id = ?", (inc_id, prev["event_id"]))
        confirmed.insert(
            0,
            f"[{prev['timestamp']}] Confirmed event on {server_id} ({prev['component']}): {prev['title']} [severity={prev['severity']}]",
        )
        timeline.insert(
            0,
            {
                "timestamp": prev["timestamp"],
                "event_id": prev["event_id"],
                "category": prev["category"],
                "severity": prev["severity"],
                "component": prev["component"],
                "text": prev["title"],
                "evidence_type": "confirmed_fact",
            },
        )
        suspected.append(
            f"Suspected relationship (unconfirmed): Preceding {prev['category']} event on {server_id} occurred within 3 minutes before {event['category']}; correlation requires investigation."
        )

    conn.execute("UPDATE events SET incident_id = ? WHERE event_id = ?", (inc_id, event["event_id"]))
    title = f"{component}: {event['title']}"[:180]
    summary = f"Correlated {len(timeline)} observed event(s) on {server_id}."

    conn.execute(
        """
        INSERT INTO incidents (
            incident_id, server_id, title, summary, severity, status, created_at, updated_at,
            confirmed_facts_json, suspected_relationships_json, timeline_json, recommended_strategy_id
        ) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)
        """,
        (
            inc_id,
            server_id,
            title,
            summary,
            severity,
            now_iso,
            now_iso,
            json.dumps(confirmed),
            json.dumps(suspected),
            json.dumps(timeline),
            strategy,
        ),
    )

    append_audit_log(
        actor="correlation_engine",
        action="incident_created",
        resource_type="incident",
        resource_id=inc_id,
        details={"server_id": server_id, "trigger_event_id": event["event_id"], "severity": severity},
        conn=conn,
    )

    row = conn.execute("SELECT * FROM incidents WHERE incident_id = ?", (inc_id,)).fetchone()
    return {
        "incident_id": row["incident_id"],
        "server_id": row["server_id"],
        "title": row["title"],
        "summary": row["summary"],
        "severity": row["severity"],
        "status": row["status"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "confirmed_facts": json.loads(row["confirmed_facts_json"]),
        "suspected_relationships": json.loads(row["suspected_relationships_json"]),
        "timeline": json.loads(row["timeline_json"]),
        "recommended_strategy_id": row["recommended_strategy_id"],
    }
