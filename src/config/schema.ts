import { z } from "zod";
import { PRIVILEGED_SHOW_COMMANDS } from "../show/privilegedShow.js";
import { captureConfigSchema } from "./capture.js";
import { diagnosticsConfigSchema } from "./diagnostics.js";

const eapiVersionSchema = z.union([z.literal(1), z.literal("latest")]);
/** A subset of the built-in Privileged Show Commands: operators may narrow the list, never widen it (ADR 0011). */
const privilegedShowCommandsSchema = z
  .array(z.enum(PRIVILEGED_SHOW_COMMANDS))
  .refine((commands) => new Set(commands).size === commands.length, { message: "Duplicate privileged show commands are not allowed" });

export const serverConfigFileSchema = z
  .object({
    version: z.literal(1).optional(),
    capture: captureConfigSchema.optional(),
    diagnostics: diagnosticsConfigSchema.optional(),
    inventory: z.string().min(1).optional(),
    actor: z.string().min(1).optional(),
    logFile: z.string().min(1).optional(),
    caFile: z.string().min(1).optional(),
    readTimeoutMs: z.number().int().positive().optional(),
    overallOperationTimeoutMs: z.number().int().positive().optional(),
    deviceConcurrency: z.number().int().positive().optional(),
    readFanOut: z.number().int().positive().optional(),
    maxReadTargets: z.number().int().positive().optional(),
    maxShowCommandsPerRequest: z.number().int().positive().optional(),
    maxLoggingMessagesPerRequest: z.number().int().positive().max(9999).optional(),
    maxResponseSizeBytes: z.number().int().positive().optional(),
    eapiVersion: eapiVersionSchema.optional(),
    secretEnvPrefixes: z.array(z.string().min(1)).optional(),
    privilegedShowCommands: privilegedShowCommandsSchema.optional(),
    defaultConnection: z
      .object({
        ansibleUser: z.string().min(1).optional(),
        ansibleHttpapiPort: z.number().int().positive().optional(),
        mcpValidateCerts: z.boolean().optional(),
        mcpPasswordEnv: z.string().min(1).optional()
      })
      .optional()
  })
  .strict();

export const resolvedServerConfigSchema = z
  .object({
    configPath: z.string().min(1).optional(),
    capture: captureConfigSchema.default({}),
    diagnostics: diagnosticsConfigSchema.default({}),
    inventoryPath: z.string().min(1).optional(),
    actor: z.string().min(1).optional(),
    logFile: z.string().min(1).optional(),
    caFile: z.string().min(1).optional(),
    readTimeoutMs: z.number().int().positive().default(10_000),
    overallOperationTimeoutMs: z.number().int().positive().optional(),
    /** eAPI slots one host may hold across all calls, reads and diagnostics (ADR 0009). */
    deviceConcurrency: z.number().int().positive().default(3),
    /** Hosts one read call contacts at once. */
    readFanOut: z.number().int().positive().default(10),
    maxReadTargets: z.number().int().positive().default(50),
    maxShowCommandsPerRequest: z.number().int().positive().default(5),
    maxLoggingMessagesPerRequest: z.number().int().positive().max(9999).default(1000),
    maxResponseSizeBytes: z.number().int().positive().default(1_048_576),
    eapiVersion: eapiVersionSchema.default("latest"),
    secretEnvPrefixes: z.array(z.string().min(1)).default(["EOS_MCP_"]),
    /** Built-in privileged show commands eos_run_show may run in privileged mode; operators may narrow, never widen (ADR 0011). */
    privilegedShowCommands: privilegedShowCommandsSchema.default([...PRIVILEGED_SHOW_COMMANDS]),
    defaultConnection: z
      .object({
        ansibleUser: z.string().min(1).optional(),
        ansibleHttpapiPort: z.number().int().positive().optional(),
        mcpValidateCerts: z.boolean().optional(),
        mcpPasswordEnv: z.string().min(1).optional()
      })
      .default({})
  })
  .superRefine((config, context) => {
    if (config.diagnostics.deviceConcurrency > config.deviceConcurrency) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["diagnostics", "deviceConcurrency"],
        message: "Must not exceed the top-level deviceConcurrency, which covers reads and diagnostics together"
      });
    }
  });

export type ServerConfigFile = z.infer<typeof serverConfigFileSchema>;
export type ResolvedServerConfig = z.infer<typeof resolvedServerConfigSchema>;
