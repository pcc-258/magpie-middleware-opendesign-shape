import assert from "node:assert/strict"
import test from "node:test"

import {
  fillEmptyContent,
  jsonObjectToJsonSchema,
  lowerTypeWords,
  objectTopLevel,
  onProvider,
  optionsOf,
  imageUrlAsObject,
  imageUrlOf,
  remoteImageAsText,
  repairTools,
  targets,
} from "../opendesign-shape.middleware.js"

const CTX = { provider: { id: "opendesign", name: "Open Design", model: "deepseek-v4.1-flash-eco" } }

const tool = (name, parameters) => ({ type: "function", function: { name, description: "d", parameters } })
const OK = { type: "object", properties: {} }

test("a body the upstream already takes is passed through untouched", () => {
  const body = {
    model: "deepseek-v4.1-flash-eco",
    messages: [{ role: "user", content: "hi" }],
    tools: [tool("a", { type: "object", properties: { x: { type: "string" } } })],
  }
  // undefined means "send it as it came": the same bytes, so the prefix cache hits.
  assert.equal(onProvider(body, CTX), undefined)
})

test("a provider this middleware does not name is left alone", () => {
  const body = { tools: [tool("a", { type: "OBJECT", properties: {} })] }
  assert.equal(onProvider(body, { provider: { id: "cm-ais" } }), undefined)
  assert.equal(targets({ providers: ["opendesign"] }, "cm-ais"), false)
  assert.equal(targets({ providers: [] }, "anything"), true)
})

test("an upper-case type word is lower-cased, at any depth", () => {
  const out = lowerTypeWords({ type: "OBJECT", properties: { a: { type: "STRING" }, b: { type: "ARRAY", items: { type: "INTEGER" } } } })
  assert.equal(out.type, "object")
  assert.equal(out.properties.a.type, "string")
  assert.equal(out.properties.b.type, "array")
  assert.equal(out.properties.b.items.type, "integer")
})

test("a lower-case type list stays the same reference", () => {
  const schema = { type: "object", properties: { a: { type: ["string", "null"] } } }
  assert.equal(lowerTypeWords(schema), schema)
})

test("a tool with no parameters gets an object schema", () => {
  assert.deepEqual(objectTopLevel(undefined), { type: "object", properties: {} })
  assert.deepEqual(objectTopLevel(null), { type: "object", properties: {} })
})

test("a top level that is not an object is made one, keeping its properties", () => {
  assert.deepEqual(objectTopLevel({ type: "string" }), { type: "object", properties: {} })
  assert.deepEqual(objectTopLevel({ type: "OBJECT", properties: { a: { type: "string" } } }), {
    type: "object",
    properties: { a: { type: "string" } },
  })
  // properties with no type at all
  assert.deepEqual(objectTopLevel({ properties: { a: { type: "string" } } }), {
    type: "object",
    properties: { a: { type: "string" } },
  })
})

test("an already valid schema keeps its reference", () => {
  const schema = { type: "object", properties: {} }
  assert.equal(objectTopLevel(schema), schema)
})

test("two tools sharing a name are both kept, the second under a free name", () => {
  const r = repairTools([tool("p", OK), tool("p", OK)], optionsOf(CTX))
  // A tool is never thrown away over its name: dropping one loses a whole
  // server's capability with no notice, and the upstream takes the pair fine
  // once the names differ (measured 2026-12-11: p + p is a 400, p + p_2 is a 200).
  assert.equal(r.tools.length, 2, "both tools survive")
  assert.equal(r.tools[0].function.name, "p")
  assert.equal(r.tools[1].function.name, "p_2")
  assert.equal(r.changed, true)
  assert.equal(r.renamed, 1)
  assert.equal(r.dropped, 0, "nothing was dropped")
})

test("three tools of one name get p, p_2 and p_3", () => {
  const r = repairTools([tool("p", OK), tool("p", OK), tool("p", OK)], optionsOf(CTX))
  assert.deepEqual(r.tools.map((t) => t.function.name), ["p", "p_2", "p_3"])
  assert.equal(r.dropped, 0)
})

