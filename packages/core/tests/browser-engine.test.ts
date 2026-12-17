import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AdapterError, ErrorCode } from "../src/errors.js";
import {
  COMMON_LABELS,
  DEFAULT_CADENCE_BOUNDS,
  HumanCadence,
  NEGATIVE_SCENARIO_CASES,
  PAGE_STATES,
  abortIfHandoffState,
  acquireProfileLease,
  createMockBrowserPage,
  createSeededPrng,
  defaultAcceptLanguageHeader,
  detectDomLanguage,
  detectPageState,
  expectAdapterErrorCode,
  performVerifiedAction,
  pickSafeBoxPoint,
  redactForTrace,
  resolveMultiSelector,
  runNegativeScenarioMatrix,
  stripUrlQuery,
  withProfileLease,
  type BrowserEngineTraceEvent,
  type MultiSelector,
} from "../src/browser-engine/index.js";

const noopSleep = async (_ms: number): Promise<void> => undefined;

describe("trace & redaction helpers", () => {
  it("strips query strings and fragments from URLs", () => {
    expect(stripUrlQuery("https://www.linkedin.com/feed/?token=secret&utm=1#top")).toBe(
      "https://www.linkedin.com/feed/",
    );
    expect(stripUrlQuery("not-a-url?secret=1#hash")).toBe("not-a-url");
    expect(stripUrlQuery("   ")).toBe("");
  });

  it("redacts sensitive keys and scrubs URL query strings recursively", () => {
    const out = redactForTrace({
      cookie: "li_at=secret",
      authorization: "Bearer xyz",
      pageUrl: "https://labs.google/flow?code=abc",
      nested: { token: "tok", ok: true },
    });
    expect(out).toEqual({
      cookie: "[REDACTED]",
      authorization: "[REDACTED]",
      pageUrl: "https://labs.google/flow",
      nested: { token: "[REDACTED]", ok: true },
    });
  });
});

