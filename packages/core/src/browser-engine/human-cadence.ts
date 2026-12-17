import { AdapterError, ErrorCode } from "../errors.js";
import type { BoundingBoxLike, BrowserLocatorLike, BrowserPageLike } from "./types.js";

/**
 * Default HumanCadence bounds per CF-DETERMINISTIC-SCRIPTS-AND-QUEUE-SPEC v1.2 §3.6:
 * - Routine inter-action pauses: 120–550 ms
 * - Post-navigation / modal / upload settle pauses: 400–1200 ms
 * - Safe-interior bounding box targeting: 20%–80% of width and height
 *
 * Strict Anti-Circumvention Boundary (D90 (f)):
 * HumanCadence exists strictly for natural, non-bursty UI interaction inside the
 * operator's own signed-in session. It NEVER applies stealth patches, fingerprint
 * spoofing, anti-detect evasions, CAPTCHA solvers, or rate-limit workarounds.
 */
export const DEFAULT_CADENCE_BOUNDS = {
  routineMinMs: 120,
  routineMaxMs: 550,
  settleMinMs: 400,
  settleMaxMs: 1_200,
  typingMinMs: 35,
  typingMaxMs: 115,
  safeBoxMinRatio: 0.2,
  safeBoxMaxRatio: 0.8,
} as const;

export interface SafeBoxPoint {
  /** Absolute page X coordinate. */
  x: number;
  /** Absolute page Y coordinate. */
  y: number;
  /** Relative offset inside the element (for Playwright `locator.click({ position })`). */
  offsetX: number;
  /** Relative offset inside the element (for Playwright `locator.click({ position })`). */
  offsetY: number;
  /** Normalized X ratio within [safeBoxMinRatio, safeBoxMaxRatio]. */
  ratioX: number;
  /** Normalized Y ratio within [safeBoxMinRatio, safeBoxMaxRatio]. */
  ratioY: number;
}

export interface HumanCadenceOptions {
  /** Injectable PRNG seed for 100% deterministic offline unit & fixture tests. */
  seed?: number;
  /** Minimum routine inter-action delay in ms (default: 120, must be >= 1). */
  routineMinMs?: number;
  /** Maximum routine inter-action delay in ms (default: 550). */
  routineMaxMs?: number;
  /** Minimum post-navigation/modal/upload settle delay in ms (default: 400, must be >= 1). */
  settleMinMs?: number;
  /** Maximum post-navigation/modal/upload settle delay in ms (default: 1200). */
  settleMaxMs?: number;
  /** Minimum per-character typing delay in ms (default: 35, must be >= 1). */
  typingMinMs?: number;
  /** Maximum per-character typing delay in ms (default: 115). */
  typingMaxMs?: number;
  /** Lower ratio bound inside element bounding box (default: 0.20, clamped to [0.10, 0.45]). */
  safeBoxMinRatio?: number;
  /** Upper ratio bound inside element bounding box (default: 0.80, clamped to [0.55, 0.90]). */
  safeBoxMaxRatio?: number;
  /** Injectable sleep implementation (defaults to real setTimeout). */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Deterministic Mulberry32 PRNG returning floats in [0, 1).
 * Used when `seed` is provided so offline tests are 100% reproducible.
 */
export function createSeededPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function validateRange(label: string, min: number, max: number): [number, number] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < 1 || max < min) {
    throw new AdapterError(
      ErrorCode.INVALID_ARGS,
      `HumanCadence invalid ${label} range: [${min}, ${max}] (requires finite 1 <= min <= max)`,
      { label, min, max },
    );
  }
  return [min, max];
}

function clampSafeBoxRatio(minRatio: number, maxRatio: number): [number, number] {
  if (!Number.isFinite(minRatio) || !Number.isFinite(maxRatio)) {
    throw new AdapterError(
      ErrorCode.INVALID_ARGS,
      `HumanCadence safeBox ratios must be finite numbers`,
      { minRatio, maxRatio },
    );
  }
  const clampedMin = Math.min(0.45, Math.max(0.1, minRatio));
  const clampedMax = Math.max(0.55, Math.min(0.9, maxRatio));
  if (clampedMin >= clampedMax) {
    throw new AdapterError(
      ErrorCode.INVALID_ARGS,
      `HumanCadence safeBox minRatio (${clampedMin}) must be < maxRatio (${clampedMax})`,
      { minRatio, maxRatio },
    );
  }
  return [clampedMin, clampedMax];
}

/**
 * Pick a varied coordinate inside the safe central interior (default 20%–80%)
 * of an element's bounding box so clicks never hit unstable edges or the exact
 * same center pixel every run.
 */
export function pickSafeBoxPoint(
  box: BoundingBoxLike | null | undefined,
  rng: () => number = Math.random,
  minRatio: number = DEFAULT_CADENCE_BOUNDS.safeBoxMinRatio,
  maxRatio: number = DEFAULT_CADENCE_BOUNDS.safeBoxMaxRatio,
): SafeBoxPoint {
  if (!box || !Number.isFinite(box.width) || !Number.isFinite(box.height)) {
    throw new AdapterError(
      ErrorCode.VERIFY_FAILED,
      "cannot target element: boundingBox() returned null or non-finite dimensions",
    );
  }
  if (box.width <= 0 || box.height <= 0) {
    throw new AdapterError(
      ErrorCode.VERIFY_FAILED,
      `cannot target element with zero/negative bounding box (${box.width}x${box.height})`,
      { width: box.width, height: box.height },
    );
  }
  const [lo, hi] = clampSafeBoxRatio(minRatio, maxRatio);
  const span = hi - lo;
  const rX = lo + Math.min(1, Math.max(0, rng())) * span;
  const rY = lo + Math.min(1, Math.max(0, rng())) * span;
  const offsetX = Math.round(box.width * rX * 100) / 100;
  const offsetY = Math.round(box.height * rY * 100) / 100;
  return {
    x: Math.round((box.x + offsetX) * 100) / 100,
    y: Math.round((box.y + offsetY) * 100) / 100,
    offsetX,
    offsetY,
    ratioX: rX,
    ratioY: rY,
  };
}