test("the renamed tool keeps everything else about it", () => {
  const original = { type: "function", function: { name: "p", description: "runs things", parameters: { type: "object", properties: { x: { type: "string" } } } } }
  const r = repairTools([tool("p", OK), original], optionsOf(CTX))
  const kept = r.tools[1]
  assert.equal(kept.function.name, "p_2")
  assert.equal(kept.function.description, "runs things", "the description survives")
  assert.deepEqual(kept.function.parameters, original.function.parameters, "the schema survives")
})

test("a tool with no name is dropped, since nothing could call it", () => {
  const r = repairTools([tool("", OK), { type: "function", function: { description: "x" } }, tool("ok", OK)], optionsOf(CTX))
  assert.equal(r.tools.length, 1)
  assert.equal(r.tools[0].function.name, "ok")
  // and the drop is reported, so a caller can see it happened
  assert.equal(r.dropped, 2)
})

test("when every tool is refused, the body carries an empty list, not a missing key", () => {
  // An empty list answers 200 (measured 2026-12-11) and says "there are no
  // tools"; a deleted key says "the caller sent none", which is a different
  // statement about a request that did carry them.
  const body = { model: "m", messages: [{ role: "user", content: "hi" }], tools: [tool("", OK)] }
  const fixed = onProvider(body, CTX)
  assert.ok(fixed, "repaired")
  assert.ok(Array.isArray(fixed.tools), "tools is still a list")
  assert.equal(fixed.tools.length, 0)
})

test("a body with no tools at all is left alone", () => {
  const body = { model: "m", messages: [{ role: "user", content: "hi" }] }
  assert.equal(onProvider(body, CTX), undefined)
})

test("tools that all have the right shape keep their reference", () => {
  const tools = [tool("a", { type: "object", properties: {} }), tool("b", { type: "object", properties: {} })]
  assert.equal(repairTools(tools, optionsOf(CTX)).tools, tools)
})

test("the messages layout is repaired too", () => {
  const r = repairTools([{ name: "a", description: "d", input_schema: { type: "STRING" } }], optionsOf(CTX))
  assert.deepEqual(r.tools[0].input_schema, { type: "object", properties: {} })
})

test("json_object becomes the equivalent json_schema", () => {
  assert.deepEqual(jsonObjectToJsonSchema({ type: "json_object" }), {
    type: "json_schema",
    json_schema: { name: "json_object", schema: { type: "object", additionalProperties: true }, strict: false },
  })
  assert.equal(jsonObjectToJsonSchema({ type: "json_schema" }), null)
  assert.equal(jsonObjectToJsonSchema(undefined), null)
})

test("an empty content list gets a space", () => {
  assert.equal(fillEmptyContent([]), " ")
  assert.equal(fillEmptyContent(""), " ")
  assert.deepEqual(fillEmptyContent([{ type: "text", text: "" }]), [{ type: "text", text: "" }, { type: "text", text: " " }])
})

test("content that already holds text is left as it is", () => {
  assert.equal(fillEmptyContent("hi"), null)
  assert.equal(fillEmptyContent([{ type: "text", text: "hi" }]), null)
  assert.equal(fillEmptyContent([{ type: "image", source: {} }, { type: "text", text: "hi" }]), null)
})

test("the shapes a real agent sends are repaired end to end", () => {
  const body = {
    model: "deepseek-v4.1-flash-eco",
    max_tokens: 64,
    response_format: { type: "json_object" },
    messages: [{ role: "user", content: [] }, { role: "user", content: "hi" }],
    tools: [
      tool("a", { type: "OBJECT", properties: { x: { type: "string" } } }),
      tool("a", { type: "object", properties: {} }), // duplicate name
      tool("b", { type: "string" }), // top level not an object
      { type: "function", function: { name: "c", description: "no parameters" } },
      { type: "function", function: { description: "no name" } },
    ],
  }
  const fixed = onProvider(body, CTX)
  assert.ok(fixed, "the body was repaired")
  assert.equal(fixed.response_format.type, "json_schema")
  assert.equal(fixed.messages[0].content, " ")
  assert.equal(fixed.messages[1].content, "hi")
  assert.deepEqual(
    fixed.tools.map((t) => t.function.name),
    // the duplicate `a` is kept as `a_2`, not thrown away; only the nameless one goes
    ["a", "a_2", "b", "c"],
  )
  assert.equal(fixed.tools.length, 4, "no tool was lost to the duplicate name")
  for (const t of fixed.tools) {
    assert.equal(t.function.parameters.type, "object")
    assert.equal(typeof t.function.parameters.properties, "object")
  }
  assert.equal(fixed.tools[0].function.parameters.properties.x.type, "string")
})