describe("HumanCadence (§3.6)", () => {
  it("produces deterministic sequences for identical seeds and respects spec bounds", async () => {
    const sleptA: number[] = [];
    const sleptB: number[] = [];
    const cadenceA = new HumanCadence({ seed: 42, sleep: async (ms) => void sleptA.push(ms) });
    const cadenceB = new HumanCadence({ seed: 42, sleep: async (ms) => void sleptB.push(ms) });

    for (let i = 0; i < 20; i += 1) {
      const rA = await cadenceA.pauseRoutine();
      const rB = await cadenceB.pauseRoutine();
      expect(rA).toBe(rB);
      expect(rA).toBeGreaterThanOrEqual(DEFAULT_CADENCE_BOUNDS.routineMinMs);
      expect(rA).toBeLessThanOrEqual(DEFAULT_CADENCE_BOUNDS.routineMaxMs);

      const sA = await cadenceA.pauseSettle();
      const sB = await cadenceB.pauseSettle();
      expect(sA).toBe(sB);
      expect(sA).toBeGreaterThanOrEqual(DEFAULT_CADENCE_BOUNDS.settleMinMs);
      expect(sA).toBeLessThanOrEqual(DEFAULT_CADENCE_BOUNDS.settleMaxMs);

      const tA = cadenceA.nextTypingDelayMs();
      const tB = cadenceB.nextTypingDelayMs();
      expect(tA).toBe(tB);
      expect(tA).toBeGreaterThanOrEqual(DEFAULT_CADENCE_BOUNDS.typingMinMs);
      expect(tA).toBeLessThanOrEqual(DEFAULT_CADENCE_BOUNDS.typingMaxMs);
    }

    expect(sleptA).toEqual(sleptB);
    expect(new Set(sleptA).size).toBeGreaterThan(1);
  });

  it("picks varied points strictly inside the 20%-80% safe interior of boundingBox()", () => {
    const rng = createSeededPrng(1337);
    const box = { x: 200, y: 300, width: 100, height: 50 };
    const seen = new Set<string>();

    for (let i = 0; i < 30; i += 1) {
      const pt = pickSafeBoxPoint(box, rng);
      expect(pt.offsetX).toBeGreaterThanOrEqual(20);
      expect(pt.offsetX).toBeLessThanOrEqual(80);
      expect(pt.offsetY).toBeGreaterThanOrEqual(10);
      expect(pt.offsetY).toBeLessThanOrEqual(40);
      expect(pt.x).toBeGreaterThanOrEqual(220);
      expect(pt.x).toBeLessThanOrEqual(280);
      expect(pt.y).toBeGreaterThanOrEqual(310);
      expect(pt.y).toBeLessThanOrEqual(340);
      seen.add(`${pt.x},${pt.y}`);
    }

    expect(seen.size).toBeGreaterThan(5);
  });

  it("clamps extreme safeBox ratios into [0.10, 0.90] and rejects invalid/zero bboxes", () => {
    const cadence = new HumanCadence({
      seed: 7,
      safeBoxMinRatio: 0.0,
      safeBoxMaxRatio: 1.0,
      sleep: noopSleep,
    });
    expect(cadence.safeBoxMinRatio).toBe(0.1);
    expect(cadence.safeBoxMaxRatio).toBe(0.9);

    expect(() => cadence.pickPoint(null)).toThrowError(AdapterError);
    expect(() => cadence.pickPoint({ x: 0, y: 0, width: 0, height: 20 })).toThrowError(
      AdapterError,
    );
    expect(() => new HumanCadence({ routineMinMs: 0, routineMaxMs: 100 })).toThrowError(
      AdapterError,
    );
    expect(() => new HumanCadence({ settleMinMs: 500, settleMaxMs: 400 })).toThrowError(
      AdapterError,
    );
  });

  it("clicks visible locators at a varied safe-interior position after routine pause", async () => {
    const delays: number[] = [];
    const clicks: Array<{ x: number; y: number }> = [];
    const cadence = new HumanCadence({ seed: 99, sleep: async (ms) => void delays.push(ms) });
    const page = createMockBrowserPage({
      url: "https://example.test/compose",
      locators: {
        '[data-testid="post"]': {
          visible: true,
          box: { x: 10, y: 20, width: 200, height: 60 },
          onClick: (opts) => {
            if (opts?.position) clicks.push(opts.position);
          },
        },
      },
    });

    const pt = await cadence.clickLocator(page.locator('[data-testid="post"]').first());
    expect(delays).toHaveLength(1);
    expect(delays[0]).toBeGreaterThanOrEqual(120);
    expect(delays[0]).toBeLessThanOrEqual(550);
    expect(clicks).toEqual([{ x: pt.offsetX, y: pt.offsetY }]);
    expect(pt.offsetX).toBeGreaterThanOrEqual(40);
    expect(pt.offsetX).toBeLessThanOrEqual(160);
    expect(pt.offsetY).toBeGreaterThanOrEqual(12);
    expect(pt.offsetY).toBeLessThanOrEqual(48);
  });

  it("types text with realistic per-character delays", async () => {
    const typed: Array<{ text: string; delay?: number }> = [];
    const cadence = new HumanCadence({ seed: 5, sleep: noopSleep });
    const page = createMockBrowserPage({ url: "https://example.test/" });
    page.keyboard = {
      async type(text, opts) {
        typed.push({ text, ...(opts?.delay !== undefined ? { delay: opts.delay } : {}) });
      },
    };
    const total = await cadence.typeText(page, "hello");
    expect(typed).toHaveLength(5);
    expect(typed.map((t) => t.text).join("")).toBe("hello");
    expect(total).toBeGreaterThanOrEqual(5 * DEFAULT_CADENCE_BOUNDS.typingMinMs);
    expect(total).toBeLessThanOrEqual(5 * DEFAULT_CADENCE_BOUNDS.typingMaxMs);
  });
});

