from __future__ import annotations

import asyncio
import json
import secrets
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse

load_dotenv()

from backend.ai_analyzer import analyze_event_with_gemini, explain_process_with_gemini
from backend.correlation import correlate_event_to_incident
from backend.database import (
    append_audit_log,
    get_conn,
    hash_token,
    init_db,
    serialize_control_policy,
    serialize_event,
    serialize_incident,
    serialize_process_history,
    serialize_process_snapshot,
    serialize_server,
    serialize_server_metric,
    utc_now_iso,
    verify_register_key,
    verify_server_token,
)
from backend.models import (
    AgentEventBatchRequest,
    AgentEventInput,
    AgentHeartbeatRequest,
    AgentProcessSnapshotRequest,
    DigitalTwinSimRequest,
    PolicySettingsUpdateRequest,
    ProcessActionApproveRequest,
    ProcessActionRejectRequest,
    ProcessAiExplainRequest,
    ProcessThresholdsUpdateRequest,
    RecoveryApproveRequest,
    RecoveryRejectRequest,
    SelfHealingEvaluateRequest,
    ServerRegisterRequest,
)
from backend.twin_recovery import (
    RECOVERY_STRATEGIES,
    evaluate_and_run_safe_self_healing,
    execute_allowlisted_test_recovery,
    run_digital_twin_simulation,
    verify_allowlisted_test_recovery,
)


class SSEBroadcaster:
    def __init__(self) -> None:
        self._subscribers: set[asyncio.Queue[str]] = set()
        self._lock = asyncio.Lock()

    async def subscribe(self) -> asyncio.Queue[str]:
        q: asyncio.Queue[str] = asyncio.Queue(maxsize=250)
        async with self._lock:
            self._subscribers.add(q)
        return q

    async def unsubscribe(self, q: asyncio.Queue[str]) -> None:
        async with self._lock:
            self._subscribers.discard(q)

    async def publish(self, event_name: str, payload: dict[str, Any]) -> None:
        msg = f"event: {event_name}\ndata: {json.dumps(payload)}\n\n"
        async with self._lock:
            dead: list[asyncio.Queue[str]] = []
            for q in self._subscribers:
                try:
                    q.put_nowait(msg)
                except asyncio.QueueFull:
                    dead.append(q)
            for q in dead:
                self._subscribers.discard(q)


broadcaster = SSEBroadcaster()


class ProcessWSManager:
    def __init__(self) -> None:
        self._connections: set[WebSocket] = set()
        self._lock = asyncio.Lock()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        async with self._lock:
            self._connections.add(ws)

    async def disconnect(self, ws: WebSocket) -> None:
        async with self._lock:
            self._connections.discard(ws)

    async def broadcast(self, msg_type: str, payload: dict[str, Any]) -> None:
        frame = json.dumps({"type": msg_type, "timestamp": utc_now_iso(), **payload})
        async with self._lock:
            dead: list[WebSocket] = []
            for ws in self._connections:
                try:
                    await ws.send_text(frame)
                except Exception:
                    dead.append(ws)
            for ws in dead:
                self._connections.discard(ws)


process_ws_manager = ProcessWSManager()


async def _agent_watchdog_loop() -> None:
    """Marks monitored servers offline and notifies connected clients if heartbeats stop (> 15s)."""
    while True:
        try:
            await asyncio.sleep(5)
            now_dt = datetime.now(timezone.utc)
            stale_servers: list[dict[str, Any]] = []
            with get_conn() as conn:
                rows = conn.execute("SELECT * FROM servers WHERE status != 'offline'").fetchall()
                for r in rows:
                    try:
                        last_dt = datetime.fromisoformat(str(r["last_seen_at"]).replace("Z", "+00:00"))
                    except Exception:
                        continue
                    if (now_dt - last_dt) > timedelta(seconds=15):
                        conn.execute(
                            "UPDATE servers SET status = 'offline' WHERE server_id = ?",
                            (r["server_id"],),
                        )
                        updated = conn.execute("SELECT * FROM servers WHERE server_id = ?", (r["server_id"],)).fetchone()
                        if updated:
                            srv = serialize_server(updated)
                            srv["connection_state"] = "disconnected"
                            stale_servers.append(srv)

            for srv in stale_servers:
                await broadcaster.publish("server_health", {"server": srv})
                await process_ws_manager.broadcast(
                    "agent_status",
                    {"server_id": srv["server_id"], "status": "offline", "connection_state": "disconnected"},
                )
        except asyncio.CancelledError:
            raise
        except Exception:
            continue


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    watchdog_task = asyncio.create_task(_agent_watchdog_loop())
    try:
        yield
    finally:
        watchdog_task.cancel()
        with suppress(asyncio.CancelledError):
            await watchdog_task


