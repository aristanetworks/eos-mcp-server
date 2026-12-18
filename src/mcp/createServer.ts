import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import type { ResolvedServerConfig } from "../config/schema.js";
import { EapiDeviceReader, type EosDeviceReader } from "../connection/eosDeviceReader.js";
import { APP_NAME, APP_VERSION } from "../core/version.js";
import { toErrorMessage } from "../core/errors.js";
import { EapiClient } from "../eapi/client.js";
import { EapiDiagnosticRunner } from "../diagnostics/eapiRunner.js";
import { DiagnosticExecutor } from "../diagnostics/executor.js";
import { EapiSlots, eapiSlotLimits } from "../operations/eapiSlots.js";
import { buildPacketCaptureToolResult, packetCaptureInputSchema } from "./tools/packetCapture.js";
import { buildPingToolResult, pingInputSchema } from "./tools/ping.js";
import { buildTracerouteToolResult, tracerouteInputSchema } from "./tools/traceroute.js";
import type { InventoryModel } from "../inventory/types.js";
import type { ServerRuntimeContext } from "../serverInfo/types.js";
import { buildCaptureToolResult, captureInputSchema } from "./tools/capture.js";
import { buildGetFactsToolResult, getFactsInputSchema } from "./tools/getFacts.js";
import { buildGetRunningConfigToolResult, getRunningConfigInputSchema } from "./tools/getRunningConfig.js";
import { buildGetServerInfoToolResult, getServerInfoInputSchema } from "./tools/getServerInfo.js";
import { buildListInventoryToolResult, listInventoryInputSchema } from "./tools/listInventory.js";
import { buildProbeDevicesToolResult, probeDevicesInputSchema } from "./tools/probeDevices.js";
import { buildRunShowToolResult, runShowInputSchema } from "./tools/runShow.js";
import { buildShowLoggingToolResult, showLoggingInputSchema } from "./tools/showLogging.js";

// Every tool leaves device state unchanged, which lets clients run independent
// calls concurrently; server-side limits still bound diagnostics (ADR 0008).
// Most tools, packet capture included, reach only inventory devices.
const closedWorldReadOnly: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
// Ping and traceroute destinations need not be in inventory.
const openWorldReadOnly: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };

interface McpRuntimeDependencies {
  runtimeContext: ServerRuntimeContext;
  inventoryModel: InventoryModel;
  config: ResolvedServerConfig;
  deviceReader: EosDeviceReader;
  diagnostics: DiagnosticExecutor;
}

