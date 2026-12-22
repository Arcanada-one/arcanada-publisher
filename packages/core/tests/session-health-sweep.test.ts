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
import { ErrorCode } from "../src/errors.js";
import type { Platform } from "../src/platform.js";
import type { CommentResult, DeleteResult, EditResult, PublishResult } from "../src/result.js";
import { resolveProfilesRoot, sweepBrowserSessionHealth } from "../src/session-health-sweep.js";

const FIXED_DATE = new Date("2026-12-22T06:35:00.000Z");
const fixedNow = (): Date => FIXED_DATE;

class StubAdapter extends BaseAdapter {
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

describe("resolveProfilesRoot", () => {
  const originalEnv = process.env.ARCANADA_PUBLISHER_PROFILES_DIR;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.ARCANADA_PUBLISHER_PROFILES_DIR;
    } else {
      process.env.ARCANADA_PUBLISHER_PROFILES_DIR = originalEnv;
    }
  });

  it("prefers explicit root over env and default", () => {
    process.env.ARCANADA_PUBLISHER_PROFILES_DIR = "/tmp/env-profiles";
    expect(resolveProfilesRoot("/tmp/explicit-profiles")).toBe("/tmp/explicit-profiles");
  });

  it("falls back to ARCANADA_PUBLISHER_PROFILES_DIR when explicit root is omitted", () => {
    process.env.ARCANADA_PUBLISHER_PROFILES_DIR = "/tmp/env-profiles";
    expect(resolveProfilesRoot()).toBe("/tmp/env-profiles");
    expect(resolveProfilesRoot("   ")).toBe("/tmp/env-profiles");
  });

  it("defaults to ~/.arcanada-publisher/profiles when unset", () => {
    delete process.env.ARCANADA_PUBLISHER_PROFILES_DIR;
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

  afterEach(() => {
    while (tempRoots.length > 0) {
      const dir = tempRoots.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("aggregates mixed healthy, busy, and missing profiles deterministically", () => {
    const root = makeRoot();
    fs.mkdirSync(path.join(root, "linkedin", "default"), { recursive: true });
    fs.mkdirSync(path.join(root, "facebook", "default"), { recursive: true });
    fs.writeFileSync(path.join(root, "facebook", "default", ".cf-profile.lock"), "pid=1234\n");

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

  it("returns a clean 0/0 report for empty target lists", () => {
    const root = makeRoot();
    const report = sweepBrowserSessionHealth([], root, fixedNow);
    expect(report).toEqual({
      checkedAtUtc: FIXED_DATE.toISOString(),
      profilesRoot: root,
      total: 0,
      healthy: 0,
      degraded: 0,
      results: [],
    });
  });

  it("provides default BaseAdapter.healthCheckSession delegating to probeBrowserProfileDir", async () => {
    const root = makeRoot();
    fs.mkdirSync(path.join(root, "linkedin", "main"), { recursive: true });
    fs.mkdirSync(path.join(root, "facebook", "busy"), { recursive: true });
    fs.writeFileSync(path.join(root, "facebook", "busy", "SingletonLock"), "");

    const li = new StubAdapter("linkedin");
    const okRes = await li.healthCheckSession("main", root);
    expect(okRes.ok).toBe(true);
    expect(okRes.platform).toBe("linkedin");
    expect(okRes.profile).toBe("main");
    expect(okRes.errorCode).toBe(ErrorCode.SUCCESS);

    const fb = new StubAdapter("facebook");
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
