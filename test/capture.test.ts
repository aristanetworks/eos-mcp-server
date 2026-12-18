import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CaptureManifest } from "../src/capture/capture.js";
import { runCapture } from "../src/capture/capture.js";
import { captureConfigSchema } from "../src/config/capture.js";
import { loadServerConfig } from "../src/config/loadConfig.js";
import { AppError } from "../src/core/errors.js";
import { loadInventoryModel } from "../src/inventory/loadInventory.js";
import { buildCaptureToolResult } from "../src/mcp/tools/capture.js";
import { buildConfig, mockRunShowCommands, writeTempInventory } from "./helpers.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "eos-mcp-capture-test-"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function buildFabricModel() {
  return loadInventoryModel(
    await writeTempInventory([
      "vars:",
      "  ansible_network_os: eos",
      "hosts:",
      "  leaf1:",
      "    ansible_host: 10.0.0.11",
      "  leaf2:",
      "    ansible_host: 10.0.0.12",
      "  spine1:",
      "    ansible_host: 10.0.0.21",
      "  restricted:",
      "    ansible_host: 10.0.0.99",
      "    mcp_read_allowed: false",
      "groups:",
      "  leafs:",
      "    hosts: [leaf1, leaf2]",
      "  fabric:",
      "    children: [leafs]",
      "    hosts: [spine1]",
      "  mixed_denied:",
      "    hosts: [leaf1, restricted]"
    ])
  );
}

