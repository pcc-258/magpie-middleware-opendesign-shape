# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.4] - 2026-12-11

### Changed

- **A tool is never thrown away over its name.** Two tools of one name used to
  mean the second was dropped. It is now kept under a free name (`run`, then
  `run_2`, `run_3`), because dropping a tool silently removes a whole server's
  capability from the turn.

  | tools in | before | now |
  |---|---|---|
  | `[a, a]` | `[a]` (one lost) | `[a, a_2]` |
  | `[a, a, a]` | `[a]` | `[a, a_2, a_3]` |

  The rename keeps the description and the argument schema, so the model still
  sees the same tool under a different name; it is capped at 48 characters, the
  upstream's own limit, and at 99 tries before giving up with a drop that is
  reported in `dropped`.

  Measured 2026-12-11: `a`+`a` is a 400, `a`+`a_2` is a 200 — so the name was
  the problem, not the tool. The only tool still dropped is one with **no name
  at all**, which nothing could call; the upstream refuses it with a named error
  (`invalid_tool_name`).

- **An emptied tool list is sent as `[]`, not as a removed key.** When every
  tool was refused the field used to be deleted, which says "the caller sent no
  `tools`" instead of "the caller's tools were all refused". An empty list answers
  200 (measured 2026-12-11).

### Added

- **`test/host-limits.test.js` pins what a middleware actually reaches, measured through the gateway.** The host bundle contains a key check (`"context hook changed client tools, model or streaming"`) that reads as if a hook may not touch `tools`. It belongs to the provider plugin's `gateway.onRequest` path, not to `magpie.middleware` — reading the source alone gave the wrong answer.

  The same body, both paths, measured 2026-12-11 against magpie 0.2.20:

  | path | `tools: [a, a]` |
  |---|---|
  | `POST amr-link` directly | 400 `upstream_error` |
  | `POST` through the gateway (this middleware) | **200** |

  So both halves of this package reach the upstream on the gateway path — the image repair and the tool repair. The gateway cases in that file skip when nothing is listening on `127.0.0.1:3425`, so a checkout without magpie running still tests green; when magpie *is* running they assert the round trip rather than the returned object.

- A test suite for the image path, with `fetch` mocked, and mutation checks that
  the suite fails when the behaviour regresses.

### Fixed

- **Every image spelling now lands on the one shape the upstream takes** — not
  just `image_url` with a bare string:

  | in | out |
  |---|---|
  | `{"type":"image_url","image_url":"data:…"}` | `{"type":"image_url","image_url":{"url":"data:…"}}` |
  | `{"type":"input_image","image_url":"data:…"}` | the same, type included |
  | `{"type":"image","image_url":"data:…"}` | the same |
  | `{"type":"image","url":"data:…"}` | the same |

  An image part that already qualifies is returned as the **same object**, so a
  body that needed nothing stays byte-identical and the upstream's prefix cache
  still hits. `detail` survives the reshaping.

  Measured 2026-12-11 with a 512 px PNG through the gateway: the object form and
  the string form both answer (`Red blue`), the string form only after this
  repair; the Responses `input_image` spelling is accepted by amr-link, but a
  chat body that carries one is repaired too, so no caller has to know which
  spelling this upstream prefers.

- **An image that is dropped now says which one.** The line of text carries the
  URL it replaced (cut at 160 characters) instead of only the host, so the
  caller can fetch it and resend the bytes as a `data:` URI.

### Known limit

- `remoteImageAsText` still drops a remote (http/https) image rather than
  inlining it: the middleware host runs without `fetch` (`fetch` and
  `AbortController` are both `undefined` there, measured 2026-12-11) and refuses
  `node:` imports, so there is no way to pull the bytes in-process. Inline it
  upstream of magpie, or send the image as a `data:` URI.

### Added

- `logShapes`: one log line per request that carried images, naming the part
  types that came in. Off by default.

