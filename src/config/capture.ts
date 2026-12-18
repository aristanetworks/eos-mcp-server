import { z } from "zod";

// Node timers must not overflow into an effectively immediate timeout.
const MAX_TIMER_MS = 2_147_483_647;
const positiveInteger = z.number().int().positive().max(MAX_TIMER_MS);

export const captureConfigSchema = z
  .object({
    /** Hosts contacted concurrently during an eos_capture run, separate from interactive readFanOut. */
    fanOut: positiveInteger.default(32),
    /** Maximum resolved hosts in a single eos_capture call, separate from interactive maxReadTargets. */
    maxTargets: positiveInteger.default(5000),
    /** Maximum expanded commands in a single eos_capture call, separate from interactive maxShowCommandsPerRequest. */
    maxCommandsPerRequest: positiveInteger.default(20),
    /** Overall deadline for a single eos_capture run; partial results are kept when it expires. */
    overallOperationTimeoutMs: positiveInteger.default(300_000),
    /** Optional allowlist of base directories that out_dir must resolve within. */
    allowedOutDirs: z.array(z.string().min(1)).optional()
  })
  .strict();

export type CaptureConfig = z.infer<typeof captureConfigSchema>;
