# YouTube Adapter — Operator Runbook (PUB-0035)

The YouTube adapter publishes EN/RU videos to the **Arcanada** channel
(`UC2zUfwafsM2OxaidE0iNM7w`) via the YouTube Data API v3 — no browser
automation (YouTube ToS forbids it). Two playlists route by language:
**«Arcanada — English»** (primary) and **«Arcanada — Русский»** (additional).
Sign-in identity: the channel-owner Google account (stored as an account
oracle only — never store passwords/cookies/tokens in git or task artefacts).

## 1. Google Cloud project, OAuth client and consent

1. In the channel owner's own Google account, create (or reuse) a Google Cloud
   project and enable **YouTube Data API v3**.
2. In Google Auth Platform, choose the **Personal** audience mode if the account
   offers it, and create an **OAuth client of type Desktop app**. Personal mode is
   reported to need no Google verification and to keep refresh tokens past
   7 days; this is NOT_MEASURED here until the first live login.
   **Fallback** (Personal mode refuses the channel, e.g. `client_user_mismatch`
   for a Brand Account): an **External** app with branding filled in (home page,
   privacy policy URL), the domain verified in Search Console, and the app
   **published to Production**. While an External app stays in _Testing_,
   refresh tokens die after 7 days and unattended publishing breaks weekly.
3. Hand the client id and secret to the operator of the publishing host through
   the secrets channel (never mail, chat, git or task artefacts). On that host
   they live in `config/credentials/` (gitignored) and are exported as
   `YOUTUBE_OAUTH_CLIENT_ID`, `YOUTUBE_OAUTH_CLIENT_SECRET`.
4. One-time consent: `arcanada-publisher login --platform youtube --profile origin`
   opens a 127.0.0.1 single-shot listener (PKCE S256 + state, 10-minute timeout)
   and prints the consent URL. Complete it in the channel owner's browser,
   **choosing the Arcanada channel identity** at the account chooser. The refresh
   token lands at `~/.arcanada-publisher/profiles/youtube/<profile>/token.json`
   (0600) on the host that ran the login, which must be the host that publishes.

### 1.1 Consent when the browser is on another machine

Google redirects the browser to `http://127.0.0.1:<port>/oauth2/callback`, which
is the browser's own machine. When the login runs on a server, pin the port and
forward it before opening the link:

1. On the server, set `YOUTUBE_OAUTH_LOOPBACK_PORT` (1024..65535, e.g. `18765`)
   for the login command only. The listener still binds 127.0.0.1 only.
2. On the browser's machine, open the forward first:
   `ssh -N -L 18765:127.0.0.1:18765 <user>@<server>`.
3. Run the login on the server, open the printed URL in that browser and approve.
   The redirect travels through the forward; the listener accepts exactly one
   callback and ignores stray requests (they get 404 without consuming it).
4. Close the forward. Without it the redirect page fails to load and nothing is
   stored; re-run the login.

## 1a. Playlist bootstrap and binding

The adapter routes by STABLE playlist ids from env: `YOUTUBE_PLAYLIST_EN` and
`YOUTUBE_PLAYLIST_RU`. To create/bind the canonical playlists
(«Arcanada — English» / «Arcanada — Русский»), arm the session (see § 5) and run:

```
arcanada-publisher bootstrap-playlists --platform youtube --profile origin
```

The command is read-before-create (existing canonical-title playlists are
reused, never duplicated; >50-playlist channels are paginated), every creation
writes a fail-closed `playlist-create` audit record, and an unarmed run fails
with `NOT_ARMED`. Export the two printed `PL…` ids into the publisher env —
publishing fails closed (`PLAYLIST_BINDING_BROKEN`) until both are set, and
also when a bound playlist's live title diverges from the canonical one
(possible EN↔RU swap: re-run bootstrap or fix the title in Studio).

## 2. Compliance audit (quota & compliance)

