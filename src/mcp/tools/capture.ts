import { z } from "zod";
import { runCapture } from "../../capture/capture.js";
import { CAPTURE_KINDS } from "../../capture/kinds.js";
import type { ResolvedServerConfig } from "../../config/schema.js";
import type { EosDeviceReader } from "../../connection/eosDeviceReader.js";
import type { InventoryModel } from "../../inventory/types.js";
import { buildJsonToolResult } from "../toolResult.js";

// NOTE: this schema intentionally ends at `.strict()` and validates the
// devices|groups and kinds|commands requirements in runCapture. Wrapping the
// ZodObject with `.superRefine()` or `.refine()` turns it into a ZodEffects
// instance, which hides `.shape` from the MCP SDK's `normalizeObjectSchema`.
export const captureInputSchema = z
  .object({
    devices: z.array(z.string().min(1)).optional(),
    groups: z.array(z.string().min(1)).optional(),
    kinds: z.array(z.enum(CAPTURE_KINDS)).optional(),
    commands: z.array(z.string().min(1)).optional(),
    out_dir: z.string().min(1),
    label: z.string().min(1).optional()
  })
  .strict();

export async function buildCaptureToolResult(
  inventoryModel: InventoryModel,
  config: ResolvedServerConfig,
  args: z.infer<typeof captureInputSchema>,
  reader: EosDeviceReader,
  signal?: AbortSignal
) {
  const payload = await runCapture(
    inventoryModel,
    config,
    {
      ...(args.devices !== undefined ? { devices: args.devices } : {}),
      ...(args.groups !== undefined ? { groups: args.groups } : {}),
      ...(args.kinds !== undefined ? { kinds: args.kinds } : {}),
      ...(args.commands !== undefined ? { commands: args.commands } : {}),
      outDir: args.out_dir,
      ...(args.label !== undefined ? { label: args.label } : {})
    },
    reader,
    signal
  );

  return buildJsonToolResult(payload);
}
