import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { lock, type LockOptions } from "proper-lockfile";
import { AdapterError, ErrorCode } from "../errors.js";

export type ProfileLeaseBackend = (
  resourcePath: string,
  options: LockOptions,
) => Promise<() => Promise<void>>;

export interface ProfileLease {
  readonly profileDir: string;
  readonly lockFilePath: string;
  readonly pid: number;
  readonly acquiredAt: string;
  release(): Promise<void>;
}

export interface ProfileLeaseOptions {
  /** Lock stale timeout in ms (default: 30_000). */
  staleMs?: number;
  /** Lock heartbeat update interval in ms (default: 5_000). */
  updateMs?: number;
  /** Wait budget before failing closed with PROFILE_BUSY (default: 0 = immediate fail-closed). */
  waitTimeoutMs?: number;
  /** Injectable proper-lockfile backend for deterministic unit tests. */
  backend?: ProfileLeaseBackend;
  /** Injectable PID liveness probe for testing dead-PID stale lock cleanup. */
  isPidAlive?: (pid: number) => boolean;
}

const LEASE_SENTINEL_FILE = ".arcanada-profile-lease.json";

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

async function cleanupDeadPidLockIfNeeded(
  sentinelPath: string,
  isPidAlive: (pid: number) => boolean,
): Promise<void> {
  try {
    const raw = await readFile(sentinelPath, "utf8");
    const parsed = JSON.parse(raw) as { pid?: unknown };
    if (typeof parsed.pid === "number" && !isPidAlive(parsed.pid)) {
      await rm(`${sentinelPath}.lock`, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch {
    // Sentinel missing or unreadable: nothing to clean up.
  }
}

/**
 * Acquire an exclusive per-profile file lease using `proper-lockfile` (CF-30 §3.4).
 *
 * Enforces strictly 1 active Chromium process per persistent browser profile
 * (`google-operator`, `linkedin`, `facebook`, `x`, `vk`).
 * - Dead-PID stale locks are cleaned safely before acquiring.
 * - Live locks fail closed with `ErrorCode.PROFILE_BUSY` (`requeue: true`).
 */
export async function acquireProfileLease(
  profileDir: string,
  options: ProfileLeaseOptions = {},
): Promise<ProfileLease> {
  const staleMs = options.staleMs ?? 30_000;
  const updateMs = options.updateMs ?? Math.min(5_000, Math.max(500, Math.floor(staleMs / 3)));
  const waitTimeoutMs = Math.max(0, options.waitTimeoutMs ?? 0);
  const backend = options.backend ?? lock;
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;

  await mkdir(profileDir, { recursive: true, mode: 0o700 });
  const sentinelPath = join(profileDir, LEASE_SENTINEL_FILE);

  // Ensure sentinel file exists so proper-lockfile can lock it reliably.
  try {
    await writeFile(sentinelPath, "", { flag: "wx", mode: 0o600 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
      throw err;
    }
  }

  await cleanupDeadPidLockIfNeeded(sentinelPath, isPidAlive);

  const lockOpts: LockOptions = {
    realpath: false,
    stale: staleMs,
    update: updateMs,
    retries:
      waitTimeoutMs > 0
        ? {
            retries: Math.max(1, Math.ceil(waitTimeoutMs / 50)),
            factor: 1,
            minTimeout: 50,
            maxTimeout: 50,
          }
        : 0,
  };

  let rawRelease: () => Promise<void>;
  try {
    rawRelease = await backend(sentinelPath, lockOpts);
  } catch (err) {
    throw new AdapterError(
      ErrorCode.PROFILE_BUSY,
      `browser profile '${profileDir}' is locked by another active process; refusing concurrent Chromium launch`,
      {
        profileDir,
        retryable: true,
        requeue: true,
        cause: err instanceof Error ? err.message : String(err),
      },
    );
  }

  const acquiredAt = new Date().toISOString();
  const pid = process.pid;
  await writeFile(sentinelPath, JSON.stringify({ pid, acquiredAt }) + "\n", {
    mode: 0o600,
  }).catch(() => undefined);

  let released = false;
  return {
    profileDir,
    lockFilePath: sentinelPath,
    pid,
    acquiredAt,
    async release(): Promise<void> {
      if (released) return;
      released = true;
      await rawRelease().catch(() => undefined);
    },
  };
}

/**
 * Run `fn` under an exclusive `ProfileLease`, always releasing the lease in `finally`.
 */
export async function withProfileLease<T>(
  profileDir: string,
  fn: (lease: ProfileLease) => Promise<T>,
  options: ProfileLeaseOptions = {},
): Promise<T> {
  const lease = await acquireProfileLease(profileDir, options);
  try {
    return await fn(lease);
  } finally {
    await lease.release();
  }
}
