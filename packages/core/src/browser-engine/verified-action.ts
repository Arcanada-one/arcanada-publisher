import { AdapterError, ErrorCode } from "../errors.js";
import { HumanCadence } from "./human-cadence.js";
import {
  abortIfHandoffState,
  detectPageState,
  type PageStateDetectionResult,
  type PageStateRules,
} from "./page-state.js";
import { createTraceEvent } from "./trace.js";
import type { BrowserEngineTraceEvent, BrowserPageLike, PageState } from "./types.js";

export interface ReadOnlyReconcileResult {
  confirmed: boolean;
  evidence?: Record<string, unknown>;
}

export interface VerifiedActionOptions {
  /** Action label for structured trace logs & error messages. */
  name: string;
  /** Optional adapter/runner identifier for trace logs. */
  adapter?: string;
  /** Optional durable job id for trace logs. */
  jobId?: string;
  /**
   * Irreversible actions (`publish`, `comment`, credit-consuming `generate`) execute
   * ONCE (`maxAttempts=1`, EFFECT-01). On uncertain ACK or verify timeout, the kernel
   * runs `reconcileReadOnly` and fails closed with `ErrorCode.EFFECT_UNKNOWN` if still
   * unconfirmed — NEVER blind-retrying.
   */
  irreversible?: boolean;
  /** Max attempts for reversible actions (default: 3). Forced to 1 when `irreversible` is true. */
  maxAttempts?: number;
  /** Page-state rules passed to `detectPageState`. */
  stateRules?: PageStateRules;
  /** Optional custom state detector override. */
  detectState?: (page: BrowserPageLike) => Promise<PageStateDetectionResult>;
  /** The UI action to execute (click, fill, upload, submit). */
  execute: (page: BrowserPageLike, attempt: number) => Promise<void>;
  /**
   * Post-action effect predicate (e.g. modal opened, input value matches, media preview
   * rendered with naturalWidth > 0, submit button disabled/spinner, new post appeared).
   */
  verifyEffect: (page: BrowserPageLike) => Promise<boolean>;
  /**
   * Read-only live-reconcile hook invoked when an irreversible action fails to verify
   * or throws an uncertain error (EFFECT-01).
   */
  reconcileReadOnly?: (page: BrowserPageLike) => Promise<ReadOnlyReconcileResult>;
  /** Max time to wait for `verifyEffect` to become true per attempt (default: 4_000 ms). */
  verifyTimeoutMs?: number;
  /** Debounce interval between `verifyEffect` polls (default: 150 ms). */
  verifyPollIntervalMs?: number;
  /** Optional HumanCadence instance for jittered retry backoff and settle waits. */
  cadence?: HumanCadence;
  /** Injectable sleep for deterministic unit tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Structured trace event callback (redacted, zero secrets/query strings). */
  onEvent?: (event: BrowserEngineTraceEvent) => void;
}

