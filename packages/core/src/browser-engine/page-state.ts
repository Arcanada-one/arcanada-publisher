import { AdapterError, ErrorCode } from "../errors.js";
import { stripUrlQuery } from "./trace.js";
import type { BrowserPageLike, PageState } from "./types.js";

export interface PageStateDetectionResult {
  state: PageState;
  /** Sanitized URL with query string and fragment stripped. */
  url: string;
  htmlLang: string | null;
  googleTranslated: boolean;
  reason: string;
  matchedSelector?: string;
}

export interface PageStateMatcher {
  /** URL regexes checked against the raw page URL. */
  urlPatterns?: readonly RegExp[];
  /** CSS selectors checked via `page.locator(sel).first().isVisible()`. */
  selectors?: readonly string[];
  /** Multilingual text regexes checked against page text / HTML when provided. */
  textPatterns?: readonly RegExp[];
}

export interface PageStateRules {
  captchaOrVerify?: PageStateMatcher;
  consentRequired?: PageStateMatcher;
  signedOut?: PageStateMatcher;
  quotaExhausted?: PageStateMatcher;
  modalBlocking?: PageStateMatcher;
  submitting?: PageStateMatcher;
  generating?: PageStateMatcher;
  composing?: PageStateMatcher;
  completed?: PageStateMatcher;
  ready?: PageStateMatcher;
}

/**
 * Default multilingual & structural fail-closed detectors (EN, RU, zh-Hans + Google Translate).
 * Adapters extend these with site-specific READY / COMPOSING / GENERATING / SUBMITTING / COMPLETED matchers.
 */
export const DEFAULT_PAGE_STATE_RULES: Required<
  Pick<
    PageStateRules,
    "captchaOrVerify" | "consentRequired" | "signedOut" | "quotaExhausted" | "modalBlocking"
  >
> = {
  captchaOrVerify: {
    urlPatterns: [
      /\/(checkpoint|challenge|captcha|security-check|verify)\b/i,
      /recaptcha|hcaptcha|turnstile/i,
    ],
    selectors: [
      'iframe[src*="recaptcha"]',
      'iframe[src*="hcaptcha"]',
      'iframe[src*="challenges.cloudflare.com"]',
      '[data-testid*="captcha"]',
      '[id*="captcha"]',
      '[class*="captcha"]',
    ],
    textPatterns: [
      /verify it'?s you/i,
      /confirm your identity/i,
      /are you a robot/i,
      /security verification/i,
      /unusual traffic/i,
      /подтвердите,?\s*что это вы/i,
      /проверка безопасности/i,
      /вы не робот/i,
      /验证您的身份/i,
      /人机验证/i,
      /安全验证/i,
    ],
  },
  consentRequired: {
    urlPatterns: [/consent\.google\./i, /\/consent\b/i, /\/cookie-consent\b/i],
    selectors: ['[data-testid*="consent"]', '[id*="consent-dialog"]', 'form[action*="consent"]'],
    textPatterns: [
      /before you continue to/i,
      /accept all cookies/i,
      /terms of service have been updated/i,
      /примите условия использования/i,
      /прежде чем продолжить/i,
      /继续之前/i,
      /接受所有\s*cookie/i,
    ],
  },
  signedOut: {
    urlPatterns: [
      /\/(login|signin|sign-in|uas\/login|authwall|ServiceLogin)\b/i,
      /accounts\.google\.com\/(v3\/signin|ServiceLogin|AccountChooser)/i,
    ],
    selectors: [
      'form[action*="login"] input[type="password"]',
      'form[action*="signin"] input[type="password"]',
      'input[name="session_password"]',
    ],
    textPatterns: [
      /sign in to continue/i,
      /log in to your account/i,
      /войдите в аккаунт/i,
      /войти в систему/i,
      /登录您的账号/i,
      /请先登录/i,
    ],
  },
  quotaExhausted: {
    selectors: ['[data-testid*="quota-exhausted"]', '[data-testid*="credit-limit"]'],
    textPatterns: [
      /out of credits/i,
      /no credits remaining/i,
      /quota exceeded/i,
      /daily limit reached/i,
      /кредиты закончились/i,
      /лимит исчерпан/i,
      /额度已用完/i,
      /已达到每日上限/i,
    ],
  },
  modalBlocking: {
    selectors: [
      '[data-testid*="promo-modal"]',
      '[data-testid*="cookie-banner"]',
      '[role="dialog"][aria-modal="true"][data-blocking="true"]',
    ],
  },
};

