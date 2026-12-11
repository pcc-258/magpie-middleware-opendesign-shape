# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/pcc-258/magpie-middleware-opendesign-shape/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/pcc-258/magpie-middleware-opendesign-shape/releases/tag/v0.1.0
