from __future__ import annotations

import argparse
import json
import os
import platform
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import uvicorn
from websockets.sync.client import connect as ws_connect

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

# Isolate database cleanly before importing backend modules
_TMP_DIR = tempfile.TemporaryDirectory(prefix="sentinel_test_")
os.environ["SENTINEL_DB_PATH"] = str(Path(_TMP_DIR.name) / "test_sentinel.db")
os.environ["SENTINEL_AGENT_REGISTER_KEY"] = "test-register-key-998877"
os.environ["GEMINI_API_KEY"] = ""  # Exercise deterministic evidence-grounded path cleanly in unit tests

from fastapi.testclient import TestClient  # noqa: E402

from agent.sentinel_agent import SentinelAgent, redact_metadata_line  # noqa: E402
from backend.database import get_conn, init_db  # noqa: E402
from backend.main import app  # noqa: E402
from backend.twin_recovery import TEST_APP_CACHE_DIR  # noqa: E402


class SentinelTwinIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        init_db()
        cls.client = TestClient(app)
        cls.client.__enter__()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.client.__exit__(None, None, None)
        _TMP_DIR.cleanup()

    def _register_test_server(self, hostname: str = "win11-test-host") -> tuple[str, str]:
        resp = self.client.post(
            "/api/agent/register",
            json={
                "hostname": hostname,
                "os_name": "Windows",
                "os_version": "11",
                "agent_version": "1.0.0",
                "environment": "controlled_test",
                "registration_key": "test-register-key-998877",
                "capabilities": [
                    {"name": "system_resources", "supported": True, "active": True, "mechanism": "psutil"}
                ],
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        return data["server_id"], data["agent_token"]

    def test_01_backend_health(self) -> None:
        res = self.client.get("/api/health")
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["status"], "ok")
        self.assertEqual(body["service"], "sentinel-twin-fastapi")

    def test_02_agent_registration_auth_and_rejection(self) -> None:
        bad = self.client.post(
            "/api/agent/register",
            json={
                "hostname": "rogue-host",
                "registration_key": "wrong-key-value",
            },
        )
        self.assertEqual(bad.status_code, 403)

        server_id, token = self._register_test_server("auth-check-host")
        self.assertTrue(server_id.startswith("srv-"))
        self.assertTrue(token.startswith("stagt_"))

        # Unauthenticated heartbeat fails with 401
        unauth = self.client.post(
            "/api/agent/heartbeat",
            json={
                "server_id": server_id,
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "status": "online",
                "metrics": {"cpu_percent": 12.0, "ram_percent": 30.0, "disk_percent": 40.0},
            },
        )
        self.assertEqual(unauth.status_code, 401)

    def test_03_real_psutil_metrics_and_heartbeat_history(self) -> None:
        agent_args = argparse.Namespace(
            server_url="http://127.0.0.1:3000",
            register_key="test-register-key-998877",
            server_id=None,
            hostname="real-psutil-host",
            watch_dir=str(Path(_TMP_DIR.name) / "watch"),
            watch_process="python",
            watch_service="",
            watch_url="",
            db_log="",
            auth_log="",
            system_log="",
            win_eventlog=False,
            state_dir=str(Path(_TMP_DIR.name) / "agent_state"),
            interval=2.0,
            cpu_threshold=85.0,
            ram_threshold=88.0,
            disk_threshold=90.0,
            proc_cpu_threshold=75.0,
            proc_ram_threshold=50.0,
            insecure=False,
            once=True,
        )
        agent = SentinelAgent(agent_args)
        metrics = agent.collect_metrics()
        self.assertGreaterEqual(metrics["cpu_percent"], 0.0)
        self.assertGreater(metrics["ram_total_mb"], 0.0)
        self.assertGreater(metrics["process_count"], 0)

        server_id, token = self._register_test_server("telemetry-host")
        for _ in range(2):
            hb = self.client.post(
                "/api/agent/heartbeat",
                headers={"Authorization": f"Bearer {token}"},
                json={
                    "server_id": server_id,
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                    "status": "online",
                    "metrics": metrics,
                },
            )
            self.assertEqual(hb.status_code, 200)

        hist_res = self.client.get(f"/api/servers/{server_id}/metrics?limit=10")
        self.assertEqual(hist_res.status_code, 200)
        samples = hist_res.json()["samples"]
        self.assertGreaterEqual(len(samples), 2)
        self.assertEqual(samples[-1]["server_id"], server_id)

    def test_04_process_monitoring_search_history_and_websocket(self) -> None:
        server_id, token = self._register_test_server("proc-intel-host")
        now_iso = datetime.now(timezone.utc).isoformat()
        headers = {"Authorization": f"Bearer {token}", "X-Server-ID": server_id}

        # Step A: Initial running processes
        p1 = self.client.post(
            "/api/agent/processes",
            headers=headers,
            json={
                "server_id": server_id,
                "timestamp": now_iso,
                "processes": [
                    {
                        "pid": 4100,
                        "ppid": 100,
                        "name": "python.exe",
                        "cpu_percent": 18.4,
                        "memory_percent": 4.2,
                        "memory_mb": 128.0,
                        "status": "running",
                        "start_time": now_iso,
                    },
                    {
                        "pid": 4200,
                        "ppid": 4100,
                        "name": "sample_test_worker",
                        "cpu_percent": 82.0,
                        "memory_percent": 12.5,
                        "memory_mb": 256.0,
                        "status": "running",
                        "start_time": now_iso,
                    },
                ],
                "transitions": [
                    {
                        "event_type": "started",
                        "pid": 4200,
                        "ppid": 4100,
                        "name": "sample_test_worker",
                        "cpu_percent": 82.0,
                        "memory_percent": 12.5,
                        "memory_mb": 256.0,
                        "status": "running",
                        "start_time": now_iso,
                        "timestamp": now_iso,
                        "reason": "New process started",
                    }
                ],
            },
        )
        self.assertEqual(p1.status_code, 200)
        self.assertEqual(p1.json()["running_count"], 2)

        # Search by name & PID & anomaly flag
        q_name = self.client.get(f"/api/processes?server_id={server_id}&search=sample_test_worker")
        self.assertEqual(q_name.status_code, 200)
        self.assertEqual(len(q_name.json()["processes"]), 1)
        self.assertTrue(q_name.json()["processes"][0]["anomaly_flag"])

        q_pid = self.client.get(f"/api/processes?server_id={server_id}&search=4200")
        self.assertEqual(q_pid.status_code, 200)
        self.assertEqual(q_pid.json()["processes"][0]["ppid"], 4100)

        # AI explanation must not claim arbitrary process is malicious solely from name/CPU
        explain_res = self.client.post(
            "/api/processes/ai-explain",
            json={"server_id": server_id, "pid": 4200},
        )
        self.assertEqual(explain_res.status_code, 200)
        ai_exp = explain_res.json()["process"]["ai_explanation"]
        self.assertNotIn("malicious", ai_exp["summary"].lower())
        self.assertTrue(ai_exp["insufficient_evidence"])

        # General host process termination must be strictly blocked
        blocked_kill = self.client.post(
            "/api/processes/action/approve",
            json={
                "server_id": server_id,
                "pid": 4100,
                "process_name": "explorer.exe",
                "action_type": "terminate_controlled_test",
                "approver_name": "Test Admin",
                "rationale": "Verify arbitrary host kill blocked",
                "target_environment": "controlled_test",
            },
        )
        self.assertEqual(blocked_kill.status_code, 403)

        # WebSocket initial sync
        with self.client.websocket_connect("/api/ws/processes") as ws:
            msg = ws.receive_json()
            self.assertEqual(msg["type"], "initial_sync")
            self.assertGreaterEqual(len(msg["processes"]), 1)
            ws.send_text("ping")
            pong = ws.receive_json()
            self.assertEqual(pong["type"], "pong")

    def test_05_event_redaction_correlation_and_ai_analysis(self) -> None:
        redacted = redact_metadata_line("DB auth failed user=admin password=SuperSecret123! Bearer tok_abc123")
        self.assertNotIn("SuperSecret123!", redacted)
        self.assertNotIn("tok_abc123", redacted)
        self.assertIn("[REDACTED]", redacted)

        server_id, token = self._register_test_server("correlate-host")
        headers = {"Authorization": f"Bearer {token}", "X-Server-ID": server_id}
        ts_now = datetime.now(timezone.utc).isoformat()

        batch_resp = self.client.post(
            "/api/agent/events",
            headers=headers,
            json={
                "events": [
                    {
                        "event_id": "evt_corr_001",
                        "server_id": server_id,
                        "timestamp": ts_now,
                        "category": "cpu",
                        "severity": "HIGH",
                        "title": "High CPU utilization 92%",
                        "description": "CPU spiked on worker host.",
                        "component": "host_cpu",
                        "metadata": {"value_percent": 92.0},
                    },
                    {
                        "event_id": "evt_corr_002",
                        "server_id": server_id,
                        "timestamp": ts_now,
                        "category": "app_crash",
                        "severity": "CRITICAL",
                        "title": "Application crashed: sample_test_app (exit=1)",
                        "description": "Controlled test worker crashed right after CPU spike.",
                        "component": "sample_test_app",
                        "metadata": {"exit_code": 1},
                    },
                ]
            },
        )
        self.assertEqual(batch_resp.status_code, 200)
        self.assertEqual(batch_resp.json()["accepted"], 2)

        # Duplicate batch is safely idempotent
        dup_resp = self.client.post(
            "/api/agent/events",
            headers=headers,
            json={
                "events": [
                    {
                        "event_id": "evt_corr_001",
                        "server_id": server_id,
                        "timestamp": ts_now,
                        "category": "cpu",
                        "severity": "HIGH",
                        "title": "High CPU utilization 92%",
                        "description": "CPU spiked on worker host.",
                        "component": "host_cpu",
                        "metadata": {"value_percent": 92.0},
                    }
                ]
            },
        )
        self.assertEqual(dup_resp.status_code, 200)

        inc_res = self.client.get(f"/api/incidents?server_id={server_id}")
        self.assertEqual(inc_res.status_code, 200)
        incidents = inc_res.json()["incidents"]
        self.assertEqual(len(incidents), 1)
        self.assertEqual(len(incidents[0]["events"]), 2)
        self.assertGreaterEqual(len(incidents[0]["confirmed_facts"]), 2)
        self.assertGreaterEqual(len(incidents[0]["suspected_relationships"]), 1)

        ai_res = self.client.post("/api/ai/analyze/evt_corr_002")
        self.assertEqual(ai_res.status_code, 200)
        analysis = ai_res.json()["event"]["ai_analysis"]
        self.assertIn("what_happened", analysis)
        self.assertIn("recommended_action", analysis)
        self.assertTrue(analysis["insufficient_evidence"])  # No GEMINI_API_KEY in test env

    def test_06_digital_twin_recovery_verification_and_safe_self_healing(self) -> None:
        server_id, token = self._register_test_server("self-heal-host")
        headers = {"Authorization": f"Bearer {token}", "X-Server-ID": server_id}
        ts_now = datetime.now(timezone.utc).isoformat()

        # Plant temp scratch file inside sandbox temp_cache ONLY
        scratch_file = TEST_APP_CACHE_DIR / "unit_test_scratch.tmp"
        scratch_file.write_text("scratch", encoding="utf-8")

        ev_res = self.client.post(
            "/api/agent/events",
            headers=headers,
            json={
                "event_id": "evt_disk_heal_01",
                "server_id": server_id,
                "timestamp": ts_now,
                "category": "disk",
                "severity": "HIGH",
                "title": "High Disk usage: 92%",
                "description": "Temp cache folder accumulating scratch files.",
                "component": "host_disk",
                "metadata": {"disk_percent": 92.0},
            },
        )
        self.assertEqual(ev_res.status_code, 200)

        # Digital Twin simulation runs before execution
        sim_res = self.client.post(
            "/api/digital-twin/simulate",
            json={
                "server_id": server_id,
                "strategy_id": "clear_test_temp_cache",
                "event_id": "evt_disk_heal_01",
            },
        )
        self.assertEqual(sim_res.status_code, 200)
        sim = sim_res.json()["simulation"]
        self.assertTrue(sim["is_simulated"])
        self.assertIn("estimated_error_risk_pct", sim["before_metrics"])

        # Default policy: auto_heal_low_risk=False -> autonomous healing must NOT run
        eval_disabled = self.client.post(
            "/api/self-healing/evaluate",
            json={
                "server_id": server_id,
                "event_id": "evt_disk_heal_01",
                "strategy_id": "clear_test_temp_cache",
            },
        )
        self.assertEqual(eval_disabled.status_code, 200)
        self.assertFalse(eval_disabled.json()["triggered"])
        self.assertTrue(scratch_file.exists())

        # Enable auto_heal_low_risk in administrator policy
        pol_res = self.client.post(
            "/api/settings/policy",
            json={
                "cpu_threshold": 80.0,
                "ram_threshold": 85.0,
                "err_threshold": 5.0,
                "answer_style": "Detailed",
                "auto_investigate": True,
                "auto_heal_low_risk": True,
            },
        )
        self.assertEqual(pol_res.status_code, 200)
        self.assertTrue(pol_res.json()["policy"]["auto_heal_low_risk"])

        # HIGH risk strategy must STILL require human approval even when auto_heal_low_risk=True
        eval_high_risk = self.client.post(
            "/api/self-healing/evaluate",
            json={
                "server_id": server_id,
                "event_id": "evt_disk_heal_01",
                "strategy_id": "isolate_test_route",
            },
        )
        self.assertEqual(eval_high_risk.status_code, 200)
        self.assertFalse(eval_high_risk.json()["triggered"])
        self.assertTrue(eval_high_risk.json()["requires_human_approval"])

        # LOW risk allowlisted strategy auto-simulates -> executes -> verifies
        eval_low_risk = self.client.post(
            "/api/self-healing/evaluate",
            json={
                "server_id": server_id,
                "event_id": "evt_disk_heal_01",
                "strategy_id": "clear_test_temp_cache",
            },
        )
        self.assertEqual(eval_low_risk.status_code, 200)
        body = eval_low_risk.json()
        self.assertTrue(body["triggered"])
        self.assertTrue(body["verification"]["passed"])
        self.assertFalse(scratch_file.exists())

        # Explicit human approval path + verification
        scratch_file.write_text("scratch2", encoding="utf-8")
        app_res = self.client.post(
            "/api/recovery/approve",
            json={
                "server_id": server_id,
                "strategy_id": "clear_test_temp_cache",
                "event_id": "evt_disk_heal_01",
                "approver_name": "SRE Admin",
                "rationale": "Unit test verification",
                "target_environment": "controlled_test",
            },
        )
        self.assertEqual(app_res.status_code, 200)
        rec = app_res.json()["recovery"]
        self.assertTrue(rec["execution_output"]["verification"]["passed"])
        self.assertFalse(scratch_file.exists())

        # Non-controlled_test target environment must be rejected
        bad_env = self.client.post(
            "/api/recovery/approve",
            json={
                "server_id": server_id,
                "strategy_id": "clear_test_temp_cache",
                "approver_name": "SRE Admin",
                "rationale": "Should block",
                "target_environment": "production",
            },
        )
        self.assertIn(bad_env.status_code, (403, 422))

    def test_07_agent_offline_detection(self) -> None:
        server_id, _ = self._register_test_server("stale-offline-host")
        stale_ts = (datetime.now(timezone.utc) - timedelta(seconds=45)).isoformat()
        with get_conn() as conn:
            conn.execute("UPDATE servers SET last_seen_at = ? WHERE server_id = ?", (stale_ts, server_id))

        srvs_res = self.client.get("/api/servers")
        self.assertEqual(srvs_res.status_code, 200)
        matched = [s for s in srvs_res.json()["servers"] if s["server_id"] == server_id]
        self.assertEqual(len(matched), 1)
        self.assertEqual(matched[0]["connection_state"], "disconnected")
        self.assertEqual(matched[0]["status"], "offline")

    def test_08_end_to_end_sample_app_process_and_event(self) -> None:
        # Pick a free ephemeral localhost port for a real uvicorn server
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            port = int(s.getsockname()[1])

        config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
        server = uvicorn.Server(config)
        srv_thread = threading.Thread(target=server.run, daemon=True)
        srv_thread.start()

        base_url = f"http://127.0.0.1:{port}"
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            try:
                r = httpx.get(f"{base_url}/api/health", timeout=1.0)
                if r.status_code == 200:
                    break
            except Exception:
                time.sleep(0.1)
        else:
            server.should_exit = True
            self.fail("Live uvicorn test server failed to become healthy within 10s")

        proc: subprocess.Popen[str] | None = None
        try:
            agent_args = argparse.Namespace(
                server_url=base_url,
                register_key="test-register-key-998877",
                server_id=None,
                hostname="e2e-sample-app-host",
                watch_dir=str(Path(_TMP_DIR.name) / "e2e_watch"),
                watch_process="sample_test_app",
                watch_service="",
                watch_url="",
                db_log="",
                auth_log="",
                system_log="",
                win_eventlog=False,
                state_dir=str(Path(_TMP_DIR.name) / "e2e_agent_state"),
                interval=1.0,
                cpu_threshold=85.0,
                ram_threshold=88.0,
                disk_threshold=90.0,
                proc_cpu_threshold=75.0,
                proc_ram_threshold=50.0,
                insecure=False,
                once=False,
            )
            agent = SentinelAgent(agent_args)

            # Verify capability reporting semantics (windows_event_log & service_status)
            cap_map = {c["name"]: c for c in agent.capabilities}
            self.assertIn("windows_event_log", cap_map)
            if platform.system() != "Windows":
                self.assertFalse(cap_map["windows_event_log"]["supported"])
                self.assertFalse(cap_map["windows_event_log"]["active"])

            agent.collect_metrics()
            agent._scan_processes_lifecycle(initial=True)
            agent._collect_all_processes(initial=True)

            with (
                httpx.Client(timeout=5.0) as http_client,
                ws_connect(f"ws://127.0.0.1:{port}/api/ws/processes", open_timeout=5) as ws_conn,
            ):
                agent._load_or_register(http_client)
                self.assertIsNotNone(agent.server_id)

                init_msg = json.loads(ws_conn.recv(timeout=5))
                self.assertEqual(init_msg["type"], "initial_sync")

                # Launch harmless sample application subprocess
                sample_script = ROOT_DIR / "agent" / "sample_test_app.py"
                proc = subprocess.Popen(
                    [sys.executable, str(sample_script), "--duration", "4"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                sample_pid = proc.pid
                time.sleep(0.3)  # Allow process entry to appear cleanly in OS process table

                # Run one live agent cycle while sample_test_app is running
                metrics = agent.collect_metrics()
                agent._scan_processes_lifecycle(initial=False)
                processes, transitions = agent._collect_all_processes(initial=False)
                agent._send_heartbeat(http_client, metrics)
                agent._send_processes(http_client, processes, transitions)
                agent._flush_queue(http_client)

                # Receive real-time WebSocket update pushed to website without manual refresh
                ws_update = None
                for _ in range(5):
                    frame = json.loads(ws_conn.recv(timeout=5))
                    if frame.get("type") == "process_update":
                        ws_update = frame
                        break
                self.assertIsNotNone(ws_update, "Expected process_update over WebSocket")
                ws_pids = {p["pid"] for p in ws_update["processes"]}
                self.assertIn(sample_pid, ws_pids)

                # Verify /api/processes and /api/events reflect the newly started harmless app
                procs_res = http_client.get(f"{base_url}/api/processes?server_id={agent.server_id}&search={sample_pid}")
                self.assertEqual(procs_res.status_code, 200)
                matched_procs = [p for p in procs_res.json()["processes"] if p["pid"] == sample_pid]
                self.assertEqual(len(matched_procs), 1)
                self.assertTrue(matched_procs[0]["is_running"])

                events_res = http_client.get(f"{base_url}/api/events?server_id={agent.server_id}&limit=20")
                self.assertEqual(events_res.status_code, 200)
                started_events = [
                    e
                    for e in events_res.json()["events"]
                    if e["category"] == "app_lifecycle"
                    and e["metadata"].get("lifecycle_state") == "started"
                    and e["metadata"].get("pid") == sample_pid
                ]
                self.assertGreaterEqual(len(started_events), 1)
                self.assertIn("sample_test_app", started_events[0]["component"])

                # Wait for graceful exit, then run agent cycle to verify stopped transition reaches backend
                proc.wait(timeout=8)
                metrics2 = agent.collect_metrics()
                agent._scan_processes_lifecycle(initial=False)
                processes2, transitions2 = agent._collect_all_processes(initial=False)
                agent._send_heartbeat(http_client, metrics2)
                agent._send_processes(http_client, processes2, transitions2)
                agent._flush_queue(http_client)

                hist_res = http_client.get(f"{base_url}/api/processes/history?server_id={agent.server_id}&limit=50")
                self.assertEqual(hist_res.status_code, 200)
                stopped_hist = [
                    h
                    for h in hist_res.json()["history"]
                    if h["pid"] == sample_pid and h["event_type"] == "stopped"
                ]
                self.assertGreaterEqual(len(stopped_hist), 1)
        finally:
            if proc is not None and proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=5)
            server.should_exit = True
            srv_thread.join(timeout=5)


if __name__ == "__main__":
    unittest.main(verbosity=2)
