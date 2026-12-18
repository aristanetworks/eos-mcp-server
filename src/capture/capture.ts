import fs from "node:fs/promises";
import path from "node:path";
import type { ResolvedServerConfig } from "../config/schema.js";
import type { EosDeviceReader } from "../connection/eosDeviceReader.js";
import { AppError, toErrorMessage } from "../core/errors.js";
import type { EosCommandResult } from "../eapi/types.js";
import { InventoryResolutionError } from "../inventory/resolveTarget.js";
import type { InventoryHostModel, InventoryModel } from "../inventory/types.js";
import { prettyJson } from "../utils/json.js";
import { readString } from "../utils/value.js";
import { resolveCaptureCommands, type CaptureCommandSpec, type CaptureKind } from "./kinds.js";
import {
  assertPathInside,
  buildCaptureFileName,
  formatTimestampSlug,
  resolveCaptureOutDir,
  resolveCaptureSnapshotDir,
  validateCaptureLabel
} from "./paths.js";

export interface CaptureOptions {
  devices?: string[];
  groups?: string[];
  kinds?: CaptureKind[];
  commands?: string[];
  outDir: string;
  label?: string;
}

export interface CaptureErrorEntry {
  device: string;
  command: string;
  error: string;
}

export interface CaptureManifestFile {
  command: string;
  kind: CaptureKind | null;
  path: string;
  captured_at: string;
  output_format: EosCommandResult["output_format"];
}

export interface CaptureManifestDevice {
  device: string;
  resolved_endpoint: string;
  status: "ok" | "failed" | "unfinished";
  eos_version: string | null;
  started_at: string | null;
  completed_at: string | null;
  files: CaptureManifestFile[];
  errors: CaptureErrorEntry[];
}

export interface CaptureManifest {
  schema_version: 1;
  label: string;
  captured_at: string;
  completed_at: string;
  timed_out: boolean;
  snapshot_dir: string;
  requested: {
    devices: string[];
    groups: string[];
    kinds: CaptureKind[];
    commands: string[];
  };
  counts: {
    devices_total: number;
    devices_ok: number;
    devices_failed: number;
    devices_unfinished: number;
    files: number;
  };
  devices: CaptureManifestDevice[];
  errors: CaptureErrorEntry[];
}

export interface CaptureResult {
  snapshot_dir: string;
  manifest_path: string;
  captured_at: string;
  timed_out: boolean;
  counts: {
    devices_ok: number;
    devices_failed: number;
    devices_unfinished: number;
    files: number;
  };
  errors: CaptureErrorEntry[];
  errors_truncated?: true;
  total_errors?: number;
}

