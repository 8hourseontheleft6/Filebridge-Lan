# Text Clipboard Sync Protocol

The Node and Rust Hubs share the same contract. The current snapshot and write endpoints remain compatible; shared history is an additive, durable extension.

## Access

- Every endpoint requires the existing approved bearer token. No token → `401`.
- Enabling requires a loopback request (`127.0.0.1` / `::1`) **and** a valid bearer token; a remote caller gets `403 clipboard_host_only`.
- The Hub starts enabled so the approved desktop session can begin syncing immediately. The user can disable it at any time, which clears the in-memory text.
- Reopening the panel or reconnecting reads the current Hub switch. The client never enables a disabled Hub automatically. A new Hub process starts with its own default.
- The current text stays in memory; bounded shared history is persisted locally in the Hub data directory (`clipboard-history.json`). It is never placed in discovery beacons, URL queries or normal logs.

## Limits

- `text/plain` only; one item at a time.
- Maximum UTF-8 size: **256 KiB (262144 bytes)**.
- Shared history: up to **50 entries** and **4 MiB total text**; identical SHA-256 entries are deduplicated and moved to the top instead of appended again.
- Write rate limit: 30/minute global and 10/minute per client IP.
- All responses are JSON; errors include `error` and a stable `code` when applicable.

## Endpoints

### `GET /api/clipboard`

Returns:

```json
{
  "enabled": true,
  "text": "latest text",
  "hash": "sha256-hex",
  "updatedAt": 1760000000000,
  "revision": 3,
  "source": "phone",
  "sourceDevice": {
    "id": "session:浏览器 9F2A",
    "name": "浏览器 9F2A",
    "kind": "browser"
  },
  "maxBytes": 262144
}
```

When disabled: `enabled=false`, `text/hash/updatedAt/source` are `null`.

`source` remains server-derived from the socket; `sourceDevice` is additive metadata resolved from the authenticated token. Loopback writers show the local computer, paired desktop identities use the trusted-device name when available, and browser sessions use a server-assigned short label such as `浏览器 9F2A`.

### `POST /api/clipboard`

```json
{"text": "plain text"}
```

The body only carries `text`; `source` is **derived by the Hub from the socket**: a loopback request is recorded as `desktop`, anything else as `phone`. Clients must not send a source and any extra field is ignored, so a remote caller cannot claim `desktop` to suppress the host's system-clipboard write. The server computes SHA-256 and does not bump `revision` when the hash is unchanged, preventing echo loops. Response is the current snapshot.

Check order is identical in both Hubs: rate limit (`429`) → disabled (`409`) → size (`413`) → bad request (`400`).

Errors:

- `429 clipboard_rate_limited`
- `409 clipboard_disabled`
- `413 clipboard_too_large`
- `400 clipboard_bad_request`

### `DELETE /api/clipboard`

Clears the current text; keeps the enabled state and shared history.

### `GET /api/clipboard/history`

Returns `{ items, maxItems, maxTotalBytes }`. Each item contains `id`, `text`, `hash`, `source`, `sourceDevice`, `firstSeenAt`, and `lastSeenAt`, newest first. Older clients ignore this additive endpoint.

### `DELETE /api/clipboard/history`

Clears only the shared history and returns an empty history snapshot. The current shared text is unchanged.

### `POST /api/clipboard/enabled`

Requires a bearer token **and** a loopback request; a remote caller gets `403 clipboard_host_only`:

```json
{"enabled": true}
```

Returns the current snapshot. Disabling clears both current text and shared history.

## Browser limits

The browser accesses the system clipboard only on user action. Reading and writing are checked independently. A phone visiting a plain HTTP LAN address will usually lack the asynchronous Clipboard API, even on a Windows Private network.

- **从剪贴板读取** requests plain text with `readText()` when available. Empty, oversized or denied reads leave the draft intact. The browser may ask for confirmation.
- **粘贴到草稿** focuses the editable field and requests a native paste when direct reading is unavailable. If no menu appears, long-press the field to paste or use the system paste shortcut. Only actual input updates the draft.
- A direct read inserts at the caret or replaces the selection. If the combined UTF-8 text exceeds 256 KiB, the original draft stays intact. A late permission response cannot replace edits made while waiting.
- **发送** (Ctrl+Enter or Cmd+Enter) publishes a browser draft to the Hub. Key repeats and IME composition do not submit. **清空共享** clears the Hub without discarding a draft; **清空草稿** affects only this editor. The browser discards the draft on disconnect, session change or sync shutdown.
- **复制到剪贴板** uses `writeText()` when available and a selected, temporary read-only field with a user-initiated copy command on older or HTTP pages. On failure the received text is selected for manual copying.

## Foreground and recovery

- Browser tabs stop clipboard polling and cancel pending reads when hidden. Returning to the foreground fetches the current snapshot. While waiting or after a refresh error, stale text is hidden and send, copy and shared clear are unavailable. The local draft remains editable as long as the same session is online and enabled.
- A visibility change does not cancel an explicit write. When returning during a write, the browser waits for that operation and refreshes once. A missing or malformed acknowledgement triggers a read, not a replay of the mutation. The draft is never resent automatically.
- The JSON request timeout covers headers and the response body. A rejected session still drops text if the 401/403 response body stalls. Streamed file transfers and SSE have their own transports.

## Loop prevention

- The server deduplicates by SHA-256.
- The desktop remembers the last system text hash it observed or wrote. A focused desktop also samples that hash locally during manual send/clear, so an unchanged Windows clipboard will not undo the action. This does not clear the Windows clipboard.
- An unchanged Hub poll does not cancel a slow system read. A newer shared snapshot, disconnect or manual action invalidates an in-flight read before it can post. An already submitted automatic write finishes before the manual action is submitted.
- Desktop-originated text is not written back to the system clipboard by the receive path.
