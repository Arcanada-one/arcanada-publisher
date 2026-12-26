import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BaseAdapter,
  type CommentInput,
  type DeleteInput,
  type EditInput,
  type LoginOptions,
  type PublishInput,
} from "../src/adapter.js";
import { AdapterError, ErrorCode } from "../src/errors.js";
import type { Platform } from "../src/platform.js";
import type { CommentResult, DeleteResult, EditResult, PublishResult } from "../src/result.js";
import { resolveProfilesRoot, sweepBrowserSessionHealth } from "../src/session-health-sweep.js";

const FIXED_DATE = new Date("2026-12-22T06:35:00.000Z");
const fixedNow = (): Date => FIXED_DATE;

class StubApiAdapter extends BaseAdapter {
  readonly platform: Platform;

  constructor(platform: Platform) {
    super();
    this.platform = platform;
  }

  async login(_options: LoginOptions): Promise<void> {
    throw new Error("not implemented");
  }
  async publish(_input: PublishInput): Promise<PublishResult> {
    throw new Error("not implemented");
  }
  async comment(_input: CommentInput): Promise<CommentResult> {
    throw new Error("not implemented");
  }
  async edit(_input: EditInput): Promise<EditResult> {
    throw new Error("not implemented");
  }
  async delete(_input: DeleteInput): Promise<DeleteResult> {
    throw new Error("not implemented");
  }
}

class StubBrowserAdapter extends StubApiAdapter {
  protected override readonly usesBrowserProfile = true;
}

describe("resolveProfilesRoot", () => {
  const originalRootEnv = process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"];
  const originalLegacyEnv = process.env["ARCANADA_PUBLISHER_PROFILES_DIR"];

  afterEach(() => {
    if (originalRootEnv === undefined) {
      delete process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"];
    } else {
      process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"] = originalRootEnv;
    }
    if (originalLegacyEnv === undefined) {
      delete process.env["ARCANADA_PUBLISHER_PROFILES_DIR"];
    } else {
      process.env["ARCANADA_PUBLISHER_PROFILES_DIR"] = originalLegacyEnv;
    }
  });

  it("prefers explicit root over env and default", () => {
    process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"] = "/tmp/env-profiles";
    expect(resolveProfilesRoot("/tmp/explicit-profiles")).toBe("/tmp/explicit-profiles");
  });

  it("falls back to ARCANADA_PUBLISHER_PROFILES_ROOT when explicit root is omitted", () => {
    delete process.env["ARCANADA_PUBLISHER_PROFILES_DIR"];
    process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"] = "/tmp/env-profiles-root";
    expect(resolveProfilesRoot()).toBe("/tmp/env-profiles-root");
    expect(resolveProfilesRoot("   ")).toBe("/tmp/env-profiles-root");
  });

  it("ignores retired ARCANADA_PUBLISHER_PROFILES_DIR and defaults to ~/.arcanada-publisher/profiles", () => {
    delete process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"];
    process.env["ARCANADA_PUBLISHER_PROFILES_DIR"] = "/tmp/retired-dir";
    expect(resolveProfilesRoot()).toBe(path.join(os.homedir(), ".arcanada-publisher", "profiles"));
  });
});

describe("sweepBrowserSessionHealth & BaseAdapter.healthCheckSession", () => {
  const tempRoots: string[] = [];

  function makeRoot(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf31-sweep-"));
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

  it("aggregates mixed healthy, busy, and missing profiles deterministically", () => {
    const root = makeRoot();
    makePopulatedProfile(root, "linkedin", "default");
    const fbDir = makePopulatedProfile(root, "facebook", "default");
    fs.mkdirSync(path.join(fbDir, ".arcanada-profile-lease.json.lock"), { recursive: true });

    const report = sweepBrowserSessionHealth(
      [
        { platform: "linkedin", profile: "default" },
        { platform: "facebook", profile: "default" },
        { platform: "x", profile: "default" },
      ],
      root,
      fixedNow,
    );

    expect(report.checkedAtUtc).toBe(FIXED_DATE.toISOString());
    expect(report.profilesRoot).toBe(root);
    expect(report.total).toBe(3);
    expect(report.healthy).toBe(1);
    expect(report.degraded).toBe(2);
    expect(report.results.map((r) => r.errorCode)).toEqual([
      ErrorCode.SUCCESS,
      ErrorCode.PROFILE_BUSY,
      ErrorCode.NO_PROFILE,
    ]);
    expect(report.results.map((r) => r.status)).toEqual(["ok", "profile_busy", "no_profile"]);
  });

  it("fails closed with INVALID_ARGS (1) for an empty target list", () => {
    const root = makeRoot();
    let caught: unknown;
    try {
      sweepBrowserSessionHealth([], root, fixedNow);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AdapterError);
    expect((caught as AdapterError).code).toBe(ErrorCode.INVALID_ARGS);
  });

  it("fails closed with UNSUPPORTED_OPERATION (15) on BaseAdapter unless subclass opts in", async () => {
    const root = makeRoot();
    makePopulatedProfile(root, "reddit", "default");

    const apiAdapter = new StubApiAdapter("reddit");
    const res = await apiAdapter.healthCheckSession("default", root);
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe(ErrorCode.UNSUPPORTED_OPERATION);
  });

  it("delegates to probeBrowserProfileDir for browser-opted-in BaseAdapter subclasses", async () => {
    const root = makeRoot();
    makePopulatedProfile(root, "linkedin", "main");
    const busyDir = makePopulatedProfile(root, "facebook", "busy");
    fs.symlinkSync("host-999999", path.join(busyDir, "SingletonLock"));

    const li = new StubBrowserAdapter("linkedin");
    const okRes = await li.healthCheckSession("main", root);
    expect(okRes.ok).toBe(true);
    expect(okRes.platform).toBe("linkedin");
    expect(okRes.profile).toBe("main");
    expect(okRes.errorCode).toBe(ErrorCode.SUCCESS);

    const fb = new StubBrowserAdapter("facebook");
    const busyRes = await fb.healthCheckSession("busy", root);
    expect(busyRes.ok).toBe(false);
    expect(busyRes.status).toBe("profile_busy");
    expect(busyRes.errorCode).toBe(ErrorCode.PROFILE_BUSY);

    const missingRes = await fb.healthCheckSession("absent", root);
    expect(missingRes.ok).toBe(false);
    expect(missingRes.status).toBe("no_profile");
    expect(missingRes.errorCode).toBe(ErrorCode.NO_PROFILE);
  });
});