describe("eos_capture", () => {
  it("captures allowlisted kinds across groups and devices into timestamped JSON files and manifest.json", async () => {
    const model = await buildFabricModel();
    const outDir = await makeTempDir();
    const calls: Array<{ host: string; commands: string[]; mode: string; enable?: boolean }> = [];

    const reader = {
      runShowCommands: mockRunShowCommands(async (host, commands, mode, options) => {
        calls.push({
          host: host.inventoryHostname,
          commands,
          mode,
          ...(options?.enable !== undefined ? { enable: options.enable } : {})
        });

        const cmd = commands[0] ?? "";
        if (cmd === "show version") {
          return [{ command: cmd, output_format: "json", output: { version: `4.34.3M-${host.inventoryHostname}` } }];
        }
        if (cmd === "show running-config") {
          return [{ command: cmd, output_format: "text", output: `hostname ${host.inventoryHostname}\n!\nend\n` }];
        }
        return [
          {
            command: cmd,
            output_format: "json",
            output: { host: host.inventoryHostname, command: cmd, large_marker: "RAW_PAYLOAD_DO_NOT_RETURN_INLINE" }
          }
        ];
      })
    };

    const result = await runCapture(
      model,
      buildConfig(),
      {
        devices: ["leaf1"],
        groups: ["leafs"],
        kinds: ["lldp", "interface_status", "optics", "phy", "config"],
        outDir,
        label: "cabling-check"
      },
      reader
    );

    // leaf1 was in both devices and groups; must be deduplicated to 2 hosts total
    expect(result.timed_out).toBe(false);
    expect(result.counts).toEqual({
      devices_ok: 2,
      devices_failed: 0,
      devices_unfinished: 0,
      files: 12 // 2 hosts * 6 commands (lldp=1, interface_status=1, optics=2, phy=1, config=1)
    });
    expect(result.errors).toEqual([]);
    expect(path.dirname(result.snapshot_dir)).toBe(path.join(await fs.realpath(outDir), "cabling-check"));
    expect(result.manifest_path).toBe(path.join(result.snapshot_dir, "manifest.json"));

    // Raw command output must never appear in the inline tool response
    expect(JSON.stringify(result)).not.toContain("RAW_PAYLOAD_DO_NOT_RETURN_INLINE");

    // Verify config ran in privileged text mode while other kinds ran unprivileged auto
    const configCalls = calls.filter((c) => c.commands[0] === "show running-config");
    expect(configCalls).toHaveLength(2);
    for (const c of configCalls) {
      expect(c.enable).toBe(true);
      expect(c.mode).toBe("text");
    }
    const lldpCalls = calls.filter((c) => c.commands[0] === "show lldp neighbors detail");
    expect(lldpCalls).toHaveLength(2);
    for (const c of lldpCalls) {
      expect(c.enable).toBeUndefined();
      expect(c.mode).toBe("auto");
    }

    // Verify manifest.json contents
    const manifest = JSON.parse(await fs.readFile(result.manifest_path, "utf8")) as CaptureManifest;
    expect(manifest.schema_version).toBe(1);
    expect(manifest.label).toBe("cabling-check");
    expect(manifest.timed_out).toBe(false);
    expect(manifest.requested.commands).toEqual([
      "show lldp neighbors detail",
      "show interfaces status",
      "show interfaces transceiver",
      "show interfaces transceiver dom",
      "show interfaces phy detail",
      "show running-config"
    ]);
    expect(manifest.counts).toEqual({
      devices_total: 2,
      devices_ok: 2,
      devices_failed: 0,
      devices_unfinished: 0,
      files: 12
    });
    expect(manifest.devices.map((d) => d.device)).toEqual(["leaf1", "leaf2"]);
    expect(manifest.devices.map((d) => d.eos_version)).toEqual(["4.34.3M-leaf1", "4.34.3M-leaf2"]);

    // Verify per-device JSON files exist and contain command output
    for (const device of manifest.devices) {
      expect(device.files).toHaveLength(6);
      for (const fileEntry of device.files) {
        const content = JSON.parse(await fs.readFile(path.join(result.snapshot_dir, fileEntry.path), "utf8")) as {
          device: string;
          command: string;
          output: unknown;
        };
        expect(content.device).toBe(device.device);
        expect(content.command).toBe(fileEntry.command);
        expect(content.output).toBeDefined();
      }
    }
  });

  it("piggybacks show version when explicitly requested in commands without running it twice", async () => {
    const model = await buildFabricModel();
    const outDir = await makeTempDir();
    const executedCommands: string[] = [];

    const reader = {
      runShowCommands: mockRunShowCommands(async (_host, commands) => {
        const cmd = commands[0] ?? "";
        executedCommands.push(cmd);
        return [{ command: cmd, output_format: "json", output: { version: "4.33.1F" } }];
      })
    };

    const result = await runCapture(
      model,
      buildConfig(),
      { devices: ["leaf1"], commands: ["show version"], outDir },
      reader
    );

    expect(executedCommands).toEqual(["show version"]);
    const manifest = JSON.parse(await fs.readFile(result.manifest_path, "utf8")) as CaptureManifest;
    expect(manifest.devices[0]?.eos_version).toBe("4.33.1F");
    expect(manifest.counts.files).toBe(1);
  });

  it("records per-device and per-command failures while preserving successful captures", async () => {
    const model = await buildFabricModel();
    const outDir = await makeTempDir();

    const reader = {
      runShowCommands: mockRunShowCommands(async (host, commands) => {
        const cmd = commands[0] ?? "";
        if (cmd === "show version") {
          return [{ command: cmd, output_format: "json", output: { version: "4.34.3M" } }];
        }
        if (host.inventoryHostname === "leaf2" && cmd === "show interfaces phy detail") {
          throw new AppError("eapi_command_failed", "Unsupported command on cEOS");
        }
        return [{ command: cmd, output_format: "json", output: { ok: true } }];
      })
    };

    const result = await runCapture(
      model,
      buildConfig(),
      { groups: ["leafs"], kinds: ["lldp", "phy"], outDir, label: "partial-test" },
      reader
    );

    expect(result.counts).toEqual({
      devices_ok: 1,
      devices_failed: 1,
      devices_unfinished: 0,
      files: 3
    });
    expect(result.errors).toEqual([
      {
        device: "leaf2",
        command: "show interfaces phy detail",
        error: "Unsupported command on cEOS"
      }
    ]);

    const manifest = JSON.parse(await fs.readFile(result.manifest_path, "utf8")) as CaptureManifest;
    const leaf2 = manifest.devices.find((d) => d.device === "leaf2");
    expect(leaf2?.status).toBe("failed");
    expect(leaf2?.files).toHaveLength(1);
    expect(leaf2?.errors).toHaveLength(1);
  });

  it("enforces read-only mode by rejecting non-show commands, metacharacters, and unsafe event-monitor SQL", async () => {
    const model = await buildFabricModel();
    const outDir = await makeTempDir();
    const reader = { runShowCommands: vi.fn() };

    const badCommands: Array<[string, string]> = [
      ["configure terminal", "show_command_invalid"],
      ["write memory", "show_command_invalid"],
      ["reload now", "show_command_invalid"],
      ["bash ls /", "show_command_invalid"],
      ["show version | redirect flash:out.txt", "eos_input_invalid"],
      ["show event-monitor sqlite ATTACH DATABASE '/mnt/flash/x.db' AS x", "event_monitor_sqlite_rejected"]
    ];

    for (const [cmd, expectedCode] of badCommands) {
      await expect(
        runCapture(model, buildConfig(), { devices: ["leaf1"], commands: [cmd], outDir }, reader)
      ).rejects.toMatchObject({ code: expectedCode });
    }
    expect(reader.runShowCommands).not.toHaveBeenCalled();
  });

  it("fails closed when any target host is denied read access or unknown", async () => {
    const model = await buildFabricModel();
    const outDir = await makeTempDir();
    const reader = { runShowCommands: vi.fn() };

    await expect(
      runCapture(model, buildConfig(), { groups: ["mixed_denied"], kinds: ["lldp"], outDir }, reader)
    ).rejects.toMatchObject({ code: "policy_denied" });

    await expect(
      runCapture(model, buildConfig(), { devices: ["10.0.0.11"], kinds: ["lldp"], outDir }, reader)
    ).rejects.toMatchObject({ code: "target_not_found" });

    await expect(
      runCapture(model, buildConfig(), { groups: ["nonexistent"], kinds: ["lldp"], outDir }, reader)
    ).rejects.toMatchObject({ code: "target_not_found" });

    expect(reader.runShowCommands).not.toHaveBeenCalled();
  });

  it("blocks path traversal in out_dir and label, and enforces capture.allowedOutDirs including symlinks", async () => {
    const model = await buildFabricModel();
    const baseDir = await makeTempDir();
    const allowedDir = path.join(baseDir, "allowed");
    const outsideDir = path.join(baseDir, "outside");
    await fs.mkdir(allowedDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    const symlinkPath = path.join(allowedDir, "escape-link");
    await fs.symlink(outsideDir, symlinkPath);

    const reader = { runShowCommands: vi.fn() };

    await expect(
      runCapture(model, buildConfig(), { devices: ["leaf1"], kinds: ["lldp"], outDir: `${baseDir}/../escape` }, reader)
    ).rejects.toMatchObject({ code: "capture_out_dir_invalid" });

    await expect(
      runCapture(model, buildConfig(), { devices: ["leaf1"], kinds: ["lldp"], outDir: `${baseDir}\0bad` }, reader)
    ).rejects.toMatchObject({ code: "capture_out_dir_invalid" });

    await expect(
      runCapture(model, buildConfig(), { devices: ["leaf1"], kinds: ["lldp"], outDir: allowedDir, label: "../escape" }, reader)
    ).rejects.toMatchObject({ code: "capture_label_invalid" });

    await expect(
      runCapture(model, buildConfig(), { devices: ["leaf1"], kinds: ["lldp"], outDir: allowedDir, label: "a/b" }, reader)
    ).rejects.toMatchObject({ code: "capture_label_invalid" });

    const restrictedConfig = buildConfig({
      capture: captureConfigSchema.parse({ allowedOutDirs: [allowedDir] })
    });

    // Direct outside path denied
    await expect(
      runCapture(model, restrictedConfig, { devices: ["leaf1"], kinds: ["lldp"], outDir: outsideDir }, reader)
    ).rejects.toMatchObject({ code: "capture_out_dir_denied" });

    // Symlink inside allowedDir pointing outside denied
    await expect(
      runCapture(model, restrictedConfig, { devices: ["leaf1"], kinds: ["lldp"], outDir: path.join(symlinkPath, "sub") }, reader)
    ).rejects.toMatchObject({ code: "capture_out_dir_denied" });

    // Pre-existing symlink at out_dir/<label> pointing outside out_dir must be denied
    await expect(
      runCapture(model, restrictedConfig, { devices: ["leaf1"], kinds: ["lldp"], outDir: allowedDir, label: "escape-link" }, reader)
    ).rejects.toMatchObject({ code: "capture_out_dir_denied" });

    await expect(
      runCapture(model, buildConfig(), { devices: ["leaf1"], kinds: ["lldp"], outDir: allowedDir, label: "escape-link" }, reader)
    ).rejects.toMatchObject({ code: "capture_out_dir_denied" });

    expect(await fs.readdir(outsideDir)).toEqual([]);
    expect(reader.runShowCommands).not.toHaveBeenCalled();
  });

  it("keeps partial results on timeout and marks unfinished devices in manifest.json", async () => {
    const model = await buildFabricModel();
    const outDir = await makeTempDir();

    const reader = {
      runShowCommands: mockRunShowCommands(async (host, commands) => {
        const cmd = commands[0] ?? "";
        if (host.inventoryHostname === "leaf2") {
          // Hang until timeout aborts
          return await new Promise(() => undefined);
        }
        if (cmd === "show version") {
          return [{ command: cmd, output_format: "json", output: { version: "4.34.3M" } }];
        }
        return [{ command: cmd, output_format: "json", output: { lldpNeighbors: [] } }];
      })
    };

    const config = buildConfig({
      capture: captureConfigSchema.parse({
        fanOut: 2,
        overallOperationTimeoutMs: 60
      })
    });

    const result = await runCapture(
      model,
      config,
      { groups: ["leafs"], kinds: ["lldp"], outDir, label: "timeout-test" },
      reader
    );

    expect(result.timed_out).toBe(true);
    expect(result.counts.devices_ok).toBe(1);
    expect(result.counts.devices_unfinished).toBe(1);
    expect(result.counts.files).toBe(1);

    const manifest = JSON.parse(await fs.readFile(result.manifest_path, "utf8")) as CaptureManifest;
    expect(manifest.timed_out).toBe(true);
    expect(manifest.devices.find((d) => d.device === "leaf1")?.status).toBe("ok");
    expect(manifest.devices.find((d) => d.device === "leaf2")?.status).toBe("unfinished");
  });

  it("rejects with operation_aborted when caller cancels via AbortSignal", async () => {
    const model = await buildFabricModel();
    const outDir = await makeTempDir();
    const controller = new AbortController();
    controller.abort();

    const reader = { runShowCommands: vi.fn() };

    await expect(
      runCapture(model, buildConfig(), { devices: ["leaf1"], kinds: ["lldp"], outDir }, reader, controller.signal)
    ).rejects.toMatchObject({ code: "operation_aborted" });
  });

  it("uses capture-specific target and command limits separate from interactive read limits", async () => {
    const model = await buildFabricModel();
    const outDir = await makeTempDir();
    const reader = {
      runShowCommands: mockRunShowCommands(async (_host, commands) => [
        { command: commands[0] ?? "", output_format: "json", output: { version: "4.34.3M" } }
      ])
    };

    // Interactive limits are 1 target and 1 command, but capture limits allow 3 targets and 5 commands
    const config = buildConfig({
      maxReadTargets: 1,
      maxShowCommandsPerRequest: 1,
      capture: captureConfigSchema.parse({
        maxTargets: 3,
        maxCommandsPerRequest: 5
      })
    });

    const result = await runCapture(
      model,
      config,
      { groups: ["fabric"], kinds: ["lldp", "interface_status"], outDir },
      reader
    );
    expect(result.counts.devices_ok).toBe(3);
    expect(result.counts.files).toBe(6);

    // Exceeding capture.maxTargets fails with capture_target_limit_exceeded
    const tinyTargetConfig = buildConfig({
      capture: captureConfigSchema.parse({ maxTargets: 2 })
    });
    await expect(
      runCapture(model, tinyTargetConfig, { groups: ["fabric"], kinds: ["lldp"], outDir }, reader)
    ).rejects.toMatchObject({ code: "capture_target_limit_exceeded" });

    // Exceeding capture.maxCommandsPerRequest fails with capture_command_limit_exceeded
    const tinyCmdConfig = buildConfig({
      capture: captureConfigSchema.parse({ maxCommandsPerRequest: 1 })
    });
    await expect(
      runCapture(model, tinyCmdConfig, { devices: ["leaf1"], kinds: ["optics"], outDir }, reader)
    ).rejects.toMatchObject({ code: "capture_command_limit_exceeded" });
  });

  it("truncates inline errors when response would exceed maxResponseSizeBytes while keeping full errors in manifest.json", async () => {
    const model = await buildFabricModel();
    const outDir = await makeTempDir();

    const reader = {
      runShowCommands: mockRunShowCommands(async (_host, commands) => {
        if (commands[0] === "show version") {
          return [{ command: "show version", output_format: "json", output: { version: "4.34.3M" } }];
        }
        throw new AppError("eapi_command_failed", "E".repeat(400));
      })
    };

    const config = buildConfig({ maxResponseSizeBytes: 600 });
    const result = await runCapture(
      model,
      config,
      { groups: ["fabric"], kinds: ["lldp", "interface_status"], outDir },
      reader
    );

    expect(result.errors_truncated).toBe(true);
    expect(result.total_errors).toBe(6);
    expect(result.errors.length).toBeLessThan(6);

    const manifest = JSON.parse(await fs.readFile(result.manifest_path, "utf8")) as CaptureManifest;
    expect(manifest.errors).toHaveLength(6);
  });

  it("validates MCP tool inputs and loads capture config from YAML", async () => {
    const model = await buildFabricModel();
    const outDir = await makeTempDir();
    const reader = { runShowCommands: vi.fn() };

    await expect(
      buildCaptureToolResult(model, buildConfig(), { kinds: ["lldp"], out_dir: outDir }, reader)
    ).rejects.toMatchObject({ code: "capture_targets_missing" });

    await expect(
      buildCaptureToolResult(model, buildConfig(), { devices: ["leaf1"], out_dir: outDir }, reader)
    ).rejects.toMatchObject({ code: "capture_commands_missing" });

    const configDir = await makeTempDir();
    const configPath = path.join(configDir, "config.yaml");
    await fs.writeFile(
      configPath,
      [
        "version: 1",
        "capture:",
        "  fanOut: 64",
        "  maxTargets: 2000",
        "  maxCommandsPerRequest: 15",
        "  overallOperationTimeoutMs: 120000",
        "  allowedOutDirs:",
        "    - ./snapshots"
      ].join("\n"),
      "utf8"
    );

    const loaded = await loadServerConfig({ command: "serve", configPath });
    expect(loaded.capture.fanOut).toBe(64);
    expect(loaded.capture.maxTargets).toBe(2000);
    expect(loaded.capture.maxCommandsPerRequest).toBe(15);
    expect(loaded.capture.overallOperationTimeoutMs).toBe(120_000);
    expect(loaded.capture.allowedOutDirs).toEqual([path.resolve(configDir, "snapshots")]);
  });
});
