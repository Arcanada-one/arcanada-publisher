/**
 * session-health-sweep.ts — CF-31 Slice 4 (multi-profile zero-browser health sweep + BaseAdapter helper).
 *
 * Implements the daily zero-token session health sweep required by
 * CF-DETERMINISTIC-SCRIPTS-AND-QUEUE-SPEC v1.4 §3.4 across browser adapters.
 */
import os from "node:os";
import path from "node:path";
import type { Platform } from "./platform.js";
import { probeBrowserProfileDir, type SessionHealthResult } from "./session-health.js";

export interface SessionHealthTarget {
  platform: Platform;
  profile: string;
}

export interface SessionHealthSweepReport {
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
  const envRoot = process.env.ARCANADA_PUBLISHER_PROFILES_DIR;
  if (envRoot && envRoot.trim().length > 0) {
    return envRoot;
  }
  return path.join(os.homedir(), ".arcanada-publisher", "profiles");
}

/**
 * Deterministic multi-target browser-profile pre-flight sweep (zero browser launch, zero tokens).
 */
export function sweepBrowserSessionHealth(
  targets: ReadonlyArray<SessionHealthTarget>,
  profilesRoot: string = resolveProfilesRoot(),
  now: () => Date = () => new Date(),
): SessionHealthSweepReport {
  const checkedAtUtc = now().toISOString();
  const results = targets.map((t) =>
    probeBrowserProfileDir(t.platform, t.profile, profilesRoot, () => new Date(checkedAtUtc)),
  );
  const healthy = results.filter((r) => r.ok).length;
  return {
    checkedAtUtc,
    profilesRoot,
    total: results.length,
    healthy,
    degraded: results.length - healthy,
    results,
  };
}
