// Read-only zero-browser session health sweep command (CF-31).
//
//   arcanada-publisher health [--platform <p> ...] [--profile <name>] [--json]
//
// Exit codes:
//   0  (SUCCESS)               — all targeted browser profiles exist, are non-empty, and are unlocked
//   1  (INVALID_ARGS)          — invalid/empty platform or profile name
//   3  (NO_PROFILE)            — one or more targeted profiles are missing or empty
//   15 (UNSUPPORTED_OPERATION) — an API-only platform (reddit/telegram/youtube) was requested
//   19 (PROFILE_BUSY)          — one or more targeted profiles hold an active lease or SingletonLock

import {
  AdapterError,
  ErrorCode,
  isPlatform,
  resolveProfilesRoot,
  sweepBrowserSessionHealth,
  type Platform,
  type SessionHealthSweepReport,
} from "@arcanada/publisher-core";
import type { ParsedArgs } from "./parse-args.js";
import type { RunResult } from "./run.js";

export const DEFAULT_BROWSER_HEALTH_PLATFORMS: readonly Platform[] = [
  "linkedin",
  "facebook",
  "x",
  "vkontakte",
] as const;

const BROWSER_HEALTH_PLATFORMS: ReadonlySet<Platform> = new Set(DEFAULT_BROWSER_HEALTH_PLATFORMS);

export interface RunHealthOptions {
  profilesRoot?: string;
  now?: () => Date;
}

export function resolveHealthPlatforms(rawPlatforms: readonly string[]): Platform[] {
  if (rawPlatforms.length === 0) {
    return [...DEFAULT_BROWSER_HEALTH_PLATFORMS];
  }
  const seen = new Set<Platform>();
  const resolved: Platform[] = [];
  for (const raw of rawPlatforms) {
    if (raw.trim().length === 0) {
      throw new AdapterError(ErrorCode.INVALID_ARGS, "health: --platform must not be empty");
    }
    for (const part of raw.split(",")) {
      const token = part.trim();
      if (token.length === 0) {
        throw new AdapterError(
          ErrorCode.INVALID_ARGS,
          "health: --platform list contains an empty entry",
        );
      }
      if (!isPlatform(token)) {
        throw new AdapterError(ErrorCode.INVALID_ARGS, `health: unknown platform '${token}'`);
      }
      if (!BROWSER_HEALTH_PLATFORMS.has(token)) {
        throw new AdapterError(
          ErrorCode.UNSUPPORTED_OPERATION,
          `health: platform '${token}' uses API/token auth; browser-profile health check is unsupported`,
        );
      }
      if (!seen.has(token)) {
        seen.add(token);
        resolved.push(token);
      }
    }
  }
  return resolved;
}

export function computeHealthExitCode(report: SessionHealthSweepReport): ErrorCode {
  if (report.total === 0) {
    return ErrorCode.INVALID_ARGS;
  }
  if (report.ok) {
    return ErrorCode.SUCCESS;
  }
  if (report.results.some((r) => r.errorCode === ErrorCode.PROFILE_BUSY)) {
    return ErrorCode.PROFILE_BUSY;
  }
  if (report.results.some((r) => r.errorCode === ErrorCode.NO_PROFILE)) {
    return ErrorCode.NO_PROFILE;
  }
  const firstFailure = report.results.find((r) => !r.ok);
  return firstFailure && firstFailure.errorCode !== ErrorCode.SUCCESS
    ? firstFailure.errorCode
    : ErrorCode.INTERNAL_PANIC;
}

function formatHumanHealthReport(report: SessionHealthSweepReport): string {
  const header = `health: ${report.healthy}/${report.total} healthy (profilesRoot=${report.profilesRoot})`;
  const lines = report.results.map(
    (r) => `  ${r.platform}/${r.profile}: ${r.status} (code=${r.errorCode}) — ${r.detail}`,
  );
  return [header, ...lines].join("\n");
}

export function runHealth(args: ParsedArgs, options: RunHealthOptions = {}): RunResult {
  try {
    const platforms = resolveHealthPlatforms(args.platforms);
    const profile = args.profile ?? "default";
    const targets = platforms.map((platform) => ({ platform, profile }));
    const report = sweepBrowserSessionHealth(
      targets,
      options.profilesRoot ?? resolveProfilesRoot(),
      options.now,
    );
    const exitCode = computeHealthExitCode(report);
    const message = args.json
      ? JSON.stringify({ ...report, exitCode })
      : formatHumanHealthReport(report);
    return { code: exitCode, message };
  } catch (err) {
    if (err instanceof AdapterError) {
      const message = args.json
        ? JSON.stringify({ ok: false, exitCode: err.code, error: err.message })
        : `${err.name}: ${err.message}`;
      return { code: err.code, message };
    }
    throw err;
  }
}
