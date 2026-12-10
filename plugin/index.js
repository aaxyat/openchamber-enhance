// openchamber-enhance — the OpenCode plugin half.
//
// The panel cannot generate with the selected model itself: host.generate
// always uses the Small Model, and the service hole for OpenCode is
// read-only. This plugin runs inside OpenCode with the session client, so
// It generates the way the original TUI plugin does on its home-screen
// path — temporary session, removed after — but always, and with the
// open session's model when the panel passes one. Generating through the
// open session was tried first (the original's default path) and proved
// context-contaminated on the server ctx: the model answers in-context
// instead of executing the prompt.
//
// Generation always runs in a fresh temporary session, removed afterward:
// generating through the open session proved context-contaminated on the
// server ctx (the model answers in-context instead of executing the
// prompt). The temp session carries the session/default model and
// read-only permissions (edit/bash/task denied), so it can look at the
// project but never change it.
//
// Panel and plugin meet in two files (the panel has a filesystem grant for
// exactly these paths; this plugin watches the request file like
// mistral-vibe-provider watches its settings):
//
//   ~/.config/opencode/openchamber-enhance-request.json
//     { version: 1, id, prompt, model?: {providerID, id}, directory? }
//   ~/.config/opencode/openchamber-enhance-response.json
//     { version: 1, id, ok: true, text, modelUsed }
//     { version: 1, id, ok: false, error }
//
// The panel polls the response file for its request id. Requests are
// handled one at a time, in arrival order.
//
// OPENCHAMBER_ENHANCE_DIR overrides the folder (tests/smoke only); in
// production the panel's filesystem grant names the default paths exactly,
// so do not set it there.