test("a tool answer may stay empty", () => {
  const body = { messages: [{ role: "tool", content: "" }] }
  assert.equal(onProvider(body, CTX), undefined)
})

test("a second pass changes nothing more", () => {
  const body = { tools: [tool("a", { type: "OBJECT", properties: {} })], response_format: { type: "json_object" } }
  const once = onProvider(body, CTX)
  assert.ok(once)
  assert.equal(onProvider(once, CTX), undefined, "already repaired: nothing left to do")
})

test("each switch turns its repair off", () => {
  const body = { tools: [tool("a", { type: "OBJECT", properties: {} })], response_format: { type: "json_object" } }
  const out = onProvider(body, { ...CTX, options: { lowerTypeWords: false, objectTopLevel: false, jsonObjectToJsonSchema: false } })
  // with every repair that would touch this body off, nothing changed
  assert.equal(out, undefined)
})

test("options take a comma-separated provider list", () => {
  const opts = optionsOf({ provider: { id: "x" }, options: { providers: " a , b ," } })
  assert.deepEqual(opts.providers, ["a", "b"])
  assert.equal(targets(opts, "b"), true)
})

test("a body that cannot be read is sent as it came", () => {
  assert.equal(onProvider(null, CTX), undefined)
  assert.equal(onProvider("not an object", CTX), undefined)
  assert.equal(onProvider([], CTX), undefined)
})

test("an image part's URL is read in either API's spelling", () => {
  assert.equal(imageUrlOf({ type: "image_url", image_url: { url: "https://x/a.png" } }), "https://x/a.png")
  assert.equal(imageUrlOf({ type: "input_image", image_url: "data:image/png;base64,AA" }), "data:image/png;base64,AA")
  assert.equal(imageUrlOf({ type: "image_url", url: "https://x/a.png" }), "https://x/a.png")
  assert.equal(imageUrlOf({ type: "image_url", image_url: "https://x/a.png" }), "https://x/a.png")
  assert.equal(imageUrlOf({ type: "text", text: "hi" }), null)
  assert.equal(imageUrlOf({ type: "image_url" }), "")
})

test("a data: URI image is kept, since that is the form the upstream takes", () => {
  assert.equal(remoteImageAsText({ type: "input_image", image_url: "data:image/png;base64,AA" }), null)
  assert.equal(remoteImageAsText({ type: "image_url", image_url: { url: "data:image/png;base64,AA" } }), null)
})

test("an image the upstream cannot take becomes a line of text", () => {
  const out = remoteImageAsText({ type: "image_url", image_url: { url: "https://example.com/a.png" } })
  assert.equal(out.type, "text")
  assert.match(out.text, /omitted/)
  assert.match(out.text, /example\.com/)
  // the Responses spelling keeps its own text part type
  const r = remoteImageAsText({ type: "input_image", image_url: "https://example.com/a.png" })
  assert.equal(r.type, "input_text")
  // a part with no URL at all is also refused upstream
  assert.ok(remoteImageAsText({ type: "image_url" }))
})

