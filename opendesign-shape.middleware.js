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

  // The upstream takes an image only as a `data:` URI. Everything else it
  // refuses, and refuses the whole turn with it. Replacing such a part with a
  // line of text keeps the rest of the turn running.
  remoteImageAsText: true,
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
  if (!Array.isArray(tools)) return { tools: tools, changed: false, dropped: 0 }
  const out = []
  const seen = {}
  let changed = false
  let dropped = 0
  for (let i = 0; i < tools.length; i++) {
    const t = tools[i]
    if (!isPlainObject(t)) {
      dropped++
      continue
    }
    const holder = isPlainObject(t.function) ? t.function : t
    const name = holder.name
    if (typeof name !== "string" || name === "") {
      dropped++
      continue
    }
    if (o.uniqueToolNames !== false) {
      if (hasOwn(seen, name)) {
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
  if (out.length === 0) return { tools: undefined, changed: tools.length > 0, dropped: dropped }
  if (out.length !== tools.length) changed = true
  return { tools: changed ? out : tools, changed: changed, dropped: dropped }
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
  return {
    type: part.type === "input_image" ? "input_text" : "text",
    text: "[image omitted: this upstream takes an image only as a data: URI; this one was " + what + "]",
  }
}

/**
 * A chat-completions image part whose `image_url` is a bare string, as an object.
 *
 * The upstream wants `{"type":"image_url","image_url":{"url":"…"}}` and answers
 * a bare string with the bodyless 400 — even when the string is a valid `data:`
 * URI. (`{"type":"input_image","image_url":"…"}` is the Responses spelling, where
 * the string is right, so its type is left alone.) Measured 2026-12-11.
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
        delete body.tools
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
      // The image_url shape is always repaired: it is a shape, not a downgrade.
      // Dropping an image the upstream cannot take is the switchable part.
      let dropped = 0
      const lists = [body.messages, body.input]
      for (let j = 0; j < lists.length; j++) {
        const list = lists[j]
        if (!Array.isArray(list)) continue
        for (let i = 0; i < list.length; i++) {
          const m = list[i]
          if (!isPlainObject(m) || !Array.isArray(m.content)) continue
          for (let k = 0; k < m.content.length; k++) {
            const shaped = imageUrlAsObject(m.content[k])
            if (shaped) {
              m.content[k] = shaped
              changed = true
            }
            if (opts.remoteImageAsText === false) continue
            const rep = remoteImageAsText(m.content[k])
            if (rep) {
              m.content[k] = rep
              dropped++
              changed = true
            }
          }
        }
      }
      if (dropped > 0 && typeof console !== "undefined" && console.log) {
        console.log(
          "opendesign-shape: " + dropped + " image part(s) replaced with text — this upstream takes a `data:` URI only",
        )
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
