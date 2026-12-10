/**
 * OpenChamber Enhance — native port of opencode_prompt_enhancer (MIT,
 * Copyright (c) 2026 Thinakaran Manokaran; see LICENSE).
 *
 * One bundle, two surfaces (branch on `ctx.surface`):
 *
 * - `dialog` (the + menu attach window, and the surface a `/enhance`
 *   command chip reopens): draft textarea -> Enhance -> editable enhanced
 *   textarea -> Insert (compose replace) / Reject (close) / Copy / Retry.
 * - `panel` (rail): the settings page (role, tone, style, rules, extra
 *   instructions), stored via host.storage on the connected server.
 *
 * Generation runs in the bundled OpenCode plugin (plugin/index.js): the
 * panel writes a request file under its filesystem grant, the plugin
 * generates in a fresh read-only temp session (session model when known,
 * else the server default model), and the panel polls the response file.
 * host.generate (Small Model) is NOT used: the selected model is the
 * requirement.
 */
import { connectHost, type GuestItem, type JsonValue } from "@openchamber/sdk"
import { applyHostReady } from "@openchamber/sdk/ui"
import {
  buildEnhancementPrompt,
  cleanEnhancedPrompt,
  formatEnhanceError,
  DEFAULT_RULES,
  type EnhancerOptions,
} from "../shared/enhance.ts"

const host = connectHost()

const REQUEST_FILE = "~/.config/opencode/openchamber-enhance-request.json"
const RESPONSE_FILE = "~/.config/opencode/openchamber-enhance-response.json"
const SETTINGS_KEY = "enhance-settings-v1"
const COMPOSE_LIMIT = 16000
const GENERATE_TIMEOUT_MS = 180000

// ---------------------------------------------------------------- settings

type Style = "balanced" | "structured" | "minimal"

type Settings = {
  role: string
  tone: string
  style: Style
  rules: string[]
  extraInstructions: string
}

function defaultSettings(): Settings {
  return { role: "", tone: "", style: "balanced", rules: [...DEFAULT_RULES], extraInstructions: "" }
}

function normalizeSettings(input: unknown): Settings {
  const raw = (typeof input === "object" && input !== null ? input : {}) as Partial<Settings>
  const style: Style = raw.style === "structured" || raw.style === "minimal" ? raw.style : "balanced"
  const rules = Array.isArray(raw.rules)
    ? raw.rules.filter((r): r is string => typeof r === "string" && r.trim() !== "")
    : []
  return {
    role: typeof raw.role === "string" ? raw.role : "",
    tone: typeof raw.tone === "string" ? raw.tone : "",
    style,
    rules: rules.length > 0 ? rules : [...DEFAULT_RULES],
    extraInstructions: typeof raw.extraInstructions === "string" ? raw.extraInstructions : "",
  }
}

function toOptions(settings: Settings): EnhancerOptions {
  return {
    ...(settings.role.trim() ? { role: settings.role.trim() } : {}),
    ...(settings.tone.trim() ? { tone: settings.tone.trim() } : {}),
    style: settings.style,
    rules: settings.rules,
    ...(settings.extraInstructions.trim() ? { extraInstructions: settings.extraInstructions.trim() } : {}),
  }
}

let settings: Settings = defaultSettings()

async function loadSettings() {
  try {
    settings = normalizeSettings(await host.storage.get(SETTINGS_KEY))
  } catch {
    settings = defaultSettings()
  }
}

async function saveSettings(next: Settings) {
  settings = normalizeSettings(next)
  await host.storage.set(SETTINGS_KEY, settings as unknown as JsonValue)
}

// ------------------------------------------------------------------- dom

const root = document.querySelector("#root") as HTMLElement | null
if (!root) throw new Error("Missing #root")

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/** Plain card title (host panels carry no iconography in their headings). */
function titled(text: string): HTMLDivElement {
  return el("div", "enh-title", text)
}

/** Sentence-case section label. The dotClass arg is kept for call-site symmetry; labels render plain. */
function labeled(text: string, _dotClass?: string): HTMLLabelElement {
  return el("label", "enh-label", text)
}

/** Monochrome 24px-grid stroke icons (currentColor inherits button color). */
const ICONS = {
  sparkle:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="12,3 13.6,9.2 20,11 13.6,12.8 12,19 10.4,12.8 4,11 10.4,9.2"/></svg>',
  insert:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>',
  reject:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  copy:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>',
  retry:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 3v4h-4"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
} as const

type IconName = keyof typeof ICONS

