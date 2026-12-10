# 0003 — Always generate in a fresh read-only temp session

Status: accepted (grilling session, 2026-12-10) — amends 0002

## Context

0002's plugin generated through the open session when one was available
(the source plugin's default path). In-host evidence disproved that on
the server plugin ctx: generating through an agentic/meta session made
the model answer *about* the enhancement prompt in-context (full
conversation conditioned the reply; the "return only the enhanced
prompt" rule lost), while the TUI client's `session.generate` in the
source is silent generation. Nothing was written to the transcript —
the failure is contamination, not pollution.

## Decision

Always generate in a fresh temporary session, removed afterward — the
source's home-screen path, generalized:

- Model: the panel passes the open session's model (`providerID/id` from
  the snapshot) when known; otherwise the plugin uses
  `ctx.model.default()`.
- Location: the current project directory when known.
- Permissions: `edit`, `bash`, and `task` denied (`*`) on top of the
  agent's rules — the temp agent may read the project but never change
  it or spawn subagents.

## Consequences

- Selected/session model preserved; session context and variant are not
  (the snapshot carries no variant).
- Generation is deterministic regardless of which conversation is open.
- The stateless endpoint (`generate.text`) remains unused, per the
  source's free-quota caveat.
