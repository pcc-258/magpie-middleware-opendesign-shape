/**
 * What a `magpie.middleware` may change — measured through the gateway, not
 * inferred from the host's source.
 *
 * Why this file exists: the host bundle contains a key check
 * (`"context hook changed client tools, model or streaming"`) that reads as if a
 * hook may not touch `tools`. It belongs to the **provider plugin's**
 * `gateway.onRequest` path, not to `magpie.middleware`. Reading only the source
 * led to the wrong conclusion; the gateway's real answer was measured
 * 2026-12-11 against magpie 0.2.20 and is pinned here.
 *
 * The measurement that settles it, same body both sides:
 *
 *   POST amr-link directly     tools [{a},{a}]  -> 400 upstream_error
 *   POST through the gateway   tools [{a},{a}]  -> 200
 *
 * So the middleware's tool repair does reach the upstream. If a change ever
 * makes it not reach — a host upgrade that starts enforcing the key check on
 * this path — the gateway case below goes red, which is the signal to move the
 * tool repair into the provider plugin.
 */

import assert from "node:assert/strict"
import test from "node:test"

import { onProvider, optionsOf, repairTools } from "../opendesign-shape.middleware.js"

const CTX = { provider: { id: "opendesign", name: "Open Design", model: "deepseek-v4.1-flash-eco" } }

const tool = (name, description = "d") => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties: {} } },
})

test("a duplicate tool name is repaired in the body the hook returns", () => {
  const body = {
    model: "deepseek-v4.1-flash-eco",
    messages: [{ role: "user", content: "hi" }],
    tools: [tool("a", "first"), tool("a", "second")],
  }
  const fixed = onProvider(body, CTX)
  assert.ok(fixed, "the body was repaired")
  assert.deepEqual(
    fixed.tools.map((t) => t.function.name),
    ["a", "a_2"],
    "the second keeps its place under a free name",
  )
  assert.equal(fixed.tools[1].function.description, "second", "and it is unmistakably the other tool")
})

/**
 * These talk to the gateway on localhost. They skip when nothing is listening,
 * so a checkout without magpie running still tests green.
 */
const GATEWAY = "http://127.0.0.1:3425/v1/chat/completions"
const MODEL = "opendesign/deepseek-v4.1-flash-eco"

async function gatewaySays(body) {
  try {
    const res = await fetch(GATEWAY, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    })
    return res.status
  } catch {
    return null // nothing listening
  }
}

test("through the gateway, a duplicate tool name is repaired rather than refused", async (t) => {
  if (typeof fetch !== "function") return t.skip("no fetch in this runtime")
  const body = {
    model: MODEL,
    max_tokens: 12,
    messages: [{ role: "user", content: "hi" }],
    tools: [tool("a", "first"), tool("a", "second")],
  }
  const status = await gatewaySays(body)
  if (status === null) return t.skip("no magpie gateway on 127.0.0.1:3425")
  // Direct to amr-link this same body is a 400 (upstream_error). A 200 here means
  // the middleware's rewrite reached the upstream.
  assert.equal(status, 200, "the tool repair took effect on the gateway path")
})

test("through the gateway, every image spelling that used to 400 now answers", async (t) => {
  if (typeof fetch !== "function") return t.skip("no fetch in this runtime")
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
  const spellings = [
    { type: "image_url", image_url: PNG },
    { type: "input_image", image_url: PNG },
    { type: "image", url: PNG },
  ]
  for (const part of spellings) {
    const status = await gatewaySays({
      model: MODEL,
      max_tokens: 12,
      messages: [{ role: "user", content: [{ type: "text", text: "x" }, part] }],
    })
    if (status === null) return t.skip("no magpie gateway on 127.0.0.1:3425")
    assert.equal(status, 200, `the ${part.type} spelling was accepted`)
  }
})

test("repairTools reports what it renamed and what it dropped, separately", () => {
  const r = repairTools([tool("a"), tool("a"), { type: "function", function: { description: "no name" } }], optionsOf(CTX))
  assert.equal(r.renamed, 1, "one name freed")
  assert.equal(r.dropped, 1, "one tool that nothing could call")
  assert.deepEqual(r.tools.map((t) => t.function.name), ["a", "a_2"])
})
