import type { ErrorCode } from "../errors.js";
import type { BrowserEngineTraceEvent, PageState, TraceOutcome } from "./types.js";

const SENSITIVE_KEY_RE =
  /^(cookie|cookies|authorization|token|access_token|refresh_token|id_token|secret|password|passwd|api_key|apikey|session|session_id|set-cookie)$/i;

/**
 * Strip query string and fragment from a URL so tokens/PII in query parameters
 * never enter structured logs, TSV session logs, or alerts (CF-30 / CF-34).
 */
export function stripUrlQuery(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    const withoutFragment = trimmed.split("#", 1)[0] ?? trimmed;
    return withoutFragment.split("?", 1)[0] ?? withoutFragment;
  }
}

/**
 * Shallow-to-recursive redaction for trace detail objects.
 * Strips sensitive keys (cookies, tokens, secrets) and scrubs query strings from URL values.
 */
export function redactForTrace(
  value: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!value) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      out[key] = "[REDACTED]";
      continue;
    }
    if (typeof val === "string" && /^https?:\/\//i.test(val)) {
      out[key] = stripUrlQuery(val);
      continue;
    }
    if (val && typeof val === "object" && !Array.isArray(val)) {
      out[key] = redactForTrace(val as Record<string, unknown>);
      continue;
    }
    out[key] = val;
  }
  return out;
}

export interface CreateTraceEventInput {
  adapter?: string;
  job_id?: string;
  action: string;
  state: PageState;
  error_code?: ErrorCode;
  attempt: number;
  duration_ms: number;
  outcome: TraceOutcome;
  url: string;
  details?: Record<string, unknown>;
  now?: Date;
}

export function createTraceEvent(input: CreateTraceEventInput): BrowserEngineTraceEvent {
  const event: BrowserEngineTraceEvent = {
    ts_utc: (input.now ?? new Date()).toISOString(),
    action: input.action,
    state: input.state,
    attempt: input.attempt,
    duration_ms: Math.max(0, Math.round(input.duration_ms)),
    outcome: input.outcome,
    page_url_without_query: stripUrlQuery(input.url),
  };
  if (input.adapter !== undefined) event.adapter = input.adapter;
  if (input.job_id !== undefined) event.job_id = input.job_id;
  if (input.error_code !== undefined) event.error_code = input.error_code;
  const redacted = redactForTrace(input.details);
  if (redacted !== undefined) event.details = redacted;
  return event;
}