describe("detectPageState & abortIfHandoffState (§3.1)", () => {
  it("exports all 11 canonical page states", () => {
    expect(PAGE_STATES).toHaveLength(11);
    expect(PAGE_STATES).toContain("CAPTCHA_OR_VERIFY");
    expect(PAGE_STATES).toContain("CONSENT_REQUIRED");
    expect(PAGE_STATES).toContain("UNKNOWN_DOM");
  });

  it("enforces fail-closed precedence (CAPTCHA beats READY) and strips URL query", async () => {
    const page = createMockBrowserPage({
      url: "https://www.linkedin.com/checkpoint/challenge/?token=secret123",
      html: '<html lang="ru" class="translated-ltr"><body>Подтвердите, что это вы</body></html>',
      locators: {
        '[data-testid="composer"]': { visible: true },
      },
    });
    const det = await detectPageState(page, {
      ready: { selectors: ['[data-testid="composer"]'] },
    });
    expect(det.state).toBe("CAPTCHA_OR_VERIFY");
    expect(det.url).toBe("https://www.linkedin.com/checkpoint/challenge/");
    expect(det.htmlLang).toBe("ru");
    expect(det.googleTranslated).toBe(true);

    expect(() => abortIfHandoffState(det)).toThrowError(AdapterError);
    try {
      abortIfHandoffState(det);
    } catch (err) {
      expect(err).toBeInstanceOf(AdapterError);
      const ae = err as AdapterError;
      expect(ae.code).toBe(ErrorCode.CAPTCHA_HANDOFF);
      expect(ae.details?.["last_page_state"]).toBe("CAPTCHA_OR_VERIFY");
      expect(ae.details?.["retryable"]).toBe(false);
    }
  });

  it("detects CONSENT_REQUIRED, SIGNED_OUT, QUOTA_EXHAUSTED, MODAL_BLOCKING, and positive states", async () => {
    const consentPage = createMockBrowserPage({
      url: "https://consent.google.com/m?continue=https://labs.google/flow",
      html: '<html lang="en"><body>Before you continue to Google</body></html>',
    });
    const consentDet = await detectPageState(consentPage);
    expect(consentDet.state).toBe("CONSENT_REQUIRED");
    await expectAdapterErrorCode(
      async () => abortIfHandoffState(consentDet),
      ErrorCode.CONSENT_HANDOFF,
      "CONSENT_REQUIRED",
    );

    const signedOutPage = createMockBrowserPage({
      url: "https://accounts.google.com/v3/signin?client=flow",
    });
    const signedOutDet = await detectPageState(signedOutPage);
    expect(signedOutDet.state).toBe("SIGNED_OUT");
    await expectAdapterErrorCode(
      async () => abortIfHandoffState(signedOutDet),
      ErrorCode.NO_PROFILE,
      "SIGNED_OUT",
    );

    const quotaPage = createMockBrowserPage({
      url: "https://flow.google.com/studio",
      html: '<html lang="zh-Hans"><body>您的额度已用完</body></html>',
    });
    const quotaDet = await detectPageState(quotaPage);
    expect(quotaDet.state).toBe("QUOTA_EXHAUSTED");
    await expectAdapterErrorCode(
      async () => abortIfHandoffState(quotaDet),
      ErrorCode.QUOTA_EXHAUSTED,
      "QUOTA_EXHAUSTED",
    );

    const readyPage = createMockBrowserPage({
      url: "https://flow.google.com/studio",
      locators: { '[data-testid="prompt-box"]': { visible: true } },
    });
    const readyDet = await detectPageState(readyPage, {
      ready: { selectors: ['[data-testid="prompt-box"]'] },
    });
    expect(readyDet.state).toBe("READY");
    expect(() => abortIfHandoffState(readyDet)).not.toThrow();

    const unknownPage = createMockBrowserPage({ url: "https://example.test/blank" });
    expect((await detectPageState(unknownPage)).state).toBe("UNKNOWN_DOM");
  });
});

