import assert from "node:assert/strict"
import test from "node:test"

import {
  fillEmptyContent,
  jsonObjectToJsonSchema,
  lowerTypeWords,
  objectTopLevel,
  onProvider,
  optionsOf,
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

test("two tools sharing a name keep the first only", () => {
  const r = repairTools([tool("p", OK), tool("p", OK)], optionsOf(CTX))
  assert.equal(r.tools.length, 1)
  assert.equal(r.tools[0].function.name, "p")
  assert.equal(r.changed, true)
})

test("a tool with no name is dropped", () => {
  const r = repairTools([tool("", OK), { type: "function", function: { description: "x" } }, tool("ok", OK)], optionsOf(CTX))
  assert.equal(r.tools.length, 1)
  assert.equal(r.tools[0].function.name, "ok")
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
    ["a", "b", "c"],
  )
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
