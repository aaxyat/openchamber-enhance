# 0002 — Generate through the bundled OpenCode plugin, not a service

Status: accepted (grilling session, 2026-12-10) — supersedes 0001

## Context

ADR-0001 assumed a host service could call the OpenCode server to generate
with the selected model. The spike disproved the clean version of that:

- `service.provides: ["opencode"]` is **read-only** by host enforcement
  (writes/prompts answer 403 `NOT_A_LISTED_READ`).
- Panel `host.generate` takes `{prompt, system?}` only — always the Small
  Model, never the composer-selected model.
- Service-host `sessions.start({model})` works but creates visible,
  undeletable sessions (no delete method exists) and runs full agent
  turns; `sessions.send` to the open session pollutes the user's chat.
- A service dialing OpenCode directly would need the managed server's
  generated password discovered from disk/processes — brittle.

The bundled host's plugin context was then inspected: the server-plugin
`ctx` exposes `session.{create,generate,remove,get,list}`, `generate.text`,
`experimental.generate.text`, and `model.{list,default}` — the same
services the original TUI plugin's client calls.

## Decision

Ship an `opencodePlugin` contribution. The panel (filesystem grant for
exactly two files) writes a request file; the plugin watches it, generates
inside OpenCode (open session: `session.generate` with its model/variant/
context; no session: temporary session with `model.default()`, removed
after), and writes the response file the panel polls.

## Consequences

- Grants at install: `opencodePlugin`, `filesystem` (2 files), `model`.
  No `service` grant, no service process.
- Exact runtime argument/result shapes of `ctx.session.*` are verified by
  the in-host smoke step after install, not assumed from the TUI client.
- If the managed config does not reach the user's OpenCode, the plugin is
  not loaded and enhancement times out with a message naming that check
  (Settings → Plugins); the host's "Add to global config" flow covers it.
