/**
 * session-health-sweep.ts — CF-31 (multi-profile zero-browser health sweep).
 *
 * Implements the deterministic fail-closed browser-profile health sweep across
 * browser adapters.
 */
import os from "node:os";
import path from "node:path";
import { AdapterError, ErrorCode } from "./errors.js";
import type { Platform } from "./platform.js";
import { probeBrowserProfileDir, type SessionHealthResult } from "./session-health.js";

export interface SessionHealthTarget {
  platform: Platform;
  profile: string;
}

export interface SessionHealthSweepReport {
  ok: boolean;
  checkedAtUtc: string;
  profilesRoot: string;
  total: number;
  healthy: number;
  degraded: number;
  results: SessionHealthResult[];
}

export function resolveProfilesRoot(explicitRoot?: string): string {
  if (explicitRoot && explicitRoot.trim().length > 0) {
    return explicitRoot;
  }
  const envRoot = process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"];
  if (envRoot && envRoot.trim().length > 0) {
    return envRoot;
  }
  return path.join(os.homedir(), ".arcanada-publisher", "profiles");
}

/**
 * Deterministic multi-target browser-profile pre-flight sweep (zero browser launch, zero cookie reads).
 * Fails closed with AdapterError(INVALID_ARGS = 1) when `targets` is empty.
 */
export function sweepBrowserSessionHealth(
  targets: ReadonlyArray<SessionHealthTarget>,
  profilesRoot: string = resolveProfilesRoot(),
  now: () => Date = () => new Date(),
): SessionHealthSweepReport {
  if (targets.length === 0) {
    throw new AdapterError(
      ErrorCode.INVALID_ARGS,
      "session health sweep requires at least one target",
      { targets: 0 },
    );
  }

  const checkedAtUtc = now().toISOString();
  const results = targets.map((t) =>
    probeBrowserProfileDir(t.platform, t.profile, profilesRoot, () => new Date(checkedAtUtc)),
  );
  const healthy = results.filter((r) => r.ok).length;
  const degraded = results.length - healthy;
  return {
    ok: results.length > 0 && degraded === 0,
    checkedAtUtc,
    profilesRoot,
    total: results.length,
    healthy,
    degraded,
    results,
  };
}
