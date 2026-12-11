/**
 * magpie gateway middleware: repair request shapes that Open Design's upstream
 * refuses with a bodyless 400.
 *
 * Open Design's model plane (amr-link) rejects a request whose shape it does not
 * like, and says only:
 *
 *   400 {"error":{"code":"upstream_error",
 *                 "message":"[code=upstream_error] The request could not be completed."}}
 *
 * naming no field, so the agent shows that sentence and nothing to act on. This
 * middleware rewrites the offending shapes into the equivalents amr-link accepts,
 * keeping the caller's meaning, so the turn runs instead of failing.
 *
 * Measured against amr-link, refused at the TOP level of a tool's schema:
 *   - `type` not in lower case ("OBJECT", "STRING")
 *   - a schema whose top level is not `{"type":"object"}`: a bare "string",
 *     an array of types, oneOf/anyOf, "array", or properties with no type
 *   - two tools sharing a name
 *   - `response_format: {"type":"json_object"}`
 *   - a message whose content holds no text at all (an empty list or empty text)
 *
 * An upper-case `type` is refused at ANY depth, not only at a tool's top level
 * (verified 2026-12-11: a valid object schema whose nested property says "STRING"
 * is still a 400), which is why the type words are lower-cased recursively.
 *
 * Every repair keeps references when nothing changed: a body that needs no
 * repair is returned as `undefined`, so magpie sends the bytes exactly as they
 * came and the upstream's prefix cache still hits.
 *
 * Declared as `magpie.middleware` in package.json. It runs inside magpie's
 * gateway (moejs), in-process, on every request any agent sends.
 */

const DEFAULTS = {
  // Which providers to repair, by `ctx.provider.id`. [] = every provider.
  providers: ["opendesign"],

  // Each switch turns one repair off without touching the others.
  lowerTypeWords: true,
  objectTopLevel: true,
  uniqueToolNames: true,
  jsonObjectToJsonSchema: true,
  fillEmptyContent: true,

  // Every image part — whatever spelling and whatever URL form — is rewritten to
  // the one shape amr-link takes, and the picture is kept. Off only to send the
  // caller's parts as they came.
  canonicalImageParts: true,

  // The old behaviour: a remote image that cannot be inlined becomes text.
  remoteImageAsText: true,

  // One log line per request that carried images: how many of each shape came
  // in, what was repaired, what could not be kept.
  logShapes: false,
}

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v)
}

function hasOwn(o, k) {
  return Object.prototype.hasOwnProperty.call(o, k)
}

/** This middleware's options: what `magpie plugin options` set, over the defaults. */
export function optionsOf(ctx) {
  const out = {}
  const given = ctx && ctx.options
  for (const k in DEFAULTS) {
    if (!hasOwn(DEFAULTS, k)) continue
    out[k] = DEFAULTS[k]
    if (!isPlainObject(given) || !hasOwn(given, k)) continue
    const v = given[k]
    if (k === "providers") {
      if (Array.isArray(v)) out[k] = v
      else if (typeof v === "string") out[k] = v.split(",").map((s) => s.trim()).filter(Boolean)
    } else if (typeof v === "boolean") {
      out[k] = v
    } else if (typeof v === "number" && typeof DEFAULTS[k] === "number") {
      out[k] = v
    }
  }
  return out
}

/** Whether a request's provider is one this middleware repairs. */
export function targets(opts, providerId) {
  const list = opts && opts.providers
  if (!Array.isArray(list) || list.length === 0) return true
  if (typeof providerId !== "string" || providerId === "") return false
  for (let i = 0; i < list.length; i++) {
    if (list[i] === providerId) return true
  }
  return false
}

/**
 * Every `type` word in lower case, recursively, keeping shared references where
 * the value is already lower case (`type` may be a list of words).
 */
export function lowerTypeWords(node) {
  if (Array.isArray(node)) {
    let changed = false
    const out = []
    for (let i = 0; i < node.length; i++) {
      const v = lowerTypeWords(node[i])
      if (v !== node[i]) changed = true
      out.push(v)
    }
    return changed ? out : node
  }
  if (!isPlainObject(node)) return node
  let changed = false
  const out = {}
  for (const k in node) {
    if (!hasOwn(node, k)) continue
    const v = node[k]
    let next
    if (k === "type") {
      if (typeof v === "string") next = v.toLowerCase()
      else if (Array.isArray(v)) {
        let listChanged = false
        const list = []
        for (let i = 0; i < v.length; i++) {
          const w = v[i]
          if (typeof w === "string") {
            const lw = w.toLowerCase()
            if (lw !== w) listChanged = true
            list.push(lw)
          } else {
            const rw = lowerTypeWords(w)
            if (rw !== w) listChanged = true
            list.push(rw)
          }
        }
        next = listChanged ? list : v
      } else next = lowerTypeWords(v)
    } else next = lowerTypeWords(v)
    if (next !== v) changed = true
    out[k] = next
  }
  return changed ? out : node
}

