from __future__ import annotations

import json
import os
import platform
import secrets
import signal
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

import psutil

from backend.database import DATA_DIR, append_audit_log, serialize_incident, utc_now_iso

TEST_ENV_DIR = DATA_DIR / "test_env"
TEST_ENV_DIR.mkdir(parents=True, exist_ok=True)
TEST_APP_STATE_FILE = TEST_ENV_DIR / "managed_test_app.json"
TEST_APP_CONFIG_FILE = TEST_ENV_DIR / "test_app.conf"
TEST_APP_CACHE_DIR = TEST_ENV_DIR / "temp_cache"
TEST_APP_CACHE_DIR.mkdir(parents=True, exist_ok=True)

if not TEST_APP_CONFIG_FILE.exists():
    TEST_APP_CONFIG_FILE.write_text(
        "# Controlled Test Environment Configuration\nworkers=2\nmax_memory_mb=256\nmode=sandbox\n",
        encoding="utf-8",
    )

RECOVERY_STRATEGIES: dict[str, dict[str, Any]] = {
    "restart_test_app": {
        "strategy_id": "restart_test_app",
        "name": "Restart Controlled Test Application",
        "description": "Gracefully restarts the sandboxed sample test worker inside backend/data/test_env.",
        "risk_level": "LOW",
        "estimated_rto_seconds": 8,
        "cpu_delta_pct": -18.0,
        "ram_delta_pct": -22.0,
        "latency_factor": 0.45,
        "expected_benefits": [
            "Clears leaked memory buffers or wedged worker loops in test process",
            "Restores nominal HTTP/worker responsiveness inside sandbox",
        ],
        "risks": [
            "Brief 3-8 second interruption for active test-environment connections",
            "Does not fix underlying configuration regressions if config file is invalid",
        ],
    },
    "scale_test_workers": {
        "strategy_id": "scale_test_workers",
        "name": "Scale Controlled Test Worker Pool (+2 Workers)",
        "description": "Updates sandbox config workers count (+2) within controlled test limits.",
        "risk_level": "LOW",
        "estimated_rto_seconds": 12,
        "cpu_delta_pct": -28.0,
        "ram_delta_pct": 8.0,
        "latency_factor": 0.55,
        "expected_benefits": [
            "Reduces per-worker CPU queue saturation by ~28% (estimated)",
            "Improves request throughput headroom in test environment",
        ],
        "risks": [
            "Increases test-process memory consumption by ~8% (estimated)",
            "Ineffective for hard crashes or severed network routes",
        ],
    },
    "rollback_test_config": {
        "strategy_id": "rollback_test_config",
        "name": "Roll Back Test Config to Verified Baseline",
        "description": "Restores backend/data/test_env/test_app.conf to known-good baseline values.",
        "risk_level": "MEDIUM",
        "estimated_rto_seconds": 10,
        "cpu_delta_pct": -15.0,
        "ram_delta_pct": -14.0,
        "latency_factor": 0.5,
        "expected_benefits": [
            "Reverts unverified configuration drift inside controlled test directory",
            "Restores deterministic baseline worker limits",
        ],
        "risks": [
            "Discards recent manual test configuration tweaks in test_app.conf",
        ],
    },
    "isolate_test_route": {
        "strategy_id": "isolate_test_route",
        "name": "Isolate Degraded Test Route (Circuit Break)",
        "description": "Marks degraded test route isolated in sandbox state to stop cascading retries.",
        "risk_level": "HIGH",
        "estimated_rto_seconds": 6,
        "cpu_delta_pct": -20.0,
        "ram_delta_pct": -10.0,
        "latency_factor": 0.4,
        "expected_benefits": [
            "Prevents upstream retry storms and database connection exhaustion",
            "Protects healthy sibling services during fault isolation",
        ],
        "risks": [
            "Temporarily pauses traffic to the isolated test route until re-enabled",
        ],
    },
    "clear_test_temp_cache": {
        "strategy_id": "clear_test_temp_cache",
        "name": "Purge Controlled Test Temp Cache",
        "description": "Safely removes temporary *.tmp files inside backend/data/test_env/temp_cache only.",
        "risk_level": "LOW",
        "estimated_rto_seconds": 5,
        "cpu_delta_pct": -4.0,
        "ram_delta_pct": -6.0,
        "latency_factor": 0.8,
        "expected_benefits": [
            "Reclaims temporary scratch disk space strictly inside sandboxed cache folder",
            "Reduces I/O wait pressure on test directory",
        ],
        "risks": [
            "Cold test cache may increase initial cache-miss latency briefly",
        ],
    },
}