function mergeMatchers(
  base: PageStateMatcher | undefined,
  extra: PageStateMatcher | undefined,
): PageStateMatcher {
  return {
    urlPatterns: [...(base?.urlPatterns ?? []), ...(extra?.urlPatterns ?? [])],
    selectors: [...(base?.selectors ?? []), ...(extra?.selectors ?? [])],
    textPatterns: [...(base?.textPatterns ?? []), ...(extra?.textPatterns ?? [])],
  };
}

async function readDomLanguageInfo(
  page: BrowserPageLike,
): Promise<{ htmlLang: string | null; googleTranslated: boolean }> {
  if (typeof page.evaluate === "function") {
    try {
      const info = await page.evaluate(() => {
        const doc = (
          globalThis as {
            document?: {
              documentElement?: { getAttribute(n: string): string | null; className?: string };
            };
          }
        ).document;
        const root = doc?.documentElement;
        if (!root) return { htmlLang: null, googleTranslated: false };
        const htmlLang = root.getAttribute("lang") ?? null;
        const cls = typeof root.className === "string" ? root.className : "";
        const googleTranslated =
          /\btranslated-(ltr|rtl)\b/i.test(cls) || cls.includes("translated-");
        return { htmlLang, googleTranslated };
      });
      if (info && typeof info === "object") {
        return info;
      }
    } catch {
      // Non-fatal: fallback to content inspection below.
    }
  }
  if (typeof page.content === "function") {
    try {
      const html = await page.content();
      const langMatch = /<html[^>]*\blang=["']([^"']+)["']/i.exec(html);
      const classMatch = /<html[^>]*\bclass=["']([^"']+)["']/i.exec(html);
      const cls = classMatch?.[1] ?? "";
      return {
        htmlLang: langMatch?.[1] ?? null,
        googleTranslated: /\btranslated-/i.test(cls),
      };
    } catch {
      // ignore
    }
  }
  return { htmlLang: null, googleTranslated: false };
}

async function matchState(
  page: BrowserPageLike,
  rawUrl: string,
  pageTextProvider: () => Promise<string>,
  matcher: PageStateMatcher | undefined,
): Promise<{ matched: boolean; reason: string; matchedSelector?: string }> {
  if (!matcher) return { matched: false, reason: "" };

  for (const re of matcher.urlPatterns ?? []) {
    if (re.test(rawUrl)) {
      return { matched: true, reason: `url matched ${re.source}` };
    }
  }

  for (const selector of matcher.selectors ?? []) {
    try {
      const visible = await page.locator(selector).first().isVisible();
      if (visible) {
        return { matched: true, reason: `selector visible`, matchedSelector: selector };
      }
    } catch {
      // Selector evaluation error is non-fatal; continue checking.
    }
  }

  if ((matcher.textPatterns?.length ?? 0) > 0) {
    const text = await pageTextProvider();
    if (text) {
      for (const re of matcher.textPatterns ?? []) {
        if (re.test(text)) {
          return { matched: true, reason: `text matched ${re.source}` };
        }
      }
    }
  }

  return { matched: false, reason: "" };
}

/**
 * Explicitly inspect the current browser/DOM state before or after an action (CF-30 §3.1).
 *
 * Fail-closed precedence order:
 * 1. CAPTCHA_OR_VERIFY
 * 2. CONSENT_REQUIRED
 * 3. SIGNED_OUT
 * 4. QUOTA_EXHAUSTED
 * 5. MODAL_BLOCKING
 * 6. SUBMITTING -> GENERATING -> COMPOSING -> COMPLETED -> READY
 * 7. UNKNOWN_DOM
 */