describe("MultiSelector (§3.2)", () => {
  const publishSelector: MultiSelector = {
    label: "publish-button",
    structural: ['[data-testid="publish-btn"]'],
    attribute: ['button[type="submit"]'],
    accessibleName: [{ role: "button", name: COMMON_LABELS.publish }],
  };

  it("prefers Tier 1 structural over Tier 2 attribute and Tier 3 accessibleName", async () => {
    const page = createMockBrowserPage({
      url: "https://example.test/",
      locators: {
        '[data-testid="publish-btn"]': { visible: true },
        'button[type="submit"]': { visible: true },
      },
      roles: [{ role: "button", name: "Publish", config: { visible: true } }],
    });
    const resolved = await resolveMultiSelector(page, publishSelector, {
      timeoutMs: 50,
      sleep: noopSleep,
    });
    expect(resolved.tier).toBe("structural");
    expect(resolved.matched).toBe('[data-testid="publish-btn"]');
  });

  it("falls back to Tier 3 multilingual accessibleName for EN, RU, zh-Hans and Google-Translated DOM", async () => {
    for (const [lang, label] of [
      ["en", "Publish"],
      ["ru", "Опубликовать"],
      ["zh-Hans", "发布"],
    ] as const) {
      const page = createMockBrowserPage({
        url: "https://example.test/",
        htmlLang: lang,
        googleTranslated: lang === "ru",
        roles: [{ role: "button", name: label, config: { visible: true } }],
      });
      const resolved = await resolveMultiSelector(page, publishSelector, {
        timeoutMs: 50,
        sleep: noopSleep,
      });
      expect(resolved.tier).toBe("accessibleName");
      const langInfo = await detectDomLanguage(page);
      expect(langInfo.htmlLang).toBe(lang);
      expect(langInfo.googleTranslated).toBe(lang === "ru");
    }
    expect(defaultAcceptLanguageHeader()).toBe("en-US,en;q=0.9");
    expect(defaultAcceptLanguageHeader("ru-RU")).toBe("ru-RU,en-US;q=0.8,en;q=0.7");
  });

  it("throws SELECTOR_TIMEOUT with DOM language diagnostics when nothing matches", async () => {
    const page = createMockBrowserPage({
      url: "https://example.test/",
      htmlLang: "de",
      googleTranslated: true,
    });
    const err = await expectAdapterErrorCode(
      () =>
        resolveMultiSelector(page, publishSelector, {
          timeoutMs: 10,
          pollIntervalMs: 5,
          sleep: noopSleep,
        }),
      ErrorCode.SELECTOR_TIMEOUT,
    );
    expect(err.details?.["htmlLang"]).toBe("de");
    expect(err.details?.["googleTranslated"]).toBe(true);
  });
});

describe("performVerifiedAction & EFFECT-01 (§3.3)", () => {
  it("retries reversible action on animation lag and emits redacted trace events", async () => {
    const events: BrowserEngineTraceEvent[] = [];
    let clicks = 0;
    const page = createMockBrowserPage({
      url: "https://www.linkedin.com/feed/?token=must-not-leak",
      locators: { '[data-testid="ready"]': { visible: true } },
    });

    const res = await performVerifiedAction(page, {
      name: "open-composer",
      adapter: "linkedin",
      jobId: "job-1",
      stateRules: { ready: { selectors: ['[data-testid="ready"]'] } },
      execute: async () => {
        clicks += 1;
      },
      verifyEffect: async () => clicks >= 2,
      verifyTimeoutMs: 5,
      verifyPollIntervalMs: 2,
      sleep: noopSleep,
      cadence: new HumanCadence({ seed: 1, sleep: noopSleep }),
      onEvent: (e) => events.push(e),
    });

    expect(res.ok).toBe(true);
    expect(res.attempts).toBe(2);
    expect(res.reconciled).toBe(false);
    expect(events.some((e) => e.outcome === "retry")).toBe(true);
    expect(events.some((e) => e.outcome === "ok")).toBe(true);
    for (const e of events) {
      expect(e.page_url_without_query).toBe("https://www.linkedin.com/feed/");
      expect(JSON.stringify(e)).not.toContain("must-not-leak");
    }
  });

  it("aborts immediately with 0 execute calls on CAPTCHA_OR_VERIFY", async () => {
    let executed = 0;
    const page = createMockBrowserPage({
      url: "https://www.linkedin.com/checkpoint/challenge",
    });

    await expectAdapterErrorCode(
      () =>
        performVerifiedAction(page, {
          name: "click-start-post",
          execute: async () => {
            executed += 1;
          },
          verifyEffect: async () => true,
          sleep: noopSleep,
        }),
      ErrorCode.CAPTCHA_HANDOFF,
      "CAPTCHA_OR_VERIFY",
    );
    expect(executed).toBe(0);
  });

  it("enforces EFFECT-01 single-shot on irreversible actions and runs read-only reconcile", async () => {
    let submitCount = 0;
    const page = createMockBrowserPage({
      url: "https://www.linkedin.com/feed/",
      locators: { '[data-testid="composer"]': { visible: true } },
    });

    // Unconfirmed reconcile -> EFFECT_UNKNOWN, executed ONCE even though maxAttempts=3 was passed.
    const err = await expectAdapterErrorCode(
      () =>
        performVerifiedAction(page, {
          name: "submit-post",
          irreversible: true,
          maxAttempts: 3,
          stateRules: { composing: { selectors: ['[data-testid="composer"]'] } },
          execute: async () => {
            submitCount += 1;
          },
          verifyEffect: async () => false,
          reconcileReadOnly: async () => ({ confirmed: false }),
          verifyTimeoutMs: 5,
          verifyPollIntervalMs: 2,
          sleep: noopSleep,
        }),
      ErrorCode.EFFECT_UNKNOWN,
    );
    expect(submitCount).toBe(1);
    expect(err.details?.["effect_status"]).toBe("UNKNOWN");
    expect(err.details?.["requeue_allowed"]).toBe(false);

    // Confirmed reconcile -> ok: true, reconciled: true, still only 1 submit.
    let submitCount2 = 0;
    const res = await performVerifiedAction(page, {
      name: "submit-post",
      irreversible: true,
      stateRules: { composing: { selectors: ['[data-testid="composer"]'] } },
      execute: async () => {
        submitCount2 += 1;
      },
      verifyEffect: async () => false,
      reconcileReadOnly: async () => ({
        confirmed: true,
        evidence: { postUrl: "https://www.linkedin.com/feed/update/urn:li:activity:123" },
      }),
      verifyTimeoutMs: 5,
      verifyPollIntervalMs: 2,
      sleep: noopSleep,
    });
    expect(submitCount2).toBe(1);
    expect(res.ok).toBe(true);
    expect(res.reconciled).toBe(true);
    expect(res.evidence).toEqual({
      postUrl: "https://www.linkedin.com/feed/update/urn:li:activity:123",
    });
  });
});

