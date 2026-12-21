# Error codes — reference

> **Diátaxis category:** Reference (information-oriented). This document lists
> all 23 canonical `ErrorCode` enum values exposed by `@arcanada/publisher-core`
> (`packages/core/src/errors.ts` / `packages/core/error-codes.json`), the
> semantics of each code, and the per-adapter triggers across all 7 Publisher
> adapters plus the `CF-30` deterministic browser-engine kernel.

## Enum

| Code | Name                      | Exit code | Meaning                                                                                                        |
| ---- | ------------------------- | --------- | -------------------------------------------------------------------------------------------------------------- |
| 0    | `SUCCESS`                 | 0         | Operation completed; result schema and post-action verification passed.                                        |
| 1    | `INVALID_ARGS`            | 1         | Caller supplied input failing schema, host, length, or extension validation.                                   |
| 2    | `MISSING_INPUT`           | 2         | Required field was empty or missing (`text`, `chatId`, `videoPath`, `imagePaths`).                             |
| 3    | `NO_PROFILE`              | 3         | Persistent browser profile missing on disk or session signed out / redirected to login.                        |
| 4    | `SELECTOR_TIMEOUT`        | 4         | Playwright locator or DOM state never reached expected state within timeout.                                   |
| 5    | `PUBLISH_BUTTON_ABSENT`   | 5         | Composer or publish/submit button missing or disabled (UI drift or restriction).                               |
| 6    | `VERIFY_FAILED`           | 6         | Post-action read-back verification did not match expected URL, text, or state.                                 |
| 7    | `NETWORK_GUARD`           | 7         | Outbound/loopback network guard (`assertLoopback` or allowlist) blocked the call.                              |
| 8    | `RATE_LIMIT`              | 8         | Platform rate-limit, cooldown, or temporary throttle response detected.                                        |
| 9    | `DUPLICATE`               | 9         | Idempotency or platform duplicate-content guard refused a repeat mutation.                                     |
| 10   | `CHANNEL_MISMATCH`        | 10        | Authenticated identity does not own the expected channel, page, or account.                                    |
| 11   | `LANGUAGE_UNRESOLVED`     | 11        | Content language absent or outside the adapter's allowed language set.                                         |
| 12   | `PLAYLIST_BINDING_BROKEN` | 12        | Language-to-playlist binding missing, foreign, or inconsistent (YouTube).                                      |
| 13   | `AUTH_EXPIRED`            | 13        | OAuth/API access or refresh token expired or revoked; operator re-consent required.                            |
| 14   | `QUOTA_EXCEEDED`          | 14        | Upstream API quota exhausted (e.g. YouTube Data API daily units, Reddit API cap).                              |
| 15   | `UNSUPPORTED_OPERATION`   | 15        | Operation is intentionally unsupported by this adapter (e.g. delete/edit on platform).                         |
| 16   | `NOT_ARMED`               | 16        | Live mutation attempted without explicit operator-armed state / `--dry-run` override.                          |
| 17   | `CAPTCHA_HANDOFF`         | 17        | CAPTCHA or human-verification challenge detected; immediate abort, zero retry/bypass (`CF-30`, `D90(f)`).      |
| 18   | `CONSENT_HANDOFF`         | 18        | Consent, terms, or cookie wall requiring operator action; immediate abort, zero click (`CF-30`, `D90(f)`).     |
| 19   | `PROFILE_BUSY`            | 19        | Persistent browser profile lease held by another live process; fail closed and requeue (`CF-30`).              |
| 20   | `EFFECT_UNKNOWN`          | 20        | Irreversible action timed out or returned uncertain ACK; reconcile read-only, never blind-retry (`EFFECT-01`). |
| 21   | `QUOTA_EXHAUSTED`         | 21        | Browser/generation service quota or monthly credit floor reached; clean halt (`CF-30`, `CF-27`, `D90(i)`).     |
| 99   | `INTERNAL_PANIC`          | 99        | Unhandled runtime error, Playwright crash, or unrecoverable assertion failure.                                 |

## Per-adapter triggers

### 1. Facebook (`@arcanada/publisher-facebook`)

- `NO_PROFILE` (3): profile absent or login wall (`Log into Facebook` / `Войти в Facebook`).
- `SELECTOR_TIMEOUT` (4) / `PUBLISH_BUTTON_ABSENT` (5): composer or `Post` / `Опубликовать` button absent or disabled.
- `VERIFY_FAILED` (6): post URL missing, parent mismatch, or edit marker absent.
- `CAPTCHA_HANDOFF` (17) / `CONSENT_HANDOFF` (18): security checkpoint, human verification, or cookie/terms wall (zero auto-click).
- `PROFILE_BUSY` (19) / `EFFECT_UNKNOWN` (20): concurrent profile lock or ambiguous post-click submission state.

### 2. LinkedIn (`@arcanada/publisher-linkedin`)