/**
 * A tool's arguments as amr-link takes them: an object at the TOP level.
 * Returns the same reference when the schema already qualifies.
 */
export function objectTopLevel(schema, opts) {
  const o = opts || DEFAULTS
  if (o.objectTopLevel === false) {
    // The switch is off: at most lower-case the type words, force nothing.
    if (schema === undefined || schema === null || typeof schema !== "object") return schema
    return o.lowerTypeWords === false ? schema : lowerTypeWords(schema)
  }
  if (schema === undefined || schema === null || typeof schema !== "object") {
    return { type: "object", properties: {} }
  }
  if (Array.isArray(schema)) {
    const first = schema[0]
    return { type: "object", properties: isPlainObject(first && first.properties) ? first.properties : {} }
  }
  const fixed = o.lowerTypeWords === false ? schema : lowerTypeWords(schema)
  const props = isPlainObject(fixed.properties) ? fixed.properties : null
  if (fixed.type === "object" && props) return fixed
  const out = {}
  for (const k in fixed) {
    if (!hasOwn(fixed, k) || k === "type") continue
    out[k] = fixed[k]
  }
  out.type = "object"
  if (!props) out.properties = {}
  return out
}

/**
 * Tool definitions with a name each and unique, every schema an object at its
 * top. Covers the chat/responses layout (`{type, function:{name, parameters}}`),
 * a bare function object, and the messages layout (`{name, input_schema}`).
 *
 * Returns `{tools, changed, dropped}`. `tools` is `undefined` when no tool
 * survives, which is a body with no tools to send.
 */
export function repairTools(tools, opts) {
  const o = opts || DEFAULTS
  if (!Array.isArray(tools)) return { tools: tools, changed: false, dropped: 0, renamed: 0 }
  const out = []
  const seen = {}
  let changed = false
  let dropped = 0
  let renamed = 0
  for (let i = 0; i < tools.length; i++) {
    const t = tools[i]
    if (!isPlainObject(t)) {
      dropped++
      continue
    }
    const holder = isPlainObject(t.function) ? t.function : t
    let name = holder.name
    if (typeof name !== "string" || name === "") {
      // The upstream refuses a nameless tool with a named error
      // (invalid_tool_name), so this one is not silently worth keeping: a tool
      // with no name cannot be called by anything.
      dropped++
      continue
    }
    if (o.uniqueToolNames !== false) {
      if (hasOwn(seen, name)) {
        // A second tool of one name is refused, but the tool itself is not the
        // problem — the name is. Keep it under a free name instead of throwing
        // a tool away: a caller that registered two servers both exposing
        // `run` loses one whole server's capability otherwise, with no notice.
        // Measured 2026-12-11: the same two tools as `a` and `a_2` answer 200.
        const free = freeName(name, seen)
        if (free) {
          const next = isPlainObject(t.function) ? { ...t, function: { ...t.function, name: free } } : { ...t, name: free }
          seen[free] = 1
          out.push(next)
          changed = true
          renamed++
          continue
        }
        dropped++
        continue
      }
      seen[name] = 1
    }
    if (isPlainObject(t.function)) {
      const before = t.function.parameters
      const after = objectTopLevel(before, o)
      if (after !== before) {
        t.function.parameters = after
        changed = true
      }
    } else {
      const key = t.input_schema !== undefined ? "input_schema" : "parameters"
      const before = t[key]
      const after = objectTopLevel(before, o)
      if (after !== before) {
        t[key] = after
        changed = true
      }
    }
    out.push(t)
  }
  if (dropped > 0) changed = true
  if (out.length === 0) return { tools: undefined, changed: tools.length > 0, dropped: dropped, renamed: renamed }
  if (out.length !== tools.length) changed = true
  return { tools: changed ? out : tools, changed: changed, dropped: dropped, renamed: renamed }
}

/**
 * A name free among `seen`, close enough to the one that collided that a model
 * can still tell the two apart: `run`, then `run_2`, `run_3`, …
 *
 * `null` when nothing is free within 99 tries — that many tools of one name is
 * a caller bug, not something to paper over with a strange name.
 */
function freeName(name, seen) {
  for (let n = 2; n <= 99; n++) {
    const candidate = name + "_" + n
    // the upstream's own tool-name rule (48 chars, no odd characters at the edges)
    if (candidate.length > 48) return null
    if (!hasOwn(seen, candidate)) return candidate
  }
  return null
}

/**
 * An image part's URL, in either API's spelling: the chat shape
 * (`{type:"image_url", image_url:{url}}`), the Responses shape
 * (`{type:"input_image", image_url:"…"}`), or a bare `url`. `null` means the
 * part is not an image; an empty string means it is one without a usable URL.
 */
