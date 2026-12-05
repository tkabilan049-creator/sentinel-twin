from __future__ import annotations

import json
import os
from typing import Any, Optional

from google import genai
from google.genai import types

from backend.database import utc_now_iso
from backend.models import GeminiTenPointAnalysis, ProcessAiExplanation

MODEL_ID = "gemini-4-hydrogen"
BACKUP_MODEL_ID = "gemini-3.1-flash-lite"


def _get_client() -> Optional[genai.Client]:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key or api_key == "MY_GEMINI_API_KEY":
        return None
    return genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(
            timeout=10000,
            retry_options=types.HttpRetryOptions(attempts=2),
            headers={"User-Agent": "aistudio-build"},
        ),
    )


def _deterministic_insufficient_fallback(
    event: dict[str, Any],
    server: Optional[dict[str, Any]],
    correlated_events: list[dict[str, Any]],
    reason: str,
) -> dict[str, Any]:
    evidence = [
        f"Event ID {event['event_id']} recorded at {event['timestamp']} with severity {event['severity']}.",
        f"Category: {event['category']} | Component: {event.get('component', 'system')}.",
        f"Observed description: {event['description']}",
    ]
    meta = event.get("metadata") or {}
    if meta:
        evidence.append(f"Collected metadata keys: {', '.join(sorted(meta.keys())[:10])}")
    if correlated_events:
        evidence.append(f"Correlated with {len(correlated_events)} nearby event(s) in timeline.")

    return {
        "what_happened": event["title"],
        "when_happened": event["timestamp"],
        "affected_server": f"{server['hostname']} ({event['server_id']})" if server else event["server_id"],
        "involved_component": event.get("component") or "unknown",
        "available_evidence": evidence,
        "likely_cause": f"More investigation is needed: automated AI inference could not complete ({reason}). Inspect raw event metadata.",
        "severity": event["severity"],
        "possible_impact": "Impact cannot be fully determined without AI correlation or additional runtime logs.",
        "recommended_action": "Review the raw collected evidence, check host process/service telemetry, and run Digital Twin simulation before approving recovery.",
        "confidence_percent": 30,
        "confidence_label": "LOW",
        "insufficient_evidence": True,
        "confirmed_facts": evidence,
        "suspected_relationships": [],
        "recommended_strategy_id": "restart_test_app",
        "model": "evidence-only-fallback",
        "analyzed_at": utc_now_iso(),
    }


def analyze_event_with_gemini(
    event: dict[str, Any],
    server: Optional[dict[str, Any]],
    correlated_events: list[dict[str, Any]],
) -> tuple[str, dict[str, Any], Optional[str]]:
    client = _get_client()
    if client is None:
        fallback = _deterministic_insufficient_fallback(
            event,
            server,
            correlated_events,
            "GEMINI_API_KEY not configured in runtime environment",
        )
        return ("insufficient_evidence", fallback, "GEMINI_API_KEY not configured")

    evidence_payload = {
        "event": {
            "event_id": event["event_id"],
            "timestamp": event["timestamp"],
            "server_id": event["server_id"],
            "category": event["category"],
            "severity": event["severity"],
            "title": event["title"],
            "description": event["description"],
            "component": event.get("component"),
            "metadata": event.get("metadata", {}),
            "metrics_snapshot": event.get("metrics_snapshot"),
        },
        "server": {
            "server_id": server["server_id"],
            "hostname": server["hostname"],
            "os_name": server["os_name"],
            "os_version": server["os_version"],
            "environment": server["environment"],
            "status": server["status"],
            "latest_metrics": server.get("latest_metrics", {}),
        }
        if server
        else {"server_id": event["server_id"]},
        "correlated_timeline_events": [
            {
                "event_id": c["event_id"],
                "timestamp": c["timestamp"],
                "category": c["category"],
                "severity": c["severity"],
                "component": c.get("component"),
                "title": c["title"],
                "metadata": c.get("metadata", {}),
            }
            for c in correlated_events[:8]
        ],
    }

    prompt = (
        "Analyze the following real server event and its correlated timeline using ONLY the actual collected evidence provided.\n"
        "Strict Rules:\n"
        "1. NEVER invent logs, events, file paths, commands, PIDs, or causes not present in the JSON.\n"
        "2. Clearly distinguish confirmed facts (directly observed in the payload) from suspected relationships (temporal/correlative hypotheses).\n"
        "3. If the available evidence is insufficient to establish a likely cause with confidence, set insufficient_evidence=true and explicitly say 'More investigation is needed' in likely_cause.\n"
        "4. Select recommended_strategy_id ONLY from: restart_test_app, scale_test_workers, rollback_test_config, isolate_test_route, clear_test_temp_cache.\n"
        "5. Never emit arbitrary shell commands for automatic execution.\n\n"
        f"EVIDENCE PAYLOAD:\n{json.dumps(evidence_payload, indent=2)}"
    )

    last_err = ""
    for candidate_model in (MODEL_ID, BACKUP_MODEL_ID):
        try:
            response = client.models.generate_content(
                model=candidate_model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    system_instruction=(
                        "You are SENTINEL TWIN's cybersecurity & infrastructure intelligence engine. "
                        "Answer all 10 diagnostic questions accurately, concisely, and strictly grounded in actual telemetry."
                    ),
                    response_mime_type="application/json",
                    response_schema=GeminiTenPointAnalysis,
                ),
            )
            raw_text = (response.text or "{}").strip()
            parsed = json.loads(raw_text)
            parsed["model"] = candidate_model
            parsed["analyzed_at"] = utc_now_iso()
            status = "insufficient_evidence" if parsed.get("insufficient_evidence") else "completed"
            return (status, parsed, None)
        except Exception as exc:
            last_err = str(exc)

    fallback = _deterministic_insufficient_fallback(event, server, correlated_events, last_err)
    return ("insufficient_evidence", fallback, last_err)