describe("ProfileLease (§3.4)", () => {
  it("enforces exclusive per-profile lock with proper-lockfile and fails closed with PROFILE_BUSY", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cf30-lease-"));
    try {
      const lease = await acquireProfileLease(dir);
      expect(lease.pid).toBe(process.pid);

      const err = await expectAdapterErrorCode(
        () => acquireProfileLease(dir, { waitTimeoutMs: 0 }),
        ErrorCode.PROFILE_BUSY,
      );
      expect(err.details?.["requeue"]).toBe(true);

      // Idempotent release
      await lease.release();
      await lease.release();

      // Re-acquiring succeeds cleanly after release
      const ran = await withProfileLease(dir, async (l) => {
        expect(l.profileDir).toBe(dir);
        return "acquired";
      });
      expect(ran).toBe("acquired");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("cleans up stale lock from a dead PID safely", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cf30-stale-"));
    try {
      const sentinel = join(dir, ".arcanada-profile-lease.json");
      await writeFile(
        sentinel,
        JSON.stringify({ pid: 999999, acquiredAt: "2020-01-01T00:00:00Z" }),
      );
      await writeFile(`${sentinel}.lock`, "stale");

      const lease = await acquireProfileLease(dir, {
        isPidAlive: () => false,
      });
      expect(lease.pid).toBe(process.pid);
      await lease.release();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("10-case negative-scenario matrix (§3.5)", () => {
  it("runs all 10 mandatory negative scenarios offline with 100% PASS", async () => {
    expect(NEGATIVE_SCENARIO_CASES).toHaveLength(10);
    const dir = await mkdtemp(join(tmpdir(), "cf30-matrix-"));
    try {
      const result = await runNegativeScenarioMatrix({
        signed_out_redirect: async () => {
          const page = createMockBrowserPage({ url: "https://www.linkedin.com/uas/login" });
          await expectAdapterErrorCode(
            () =>
              performVerifiedAction(page, {
                name: "open-feed",
                execute: async () => undefined,
                verifyEffect: async () => true,
                sleep: noopSleep,
              }),
            ErrorCode.NO_PROFILE,
            "SIGNED_OUT",
          );
        },
        captcha_or_verify: async () => {
          let calls = 0;
          const page = createMockBrowserPage({ url: "https://example.test/checkpoint/verify" });
          await expectAdapterErrorCode(
            () =>
              performVerifiedAction(page, {
                name: "submit",
                execute: async () => {
                  calls += 1;
                },
                verifyEffect: async () => true,
                sleep: noopSleep,
              }),
            ErrorCode.CAPTCHA_HANDOFF,
            "CAPTCHA_OR_VERIFY",
          );
          expect(calls).toBe(0);
        },
        consent_dialog: async () => {
          let clicks = 0;
          const page = createMockBrowserPage({ url: "https://consent.google.com/ml" });
          await expectAdapterErrorCode(
            () =>
              performVerifiedAction(page, {
                name: "open-flow",
                execute: async () => {
                  clicks += 1;
                },
                verifyEffect: async () => true,
                sleep: noopSleep,
              }),
            ErrorCode.CONSENT_HANDOFF,
            "CONSENT_REQUIRED",
          );
          expect(clicks).toBe(0);
        },
        language_flipped_or_translated: async () => {
          const page = createMockBrowserPage({
            url: "https://example.test/compose",
            htmlLang: "ru",
            googleTranslated: true,
            roles: [{ role: "button", name: "Опубликовать", config: { visible: true } }],
          });
          const resolved = await resolveMultiSelector(
            page,
            {
              label: "publish",
              accessibleName: [{ role: "button", name: COMMON_LABELS.publish }],
            },
            { timeoutMs: 20, sleep: noopSleep },
          );
          expect(resolved.tier).toBe("accessibleName");
        },
        animation_lag_retry: async () => {
          let attempt = 0;
          const page = createMockBrowserPage({
            url: "https://example.test/compose",
            locators: { '[data-testid="ready"]': { visible: true } },
          });
          const res = await performVerifiedAction(page, {
            name: "open-modal",
            stateRules: { ready: { selectors: ['[data-testid="ready"]'] } },
            execute: async () => {
              attempt += 1;
            },
            verifyEffect: async () => attempt === 2,
            verifyTimeoutMs: 5,
            verifyPollIntervalMs: 2,
            sleep: noopSleep,
            cadence: new HumanCadence({ seed: 2, sleep: noopSleep }),
          });
          expect(res.attempts).toBe(2);
        },
        unexpected_modal_blocking: async () => {
          const page = createMockBrowserPage({
            url: "https://example.test/feed",
            locators: { '[data-testid*="promo-modal"]': { visible: true } },
          });
          const det = await detectPageState(page);
          expect(det.state).toBe("MODAL_BLOCKING");
        },
        upload_rejected: async () => {
          const page = createMockBrowserPage({
            url: "https://example.test/compose",
            locators: { '[data-testid="composer"]': { visible: true } },
          });
          await expectAdapterErrorCode(
            () =>
              performVerifiedAction(page, {
                name: "upload-media",
                maxAttempts: 1,
                stateRules: { composing: { selectors: ['[data-testid="composer"]'] } },
                execute: async () => undefined,
                verifyEffect: async () => false,
                verifyTimeoutMs: 5,
                verifyPollIntervalMs: 2,
                sleep: noopSleep,
              }),
            ErrorCode.VERIFY_FAILED,
          );
        },
        profile_locked: async () => {
          const lease = await acquireProfileLease(dir);
          try {
            await expectAdapterErrorCode(
              () => acquireProfileLease(dir, { waitTimeoutMs: 0 }),
              ErrorCode.PROFILE_BUSY,
            );
          } finally {
            await lease.release();
          }
        },
        irreversible_timeout_reconcile: async () => {
          let submits = 0;
          const page = createMockBrowserPage({
            url: "https://example.test/compose",
            locators: { '[data-testid="composer"]': { visible: true } },
          });
          await expectAdapterErrorCode(
            () =>
              performVerifiedAction(page, {
                name: "publish-irreversible",
                irreversible: true,
                stateRules: { composing: { selectors: ['[data-testid="composer"]'] } },
                execute: async () => {
                  submits += 1;
                },
                verifyEffect: async () => false,
                reconcileReadOnly: async () => ({ confirmed: false }),
                verifyTimeoutMs: 5,
                verifyPollIntervalMs: 2,
                sleep: noopSleep,
              }),
            ErrorCode.EFFECT_UNKNOWN,
          );
          expect(submits).toBe(1);
        },
        quota_exhausted: async () => {
          const page = createMockBrowserPage({
            url: "https://flow.google.com/studio",
            html: '<html lang="en"><body>You are out of credits for today</body></html>',
          });
          await expectAdapterErrorCode(
            () =>
              performVerifiedAction(page, {
                name: "generate-cover",
                execute: async () => undefined,
                verifyEffect: async () => true,
                sleep: noopSleep,
              }),
            ErrorCode.QUOTA_EXHAUSTED,
            "QUOTA_EXHAUSTED",
          );
        },
      });

      expect(result.failed).toEqual([]);
      expect(result.passed).toHaveLength(10);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
