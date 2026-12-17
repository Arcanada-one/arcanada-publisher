import { AdapterError, ErrorCode } from "../errors.js";
import type { AriaRoleLike, BrowserLocatorLike, BrowserPageLike } from "./types.js";

export type SelectorTier = "structural" | "attribute" | "accessibleName";

export interface AccessibleNameCandidate {
  role: AriaRoleLike;
  /** Multilingual accessible-name regex covering EN + RU + zh-Hans + Google Translate variants. */
  name: RegExp;
  exact?: boolean;
}

/**
 * 3-tier multilingual & auto-translate-resilient selector definition (CF-30 §3.2).
 *
 * Resolution order:
 * 1. `structural`: stable `data-testid` / `data-control-name` / `name` / structural ARIA role + landmark
 * 2. `attribute`: locale-independent SVG/icon/form attributes (e.g. `button[type="submit"]`, `input[type="file"]`)
 * 3. `accessibleName`: multilingual accessible-name regex covering EN + RU + zh-Hans + Google Translate variants
 */
export interface MultiSelector {
  /** Human-readable name for logs & errors (e.g. "publish-button"). */
  label: string;
  structural?: readonly string[];
  attribute?: readonly string[];
  accessibleName?: readonly AccessibleNameCandidate[];
}

export interface ResolvedSelector {
  locator: BrowserLocatorLike;
  tier: SelectorTier;
  matched: string;
}

export interface ResolveMultiSelectorOptions {
  /** Total time budget to poll for visibility in ms (default: 5_000). */
  timeoutMs?: number;
  /** Poll interval between attempts in ms (default: 100). */
  pollIntervalMs?: number;
  /** Injectable sleep for deterministic unit tests. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Reusable multilingual label regex presets covering EN, RU, zh-Hans, and common
 * Google-Translate variants (CF-30 §3.2).
 */
export const COMMON_LABELS = {
  publish:
    /(Publish|Post|Submit|Share|Send|Опубликовать|Отправить|Разместить|Поделиться|发布|发表|提交)/i,
  next: /(Next|Continue|Далее|Продолжить|下一步|继续)/i,
  close: /(Close|Dismiss|Cancel|Not now|Закрыть|Отмена|Не сейчас|关闭|取消|暂不)/i,
  generate: /(Generate|Create|Сгенерировать|Создать|生成|创建)/i,
  upload: /(Upload|Add media|Add photo|Загрузить|Добавить фото|Добавить медиа|上传|添加媒体)/i,
  comment: /(Comment|Reply|Комментировать|Ответить|评论|回复)/i,
} as const;

export function defaultAcceptLanguageHeader(preferred = "en-US"): string {
  if (preferred === "en-US") {
    return "en-US,en;q=0.9";
  }
  return `${preferred},en-US;q=0.8,en;q=0.7`;
}

export interface DomLanguageInfo {
  htmlLang: string | null;
  googleTranslated: boolean;
}

export async function detectDomLanguage(page: BrowserPageLike): Promise<DomLanguageInfo> {
  if (typeof page.evaluate === "function") {
    try {
      const info = await page.evaluate(() => {
        const doc = (
          globalThis as {
            document?: {
              documentElement?: {
                getAttribute(name: string): string | null;
                className?: string;
              };
            };
          }
        ).document;
        const root = doc?.documentElement;
        if (!root) return { htmlLang: null, googleTranslated: false };
        const htmlLang = root.getAttribute("lang") ?? null;
        const cls = typeof root.className === "string" ? root.className : "";
        return {
          htmlLang,
          googleTranslated: /\btranslated-(ltr|rtl)\b/i.test(cls) || cls.includes("translated-"),
        };
      });
      if (info && typeof info === "object") return info;
    } catch {
      // fall through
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

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function tryOnce(
  page: BrowserPageLike,
  selector: MultiSelector,
): Promise<ResolvedSelector | null> {
  for (const css of selector.structural ?? []) {
    const loc = page.locator(css).first();
    if (await loc.isVisible().catch(() => false)) {
      return { locator: loc, tier: "structural", matched: css };
    }
  }

  for (const css of selector.attribute ?? []) {
    const loc = page.locator(css).first();
    if (await loc.isVisible().catch(() => false)) {
      return { locator: loc, tier: "attribute", matched: css };
    }
  }

  for (const candidate of selector.accessibleName ?? []) {
    const loc = page
      .getByRole(candidate.role, {
        name: candidate.name,
        ...(candidate.exact !== undefined ? { exact: candidate.exact } : {}),
      })
      .first();
    if (await loc.isVisible().catch(() => false)) {
      return {
        locator: loc,
        tier: "accessibleName",
        matched: `role=${candidate.role} name=${candidate.name.toString()}`,
      };
    }
  }

  return null;
}

/**
 * Resolve a `MultiSelector` strictly in Tier 1 (structural) -> Tier 2 (attribute)
 * -> Tier 3 (multilingual accessibleName) order, polling until visible or timeout.
 */
export async function resolveMultiSelector(
  page: BrowserPageLike,
  selector: MultiSelector,
  options: ResolveMultiSelectorOptions = {},
): Promise<ResolvedSelector> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const pollIntervalMs = Math.max(1, options.pollIntervalMs ?? 100);
  const sleep = options.sleep ?? defaultSleep;
  const deadline = Date.now() + Math.max(0, timeoutMs);

  let attempts = 0;
  while (true) {
    attempts += 1;
    const hit = await tryOnce(page, selector);
    if (hit) return hit;

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(pollIntervalMs, remaining));
  }

  const langInfo = await detectDomLanguage(page);
  throw new AdapterError(
    ErrorCode.SELECTOR_TIMEOUT,
    `MultiSelector '${selector.label}' did not resolve to a visible element within ${timeoutMs}ms`,
    {
      label: selector.label,
      attempts,
      structuralCount: selector.structural?.length ?? 0,
      attributeCount: selector.attribute?.length ?? 0,
      accessibleNameCount: selector.accessibleName?.length ?? 0,
      htmlLang: langInfo.htmlLang,
      googleTranslated: langInfo.googleTranslated,
    },
  );
}
