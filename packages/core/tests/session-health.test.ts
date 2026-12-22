import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ErrorCode } from "../src/errors.js";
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

  it("returns PROFILE_BUSY (19) when .cf-profile.lock is present", () => {
    const root = makeRoot();
    const profileDir = path.join(root, "linkedin", "default");
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, ".cf-profile.lock"), "pid=1234\n", "utf8");

    const res = probeBrowserProfileDir("linkedin", "default", root, fixedNow);
    expect(res.ok).toBe(false);
    expect(res.status).toBe("profile_busy");
    expect(res.errorCode).toBe(ErrorCode.PROFILE_BUSY);
    expect(res.detail).toContain(".cf-profile.lock");
  });

  it("returns PROFILE_BUSY (19) when Chromium SingletonLock is present", () => {
    const root = makeRoot();
    const profileDir = path.join(root, "x", "brand");
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, "SingletonLock"), "", "utf8");

    const res = probeBrowserProfileDir("x", "brand", root, fixedNow);
    expect(res.ok).toBe(false);
    expect(res.status).toBe("profile_busy");
    expect(res.errorCode).toBe(ErrorCode.PROFILE_BUSY);
    expect(res.detail).toContain("SingletonLock");
  });

  it("returns SUCCESS (0) when profile directory exists and is unlocked", () => {
    const root = makeRoot();
    const profileDir = path.join(root, "facebook", "main");
    fs.mkdirSync(profileDir, { recursive: true });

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
