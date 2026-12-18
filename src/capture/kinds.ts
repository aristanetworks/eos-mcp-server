import type { ResolvedServerConfig } from "../config/schema.js";
import { AppError } from "../core/errors.js";
import { normalizeShowCommand } from "../eapi/commands.js";
import { normalizeEventMonitorSqlCommand } from "../show/eventMonitorSql.js";
import { isPrivilegedShowCommand } from "../show/privilegedShow.js";

export const CAPTURE_KINDS = [
  "lldp",
  "interface_status",
  "optics",
  "phy",
  "config"
] as const;

export type CaptureKind = (typeof CAPTURE_KINDS)[number];

export interface CaptureCommandSpec {
  command: string;
  kind: CaptureKind | null;
  outputFormat: "auto" | "text";
  enable: boolean;
}

interface KindDefinition {
  commands: readonly string[];
  outputFormat: "auto" | "text";
  enable: boolean;
}

export const CAPTURE_KIND_DEFINITIONS: Record<CaptureKind, KindDefinition> = {
  lldp: {
    commands: ["show lldp neighbors detail"],
    outputFormat: "auto",
    enable: false
  },
  interface_status: {
    commands: ["show interfaces status"],
    outputFormat: "auto",
    enable: false
  },
  optics: {
    commands: [
      "show interfaces transceiver",
      "show interfaces transceiver dom"
    ],
    outputFormat: "auto",
    enable: false
  },
  phy: {
    commands: ["show interfaces phy detail"],
    outputFormat: "auto",
    enable: false
  },
  config: {
    commands: ["show running-config"],
    outputFormat: "text",
    enable: true
  }
};

export function resolveCaptureCommands(
  config: ResolvedServerConfig,
  kinds: readonly CaptureKind[] | undefined,
  commands: readonly string[] | undefined
): CaptureCommandSpec[] {
  const hasKinds = kinds !== undefined && kinds.length > 0;
  const hasCommands = commands !== undefined && commands.length > 0;

  if (!hasKinds && !hasCommands) {
    throw new AppError(
      "capture_commands_missing",
      "eos_capture requires at least one entry in kinds or commands"
    );
  }

  const specs: CaptureCommandSpec[] = [];
  const seen = new Set<string>();

  if (kinds !== undefined) {
    for (const kind of kinds) {
      const def = CAPTURE_KIND_DEFINITIONS[kind];
      for (const command of def.commands) {
        const key = command.toLowerCase();
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        specs.push({
          command,
          kind,
          outputFormat: def.outputFormat,
          enable: def.enable
        });
      }
    }
  }

  if (commands !== undefined) {
    for (const rawCommand of commands) {
      const normalized = normalizeEventMonitorSqlCommand(rawCommand) ?? normalizeShowCommand(rawCommand);
      const key = normalized.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const privileged = isPrivilegedShowCommand(normalized, config.privilegedShowCommands);
      specs.push({
        command: normalized,
        kind: null,
        outputFormat: privileged ? "text" : "auto",
        enable: privileged
      });
    }
  }

  if (specs.length > config.capture.maxCommandsPerRequest) {
    throw new AppError(
      "capture_command_limit_exceeded",
      `Capture command count ${specs.length} exceeds configured capture.maxCommandsPerRequest ${config.capture.maxCommandsPerRequest}`
    );
  }

  return specs;
}
