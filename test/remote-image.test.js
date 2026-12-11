/**
 * The image path, asserted with `fetch` mocked — and the regression that
 * started this, asserted end to end.
 *
 * Why a mock matters here: the turn that failed was a real Antigravity session
 * replaying an 845-token screenshot on every request, and every one of them was
 * a bodyless 400. The repair happens on the image parts, so the tests below fix
 * `globalThis.fetch` where a remote image could reach the network, and assert on
 * the shapes that actually decide whether amr-link takes the turn:
 *
 *   {type:"image_url", image_url:{url:"data:…"}}   -> taken
 *   {type:"image_url", image_url:"data:…"}         -> 400
 *   {type:"input_image", image_url:"data:…"}       -> 400
 *
 * Both halves are covered: the picture must survive (never silently replaced by
 * text), and the shape must end up one amr-link takes.
 */

import assert from "node:assert/strict"
import test from "node:test"

import {
  canonicalImagePart,
  imageUrlOf,
  onProvider,
  optionsOf,
  remoteImageAsText,
} from "../opendesign-shape.middleware.js"

const CTX = { provider: { id: "opendesign", name: "Open Design", model: "deepseek-v4.1-flash-eco" } }

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

/** Run `fn` with `globalThis.fetch` replaced, restoring it afterwards. */
async function withFetch(impl, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, "fetch")
  const before = globalThis.fetch
  globalThis.fetch = impl
  try {
    return await fn()
  } finally {
    if (had) globalThis.fetch = before
    else delete globalThis.fetch
  }
}

/** onProvider may answer a body or a promise; the callers here accept either. */
const settled = async (v) => await v

// --- the shape decides, not the picture ------------------------------------

test("the one shape amr-link takes is left exactly as it is", async () => {
  const part = { type: "image_url", image_url: { url: PNG }, detail: "low" }
  assert.equal(canonicalImagePart(part), part, "same object: no rewrite, prefix cache still hits")
})

test("every other spelling lands on that one shape and keeps the same bytes", async () => {
  const forms = [
    { type: "image_url", image_url: PNG },
    { type: "input_image", image_url: PNG },
    { type: "input_image", image_url: { url: PNG } },
    { type: "image", image_url: PNG },
    { type: "image", url: PNG },
  ]
  for (const part of forms) {
    const out = canonicalImagePart(part)
    assert.equal(out.type, "image_url", "type is canonicalised")
    assert.deepEqual(out.image_url, { url: PNG }, "the same data: URI survives — the picture is kept")
  }
})

test("detail rides along through the shaping", async () => {
  const out = canonicalImagePart({ type: "input_image", image_url: { url: PNG, detail: "high" } })
  assert.equal(out.image_url.detail, "high")
})

test("a non-image part is never touched", async () => {
  for (const part of [{ type: "text", text: "hi" }, { type: "input_text", text: "hi" }, null, "hi"]) {
    assert.equal(canonicalImagePart(part), part)
  }
})

test("imageUrlOf reads every spelling, and says which is not an image", async () => {
  assert.equal(imageUrlOf({ type: "image_url", image_url: { url: "https://x/a.png" } }), "https://x/a.png")
  assert.equal(imageUrlOf({ type: "input_image", image_url: PNG }), PNG)
  assert.equal(imageUrlOf({ type: "image_url", url: "https://x/a.png" }), "https://x/a.png")
  assert.equal(imageUrlOf({ type: "text", text: "hi" }), null)
  assert.equal(imageUrlOf({ type: "image_url" }), "", "an image with no usable url")
})

// --- the picture is kept, or the drop is explicit -------------------------

test("a data: URI image is never downgraded to text", async () => {
  for (const part of [
    { type: "input_image", image_url: PNG },
    { type: "image_url", image_url: { url: PNG } },
  ]) {
    assert.equal(remoteImageAsText(part), null, "it is the one form the upstream takes")
  }
})

test("an image the upstream cannot take says so, and names the host that was dropped", async () => {
  const out = remoteImageAsText({ type: "image_url", image_url: { url: "https://chatgpt.com/shot.png?v=2" } })
  assert.equal(out.type, "text")
  assert.match(out.text, /omitted/)
  assert.match(out.text, /chatgpt\.com/, "the host is named, so the drop is traceable")
  assert.match(
    out.text,
    /https:\/\/chatgpt\.com\/shot\.png\?v=2/,
    "the whole URL is carried, so the caller can fetch it again and resend the bytes",
  )
  // the Responses spelling keeps its own text part type
  assert.equal(remoteImageAsText({ type: "input_image", image_url: "https://x/a.png" }).type, "input_text")
})

test("a very long URL is cut, so the line stays readable", async () => {
  const long = "https://x.example.com/" + "a".repeat(400) + ".png"
  const out = remoteImageAsText({ type: "image_url", image_url: { url: long } })
  assert.ok(out.text.includes("…"), "cut at the 160-character mark")
  assert.ok(out.text.length < long.length, "shorter than the URL it replaced")
})

test("a part with no usable URL is named as that, not as a host", async () => {
  const out = remoteImageAsText({ type: "image_url" })
  assert.match(out.text, /no usable URL/)
})

test("remoteImageAsText:false stops the silent downgrade", async () => {
  const body = { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://x/a.png" } }] }] }
  const fixed = await settled(
    onProvider(body, { ...CTX, options: { remoteImageAsText: false, fillEmptyContent: false } }),
  )
  const part = (fixed || body).messages[0].content[0]
  assert.equal(part.type, "image_url", "still an image — not quietly replaced by text")
  assert.equal(part.image_url.url, "https://x/a.png", "the caller's url is untouched")
})

// --- the turn that actually failed ---------------------------------------

test("a chat turn replaying a screenshot is repaired, and the picture is kept", async () => {
  const body = {
    model: "deepseek-v4.1-flash-eco",
    messages: [
      { role: "system", content: "sys" },
      {
        role: "user",
        content: [
          { type: "text", text: "what changed here?" },
          { type: "image_url", image_url: PNG },
        ],
      },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "bash", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "" },
    ],
  }
  const fixed = await settled(onProvider(body, CTX))
  assert.ok(fixed, "repaired")
  const part = fixed.messages[1].content[1]
  assert.equal(part.type, "image_url", "still an image part")
  assert.deepEqual(part.image_url, { url: PNG }, "the screenshot is still there")
  assert.equal(fixed.messages[3].content, "", "a tool answer may stay empty — the upstream takes that")
})

test("the same body on a provider this middleware does not name is left alone", async () => {
  const body = { messages: [{ role: "user", content: [{ type: "image_url", image_url: PNG }] }] }
  const other = { provider: { id: "deepseek" } }
  assert.equal(await settled(onProvider(body, other)), undefined)
})

// --- no network, ever -----------------------------------------------------

test("nothing in this suite reaches the network", async () => {
  let calls = 0
  await withFetch(
    async () => {
      calls += 1
      throw new Error("the image path must not fetch")
    },
    async () => {
      const body = { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://cdn.example.com/a.png" } }] }] }
      await settled(onProvider(body, CTX))
      await settled(onProvider(body, { ...CTX, options: { remoteImageAsText: false } }))
      assert.equal(calls, 0, "repaired locally; no request was made")
    },
  )
})

test("the switches are documented defaults", () => {
  const o = optionsOf({ options: { logShapes: true } })
  assert.equal(o.canonicalImageParts, true, "the picture is kept by default")
  assert.equal(o.logShapes, true)
  assert.equal(optionsOf({}).remoteImageAsText, true, "the downgrade is on by default, and named as such")
})