def _process_fallback(
    process: dict[str, Any],
    parent: Optional[dict[str, Any]],
    children: list[dict[str, Any]],
    history: list[dict[str, Any]],
    reason: str,
) -> dict[str, Any]:
    observed = [
        f"Process '{process['name']}' (PID {process['pid']}, PPID {process['ppid']}) status='{process['status']}' started at {process['start_time']}.",
        f"Current utilization: CPU {process['cpu_percent']}%, RAM {process['memory_percent']}% ({process['memory_mb']} MB).",
    ]
    if process.get("anomaly_reason"):
        observed.append(f"Threshold alert: {process['anomaly_reason']}")
    if history:
        observed.append(f"Recorded {len(history)} lifecycle/resource samples in SQLite history.")

    parent_desc = (
        f"Parent PID {parent['pid']} ({parent['name']})" if parent else f"Parent PID {process['ppid']} (parent record not active in snapshot)"
    )
    if children:
        children_summary = ", ".join(f"{c['name']}({c['pid']})" for c in children[:5])
        parent_desc += f"; {len(children)} child process(es): {children_summary}."

    is_elevated = bool(process.get("anomaly_flag"))
    return {
        "summary": (
            f"More investigation is needed ({reason}). Observed process '{process['name']}' "
            f"using {process['cpu_percent']}% CPU and {process['memory_percent']}% RAM."
        ),
        "behavior_classification": "ELEVATED_RESOURCE_NEEDS_REVIEW" if is_elevated else "INSUFFICIENT_EVIDENCE",
        "observed_facts": observed,
        "parent_child_context": parent_desc,
        "possible_causes": [
            "Normal workload burst or scheduled background indexing",
            "More investigation is needed with runtime logs before drawing conclusions",
        ],
        "recommended_admin_action": "Inspect parent/child process tree and system logs; never terminate automatically without administrator review.",
        "confidence_percent": 40,
        "insufficient_evidence": True,
        "model": "evidence-only-fallback",
        "analyzed_at": utc_now_iso(),
    }


def explain_process_with_gemini(
    process: dict[str, Any],
    server: Optional[dict[str, Any]],
    parent: Optional[dict[str, Any]],
    children: list[dict[str, Any]],
    history: list[dict[str, Any]],
) -> tuple[dict[str, Any], Optional[str]]:
    client = _get_client()
    if client is None:
        return (_process_fallback(process, parent, children, history, "GEMINI_API_KEY not configured"), "GEMINI_API_KEY not configured")

    evidence = {
        "server": {
            "server_id": server["server_id"],
            "hostname": server["hostname"],
            "os_name": server["os_name"],
        }
        if server
        else {"server_id": process["server_id"]},
        "process": {
            "pid": process["pid"],
            "ppid": process["ppid"],
            "name": process["name"],
            "cpu_percent": process["cpu_percent"],
            "memory_percent": process["memory_percent"],
            "memory_mb": process["memory_mb"],
            "status": process["status"],
            "start_time": process["start_time"],
            "is_running": process["is_running"],
            "anomaly_flag": process["anomaly_flag"],
            "anomaly_reason": process.get("anomaly_reason"),
        },
        "parent_process": {"pid": parent["pid"], "name": parent["name"], "status": parent["status"]} if parent else None,
        "child_processes": [{"pid": c["pid"], "name": c["name"], "cpu_percent": c["cpu_percent"]} for c in children[:10]],
        "recent_history": [
            {
                "event_type": h["event_type"],
                "cpu_percent": h["cpu_percent"],
                "memory_percent": h["memory_percent"],
                "timestamp": h["timestamp"],
                "details": h.get("details", {}),
            }
            for h in history[:15]
        ],
    }

    prompt = (
        "Explain the observed behavior of this OS process strictly from the collected telemetry below.\n"
        "SECURITY & ACCURACY RULES:\n"
        "1. NEVER label a process as malicious, malware, or an attacker based only on its process name or high CPU/RAM usage.\n"
        "2. Clearly stick to observed facts; NEVER invent command lines, network connections, or log lines not present in the JSON.\n"
        "3. If evidence is insufficient to pinpoint a cause, set insufficient_evidence=true and state 'More investigation is needed'.\n"
        "4. Never recommend automatic termination; any remediation requires administrator review.\n\n"
        f"PROCESS EVIDENCE:\n{json.dumps(evidence, indent=2)}"
    )

    last_err = ""
    for candidate_model in (MODEL_ID, BACKUP_MODEL_ID):
        try:
            response = client.models.generate_content(
                model=candidate_model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    system_instruction=(
                        "You are SENTINEL TWIN's Process Intelligence analyst. "
                        "Explain process behavior neutrally and conservatively based strictly on actual telemetry."
                    ),
                    response_mime_type="application/json",
                    response_schema=ProcessAiExplanation,
                ),
            )
            parsed = json.loads((response.text or "{}").strip())
            parsed["model"] = candidate_model
            parsed["analyzed_at"] = utc_now_iso()
            return (parsed, None)
        except Exception as exc:
            last_err = str(exc)

    return (_process_fallback(process, parent, children, history, last_err), last_err)

