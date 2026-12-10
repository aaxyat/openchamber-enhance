# OpenChamber Enhance

OpenChamber-native port of
[opencode_prompt_enhancer](https://github.com/thinakaranmanokaran/opencode_prompt_enhancer)
(MIT): turn a rough draft into a precise prompt **with your currently
selected model**, review it in a dialog, then insert or reject it.

| | |
| --- | --- |
| **Dialog** | + menu → Enhance opens the dialog; `/enhance <draft>` opens the enhancer (rail panel) in one step with the draft prefilled: draft textarea → Enhance → editable result → Insert / Reject / Copy / Retry |
| **Rail panel** | settings: role, tone, style, rules, extra instructions (instance storage) |
| **Generation** | bundled OpenCode plugin — always a fresh temp session (session/default model, read-only permissions, removed after) |
| **Engine** | OpenChamber **2.9.0+** |
| **Permissions** | `model` (fallback surface), `filesystem` (2 request/response files), `opencodePlugin` (generation inside OpenCode) |

## Install

Settings → Extensions → **Folder, ZIP, or URL**, paste the repository URL
(a Git install updates itself when `version` is bumped and pushed; add
`#main` to pin a branch):

```
https://github.com/aaxyat/openchamber-enhance
```

Or install this checkout as a folder (runs straight from the folder,
never updates on its own):

Settings → Extensions → **Folder, ZIP, or URL**, paste:

```
/Users/aaxyat/Documents/Projects/openchamber-enhance
```

Approve the dialog: it asks for **model use**, **two config files**
(`~/.config/opencode/openchamber-enhance-{request,response}.json`), and
**running a plugin inside OpenCode**. There is no local service.

Then confirm the plugin landed: **Settings → Plugins** should list
`openchamber-enhance` within a couple of seconds. If your OpenCode is not
the one OpenChamber manages, that screen offers **Add to global config** —
use it; without the plugin loaded, enhancement times out with a message
saying so.

A folder install runs straight from this folder and never updates on its
own: edit, rebuild (`bun run build`), and reopen the panel/dialog. Panel
iframes are not reloaded when the extension underneath changes.

## How it works

```
dialog (iframe) ──writeFile──▶ request.json ──fs.watch──▶ plugin in OpenCode
      ▲ polling stat/readFile        │ temp session: create (model,
      └──────── response.json ◀──────┘ read-only perms) -> generate -> remove
Insert ──▶ host.compose({mode:"replace"}) ──▶ host.close()
```

Why a plugin and not the panel's `host.generate`? That call always uses
the configured Small Model — never the composer selection. Why not a
service? The service's OpenCode hole (`provides:["opencode"]`) is
read-only, and service-host session calls create visible sessions that
cannot be deleted. The plugin runs inside OpenCode with the session
client, which is exactly the surface the original TUI plugin uses.
Details: [docs/adr/0002-plugin-transport-for-selected-model.md](docs/adr/0002-plugin-transport-for-selected-model.md)
(supersedes 0001), terms in [GLOSSARY.md](GLOSSARY.md).

Behaviour: generation always runs cold in a read-only temp session on
the selected/session model (generating through the open session proved
context-contaminated on the server plugin ctx — see ADR-0003); the
enhancer prompt instructs the model to read relevant project files/docs
read-only when the draft depends on them; the plugin collects the turn's
final message via session events (a tool-calling agent's first segment
is only its preamble); the dialog shows live working state (spinner,
stage, elapsed seconds) while generation runs; failures
surface in the dialog with Retry and never silently swap models
(including the free-model quota hint); results are cleaned
(fence/preamble/quote stripping) before display.

Limits: composer insert caps at **16,000 chars** (over-limit disables
Insert; Copy up to 32,000 still works). Generation waits up to 180 s for
the plugin response.

## Panel settings

Role and tone are preset dropdowns that also accept custom text (pick a
preset or type your own). Style (balanced / structured / minimal), rules
(one per line), extra instructions — stored on the connected OpenChamber server
(`host.storage`), shared by desktop and web. Defaults are the original
plugin's. Deferred from the original's config surface: custom template,
few-shot examples, maxWords, language, explicit model override.

## Development

```bash
bun install
bun run build        # panel/main.js (IIFE via openchamber-guest-bundle)
bun run typecheck    # tsc --noEmit
bun run test         # prompt-core unit tests (adapted from upstream)
bun run smoke        # plugin/index.js vs fake ctx: temp/session/error paths
```

`package.json` is the extension manifest (`openchamber` block).
OpenChamber never compiles an extension at install time: **commit the
built `panel/main.js`** (and hand-written `plugin/index.js` as-is).

Layout: `panel/` (dialog + settings UI, one bundle branching on
`ctx.surface`), `shared/enhance.ts` (ported prompt logic), `plugin/`
(OpenCode plugin, import-free plain JS), `tests/`, `scripts/smoke.mjs`.

## Status

Published at
[github.com/aaxyat/openchamber-enhance](https://github.com/aaxyat/openchamber-enhance),
pinned by commit in `my-openchamber/manifests/extensions.json` like Token
Meter. In-host generation is verified end-to-end (dialog, `/enhance`,
plugin temp-session generation, error display); Insert and temp-session
cleanup checks are the remaining manual verification. Reinstalling with
new permissions re-asks approval.

## License

MIT — see [LICENSE](LICENSE). The prompt-building core
(`shared/enhance.ts`, `tests/enhance.test.ts`) is ported from
[opencode_prompt_enhancer](https://github.com/thinakaranmanokaran/opencode_prompt_enhancer)
by Thinakaran Manokaran, under the MIT License; the upstream copyright
notice is kept in LICENSE. One wording deviation: the free-limit hint
points at the composer model picker instead of the TUI's `/models`.
