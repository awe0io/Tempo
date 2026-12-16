# Tempo sync protocol v1

## QR pairing extension

Sync continues to use the existing Bearer token. New devices can exchange a server-generated, one-time QR invitation for credentials.

- `POST /v1/pairing/create` requires the existing administrator Bearer token and accepts only local loopback connections without proxy forwarding headers. The server CLI calls it; apps cannot generate invitations.
- Creation returns a random 256-bit `code` and `expiresAt`. Invitations last five minutes. Memory retains only the SHA-256 digest of one active invitation. A new invitation revokes the previous one; a server restart also invalidates it.
- `POST /v1/pairing/redeem` accepts only `code` in the request body and requires no preexisting sync token. Matching and consumption happen under the same mutex, allowing only one concurrent request to succeed.
- Successful redemption issues the device its own credential and returns `token` and `deviceId` (see [device credentials](#device-credentials)), with caching prohibited. Invalid, expired, and reused codes all return `401`, without echoing input. Clients exchange credentials over HTTPS, reject redirects, and save to Keychain only after validation.
- QR content is JSON containing only `type: tempo-sync-pair`, `v: 1`, the HTTPS root address `server`, and temporary `code`. It contains no long-lived token and does not pass credentials in query parameters.

Pairing does not change sync data. Invitation expiry does not revoke device credentials; see the next section for revoking a device.

See [QR pairing](PAIRING.md) for instructions.

## Device credentials

Every device has its own sync credential and can be revoked alone.

- **Credential**: the hex of `HMAC-SHA256(SYNC_TOKEN, "tempo-device-v1" | device id | nonce)`, 64 characters, the same shape as the old sync token, so shipped clients use it as is. The server keeps only the device id, nonce, name, creation time, and revocation time in `devices.json` (next to `store.json`; when running the binary directly, `SYNC_DEVICES_FILE` can move it), never the credential itself. The device name comes from the `deviceId` the device reports when it syncs.
- **Issuing**: QR pairing gives the device a fresh credential. `/v1/pairing/redeem` returns `{"token":"…","deviceId":"…"}` (all values are strings) and no longer returns `SYNC_TOKEN`.
- **Moving off the shared token**: devices paired earlier hold `SYNC_TOKEN` itself. When they sync with it, `/v1/sync` returns `"credential":"shared"` (`"device"` with a device credential). Current clients then call `POST /v1/devices/register` (authenticated with the shared token, body `{"name":"device name"}`), store the returned credential in the Keychain, and keep their sync state. The body may carry `key`, a random value the client creates once per installation and never changes: registering again with the same `key` returns the same device and credential, so a retry after a lost response or a relaunch never leaves an extra credential. If the device for that `key` was revoked, the answer is `403 device_revoked`. A request that already uses a device credential gets `409 already_device_credential`. The server lists, by reported device name, the devices that have used the shared token since it started (`sharedTokenUsers` in `/v1/devices`); the first sync with a device credential removes the device's name if that name's last shared-token sync came before the credential was issued. Another device with the same name that synced with the shared token after that stays listed.
- **Turning the shared token off**: once every device has its own credential, set `SYNC_DISABLE_SHARED_TOKEN=true`. `SYNC_TOKEN` then works only on the server's own loopback (pairing and device commands); apps using it get `401 shared_token_disabled`.
- **Revoking a device**: `GET /v1/devices` lists devices and `POST /v1/devices/revoke {"id":"…"}` revokes one. Both accept only `SYNC_TOKEN` from the server's own loopback; the `tempo-sync devices` command calls them. Revocation takes effect at once: the revoked credential gets `401 device_revoked` from then on, and other devices are unaffected. At most 200 devices can be active; the registry keeps at most 1,000 entries and, when full, recycles the longest-revoked ones. A recycled credential has no entry and stays invalid (`401 unauthorized`).
- **A backup cannot bring a revoked device back**: revocations live in `devices.json` and sync data in `store.json`, two separate files. The documented backup contains only `store.json` and a restore replaces only that file, so restoring data never touches credentials. A whole-volume snapshot also brings back an old `devices.json`; handle that before sync is reachable from outside: rotate `SYNC_TOKEN` (every device credential is derived from it, and it lives only in the environment, never in a data backup, so rotating it invalidates all credentials at once; then pair the devices again), or isolate outside traffic, check and revoke again, then reopen, as described in the [deployment guide](DEPLOYMENT.md#whole-volume-snapshot-restore).


This document describes the HTTP/JSON protocol implemented by the server and covered by automated tests. Examples use `https://todo.darker.one`; replace it with your own HTTPS domain when self-hosting.

Back to: [Documentation home](index.md) · [Architecture](ARCHITECTURE.md) · [Deployment](DEPLOYMENT.md)

## Conventions

- Use HTTPS in production.
- `/v1/*` requires `Authorization: Bearer <device credential>` (`SYNC_TOKEN` is also accepted during migration), except one-time pairing-code redemption.
- `SYNC_TOKEN` must contain 64 hexadecimal characters: a random 256-bit value.
- JSON uses UTF-8. API responses include `Cache-Control: no-store`.
- Timestamps use UTC RFC 3339. Clients should generate millisecond or higher precision where possible.
- Older clients should ignore unspecified fields to maintain backward compatibility.

## Endpoint overview

| Method | Path | Authentication | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | None | Check the process and data-directory writability |
| `GET` | `/v1/ping` | Bearer token | Test the address and token without accessing data |
| `POST` | `/v1/sync` | Bearer token | Merge and return tasks, Pomodoro, and RSS state |
| `GET` | `/v1/changes?since=<revision>` | Bearer token | Wait up to 25 seconds for a revision change |
| `POST` | `/v1/tasks/purged` | Bearer token | Ask which tasks had their deletion tombstone purged (see [tombstone purge](#tombstone-purge)) |
| `POST` | `/v1/ai` | Bearer token | Optional RSS summary, translation, task-planning, one-sentence task and daily-brief proxy |
| `POST` | `/v1/pairing/create` | `SYNC_TOKEN`, local only | Generate a one-time invitation from the server terminal |
| `POST` | `/v1/pairing/redeem` | Temporary pairing code | Exchange for device credentials without modifying sync data |
| `POST` | `/v1/devices/register` | Shared `SYNC_TOKEN` | Exchange the shared token for this device's own credential |
| `GET` | `/v1/devices` | `SYNC_TOKEN`, local only | List devices |
| `POST` | `/v1/devices/revoke` | `SYNC_TOKEN`, local only | Revoke one device |

## Health check

```http
GET /health
```

Success:

```json
{"status":"ok"}
```

This checks not only that the HTTP process exists but that the data directory is writable. Unavailable storage returns `503` and `{"status":"unavailable"}`.

## Connection validation

```http
GET /v1/ping
Authorization: Bearer <SYNC_TOKEN>
```

Success returns only:

```json
{"status":"ok"}
```

This endpoint does not read, modify, or return user data. The client's connection test uses it to validate configuration.

## Bidirectional sync

```http
POST /v1/sync
Authorization: Bearer <SYNC_TOKEN>
Content-Type: application/json
```

Example request:

```json
{
  "deviceId": "iphone",
  "tasks": [
    {
      "id": "task-1",
      "title": "Submit weekly report",
      "notes": "",
      "status": "open",
      "projectId": null,
      "startAt": "2026-08-28T09:00:00.000Z",
      "deadlineAt": null,
      "completedAt": null,
      "order": 0,
      "createdAt": "2026-08-28T08:00:00.000Z",
      "updatedAt": "2026-08-28T08:30:00.000Z",
      "deletedAt": null
    }
  ],
  "pomodoro": {
    "mode": "focus",
    "status": "running",
    "remainingSeconds": 1500,
    "completedFocusSessions": 2,
    "focusMinutes": 25,
    "shortBreakMinutes": 5,
    "longBreakMinutes": 15,
    "endsAt": "2026-08-28T08:55:00.000Z",
    "updatedAt": "2026-08-28T08:30:00.000Z"
  },
  "rss": {
    "subscriptions": [],
    "folders": [],
    "articleStates": [],
    "updatedAt": "2026-08-28T08:30:00.000Z"
  }
}
```

The response contains the complete merged server state:

```json
{
  "tasks": [],
  "pomodoro": {
    "mode": "focus",
    "status": "running",
    "remainingSeconds": 1500,
    "completedFocusSessions": 2,
    "focusMinutes": 25,
    "shortBreakMinutes": 5,
    "longBreakMinutes": 15,
    "endsAt": "2026-08-28T08:55:00.000Z",
    "updatedAt": "2026-08-28T08:30:00.000Z"
  },
  "rss": {
    "subscriptions": [],
    "folders": [],
    "articleStates": [],
    "updatedAt": "2026-08-28T08:30:00.000Z"
  },
  "serverTime": "2026-08-28T08:30:01.123Z",
  "revision": 1787905801123,
  "storeId": "3f1c2a9be0d84e7f9a6b5c4d3e2f1a0b",
  "credential": "device"
}
```

`deviceId` is 1–128 characters and is used only for log identification. The server interprets task `id`, `updatedAt`, and `deletedAt`, preserving all other fields as complete JSON. Clients can therefore add ordinary task fields without a server-code migration.

Clients may omit `pomodoro` or `rss`. The server retains existing documents instead of clearing them when a request omits a field.


## Merge rules

### Tasks

1. `id` is the permanent task identity.
2. For the same `id`, compare UTC `updatedAt`; the newer complete task wins.
3. On a timestamp tie, retain the server copy. If an active copy conflicts with a deletion tombstone, the tombstone wins. Clients apply the same rule when merging tasks returned by the server.
4. A non-null `deletedAt` marks soft deletion and must not be later than `updatedAt`.
5. Preserve and return tombstones within the retention window so old offline devices cannot resurrect deleted tasks; older ones are cleaned up as described in [tombstone purge](#tombstone-purge).
6. Reject `updatedAt` values more than five minutes ahead of server time (`400 future_updated_at`). Clients recalibrate their clock offset from the response's HTTP `Date` header, move future `updatedAt` values of pending records to the calibrated current time, and retry.
7. Re-submitting the same snapshot is idempotent.
8. Clients upload at most 500 pending tasks per request and send the rest in follow-up syncs, so changing servers or re-pairing never exceeds the body or per-request task limits.

### Tombstone purge

The server keeps full deletion tombstones only for a recent period, so they do not pile up until they hit the total task limit. `SYNC_TOMBSTONE_RETENTION_DAYS` sets the period: 180 days by default, `0` keeps them forever, minimum 30. The mechanism borrows ideas from CouchDB purge and retention windows; it is not a port.

- **Purge**: at startup and on every sync, tombstones whose `updatedAt` is older than now minus the retention period are removed from the task list, and the revision advances. For each removed tombstone the server keeps a **purge record**: a 64-bit hash of the task `id` plus the tombstone's `updatedAt` to the nanosecond (Unix seconds and nanoseconds, so any year RFC 3339 allows fits, before 1970 too), 20 bytes in all, packed into the `purgedTombstones` field of `store.json`. At most 50,000 records are kept (about 1.3 MiB). Beyond that the oldest are dropped; at five deletions a day the cap takes about 27 years to reach.
- **Exact LWW after a purge**: when an uploaded task `id` is not held by the server but matches a purge record, the uploaded `updatedAt` is compared with the recorded tombstone time, exactly as against the tombstone itself. If it is not later, the upload is ignored (a tie goes to the tombstone) and the revision does not change. If it is later (an edit made after the delete), the task is stored as a normal entry and the record is removed. Tasks that match no record are always stored as usual. So:
  - An old or long-offline device that missed the delete and uploads its old copy cannot resurrect the deleted task. The same holds when an older client uploads everything after a revision rollback.
  - An old task that was never uploaded is never mistaken for a deleted one, and is stored even when an older client sends it.
- **Query endpoint** `POST /v1/tasks/purged` (authenticated): send `{"ids":["task-1", …]}`, at most 10,000 `id`s per request. The response is `{"purged":[{"id":"task-1","updatedAt":"…"}]}`, listing only `id`s the server does not currently hold and has a purge record for.
- **Client**: after each sync, the client looks for local tasks that are live, missing from the server's full list, and have no pending upload (there are usually none, so the extra request is rare), and queries them with the endpoint above:
  - Purged, local copy not later than the tombstone: it was deleted on another device. Turn the local copy into that tombstone and keep it, so a later full re-upload (for example after a server restore) carries the delete too.
  - Purged, local copy later: an edit made after the delete, which wins by LWW. Mark it pending.
  - Not purged: the server never had it or lost it (backup restored). Mark it pending.
  - The server does not have the endpoint (`404`, an older server that never purges): mark it pending as well.

  Tasks marked pending this way are uploaded within the same sync, so one manual sync completes the job even with automatic sync off. Each task is re-uploaded at most once per app launch: if the server still does not keep it, the sync reports a failure ("the server did not keep some tasks") instead of retrying in a loop.

  The client never has to infer which tasks the server has seen, so an upgrade leaves nothing to guess: an upload the server did not keep (it lost to a purged delete) also lands in this step and is settled by the server's answer.
- **Limits**: older clients do not call the query endpoint, so they never learn about a purged delete. They keep that task locally, invisible to other devices, until the device is upgraded, which then removes it. If that task is edited on the old device, the edit is later than the delete and wins by LWW, so the task reappears, the same result as when the tombstone existed. Purge records dropped beyond the cap no longer stop stale copies.

### Pomodoro

Pomodoro is a singleton LWW document, also compared by `updatedAt`. Running state uses an absolute UTC `endsAt`; paused or idle state treats `remainingSeconds` as authoritative.

- `phaseID`: refreshed on each start, resume, or automatic phase transition so system Live Activities do not reuse the previous phase's countdown view.
- `dailyFocusGoal`: a daily goal of 1–24 Pomodoros, shared across all devices.
- `focusHistory`: completed or manually ended focus records, used to calculate daily progress and GitHub-style annual heatmaps. It does not follow document-level LWW: records are unioned by `id` (older records with an empty `id` are matched by `endedAt` plus `durationSeconds`) and the newest 730 by `endedAt` are kept. A session finished on an offline device therefore survives even when a newer document wins the timer state. Server and clients apply the same rule, and resubmitting known records does not advance the revision.

New fields remain backward compatible: if older clients omit them, the server preserves the existing Pomodoro document. Newer clients reading an old document use a default goal of 4 and generate a local phase identifier.

`focusMinutes`, `shortBreakMinutes`, and `longBreakMinutes` store custom phase durations. Clients use response `serverTime` to calculate clock offset so devices show the same remaining time.

### RSS

RSS is a singleton document containing:

- Subscription addresses and source metadata (`subscriptions`).
- Source folders (`folders`).
- Each article's stable ID, read status, saved status, and reading progress (`articleStates`).

All three lists merge item by item rather than as a whole document: for the same `id`, compare the item's own `updatedAt` (older subscriptions without `updatedAt` use `createdAt`) and the newer one wins. On a tie the server copy stays, but a deletion tombstone (with `deletedAt`) beats a live copy. Items only one side knows are kept, so two devices adding feeds or reading articles never overwrite each other; deleting a feed or folder syncs as a tombstone. The document `updatedAt` becomes the later of the two. `articleStates` keeps at most 5,000 entries: every starred one, then the most recently changed. Server and clients apply the same rules, and resubmitting does not advance the revision.

Clients upload states only for articles the user touched (an article never opened, starred, or marked gets no state, so an "unread" default never overwrites a read state from another device), and they upload every article state they remember, including articles no longer cached on the device. Without local edits they only pull (`rss` omitted). When the main sync sees a new revision it tells RSS to pull; when the server revision goes backwards or its store ID changes, RSS uploads all of its state again.

Article titles, summaries, HTML, and bodies are not uploaded to sync. Each device fetches source content independently and applies synced state using stable article IDs.

## Real-time change notifications

```http
GET /v1/changes?since=1787905801123&store=3f1c2a9be0d84e7f9a6b5c4d3e2f1a0b
Authorization: Bearer <SYNC_TOKEN>
```

Return immediately when data changes:

```json
{"revision":1787905801124,"changed":true,"storeId":"3f1c2a9be0d84e7f9a6b5c4d3e2f1a0b"}
```

If nothing changes within 25 seconds, return the current revision and `changed: false`. `store` is optional and carries the store ID the client recorded; when it differs from the server's current ID, return the current revision with `changed: true` at once. Without `store`, if `since` is greater than the current server revision (the server was restored from an older backup), still wait for the timeout or a change, then return the lower current revision with `changed: true` (not immediately, so older clients do not spin). This endpoint carries no user data. Clients call `/v1/sync` only when the returned revision differs from the one they recorded. The client long-poll timeout must exceed 25 seconds and must not stack the internal retries used for ordinary requests.

A foreground device keeps one waiting request. A full sync every 60 seconds handles network changes and reconnection. Clients persist the last revision and retry failures with jittered backoff of 1, 2, 4, 8, and at most 16 seconds. Reverse-proxy read timeouts must exceed 25 seconds, and this endpoint must not be cached.

`revision` is a persisted monotonic identifier, not a business timestamp, and is only comparable within one `storeId`. Normal restart does not move it backward.

`storeId` is a random 32-character hex value naming one continuous history of the data file; it is kept in `store.json`. Every time the server writes the data file it records the store ID, revision, and SHA-256 of that write in `.store.json.head` in the same directory. If the data file does not match it at startup (a backup was restored, the file was edited by hand, or the head is missing), the server picks a new store ID, keeps the file's revision, and logs it. Restoring only `store.json` as in the [deployment guide](DEPLOYMENT.md#restore) leaves the old head in place, which no longer matches, so the ID always changes; a whole-volume snapshot brings the head back too, so the restore procedure ends with an explicit `tempo-sync rotate-store-id`.

Clients persist the last revision and store ID. When a full sync returns a different store ID, or (for servers that return none) a revision lower than the recorded one, the server has lost data: the client adopts the new revision and ID, marks every local task and the Pomodoro as pending, and has RSS upload all of its state again, so data the server lost comes back. The first store ID a client sees is only recorded, not a reason to upload again. Changing servers clears the recorded revision and store ID. Older clients compare revisions only: after a restore the server reports the backup's (lower) revision, so an older client notices if it syncs before the server has written past its recorded revision.

## AI proxy

This endpoint is available only when the server has `AI_API_KEY` configured:

```http
POST /v1/ai
Authorization: Bearer <SYNC_TOKEN>
Content-Type: application/json
```

### RSS summary

```json
{
  "mode": "rss_summary",
  "title": "Article title",
  "content": "Article body",
  "prompt": "Optional custom summary instructions"
}
```

An empty `prompt` uses the built-in instructions: one concluding sentence, three key points, and one actionable step, within 260 Chinese characters in total.

### RSS translation

```json
{
  "mode": "rss_translation",
  "content": "[\"First paragraph\",\"Second paragraph\"]"
}
```

`content` is a serialized JSON string array with at most 40 paragraphs. The response preserves paragraph count and order so clients replace original text nodes rather than opening a second translation page.

### Task planning

```json
{
  "mode": "task_plan",
  "goal": "Finish the report today and leave time to study",
  "tasks": [
    {"title": "Write the report", "scheduledAt": "2026-08-28T09:00:00Z"}
  ]
}
```

Submit at most 200 tasks. The model is asked for no more than six concise suggestions scheduled within the next 0–14 days.

### Add a task in one sentence

```json
{
  "mode": "task_parse",
  "content": "Meeting with Wang tomorrow at 3pm, fairly urgent",
  "today": "2026-12-07 Monday"
}
```

`content` holds at most 500 characters. `today` is the device's local date, so "tomorrow" and "next Monday" mean the user's; without it the server's date is used. The model returns JSON text: `{"title":"15:00 meeting with Wang","dayOffset":1,"priority":"high","notes":""}`, where `dayOffset` and `priority` may be `null`.

### Daily brief

```json
{
  "mode": "daily_brief",
  "today": "2026-12-07 Monday",
  "tasks": [
    {"title": "Pay rent", "status": "overdue"},
    {"title": "Write the weekly report", "status": "open"}
  ]
}
```

`status` is `open`, `overdue` or `completed`; at most 200 tasks. The model returns a plain-text brief of two sentences.

All successful AI responses use:

```json
{"text":"Model response text"}
```

Unconfigured AI returns `503 ai_not_configured`; an unavailable upstream model returns `502 ai_request_failed`. AI request bodies are limited to 80 KiB, independently of ordinary sync.

## Limits

| Item | Default limit |
| --- | --- |
| Sync request body | 2 MiB; adjustable with `SYNC_MAX_BODY_BYTES` |
| Tasks per request | 10,000 |
| Total server tasks | 20,000, including tombstones within the retention window |
| Total task JSON | 8 MiB |
| On-disk state file | 10 MiB |
| `deviceId` | 1–128 characters |
| Future clock skew | At most five minutes |
| Change wait | At most 25 seconds |

This service is intended for one person's private deployment: one `SYNC_TOKEN` corresponds to one `store.json`. It provides no multi-account or tenant isolation. Do not use an instance as a shared sync service for strangers. Multiple people need separate instances, tokens, and data volumes.

Only single-instance writing is supported. Multiple processes must not share one `store.json`.

## Error format

```json
{
  "error": {
    "code": "invalid_task",
    "message": "..."
  }
}
```

| HTTP status | Common cause |
| --- | --- |
| `400` | Invalid JSON, timestamp, task, revision, or AI parameters |
| `401` | Missing or incorrect Bearer credential; `device_revoked` means the device was revoked, `shared_token_disabled` means the shared token is turned off |
| `403` | Browser Origin is not allowlisted |
| `405` | Unsupported HTTP method |
| `413` | Request body exceeds its limit |
| `500` | Storage write failure |
| `502` | AI upstream failure |
| `503` | Unavailable data directory or unconfigured AI |
| `507` | Server task-count or data-capacity limit exceeded |

## Protocol evolution

The disk format has an explicit version. v1 clients must ignore unknown ordinary task fields; the server preserves complete task JSON. Future additions such as an incremental operation log, end-to-end encryption, or multi-user authentication require an explicit new version or migration, without silently changing these v1 semantics.