function buildToolDefinitions(deps: McpRuntimeDependencies) {
  return [
    {
      name: "eos_get_server_info",
      description: "Return a sanitized summary of current server capabilities, limits, runtime mode, and inventory summary.",
      inputSchema: getServerInfoInputSchema,
      annotations: closedWorldReadOnly,
      handler: async () => buildGetServerInfoToolResult(deps.runtimeContext, deps.diagnostics.getCapacity())
    },
    {
      name: "eos_list_inventory",
      description: "Return a sanitized operational view of the loaded inventory. By default only EOS-eligible hosts are shown, while all groups remain visible with actionable status.",
      inputSchema: listInventoryInputSchema,
      annotations: closedWorldReadOnly,
      handler: async (args: z.infer<typeof listInventoryInputSchema>) => buildListInventoryToolResult(deps.inventoryModel, args)
    },
    {
      name: "eos_probe_devices",
      description: "Probe EOS device readiness for a host or group target by validating connectivity, authentication, and harmless command execution.",
      inputSchema: probeDevicesInputSchema,
      annotations: closedWorldReadOnly,
      handler: async (args: z.infer<typeof probeDevicesInputSchema>, extra: { signal: AbortSignal }) => buildProbeDevicesToolResult(deps.inventoryModel, deps.config, args, deps.deviceReader, extra.signal)
    },
    {
      name: "eos_ping",
      description: "Run bounded, non-configuring ping diagnostics from an inventory host or group to one or more destinations concurrently. Enabled by default for read-allowed EOS hosts; mcp_diagnostics_allowed: false denies ping. Destinations are unicast IP literals or DNS names the device resolves. Returns one result per host and destination; execution success is separate from reachability, and no replies do not identify a cause.",
      inputSchema: pingInputSchema,
      annotations: openWorldReadOnly,
      handler: async (args: z.infer<typeof pingInputSchema>, extra: { signal: AbortSignal }) => buildPingToolResult(args, deps.diagnostics, extra.signal)
    },
    {
      name: "eos_traceroute",
      description: "Trace the layer-3 path hop by hop from an inventory host or group to one or more destinations (IP literals or DNS names the device resolves). The trace runs on the EOS device, not on the MCP host, using EOS's fixed settings of 30 hops, 3 probes per hop. Enabled by default for read-allowed EOS hosts; mcp_diagnostics_allowed: false denies it. Returns one result per host and destination with path \"reached\" (the destination itself answered the last hop, even if with a marker such as !X) or \"unreached\", and the hops seen, with several responders in one hop when the path load-balances and null for a silent probe. When tracing between loopbacks, set source to a loopback address: the default source is often an interface address that routers beyond the first hop have no route back to, so the trace goes silent after the first hop and runs to 30 hops (about 30 s). If a host fails with traceroute_device_time_limit_reached on a short path, slow reverse DNS on the device is the likely cause, since EOS looks up every responding hop and returns no hops when its timer fires. No route to the destination or an unresolvable name is an execution failure, not an unreached finding.",
      inputSchema: tracerouteInputSchema,
      annotations: openWorldReadOnly,
      handler: async (args: z.infer<typeof tracerouteInputSchema>, extra: { signal: AbortSignal }) => buildTracerouteToolResult(args, deps.diagnostics, extra.signal)
    },
    {
      name: "eos_packet_capture",
      description: "Capture packets on an inventory host or group interface for a bounded window and return tcpdump's one-line summary of each packet. Enabled by default for read-allowed EOS hosts; mcp_diagnostics_allowed: false or mcp_packet_capture_allowed: false denies capture. Sees only traffic sent or received by the device's control plane, never hardware-forwarded transit traffic. The call returns once packet_count packets arrive. If they do not all arrive within window_seconds, that host's finding is capture \"unfilled\" with no packets. Unfilled means fewer matching packets than requested arrived within the window, not that none arrived; the device discards a partial capture. Use a small packet_count (1-5) to check whether traffic is arriving, and a larger one only for busy flows. Use filter (pcap-filter syntax) to select traffic: an unfiltered capture on Management or any includes this server's own eAPI traffic. The device does not check filter syntax; a malformed filter fails that host's entry at once with packet_capture_filter_rejected rather than looking like no traffic. Returns one result per host.",
      inputSchema: packetCaptureInputSchema,
      annotations: closedWorldReadOnly,
      handler: async (args: z.infer<typeof packetCaptureInputSchema>, extra: { signal: AbortSignal }) =>
        buildPacketCaptureToolResult(args, deps.diagnostics, extra.signal)
    },
    {
      name: "eos_run_show",
      description: "Run one or more EOS show commands against a host or group target. Supports auto/json/text output modes with strict show-only validation. `show event-monitor` commands run in EOS privileged mode, decided by the server, and must be sent in a request containing only event-monitor commands. Event Monitor output is text. Filters such as match-ip take `%` wildcards (e.g. `show event-monitor route match-ip 10.1.% limit 50`). `show event-monitor sqlite` accepts a single read-only SELECT or WITH statement. If the device's Event Monitor is stopped the result fails with event_monitor_not_running, and this server never starts it.",
      inputSchema: runShowInputSchema,
      annotations: closedWorldReadOnly,
      handler: async (args: z.infer<typeof runShowInputSchema>, extra: { signal: AbortSignal }) => buildRunShowToolResult(deps.inventoryModel, deps.config, args, deps.deviceReader, extra.signal)
    },
    {
      name: "eos_show_logging",
      description: "Retrieve bounded EOS logging output for a host or group target using a minimum severity threshold and message-count limit.",
      inputSchema: showLoggingInputSchema,
      annotations: closedWorldReadOnly,
      handler: async (args: z.infer<typeof showLoggingInputSchema>, extra: { signal: AbortSignal }) => buildShowLoggingToolResult(deps.inventoryModel, deps.config, args, deps.deviceReader, extra.signal)
    },
    {
      name: "eos_capture",
      description: "Bulk read-only capture of EOS show commands across inventory devices and groups into timestamped JSON files under out_dir/<label>/<timestamp>/ plus a manifest.json. Supports allowlisted kinds (lldp, interface_status, optics, phy, config) and/or validated read-only show commands. Returns only snapshot paths, counts, and per-device errors without inline command output, and preserves partial results on timeout.",
      inputSchema: captureInputSchema,
      annotations: closedWorldReadOnly,
      handler: async (args: z.infer<typeof captureInputSchema>, extra: { signal: AbortSignal }) =>
        buildCaptureToolResult(deps.inventoryModel, deps.config, args, deps.deviceReader, extra.signal)
    },
    {
      name: "eos_get_facts",
      description: "Collect a fixed core set of EOS device facts for a host or group target.",
      inputSchema: getFactsInputSchema,
      annotations: closedWorldReadOnly,
      handler: async (args: z.infer<typeof getFactsInputSchema>, extra: { signal: AbortSignal }) => buildGetFactsToolResult(deps.inventoryModel, deps.config, args, deps.deviceReader, extra.signal)
    },
    {
      name: "eos_get_running_config",
      description: "Retrieve running configuration text for a host target, or for a group target when a raw EOS section selector is provided.",
      inputSchema: getRunningConfigInputSchema,
      annotations: closedWorldReadOnly,
      handler: async (args: z.infer<typeof getRunningConfigInputSchema>, extra: { signal: AbortSignal }) => buildGetRunningConfigToolResult(deps.inventoryModel, deps.config, args, deps.deviceReader, extra.signal)
    }
  ];
}

