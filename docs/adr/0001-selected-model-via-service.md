# 0001 — Generate through a service so enhancement uses the selected model

Status: superseded by 0002 (the service/OpenCode-access premise did not survive its spike)

## Context

The port source enhances through the open session's model (via
`session.generate`, with session context and variant) or, on the home
screen, through a temporary session using the selected model. OpenChamber's
panel API offers `host.generate`, but it always runs on the user's
configured Small Model — never the composer-selected model. A guest panel
also cannot read the composer draft or the home-screen selected model.

## Decision

Ship a host service. The dialog/panel sends the draft to the service; the
service generates through the OpenCode server on loopback — the open
session's generate path when a session is open, a temporary session with
the discovered selected/default model otherwise — mirroring the original
plugin. Resolution order when nothing is determinable: server
default/selected model, then the Small Model. Failures surface in the
dialog with Retry; the model is never silently swapped after a failure.

## Consequences

- Needs the `service` capability grant (approval dialog at install/update).
- The exact OpenCode server routes for session generate / temp-session
  create+remove, and home-screen model discovery, must be spiked against
  the live server before the service is written.
- Panel-only fallback (Small Model) remains available in the resolution
  order, so the dialog still works if the service is down.