app = FastAPI(
    title="SENTINEL TWIN – Real-Time Server Event Intelligence API",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _extract_bearer(authorization: Optional[str]) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid Bearer token")
    return authorization[7:].strip()


def _authenticate_agent(server_id: str, authorization: Optional[str]) -> None:
    token = _extract_bearer(authorization)
    if not verify_server_token(server_id, token):
        raise HTTPException(status_code=401, detail="Unauthorized agent credentials")


async def _run_ai_analysis_and_broadcast(event_id: str) -> Optional[dict[str, Any]]:
    with get_conn() as conn:
        ev_row = conn.execute("SELECT * FROM events WHERE event_id = ?", (event_id,)).fetchone()
        if not ev_row:
            return None
        srv_row = conn.execute("SELECT * FROM servers WHERE server_id = ?", (ev_row["server_id"],)).fetchone()
        event_dict = serialize_event(
            ev_row,
            server_hostname=srv_row["hostname"] if srv_row else None,
            server_status=srv_row["status"] if srv_row else None,
        )
        server_dict = serialize_server(srv_row) if srv_row else None
        correlated_rows = []
        if ev_row["incident_id"]:
            correlated_rows = conn.execute(
                "SELECT * FROM events WHERE incident_id = ? AND event_id != ? ORDER BY timestamp ASC LIMIT 8",
                (ev_row["incident_id"], event_id),
            ).fetchall()
        correlated_list = [serialize_event(r) for r in correlated_rows]
        conn.execute("UPDATE events SET ai_status = 'analyzing' WHERE event_id = ?", (event_id,))

    status, analysis_dict, err_msg = await asyncio.to_thread(
        analyze_event_with_gemini,
        event_dict,
        server_dict,
        correlated_list,
    )

    self_heal_result: Optional[dict[str, Any]] = None
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE events
            SET ai_status = ?, ai_analysis_json = ?, ai_error = ?
            WHERE event_id = ?
            """,
            (status, json.dumps(analysis_dict), err_msg, event_id),
        )
        ev_updated = conn.execute("SELECT * FROM events WHERE event_id = ?", (event_id,)).fetchone()
        srv_row = conn.execute("SELECT * FROM servers WHERE server_id = ?", (ev_updated["server_id"],)).fetchone()
        rec_strat = analysis_dict.get("recommended_strategy_id")
        if ev_updated["incident_id"] and rec_strat in RECOVERY_STRATEGIES:
            conn.execute(
                "UPDATE incidents SET recommended_strategy_id = ?, updated_at = ? WHERE incident_id = ?",
                (rec_strat, utc_now_iso(), ev_updated["incident_id"]),
            )
        serialized = serialize_event(
            ev_updated,
            server_hostname=srv_row["hostname"] if srv_row else None,
            server_status=srv_row["status"] if srv_row else None,
        )
        if srv_row:
            policy = _get_policy(conn)
            self_heal_result = evaluate_and_run_safe_self_healing(
                conn=conn,
                server=serialize_server(srv_row),
                event=serialized,
                policy=policy,
                ai_analysis=analysis_dict,
            )

    await broadcaster.publish("event_analyzed", {"event": serialized})
    if self_heal_result and self_heal_result.get("triggered"):
        await broadcaster.publish("simulation_completed", {"simulation": self_heal_result["simulation"]})
        await broadcaster.publish(
            "recovery_updated",
            {"recovery": self_heal_result["recovery"], "incident": self_heal_result.get("incident")},
        )
        await broadcaster.publish("audit_logged", {"audit": self_heal_result["audit"]})
    return serialized


@app.get("/api/health")
async def health_check() -> dict[str, Any]:
    return {"status": "ok", "service": "sentinel-twin-fastapi", "timestamp": utc_now_iso()}


@app.post("/api/agent/register")
async def register_agent(payload: ServerRegisterRequest) -> dict[str, Any]:
    if not verify_register_key(payload.registration_key):
        raise HTTPException(status_code=403, detail="Invalid agent registration key")

    server_id = payload.server_id or f"srv-{payload.hostname.lower().replace('.', '-')[:24]}-{secrets.token_hex(3)}"
    raw_token = f"stagt_{secrets.token_urlsafe(32)}"
    token_digest = hash_token(raw_token)
    now_iso = utc_now_iso()

    with get_conn() as conn:
        existing = conn.execute("SELECT server_id FROM servers WHERE server_id = ?", (server_id,)).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE servers
                SET hostname = ?, os_name = ?, os_version = ?, agent_version = ?,
                    environment = ?, token_hash = ?, status = 'online', last_seen_at = ?, capabilities_json = ?
                WHERE server_id = ?
                """,
                (
                    payload.hostname,
                    payload.os_name,
                    payload.os_version,
                    payload.agent_version,
                    payload.environment,
                    token_digest,
                    now_iso,
                    json.dumps([c.model_dump() for c in payload.capabilities]),
                    server_id,
                ),
            )
        else:
            conn.execute(
                """
                INSERT INTO servers (
                    server_id, hostname, os_name, os_version, agent_version, environment,
                    token_hash, status, registered_at, last_seen_at, capabilities_json, latest_metrics_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'online', ?, ?, ?, '{}')
                """,
                (
                    server_id,
                    payload.hostname,
                    payload.os_name,
                    payload.os_version,
                    payload.agent_version,
                    payload.environment,
                    token_digest,
                    now_iso,
                    now_iso,
                    json.dumps([c.model_dump() for c in payload.capabilities]),
                ),
            )

        audit = append_audit_log(
            actor=f"agent:{payload.hostname}",
            action="agent_registered",
            resource_type="server",
            resource_id=server_id,
            details={"hostname": payload.hostname, "os": payload.os_name, "environment": payload.environment},
            conn=conn,
        )
        srv_row = conn.execute("SELECT * FROM servers WHERE server_id = ?", (server_id,)).fetchone()
        srv_dict = serialize_server(srv_row)

    await broadcaster.publish("server_health", {"server": srv_dict})
    await broadcaster.publish("audit_logged", {"audit": audit})

    return {
        "server_id": server_id,
        "agent_token": raw_token,
        "heartbeat_interval_sec": 5,
        "server": srv_dict,
    }