export async function runCapture(
  model: InventoryModel,
  config: ResolvedServerConfig,
  options: CaptureOptions,
  reader: EosDeviceReader,
  callerSignal?: AbortSignal
): Promise<CaptureResult> {
  const resolvedHosts = resolveCaptureTargets(model, config, options.devices, options.groups);
  const commandSpecs = resolveCaptureCommands(config, options.kinds, options.commands);
  const label = validateCaptureLabel(options.label);
  const resolvedOutDir = await resolveCaptureOutDir(options.outDir, config.capture.allowedOutDirs);

  const capturedAt = new Date().toISOString();
  const timestampSlug = formatTimestampSlug(capturedAt);
  const snapshotDir = await resolveCaptureSnapshotDir(resolvedOutDir, label, timestampSlug);

  await fs.mkdir(snapshotDir, { recursive: true });

  const controller = new AbortController();
  let timedOut = false;
  let callerAborted = false;

  const onCallerAbort = (): void => {
    callerAborted = true;
    controller.abort(new AppError("operation_aborted", "eos_capture was cancelled"));
  };
  callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
  if (callerSignal?.aborted) {
    onCallerAbort();
  }

  const timeoutHandle = setTimeout(() => {
    if (!callerAborted) {
      timedOut = true;
      controller.abort(
        new AppError(
          "operation_timeout",
          `eos_capture exceeded capture.overallOperationTimeoutMs ${config.capture.overallOperationTimeoutMs}`
        )
      );
    }
  }, config.capture.overallOperationTimeoutMs);

  const deviceResults: Array<CaptureManifestDevice | undefined> = new Array<CaptureManifestDevice | undefined>(
    resolvedHosts.length
  );

  try {
    let nextIndex = 0;
    const workerCount = Math.min(Math.max(config.capture.fanOut, 1), resolvedHosts.length);

    const runWorker = async (): Promise<void> => {
      while (nextIndex < resolvedHosts.length) {
        if (controller.signal.aborted) {
          return;
        }
        const currentIndex = nextIndex;
        nextIndex += 1;
        const host = resolvedHosts[currentIndex];
        if (host === undefined) {
          continue;
        }
        deviceResults[currentIndex] = await captureDevice(
          host,
          commandSpecs,
          snapshotDir,
          reader,
          controller.signal,
          () => timedOut
        );
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  } finally {
    clearTimeout(timeoutHandle);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }

  if (callerAborted) {
    throw new AppError("operation_aborted", "eos_capture was cancelled");
  }

  const completedAt = new Date().toISOString();
  const finalizedDevices: CaptureManifestDevice[] = resolvedHosts.map((host, index) => {
    const existing = deviceResults[index];
    if (existing !== undefined) {
      return existing;
    }
    return {
      device: host.inventoryHostname,
      resolved_endpoint: host.resolvedEndpoint,
      status: "unfinished",
      eos_version: null,
      started_at: null,
      completed_at: null,
      files: [],
      errors: commandSpecs.map((spec) => ({
        device: host.inventoryHostname,
        command: spec.command,
        error: "Capture timed out before device was started"
      }))
    };
  });

  const allErrors = finalizedDevices.flatMap((device) => device.errors);
  const devicesOk = finalizedDevices.filter((device) => device.status === "ok").length;
  const devicesFailed = finalizedDevices.filter((device) => device.status === "failed").length;
  const devicesUnfinished = finalizedDevices.filter((device) => device.status === "unfinished").length;
  const totalFiles = finalizedDevices.reduce((sum, device) => sum + device.files.length, 0);

  const manifest: CaptureManifest = {
    schema_version: 1,
    label,
    captured_at: capturedAt,
    completed_at: completedAt,
    timed_out: timedOut,
    snapshot_dir: snapshotDir,
    requested: {
      devices: [...(options.devices ?? [])],
      groups: [...(options.groups ?? [])],
      kinds: [...(options.kinds ?? [])],
      commands: commandSpecs.map((spec) => spec.command)
    },
    counts: {
      devices_total: finalizedDevices.length,
      devices_ok: devicesOk,
      devices_failed: devicesFailed,
      devices_unfinished: devicesUnfinished,
      files: totalFiles
    },
    devices: finalizedDevices,
    errors: allErrors
  };

  const manifestPath = path.join(snapshotDir, "manifest.json");
  assertPathInside(snapshotDir, manifestPath, "capture_out_dir_invalid");
  await fs.writeFile(manifestPath, prettyJson(manifest), "utf8");

  return buildBoundedCaptureResult(
    {
      snapshot_dir: snapshotDir,
      manifest_path: manifestPath,
      captured_at: capturedAt,
      timed_out: timedOut,
      counts: {
        devices_ok: devicesOk,
        devices_failed: devicesFailed,
        devices_unfinished: devicesUnfinished,
        files: totalFiles
      },
      errors: allErrors
    },
    config.maxResponseSizeBytes
  );
}

export function resolveCaptureTargets(
  model: InventoryModel,
  config: ResolvedServerConfig,
  devices: readonly string[] | undefined,
  groups: readonly string[] | undefined
): InventoryHostModel[] {
  const hasDevices = devices !== undefined && devices.length > 0;
  const hasGroups = groups !== undefined && groups.length > 0;

  if (!hasDevices && !hasGroups) {
    throw new AppError(
      "capture_targets_missing",
      "eos_capture requires at least one entry in devices or groups"
    );
  }

  const resolvedHosts: InventoryHostModel[] = [];
  const seenHosts = new Set<string>();

  if (devices !== undefined) {
    for (const deviceName of devices) {
      const host = model.hostMap.get(deviceName);
      if (host === undefined) {
        throw new InventoryResolutionError("target_not_found", `Unknown inventory device ${deviceName}`);
      }
      if (!seenHosts.has(host.inventoryHostname)) {
        seenHosts.add(host.inventoryHostname);
        resolvedHosts.push(host);
      }
    }
  }

  if (groups !== undefined) {
    for (const groupName of groups) {
      const group = model.groupMap.get(groupName);
      if (group === undefined) {
        throw new InventoryResolutionError("target_not_found", `Unknown inventory group ${groupName}`);
      }
      if (group.resolvedHosts.length === 0) {
        throw new InventoryResolutionError("no_eligible_targets", `Group ${groupName} resolved to zero hosts`);
      }
      for (const hostName of group.resolvedHosts) {
        const host = model.hostMap.get(hostName);
        if (host === undefined) {
          throw new InventoryResolutionError(
            "target_resolution_failed",
            `Resolved host ${hostName} is missing from inventory host map`
          );
        }
        if (!seenHosts.has(host.inventoryHostname)) {
          seenHosts.add(host.inventoryHostname);
          resolvedHosts.push(host);
        }
      }
    }
  }

  const deniedHosts = resolvedHosts
    .filter((host) => !host.eligible || !host.readAllowed)
    .map((host) => host.inventoryHostname);

  if (deniedHosts.length > 0) {
    throw new InventoryResolutionError(
      "policy_denied",
      `Policy denied: capture targets include host(s) not permitted for read operations: ${deniedHosts.sort().join(", ")}`
    );
  }

  if (resolvedHosts.length > config.capture.maxTargets) {
    throw new AppError(
      "capture_target_limit_exceeded",
      `Capture target count ${resolvedHosts.length} exceeds configured capture.maxTargets ${config.capture.maxTargets}`
    );
  }

  return resolvedHosts;
}

async function captureDevice(
  host: InventoryHostModel,
  commandSpecs: readonly CaptureCommandSpec[],
  snapshotDir: string,
  reader: EosDeviceReader,
  signal: AbortSignal,
  isTimedOut: () => boolean
): Promise<CaptureManifestDevice> {
  const startedAt = new Date().toISOString();
  const files: CaptureManifestFile[] = [];
  const errors: CaptureErrorEntry[] = [];
  let eosVersion: string | null = null;
  let unfinished = false;

  const hasExplicitShowVersion = commandSpecs.some((spec) => spec.command.toLowerCase() === "show version");

  if (!hasExplicitShowVersion) {
    if (signal.aborted) {
      unfinished = true;
    } else {
      try {
        const versionResults = await raceWithAbort(
          reader.runShowCommands(host, ["show version"], "json", { signal }),
          signal
        );
        eosVersion = extractEosVersion(versionResults[0]);
      } catch {
        if (signal.aborted && isTimedOut()) {
          unfinished = true;
        }
      }
    }
  }

  for (const spec of commandSpecs) {
    if (unfinished || signal.aborted) {
      unfinished = true;
      errors.push({
        device: host.inventoryHostname,
        command: spec.command,
        error: "Capture timed out before command completed"
      });
      continue;
    }

    try {
      const results = await raceWithAbort(
        reader.runShowCommands(host, [spec.command], spec.outputFormat, {
          signal,
          ...(spec.enable ? { enable: true } : {})
        }),
        signal
      );

      const firstResult = results[0];
      if (firstResult === undefined) {
        throw new AppError("capture_empty_result", `No command result returned for "${spec.command}"`);
      }

      if (spec.command.toLowerCase() === "show version" && eosVersion === null) {
        eosVersion = extractEosVersion(firstResult);
      }

      const commandCapturedAt = new Date().toISOString();
      const fileName = buildCaptureFileName(
        host.inventoryHostname,
        spec.command,
        formatTimestampSlug(commandCapturedAt)
      );
      const filePath = path.join(snapshotDir, fileName);
      assertPathInside(snapshotDir, filePath, "capture_out_dir_invalid");

      const filePayload = {
        device: host.inventoryHostname,
        resolved_endpoint: host.resolvedEndpoint,
        command: spec.command,
        kind: spec.kind,
        captured_at: commandCapturedAt,
        output_format: firstResult.output_format,
        output: firstResult.output
      };

      await fs.writeFile(filePath, prettyJson(filePayload), "utf8");
      files.push({
        command: spec.command,
        kind: spec.kind,
        path: fileName,
        captured_at: commandCapturedAt,
        output_format: firstResult.output_format
      });
    } catch (error) {
      if (signal.aborted && isTimedOut()) {
        unfinished = true;
        errors.push({
          device: host.inventoryHostname,
          command: spec.command,
          error: "Capture timed out before command completed"
        });
      } else {
        errors.push({
          device: host.inventoryHostname,
          command: spec.command,
          error: toErrorMessage(error)
        });
      }
    }
  }

  const status: CaptureManifestDevice["status"] = unfinished
    ? "unfinished"
    : errors.length > 0
      ? "failed"
      : "ok";

  return {
    device: host.inventoryHostname,
    resolved_endpoint: host.resolvedEndpoint,
    status,
    eos_version: eosVersion,
    started_at: startedAt,
    completed_at: unfinished ? null : new Date().toISOString(),
    files,
    errors
  };
}

function extractEosVersion(result: EosCommandResult | undefined): string | null {
  const output = result?.output;
  if (typeof output !== "object" || output === null) {
    return null;
  }
  const version = readString((output as Record<string, unknown>).version);
  return version ?? null;
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new AppError("operation_aborted", "Operation aborted"));
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(signal.reason instanceof Error ? signal.reason : new AppError("operation_aborted", "Operation aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

function buildBoundedCaptureResult(result: CaptureResult, maxResponseSizeBytes: number): CaptureResult {
  if (Buffer.byteLength(JSON.stringify(result), "utf8") <= maxResponseSizeBytes) {
    return result;
  }

  const totalErrors = result.errors.length;
  let low = 0;
  let high = totalErrors;
  let bestCount = 0;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate: CaptureResult = {
      ...result,
      errors: result.errors.slice(0, mid),
      errors_truncated: true,
      total_errors: totalErrors
    };
    if (Buffer.byteLength(JSON.stringify(candidate), "utf8") <= maxResponseSizeBytes) {
      bestCount = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return {
    ...result,
    errors: result.errors.slice(0, bestCount),
    errors_truncated: true,
    total_errors: totalErrors
  };
}
