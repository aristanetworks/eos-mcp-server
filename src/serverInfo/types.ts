import type { ResolvedServerConfig } from "../config/schema.js";
import type { DiagnosticCapacitySnapshot } from "../operations/eapiSlots.js";
import type { EapiVersion } from "../eapi/types.js";
import type { InventorySummary } from "../inventory/types.js";
import type { PrivilegedShowCommand } from "../show/privilegedShow.js";

export interface ServerRuntimeContext {
  instanceId: string;
  startedAt: string;
  config: ResolvedServerConfig;
  inventorySummary?: InventorySummary;
}

export interface ServerInfo {
  server_name: string;
  server_version: string;
  instance_id: string;
  started_at: string;
  runtime_mode: "read-only";
  inventory: {
    basename: string | null;
    schema_kind: string | null;
    total_hosts: number | null;
    total_groups: number | null;
    eos_eligible_hosts: number | null;
    read_allowed_hosts: number | null;
  };
  capabilities: {
    tool_prefix: "eos_";
    supported_inventory_schemas: string[];
    output_modes: Array<"auto" | "json" | "text">;
    eapi_version: EapiVersion;
    privileged_show_commands: PrivilegedShowCommand[];
  };
  limits: {
    read_timeout_ms: number;
    overall_operation_timeout_ms: number | null;
    device_concurrency: number;
    read_fan_out: number;
    max_read_targets: number;
    max_show_commands_per_request: number;
    max_logging_messages_per_request: number;
    max_response_size_bytes: number;
    capture: {
      fan_out: number;
      max_targets: number;
      max_commands_per_request: number;
      overall_operation_timeout_ms: number;
      allowed_out_dirs_configured: boolean;
    };
    diagnostics: {
      default_ping_count: number;
      max_ping_count: number;
      max_probes_per_request: number;
      max_destinations_per_request: number;
      device_concurrency: number;
      max_concurrent_diagnostics: number;
      ping_reply_timeout_ms: number;
      command_timeout_ms: number;
      http_timeout_ms: number;
      overall_operation_timeout_ms: number;
      native_request_timeout: boolean;
      default_capture_packet_count: number;
      max_capture_packet_count: number;
      default_capture_window_seconds: number;
      max_capture_window_seconds: number;
      max_capture_packets_per_request: number;
      capture_device_concurrency: number;
      capture_overall_operation_timeout_ms: number;
      traceroute_timeout_ms: number;
      max_traceroute_destinations_per_request: number;
      max_traces_per_request: number;
      traceroute_overall_operation_timeout_ms: number;
    };
  };
  diagnostics: {
    capacity: DiagnosticCapacitySnapshot | null;
  };
  logging: {
    actor: string | null;
    log_file_configured: boolean;
  };
  tls: {
    custom_ca_configured: boolean;
  };
}