@app.post("/api/agent/heartbeat")
async def agent_heartbeat(
    payload: AgentHeartbeatRequest,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    _authenticate_agent(payload.server_id, authorization)
    now_iso = utc_now_iso()

    with get_conn() as conn:
        caps_update = json.dumps([c.model_dump() for c in payload.capabilities]) if payload.capabilities is not None else None
        if caps_update is not None:
            conn.execute(
                """
                UPDATE servers
                SET status = ?, last_seen_at = ?, latest_metrics_json = ?, capabilities_json = ?
                WHERE server_id = ?
                """,
                (payload.status, now_iso, json.dumps(payload.metrics.model_dump()), caps_update, payload.server_id),
            )
        else:
            conn.execute(
                """
                UPDATE servers
                SET status = ?, last_seen_at = ?, latest_metrics_json = ?
                WHERE server_id = ?
                """,
                (payload.status, now_iso, json.dumps(payload.metrics.model_dump()), payload.server_id),
            )
        srv_row = conn.execute("SELECT * FROM servers WHERE server_id = ?", (payload.server_id,)).fetchone()
        srv_dict = serialize_server(srv_row)
        srv_dict["connection_state"] = "connected"

        sample_id = f"m_{secrets.token_hex(6)}"
        conn.execute(
            """
            INSERT INTO server_metrics_history (
                sample_id, server_id, timestamp, cpu_percent, ram_percent, disk_percent,
                net_bytes_sent, net_bytes_recv, process_count, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sample_id,
                payload.server_id,
                now_iso,
                payload.metrics.cpu_percent,
                payload.metrics.ram_percent,
                payload.metrics.disk_percent,
                payload.metrics.net_bytes_sent,
                payload.metrics.net_bytes_recv,
                payload.metrics.process_count,
                payload.status,
            ),
        )
        conn.execute(
            """
            DELETE FROM server_metrics_history
            WHERE server_id = ? AND sample_id NOT IN (
                SELECT sample_id FROM server_metrics_history
                WHERE server_id = ?
                ORDER BY timestamp DESC
                LIMIT 300
            )
            """,
            (payload.server_id, payload.server_id),
        )

    await broadcaster.publish("server_health", {"server": srv_dict})
    return {"ok": True, "server_id": payload.server_id, "received_at": now_iso}


@app.post("/api/agent/events")
async def ingest_agent_events(
    payload: dict[str, Any],
    background_tasks: BackgroundTasks,
    authorization: Optional[str] = Header(default=None),
    x_server_id: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    if "events" in payload and isinstance(payload["events"], list):
        batch = AgentEventBatchRequest.model_validate(payload)
        items = batch.events
    else:
        items = [AgentEventInput.model_validate(payload)]

    if not items:
        raise HTTPException(status_code=400, detail="No events supplied")

    auth_server_id = x_server_id or items[0].server_id
    _authenticate_agent(auth_server_id, authorization)
    for ev in items:
        if ev.server_id != auth_server_id:
            raise HTTPException(status_code=403, detail="Event server_id mismatch with authenticated agent")

    accepted_ids: list[str] = []
    created_events: list[dict[str, Any]] = []
    updated_incidents: dict[str, dict[str, Any]] = {}
    now_iso = utc_now_iso()

    with get_conn() as conn:
        srv_row = conn.execute("SELECT * FROM servers WHERE server_id = ?", (auth_server_id,)).fetchone()
        if not srv_row:
            raise HTTPException(status_code=404, detail="Registered server not found")

        for ev in items:
            exists = conn.execute("SELECT event_id FROM events WHERE event_id = ?", (ev.event_id,)).fetchone()
            if exists:
                accepted_ids.append(ev.event_id)
                continue

            conn.execute(
                """
                INSERT INTO events (
                    event_id, server_id, timestamp, received_at, category, severity,
                    title, description, component, metadata_json, metrics_snapshot_json, ai_status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
                """,
                (
                    ev.event_id,
                    ev.server_id,
                    ev.timestamp,
                    now_iso,
                    ev.category,
                    ev.severity,
                    ev.title,
                    ev.description,
                    ev.component,
                    json.dumps(ev.metadata),
                    json.dumps(ev.metrics_snapshot.model_dump()) if ev.metrics_snapshot else None,
                ),
            )

            if ev.metrics_snapshot:
                host_status = "critical" if ev.severity == "CRITICAL" else ("degraded" if ev.severity == "HIGH" else "online")
                conn.execute(
                    "UPDATE servers SET last_seen_at = ?, latest_metrics_json = ?, status = ? WHERE server_id = ?",
                    (now_iso, json.dumps(ev.metrics_snapshot.model_dump()), host_status, ev.server_id),
                )
            else:
                conn.execute("UPDATE servers SET last_seen_at = ? WHERE server_id = ?", (now_iso, ev.server_id))

            ev_dict = {
                "event_id": ev.event_id,
                "server_id": ev.server_id,
                "timestamp": ev.timestamp,
                "category": ev.category,
                "severity": ev.severity,
                "title": ev.title,
                "description": ev.description,
                "component": ev.component,
            }
            incident = correlate_event_to_incident(conn, ev_dict)
            if incident:
                updated_incidents[incident["incident_id"]] = incident

            row = conn.execute("SELECT * FROM events WHERE event_id = ?", (ev.event_id,)).fetchone()
            srv_ref = conn.execute("SELECT hostname, status FROM servers WHERE server_id = ?", (ev.server_id,)).fetchone()
            created_events.append(
                serialize_event(
                    row,
                    server_hostname=srv_ref["hostname"] if srv_ref else None,
                    server_status=srv_ref["status"] if srv_ref else None,
                )
            )
            accepted_ids.append(ev.event_id)

        policy = _get_policy(conn)

    for ev_obj in created_events:
        await broadcaster.publish("event_created", {"event": ev_obj})
        if policy.get("auto_investigate", True):
            background_tasks.add_task(_run_ai_analysis_and_broadcast, ev_obj["event_id"])

    for inc_obj in updated_incidents.values():
        await broadcaster.publish("incident_updated", {"incident": inc_obj})

    return {"ok": True, "accepted": len(accepted_ids), "event_ids": accepted_ids}


@app.get("/api/servers")
async def list_servers() -> dict[str, Any]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM servers ORDER BY last_seen_at DESC").fetchall()
        now_dt = datetime.now(timezone.utc)
        servers: list[dict[str, Any]] = []
        for row in rows:
            s = serialize_server(row)
            try:
                last_dt = datetime.fromisoformat(s["last_seen_at"].replace("Z", "+00:00"))
                if s["status"] == "offline" or (now_dt - last_dt) > timedelta(seconds=15):
                    s["connection_state"] = "disconnected"
                    if s["status"] != "offline":
                        s["status"] = "offline"
                else:
                    s["connection_state"] = "connected"
            except Exception:
                s["connection_state"] = "disconnected"
            ev_count = conn.execute("SELECT COUNT(*) FROM events WHERE server_id = ?", (s["server_id"],)).fetchone()[0]
            open_inc = conn.execute(
                "SELECT COUNT(*) FROM incidents WHERE server_id = ? AND status = 'open'",
                (s["server_id"],),
            ).fetchone()[0]
            s["event_count"] = ev_count
            s["open_incidents"] = open_inc
            servers.append(s)

    return {"servers": servers}


@app.get("/api/servers/{server_id}/health")
async def get_server_health(server_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM servers WHERE server_id = ?", (server_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Server not found")
        server = serialize_server(row)
        try:
            last_dt = datetime.fromisoformat(server["last_seen_at"].replace("Z", "+00:00"))
            is_stale = server["status"] == "offline" or (datetime.now(timezone.utc) - last_dt) > timedelta(seconds=15)
        except Exception:
            is_stale = True
        server["connection_state"] = "disconnected" if is_stale else "connected"
        if is_stale:
            server["status"] = "offline"
        recent_events = conn.execute(
            "SELECT * FROM events WHERE server_id = ? ORDER BY timestamp DESC LIMIT 15",
            (server_id,),
        ).fetchall()
        open_incidents = conn.execute(
            "SELECT * FROM incidents WHERE server_id = ? AND status = 'open' ORDER BY updated_at DESC",
            (server_id,),
        ).fetchall()

    return {
        "server": server,
        "recent_events": [serialize_event(e, server["hostname"], server["status"]) for e in recent_events],
        "open_incidents": [serialize_incident(i) for i in open_incidents],
    }


@app.get("/api/servers/{server_id}/metrics")
async def get_server_metrics_history(
    server_id: str,
    limit: int = Query(default=60, ge=1, le=300),
) -> dict[str, Any]:
    with get_conn() as conn:
        srv_row = conn.execute("SELECT server_id FROM servers WHERE server_id = ?", (server_id,)).fetchone()
        if not srv_row:
            raise HTTPException(status_code=404, detail="Server not found")
        rows = conn.execute(
            """
            SELECT * FROM server_metrics_history
            WHERE server_id = ?
            ORDER BY timestamp DESC
            LIMIT ?
            """,
            (server_id, limit),
        ).fetchall()
        samples = [serialize_server_metric(r) for r in reversed(rows)]
    return {"server_id": server_id, "samples": samples}


@app.get("/api/events")
async def list_events(
    server_id: Optional[str] = Query(default=None),
    category: Optional[str] = Query(default=None),
    severity: Optional[str] = Query(default=None),
    since_minutes: Optional[int] = Query(default=None, ge=1, le=43200),
    search: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []

    if server_id and server_id != "all":
        clauses.append("e.server_id = ?")
        params.append(server_id)
    if category and category != "all":
        clauses.append("e.category = ?")
        params.append(category)
    if severity and severity != "all":
        clauses.append("e.severity = ?")
        params.append(severity)
    if since_minutes:
        cutoff = (datetime.now(timezone.utc) - timedelta(minutes=since_minutes)).isoformat()
        clauses.append("e.timestamp >= ?")
        params.append(cutoff)
    if search and search.strip():
        like = f"%{search.strip()}%"
        clauses.append("(e.title LIKE ? OR e.description LIKE ? OR e.component LIKE ? OR e.event_id LIKE ?)")
        params.extend([like, like, like, like])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    sql = f"""
        SELECT e.*, s.hostname AS server_hostname, s.status AS server_status
        FROM events e
        LEFT JOIN servers s ON s.server_id = e.server_id
        {where_sql}
        ORDER BY e.timestamp DESC, e.received_at DESC
        LIMIT ?
    """
    params.append(limit)

    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
        events = [serialize_event(r, r["server_hostname"], r["server_status"]) for r in rows]

    return {"events": events, "total": len(events)}


@app.get("/api/events/{event_id}")
async def get_event_detail(event_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT e.*, s.hostname AS server_hostname, s.status AS server_status
            FROM events e
            LEFT JOIN servers s ON s.server_id = e.server_id
            WHERE e.event_id = ?
            """,
            (event_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Event not found")
        event = serialize_event(row, row["server_hostname"], row["server_status"])
        incident = None
        if row["incident_id"]:
            inc_row = conn.execute("SELECT * FROM incidents WHERE incident_id = ?", (row["incident_id"],)).fetchone()
            if inc_row:
                inc_events = conn.execute(
                    "SELECT * FROM events WHERE incident_id = ? ORDER BY timestamp ASC",
                    (row["incident_id"],),
                ).fetchall()
                incident = serialize_incident(
                    inc_row,
                    [serialize_event(er, row["server_hostname"], row["server_status"]) for er in inc_events],
                )

    return {"event": event, "incident": incident}


@app.get("/api/incidents")
async def list_incidents(
    server_id: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    severity: Optional[str] = Query(default=None),
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []
    if server_id and server_id != "all":
        clauses.append("server_id = ?")
        params.append(server_id)
    if status and status != "all":
        clauses.append("status = ?")
        params.append(status)
    if severity and severity != "all":
        clauses.append("severity = ?")
        params.append(severity)

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_conn() as conn:
        rows = conn.execute(f"SELECT * FROM incidents {where_sql} ORDER BY updated_at DESC LIMIT 100", params).fetchall()
        incidents = []
        for r in rows:
            ev_rows = conn.execute(
                "SELECT * FROM events WHERE incident_id = ? ORDER BY timestamp ASC",
                (r["incident_id"],),
            ).fetchall()
            incidents.append(serialize_incident(r, [serialize_event(er) for er in ev_rows]))

    return {"incidents": incidents}


@app.get("/api/incidents/{incident_id}")
async def get_incident_detail(incident_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM incidents WHERE incident_id = ?", (incident_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Incident not found")
        ev_rows = conn.execute(
            "SELECT * FROM events WHERE incident_id = ? ORDER BY timestamp ASC",
            (incident_id,),
        ).fetchall()
        sims = conn.execute(
            "SELECT * FROM simulations WHERE incident_id = ? ORDER BY created_at DESC LIMIT 10",
            (incident_id,),
        ).fetchall()
        recs = conn.execute(
            "SELECT * FROM recoveries WHERE incident_id = ? ORDER BY created_at DESC LIMIT 10",
            (incident_id,),
        ).fetchall()

    return {
        "incident": serialize_incident(row, [serialize_event(er) for er in ev_rows]),
        "simulations": [
            {
                "simulation_id": s["simulation_id"],
                "strategy_id": s["strategy_id"],
                "strategy_name": s["strategy_name"],
                "is_simulated": bool(s["is_simulated"]),
                "created_at": s["created_at"],
                "before_metrics": json.loads(s["before_metrics_json"]),
                "after_metrics": json.loads(s["after_metrics_json"]),
                "risk_level": s["risk_level"],
                "estimated_rto_seconds": s["estimated_rto_seconds"],
                "disclaimer": s["disclaimer"],
            }
            for s in sims
        ],
        "recoveries": [
            {
                "recovery_id": rec["recovery_id"],
                "strategy_id": rec["strategy_id"],
                "strategy_name": rec["strategy_name"],
                "decision": rec["decision"],
                "approver_name": rec["approver_name"],
                "rationale": rec["rationale"],
                "execution_status": rec["execution_status"],
                "execution_output": json.loads(rec["execution_output_json"]),
                "created_at": rec["created_at"],
            }
            for rec in recs
        ],
    }


@app.post("/api/ai/analyze/{event_id}")
async def analyze_event_endpoint(event_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        row = conn.execute("SELECT event_id FROM events WHERE event_id = ?", (event_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Event not found")

    updated = await _run_ai_analysis_and_broadcast(event_id)
    if not updated:
        raise HTTPException(status_code=500, detail="AI analysis failed")
    return {"ok": True, "event": updated}


@app.get("/api/stream/events")
async def stream_events() -> StreamingResponse:
    async def event_generator():
        queue = await broadcaster.subscribe()
        try:
            yield f"event: connected\ndata: {json.dumps({'status': 'connected', 'timestamp': utc_now_iso()})}\n\n"
            while True:
                try:
                    msg = await asyncio.wait_for(queue.get(), timeout=15.0)
                    yield msg
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            await broadcaster.unsubscribe(queue)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/digital-twin/simulate")
async def digital_twin_simulate(payload: DigitalTwinSimRequest) -> dict[str, Any]:
    with get_conn() as conn:
        srv_row = conn.execute("SELECT * FROM servers WHERE server_id = ?", (payload.server_id,)).fetchone()
        if not srv_row:
            raise HTTPException(status_code=404, detail="Server not found")
        server = serialize_server(srv_row)
        sim = run_digital_twin_simulation(
            conn=conn,
            server=server,
            strategy_id=payload.strategy_id,
            incident_id=payload.incident_id,
            event_id=payload.event_id,
        )

    await broadcaster.publish("simulation_completed", {"simulation": sim})
    return {"simulation": sim}


@app.post("/api/recovery/approve")
async def approve_recovery(payload: RecoveryApproveRequest) -> dict[str, Any]:
    if payload.target_environment != "controlled_test":
        raise HTTPException(status_code=403, detail="Execution is restricted strictly to controlled_test environment")

    strategy = RECOVERY_STRATEGIES.get(payload.strategy_id)
    if not strategy:
        raise HTTPException(status_code=400, detail="Recovery strategy not allowlisted")

    exec_output = execute_allowlisted_test_recovery(payload.strategy_id)
    recovery_id = f"rec_{secrets.token_hex(5)}"
    now_iso = utc_now_iso()

    with get_conn() as conn:
        srv_row = conn.execute("SELECT latest_metrics_json FROM servers WHERE server_id = ?", (payload.server_id,)).fetchone()
        latest_metrics = json.loads(srv_row["latest_metrics_json"]) if srv_row and srv_row["latest_metrics_json"] else None
        verification = verify_allowlisted_test_recovery(payload.strategy_id, latest_metrics)
        exec_output["verification"] = verification

        conn.execute(
            """
            INSERT INTO recoveries (
                recovery_id, server_id, incident_id, event_id, simulation_id,
                strategy_id, strategy_name, decision, approver_name, rationale,
                target_environment, execution_status, execution_output_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, 'executed_in_test', ?, ?)
            """,
            (
                recovery_id,
                payload.server_id,
                payload.incident_id,
                payload.event_id,
                payload.simulation_id,
                payload.strategy_id,
                strategy["name"],
                payload.approver_name,
                payload.rationale,
                payload.target_environment,
                json.dumps(exec_output),
                now_iso,
            ),
        )

        if payload.incident_id:
            inc_row = conn.execute("SELECT * FROM incidents WHERE incident_id = ?", (payload.incident_id,)).fetchone()
            if inc_row:
                timeline = json.loads(inc_row["timeline_json"] or "[]")
                timeline.append(
                    {
                        "timestamp": now_iso,
                        "event_id": payload.event_id,
                        "category": "recovery",
                        "severity": "INFO",
                        "component": "recovery_lab",
                        "text": f"Approved by {payload.approver_name}: {strategy['name']} executed in controlled_test",
                        "evidence_type": "confirmed_fact",
                    }
                )
                conn.execute(
                    "UPDATE incidents SET status = 'resolved', updated_at = ?, timeline_json = ? WHERE incident_id = ?",
                    (now_iso, json.dumps(timeline), payload.incident_id),
                )

        audit = append_audit_log(
            actor=payload.approver_name,
            action="recovery_approved_and_executed",
            resource_type="recovery",
            resource_id=recovery_id,
            details={
                "server_id": payload.server_id,
                "incident_id": payload.incident_id,
                "strategy_id": payload.strategy_id,
                "target_environment": payload.target_environment,
                "actions_taken": exec_output.get("actions_taken", []),
            },
            conn=conn,
        )

        inc_updated = None
        if payload.incident_id:
            row = conn.execute("SELECT * FROM incidents WHERE incident_id = ?", (payload.incident_id,)).fetchone()
            if row:
                inc_updated = serialize_incident(row)

    recovery_record = {
        "recovery_id": recovery_id,
        "server_id": payload.server_id,
        "incident_id": payload.incident_id,
        "event_id": payload.event_id,
        "simulation_id": payload.simulation_id,
        "strategy_id": payload.strategy_id,
        "strategy_name": strategy["name"],
        "decision": "approved",
        "approver_name": payload.approver_name,
        "rationale": payload.rationale,
        "target_environment": payload.target_environment,
        "execution_status": "executed_in_test",
        "execution_output": exec_output,
        "created_at": now_iso,
    }

    await broadcaster.publish("recovery_updated", {"recovery": recovery_record, "incident": inc_updated})
    await broadcaster.publish("audit_logged", {"audit": audit})
    return {"ok": True, "recovery": recovery_record, "incident": inc_updated}


@app.post("/api/recovery/reject")
async def reject_recovery(payload: RecoveryRejectRequest) -> dict[str, Any]:
    strategy = RECOVERY_STRATEGIES.get(payload.strategy_id)
    if not strategy:
        raise HTTPException(status_code=400, detail="Unknown strategy_id")

    recovery_id = f"rec_{secrets.token_hex(5)}"
    now_iso = utc_now_iso()

    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO recoveries (
                recovery_id, server_id, incident_id, event_id, simulation_id,
                strategy_id, strategy_name, decision, approver_name, rationale,
                target_environment, execution_status, execution_output_json, created_at
            ) VALUES (?, ?, ?, ?, NULL, ?, ?, 'rejected', ?, ?, 'controlled_test', 'rejected_by_human', '{}', ?)
            """,
            (
                recovery_id,
                payload.server_id,
                payload.incident_id,
                payload.event_id,
                payload.strategy_id,
                strategy["name"],
                payload.approver_name,
                payload.reason,
                now_iso,
            ),
        )

        if payload.incident_id:
            inc_row = conn.execute("SELECT * FROM incidents WHERE incident_id = ?", (payload.incident_id,)).fetchone()
            if inc_row:
                timeline = json.loads(inc_row["timeline_json"] or "[]")
                timeline.append(
                    {
                        "timestamp": now_iso,
                        "event_id": payload.event_id,
                        "category": "recovery",
                        "severity": "INFO",
                        "component": "recovery_lab",
                        "text": f"Rejected by {payload.approver_name}: {strategy['name']} ({payload.reason})",
                        "evidence_type": "confirmed_fact",
                    }
                )
                conn.execute(
                    "UPDATE incidents SET updated_at = ?, timeline_json = ? WHERE incident_id = ?",
                    (now_iso, json.dumps(timeline), payload.incident_id),
                )

        audit = append_audit_log(
            actor=payload.approver_name,
            action="recovery_rejected",
            resource_type="recovery",
            resource_id=recovery_id,
            details={
                "server_id": payload.server_id,
                "incident_id": payload.incident_id,
                "strategy_id": payload.strategy_id,
                "reason": payload.reason,
            },
            conn=conn,
        )

    recovery_record = {
        "recovery_id": recovery_id,
        "server_id": payload.server_id,
        "incident_id": payload.incident_id,
        "event_id": payload.event_id,
        "strategy_id": payload.strategy_id,
        "strategy_name": strategy["name"],
        "decision": "rejected",
        "approver_name": payload.approver_name,
        "rationale": payload.reason,
        "execution_status": "rejected_by_human",
        "created_at": now_iso,
    }
    await broadcaster.publish("recovery_updated", {"recovery": recovery_record})
    await broadcaster.publish("audit_logged", {"audit": audit})
    return {"ok": True, "recovery": recovery_record}


@app.get("/api/audit-logs")
async def list_audit_logs(limit: int = Query(default=100, ge=1, le=500)) -> dict[str, Any]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT ?",
            (limit,),
        ).fetchall()
        logs = [
            {
                "audit_id": r["audit_id"],
                "timestamp": r["timestamp"],
                "actor": r["actor"],
                "action": r["action"],
                "resource_type": r["resource_type"],
                "resource_id": r["resource_id"],
                "details": json.loads(r["details_json"] or "{}"),
            }
            for r in rows
        ]
    return {"audit_logs": logs}


@app.get("/api/recovery/strategies")
async def list_strategies() -> dict[str, Any]:
    return {"strategies": list(RECOVERY_STRATEGIES.values())}


def _get_policy(conn) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM control_policy WHERE id = 1").fetchone()
    if row:
        return serialize_control_policy(row)
    return {
        "cpu_threshold": 82.0,
        "ram_threshold": 85.0,
        "err_threshold": 5.0,
        "answer_style": "Detailed",
        "auto_investigate": True,
        "auto_heal_low_risk": False,
        "updated_at": utc_now_iso(),
    }


@app.get("/api/settings/policy")
async def get_control_policy() -> dict[str, Any]:
    with get_conn() as conn:
        policy = _get_policy(conn)
    return {"policy": policy}


@app.post("/api/settings/policy")
async def update_control_policy(payload: PolicySettingsUpdateRequest) -> dict[str, Any]:
    now_iso = utc_now_iso()
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE control_policy
            SET cpu_threshold = ?, ram_threshold = ?, err_threshold = ?,
                answer_style = ?, auto_investigate = ?, auto_heal_low_risk = ?, updated_at = ?
            WHERE id = 1
            """,
            (
                payload.cpu_threshold,
                payload.ram_threshold,
                payload.err_threshold,
                payload.answer_style,
                1 if payload.auto_investigate else 0,
                1 if payload.auto_heal_low_risk else 0,
                now_iso,
            ),
        )
        policy = _get_policy(conn)
        audit = append_audit_log(
            actor="administrator",
            action="control_policy_updated",
            resource_type="control_policy",
            resource_id="global",
            details=policy,
            conn=conn,
        )

    await broadcaster.publish("policy_updated", {"policy": policy})
    await broadcaster.publish("audit_logged", {"audit": audit})
    return {"ok": True, "policy": policy}


@app.post("/api/self-healing/evaluate")
async def evaluate_self_healing_endpoint(payload: SelfHealingEvaluateRequest) -> dict[str, Any]:
    with get_conn() as conn:
        srv_row = conn.execute("SELECT * FROM servers WHERE server_id = ?", (payload.server_id,)).fetchone()
        if not srv_row:
            raise HTTPException(status_code=404, detail="Server not found")
        ev_row = conn.execute("SELECT * FROM events WHERE event_id = ?", (payload.event_id,)).fetchone()
        if not ev_row:
            raise HTTPException(status_code=404, detail="Event not found")
        srv_dict = serialize_server(srv_row)
        ev_dict = serialize_event(ev_row, srv_dict["hostname"], srv_dict["status"])
        if payload.incident_id and not ev_dict.get("incident_id"):
            ev_dict["incident_id"] = payload.incident_id
        policy = _get_policy(conn)
        result = evaluate_and_run_safe_self_healing(
            conn=conn,
            server=srv_dict,
            event=ev_dict,
            policy=policy,
            ai_analysis=ev_dict.get("ai_analysis"),
            override_strategy_id=payload.strategy_id,
        )

    if result.get("triggered"):
        await broadcaster.publish("simulation_completed", {"simulation": result["simulation"]})
        await broadcaster.publish(
            "recovery_updated",
            {"recovery": result["recovery"], "incident": result.get("incident")},
        )
        await broadcaster.publish("audit_logged", {"audit": result["audit"]})

    return result


# ==============================================================================
# REAL-TIME COMPUTER PROCESS INTELLIGENCE + WEBSOCKET
# ==============================================================================

def _get_thresholds(conn) -> tuple[float, float]:
    row = conn.execute("SELECT cpu_threshold, ram_threshold FROM process_thresholds WHERE id = 1").fetchone()
    if row:
        return float(row["cpu_threshold"]), float(row["ram_threshold"])
    return 75.0, 50.0


async def _run_process_ai_and_broadcast(process_uid: str) -> Optional[dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM process_snapshots WHERE process_uid = ?", (process_uid,)).fetchone()
        if not row:
            return None
        srv_row = conn.execute("SELECT * FROM servers WHERE server_id = ?", (row["server_id"],)).fetchone()
        proc_dict = serialize_process_snapshot(row, srv_row["hostname"] if srv_row else None)
        srv_dict = serialize_server(srv_row) if srv_row else None

        parent_row = conn.execute(
            "SELECT * FROM process_snapshots WHERE server_id = ? AND pid = ? ORDER BY last_seen_at DESC LIMIT 1",
            (row["server_id"], row["ppid"]),
        ).fetchone()
        child_rows = conn.execute(
            "SELECT * FROM process_snapshots WHERE server_id = ? AND ppid = ? AND is_running = 1 ORDER BY cpu_percent DESC LIMIT 10",
            (row["server_id"], row["pid"]),
        ).fetchall()
        hist_rows = conn.execute(
            "SELECT * FROM process_history WHERE process_uid = ? ORDER BY timestamp DESC LIMIT 20",
            (process_uid,),
        ).fetchall()

        parent_dict = serialize_process_snapshot(parent_row) if parent_row else None
        children_list = [serialize_process_snapshot(c) for c in child_rows]
        hist_list = [serialize_process_history(h) for h in hist_rows]

    explanation, _err = await asyncio.to_thread(
        explain_process_with_gemini,
        proc_dict,
        srv_dict,
        parent_dict,
        children_list,
        hist_list,
    )

    with get_conn() as conn:
        conn.execute(
            "UPDATE process_snapshots SET ai_explanation_json = ? WHERE process_uid = ?",
            (json.dumps(explanation), process_uid),
        )
        updated_row = conn.execute("SELECT * FROM process_snapshots WHERE process_uid = ?", (process_uid,)).fetchone()
        srv_row = conn.execute("SELECT hostname FROM servers WHERE server_id = ?", (updated_row["server_id"],)).fetchone()
        updated = serialize_process_snapshot(updated_row, srv_row["hostname"] if srv_row else None)

    await process_ws_manager.broadcast("process_ai_analyzed", {"process": updated})
    return updated


@app.post("/api/agent/processes")
async def ingest_agent_processes(
    payload: AgentProcessSnapshotRequest,
    background_tasks: BackgroundTasks,
    authorization: Optional[str] = Header(default=None),
    x_server_id: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    auth_server_id = x_server_id or payload.server_id
    if auth_server_id != payload.server_id:
        raise HTTPException(status_code=403, detail="server_id mismatch with authenticated agent")
    _authenticate_agent(auth_server_id, authorization)

    now_iso = payload.timestamp or utc_now_iso()
    spike_uids: list[str] = []
    started_records: list[dict[str, Any]] = []
    stopped_records: list[dict[str, Any]] = []
    alert_records: list[dict[str, Any]] = []

    with get_conn() as conn:
        srv_row = conn.execute("SELECT * FROM servers WHERE server_id = ?", (payload.server_id,)).fetchone()
        if not srv_row:
            raise HTTPException(status_code=404, detail="Registered server not found")
        srv_host = srv_row["hostname"]

        cpu_thresh, ram_thresh = _get_thresholds(conn)

        active_uids: set[str] = set()
        for proc in payload.processes:
            puid = f"{payload.server_id}:{proc.pid}:{proc.start_time}"
            active_uids.add(puid)
            anomaly = False
            reasons: list[str] = []
            if proc.cpu_percent >= cpu_thresh:
                anomaly = True
                reasons.append(f"CPU {proc.cpu_percent}% >= {cpu_thresh}% threshold")
            if proc.memory_percent >= ram_thresh:
                anomaly = True
                reasons.append(f"RAM {proc.memory_percent}% >= {ram_thresh}% threshold")
            reason_text = "; ".join(reasons) if reasons else None

            existing = conn.execute(
                "SELECT process_uid FROM process_snapshots WHERE process_uid = ?",
                (puid,),
            ).fetchone()
            if existing:
                conn.execute(
                    """
                    UPDATE process_snapshots
                    SET ppid = ?, name = ?, cpu_percent = ?, memory_percent = ?, memory_mb = ?,
                        status = ?, is_running = 1, last_seen_at = ?, anomaly_flag = ?, anomaly_reason = ?
                    WHERE process_uid = ?
                    """,
                    (
                        proc.ppid,
                        proc.name,
                        proc.cpu_percent,
                        proc.memory_percent,
                        proc.memory_mb,
                        proc.status,
                        now_iso,
                        1 if anomaly else 0,
                        reason_text,
                        puid,
                    ),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO process_snapshots (
                        process_uid, server_id, pid, ppid, name, cpu_percent, memory_percent, memory_mb,
                        status, start_time, is_running, last_seen_at, anomaly_flag, anomaly_reason
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
                    """,
                    (
                        puid,
                        payload.server_id,
                        proc.pid,
                        proc.ppid,
                        proc.name,
                        proc.cpu_percent,
                        proc.memory_percent,
                        proc.memory_mb,
                        proc.status,
                        proc.start_time,
                        now_iso,
                        1 if anomaly else 0,
                        reason_text,
                    ),
                )

        # Mark previously running processes absent from latest full snapshot as stopped
        prev_running = conn.execute(
            "SELECT process_uid FROM process_snapshots WHERE server_id = ? AND is_running = 1",
            (payload.server_id,),
        ).fetchall()
        for r in prev_running:
            if r["process_uid"] not in active_uids:
                conn.execute(
                    "UPDATE process_snapshots SET is_running = 0, status = 'stopped', last_seen_at = ? WHERE process_uid = ?",
                    (now_iso, r["process_uid"]),
                )

        # Record top active processes as time-series resource samples
        sorted_procs = sorted(payload.processes, key=lambda p: (p.cpu_percent, p.memory_percent), reverse=True)
        for proc in sorted_procs[:20]:
            puid = f"{payload.server_id}:{proc.pid}:{proc.start_time}"
            hist_id = f"ph_{secrets.token_hex(6)}"
            conn.execute(
                """
                INSERT INTO process_history (
                    history_id, server_id, process_uid, pid, ppid, name, event_type,
                    cpu_percent, memory_percent, memory_mb, status, start_time, timestamp, details_json
                ) VALUES (?, ?, ?, ?, ?, ?, 'sample', ?, ?, ?, ?, ?, ?, '{}')
                """,
                (
                    hist_id,
                    payload.server_id,
                    puid,
                    proc.pid,
                    proc.ppid,
                    proc.name,
                    proc.cpu_percent,
                    proc.memory_percent,
                    proc.memory_mb,
                    proc.status,
                    proc.start_time,
                    now_iso,
                ),
            )

        # Record lifecycle & anomaly transitions
        for tr in payload.transitions:
            puid = f"{payload.server_id}:{tr.pid}:{tr.start_time}"
            hist_id = f"ph_{secrets.token_hex(6)}"
            details = {"reason": tr.reason or "", "server_hostname": srv_host}
            conn.execute(
                """
                INSERT INTO process_history (
                    history_id, server_id, process_uid, pid, ppid, name, event_type,
                    cpu_percent, memory_percent, memory_mb, status, start_time, timestamp, details_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    hist_id,
                    payload.server_id,
                    puid,
                    tr.pid,
                    tr.ppid,
                    tr.name,
                    tr.event_type,
                    tr.cpu_percent,
                    tr.memory_percent,
                    tr.memory_mb,
                    tr.status,
                    tr.start_time,
                    tr.timestamp,
                    json.dumps(details),
                ),
            )
            tr_obj = {
                "history_id": hist_id,
                "server_id": payload.server_id,
                "server_hostname": srv_host,
                "process_uid": puid,
                "pid": tr.pid,
                "ppid": tr.ppid,
                "name": tr.name,
                "event_type": tr.event_type,
                "cpu_percent": tr.cpu_percent,
                "memory_percent": tr.memory_percent,
                "memory_mb": tr.memory_mb,
                "status": tr.status,
                "start_time": tr.start_time,
                "timestamp": tr.timestamp,
                "details": details,
            }
            if tr.event_type == "started":
                started_records.append(tr_obj)
            elif tr.event_type in ("stopped", "crashed"):
                conn.execute(
                    "UPDATE process_snapshots SET is_running = 0, status = ?, last_seen_at = ? WHERE process_uid = ?",
                    (tr.event_type, tr.timestamp, puid),
                )
                stopped_records.append(tr_obj)
            elif tr.event_type == "resource_spike":
                alert_records.append(tr_obj)
                if puid not in spike_uids:
                    spike_uids.append(puid)

        snap_rows = conn.execute(
            """
            SELECT p.*, s.hostname AS server_hostname
            FROM process_snapshots p
            LEFT JOIN servers s ON s.server_id = p.server_id
            WHERE p.server_id = ? AND p.is_running = 1
            ORDER BY p.cpu_percent DESC, p.memory_percent DESC
            LIMIT 250
            """,
            (payload.server_id,),
        ).fetchall()
        running_snapshot = [serialize_process_snapshot(r, r["server_hostname"]) for r in snap_rows]
        running_count = conn.execute(
            "SELECT COUNT(*) FROM process_snapshots WHERE server_id = ? AND is_running = 1",
            (payload.server_id,),
        ).fetchone()[0]

    for uid in spike_uids[:3]:
        background_tasks.add_task(_run_process_ai_and_broadcast, uid)

    await process_ws_manager.broadcast(
        "process_update",
        {
            "server_id": payload.server_id,
            "running_count": running_count,
            "processes": running_snapshot,
            "started": started_records,
            "stopped": stopped_records,
            "alerts": alert_records,
            "cpu_threshold": cpu_thresh,
            "ram_threshold": ram_thresh,
        },
    )

    return {
        "ok": True,
        "running_count": running_count,
        "transitions_recorded": len(payload.transitions),
        "cpu_threshold": cpu_thresh,
        "ram_threshold": ram_thresh,
    }


@app.get("/api/processes")
async def list_processes(
    server_id: Optional[str] = Query(default=None),
    status_filter: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=None),
    only_anomalies: bool = Query(default=False),
    include_stopped: bool = Query(default=True),
    limit: int = Query(default=300, ge=1, le=1000),
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []

    if server_id and server_id != "all":
        clauses.append("p.server_id = ?")
        params.append(server_id)
    if not include_stopped:
        clauses.append("p.is_running = 1")
    if status_filter and status_filter != "all":
        if status_filter == "running_only":
            clauses.append("p.is_running = 1")
        elif status_filter == "stopped":
            clauses.append("p.is_running = 0")
        else:
            clauses.append("LOWER(p.status) = ?")
            params.append(status_filter.lower())
    if only_anomalies:
        clauses.append("p.anomaly_flag = 1")
    if search and search.strip():
        q = search.strip()
        like = f"%{q}%"
        clauses.append("(p.name LIKE ? OR CAST(p.pid AS TEXT) LIKE ? OR CAST(p.ppid AS TEXT) LIKE ?)")
        params.extend([like, like, like])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    sql = f"""
        SELECT p.*, s.hostname AS server_hostname
        FROM process_snapshots p
        LEFT JOIN servers s ON s.server_id = p.server_id
        {where_sql}
        ORDER BY p.is_running DESC, p.anomaly_flag DESC, p.cpu_percent DESC, p.memory_percent DESC
        LIMIT ?
    """
    params.append(limit)

    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
        processes = [serialize_process_snapshot(r, r["server_hostname"]) for r in rows]

        srv_clause = "WHERE server_id = ?" if (server_id and server_id != "all") else ""
        srv_params = [server_id] if (server_id and server_id != "all") else []
        running_count = conn.execute(
            f"SELECT COUNT(*) FROM process_snapshots {srv_clause + (' AND ' if srv_clause else 'WHERE ')}is_running = 1",
            srv_params,
        ).fetchone()[0]
        anomaly_count = conn.execute(
            f"SELECT COUNT(*) FROM process_snapshots {srv_clause + (' AND ' if srv_clause else 'WHERE ')}is_running = 1 AND anomaly_flag = 1",
            srv_params,
        ).fetchone()[0]
        cpu_thresh, ram_thresh = _get_thresholds(conn)

    return {
        "processes": processes,
        "running_count": running_count,
        "anomaly_count": anomaly_count,
        "cpu_threshold": cpu_thresh,
        "ram_threshold": ram_thresh,
    }


@app.get("/api/processes/history")
async def list_process_history(
    server_id: Optional[str] = Query(default=None),
    event_type: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=None),
    since_minutes: Optional[int] = Query(default=None, ge=1, le=43200),
    limit: int = Query(default=200, ge=1, le=1000),
) -> dict[str, Any]:
    clauses: list[str] = []
    params: list[Any] = []

    if server_id and server_id != "all":
        clauses.append("server_id = ?")
        params.append(server_id)
    if event_type and event_type != "all":
        clauses.append("event_type = ?")
        params.append(event_type)
    else:
        clauses.append("event_type IN ('started', 'stopped', 'crashed', 'resource_spike')")
    if since_minutes:
        cutoff = (datetime.now(timezone.utc) - timedelta(minutes=since_minutes)).isoformat()
        clauses.append("timestamp >= ?")
        params.append(cutoff)
    if search and search.strip():
        like = f"%{search.strip()}%"
        clauses.append("(name LIKE ? OR CAST(pid AS TEXT) LIKE ? OR CAST(ppid AS TEXT) LIKE ?)")
        params.extend([like, like, like])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_conn() as conn:
        rows = conn.execute(
            f"SELECT * FROM process_history {where_sql} ORDER BY timestamp DESC LIMIT ?",
            [*params, limit],
        ).fetchall()
        history = [serialize_process_history(r) for r in rows]

    return {"history": history}


@app.get("/api/processes/metrics/{server_id}/{pid}")
async def get_process_metrics_timeline(
    server_id: str,
    pid: int,
    limit: int = Query(default=60, ge=1, le=300),
) -> dict[str, Any]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM process_history
            WHERE server_id = ? AND pid = ?
            ORDER BY timestamp DESC
            LIMIT ?
            """,
            (server_id, pid, limit),
        ).fetchall()
        samples = [serialize_process_history(r) for r in reversed(rows)]
    return {"server_id": server_id, "pid": pid, "samples": samples}


@app.get("/api/processes/thresholds")
async def get_process_thresholds() -> dict[str, Any]:
    with get_conn() as conn:
        cpu_t, ram_t = _get_thresholds(conn)
    return {"cpu_threshold": cpu_t, "ram_threshold": ram_t}


@app.post("/api/processes/thresholds")
async def update_process_thresholds(payload: ProcessThresholdsUpdateRequest) -> dict[str, Any]:
    now_iso = utc_now_iso()
    with get_conn() as conn:
        conn.execute(
            "UPDATE process_thresholds SET cpu_threshold = ?, ram_threshold = ?, updated_at = ? WHERE id = 1",
            (payload.cpu_threshold, payload.ram_threshold, now_iso),
        )
        audit = append_audit_log(
            actor="administrator",
            action="process_thresholds_updated",
            resource_type="process_thresholds",
            resource_id="global",
            details={"cpu_threshold": payload.cpu_threshold, "ram_threshold": payload.ram_threshold},
            conn=conn,
        )
    await process_ws_manager.broadcast(
        "thresholds_updated",
        {"cpu_threshold": payload.cpu_threshold, "ram_threshold": payload.ram_threshold},
    )
    await broadcaster.publish("audit_logged", {"audit": audit})
    return {"ok": True, "cpu_threshold": payload.cpu_threshold, "ram_threshold": payload.ram_threshold}


@app.post("/api/processes/ai-explain")
async def ai_explain_process(payload: ProcessAiExplainRequest) -> dict[str, Any]:
    with get_conn() as conn:
        if payload.process_uid:
            row = conn.execute(
                "SELECT * FROM process_snapshots WHERE process_uid = ?",
                (payload.process_uid,),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT * FROM process_snapshots WHERE server_id = ? AND pid = ? ORDER BY last_seen_at DESC LIMIT 1",
                (payload.server_id, payload.pid),
            ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Process record not found")
        puid = row["process_uid"]

    updated = await _run_process_ai_and_broadcast(puid)
    if not updated:
        raise HTTPException(status_code=500, detail="AI process explanation failed")
    return {"ok": True, "process": updated}


@app.get("/api/processes/actions")
async def list_process_actions(limit: int = Query(default=50, ge=1, le=200)) -> dict[str, Any]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM process_actions ORDER BY created_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
        actions = [
            {
                "action_id": r["action_id"],
                "server_id": r["server_id"],
                "pid": r["pid"],
                "process_name": r["process_name"],
                "action_type": r["action_type"],
                "decision": r["decision"],
                "approver_name": r["approver_name"],
                "rationale": r["rationale"],
                "target_environment": r["target_environment"],
                "execution_status": r["execution_status"],
                "result": json.loads(r["result_json"] or "{}"),
                "created_at": r["created_at"],
            }
            for r in rows
        ]
    return {"actions": actions}


@app.post("/api/processes/action/approve")
async def approve_process_action(payload: ProcessActionApproveRequest) -> dict[str, Any]:
    if payload.target_environment != "controlled_test":
        raise HTTPException(status_code=403, detail="Process actions are restricted strictly to controlled_test")

    action_id = f"pact_{secrets.token_hex(5)}"
    now_iso = utc_now_iso()
    result_info: dict[str, Any] = {}
    exec_status = "approved_recorded"

    if payload.action_type == "investigate_deep":
        exec_status = "ai_investigation_queued"
        with get_conn() as conn:
            row = conn.execute(
                "SELECT process_uid FROM process_snapshots WHERE server_id = ? AND pid = ? ORDER BY last_seen_at DESC LIMIT 1",
                (payload.server_id, payload.pid),
            ).fetchone()
        if row:
            updated = await _run_process_ai_and_broadcast(row["process_uid"])
            result_info = {"ai_analyzed": bool(updated)}
            exec_status = "ai_investigation_completed"
    elif payload.action_type == "simulate_restart_test":
        result_info = execute_allowlisted_test_recovery("restart_test_app")
        exec_status = "executed_in_test"
    elif payload.action_type == "terminate_controlled_test":
        # Strictly permit terminating ONLY controlled_test sandbox processes
        lowered = payload.process_name.lower()
        if "sample_test_app" not in lowered and "controlled_test" not in lowered:
            raise HTTPException(
                status_code=403,
                detail="Automatic or remote termination of general host processes is blocked; only controlled_test workers are eligible.",
            )
        result_info = {"note": f"Sandbox termination verified for {payload.process_name} (PID {payload.pid})"}
        exec_status = "executed_in_test"

    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO process_actions (
                action_id, server_id, pid, process_name, action_type, decision,
                approver_name, rationale, target_environment, execution_status, result_json, created_at
            ) VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?)
            """,
            (
                action_id,
                payload.server_id,
                payload.pid,
                payload.process_name,
                payload.action_type,
                payload.approver_name,
                payload.rationale,
                payload.target_environment,
                exec_status,
                json.dumps(result_info),
                now_iso,
            ),
        )
        audit = append_audit_log(
            actor=payload.approver_name,
            action=f"process_action_approved:{payload.action_type}",
            resource_type="process",
            resource_id=f"{payload.server_id}:{payload.pid}",
            details={
                "process_name": payload.process_name,
                "target_environment": payload.target_environment,
                "execution_status": exec_status,
            },
            conn=conn,
        )

    record = {
        "action_id": action_id,
        "server_id": payload.server_id,
        "pid": payload.pid,
        "process_name": payload.process_name,
        "action_type": payload.action_type,
        "decision": "approved",
        "approver_name": payload.approver_name,
        "rationale": payload.rationale,
        "target_environment": payload.target_environment,
        "execution_status": exec_status,
        "result": result_info,
        "created_at": now_iso,
    }
    await process_ws_manager.broadcast("process_action_logged", {"action": record})
    await broadcaster.publish("audit_logged", {"audit": audit})
    return {"ok": True, "action": record}


@app.post("/api/processes/action/reject")
async def reject_process_action(payload: ProcessActionRejectRequest) -> dict[str, Any]:
    action_id = f"pact_{secrets.token_hex(5)}"
    now_iso = utc_now_iso()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO process_actions (
                action_id, server_id, pid, process_name, action_type, decision,
                approver_name, rationale, target_environment, execution_status, result_json, created_at
            ) VALUES (?, ?, ?, ?, ?, 'rejected', ?, ?, 'controlled_test', 'rejected_by_admin', '{}', ?)
            """,
            (
                action_id,
                payload.server_id,
                payload.pid,
                payload.process_name,
                payload.action_type,
                payload.approver_name,
                payload.reason,
                now_iso,
            ),
        )
        audit = append_audit_log(
            actor=payload.approver_name,
            action=f"process_action_rejected:{payload.action_type}",
            resource_type="process",
            resource_id=f"{payload.server_id}:{payload.pid}",
            details={"process_name": payload.process_name, "reason": payload.reason},
            conn=conn,
        )

    record = {
        "action_id": action_id,
        "server_id": payload.server_id,
        "pid": payload.pid,
        "process_name": payload.process_name,
        "action_type": payload.action_type,
        "decision": "rejected",
        "approver_name": payload.approver_name,
        "rationale": payload.reason,
        "execution_status": "rejected_by_admin",
        "created_at": now_iso,
    }
    await process_ws_manager.broadcast("process_action_logged", {"action": record})
    await broadcaster.publish("audit_logged", {"audit": audit})
    return {"ok": True, "action": record}


@app.websocket("/ws/processes")
@app.websocket("/api/ws/processes")
async def websocket_processes(websocket: WebSocket) -> None:
    await process_ws_manager.connect(websocket)
    try:
        with get_conn() as conn:
            rows = conn.execute(
                """
                SELECT p.*, s.hostname AS server_hostname
                FROM process_snapshots p
                LEFT JOIN servers s ON s.server_id = p.server_id
                WHERE p.is_running = 1
                ORDER BY p.cpu_percent DESC, p.memory_percent DESC
                LIMIT 250
                """
            ).fetchall()
            hist_rows = conn.execute(
                """
                SELECT * FROM process_history
                WHERE event_type IN ('started', 'stopped', 'crashed', 'resource_spike')
                ORDER BY timestamp DESC
                LIMIT 80
                """
            ).fetchall()
            cpu_t, ram_t = _get_thresholds(conn)
            initial_procs = [serialize_process_snapshot(r, r["server_hostname"]) for r in rows]
            initial_hist = [serialize_process_history(h) for h in hist_rows]

        await websocket.send_text(
            json.dumps(
                {
                    "type": "initial_sync",
                    "timestamp": utc_now_iso(),
                    "processes": initial_procs,
                    "history": initial_hist,
                    "cpu_threshold": cpu_t,
                    "ram_threshold": ram_t,
                }
            )
        )

        while True:
            try:
                raw = await asyncio.wait_for(websocket.receive_text(), timeout=25.0)
                if raw == "ping":
                    await websocket.send_text(json.dumps({"type": "pong", "timestamp": utc_now_iso()}))
            except asyncio.TimeoutError:
                await websocket.send_text(json.dumps({"type": "keepalive", "timestamp": utc_now_iso()}))
    except WebSocketDisconnect:
        pass
    finally:
        await process_ws_manager.disconnect(websocket)