/** Prepends an icon to a button that already carries its text label. */
function withIcon(btn: HTMLButtonElement, name: IconName): HTMLButtonElement {
  const label = btn.textContent ?? ""
  btn.textContent = ""
  const icon = el("span", "enh-icon")
  icon.innerHTML = ICONS[name]
  btn.append(icon, document.createTextNode(label))
  return btn
}

function statusLine(): HTMLParagraphElement {
  const node = el("p", "enh-status", "")
  node.dataset.tone = ""
  node.append(el("span", "enh-status-text", ""))
  return node
}

function say(node: HTMLParagraphElement, message: string, tone: "ok" | "warn" | "err" = "ok") {
  const text = node.querySelector(".enh-status-text")
  if (text) text.textContent = message
  else node.textContent = message
  node.dataset.tone = tone
}

// ------------------------------------------------------------- transport

type PluginResponse = {
  version?: number
  id?: string
  ok?: boolean
  status?: string
  text?: string
  modelUsed?: string
  error?: string
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function generateViaPlugin(
  prompt: string,
  model: { providerID: string; id: string } | null,
  directory: string | null,
  onStatus?: (status: string, modelUsed?: string) => void,
) {
  const id = `req-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
  await host.writeFile(
    REQUEST_FILE,
    `${JSON.stringify({ version: 1, id, prompt, model, directory })}\n`,
  )
  const deadline = Date.now() + GENERATE_TIMEOUT_MS
  while (Date.now() < deadline) {
    await sleep(400)
    try {
      const info = await host.stat(RESPONSE_FILE)
      if (info.kind === "missing") continue
      const { content } = await host.readFile(RESPONSE_FILE)
      const response = JSON.parse(content) as PluginResponse
      if (response.id !== id) continue
      if (typeof response.status === "string" && response.ok === undefined) {
        onStatus?.(response.status, response.modelUsed)
        continue
      }
      if (response.ok && typeof response.text === "string") {
        return { text: response.text, modelUsed: response.modelUsed ?? "selected model" }
      }
      throw new Error(response.error || "Enhancement failed.")
    } catch (error) {
      if ((error as { code?: string })?.code === "HOST_UNAVAILABLE") throw error
      if (error instanceof SyntaxError) continue
      throw error
    }
  }
  throw new Error(
    "Timed out waiting for the OpenCode plugin. Check Settings → Plugins shows openchamber-enhance active, then Retry.",
  )
}

// ---------------------------------------------------------------- dialog

const draftArea = el("textarea", "enh-area") as HTMLTextAreaElement
draftArea.placeholder = "Type or paste your rough draft…"
draftArea.spellcheck = false

const enhancedArea = el("textarea", "enh-area") as HTMLTextAreaElement
enhancedArea.placeholder = "The enhanced prompt appears here. You can edit it before inserting."
enhancedArea.spellcheck = false

const countLine = el("span", "enh-count", "")
const dialogStatus = statusLine()
const spinner = el("span", "enh-spinner enh-hidden")
dialogStatus.prepend(spinner)

const enhanceBtn = withIcon(el("button", "enh-btn primary", "Enhance") as HTMLButtonElement, "sparkle")
const insertBtn = withIcon(
  el("button", "enh-btn primary", "Insert into composer") as HTMLButtonElement,
  "insert",
)
const rejectBtn = withIcon(el("button", "enh-btn", "Reject") as HTMLButtonElement, "reject")
const copyBtn = withIcon(el("button", "enh-btn", "Copy") as HTMLButtonElement, "copy")
const retryBtn = withIcon(el("button", "enh-btn", "Retry") as HTMLButtonElement, "retry")
insertBtn.disabled = true
copyBtn.disabled = true
retryBtn.disabled = true

let sessionModel: { providerID: string; id: string } | null = null
let directory: string | null = null

/** Snapshot model is "providerID/id"; the id itself may contain slashes. */
function parseModelRef(value: string | undefined): { providerID: string; id: string } | null {
  if (!value) return null
  const slash = value.indexOf("/")
  if (slash <= 0 || slash === value.length - 1) return null
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) }
}
let draftDirty = false
let busy = false

draftArea.addEventListener("input", () => {
  draftDirty = true
})

function syncInsertState() {
  const text = enhancedArea.value
  const over = text.trim().length > COMPOSE_LIMIT
  insertBtn.disabled = busy || text.trim() === "" || over
  countLine.textContent = text.trim() === "" ? "" : `${text.length.toLocaleString()} / ${COMPOSE_LIMIT.toLocaleString()}`
  countLine.dataset.over = over ? "true" : "false"
}

enhancedArea.addEventListener("input", syncInsertState)

function setBusy(value: boolean) {
  busy = value
  spinner.classList.toggle("enh-hidden", !value)
  enhanceBtn.disabled = value
  retryBtn.disabled = value || enhancedArea.value.trim() === ""
  rejectBtn.disabled = value
  syncInsertState()
}

async function enhance() {
  const draft = draftArea.value.trim()
  if (!draft) {
    say(dialogStatus, "Write or paste a draft first.", "warn")
    return
  }
  setBusy(true)
  let stage = "Enhancing with the selected model"
  const startedAt = Date.now()
  const renderStage = () =>
    say(dialogStatus, `${stage}… ${Math.round((Date.now() - startedAt) / 1000)}s`, "warn")
  renderStage()
  const timer = setInterval(renderStage, 250)
  try {
    const prompt = buildEnhancementPrompt(toOptions(settings), draft)
    const { text, modelUsed } = await generateViaPlugin(prompt, sessionModel, directory, (status, modelUsed) => {
      stage =
        status === "generating"
          ? `Generating${modelUsed ? ` with ${modelUsed}` : ""}`
          : status === "finishing"
            ? "Finishing"
            : "Starting enhancement"
      renderStage()
    })
    const cleaned = cleanEnhancedPrompt(text)
    if (!cleaned) {
      say(dialogStatus, "The model returned an empty enhancement. Switch models, then Retry.", "err")
      return
    }
    enhancedArea.value = cleaned
    copyBtn.disabled = false
    retryBtn.disabled = false
    say(dialogStatus, `Enhanced with ${modelUsed}. Review, then Insert or Reject.`, "ok")
  } catch (error) {
    const message =
      (error as { code?: string })?.code === "HOST_UNAVAILABLE"
        ? "Open this dialog inside OpenChamber to enhance."
        : formatEnhanceError(error, undefined)
    say(dialogStatus, message, "err")
  } finally {
    clearInterval(timer)
    setBusy(false)
  }
}

enhanceBtn.addEventListener("click", () => void enhance())
retryBtn.addEventListener("click", () => void enhance())

insertBtn.addEventListener("click", () => {
  const text = enhancedArea.value.trim()
  if (!text) return
  if (text.length > COMPOSE_LIMIT) {
    say(dialogStatus, `Over the ${COMPOSE_LIMIT.toLocaleString()}-character composer limit — trim it or use Copy.`, "err")
    return
  }
  void (async () => {
    try {
      await host.compose({ text, mode: "replace" })
      if (currentSurface === "panel") {
        await host.toast({ kind: "success", message: "Enhanced prompt inserted into the composer" })
        showView("settings")
      } else {
        await host.close()
      }
    } catch {
      say(dialogStatus, "Could not insert into the composer. Copy works as a fallback.", "err")
    }
  })()
})

rejectBtn.addEventListener("click", () => {
  // close() dismisses the attach dialog; on the rail it is a no-op, so
  // Reject there means "back to settings".
  if (currentSurface === "panel") showView("settings")
  else void host.close().catch(() => {})
})

copyBtn.addEventListener("click", () => {
  void host
    .writeClipboard(enhancedArea.value)
    .then(() => say(dialogStatus, "Copied to clipboard.", "ok"))
    .catch(() => say(dialogStatus, "Clipboard write failed.", "err"))
})

const enhanceActions = el("div", "enh-row")
enhanceActions.append(enhanceBtn)
const resultActions = el("div", "enh-row")
resultActions.append(insertBtn, rejectBtn, copyBtn, retryBtn, countLine)

const dialogCard = el("section", "enh-card")
dialogCard.append(
  titled("Enhance prompt"),
  el(
    "p",
    "enh-sub",
    "Rewrites your draft with the currently selected model. Insert replaces the composer text; Reject discards.",
  ),
  labeled("Draft", "dot-blue"),
  draftArea,
  enhanceActions,
  labeled("Enhanced prompt", "dot-violet"),
  enhancedArea,
  resultActions,
  dialogStatus,
)

// -------------------------------------------------------------- settings

const roleInput = el("input", "enh-input") as HTMLInputElement
roleInput.placeholder = "experienced software engineer"
const toneInput = el("input", "enh-input") as HTMLInputElement
toneInput.placeholder = "direct and practical"

// Presets for the dropdowns. Both fields stay free-text inputs (list=
// datalist): picking a preset fills the input, typing anything else is a
// custom value — the stored settings format does not change.
const ROLE_PRESETS = [
  "experienced software engineer",
  "Software Developer",
  "Senior Software Engineer",
  "Senior Full-Stack Engineer",
  "Staff Software Engineer",
  "DevOps Engineer",
  "Site Reliability Engineer",
  "QA Engineer",
  "Code Reviewer",
  "Technical Writer",
]

const TONE_PRESETS = [
  "direct and practical",
  "concise and precise",
  "friendly and helpful",
  "formal and professional",
  "encouraging and supportive",
  "instructive and step-by-step",
]

function presetList(id: string, values: string[]): HTMLDataListElement {
  const list = el("datalist") as HTMLDataListElement
  list.id = id
  for (const value of values) {
    const option = el("option") as HTMLOptionElement
    option.value = value
    list.append(option)
  }
  return list
}

roleInput.setAttribute("list", "enhance-role-presets")
toneInput.setAttribute("list", "enhance-tone-presets")
const rolePresets = presetList("enhance-role-presets", ROLE_PRESETS)
const tonePresets = presetList("enhance-tone-presets", TONE_PRESETS)
const styleSelect = el("select", "enh-input") as HTMLSelectElement
for (const [value, label] of [
  ["balanced", "Balanced"],
  ["structured", "Structured"],
  ["minimal", "Minimal"],
] as const) {
  const option = el("option", "", label) as HTMLOptionElement
  option.value = value
  styleSelect.append(option)
}
const rulesArea = el("textarea", "enh-area") as HTMLTextAreaElement
rulesArea.placeholder = "One rule per line"
const extraArea = el("textarea", "enh-area") as HTMLTextAreaElement
extraArea.placeholder = "Appended to every enhancement prompt"
const settingsStatus = statusLine()
const settingsNotice = el("p", "enh-notice", "")

function fillSettingsForm() {
  roleInput.value = settings.role
  toneInput.value = settings.tone
  styleSelect.value = settings.style
  rulesArea.value = settings.rules.join("\n")
  extraArea.value = settings.extraInstructions
}

function readSettingsForm(): Settings {
  return normalizeSettings({
    role: roleInput.value,
    tone: toneInput.value,
    style: styleSelect.value,
    rules: rulesArea.value.split("\n"),
    extraInstructions: extraArea.value,
  })
}

const saveBtn = withIcon(el("button", "enh-btn primary", "Save settings") as HTMLButtonElement, "check")
saveBtn.addEventListener("click", () => {
  void (async () => {
    try {
      await saveSettings(readSettingsForm())
      fillSettingsForm()
      await host.toast({ kind: "success", message: "Enhance settings saved" })
      say(settingsStatus, "Saved. New dialog enhancements use these settings.", "ok")
    } catch {
      say(settingsStatus, "Could not save settings (no host storage here).", "err")
    }
  })()
})

const resetBtn = withIcon(el("button", "enh-btn", "Reset to defaults") as HTMLButtonElement, "retry")
resetBtn.addEventListener("click", () => {
  void (async () => {
    try {
      await saveSettings(defaultSettings())
      fillSettingsForm()
      say(settingsStatus, "Defaults restored and saved.", "ok")
    } catch {
      say(settingsStatus, "Could not save defaults (no host storage here).", "err")
    }
  })()
})

const settingsActions = el("div", "enh-row")
settingsActions.append(saveBtn, resetBtn)

const panelCard = el("section", "enh-card")
panelCard.append(
  titled("Enhance settings"),
  el(
    "p",
    "enh-sub",
    "Shape the enhancement prompt. Defaults ported from opencode-prompt-enhancer (MIT). Generation itself runs on the selected model via the bundled OpenCode plugin.",
  ),
  settingsNotice,
  labeled("Role", "dot-violet"),
  roleInput,
  labeled("Tone", "dot-pink"),
  toneInput,
  labeled("Style", "dot-amber"),
  styleSelect,
  labeled("Rules (one per line)", "dot-teal"),
  rulesArea,
  labeled("Extra instructions", "dot-blue"),
  extraArea,
  settingsActions,
  settingsStatus,
  rolePresets,
  tonePresets,
)

// ------------------------------------------------------------------ host

const enhanceViewBtn = el("button", "enh-btn", "Enhance") as HTMLButtonElement
const settingsViewBtn = el("button", "enh-btn", "Settings") as HTMLButtonElement
enhanceViewBtn.addEventListener("click", () => showView("enhance"))
settingsViewBtn.addEventListener("click", () => showView("settings"))
const viewRow = el("div", "enh-row enh-hidden")
viewRow.id = "enh-view-switch"
viewRow.append(enhanceViewBtn, settingsViewBtn)

let currentSurface = ""

function showView(view: "enhance" | "settings") {
  dialogCard.classList.toggle("enh-hidden", view !== "enhance")
  panelCard.classList.toggle("enh-hidden", view !== "settings")
  enhanceViewBtn.disabled = view === "enhance"
  settingsViewBtn.disabled = view === "settings"
}

const wrap = el("div", "enh-root")
wrap.append(viewRow, dialogCard, panelCard)
root.append(wrap)

// Default until the first ready snapshot: rail (settings) view.
dialogCard.classList.add("enh-hidden")

let surfaceSeen = false

/**
 * Item handling with replay protection. The host replays the last item to
 * the rail pane on (re)open, so sighting an item is not proof the user
 * just asked to enhance. Only a NEW item signature (persisted in storage
 * so it survives remounts) switches the rail from Settings to Enhance;
 * a replayed signature keeps Settings and merely prefills the draft.
 * Tradeoff: re-running /enhance with a byte-identical draft while the
 * panel is closed lands on Settings with the draft prefilled — one click
 * on the Enhance toggle from there.
 */
const ITEM_SIG_KEY = "enhance-last-item-v1"
let lastItemSig = ""
let sigLoadPromise: Promise<void> | null = null

function loadItemSig(): Promise<void> {
  if (!sigLoadPromise) {
    sigLoadPromise = host.storage
      .get(ITEM_SIG_KEY)
      .then((value) => {
        if (typeof value === "string") lastItemSig = value
      })
      .catch(() => {})
  }
  return sigLoadPromise
}

async function applyItem(item: GuestItem) {
  if (!("text" in item) || typeof item.text !== "string" || !item.text) return
  const text = item.text
  await loadItemSig()
  const id = "id" in item && typeof item.id === "string" ? item.id : ""
  const sig = `${id}\n${text}`
  if (sig !== lastItemSig) {
    lastItemSig = sig
    void host.storage.set(ITEM_SIG_KEY, sig).catch(() => {})
    if (currentSurface === "panel") showView("enhance")
  }
  if (!draftDirty) draftArea.value = text
}

function draftItem(draft: string) {
  return {
    providerId: "openchamber-enhance",
    id: "enhance-draft",
    title: draft ? `Enhance: ${draft.slice(0, 48)}` : "Enhance draft",
    url: "https://opencode.ai",
    ...(draft ? { text: draft } : {}),
  }
}

// /enhance opens the enhancer in one step: hand the draft to our own rail
// panel via openSurface (the panel switches to the enhancer view on the
// item) and attach no chip. If the host refuses (no directory yet, Mini
// Chat, older host), fall back to the chip — clicking it opens the dialog.
host.onResolve(async ({ args }) => {
  const draft = args.trim()
  try {
    await host.openSurface("plugin:openchamber-enhance", { item: draftItem(draft) })
    return null
  } catch {
    return draftItem(draft)
  }
})

host.onReady((ctx) => {
  applyHostReady(ctx, document.documentElement)
  sessionModel = parseModelRef(ctx.session?.model)
  directory = ctx.directory
  settingsNotice.textContent = ""

  const firstReady = !surfaceSeen
  currentSurface = ctx.surface
  if (ctx.surface === "dialog") {
    panelCard.classList.add("enh-hidden")
    dialogCard.classList.remove("enh-hidden")
    viewRow.classList.add("enh-hidden")
  } else if (ctx.surface === "panel") {
    viewRow.classList.remove("enh-hidden")
    // The rail opens on Settings; only a new item (applyItem) switches
    // to Enhance. Later readys (theme/settings pushes) must not yank the
    // view, so the reset happens on the first ready of this mount only.
    if (firstReady) showView("settings")
  }
  surfaceSeen = true

  if (ctx.item) void applyItem(ctx.item)
})

host.onSession((session) => {
  sessionModel = parseModelRef(session?.model)
})

host.onDirectory((dir) => {
  directory = dir
})

host.onItem((item) => {
  if (item) void applyItem(item)
})

// Standalone (no host): neither ready nor storage answers. The settings
// view stays up with defaults and says why, instead of hanging silently.
setTimeout(() => {
  if (surfaceSeen) return
  settingsNotice.textContent =
    "No host yet. Open this extension inside OpenChamber: the rail panel is settings, and the + menu / /enhance opens the dialog."
  say(dialogStatus, "Open this dialog inside OpenChamber to enhance.", "warn")
}, 2500)

fillSettingsForm()
syncInsertState()
void loadSettings().then(fillSettingsForm)