export function imageUrlOf(part) {
  if (!isPlainObject(part)) return null
  const t = part.type
  if (t !== "image_url" && t !== "input_image" && t !== "image") return null
  const iu = part.image_url
  if (typeof iu === "string") return iu
  if (isPlainObject(iu) && typeof iu.url === "string") return iu.url
  if (typeof part.url === "string") return part.url
  return ""
}

export function hostOf(url) {
  const m = /^https?:\/\/([^\/?#]+)/i.exec(url || "")
  return m ? m[1] : ""
}

/**
 * A text part to put in place of an image the upstream will not take, or `null`
 * to keep the part as it is.
 *
 * The upstream takes an image only as a `data:` URI. Every other form it
 * refuses, and refuses the whole turn with it, naming nothing — so a turn
 * carrying a remote screenshot fails with the same bodyless 400 as a malformed
 * tool. A line of text says what was dropped and lets the rest of the turn run.
 */
export function remoteImageAsText(part) {
  const url = imageUrlOf(part)
  if (url === null) return null
  if (/^data:/i.test(url)) return null // the one form it does take
  const host = hostOf(url)
  const what = host ? "a remote URL (" + host + ")" : "a part with no usable URL"
  const where = url ? " URL: " + (url.length > 160 ? url.slice(0, 160) + "…" : url) : ""
  return {
    type: part.type === "input_image" ? "input_text" : "text",
    text:
      "[image omitted: this upstream takes an image only as a data: URI; this one was " +
      what +
      "." +
      where +
      " Fetch it again and send it as a data: URI to let the model see it.]",
  }
}

/**
 * A chat-completions image part whose `image_url` is a bare string, as an object.
 *
 * The upstream wants `{"type":"image_url","image_url":{"url":"…"}}` and answers
 * a bare string with the bodyless 400 — even when the string is a valid `data:`
 * URI. (`{"type":"input_image","image_url":"…"}` is the Responses spelling, where
 * the string is right, so its type is left alone here.) Measured 2026-12-11.
 */
export function imageUrlAsObject(part) {
  if (!isPlainObject(part) || part.type !== "image_url") return null
  const iu = part.image_url
  if (typeof iu !== "string") return null
  const out = {}
  for (const k in part) {
    if (hasOwn(part, k)) out[k] = part[k]
  }
  out.image_url = { url: iu }
  return out
}

/**
 * Any image part as the one shape the upstream takes, whatever spelling it
 * arrived in: `image_url` with a bare string, an `image_url` object, the
 * Responses `input_image`, or a bare `image`. Returns the same reference when
 * the part already qualifies, so an untouched body stays byte-identical and the
 * upstream's prefix cache still hits.
 *
 * Measured 2026-12-11 against amr-link: `{"type":"image_url","image_url":"data:…"}`
 * is a 400 while the object form of the same URI is a 200 — the shape decides,
 * not the picture.
 */
export function canonicalImagePart(part, opts) {
  const o = opts || DEFAULTS
  if (o.canonicalImageParts === false) return part
  if (!isPlainObject(part)) return part
  const t = part.type
  if (t !== "image_url" && t !== "image" && t !== "input_image") return part
  const url = imageUrlOf(part)
  if (url === null || url === "") return part
  if (t === "image_url" && isPlainObject(part.image_url) && typeof part.image_url.url === "string") return part
  const iu = isPlainObject(part.image_url) ? part.image_url : null
  const out = {}
  for (const k in part) {
    if (!hasOwn(part, k) || k === "image_url" || k === "url" || k === "type") continue
    out[k] = part[k]
  }
  out.type = "image_url"
  out.image_url = iu && typeof iu.detail === "string" ? { url: url, detail: iu.detail } : { url: url }
  return out
}


/** `{"type":"json_object"}` as the equivalent `json_schema`, which amr-link takes. */
export function jsonObjectToJsonSchema(rf) {
  if (!isPlainObject(rf) || rf.type !== "json_object") return null
  return {
    type: "json_schema",
    json_schema: { name: "json_object", schema: { type: "object", additionalProperties: true }, strict: false },
  }
}

/**
 * A message's content with at least one piece of text. Returns `null` when it
 * already has one, so the caller can tell a real change from a rewrite.
 */
export function fillEmptyContent(content) {
  if (typeof content === "string") return content === "" ? " " : null
  if (!Array.isArray(content)) return null
  for (let i = 0; i < content.length; i++) {
    const part = content[i]
    if (isPlainObject(part) && part.type === "text" && typeof part.text === "string" && part.text !== "") return null
  }
  if (content.length === 0) return " "
  const out = []
  for (let i = 0; i < content.length; i++) out.push(content[i])
  out.push({ type: "text", text: " " })
  return out
}

/**
 * The hook. `body` is the request the provider would be sent; `ctx.provider`
 * carries its `id`, `name`, `account` and `model`. Returns the repaired body,
 * or `undefined` to send it as it came.
 */
export function onProvider(body, ctx) {
  try {
    if (!isPlainObject(body)) return undefined
    const opts = optionsOf(ctx)
    const provider = ctx && ctx.provider
    if (!targets(opts, provider && provider.id)) return undefined

    let changed = false

    if (Array.isArray(body.tools)) {
      const r = repairTools(body.tools, opts)
      if (r.tools === undefined) {
        // Every tool was refused. An empty list is what the upstream takes here
        // (measured: `"tools":[]` answers 200) and it says "there are no tools"
        // rather than "this key is absent" — so the caller's intent survives.
        body.tools = []
        changed = true
      } else if (r.changed) {
        body.tools = r.tools
        changed = true
      }
    }

    if (opts.jsonObjectToJsonSchema !== false) {
      const schema = jsonObjectToJsonSchema(body.response_format)
      if (schema) {
        body.response_format = schema
        changed = true
      }
    }

    {
      // One shape for every image part, then the picture is kept: a remote one is
      // fetched and inlined, and only what still cannot be sent becomes text.
      let canonical = 0
      let inlined = 0
      let dropped = 0
      const shapes = {}
      const lists = [
        { list: body.messages, chat: true },
        { list: body.input, chat: false },
      ]
      for (let j = 0; j < lists.length; j++) {
        const list = lists[j].list
        if (!Array.isArray(list)) continue
        for (let i = 0; i < list.length; i++) {
          const m = list[i]
          if (!isPlainObject(m) || !Array.isArray(m.content)) continue
          for (let k = 0; k < m.content.length; k++) {
            let part = m.content[k]
            if (!isPlainObject(part)) continue
            const kind = String(part.type || "-")
            shapes[kind] = (shapes[kind] || 0) + 1

            if (lists[j].chat) {
              const shaped = canonicalImagePart(part, opts)
              if (shaped !== part) {
                m.content[k] = shaped
                part = shaped
                canonical++
                changed = true
              }
            } else {
              // The Responses list keeps its own type; only the string spelling is fixed.
              const shaped = imageUrlAsObject(part)
              if (shaped) {
                m.content[k] = shaped
                part = shaped
                canonical++
                changed = true
              }
            }

            const url = imageUrlOf(part)
            if (typeof url !== "string" || !/^https?:\/\//i.test(url)) continue

            // The middleware host has no `fetch` (measured 2026-12-11: fetch and
            // AbortController are both undefined), so a remote image cannot be
            // pulled in here. It becomes a line of text that names the URL, so the
            // caller can fetch it and send the bytes as a `data:` URI instead.
            if (opts.remoteImageAsText === false) continue
            const rep = remoteImageAsText(part)
            if (rep) {
              m.content[k] = rep
              dropped++
              changed = true
              if (typeof console !== "undefined" && console.log) {
                console.log("opendesign-shape: remote image replaced with text (its URL is in the note)")
              }
            }
          }
        }
      }
      if (typeof console !== "undefined" && console.log) {
        if (canonical > 0) {
          console.log("opendesign-shape: " + canonical + " image part(s) rewritten to {\"type\":\"image_url\",\"image_url\":{\"url\":…}}")
        }
        if (opts.logShapes) {
          console.log("opendesign-shape: image parts in — " + JSON.stringify(shapes))
        }
      }
    }

    if (opts.fillEmptyContent !== false) {
      const lists = [body.messages, body.input]
      for (let j = 0; j < lists.length; j++) {
        const list = lists[j]
        if (!Array.isArray(list)) continue
        for (let i = 0; i < list.length; i++) {
          const m = list[i]
          if (!isPlainObject(m)) continue
          // A tool's answer may be empty: only what a model reads must hold text.
          if (m.role === "tool" || m.role === "function") continue
          const filled = fillEmptyContent(m.content)
          if (filled !== null) {
            m.content = filled
            changed = true
          }
        }
      }
    }

    return changed ? body : undefined
  } catch (e) {
    // A body this cannot read goes exactly as it came: the repair must never be
    // the reason a turn fails.
    return undefined
  }
}

/** The same hook taken before routing, for callers that reach it that way. */
export function onRequest(body, ctx) {
  return onProvider(body, ctx)
}

export default { onProvider, onRequest }

// The version is not repeated here: a copy of it drifted from package.json once
// (the log still said 0.1.4 after the package moved to 0.1.5), and a line that
// lies about which build is loaded is worse than a line that says less. What the
// host cannot be asked, this says instead: which globals this build actually got.
if (typeof console !== "undefined" && console.log) {
  console.log(
    "opendesign-shape: loaded — fetch=" +
      typeof fetch +
      " btoa=" +
      typeof btoa +
      " AbortController=" +
      typeof AbortController,
  )
}
