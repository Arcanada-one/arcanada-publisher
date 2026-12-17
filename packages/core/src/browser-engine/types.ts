import type { ErrorCode } from "../errors.js";

/**
 * Explicit page state taxonomy required by CF-30 (CF-DETERMINISTIC-SCRIPTS-AND-QUEUE-SPEC §3.1).
 * Every browser action runs state detection before major actions and after retry failures.
 */
export const PAGE_STATES = [
  "SIGNED_OUT",
  "CAPTCHA_OR_VERIFY",
  "CONSENT_REQUIRED",
  "QUOTA_EXHAUSTED",
  "MODAL_BLOCKING",
  "READY",
  "COMPOSING",
  "GENERATING",
  "SUBMITTING",
  "COMPLETED",
  "UNKNOWN_DOM",
] as const;

export type PageState = (typeof PAGE_STATES)[number];

export interface BoundingBoxLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserMouseLike {
  move(x: number, y: number, options?: { steps?: number }): Promise<void>;
  click(x: number, y: number): Promise<void>;
}

export interface BrowserKeyboardLike {
  type(text: string, options?: { delay?: number }): Promise<void>;
  press?(key: string): Promise<void>;
}

/**
 * Minimal structural subset of Playwright's `Locator` used by the browser kernel.
 * Keeps `@arcanada/publisher-core` free of a hard runtime dependency on Playwright
 * while remaining 100% assignable from real Playwright `Locator` instances.
 */
export interface BrowserLocatorLike {
  first(): BrowserLocatorLike;
  count(): Promise<number>;
  isVisible(options?: { timeout?: number }): Promise<boolean>;
  boundingBox(options?: { timeout?: number }): Promise<BoundingBoxLike | null>;
  click(options?: { position?: { x: number; y: number }; timeout?: number }): Promise<void>;
  fill?(value: string, options?: { timeout?: number }): Promise<void>;
  textContent?(options?: { timeout?: number }): Promise<string | null>;
  getAttribute?(name: string, options?: { timeout?: number }): Promise<string | null>;
}

export type AriaRoleLike =
  | "button"
  | "textbox"
  | "dialog"
  | "tab"
  | "menuitem"
  | "link"
  | "checkbox"
  | "combobox"
  | "option"
  | "region"
  | "main"
  | "navigation"
  | "status"
  | "alert";

/**
 * Minimal structural subset of Playwright's `Page` used by the browser kernel.
 */
export interface BrowserPageLike {
  url(): string;
  locator(selector: string): BrowserLocatorLike;
  getByRole(
    role: AriaRoleLike,
    options?: { name?: string | RegExp; exact?: boolean },
  ): BrowserLocatorLike;
  content?(): Promise<string>;
  evaluate?<R, Arg = unknown>(pageFunction: (arg: Arg) => R | Promise<R>, arg?: Arg): Promise<R>;
  mouse?: BrowserMouseLike;
  keyboard?: BrowserKeyboardLike;
  waitForTimeout?(timeout: number): Promise<void>;
  isClosed?(): boolean;
}

export type TraceOutcome = "started" | "ok" | "retry" | "aborted" | "failed" | "unknown";

/**
 * Structured provenance / trace record emitted by the browser kernel (CF-30 / CF-34).
 * Strictly redacted: zero cookies, bearer tokens, raw PII, or URL query strings.
 */
export interface BrowserEngineTraceEvent {
  ts_utc: string;
  adapter?: string;
  job_id?: string;
  action: string;
  state: PageState;
  error_code?: ErrorCode;
  attempt: number;
  duration_ms: number;
  outcome: TraceOutcome;
  page_url_without_query: string;
  details?: Record<string, unknown>;
}