export interface VerifiedActionResult {
  ok: true;
  attempts: number;
  lastPageState: PageState;
  durationMs: number;
  reconciled: boolean;
  evidence?: Record<string, unknown>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollVerifyEffect(
  page: BrowserPageLike,
  verifyEffect: (page: BrowserPageLike) => Promise<boolean>,
  timeoutMs: number,
  pollIntervalMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (true) {
    const ok = await verifyEffect(page).catch(() => false);
    if (ok) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await sleep(Math.min(pollIntervalMs, remaining));
  }
}

/**
 * Execute a browser action with mandatory pre-action state detection, animation-aware
 * post-action effect verification, bounded retry on reversible steps, and single-shot
 * EFFECT-01 + read-only reconcile on irreversible steps (CF-30 §3.1, §3.3).
 */
export async function performVerifiedAction(
  page: BrowserPageLike,
  options: VerifiedActionOptions,
): Promise<VerifiedActionResult> {
  const startedAt = Date.now();
  const irreversible = options.irreversible ?? false;
  const maxAttempts = irreversible ? 1 : Math.max(1, Math.min(3, options.maxAttempts ?? 3));
  const verifyTimeoutMs = options.verifyTimeoutMs ?? 4_000;
  const verifyPollIntervalMs = Math.max(1, options.verifyPollIntervalMs ?? 150);
  const sleep = options.sleep ?? defaultSleep;
  const cadence = options.cadence ?? new HumanCadence({ sleep });
  const runDetect =
    options.detectState ?? ((p: BrowserPageLike) => detectPageState(p, options.stateRules));

  const emit = (
    outcome: BrowserEngineTraceEvent["outcome"],
    state: PageState,
    attempt: number,
    errorCode?: ErrorCode,
    details?: Record<string, unknown>,
  ): void => {
    if (!options.onEvent) return;
    options.onEvent(
      createTraceEvent({
        ...(options.adapter !== undefined ? { adapter: options.adapter } : {}),
        ...(options.jobId !== undefined ? { job_id: options.jobId } : {}),
        action: options.name,
        state,
        ...(errorCode !== undefined ? { error_code: errorCode } : {}),
        attempt,
        duration_ms: Date.now() - startedAt,
        outcome,
        url: page.url(),
        ...(details !== undefined ? { details } : {}),
      }),
    );
  };

  let lastState: PageState = "UNKNOWN_DOM";
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const preState = await runDetect(page);
    lastState = preState.state;
    emit("started", lastState, attempt, undefined, { irreversible });

    // Fail-closed BEFORE executing on CAPTCHA/consent/signed-out/quota states (zero retry).
    try {
      abortIfHandoffState(preState);
    } catch (err) {
      const code = err instanceof AdapterError ? err.code : ErrorCode.INTERNAL_PANIC;
      emit("aborted", lastState, attempt, code, { reason: preState.reason });
      throw err;
    }

    try {
      await options.execute(page, attempt);
    } catch (err) {
      lastError = err;
      // Check post-failure page state immediately: CAPTCHA/consent/signed-out must abort!
      const postErrState = await runDetect(page);
      lastState = postErrState.state;
      try {
        abortIfHandoffState(postErrState);
      } catch (handoffErr) {
        const code =
          handoffErr instanceof AdapterError ? handoffErr.code : ErrorCode.INTERNAL_PANIC;
        emit("aborted", lastState, attempt, code, { reason: postErrState.reason });
        throw handoffErr;
      }

      if (irreversible) {
        return handleIrreversibleUncertainty(
          page,
          options,
          attempt,
          lastState,
          startedAt,
          emit,
          err,
        );
      }

      if (attempt < maxAttempts) {
        emit("retry", lastState, attempt, err instanceof AdapterError ? err.code : undefined, {
          reason: err instanceof Error ? err.message : String(err),
        });
        await cadence.pauseRoutine();
        continue;
      }

      emit(
        "failed",
        lastState,
        attempt,
        err instanceof AdapterError ? err.code : ErrorCode.VERIFY_FAILED,
      );
      if (err instanceof AdapterError) throw err;
      throw new AdapterError(
        ErrorCode.VERIFY_FAILED,
        `action '${options.name}' threw on attempt ${attempt}/${maxAttempts}: ${err instanceof Error ? err.message : String(err)}`,
        { action: options.name, attempts: attempt, last_page_state: lastState },
      );
    }

    const verified = await pollVerifyEffect(
      page,
      options.verifyEffect,
      verifyTimeoutMs,
      verifyPollIntervalMs,
      sleep,
    );

    if (verified) {
      const postOkState = await runDetect(page);
      lastState = postOkState.state;
      emit("ok", lastState, attempt, ErrorCode.SUCCESS);
      return {
        ok: true,
        attempts: attempt,
        lastPageState: lastState,
        durationMs: Date.now() - startedAt,
        reconciled: false,
      };
    }

    // Verification timed out — re-check state before deciding to retry or abort.
    const postFailState = await runDetect(page);
    lastState = postFailState.state;
    try {
      abortIfHandoffState(postFailState);
    } catch (handoffErr) {
      const code = handoffErr instanceof AdapterError ? handoffErr.code : ErrorCode.INTERNAL_PANIC;
      emit("aborted", lastState, attempt, code, { reason: postFailState.reason });
      throw handoffErr;
    }

    if (irreversible) {
      return handleIrreversibleUncertainty(page, options, attempt, lastState, startedAt, emit);
    }

    if (attempt < maxAttempts) {
      emit("retry", lastState, attempt, ErrorCode.VERIFY_FAILED, {
        reason: "verifyEffect returned false; retrying reversible step",
      });
      await cadence.pauseRoutine();
    }
  }

  emit("failed", lastState, maxAttempts, ErrorCode.VERIFY_FAILED);
  throw new AdapterError(
    ErrorCode.VERIFY_FAILED,
    `action '${options.name}' did not satisfy verifyEffect after ${maxAttempts} attempt(s)`,
    {
      action: options.name,
      attempts: maxAttempts,
      last_page_state: lastState,
      ...(lastError !== undefined
        ? { cause: lastError instanceof Error ? lastError.message : String(lastError) }
        : {}),
    },
  );
}

async function handleIrreversibleUncertainty(
  page: BrowserPageLike,
  options: VerifiedActionOptions,
  attempt: number,
  lastState: PageState,
  startedAt: number,
  emit: (
    outcome: BrowserEngineTraceEvent["outcome"],
    state: PageState,
    attempt: number,
    errorCode?: ErrorCode,
    details?: Record<string, unknown>,
  ) => void,
  cause?: unknown,
): Promise<VerifiedActionResult> {
  if (options.reconcileReadOnly) {
    const reconciled: ReadOnlyReconcileResult = await options
      .reconcileReadOnly(page)
      .catch((): ReadOnlyReconcileResult => ({ confirmed: false }));
    if (reconciled.confirmed) {
      emit("ok", lastState, attempt, ErrorCode.SUCCESS, { reconciled: true });
      const res: VerifiedActionResult = {
        ok: true,
        attempts: attempt,
        lastPageState: lastState,
        durationMs: Date.now() - startedAt,
        reconciled: true,
      };
      if (reconciled.evidence !== undefined) {
        res.evidence = reconciled.evidence;
      }
      return res;
    }
  }

  emit("unknown", lastState, attempt, ErrorCode.EFFECT_UNKNOWN, {
    effect_status: "UNKNOWN",
    requeue_allowed: false,
  });
  throw new AdapterError(
    ErrorCode.EFFECT_UNKNOWN,
    `irreversible action '${options.name}' ended with uncertain effect (EFFECT-01); refusing blind retry`,
    {
      action: options.name,
      attempts: attempt,
      effect_status: "UNKNOWN",
      last_page_state: lastState,
      retryable: false,
      requeue_allowed: false,
      ...(cause !== undefined
        ? { cause: cause instanceof Error ? cause.message : String(cause) }
        : {}),
    },
  );
}
