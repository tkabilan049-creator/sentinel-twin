from __future__ import annotations

from typing import Any, Literal, Optional
from pydantic import BaseModel, Field


SeverityLevel = Literal["INFO", "LOW", "MEDIUM", "HIGH", "CRITICAL"]
EventCategory = Literal[
    "cpu",
    "ram",
    "disk",
    "network",
    "process",
    "app_lifecycle",
    "app_crash",
    "file_event",
    "service_status",
    "database",
    "auth",
    "config_change",
    "agent_heartbeat",
]
RecoveryStrategyId = Literal[
    "restart_test_app",
    "scale_test_workers",
    "rollback_test_config",
    "isolate_test_route",
    "clear_test_temp_cache",
]


class CollectorCapability(BaseModel):
    name: str
    supported: bool
    active: bool
    mechanism: str
    note: str = ""


class ServerRegisterRequest(BaseModel):
    hostname: str = Field(..., min_length=1, max_length=128)
    server_id: Optional[str] = Field(default=None, max_length=64)
    os_name: str = Field(default="Linux", max_length=64)
    os_version: str = Field(default="", max_length=128)
    agent_version: str = Field(default="1.0.0", max_length=32)
    environment: Literal["controlled_test", "staging", "production_readonly"] = "controlled_test"
    registration_key: str = Field(..., min_length=8, max_length=256)
    capabilities: list[CollectorCapability] = Field(default_factory=list)


class ServerHealthMetrics(BaseModel):
    cpu_percent: float = Field(..., ge=0, le=100)
    ram_percent: float = Field(..., ge=0, le=100)
    ram_used_mb: float = Field(default=0, ge=0)
    ram_total_mb: float = Field(default=0, ge=0)
    disk_percent: float = Field(..., ge=0, le=100)
    disk_free_gb: float = Field(default=0, ge=0)
    net_bytes_sent: int = Field(default=0, ge=0)
    net_bytes_recv: int = Field(default=0, ge=0)
    net_connections: int = Field(default=0, ge=0)
    process_count: int = Field(default=0, ge=0)
    load_avg_1m: float = Field(default=0.0, ge=0)
    uptime_seconds: float = Field(default=0.0, ge=0)
    top_processes: list[dict[str, Any]] = Field(default_factory=list)


class AgentHeartbeatRequest(BaseModel):
    server_id: str = Field(..., min_length=1, max_length=64)
    timestamp: str
    status: Literal["online", "degraded", "critical"] = "online"
    metrics: ServerHealthMetrics
    capabilities: Optional[list[CollectorCapability]] = None


class AgentEventInput(BaseModel):
    event_id: str = Field(..., min_length=4, max_length=128)
    server_id: str = Field(..., min_length=1, max_length=64)
    timestamp: str
    category: EventCategory
    severity: SeverityLevel
    title: str = Field(..., min_length=2, max_length=240)
    description: str = Field(..., min_length=2, max_length=2000)
    component: str = Field(default="system", max_length=160)
    metadata: dict[str, Any] = Field(default_factory=dict)
    metrics_snapshot: Optional[ServerHealthMetrics] = None


class AgentEventBatchRequest(BaseModel):
    events: list[AgentEventInput] = Field(..., min_length=1, max_length=100)


class GeminiTenPointAnalysis(BaseModel):
    what_happened: str
    when_happened: str
    affected_server: str
    involved_component: str
    available_evidence: list[str]
    likely_cause: str
    severity: str
    possible_impact: str
    recommended_action: str
    confidence_percent: int = Field(..., ge=0, le=100)
    confidence_label: Literal["LOW", "MEDIUM", "HIGH"]
    insufficient_evidence: bool = False
    confirmed_facts: list[str] = Field(default_factory=list)
    suspected_relationships: list[str] = Field(default_factory=list)
    recommended_strategy_id: Optional[RecoveryStrategyId] = None
    model: str = "gemini-4-hydrogen"
    analyzed_at: str = ""


class DigitalTwinSimRequest(BaseModel):
    server_id: str = Field(..., min_length=1, max_length=64)
    strategy_id: RecoveryStrategyId
    incident_id: Optional[str] = Field(default=None, max_length=64)
    event_id: Optional[str] = Field(default=None, max_length=128)


class RecoveryApproveRequest(BaseModel):
    incident_id: Optional[str] = Field(default=None, max_length=64)
    event_id: Optional[str] = Field(default=None, max_length=128)
    server_id: str = Field(..., min_length=1, max_length=64)
    strategy_id: RecoveryStrategyId
    simulation_id: Optional[str] = Field(default=None, max_length=64)
    approver_name: str = Field(..., min_length=2, max_length=100)
    rationale: str = Field(default="", max_length=500)
    target_environment: Literal["controlled_test"] = "controlled_test"