export async function startMcpServer(config: ResolvedServerConfig, inventoryModel: InventoryModel): Promise<void> {
  const runtimeContext: ServerRuntimeContext = {
    instanceId: randomUUID(),
    startedAt: new Date().toISOString(),
    config,
    inventorySummary: inventoryModel.summary
  };

  const client = new EapiClient();
  const slots = new EapiSlots(eapiSlotLimits(config));
  const deviceReader = new EapiDeviceReader(config, client, slots);
  const diagnostics = new DiagnosticExecutor(inventoryModel, config, new EapiDiagnosticRunner(config, client), slots);

  const server = new McpServer({
    name: APP_NAME,
    version: APP_VERSION
  });

  const registerTool = server.registerTool.bind(server) as (
    name: string,
    config: { description: string; inputSchema: unknown; annotations: ToolAnnotations },
    handler: (args: unknown, extra: { signal: AbortSignal }) => Promise<unknown>
  ) => void;

  for (const tool of buildToolDefinitions({ runtimeContext, inventoryModel, config, deviceReader, diagnostics })) {
    registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations
      },
      tool.handler as (args: unknown, extra: { signal: AbortSignal }) => Promise<unknown>
    );
  }

  const stop = (): void => {
    void server.close().catch((error: unknown) => {
      console.error(toErrorMessage(error));
      cleanup();
      process.exitCode = 1;
    });
  };
  const cleanup = (): void => {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    process.stdin.off("end", stop);
    diagnostics.close();
    slots.close();
  };
  server.server.onclose = cleanup;
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.stdin.once("end", stop);
  const transport = new StdioServerTransport();
  try {
    await server.connect(transport);
  } catch (error) {
    cleanup();
    throw error;
  }
}
