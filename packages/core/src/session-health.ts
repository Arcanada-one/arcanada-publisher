/**
 * session-health.ts — CF-31 Slice 3 (healthCheckSession() contract & base helper).
 *
 * Implements the unified SessionHealthResult contract required by
 * CF-DETERMINISTIC-SCRIPTS-AND-QUEUE-SPEC v1.4 §3.4 across all 7 Publisher adapters.
 */
import fs from "node:fs";
import path from "node:path";
import { ErrorCode } from "./errors.js";
import type { Platform } from "./platform.js";

export type SessionHealthStatus =
  | "ok"
  | "no_profile"
  | "profile_busy"
  | "auth_expired"
  | "captcha_handoff"
  | "consent_handoff"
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

/**
 * Deterministic pre-flight browser-profile check (zero browser launch, zero tokens):
 * - Missing profile dir -> NO_PROFILE (3)
 * - Active Chromium/Playwright SingletonLock or .cf-profile.lock -> PROFILE_BUSY (19)
 * - Existing unlocked profile dir -> SUCCESS (0, ready for read-only session probe)
 */
export function probeBrowserProfileDir(
  platform: Platform,
  profile: string,
  profilesRoot: string,
  now: () => Date = () => new Date(),
): SessionHealthResult {
  const checkedAtUtc = now().toISOString();
  const profileDir = path.join(profilesRoot, platform, profile);

  if (!fs.existsSync(profileDir) || !fs.statSync(profileDir).isDirectory()) {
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

  for (const lockName of [".cf-profile.lock", "SingletonLock"]) {
    const lockPath = path.join(profileDir, lockName);
    if (fs.existsSync(lockPath)) {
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