class RecoveryRejectRequest(BaseModel):
    incident_id: Optional[str] = Field(default=None, max_length=64)
    event_id: Optional[str] = Field(default=None, max_length=128)
    server_id: str = Field(..., min_length=1, max_length=64)
    strategy_id: RecoveryStrategyId
    approver_name: str = Field(..., min_length=2, max_length=100)
    reason: str = Field(..., min_length=2, max_length=500)


class ProcessRecordInput(BaseModel):
    pid: int = Field(..., ge=0)
    ppid: int = Field(default=0, ge=0)
    name: str = Field(..., min_length=1, max_length=200)
    cpu_percent: float = Field(default=0.0, ge=0.0, le=1000.0)
    memory_percent: float = Field(default=0.0, ge=0.0, le=100.0)
    memory_mb: float = Field(default=0.0, ge=0.0)
    status: str = Field(default="running", max_length=40)
    start_time: str = Field(..., min_length=4, max_length=64)


class ProcessTransitionInput(BaseModel):
    event_type: Literal["started", "stopped", "crashed", "resource_spike"]
    pid: int = Field(..., ge=0)
    ppid: int = Field(default=0, ge=0)
    name: str = Field(..., min_length=1, max_length=200)
    cpu_percent: float = Field(default=0.0, ge=0.0, le=1000.0)
    memory_percent: float = Field(default=0.0, ge=0.0, le=100.0)
    memory_mb: float = Field(default=0.0, ge=0.0)
    status: str = Field(default="running", max_length=40)
    start_time: str = Field(..., min_length=4, max_length=64)
    timestamp: str = Field(..., min_length=4, max_length=64)
    reason: Optional[str] = Field(default=None, max_length=500)


class AgentProcessSnapshotRequest(BaseModel):
    server_id: str = Field(..., min_length=1, max_length=64)
    timestamp: str = Field(..., min_length=4, max_length=64)
    processes: list[ProcessRecordInput] = Field(default_factory=list, max_length=2000)
    transitions: list[ProcessTransitionInput] = Field(default_factory=list, max_length=500)
    cpu_threshold: Optional[float] = Field(default=None, ge=5.0, le=100.0)
    ram_threshold: Optional[float] = Field(default=None, ge=5.0, le=100.0)


class ProcessThresholdsUpdateRequest(BaseModel):
    cpu_threshold: float = Field(..., ge=5.0, le=100.0)
    ram_threshold: float = Field(..., ge=5.0, le=100.0)


class ProcessAiExplainRequest(BaseModel):
    server_id: str = Field(..., min_length=1, max_length=64)
    pid: int = Field(..., ge=0)
    process_uid: Optional[str] = Field(default=None, max_length=200)


class ProcessAiExplanation(BaseModel):
    summary: str
    behavior_classification: Literal["NORMAL", "ELEVATED_RESOURCE_NEEDS_REVIEW", "INSUFFICIENT_EVIDENCE"]
    observed_facts: list[str]
    parent_child_context: str
    possible_causes: list[str]
    recommended_admin_action: str
    confidence_percent: int = Field(..., ge=0, le=100)
    insufficient_evidence: bool = False
    model: str = "gemini-4-hydrogen"
    analyzed_at: str = ""


ProcessActionType = Literal["investigate_deep", "simulate_restart_test", "terminate_controlled_test"]


class ProcessActionApproveRequest(BaseModel):
    server_id: str = Field(..., min_length=1, max_length=64)
    pid: int = Field(..., ge=0)
    process_name: str = Field(..., min_length=1, max_length=200)
    action_type: ProcessActionType
    approver_name: str = Field(..., min_length=2, max_length=100)
    rationale: str = Field(..., min_length=2, max_length=500)
    target_environment: Literal["controlled_test"] = "controlled_test"


class ProcessActionRejectRequest(BaseModel):
    server_id: str = Field(..., min_length=1, max_length=64)
    pid: int = Field(..., ge=0)
    process_name: str = Field(..., min_length=1, max_length=200)
    action_type: ProcessActionType
    approver_name: str = Field(..., min_length=2, max_length=100)
    reason: str = Field(..., min_length=2, max_length=500)


class PolicySettingsUpdateRequest(BaseModel):
    cpu_threshold: float = Field(default=82.0, ge=5.0, le=100.0)
    ram_threshold: float = Field(default=85.0, ge=5.0, le=100.0)
    err_threshold: float = Field(default=5.0, ge=0.1, le=100.0)
    answer_style: Literal["Concise", "Detailed", "Executive"] = "Detailed"
    auto_investigate: bool = True
    auto_heal_low_risk: bool = False


class SelfHealingEvaluateRequest(BaseModel):
    server_id: str = Field(..., min_length=1, max_length=64)
    event_id: str = Field(..., min_length=4, max_length=128)
    incident_id: Optional[str] = Field(default=None, max_length=64)
    strategy_id: Optional[RecoveryStrategyId] = None

