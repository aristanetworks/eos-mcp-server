import path from "node:path";
import { APP_NAME, APP_VERSION } from "../core/version.js";
import type { DiagnosticCapacitySnapshot } from "../operations/eapiSlots.js";
import type { ServerInfo, ServerRuntimeContext } from "./types.js";

export function buildServerInfo(context: ServerRuntimeContext, diagnosticCapacity?: DiagnosticCapacitySnapshot): ServerInfo {
  const summary = context.inventorySummary;

  return {
    server_name: APP_NAME,
    server_version: APP_VERSION,
    instance_id: context.instanceId,
    started_at: context.startedAt,
    runtime_mode: "read-only",
    inventory: {
      basename: summary?.basename ?? sanitizeBasename(context.config.inventoryPath),
      schema_kind: summary?.schemaKind ?? null,
      total_hosts: summary?.totalHostCount ?? null,
      total_groups: summary?.totalGroupCount ?? null,
      eos_eligible_hosts: summary?.eosEligibleHostCount ?? null,
      read_allowed_hosts: summary?.readAllowedHostCount ?? null
    },
    capabilities: {
      tool_prefix: "eos_",
      supported_inventory_schemas: ["canonical-ansible-yaml", "simplified-yaml"],
      output_modes: ["auto", "json", "text"],
      eapi_version: context.config.eapiVersion,
      privileged_show_commands: [...context.config.privilegedShowCommands]
    },
    limits: {
      read_timeout_ms: context.config.readTimeoutMs,
      overall_operation_timeout_ms: context.config.overallOperationTimeoutMs ?? null,
      device_concurrency: context.config.deviceConcurrency,
      read_fan_out: context.config.readFanOut,
      max_read_targets: context.config.maxReadTargets,
      max_show_commands_per_request: context.config.maxShowCommandsPerRequest,
      max_logging_messages_per_request: context.config.maxLoggingMessagesPerRequest,
      max_response_size_bytes: context.config.maxResponseSizeBytes,
      capture: {
        fan_out: context.config.capture.fanOut,
        max_targets: context.config.capture.maxTargets,
        max_commands_per_request: context.config.capture.maxCommandsPerRequest,
        overall_operation_timeout_ms: context.config.capture.overallOperationTimeoutMs,
        allowed_out_dirs_configured: (context.config.capture.allowedOutDirs?.length ?? 0) > 0
      },
      diagnostics: {
        default_ping_count: context.config.diagnostics.defaultPingCount,
        max_ping_count: context.config.diagnostics.maxPingCount,
        max_probes_per_request: context.config.diagnostics.maxProbesPerRequest,
        max_destinations_per_request: context.config.diagnostics.maxDestinationsPerRequest,
        device_concurrency: context.config.diagnostics.deviceConcurrency,
        max_concurrent_diagnostics: context.config.diagnostics.maxConcurrentDiagnostics,
        ping_reply_timeout_ms: context.config.diagnostics.pingReplyTimeoutMs,
        command_timeout_ms: context.config.diagnostics.commandTimeoutMs,
        http_timeout_ms: context.config.diagnostics.httpTimeoutMs,
        overall_operation_timeout_ms: context.config.diagnostics.overallOperationTimeoutMs,
        native_request_timeout: context.config.diagnostics.nativeRequestTimeout,
        default_capture_packet_count: context.config.diagnostics.defaultCapturePacketCount,
        max_capture_packet_count: context.config.diagnostics.maxCapturePacketCount,
        default_capture_window_seconds: context.config.diagnostics.defaultCaptureWindowSeconds,
        max_capture_window_seconds: context.config.diagnostics.maxCaptureWindowSeconds,
        max_capture_packets_per_request: context.config.diagnostics.maxCapturePacketsPerRequest,
        capture_device_concurrency: context.config.diagnostics.captureDeviceConcurrency,
        capture_overall_operation_timeout_ms: context.config.diagnostics.captureOverallOperationTimeoutMs,
        traceroute_timeout_ms: context.config.diagnostics.tracerouteTimeoutMs,
        max_traceroute_destinations_per_request: context.config.diagnostics.maxTracerouteDestinationsPerRequest,
        max_traces_per_request: context.config.diagnostics.maxTracesPerRequest,
        traceroute_overall_operation_timeout_ms: context.config.diagnostics.tracerouteOverallOperationTimeoutMs
      }
    },
    diagnostics: {
      capacity: diagnosticCapacity ?? null
    },
    logging: {
      actor: context.config.actor ?? null,
      log_file_configured: context.config.logFile !== undefined
    },
    tls: {
      custom_ca_configured: context.config.caFile !== undefined
    }
  };
}

function sanitizeBasename(filePath: string | undefined): string | null {
  if (!filePath) {
    return null;
  }

  return path.basename(filePath);
}