export async function detectPageState(
  page: BrowserPageLike,
  rules: PageStateRules = {},
): Promise<PageStateDetectionResult> {
  const rawUrl = page.url();
  const safeUrl = stripUrlQuery(rawUrl);
  const { htmlLang, googleTranslated } = await readDomLanguageInfo(page);

  let cachedText: string | null = null;
  const getPageText = async (): Promise<string> => {
    if (cachedText !== null) return cachedText;
    if (typeof page.content === "function") {
      try {
        cachedText = await page.content();
        return cachedText;
      } catch {
        cachedText = "";
        return "";
      }
    }
    cachedText = "";
    return "";
  };

  const orderedChecks: Array<{ state: PageState; matcher: PageStateMatcher | undefined }> = [
    {
      state: "CAPTCHA_OR_VERIFY",
      matcher: mergeMatchers(DEFAULT_PAGE_STATE_RULES.captchaOrVerify, rules.captchaOrVerify),
    },
    {
      state: "CONSENT_REQUIRED",
      matcher: mergeMatchers(DEFAULT_PAGE_STATE_RULES.consentRequired, rules.consentRequired),
    },
    {
      state: "SIGNED_OUT",
      matcher: mergeMatchers(DEFAULT_PAGE_STATE_RULES.signedOut, rules.signedOut),
    },
    {
      state: "QUOTA_EXHAUSTED",
      matcher: mergeMatchers(DEFAULT_PAGE_STATE_RULES.quotaExhausted, rules.quotaExhausted),
    },
    {
      state: "MODAL_BLOCKING",
      matcher: mergeMatchers(DEFAULT_PAGE_STATE_RULES.modalBlocking, rules.modalBlocking),
    },
    { state: "SUBMITTING", matcher: rules.submitting },
    { state: "GENERATING", matcher: rules.generating },
    { state: "COMPOSING", matcher: rules.composing },
    { state: "COMPLETED", matcher: rules.completed },
    { state: "READY", matcher: rules.ready },
  ];

  for (const check of orderedChecks) {
    const res = await matchState(page, rawUrl, getPageText, check.matcher);
    if (res.matched) {
      const out: PageStateDetectionResult = {
        state: check.state,
        url: safeUrl,
        htmlLang,
        googleTranslated,
        reason: res.reason,
      };
      if (res.matchedSelector !== undefined) {
        out.matchedSelector = res.matchedSelector;
      }
      return out;
    }
  }

  return {
    state: "UNKNOWN_DOM",
    url: safeUrl,
    htmlLang,
    googleTranslated,
    reason: "no state rule matched",
  };
}

/**
 * Fail closed on terminal handoff/abort states (D90 (f) / D90 (i) / CF-30 §3.1):
 * - CAPTCHA_OR_VERIFY -> ErrorCode.CAPTCHA_HANDOFF (never retry, never bypass)
 * - CONSENT_REQUIRED  -> ErrorCode.CONSENT_HANDOFF (never click, never retry)
 * - SIGNED_OUT        -> ErrorCode.NO_PROFILE
 * - QUOTA_EXHAUSTED   -> ErrorCode.QUOTA_EXHAUSTED
 */
export function abortIfHandoffState(detection: PageStateDetectionResult): void {
  const details: Record<string, unknown> = {
    last_page_state: detection.state,
    url: detection.url,
    htmlLang: detection.htmlLang,
    googleTranslated: detection.googleTranslated,
    reason: detection.reason,
    retryable: false,
  };
  if (detection.matchedSelector !== undefined) {
    details["matchedSelector"] = detection.matchedSelector;
  }

  switch (detection.state) {
    case "CAPTCHA_OR_VERIFY":
      throw new AdapterError(
        ErrorCode.CAPTCHA_HANDOFF,
        `CAPTCHA or human-verification challenge detected (${detection.reason}); aborting immediately for operator handoff`,
        { ...details, handoff: true },
      );
    case "CONSENT_REQUIRED":
      throw new AdapterError(
        ErrorCode.CONSENT_HANDOFF,
        `Consent/terms dialog detected (${detection.reason}); aborting without clicking for operator handoff`,
        { ...details, handoff: true },
      );
    case "SIGNED_OUT":
      throw new AdapterError(
        ErrorCode.NO_PROFILE,
        `Browser session is signed out (${detection.reason}); operator re-login required`,
        details,
      );
    case "QUOTA_EXHAUSTED":
      throw new AdapterError(
        ErrorCode.QUOTA_EXHAUSTED,
        `Service quota/credits exhausted (${detection.reason}); halting cleanly`,
        details,
      );
    default:
      return;
  }
}