Historically, uploads from unverified API projects created after 2020-07-28
were **locked to private** until the free audit
(https://support.google.com/youtube/contact/yt_api_form) passed. Reports from
November 2026 say this lock was removed for unverified projects; Google's pages
were inconsistent when checked on 2026-12-12, so treat the lock as **possibly
still present** until the first upload's read-back shows the effective
`privacyStatus`. File the audit form if the read-back shows the lock. Quota itself
is a non-issue: `videos.insert` has its own 100-calls/day bucket.

## 3. Private-first flow

Publish with `--privacy private` (the default) whether or not the lock applies,
then make the reviewed transition through Publisher:

```
arcanada-publisher edit --platform youtube --profile origin \
  --target-url 'https://www.youtube.com/watch?v=VIDEO_ID' \
  --privacy unlisted
```

The edit is armed and audited, preserves all mutable fields in the current
`status` part, excludes read-only status fields, and verifies the requested
privacy in the `videos.update` response. If Google enforces a private lock for
the API project, the command fails closed with the official API error; do not
bypass Publisher with a manual Studio change. The upload path also reads back
the effective `privacyStatus` after processing and reports any divergence in
`warnings` — that read-back is the measurement for § 2.

## 4. Token rotation / loss recovery

- Revoked or expired refresh token → every call fails with `AUTH_EXPIRED`
  (exit 12 / HTTP 401). Re-run the login from § 1 step 4 (§ 1.1 on a server).
- To rotate proactively: revoke the app's access at
  https://myaccount.google.com/permissions, delete
  `~/.arcanada-publisher/profiles/youtube/<profile>/token.json`, re-consent.
- The upload ledger (`ledger.jsonl`, same directory) is the duplicate gate. If
  it is corrupt the adapter fails closed — reconcile against the channel's
  uploads playlist (`channels.list contentDetails` → `playlistItems.list`),
  then repair or remove the broken line. Never delete the ledger to "fix" a
  duplicate error: that removes the protection, not the cause.

## 5. Arming and the hard gate (per-session, mandatory disarm)

Live mutations (upload, playlist create, edit) require the operator-armed
state: `YOUTUBE_LIVE_ARMED=1` in the **publisher process environment**.
Procedure per publishing session:

1. For uploads, run the exact command with `--dry-run` and review the emitted
   mutation plan (channel, playlist, metadata, file sha256). Nothing is sent.
   Visibility edits use a read-before-update oracle and do not have a dry-run
   mode; review the explicit `--target-url` and `--privacy` values instead.
2. Arm for this session only: `export YOUTUBE_LIVE_ARMED=1` in the shell that
   runs the publisher (or the single API-server session). **Never** persist it
   in a systemd unit, shell profile, or `.env` — a permanently-armed loopback
   API lets any local agent trigger live public uploads.
3. Publish. Verify the read-back result (watch URL, playlist, warnings).
4. **Disarm immediately**: `unset YOUTUBE_LIVE_ARMED` — verify a repeated
   mutating call now fails with `NOT_ARMED` (exit 15 / HTTP 403).

First-ever upload and any public-playlist creation additionally require an
explicit operator go recorded in the task log.

## 6. Extension points (deliberately NOT implemented in v1)

- **`publishAt` scheduling** — excluded on purpose: the API requires
  `privacyStatus=private` with it, and a `publishAt` in the past publishes
  IMMEDIATELY — an instant-public bypass of the private-lock interim flow.
  If ever added: validate the timestamp is in the future and keep it behind
  the arming gate.
- **Captions (`captions.insert`)** — optional per the official docs; costs 400
  quota units per call; scope `youtube.force-ssl` already suffices.
- **Custom thumbnails (`thumbnails.set`)** — requires a phone-verified
  account; ≤2 MB via API. Not implemented in v1 and never blocks an upload;
  check the account's verification status manually in Studio during the
  Phase-7 live preflight if thumbnails are wanted later.