def run_digital_twin_simulation(
    conn,
    server: dict[str, Any],
    strategy_id: str,
    incident_id: Optional[str] = None,
    event_id: Optional[str] = None,
) -> dict[str, Any]:
    strategy = RECOVERY_STRATEGIES[strategy_id]
    latest = server.get("latest_metrics") or {}
    before_cpu = float(latest.get("cpu_percent", 42.0))
    before_ram = float(latest.get("ram_percent", 55.0))
    before_disk = float(latest.get("disk_percent", 38.0))
    before_conns = int(latest.get("net_connections", 18))

    after_cpu = round(max(4.0, min(99.0, before_cpu + strategy["cpu_delta_pct"])), 1)
    after_ram = round(max(8.0, min(98.0, before_ram + strategy["ram_delta_pct"])), 1)
    after_disk = round(max(5.0, before_disk - (6.0 if strategy_id == "clear_test_temp_cache" else 0.5)), 1)
    est_error_before = 14.5 if (before_cpu > 80 or before_ram > 85 or server.get("status") != "online") else 0.4
    est_error_after = round(max(0.1, est_error_before * 0.12), 2)

    before_metrics = {
        "cpu_percent": round(before_cpu, 1),
        "ram_percent": round(before_ram, 1),
        "disk_percent": round(before_disk, 1),
        "net_connections": before_conns,
        "estimated_error_risk_pct": est_error_before,
        "host_status": server.get("status", "online"),
    }
    after_metrics = {
        "cpu_percent": after_cpu,
        "ram_percent": after_ram,
        "disk_percent": after_disk,
        "net_connections": max(4, int(before_conns * (0.7 if strategy_id == "isolate_test_route" else 0.9))),
        "estimated_error_risk_pct": est_error_after,
        "host_status": "online (projected)",
    }

    dependencies = [
        {"component": "Monitoring Agent", "dependency": "FastAPI Ingestion", "estimated_effect": "No downtime; buffered telemetry continues"},
        {"component": "Controlled Test App", "dependency": "Local Sandbox Worker", "estimated_effect": f"{strategy['name']} simulated ({strategy['estimated_rto_seconds']}s projected RTO)"},
        {"component": "SQLite Event Store", "dependency": "Local Disk I/O", "estimated_effect": "Nominal; no destructive schema mutation"},
    ]

    sim_id = f"sim_{secrets.token_hex(5)}"
    created_at = utc_now_iso()
    disclaimer = (
        "ESTIMATED DIGITAL TWIN SIMULATION ONLY — NOT PRODUCTION RECOVERY. "
        "Values are virtual projections derived from latest observed host metrics."
    )

    conn.execute(
        """
        INSERT INTO simulations (
            simulation_id, server_id, incident_id, event_id, strategy_id, strategy_name,
            is_simulated, created_at, before_metrics_json, after_metrics_json,
            dependency_impact_json, risk_level, estimated_rto_seconds,
            expected_benefits_json, risks_json, disclaimer
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            sim_id,
            server["server_id"],
            incident_id,
            event_id,
            strategy_id,
            strategy["name"],
            created_at,
            json.dumps(before_metrics),
            json.dumps(after_metrics),
            json.dumps(dependencies),
            strategy["risk_level"],
            strategy["estimated_rto_seconds"],
            json.dumps(strategy["expected_benefits"]),
            json.dumps(strategy["risks"]),
            disclaimer,
        ),
    )

    append_audit_log(
        actor="digital_twin_engine",
        action="simulation_executed",
        resource_type="simulation",
        resource_id=sim_id,
        details={"server_id": server["server_id"], "strategy_id": strategy_id, "is_simulated": True},
        conn=conn,
    )

    return {
        "simulation_id": sim_id,
        "server_id": server["server_id"],
        "incident_id": incident_id,
        "event_id": event_id,
        "strategy_id": strategy_id,
        "strategy_name": strategy["name"],
        "is_simulated": True,
        "is_estimated": True,
        "disclaimer": disclaimer,
        "created_at": created_at,
        "risk_level": strategy["risk_level"],
        "estimated_rto_seconds": strategy["estimated_rto_seconds"],
        "before_metrics": before_metrics,
        "after_metrics": after_metrics,
        "dependency_impact": dependencies,
        "expected_benefits": strategy["expected_benefits"],
        "risks": strategy["risks"],
    }


def _read_test_app_state() -> dict[str, Any]:
    if TEST_APP_STATE_FILE.exists():
        try:
            return json.loads(TEST_APP_STATE_FILE.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"running": False, "pid": None, "workers": 2, "isolated_route": False}


def _write_test_app_state(state: dict[str, Any]) -> None:
    TEST_APP_STATE_FILE.write_text(json.dumps(state, indent=2), encoding="utf-8")


def execute_allowlisted_test_recovery(strategy_id: str) -> dict[str, Any]:
    if strategy_id not in RECOVERY_STRATEGIES:
        raise ValueError(f"Strategy '{strategy_id}' is not in the allowlist.")

    state = _read_test_app_state()
    actions_taken: list[str] = []

    if strategy_id == "restart_test_app":
        old_pid = state.get("pid")
        if isinstance(old_pid, int) and old_pid > 0:
            try:
                proc_handle = psutil.Process(old_pid)
                cmdline_joined = " ".join(proc_handle.cmdline()).lower()
                if "sample_test_app" in cmdline_joined:
                    proc_handle.terminate()
                    actions_taken.append(f"Sent graceful terminate to controlled test process PID {old_pid}")
                else:
                    actions_taken.append(f"Skipped terminating PID {old_pid} (not sample_test_app sandbox worker)")
            except (psutil.NoSuchProcess, psutil.AccessDenied, OSError):
                actions_taken.append(f"Previous test PID {old_pid} already exited")
        sample_script = Path(__file__).resolve().parent.parent / "agent" / "sample_test_app.py"
        if sample_script.exists():
            popen_kwargs: dict[str, Any] = {
                "cwd": str(TEST_ENV_DIR),
                "stdout": subprocess.DEVNULL,
                "stderr": subprocess.DEVNULL,
            }
            if platform.system() == "Windows" and hasattr(subprocess, "CREATE_NO_WINDOW"):
                popen_kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
            proc = subprocess.Popen(
                [sys.executable, str(sample_script), "--duration", "45"],
                **popen_kwargs,
            )
            state["running"] = True
            state["pid"] = proc.pid
            actions_taken.append(f"Started controlled test app PID {proc.pid} in sandbox")
        else:
            state["running"] = True
            actions_taken.append("Updated controlled test state to restarted=true")

    elif strategy_id == "scale_test_workers":
        current = int(state.get("workers", 2))
        new_workers = min(8, current + 2)
        state["workers"] = new_workers
        TEST_APP_CONFIG_FILE.write_text(
            f"# Controlled Test Environment Configuration\nworkers={new_workers}\nmax_memory_mb=512\nmode=sandbox\n",
            encoding="utf-8",
        )
        actions_taken.append(f"Updated test_app.conf workers from {current} to {new_workers}")

    elif strategy_id == "rollback_test_config":
        state["workers"] = 2
        state["isolated_route"] = False
        TEST_APP_CONFIG_FILE.write_text(
            "# Controlled Test Environment Configuration\nworkers=2\nmax_memory_mb=256\nmode=sandbox\n",
            encoding="utf-8",
        )
        actions_taken.append("Restored test_app.conf to verified baseline (workers=2, max_memory_mb=256)")

    elif strategy_id == "isolate_test_route":
        state["isolated_route"] = True
        actions_taken.append("Activated circuit isolation flag in controlled test environment")

    elif strategy_id == "clear_test_temp_cache":
        removed = 0
        for item in TEST_APP_CACHE_DIR.glob("*.tmp"):
            if item.is_file() and item.resolve().parent == TEST_APP_CACHE_DIR.resolve():
                item.unlink()
                removed += 1
        actions_taken.append(f"Removed {removed} temporary *.tmp file(s) inside test_env/temp_cache")

    state["last_recovery_strategy"] = strategy_id
    state["last_recovery_at"] = utc_now_iso()
    _write_test_app_state(state)

    return {
        "environment": "controlled_test",
        "sandbox_dir": str(TEST_ENV_DIR),
        "actions_taken": actions_taken,
        "test_app_state": state,
    }


def verify_allowlisted_test_recovery(
    strategy_id: str,
    latest_metrics: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Post-recovery verification strictly anchored to observable controlled_test artifacts."""
    state = _read_test_app_state()
    checks: list[dict[str, Any]] = []

    if strategy_id == "restart_test_app":
        pid = state.get("pid")
        pid_alive = bool(isinstance(pid, int) and pid > 0 and psutil.pid_exists(pid))
        checks.append({
            "check": "controlled_test_process_running",
            "passed": bool(state.get("running")) and pid_alive,
            "detail": f"PID {pid} alive={pid_alive}" if pid else "state.running=True verified",
        })
    elif strategy_id == "scale_test_workers":
        cfg_text = TEST_APP_CONFIG_FILE.read_text(encoding="utf-8") if TEST_APP_CONFIG_FILE.exists() else ""
        workers = int(state.get("workers", 2))
        checks.append({
            "check": "test_app_conf_workers_scaled",
            "passed": f"workers={workers}" in cfg_text and workers > 2,
            "detail": f"test_app.conf workers={workers}",
        })
    elif strategy_id == "rollback_test_config":
        cfg_text = TEST_APP_CONFIG_FILE.read_text(encoding="utf-8") if TEST_APP_CONFIG_FILE.exists() else ""
        checks.append({
            "check": "test_app_conf_baseline_restored",
            "passed": "workers=2" in cfg_text and "max_memory_mb=256" in cfg_text,
            "detail": "Baseline workers=2 and max_memory_mb=256 present in test_app.conf",
        })
    elif strategy_id == "isolate_test_route":
        checks.append({
            "check": "sandbox_route_isolated",
            "passed": bool(state.get("isolated_route")),
            "detail": f"isolated_route={state.get('isolated_route')}",
        })
    elif strategy_id == "clear_test_temp_cache":
        remaining = list(TEST_APP_CACHE_DIR.glob("*.tmp"))
        checks.append({
            "check": "temp_cache_empty",
            "passed": len(remaining) == 0,
            "detail": f"{len(remaining)} *.tmp file(s) remaining in {TEST_APP_CACHE_DIR}",
        })

    if latest_metrics:
        checks.append({
            "check": "latest_host_metrics_observed",
            "passed": True,
            "detail": (
                f"Observed CPU {latest_metrics.get('cpu_percent', '--')}%, "
                f"RAM {latest_metrics.get('ram_percent', '--')}%, Disk {latest_metrics.get('disk_percent', '--')}%"
            ),
        })

    passed = all(c["passed"] for c in checks) if checks else False
    return {
        "strategy_id": strategy_id,
        "passed": passed,
        "verified_at": utc_now_iso(),
        "checks": checks,
    }


LOW_RISK_AUTONOMOUS_STRATEGIES = {
    "clear_test_temp_cache",
    "restart_test_app",
    "scale_test_workers",
}


def evaluate_and_run_safe_self_healing(
    conn,
    server: dict[str, Any],
    event: dict[str, Any],
    policy: dict[str, Any],
    ai_analysis: Optional[dict[str, Any]] = None,
    override_strategy_id: Optional[str] = None,
) -> dict[str, Any]:
    """
    Phase 6: Safe Autonomous Self-Healing Engine.
    - Never runs unless admin policy auto_heal_low_risk is explicitly True.
    - Restricted strictly to controlled_test environment and LOW-risk reversible allowlisted strategies.
    - Always runs Digital Twin simulation FIRST ("Test First. Fix Second.").
    - Verifies recovery outcome afterwards and logs complete audit trail.
    """
    if not policy.get("auto_heal_low_risk"):
        return {
            "triggered": False,
            "requires_human_approval": True,
            "reason": "Autonomous low-risk self-healing is disabled by administrator policy.",
        }

    if server.get("environment") != "controlled_test":
        return {
            "triggered": False,
            "requires_human_approval": True,
            "reason": f"Autonomous execution blocked outside controlled_test (env={server.get('environment')}).",
        }

    strategy_id = override_strategy_id or (ai_analysis or {}).get("recommended_strategy_id")
    category = event.get("category", "")
    component = str(event.get("component") or "").lower()

    if not strategy_id:
        if category == "disk":
            strategy_id = "clear_test_temp_cache"
        elif category == "app_crash" and "sample_test_app" in component:
            strategy_id = "restart_test_app"
        elif category in ("cpu", "ram") and "sample_test_app" in component:
            strategy_id = "scale_test_workers"

    if not strategy_id or strategy_id not in RECOVERY_STRATEGIES:
        return {
            "triggered": False,
            "requires_human_approval": True,
            "reason": "No allowlisted safe self-healing strategy matched this event.",
        }

    strategy = RECOVERY_STRATEGIES[strategy_id]
    if strategy["risk_level"] != "LOW" or strategy_id not in LOW_RISK_AUTONOMOUS_STRATEGIES:
        return {
            "triggered": False,
            "requires_human_approval": True,
            "reason": f"Strategy '{strategy_id}' (risk={strategy['risk_level']}) requires explicit administrator approval.",
        }

    if ai_analysis:
        if ai_analysis.get("insufficient_evidence") and not override_strategy_id:
            return {
                "triggered": False,
                "requires_human_approval": True,
                "reason": "Insufficient evidence in AI analysis — pausing for administrator review.",
            }
        confidence = int(ai_analysis.get("confidence_percent", 0))
        if confidence < 75 and not override_strategy_id:
            return {
                "triggered": False,
                "requires_human_approval": True,
                "reason": f"AI confidence {confidence}% < 75% autonomous safety threshold.",
            }

    # Prevent rapid autonomous loops on the same strategy
    cutoff = (datetime.now(timezone.utc) - timedelta(seconds=60)).isoformat()
    recent = conn.execute(
        """
        SELECT recovery_id FROM recoveries
        WHERE server_id = ? AND strategy_id = ? AND decision = 'auto_healed' AND created_at >= ?
        LIMIT 1
        """,
        (server["server_id"], strategy_id, cutoff),
    ).fetchone()
    if recent:
        return {
            "triggered": False,
            "requires_human_approval": False,
            "reason": f"Autonomous cooldown active for '{strategy_id}' (already executed within 60s).",
        }

    sim = run_digital_twin_simulation(
        conn=conn,
        server=server,
        strategy_id=strategy_id,
        incident_id=event.get("incident_id"),
        event_id=event.get("event_id"),
    )
    exec_output = execute_allowlisted_test_recovery(strategy_id)
    verification = verify_allowlisted_test_recovery(strategy_id, server.get("latest_metrics"))
    exec_output["verification"] = verification
    exec_output["autonomous_policy"] = {
        "policy_mode": "auto_heal_low_risk",
        "simulation_id": sim["simulation_id"],
        "risk_level": strategy["risk_level"],
    }

    recovery_id = f"rec_{secrets.token_hex(5)}"
    now_iso = utc_now_iso()
    exec_status = "verified_in_test" if verification["passed"] else "executed_in_test"
    rationale = (
        f"Autonomous policy verified LOW-risk strategy '{strategy_id}' via Digital Twin {sim['simulation_id']} "
        f"prior to execution in controlled_test."
    )

    conn.execute(
        """
        INSERT INTO recoveries (
            recovery_id, server_id, incident_id, event_id, simulation_id,
            strategy_id, strategy_name, decision, approver_name, rationale,
            target_environment, execution_status, execution_output_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'auto_healed', 'sentinel-autonomous-policy', ?, 'controlled_test', ?, ?, ?)
        """,
        (
            recovery_id,
            server["server_id"],
            event.get("incident_id"),
            event.get("event_id"),
            sim["simulation_id"],
            strategy_id,
            strategy["name"],
            rationale,
            exec_status,
            json.dumps(exec_output),
            now_iso,
        ),
    )

    inc_updated = None
    if event.get("incident_id"):
        inc_row = conn.execute("SELECT * FROM incidents WHERE incident_id = ?", (event["incident_id"],)).fetchone()
        if inc_row:
            timeline = json.loads(inc_row["timeline_json"] or "[]")
            timeline.append(
                {
                    "timestamp": now_iso,
                    "event_id": event.get("event_id"),
                    "category": "self_healing",
                    "severity": "INFO",
                    "component": "autonomous_policy",
                    "text": (
                        f"Autonomous self-healing tested ({sim['simulation_id']}) & executed '{strategy['name']}' "
                        f"[verified={verification['passed']}]"
                    ),
                    "evidence_type": "confirmed_fact",
                }
            )
            new_status = "resolved" if verification["passed"] else inc_row["status"]
            conn.execute(
                "UPDATE incidents SET status = ?, updated_at = ?, timeline_json = ? WHERE incident_id = ?",
                (new_status, now_iso, json.dumps(timeline), event["incident_id"]),
            )
            updated_row = conn.execute("SELECT * FROM incidents WHERE incident_id = ?", (event["incident_id"],)).fetchone()
            if updated_row:
                inc_updated = serialize_incident(updated_row)

    audit = append_audit_log(
        actor="sentinel-autonomous-policy",
        action="autonomous_self_healing_verified" if verification["passed"] else "autonomous_self_healing_executed",
        resource_type="recovery",
        resource_id=recovery_id,
        details={
            "server_id": server["server_id"],
            "event_id": event.get("event_id"),
            "incident_id": event.get("incident_id"),
            "simulation_id": sim["simulation_id"],
            "strategy_id": strategy_id,
            "verification_passed": verification["passed"],
            "actions_taken": exec_output.get("actions_taken", []),
        },
        conn=conn,
    )

    recovery_record = {
        "recovery_id": recovery_id,
        "server_id": server["server_id"],
        "incident_id": event.get("incident_id"),
        "event_id": event.get("event_id"),
        "simulation_id": sim["simulation_id"],
        "strategy_id": strategy_id,
        "strategy_name": strategy["name"],
        "decision": "auto_healed",
        "approver_name": "sentinel-autonomous-policy",
        "rationale": rationale,
        "target_environment": "controlled_test",
        "execution_status": exec_status,
        "execution_output": exec_output,
        "created_at": now_iso,
    }

    return {
        "triggered": True,
        "simulation": sim,
        "recovery": recovery_record,
        "verification": verification,
        "incident": inc_updated,
        "audit": audit,
    }