- `NO_PROFILE` (3): profile absent or redirected to `/login` / `/uas/login`.
- `SELECTOR_TIMEOUT` (4) / `PUBLISH_BUTTON_ABSENT` (5): `Start a post` / `Начать публикацию` composer or submit control unavailable.
- `VERIFY_FAILED` (6) / `CHANNEL_MISMATCH` (10): published post URL missing or company/author profile mismatch.
- `RATE_LIMIT` (8) / `CAPTCHA_HANDOFF` (17) / `CONSENT_HANDOFF` (18): LinkedIn challenge checkpoint, throttle, or consent modal.
- `PROFILE_BUSY` (19) / `EFFECT_UNKNOWN` (20): concurrent profile lease or post-click timeout requiring read-only reconciliation.

### 3. X / Twitter (`@arcanada/publisher-x`)

- `INVALID_ARGS` (1): body exceeds free-tier `280` or Premium `25,000` UTF-16 limit, or invalid media path.
- `NO_PROFILE` (3): profile absent or redirected to `/i/flow/login`.
- `SELECTOR_TIMEOUT` (4) / `PUBLISH_BUTTON_ABSENT` (5): composer or `Post` button missing/disabled.
- `DUPLICATE` (9) / `RATE_LIMIT` (8): duplicate-post rejection or X rate-limit toast.
- `CAPTCHA_HANDOFF` (17) / `CONSENT_HANDOFF` (18) / `PROFILE_BUSY` (19) / `EFFECT_UNKNOWN` (20): Arkose/challenge wall, cookie wall, profile lock, or uncertain post ACK.

### 4. VKontakte (`@arcanada/publisher-vk`)

- `INVALID_ARGS` (1) / `MISSING_INPUT` (2): missing `ownerId`, text, or required media.
- `NO_PROFILE` (3) / `AUTH_EXPIRED` (13): browser session signed out or VK token expired.
- `SELECTOR_TIMEOUT` (4) / `PUBLISH_BUTTON_ABSENT` (5) / `VERIFY_FAILED` (6): wall composer unavailable or post read-back mismatch.
- `RATE_LIMIT` (8) / `CAPTCHA_HANDOFF` (17) / `CONSENT_HANDOFF` (18): VK flood control or captcha challenge.
- `PROFILE_BUSY` (19) / `EFFECT_UNKNOWN` (20): profile lease conflict or uncertain wall-post submission.

### 5. Reddit (`@arcanada/publisher-reddit`)

- `INVALID_ARGS` (1) / `MISSING_INPUT` (2): missing `subreddit`, `title`, or invalid flair/URL.
- `AUTH_EXPIRED` (13) / `CHANNEL_MISMATCH` (10): OAuth token revoked or wrong authenticated account.
- `RATE_LIMIT` (8) / `QUOTA_EXCEEDED` (14): Reddit `RATELIMIT` / HTTP 429 cooldown or API quota exhausted.
- `DUPLICATE` (9) / `VERIFY_FAILED` (6): duplicate submission rejected or permalink read-back failed.
- `UNSUPPORTED_OPERATION` (15) / `NOT_ARMED` (16): unsupported mutation or missing live-arm guard.

### 6. Telegram (`@arcanada/publisher-telegram`)

- `INVALID_ARGS` (1) / `MISSING_INPUT` (2): missing `chatId`, empty `text`, invalid HTML, or payload exceeding `4096` UTF-16 units in `--single-article` mode.
- `CHANNEL_MISMATCH` (10): `chatId` not present in `TELEGRAM_ALLOWED_CHAT_IDS` allowlist (fail-closed).
- `AUTH_EXPIRED` (13): invalid or revoked `TELEGRAM_BOT_TOKEN` (HTTP 401/403).
- `RATE_LIMIT` (8): Telegram Bot API HTTP 429 (`retry_after`).
- `VERIFY_FAILED` (6) / `EFFECT_UNKNOWN` (20): `expectedContent` read-before-edit mismatch or uncertain `sendMessage` timeout.
- `NOT_ARMED` (16): live send blocked when armed flag/env absent.

### 7. YouTube (`@arcanada/publisher-youtube`)

- `INVALID_ARGS` (1) / `MISSING_INPUT` (2): missing `videoPath` or unsupported video container/metadata.
- `CHANNEL_MISMATCH` (10) / `LANGUAGE_UNRESOLVED` (11) / `PLAYLIST_BINDING_BROKEN` (12): channel ownership mismatch, unsupported language, or missing/foreign language-to-playlist binding.
- `AUTH_EXPIRED` (13) / `QUOTA_EXCEEDED` (14): YouTube OAuth token expired/revoked or Data API daily quota exhausted.
- `VERIFY_FAILED` (6) / `NOT_ARMED` (16) / `UNSUPPORTED_OPERATION` (15): post-upload privacy/playlist read-back mismatch, unarmed live upload, or unsupported action.
