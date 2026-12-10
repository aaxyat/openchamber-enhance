# Glossary

Terms as used by OpenChamber Enhance and its port source
(`thinakaranmanokaran/opencode_prompt_enhancer`, MIT).

- **Draft** — the user's own rough text awaiting enhancement. Entered in the
  dialog or carried by the `/enhance` command argument; never read from the
  composer, which guests cannot access.
- **Enhanced prompt** — the model-written rewrite of a draft, shown for
  review before anything reaches the composer.
- **Selected model** — the model picked in the composer / open session. The
  model enhancement is supposed to run on.
- **Small Model** — the host-configured model for one-off generation.
  Fallback only, when no selected/default model can be determined; never
  silently substituted after a failure.
- **Dialog** — the host attach window where draft, enhanced prompt, and the
  Insert/Reject decision live.
- **Insert / Reject** — accept (replace composer text with the enhanced
  prompt) or discard (close; composer untouched).
