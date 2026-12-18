import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../core/errors.js";
import { CONTROL_CHARACTER_PATTERN } from "../eapi/commands.js";

const DEFAULT_CAPTURE_LABEL = "capture";
const SAFE_LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_SLUG_SEGMENT_LENGTH = 48;

export function validateCaptureLabel(label: string | undefined): string {
  if (label === undefined) {
    return DEFAULT_CAPTURE_LABEL;
  }

  const trimmed = label.trim();
  if (trimmed.length === 0 || trimmed === "." || trimmed === ".." || !SAFE_LABEL_PATTERN.test(trimmed)) {
    throw new AppError(
      "capture_label_invalid",
      `Invalid capture label "${label}": must match ${SAFE_LABEL_PATTERN.source} and contain no path separators`
    );
  }

  return trimmed;
}

export async function resolveCaptureOutDir(
  outDir: string,
  allowedOutDirs: readonly string[] | undefined
): Promise<string> {
  const trimmed = outDir.trim();
  if (trimmed.length === 0 || CONTROL_CHARACTER_PATTERN.test(trimmed)) {
    throw new AppError("capture_out_dir_invalid", "out_dir must be a non-empty path without control characters");
  }

  const rawSegments = trimmed.split(/[\\/]/);
  if (rawSegments.includes("..")) {
    throw new AppError("capture_out_dir_invalid", "out_dir must not contain '..' path traversal segments");
  }

  const resolved = path.resolve(trimmed);
  if (path.parse(resolved).root === resolved) {
    throw new AppError("capture_out_dir_invalid", "out_dir must not point to the filesystem root");
  }

  const canonicalOutDir = await canonicalizeTargetPath(resolved);

  if (allowedOutDirs !== undefined && allowedOutDirs.length > 0) {
    let permitted = false;
    for (const allowedDir of allowedOutDirs) {
      const canonicalAllowed = await canonicalizeTargetPath(path.resolve(allowedDir));
      if (isSameOrInside(canonicalAllowed, canonicalOutDir)) {
        permitted = true;
        break;
      }
    }

    if (!permitted) {
      throw new AppError(
        "capture_out_dir_denied",
        `out_dir "${outDir}" is outside the configured capture.allowedOutDirs`
      );
    }
  }

  return canonicalOutDir;
}

export async function resolveCaptureSnapshotDir(
  resolvedOutDir: string,
  label: string,
  timestampSlug: string
): Promise<string> {
  const candidate = path.join(resolvedOutDir, label, timestampSlug);
  assertPathInside(resolvedOutDir, candidate, "capture_out_dir_invalid");

  const canonicalSnapshotDir = await canonicalizeTargetPath(candidate);
  if (!isStrictlyInside(resolvedOutDir, canonicalSnapshotDir)) {
    throw new AppError(
      "capture_out_dir_denied",
      `Snapshot directory for label "${label}" resolves outside out_dir`
    );
  }

  return canonicalSnapshotDir;
}

export function formatTimestampSlug(isoTimestamp: string): string {
  return isoTimestamp.replace(/[:.]/g, "-");
}

export function buildCaptureFileName(device: string, command: string, timestampSlug: string): string {
  const deviceSlug = sanitizeSlug(device);
  const commandSlug = sanitizeSlug(command);
  const digest = createHash("sha256").update(`${device}\0${command}`).digest("hex").slice(0, 8);
  return `${deviceSlug}__${commandSlug}__${digest}__${timestampSlug}.json`;
}

export function assertPathInside(parentDir: string, candidatePath: string, code: string): void {
  const resolvedParent = path.resolve(parentDir);
  const resolvedCandidate = path.resolve(candidatePath);
  if (!isStrictlyInside(resolvedParent, resolvedCandidate)) {
    throw new AppError(code, `Resolved path escapes target directory: ${candidatePath}`);
  }
}

function sanitizeSlug(value: string): string {
  const cleaned = value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const bounded = cleaned.slice(0, MAX_SLUG_SEGMENT_LENGTH);
  return bounded.length > 0 && bounded !== "." && bounded !== ".." ? bounded : "item";
}

function isSameOrInside(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isStrictlyInside(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Resolves symlinks along the deepest existing ancestor of `targetPath` and reattaches remaining segments. */
async function canonicalizeTargetPath(targetPath: string): Promise<string> {
  const resolved = path.resolve(targetPath);
  const trailingSegments: string[] = [];
  let current = resolved;

  while (true) {
    try {
      const real = await fs.realpath(current);
      return trailingSegments.length === 0 ? real : path.join(real, ...trailingSegments.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      trailingSegments.push(path.basename(current));
      current = parent;
    }
  }
}
