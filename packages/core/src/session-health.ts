/**
 * session-health.ts — CF-31 (healthCheckSession() contract & zero-browser profile probe).
 *
 * Implements the fail-closed SessionHealthResult contract across Publisher adapters:
 * - Validates profile name against PROFILE_NAME_PATTERN (INVALID_ARGS = 1)
 * - Missing, non-directory, or empty profile dir -> NO_PROFILE (3)
 * - Active CF-30 lease lock (.arcanada-profile-lease.json.lock) or Chromium
 *   SingletonLock (including dangling Linux symlinks via fs.lstatSync) -> PROFILE_BUSY (19)
 * - Populated, unlocked profile dir -> SUCCESS (0)
 */
import fs from "node:fs";
import path from "node:path";
import { AdapterError, ErrorCode } from "./errors.js";
import type { Platform } from "./platform.js";
import { PROFILE_NAME_PATTERN } from "./profile.js";

export type SessionHealthStatus =
  | "ok"
  | "no_profile"
  | "profile_busy"
  | "auth_expired"
  | "captcha_handoff"
  | "consent_handoff"
  | "unsupported"
  | "error";

export interface SessionHealthResult {
  ok: boolean;
  platform: Platform;
  profile: string;
  status: SessionHealthStatus;
  errorCode: ErrorCode;
  checkedAtUtc: string;
  detail: string;
}

const PROFILE_LEASE_SENTINEL = ".arcanada-profile-lease.json";
const PROFILE_LOCK_NAMES = [`${PROFILE_LEASE_SENTINEL}.lock`, "SingletonLock"] as const;

function pathExistsLstat(targetPath: string): boolean {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw err;
  }
}

/**
 * Deterministic pre-flight browser-profile check (zero browser launch, zero cookie reads):
 * - Invalid profile name -> throws AdapterError(INVALID_ARGS = 1)
 * - Missing, non-directory, or empty profile dir -> NO_PROFILE (3)
 * - Active .arcanada-profile-lease.json.lock or Chromium SingletonLock
 *   (including dangling symlinks) -> PROFILE_BUSY (19)
 * - Existing populated unlocked profile dir -> SUCCESS (0)
 */
export function probeBrowserProfileDir(
  platform: Platform,
  profile: string,
  profilesRoot: string,
  now: () => Date = () => new Date(),
): SessionHealthResult {
  if (!PROFILE_NAME_PATTERN.test(profile)) {
    throw new AdapterError(
      ErrorCode.INVALID_ARGS,
      `invalid profile name '${profile}'; must match ${PROFILE_NAME_PATTERN.source}`,
      { platform, profile },
    );
  }

  const checkedAtUtc = now().toISOString();
  const profileDir = path.join(profilesRoot, platform, profile);

  let stat: fs.Stats;
  try {
    stat = fs.statSync(profileDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return {
        ok: false,
        platform,
        profile,
        status: "no_profile",
        errorCode: ErrorCode.NO_PROFILE,
        checkedAtUtc,
        detail: `Profile directory missing: ${profileDir}`,
      };
    }
    throw err;
  }

  if (!stat.isDirectory()) {
    return {
      ok: false,
      platform,
      profile,
      status: "no_profile",
      errorCode: ErrorCode.NO_PROFILE,
      checkedAtUtc,
      detail: `Profile path is not a directory: ${profileDir}`,
    };
  }

  for (const lockName of PROFILE_LOCK_NAMES) {
    const lockPath = path.join(profileDir, lockName);
    if (pathExistsLstat(lockPath)) {
      return {
        ok: false,
        platform,
        profile,
        status: "profile_busy",
        errorCode: ErrorCode.PROFILE_BUSY,
        checkedAtUtc,
        detail: `Profile lock present: ${lockName}`,
      };
    }
  }

  const entries = fs.readdirSync(profileDir).filter((entry) => entry !== PROFILE_LEASE_SENTINEL);
  if (entries.length === 0) {
    return {
      ok: false,
      platform,
      profile,
      status: "no_profile",
      errorCode: ErrorCode.NO_PROFILE,
      checkedAtUtc,
      detail: `Profile directory is empty: ${profileDir}`,
    };
  }

  return {
    ok: true,
    platform,
    profile,
    status: "ok",
    errorCode: ErrorCode.SUCCESS,
    checkedAtUtc,
    detail: `Profile directory present and unlocked: ${profileDir}`,
  };
}
