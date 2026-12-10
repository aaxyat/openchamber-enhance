/**
 * End-to-end smoke for plugin/index.js against a fake plugin ctx.
 *
 * Sets OPENCHAMBER_ENHANCE_DIR to a temp folder, loads the plugin, then
 * drives it exactly like the panel does: write a request file, wait for
 * the response file. Asserts the temp-session path in all cases:
 * create (with read-only permissions) -> generate -> remove; the model
 * comes from the request when given, else ctx.model.default(); a stray
 * sessionId in the request is ignored (never the open-session path).
 */
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const dir = mkdtempSync(join(tmpdir(), "enhance-smoke-"))
process.env.OPENCHAMBER_ENHANCE_DIR = dir
const REQUEST = join(dir, "openchamber-enhance-request.json")
const RESPONSE = join(dir, "openchamber-enhance-response.json")

const calls = []
let generateImpl = async () => ({ text: "enhanced text" })
let createDelayMs = 0
let waitDelayMs = 0
let eventsToYield = []

const ended = (sessionID, messageID, text) => ({
  type: "session.text.ended",
  data: { sessionID, messageID, partID: "p1", text },
})

const ctx = {
  session: {
    create: async (input) => {
      calls.push(["create", input])
      if (createDelayMs > 0) await sleep(createDelayMs)
      return { id: "ses_temp_1" }
    },
    generate: async (input) => {
      calls.push(["generate", input])
      return generateImpl(input)
    },
    wait: async (input) => {
      calls.push(["wait", input])
      if (waitDelayMs > 0) await sleep(waitDelayMs)
      return {}
    },
    remove: async (input) => {
      calls.push(["remove", input])
      return {}
    },
  },
  model: {
    default: async () => {
      calls.push(["model.default"])
      return { providerID: "opencode-go", id: "deepseek-v4.1-flash" }
    },
  },
  event: {
    subscribe: ({ signal } = {}) =>
      (async function* () {
        for (const ev of eventsToYield) {
          if (signal?.aborted) return
          await sleep(30)
          if (signal?.aborted) return
          yield ev
        }
      })(),
  },
}

const { default: plugin } = await import("../plugin/index.js")
const cleanup = await plugin.setup(ctx)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const seenStages = []

async function send(request) {
  seenStages.length = 0
  writeFileSync(REQUEST, JSON.stringify(request))
  const started = Date.now()
  while (Date.now() - started < 5000) {
    if (existsSync(RESPONSE)) {
      try {
        const response = JSON.parse(readFileSync(RESPONSE, "utf8"))
        if (response.id === request.id) {
          if (typeof response.status === "string" && response.ok === undefined) {
            if (!seenStages.includes(response.status)) seenStages.push(response.status)
          } else {
            return response
          }
        }
      } catch {}
    }
    await sleep(25)
  }
  throw new Error(`no response for ${request.id}`)
}

const READ_ONLY = [
  { action: "edit", resource: "*", effect: "deny" },
  { action: "bash", resource: "*", effect: "deny" },
  { action: "task", resource: "*", effect: "deny" },
]

// 1. Panel-supplied model wins; temp session carries read-only permissions.
//    Tool-use scenario: generate returns the preamble segment, the real
//    answer arrives as a later ended message (plus other-session noise).
//    Generation is delayed so the poller observes the stage updates.
generateImpl = async () => {
  await sleep(300)
  return { text: "Checking the README first…" }
}
createDelayMs = 200
waitDelayMs = 200
eventsToYield = [
  ended("ses_temp_1", "m1", "Checking the README first…"),
  ended("ses_other", "m9", "OTHER SESSION NOISE"),
  ended("ses_temp_1", "m2", "REAL ENHANCED"),
]
calls.length = 0
const r1 = await send({
  version: 1,
  id: "r1",
  prompt: "PROMPT",
  model: { providerID: "mistral", id: "some-model" },
  directory: "/tmp/proj",
})
assert.equal(r1.ok, true)
assert.equal(r1.text, "REAL ENHANCED")
assert.equal(r1.modelUsed, "mistral/some-model")
assert.deepEqual(calls.map((c) => c[0]), ["create", "generate", "wait", "remove"])
assert.deepEqual(calls[0][1], {
  title: "/enhance",
  location: { directory: "/tmp/proj" },
  model: { providerID: "mistral", id: "some-model" },
  permissions: READ_ONLY,
})
assert.deepEqual(calls[1][1], { sessionID: "ses_temp_1", prompt: "PROMPT" })
assert.deepEqual(calls[2][1], { sessionID: "ses_temp_1" })
assert.deepEqual(seenStages, ["starting", "generating", "finishing"])
console.log("ok 1 request model + read-only temp session + full-turn collect + stages")

// 2. No model in request: check default model; single-message turn.
createDelayMs = 0
waitDelayMs = 0
eventsToYield = [ended("ses_temp_1", "m1", "enhanced text")]
generateImpl = async () => ({ text: "enhanced text" })
calls.length = 0
const r2 = await send({ version: 1, id: "r2", prompt: "PROMPT2" })
assert.equal(r2.ok, true)
assert.equal(r2.modelUsed, "opencode-go/deepseek-v4.1-flash")
assert.deepEqual(calls.map((c) => c[0]), ["model.default", "create", "generate", "wait", "remove"])
assert.deepEqual(calls[1][1].model, { providerID: "opencode-go", id: "deepseek-v4.1-flash" })
assert.deepEqual(calls[1][1].permissions, READ_ONLY)
console.log("ok 2 default model fallback")

// 3. Stray sessionId is ignored: still the temp path, never the open session.
calls.length = 0
const r3 = await send({ version: 1, id: "r3", prompt: "PROMPT3", sessionId: "ses_open_9" })
assert.equal(r3.ok, true)
assert.deepEqual(calls.map((c) => c[0]), ["model.default", "create", "generate", "wait", "remove"])
assert.equal(calls[2][1].sessionID, "ses_temp_1")
console.log("ok 3 sessionId ignored")

// 4. Error path: failure surfaces as ok:false with the message.
generateImpl = async () => {
  throw new Error("Free usage limit reached")
}
const r4 = await send({ version: 1, id: "r4", prompt: "PROMPT4" })
assert.equal(r4.ok, false)
assert.match(r4.error, /Free usage limit reached/)
console.log("ok 4 error path")

await cleanup()
console.log("smoke passed")