export class HumanCadence {
  readonly routineMinMs: number;
  readonly routineMaxMs: number;
  readonly settleMinMs: number;
  readonly settleMaxMs: number;
  readonly typingMinMs: number;
  readonly typingMaxMs: number;
  readonly safeBoxMinRatio: number;
  readonly safeBoxMaxRatio: number;
  private readonly rng: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(options: HumanCadenceOptions = {}) {
    [this.routineMinMs, this.routineMaxMs] = validateRange(
      "routine",
      options.routineMinMs ?? DEFAULT_CADENCE_BOUNDS.routineMinMs,
      options.routineMaxMs ?? DEFAULT_CADENCE_BOUNDS.routineMaxMs,
    );
    [this.settleMinMs, this.settleMaxMs] = validateRange(
      "settle",
      options.settleMinMs ?? DEFAULT_CADENCE_BOUNDS.settleMinMs,
      options.settleMaxMs ?? DEFAULT_CADENCE_BOUNDS.settleMaxMs,
    );
    [this.typingMinMs, this.typingMaxMs] = validateRange(
      "typing",
      options.typingMinMs ?? DEFAULT_CADENCE_BOUNDS.typingMinMs,
      options.typingMaxMs ?? DEFAULT_CADENCE_BOUNDS.typingMaxMs,
    );
    [this.safeBoxMinRatio, this.safeBoxMaxRatio] = clampSafeBoxRatio(
      options.safeBoxMinRatio ?? DEFAULT_CADENCE_BOUNDS.safeBoxMinRatio,
      options.safeBoxMaxRatio ?? DEFAULT_CADENCE_BOUNDS.safeBoxMaxRatio,
    );
    this.rng = options.seed !== undefined ? createSeededPrng(options.seed) : Math.random;
    this.sleepFn = options.sleep ?? defaultSleep;
  }

  private sampleInt(min: number, max: number): number {
    const raw = Math.min(1, Math.max(0, this.rng()));
    return Math.min(max, Math.max(min, Math.floor(min + raw * (max - min + 1))));
  }

  /** Sample a routine inter-action pause in [routineMinMs, routineMaxMs] (default 120–550 ms). */
  nextRoutineDelayMs(): number {
    return this.sampleInt(this.routineMinMs, this.routineMaxMs);
  }

  /** Sample a post-navigation/modal/upload settle pause in [settleMinMs, settleMaxMs] (default 400–1200 ms). */
  nextSettleDelayMs(): number {
    return this.sampleInt(this.settleMinMs, this.settleMaxMs);
  }

  /** Sample a per-character typing delay in [typingMinMs, typingMaxMs] (default 35–115 ms). */
  nextTypingDelayMs(): number {
    return this.sampleInt(this.typingMinMs, this.typingMaxMs);
  }

  /** Pause for a sampled routine inter-action interval and return the exact duration in ms. */
  async pauseRoutine(): Promise<number> {
    const ms = this.nextRoutineDelayMs();
    await this.sleepFn(ms);
    return ms;
  }

  /** Pause for a sampled settle interval and return the exact duration in ms. */
  async pauseSettle(): Promise<number> {
    const ms = this.nextSettleDelayMs();
    await this.sleepFn(ms);
    return ms;
  }

  /** Pick a varied safe-interior point inside `box` (default 20%–80% of width & height). */
  pickPoint(box: BoundingBoxLike | null | undefined): SafeBoxPoint {
    return pickSafeBoxPoint(box, this.rng, this.safeBoxMinRatio, this.safeBoxMaxRatio);
  }

  /**
   * Click a visible locator at a varied safe-interior bounding-box point after a routine pause.
   */
  async clickLocator(
    locator: BrowserLocatorLike,
    options?: { timeout?: number; skipPrePause?: boolean },
  ): Promise<SafeBoxPoint> {
    const visible = await locator
      .isVisible(options?.timeout !== undefined ? { timeout: options.timeout } : undefined)
      .catch(() => false);
    if (!visible) {
      throw new AdapterError(
        ErrorCode.VERIFY_FAILED,
        "HumanCadence.clickLocator: target locator is not visible",
      );
    }
    const box = await locator.boundingBox(
      options?.timeout !== undefined ? { timeout: options.timeout } : undefined,
    );
    const point = this.pickPoint(box);
    if (!options?.skipPrePause) {
      await this.pauseRoutine();
    }
    await locator.click({
      position: { x: point.offsetX, y: point.offsetY },
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    });
    return point;
  }

  /**
   * Type short text with realistic per-character cadence (never instant burst dumps).
   * For long body copy or media files where Publisher policy §6.4 requires clipboard paste,
   * use clipboard paste instead.
   */
  async typeText(page: BrowserPageLike, text: string): Promise<number> {
    if (!page.keyboard) {
      throw new AdapterError(
        ErrorCode.INTERNAL_PANIC,
        "HumanCadence.typeText: page.keyboard is unavailable",
      );
    }
    let totalDelayMs = 0;
    for (const ch of text) {
      const delay = this.nextTypingDelayMs();
      await page.keyboard.type(ch, { delay });
      totalDelayMs += delay;
    }
    return totalDelayMs;
  }
}