import { watch } from "node:fs"
import { readFile, rename, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"

const DIR = process.env.OPENCHAMBER_ENHANCE_DIR || join(homedir(), ".config", "opencode")
const REQUEST_PATH = join(DIR, "openchamber-enhance-request.json")
const RESPONSE_PATH = join(DIR, "openchamber-enhance-response.json")
const REQUEST_NAME = basename(REQUEST_PATH)

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function errorMessage(error) {
  if (error instanceof Error) return error.message
  if (isRecord(error) && typeof error.message === "string" && error.message.trim()) return error.message
  try {
    const serialized = JSON.stringify(error)
    if (serialized && serialized !== "{}") return serialized
  } catch {}
  return String(error)
}

/** A generate result may arrive bare or wrapped; take its text either way. */
function resultText(result) {
  if (typeof result === "string") return result
  if (isRecord(result)) {
    if (typeof result.text === "string") return result.text
    if (isRecord(result.data) && typeof result.data.text === "string") return result.data.text
  }
  return ""
}

/** `model.default()` shapes vary across versions; keep only the ref fields. */
function normalizeModel(value) {
  if (!isRecord(value)) return undefined
  const providerID = value.providerID ?? value.providerId ?? value.provider?.id
  const id = value.id ?? value.modelID ?? value.modelId
  if (typeof providerID !== "string" || typeof id !== "string" || !providerID || !id) return undefined
  const ref = { providerID, id }
  const variant = value.variant
  if (typeof variant === "string" && variant) ref.variant = variant
  return ref
}

function modelLabel(ref) {
  return ref ? `${ref.providerID}/${ref.id}` : "the default model"
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function eventField(ev, name) {
  const value = ev?.data?.[name] ?? ev?.[name]
  return typeof value === "string" ? value : undefined
}

function eventText(ev) {
  const value = ev?.data?.text ?? ev?.data?.part?.text ?? ev?.text
  return typeof value === "string" ? value : ""
}

/**
 * Generate and return the turn's FINAL assistant text.
 *
 * `session.generate` returns the first generated segment: when the agent
 * tool-calls (the read-context instruction invites that), the first
 * segment is its narration preamble, not the answer. So subscribe to the
 * session's text events first, generate, wait for the agent to stop,
 * then take the last ended message's text. Falls back to the generate
 * result when events are unavailable or empty.
 */
async function generateFinalText(ctx, sessionID, prompt, stage) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null
  const endedByMessage = new Map()
  const deltaByPart = new Map()
  let collectLoop = null

  if (typeof ctx.event?.subscribe === "function") {
    try {
      const stream = ctx.event.subscribe({
        types: ["session.text.ended", "session.text.delta"],
        signal: controller?.signal,
      })
      collectLoop = (async () => {
        for await (const ev of stream) {
          if (eventField(ev, "sessionID") !== sessionID) continue
          const messageID = eventField(ev, "messageID") ?? eventField(ev, "messageId") ?? "default"
          const partID = eventField(ev, "partID") ?? eventField(ev, "partId") ?? "part"
          const text = eventText(ev)
          if (!text) continue
          if (ev?.type === "session.text.ended") {
            if (!endedByMessage.has(messageID)) endedByMessage.set(messageID, new Map())
            endedByMessage.get(messageID).set(partID, text)
          } else if (ev?.type === "session.text.delta") {
            const key = `${messageID}:${partID}`
            deltaByPart.set(key, (deltaByPart.get(key) ?? "") + text)
          }
        }
      })()
      collectLoop.catch(() => {})
    } catch {
      collectLoop = null
    }
  }

  try {
    const generated = resultText(await ctx.session.generate({ sessionID, prompt }))
    await stage("finishing")
    if (typeof ctx.session.wait === "function") {
      try {
        await ctx.session.wait({ sessionID })
      } catch {}
    }
    if (collectLoop) {
      try {
        await Promise.race([collectLoop, sleep(300)])
      } catch {}
    }

    const messages = [...endedByMessage.values()]
    if (messages.length > 0) {
      const last = messages[messages.length - 1]
      return [...last.values()].join("") || generated
    }
    if (deltaByPart.size > 0) {
      const values = [...deltaByPart.values()]
      return values[values.length - 1] || generated
    }
    return generated
  } finally {
    try {
      controller?.abort()
    } catch {}
  }
}

// Applied on top of the agent's rules at temp-session creation: the agent
// may read the project but never edit, shell out, or spawn subagents.
// Create-time rules are {action, resource, effect} — the shape the server
// itself builds for session permissions ({action:"edit", resource:"*",
// effect:"deny"}). The {permission, pattern, action} shape is the
// permission-request schema and is rejected here.
const READ_ONLY_PERMISSIONS = [
  { action: "edit", resource: "*", effect: "deny" },
  { action: "bash", resource: "*", effect: "deny" },
  { action: "task", resource: "*", effect: "deny" },
]

async function writeResponse(response) {
  const tmp = `${RESPONSE_PATH}.${process.pid}.tmp`
  await writeFile(tmp, `${JSON.stringify(response, null, 2)}\n`, "utf8")
  await rename(tmp, RESPONSE_PATH)
}

function setup(ctx) {
  let lastHandledId = ""
  let chain = Promise.resolve()
  let debounce = null

  async function handle(request) {
    const id = request.id
    // Stage updates: the panel polls this same file and shows the latest
    // stage while generation runs (final answer overwrites with ok/error).
    const stage = (status, modelUsed) =>
      writeResponse({ version: 1, id, status, ...(modelUsed ? { modelUsed } : {}) }).catch(() => {})

    try {
      const prompt = request.prompt
      if (typeof prompt !== "string" || !prompt.trim()) {
        throw new Error("Empty enhancement prompt.")
      }

      await stage("starting")
      const model = normalizeModel(request.model) ?? normalizeModel(await ctx.model.default())
      const session = await ctx.session.create({
        title: "/enhance",
        ...(typeof request.directory === "string" && request.directory
          ? { location: { directory: request.directory } }
          : {}),
        ...(model ? { model } : {}),
        permissions: READ_ONLY_PERMISSIONS,
      })
      await stage("generating", modelLabel(model))
      let text
      try {
        text = await generateFinalText(ctx, session.id, prompt, stage)
      } finally {
        try {
          await ctx.session.remove({ sessionID: session.id })
        } catch {
          // A leftover temporary session must not hide the result.
        }
      }
      const modelUsed = modelLabel(model)

      await writeResponse({ version: 1, id, ok: true, text, modelUsed })
    } catch (error) {
      await writeResponse({ version: 1, id, ok: false, error: errorMessage(error) }).catch(() => {})
    }
  }

  function schedule() {
    if (debounce) clearTimeout(debounce)
    debounce = setTimeout(() => {
      debounce = null
      chain = chain.then(async () => {
        let request
        try {
          request = JSON.parse(await readFile(REQUEST_PATH, "utf8"))
        } catch {
          return
        }
        if (!isRecord(request) || typeof request.id !== "string" || request.id === lastHandledId) return
        lastHandledId = request.id
        await handle(request)
      })
    }, 60)
  }

  const watcher = watch(dirname(REQUEST_PATH), { persistent: false }, (_event, name) => {
    if (name && name !== REQUEST_NAME) return
    schedule()
  })

  return Promise.resolve(() => {
    if (debounce) clearTimeout(debounce)
    watcher.close()
  })
}

export default {
  id: "openchamber-enhance",
  setup,
  server: () => ({}),
}