test("a turn carrying a remote screenshot is repaired instead of failing whole", () => {
  const body = {
    model: "deepseek-v4.1-flash-eco",
    input: [
      {
        role: "user",
        content: [
          { type: "input_text", text: "look at this" },
          { type: "input_image", image_url: "https://chatgpt.com/shot.png" },
        ],
      },
    ],
  }
  const fixed = onProvider(body, CTX)
  assert.ok(fixed, "repaired")
  const content = fixed.input[0].content
  assert.equal(content[0].text, "look at this")
  assert.equal(content[1].type, "input_text", "the image became text")
  assert.match(content[1].text, /omitted/)
})

test("remoteImageAsText can be turned off", () => {
  const body = { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://x/a.png" } }] }] }
  // turn the content repair off too: an image-only content would otherwise get a space
  assert.equal(onProvider(body, { ...CTX, options: { remoteImageAsText: false, fillEmptyContent: false } }), undefined)
})

test("a chat image_url given as a bare string becomes an object", () => {
  const out = imageUrlAsObject({ type: "image_url", image_url: "data:image/png;base64,AA" })
  assert.deepEqual(out.image_url, { url: "data:image/png;base64,AA" })
  // already the right shape, and the Responses spelling, are left alone
  assert.equal(imageUrlAsObject({ type: "image_url", image_url: { url: "data:x" } }), null)
  assert.equal(imageUrlAsObject({ type: "input_image", image_url: "data:x" }), null)
  assert.equal(imageUrlAsObject({ type: "text", text: "hi" }), null)
})

test("a data: URI in the string spelling survives the repair intact", () => {
  const png = "data:image/png;base64,iVBORw0KGgo="
  const body = { messages: [{ role: "user", content: [{ type: "image_url", image_url: png }] }] }
  const fixed = onProvider(body, CTX)
  assert.ok(fixed, "repaired")
  assert.deepEqual(fixed.messages[0].content[0].image_url, { url: png })
  assert.equal(fixed.messages[0].content[0].type, "image_url", "still an image, not dropped")
})

test("a remote image in the string spelling becomes text, not an object", () => {
  const body = { messages: [{ role: "user", content: [{ type: "image_url", image_url: "https://x/a.png" }] }] }
  const fixed = onProvider(body, CTX)
  assert.ok(fixed)
  assert.equal(fixed.messages[0].content[0].type, "text")
  assert.match(fixed.messages[0].content[0].text, /omitted/)
})

// --- 0.1.4: every image spelling lands on the one shape the upstream takes ---

const { canonicalImagePart } = await import("../opendesign-shape.middleware.js")

test("every image spelling becomes the one shape, and the picture is kept", () => {
  const png = "data:image/png;base64,iVBORw0KGgo="
  const forms = [
    { type: "image_url", image_url: png },
    { type: "image_url", image_url: { url: png } },
    { type: "input_image", image_url: png },
    { type: "input_image", image_url: { url: png } },
    { type: "image", image_url: png },
    { type: "image", url: png },
  ]
  for (const part of forms) {
    const out = canonicalImagePart(part)
    assert.equal(out.type, "image_url", "type is canonicalised")
    assert.deepEqual(out.image_url, { url: png }, "the same data: URI survives")
  }
})

test("an image part that already qualifies is left as the same object", () => {
  const part = { type: "image_url", image_url: { url: "data:image/png;base64,AA" }, detail: "low" }
  assert.equal(canonicalImagePart(part), part, "no rewrite, so the prefix cache still hits")
})

test("a non-image part is left alone", () => {
  const part = { type: "text", text: "hi" }
  assert.equal(canonicalImagePart(part), part)
})

test("detail survives the canonical shaping", () => {
  const out = canonicalImagePart({ type: "image_url", image_url: { url: "data:x", detail: "high" } })
  assert.equal(out.image_url.detail, "high")
})

test("a chat body carrying an input_image is repaired end to end", () => {
  const png = "data:image/png;base64,iVBORw0KGgo="
  const body = { messages: [{ role: "user", content: [{ type: "input_image", image_url: png }] }] }
  const fixed = onProvider(body, CTX)
  assert.ok(fixed, "repaired")
  assert.equal(fixed.messages[0].content[0].type, "image_url")
  assert.deepEqual(fixed.messages[0].content[0].image_url, { url: png })
})
