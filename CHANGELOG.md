# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