- **A test suite for the image path, with `fetch` mocked.** `test/remote-image.test.js`
  covers the shapes that decide the turn, both halves of the repair, and the
  regression that started it (a chat turn replaying an 845-token screenshot).

  Why mocked: the middleware never fetches (see *Known limit*), so a test that
  wants to see a remote image must control that itself. Each case fixes
  `globalThis.fetch` and restores it afterwards, so nothing in the suite touches
  the network — one test asserts exactly that, by failing if `fetch` is called at
  all.

  The suite is written to fail when the behaviour regresses, not merely to pass.
  Verified by mutation on 2026-12-11 (47 tests; each mutant breaks one behaviour
  and the count is how many tests noticed):

  | mutation | tests that went red |
  |---|---|
  | `canonicalImagePart` returns the part unchanged | 5 |
  | every image is downgraded to text | 7 |
  | `remoteImageAsText` loses the URL it dropped | 2 |

  That second mutation is the important one: a silent text downgrade is what
  "the picture quietly disappeared" looks like, so `remoteImageAsText:false` is
  asserted to leave the part an image with the caller's URL intact.

- `npm test` runs every test file explicitly (`test/shape.test.js` and
  `test/remote-image.test.js`). `node --test` alone skips them, because both
  files use top-level `await` and the runner's directory discovery does not
  follow that.

## [0.1.3] - 2026-12-11

### Fixed

- A chat-completions image part whose `image_url` is a **bare string** is
  rewritten to the object the upstream wants:

  ```json
  {"type":"image_url","image_url":"data:image/png;base64,…"}   -> 400 upstream_error
  {"type":"image_url","image_url":{"url":"data:image/png;base64,…"}} -> 200
  ```

  This is the one the drawing agents trip. Measured 2026-12-11: a valid `data:`
  URI is still refused when it arrives in the string spelling, so the picture
  is dropped from the turn even though the payload is fine. `input_image` in
  the Responses spelling wants the string and is left alone — verified 200 either
  way, so the repair keys on the part's `type`, not on which list it sits in.

  Confirmed against a real failure (request id `599b3ff3-…`): Antigravity replays
  a conversation whose screenshots are sent as `image_url` strings, so every turn
  after a screenshot failed with the bodyless 400 while the same conversation
  worked before the screenshot was taken.

## [0.1.2] - 2026-12-11

### Added

- A remote image — anything that is not a `data:` URI, in either API's spelling
  (`{type:"image_url", image_url:{url}}`, `{type:"input_image", image_url:"…"}`,
  or a bare `url`) — is replaced by a line of text naming what was dropped, instead
  of failing the whole turn.

  Measured against `amr-link` on both `/v1/chat/completions` and `/v1/responses`:
  a `data:` URI image answers 200, while a remote `https://` image, an image part
  with no URL, or `image_url` given as a bare string all come back as the bodyless
  `400 upstream_error`. A drawing agent that replays screenshots therefore fails
  every turn that carries one. The replacement keeps the rest of the turn running
  and says why the picture is gone. Turn it off with `remoteImageAsText: false`.

## [0.1.1] - 2026-12-11

### Fixed

- Documentation: an upper-case `type` is refused at **any depth**, not only at a
  tool's top level. Re-measured against `amr-link`: a structurally valid object
  schema whose nested property says `"STRING"` is still a 400. The recursive
  lower-casing was already correct — only the description of it was wrong.

### Changed

- README and code comments now record that a tool with no `parameters`
  (`null`, `{}`, or omitted) was reproduced as a 400 when this middleware was
  written, and is accepted by `amr-link` as of 2026-12-11. The repair is kept as
  a safety net in case the upstream walks that back.

## [0.1.0] - 2026-12-11

### Added

- `onProvider` / `onRequest` gateway middleware repairing the request shapes
  Open Design's upstream (`amr-link`) refuses with a bodyless 400:
  - upper-case `type` words, lower-cased recursively
  - a tool schema whose top level is not `{"type":"object"}`
  - duplicate tool names, and tools with no name
  - `response_format: {"type":"json_object"}` rewritten as `json_schema`
  - a message whose content holds no text at all
- Per-repair option switches and a `providers` list, defaulting to `opendesign`
  alone so other providers are never touched.
- Reference-preserving pass-through: a body that needs no repair is returned
  unchanged, so the upstream's prefix cache still hits.
- Test suite (20 cases) covering each repaired shape, provider isolation,
  every switch, and idempotence.

[Unreleased]: https://github.com/pcc-258/magpie-middleware-opendesign-shape/compare/v0.1.3...HEAD
[0.1.3]: https://github.com/pcc-258/magpie-middleware-opendesign-shape/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/pcc-258/magpie-middleware-opendesign-shape/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/pcc-258/magpie-middleware-opendesign-shape/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/pcc-258/magpie-middleware-opendesign-shape/releases/tag/v0.1.0
