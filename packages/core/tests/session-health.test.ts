import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acquireProfileLease } from "../src/browser-engine/profile-lease.js";
import { AdapterError, ErrorCode } from "../src/errors.js";
import { ProfileManager } from "../src/profile.js";
import { probeBrowserProfileDir } from "../src/session-health.js";

const FIXED_DATE = new Date("2026-12-22T00:00:00.000Z");
const fixedNow = (): Date => FIXED_DATE;

describe("probeBrowserProfileDir", () => {
  const tempRoots: string[] = [];

  function makeRoot(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf31-session-health-"));
    tempRoots.push(dir);
    return dir;
  }

  function makePopulatedProfile(root: string, platform: string, profile: string): string {
    const profileDir = path.join(root, platform, profile);
    fs.mkdirSync(path.join(profileDir, "Default"), { recursive: true });
    fs.writeFileSync(path.join(profileDir, "Local State"), "{}\n", "utf8");
    return profileDir;
  }

  afterEach(() => {
    while (tempRoots.length > 0) {
      const dir = tempRoots.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns NO_PROFILE (3) when profile directory does not exist", () => {
    const root = makeRoot();
    const res = probeBrowserProfileDir("linkedin", "default", root, fixedNow);
    expect(res).toEqual({
      ok: false,
      platform: "linkedin",
      profile: "default",
      status: "no_profile",
      errorCode: ErrorCode.NO_PROFILE,
      checkedAtUtc: FIXED_DATE.toISOString(),
      detail: `Profile directory missing: ${path.join(root, "linkedin", "default")}`,
    });
  });

  it("returns NO_PROFILE (3) when profile directory exists but is empty (fail closed)", () => {
    const root = makeRoot();
    const mgr = new ProfileManager({ root });
    mgr.createEmptyProfile("facebook", "default");

    const res = probeBrowserProfileDir("facebook", "default", root, fixedNow);
    expect(res.ok).toBe(false);
    expect(res.status).toBe("no_profile");
    expect(res.errorCode).toBe(ErrorCode.NO_PROFILE);
  });

  it("returns NO_PROFILE (3) when profile directory only contains the lease sentinel file", () => {
    const root = makeRoot();
    const profileDir = path.join(root, "linkedin", "empty-sentinel");
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(
      path.join(profileDir, ".arcanada-profile-lease.json"),
      JSON.stringify({ pid: 999999, acquiredAt: FIXED_DATE.toISOString() }) + "\n",
      "utf8",
    );

    const res = probeBrowserProfileDir("linkedin", "empty-sentinel", root, fixedNow);
    expect(res.ok).toBe(false);
    expect(res.status).toBe("no_profile");
    expect(res.errorCode).toBe(ErrorCode.NO_PROFILE);
  });

  it.each(["../escape", "", ".hidden", "foo/bar", "has space"])(
    "rejects invalid profile name %j with INVALID_ARGS (1)",
    (badProfile) => {
      const root = makeRoot();
      let caught: unknown;
      try {
        probeBrowserProfileDir("linkedin", badProfile, root, fixedNow);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(AdapterError);
      expect((caught as AdapterError).code).toBe(ErrorCode.INVALID_ARGS);
    },
  );

  it("returns PROFILE_BUSY (19) when real acquireProfileLease() holds .arcanada-profile-lease.json.lock", async () => {
    const root = makeRoot();
    const profileDir = makePopulatedProfile(root, "linkedin", "default");

    const lease = await acquireProfileLease(profileDir);
    try {
      const busy = probeBrowserProfileDir("linkedin", "default", root, fixedNow);
      expect(busy.ok).toBe(false);
      expect(busy.status).toBe("profile_busy");
      expect(busy.errorCode).toBe(ErrorCode.PROFILE_BUSY);
      expect(busy.detail).toContain(".arcanada-profile-lease.json.lock");
    } finally {
      await lease.release();
    }

    const released = probeBrowserProfileDir("linkedin", "default", root, fixedNow);
    expect(released.ok).toBe(true);
    expect(released.status).toBe("ok");
    expect(released.errorCode).toBe(ErrorCode.SUCCESS);
  });

  it("returns PROFILE_BUSY (19) when Chromium SingletonLock is a dangling symlink", () => {
    const root = makeRoot();
    const profileDir = makePopulatedProfile(root, "x", "brand");
    const lockPath = path.join(profileDir, "SingletonLock");
    fs.symlinkSync("arcana-devs-999999", lockPath);

    // Sanity check: fs.existsSync returns false on dangling symlinks on Linux.
    expect(fs.existsSync(lockPath)).toBe(false);

    const res = probeBrowserProfileDir("x", "brand", root, fixedNow);
    expect(res.ok).toBe(false);
    expect(res.status).toBe("profile_busy");
    expect(res.errorCode).toBe(ErrorCode.PROFILE_BUSY);
    expect(res.detail).toContain("SingletonLock");
  });

  it("returns PROFILE_BUSY (19) when Chromium SingletonLock is a regular file", () => {
    const root = makeRoot();
    const profileDir = makePopulatedProfile(root, "x", "regular-lock");
    fs.writeFileSync(path.join(profileDir, "SingletonLock"), "", "utf8");

    const res = probeBrowserProfileDir("x", "regular-lock", root, fixedNow);
    expect(res.ok).toBe(false);
    expect(res.status).toBe("profile_busy");
    expect(res.errorCode).toBe(ErrorCode.PROFILE_BUSY);
    expect(res.detail).toContain("SingletonLock");
  });

  it("returns SUCCESS (0) when populated profile directory exists and is unlocked", () => {
    const root = makeRoot();
    const profileDir = makePopulatedProfile(root, "facebook", "main");

    const res = probeBrowserProfileDir("facebook", "main", root, fixedNow);
    expect(res).toEqual({
      ok: true,
      platform: "facebook",
      profile: "main",
      status: "ok",
      errorCode: ErrorCode.SUCCESS,
      checkedAtUtc: FIXED_DATE.toISOString(),
      detail: `Profile directory present and unlocked: ${profileDir}`,
    });
  });
});
