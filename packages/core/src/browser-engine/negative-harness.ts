import { AdapterError, ErrorCode } from "../errors.js";
import type {
  AriaRoleLike,
  BoundingBoxLike,
  BrowserLocatorLike,
  BrowserPageLike,
} from "./types.js";

/**
 * Canonical 10-case negative-scenario matrix required for every browser adapter & runner
 * by CF-DETERMINISTIC-SCRIPTS-AND-QUEUE-SPEC v1.2 §3.5.
 */
export const NEGATIVE_SCENARIO_CASES = [
  "signed_out_redirect",
  "captcha_or_verify",
  "consent_dialog",
  "language_flipped_or_translated",
  "animation_lag_retry",
  "unexpected_modal_blocking",
  "upload_rejected",
  "profile_locked",
  "irreversible_timeout_reconcile",
  "quota_exhausted",
] as const;

export type NegativeScenarioCase = (typeof NEGATIVE_SCENARIO_CASES)[number];

export interface MockLocatorConfig {
  visible?: boolean | (() => boolean);
  box?: BoundingBoxLike | null;
  onClick?: (options?: { position?: { x: number; y: number } }) => void | Promise<void>;
  text?: string;
}

export interface MockBrowserPageConfig {
  url: string;
  html?: string;
  htmlLang?: string | null;
  googleTranslated?: boolean;
  locators?: Record<string, MockLocatorConfig>;
  roles?: Array<{
    role: AriaRoleLike;
    name: string;
    config: MockLocatorConfig;
  }>;
}

function makeMockLocator(cfg: MockLocatorConfig | undefined): BrowserLocatorLike {
  const isVis = (): boolean => {
    if (!cfg) return false;
    return typeof cfg.visible === "function" ? cfg.visible() : (cfg.visible ?? true);
  };
  const loc: BrowserLocatorLike = {
    first() {
      return loc;
    },
    async count() {
      return cfg ? 1 : 0;
    },
    async isVisible() {
      return isVis();
    },
    async boundingBox() {
      if (!isVis()) return null;
      return cfg?.box === undefined ? { x: 100, y: 100, width: 120, height: 40 } : cfg.box;
    },
    async click(options) {
      if (!isVis()) {
        throw new Error("MockLocator: element is not visible");
      }
      await cfg?.onClick?.(options);
    },
    async textContent() {
      return cfg?.text ?? null;
    },
  };
  return loc;
}

/**
 * Offline, zero-network mock `BrowserPageLike` builder for deterministic unit tests
 * and the 10-case negative-scenario matrix.
 */
export function createMockBrowserPage(config: MockBrowserPageConfig): BrowserPageLike {
  const htmlLang = config.htmlLang ?? null;
  const googleTranslated = config.googleTranslated ?? false;
  const synthesizedHtml =
    config.html ??
    `<html${htmlLang ? ` lang="${htmlLang}"` : ""}${googleTranslated ? ' class="translated-ltr"' : ""}><body></body></html>`;

  return {
    url: () => config.url,
    content: async () => synthesizedHtml,
    locator: (selector: string) => makeMockLocator(config.locators?.[selector]),
    getByRole: (role: AriaRoleLike, options?: { name?: string | RegExp; exact?: boolean }) => {
      const hit = (config.roles ?? []).find((entry) => {
        if (entry.role !== role) return false;
        if (!options?.name) return true;
        if (options.name instanceof RegExp) return options.name.test(entry.name);
        return options.exact ? entry.name === options.name : entry.name.includes(options.name);
      });
      return makeMockLocator(hit?.config);
    },
    keyboard: {
      async type() {
        // no-op for offline mock
      },
    },
    isClosed: () => false,
  };
}

export type NegativeScenarioRunners = Record<NegativeScenarioCase, () => Promise<void>>;

export interface NegativeScenarioMatrixResult {
  passed: NegativeScenarioCase[];
  failed: Array<{ scenario: NegativeScenarioCase; error: string }>;
}

/**
 * Execute all 10 mandatory negative scenarios and report pass/fail per case.
 */
export async function runNegativeScenarioMatrix(
  runners: NegativeScenarioRunners,
): Promise<NegativeScenarioMatrixResult> {
  const passed: NegativeScenarioCase[] = [];
  const failed: Array<{ scenario: NegativeScenarioCase; error: string }> = [];

  for (const scenario of NEGATIVE_SCENARIO_CASES) {
    try {
      await runners[scenario]();
      passed.push(scenario);
    } catch (err) {
      failed.push({
        scenario,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { passed, failed };
}

/**
 * Helper assertion for negative-scenario tests: asserts `fn` rejects with an `AdapterError`
 * matching `expectedCode` (and optional `expectedLastPageState`).
 */
export async function expectAdapterErrorCode(
  fn: () => Promise<unknown>,
  expectedCode: ErrorCode,
  expectedLastPageState?: string,
): Promise<AdapterError> {
  try {
    await fn();
  } catch (err) {
    if (!(err instanceof AdapterError)) {
      throw new Error(
        `expected AdapterError(${ErrorCode[expectedCode]}), got ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (err.code !== expectedCode) {
      throw new Error(
        `expected ErrorCode.${ErrorCode[expectedCode]} (${expectedCode}), got ErrorCode.${ErrorCode[err.code]} (${err.code}): ${err.message}`,
      );
    }
    if (
      expectedLastPageState !== undefined &&
      err.details?.["last_page_state"] !== expectedLastPageState
    ) {
      throw new Error(
        `expected last_page_state='${expectedLastPageState}', got '${String(err.details?.["last_page_state"])}'`,
      );
    }
    return err;
  }
  throw new Error(
    `expected rejection with AdapterError(${ErrorCode[expectedCode]}), but promise resolved`,
  );
}
