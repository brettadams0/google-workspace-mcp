# Changelog

Notable changes to this server. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The version is the
server's, as reported to clients in `initialize`; the tool surface itself is
recorded in [`mcp-surface.json`](mcp-surface.json).

## [Unreleased]

### Changed

- `calendar_update_event` refuses nested objects that change nothing:
  `extendedProperties` with no property set or cleared, and an empty `reminders`,
  `source`, `focusTimeProperties` or `outOfOfficeProperties`. Clearing a field or
  property with `null`, clearing a list with an empty array, and
  `workingLocationProperties.homeOffice: {}` still work.

## [3.0.0] — 2026-12-23

### Changed

- **Breaking:** `calendar_update_event` no longer accepts `status: "cancelled"`.
  Cancelling an event is a deletion, so it goes through
  `calendar_delete_event`, which is marked destructive.
- `calendar_update_event` says that `attendees` replaces the full guest list,
  so it is now annotated `destructiveHint: true`. It was `false`, which tells a
  client the tool only adds to an event; clients that auto-approve
  non-destructive tools would have let `attendees: []` remove every guest.
- `gmail_send_email`, `calendar_create_event`, `youtube_post_comment`,
  `youtube_reply_to_comment` and `youtube_rate_video` are now annotated
  `destructiveHint: true`. The first four reach other people and cannot be taken
  back once seen; the last replaces the previous rating. Clients that prompt on
  destructive tools will now ask before calling them.
- `calendar_update_event` refuses an empty `updates`, a `source.url` that is not
  http or https, and `extendedProperties` past Google's documented limits.
- `calendar_create_event` validates `start` and `end` before calling Google: one
  of `date` or `dateTime`, a real date, and a time zone for local times. Both
  tools refuse a `dateTime` without seconds.
- Calendar and Gmail write tools (`calendar_create_event`, `calendar_update_event`,
  `calendar_delete_event`, `gmail_send_email`, `gmail_create_draft`) reject
  arguments they do not define instead of ignoring them. `calendar_update_event`
  checks `updates` against the event fields it can write.
- The input schemas of the other 18 tools no longer carry
  `additionalProperties: false` in `tools/list`; all 23 did in 2.0.0. Zod 4's JSON
  Schema output omits it from non-strict input objects.
- Tool descriptions are shorter, to keep the tool definitions inside the
  `mcp-surface` size limit (16,384 bytes by default) after the move to Zod 4.
- CI uses `actions/checkout` and `actions/setup-node` v7.

### Security

- Every array argument has a length cap (Gmail recipients 100 and attachments 10,
  `sheets_write_range` 10,000 rows of 1,000 cells, Calendar attendees 100 and
  recurrence lines 10), and a test fails on any array without one.
- Zod is now 4.6.7. Zod 3 could run out of memory validating an oversized array
  (GHSA-mrhx-c7xc-m3w5), and the fix exists only in Zod 4. The same `npm audit`
  pass moved the MCP SDK to 1.32.3 and patched `cross-spawn`, `body-parser`,
  `fast-uri`, `hono` and `@hono/node-server`.
- Other dependency updates: `@googleapis/calendar` 20.2.0, `@googleapis/gmail`
  22.2.0, `@googleapis/sheets` 18.3.0 and `google-auth-library` 11.4.1.

### Documentation

- `SECURITY.md` no longer says every irreversible tool warns in its description,
  and lists only what `test/tools.test.js` covers. `README.md` quotes the
  current `gmail_send_email` description.

## [2.0.0] — 2026-10-16

### Security

- **Email header injection.** A line break in a subject, address or attachment
  filename is now refused. Previously it was written into the message as-is,
  so `Subject: Hi\r\nBcc: someone@example.com` would add a Bcc recipient.
- **Spreadsheet formula injection.** `sheets_write_range` writes values `RAW`
  by default. It used `USER_ENTERED`, which evaluates any string beginning `=`
  as a formula — including ones such as `IMPORTDATA` that make network
  requests with the sheet's contents.
- The `authorize` script now sends and checks an OAuth `state`, uses PKCE, and
  listens on loopback only instead of every interface.
- `credentials/token.json` is set to owner-only (0600) on every write,
  including one left world-readable by 1.0.0.
- `npm run smoke-test` sends to the authorized account's own address. It had
  a fixed recipient, so running it from a fork mailed the maintainer.
- Dependencies raised to clear every open `npm audit` advisory, including a
  critical one in `proxy-addr` and a high one in the MCP SDK's OAuth client.

### Changed

- **Breaking:** requires Node 22 or later. The per-API Google packages below
  declare `node >=22`, and Node 20 reached end of life in April 2026.
- **Breaking:** `sheets_write_range` no longer parses formulas, dates or
  numbers-in-strings unless called with `valueInputOption: "USER_ENTERED"`.
- `calendar_create_event`, `calendar_update_event` and `calendar_delete_event`
  email attendees by default (`sendUpdates: "all"`), as their descriptions
  already said they did; the Calendar API's own default notifies no one. Pass
  `sendUpdates: "none"` for a silent change.
- Replaced the monolithic `googleapis` package with the five `@googleapis/*`
  packages actually used, and `google-auth-library` directly: `node_modules`
  went from 282 MB to 45 MB. The `gaxios` override is gone; it is no longer
  needed.
- Tool results are compact JSON rather than indented, since the text goes into
  the model's context.
- The server reports the version from `package.json` instead of a fixed `1.0.0`.

### Fixed

- Message bodies are base64-encoded, so an HTML body written as one long line
  can no longer exceed SMTP's 998-octet line limit.
- Non-ASCII subjects and attachment filenames are encoded (RFC 2047 / 2231)
  instead of being sent as raw 8-bit header bytes.
- Attachment content is validated as base64 (line-wrapped, URL-safe and
  unpadded forms are normalised) instead of being sent corrupt. Text with
  spaces, and padding that can't complete the last group, are refused.
- Encoded subjects fold to RFC 2047's 76-character lines, and long non-ASCII
  filenames use RFC 2231 continuations instead of one overlong line.
- Attachment MIME types may carry parameters (`text/csv; charset=utf-8`);
  `multipart/*` and `message/*`, which can't be sent base64-encoded, are refused.
- MIME boundaries are random per message rather than derived from the clock.
- Every Google API request has a 30-second timeout.
- `youtube_get_channel` explains that it needs exactly one of `channelId`,
  `handle` or `mine` instead of passing YouTube's bare 400 through.
- `calendar_list_events` documented a default of 10 results; it returns 20.

### Added

- `mcp-surface.json` and a CI step that fails when the tool surface drifts
  from it. ESLint, Dependabot, Node 22 and 24 in the CI matrix.

## [1.0.0] — 2026-07-28

First public release: 23 tools across Gmail, Calendar, Drive, Sheets and
YouTube, with offline tests and CI.

[3.0.0]: https://github.com/brettadams0/google-workspace-mcp/compare/1f1fc45...v3.0.0
[2.0.0]: https://github.com/brettadams0/google-workspace-mcp/compare/e259252...1f1fc45
[1.0.0]: https://github.com/brettadams0/google-workspace-mcp/tree/e259252
