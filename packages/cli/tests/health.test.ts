import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acquireProfileLease, ErrorCode, isPlatform } from "@arcanada/publisher-core";
import { FacebookAdapter } from "@arcanada/publisher-facebook";
import { LinkedInAdapter } from "@arcanada/publisher-linkedin";
import { RedditAdapter } from "@arcanada/publisher-reddit";
import { TelegramAdapter } from "@arcanada/publisher-telegram";
import { VKontakteAdapter, VKontakteBrowserAdapter } from "@arcanada/publisher-vkontakte";
import { XAdapter } from "@arcanada/publisher-x";
import { YouTubeAdapter } from "@arcanada/publisher-youtube";
import { run } from "../src/run.js";
import { DEFAULT_BROWSER_HEALTH_PLATFORMS } from "../src/health.js";

describe("CF-31 adapter healthCheckSession() guards", () => {
  const tempRoots: string[] = [];

  function makeRoot(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf31-adapters-health-"));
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

  it("API-token adapters fail closed with UNSUPPORTED_OPERATION (15) even when a dir exists", async () => {
    const root = makeRoot();
    makePopulatedProfile(root, "reddit", "default");
    makePopulatedProfile(root, "telegram", "default");
    makePopulatedProfile(root, "vkontakte", "default");
    makePopulatedProfile(root, "youtube", "default");

    const apiAdapters = [
      new RedditAdapter({ transport: async () => ({ status: 200, json: {} }) }),
      new TelegramAdapter({ botToken: "test-token" }),
      new VKontakteAdapter({ transport: async () => ({ status: 200, json: {} }) }),
      new YouTubeAdapter(),
    ];

    for (const adapter of apiAdapters) {
      const res = await adapter.healthCheckSession("default", root);
      expect(res.ok, `${adapter.platform} API adapter must not report ok`).toBe(false);
      expect(
        res.errorCode,
        `${adapter.platform} API adapter must return UNSUPPORTED_OPERATION`,
      ).toBe(ErrorCode.UNSUPPORTED_OPERATION);
    }
  });

  it("browser adapters probe profile directories and report SUCCESS / NO_PROFILE / PROFILE_BUSY", async () => {
    const root = makeRoot();
    makePopulatedProfile(root, "facebook", "default");
    makePopulatedProfile(root, "linkedin", "default");
    const xDir = makePopulatedProfile(root, "x", "default");
    fs.symlinkSync("host-999999", path.join(xDir, "SingletonLock"));

    const fb = await new FacebookAdapter().healthCheckSession("default", root);
    expect(fb.ok).toBe(true);
    expect(fb.errorCode).toBe(ErrorCode.SUCCESS);

    const li = await new LinkedInAdapter().healthCheckSession("default", root);
    expect(li.ok).toBe(true);
    expect(li.errorCode).toBe(ErrorCode.SUCCESS);

    const x = await new XAdapter().healthCheckSession("default", root);
    expect(x.ok).toBe(false);
    expect(x.errorCode).toBe(ErrorCode.PROFILE_BUSY);

    const vkBrowser = await new VKontakteBrowserAdapter().healthCheckSession("default", root);
    expect(vkBrowser.ok).toBe(false);
    expect(vkBrowser.errorCode).toBe(ErrorCode.NO_PROFILE);
  });
});

describe("CLI health subcommand (CF-31)", () => {
  const tempRoots: string[] = [];
  const originalRootEnv = process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"];

  function makeRoot(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cf31-cli-health-"));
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
    if (originalRootEnv === undefined) {
      delete process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"];
    } else {
      process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"] = originalRootEnv;
    }
    while (tempRoots.length > 0) {
      const dir = tempRoots.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("DEFAULT_BROWSER_HEALTH_PLATFORMS uses canonical 'x' (not 'x-twitter') and only valid platforms", () => {
    expect(DEFAULT_BROWSER_HEALTH_PLATFORMS).toEqual(["linkedin", "facebook", "x", "vkontakte"]);
    expect(DEFAULT_BROWSER_HEALTH_PLATFORMS).not.toContain("x-twitter");
    expect(DEFAULT_BROWSER_HEALTH_PLATFORMS.every((p) => isPlatform(p))).toBe(true);
  });

  it("exits 0 (SUCCESS) when all 4 default browser platforms are healthy via ARCANADA_PUBLISHER_PROFILES_ROOT", async () => {
    const root = makeRoot();
    for (const p of ["linkedin", "facebook", "x", "vkontakte"]) {
      makePopulatedProfile(root, p, "default");
    }
    process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"] = root;

    const res = await run(["health", "--json"]);
    expect(res.code).toBe(ErrorCode.SUCCESS);
    const body = JSON.parse(res.message) as {
      ok: boolean;
      total: number;
      healthy: number;
      degraded: number;
      results: Array<{ platform: string; errorCode: number }>;
    };
    expect(body.ok).toBe(true);
    expect(body.total).toBe(4);
    expect(body.healthy).toBe(4);
    expect(body.degraded).toBe(0);
    expect(body.results.map((r) => r.platform)).toEqual(["linkedin", "facebook", "x", "vkontakte"]);
    expect(body.results.every((r) => isPlatform(r.platform))).toBe(true);
  });

  it("exits 1 (INVALID_ARGS) for retired 'x-twitter', empty platform, or invalid profile name", async () => {
    const root = makeRoot();
    process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"] = root;

    const badPlatform = await run(["health", "--platform", "x-twitter"]);
    expect(badPlatform.code).toBe(ErrorCode.INVALID_ARGS);

    const emptyPlatform = await run(["health", "--platform", ""]);
    expect(emptyPlatform.code).toBe(ErrorCode.INVALID_ARGS);

    const badProfile = await run(["health", "--profile", "../escape"]);
    expect(badProfile.code).toBe(ErrorCode.INVALID_ARGS);
  });

  it("exits 3 (NO_PROFILE) when profiles are missing or directories are empty", async () => {
    const root = makeRoot();
    fs.mkdirSync(path.join(root, "linkedin", "default"), { recursive: true });
    process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"] = root;

    const res = await run(["health", "--json"]);
    expect(res.code).toBe(ErrorCode.NO_PROFILE);
    const body = JSON.parse(res.message) as {
      ok: boolean;
      total: number;
      healthy: number;
      degraded: number;
      results: Array<{ platform: string; status: string; errorCode: number }>;
    };
    expect(body.ok).toBe(false);
    expect(body.total).toBe(4);
    expect(body.healthy).toBe(0);
    expect(body.degraded).toBe(4);
    expect(body.results.every((r) => r.errorCode === ErrorCode.NO_PROFILE)).toBe(true);
  });

  it("exits 19 (PROFILE_BUSY) for dangling SingletonLock symlink and real profile lease lock", async () => {
    const root = makeRoot();
    const xDir = makePopulatedProfile(root, "x", "default");
    fs.symlinkSync("arcana-devs-999999", path.join(xDir, "SingletonLock"));
    process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"] = root;

    const symlinkRes = await run(["health", "--platform", "x", "--json"]);
    expect(symlinkRes.code).toBe(ErrorCode.PROFILE_BUSY);

    const liDir = makePopulatedProfile(root, "linkedin", "default");
    const lease = await acquireProfileLease(liDir);
    try {
      const leaseRes = await run(["health", "--platform", "linkedin", "--json"]);
      expect(leaseRes.code).toBe(ErrorCode.PROFILE_BUSY);
    } finally {
      await lease.release();
    }
  });

  it("exits 15 (UNSUPPORTED_OPERATION) when an API-only platform is passed to health", async () => {
    const root = makeRoot();
    makePopulatedProfile(root, "reddit", "default");
    process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"] = root;

    const res = await run(["health", "--platform", "reddit"]);
    expect(res.code).toBe(ErrorCode.UNSUPPORTED_OPERATION);
  });

  it("supports comma-separated and repeated --platform flags and human-readable output", async () => {
    const root = makeRoot();
    makePopulatedProfile(root, "linkedin", "brand");
    makePopulatedProfile(root, "x", "brand");
    process.env["ARCANADA_PUBLISHER_PROFILES_ROOT"] = root;

    const comma = await run(["health", "--platform", "linkedin,x", "--profile", "brand"]);
    expect(comma.code).toBe(ErrorCode.SUCCESS);
    expect(comma.message).toContain("health: 2/2 healthy");
    expect(comma.message).toContain("linkedin/brand: ok");
    expect(comma.message).toContain("x/brand: ok");

    const repeated = await run([
      "health",
      "--platform",
      "linkedin",
      "--platform",
      "x",
      "--profile",
      "brand",
      "--json",
    ]);
    expect(repeated.code).toBe(ErrorCode.SUCCESS);
    const parsed = JSON.parse(repeated.message) as { total: number; healthy: number };
    expect(parsed.total).toBe(2);
    expect(parsed.healthy).toBe(2);
  });
});
