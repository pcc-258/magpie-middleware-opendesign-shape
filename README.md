# magpie-middleware-opendesign-shape

[magpie](https://usemagpie.ai) gateway middleware that repairs the request shapes **Open Design**'s upstream refuses — the ones that come back as a 400 naming no field.

When Open Design's model plane (`amr-link`) meets a request it will not take, it answers with an error body that says nothing about what went wrong:

```
400 {"error":{"code":"upstream_error",
             "message":"[code=upstream_error] The request could not be completed."}}
```

The field it objected to never reaches the agent, so the turn fails with a sentence there is nothing to act on. This middleware rewrites those shapes into the equivalents `amr-link` accepts, in magpie's gateway, before they are sent — so the turn runs instead. It touches no vendor code: provider plugins can update freely and this keeps working.

## Install

From magpie's **Plugins › Discover**, or straight from this repository:

```sh
magpie plugin add github:pcc-258/magpie-middleware-opendesign-shape
```

It appears under **Plugins › Installed** as gateway middleware with the hook `onProvider`, and applies only to the providers it names — by default `opendesign`. Every other provider is passed through untouched.

To turn it off without removing it:

```sh
magpie plugin off /path/to/opendesign-shape.middleware.js
```

## What it repairs

Measured against `amr-link`. An upper-case `type` is refused at **any depth**, not only at a tool's top level; the rest of the strictness is about a tool's top level.

| Request shape | Refused as | Repaired to |
| --- | --- | --- |
| `type` not in lower case (`"OBJECT"`, `"STRING"`), **at any depth** | 400 `upstream_error` | the same words, lower-cased |
| a tool schema whose top level is not `{"type":"object"}`: `"string"`, `{"type":["string","null"]}`, `oneOf`/`anyOf`, `"array"`, or `properties` with no `type` | 400 `upstream_error` | `{"type":"object","properties":{…}}`, keeping the properties that were there |
| a tool with no `parameters` / `parameters: null` / `parameters: {}` | 400 at the time of writing, accepted since | `{"type":"object","properties":{}}` |
| two tools sharing a name | 400 `upstream_error` | the first tool keeps the name, later ones are dropped |
| a tool with no name | 400 `upstream_error` | dropped |
| `response_format: {"type":"json_object"}` | 400 `upstream_error` | the equivalent `json_schema`, which `amr-link` takes |
| `{"type":"image_url","image_url":"data:…"}` — `image_url` as a bare string | 400 `upstream_error` | `{"type":"image_url","image_url":{"url":"data:…"}}` |
| `{"type":"input_image","image_url":"data:…"}` in a **chat** body | 400 `upstream_error` on some routes | the same image as `{"type":"image_url","image_url":{"url":"data:…"}}` |
| `{"type":"image","image_url":"data:…"}` or `{"type":"image","url":"data:…"}` | 400 `upstream_error` | the same image as `{"type":"image_url","image_url":{"url":"data:…"}}` |

Every image spelling therefore lands on one shape and **the picture is kept** — a part that already is that shape is returned as the same object, so the upstream's prefix cache still hits.
| a message whose `content` holds no text at all (`[]`, `""`, only empty text parts) | 400 (with a code) | `content` gets a single space — a tool's own answer is left empty, since it may be |

> **Note on missing `parameters`.** Reproduced as a 400 when this middleware was written, and accepted by `amr-link` when re-measured on 2026-12-11 — the upstream widened it without a release note or changelog entry. The repair stays as a safety net in case that is walked back; it costs nothing on a body the upstream already takes.

Every repair keeps the caller's meaning. A body that needs no repair is returned as `undefined`, which tells magpie to send the bytes exactly as they came — the upstream's prefix cache still hits, so this costs nothing on healthy traffic.

## Options

Set them under **Plugins › Installed › Options**, or with `magpie plugin options`:

```sh
magpie plugin options opendesign-shape '{"providers": ["opendesign"], "fillEmptyContent": false}'
```

| Key | Default | What it does |
| --- | --- | --- |
| `providers` | `["opendesign"]` | Which `ctx.provider.id`s to repair. `[]` repairs every provider. A comma-separated string is accepted too. |
| `lowerTypeWords` | `true` | Lower-case every `type` word, recursively. |
| `objectTopLevel` | `true` | Force a tool's arguments schema to be an object at its top level. |
| `uniqueToolNames` | `true` | Drop tools that repeat a name already taken, and tools with no name. |
| `jsonObjectToJsonSchema` | `true` | Rewrite `response_format: json_object` as the equivalent `json_schema`. |
| `fillEmptyContent` | `true` | Give a message with no text a single space. A tool's answer is never touched. |
| `remoteImageAsText` | `true` | Replace an image the upstream cannot take (anything but a `data:` URI) with a line of text, instead of failing the whole turn. The `image_url` shape itself is always repaired, since that is not a downgrade. |
| `canonicalImageParts` | `true` | Rewrite every image part to `{"type":"image_url","image_url":{"url":…}}`, whatever spelling it arrived in. |
| `logShapes` | `false` | One log line per request that carried images, naming the part types that came in. |

Each switch is independent; turning one off leaves the others working.

## How it runs

It declares `magpie.middleware` in `package.json`, so magpie runs it in its own gateway process (moejs) — in front of every request any agent sends, whichever provider serves it. It exports:

- `onProvider(body, ctx)` — the body a provider would be sent. `ctx.provider` carries `id`, `name`, `account` and `model`. Returns the repaired body, or nothing to send it as it came.
- `onRequest(body, ctx)` — the same repair, for callers that reach the hook before routing.

If anything inside throws, the request goes out exactly as it came: the repair is never the reason a turn fails.

## Why this exists instead of a patch

The obvious fix is to wrap the provider plugin's `fetch` — which is what a local patch does. It works until the next plugin update replaces the file, then the 400 comes back and someone has to patch it again. This middleware lives one layer out, in magpie's gateway, so a provider plugin updating is not an event it cares about.

The proper fix belongs upstream: `amr-link` should name the field it refused instead of answering `upstream_error`. Until it does, this is the smallest thing that keeps a turn running.

## Development

No runtime dependencies; plain ES modules.

```sh
npm test          # node --test, 20 cases
```

The suite covers each repaired shape, the reference-preserving pass-through, provider isolation, every option switch, and idempotence (a repaired body is not repaired twice).

## Licence

MIT. See [LICENSE](LICENSE).

## See also

- [magpie](https://usemagpie.ai) — one place to pick every agent's model
- [magpie reference: gateway middleware](https://github.com/yetone/magpie/blob/master/docs/reference.md) — the hooks this uses
- [@magpie-community/middleware-param-override](https://github.com/magpie-community/plugins/tree/main/packages/param-override) — New API's `param_override` as middleware, for field-level edits

## A limit worth knowing

A remote (`http://` / `https://`) image is still replaced with a line of text
that names its URL, not inlined. The middleware host runs without `fetch`
(`fetch` and `AbortController` are both `undefined` there, measured 2026-12-11)
and refuses `node:` imports, so the bytes cannot be pulled in-process. Send the
image as a `data:` URI upstream of magpie, or fetch it yourself and reply with
the bytes.
