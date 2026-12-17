export { PAGE_STATES } from "./types.js";
export type {
  AriaRoleLike,
  BoundingBoxLike,
  BrowserEngineTraceEvent,
  BrowserKeyboardLike,
  BrowserLocatorLike,
  BrowserMouseLike,
  BrowserPageLike,
  PageState,
  TraceOutcome,
} from "./types.js";

export { createTraceEvent, redactForTrace, stripUrlQuery } from "./trace.js";
export type { CreateTraceEventInput } from "./trace.js";

export {
  DEFAULT_CADENCE_BOUNDS,
  HumanCadence,
  createSeededPrng,
  pickSafeBoxPoint,
} from "./human-cadence.js";
export type { HumanCadenceOptions, SafeBoxPoint } from "./human-cadence.js";

export { DEFAULT_PAGE_STATE_RULES, abortIfHandoffState, detectPageState } from "./page-state.js";
export type { PageStateDetectionResult, PageStateMatcher, PageStateRules } from "./page-state.js";

export {
  COMMON_LABELS,
  defaultAcceptLanguageHeader,
  detectDomLanguage,
  resolveMultiSelector,
} from "./multi-selector.js";
export type {
  AccessibleNameCandidate,
  DomLanguageInfo,
  MultiSelector,
  ResolveMultiSelectorOptions,
  ResolvedSelector,
  SelectorTier,
} from "./multi-selector.js";

export { performVerifiedAction } from "./verified-action.js";
export type {
  ReadOnlyReconcileResult,
  VerifiedActionOptions,
  VerifiedActionResult,
} from "./verified-action.js";

export { acquireProfileLease, withProfileLease } from "./profile-lease.js";
export type { ProfileLease, ProfileLeaseBackend, ProfileLeaseOptions } from "./profile-lease.js";

export {
  NEGATIVE_SCENARIO_CASES,
  createMockBrowserPage,
  expectAdapterErrorCode,
  runNegativeScenarioMatrix,
} from "./negative-harness.js";
export type {
  MockBrowserPageConfig,
  MockLocatorConfig,
  NegativeScenarioCase,
  NegativeScenarioMatrixResult,
  NegativeScenarioRunners,
} from "./negative-harness.js";
