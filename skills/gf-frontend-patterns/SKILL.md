---
name: gf-frontend-patterns
description: Frontend/UI conventions layered on gf-start-coding — build UI as single-responsibility, props-driven components that are reusable by construction (not one-off hardcoded markup), while respecting YAGNI (no speculative generalization). Use when implementing or reviewing UI code, or add it to a coding skill's code_standards list, e.g. code_standards = ["skill:gf-start-coding", "skill:gf-frontend-patterns"].
---

# Frontend Patterns (UI)

**Goal:** The UI-specific quality layer on top of `gf-start-coding`. It exists so UI comes out as clean, single-responsibility, **props-driven** components that are **reusable by construction for the current requirement** — instead of one-off hardcoded markup — without tipping into speculative over-generalization.

**How to use:** This layers on `gf-start-coding` (the baseline still applies — KISS/DRY/YAGNI, naming, types). It is **opt-in per project**: append it to a coding skill's `code_standards`, e.g. `code_standards = ["skill:gf-start-coding", "skill:gf-frontend-patterns"]`, and apply it only to projects/tasks that build UI. When implementing, treat each rule as a guardrail; when reviewing, as a checklist.

## The overriding balance: reuse-ready, not speculative

Build each component **single-responsibility and props-driven for the variation the requirement actually has** — that alone makes it reusable by construction. Do NOT add props, variants, slots, or abstraction layers for uses that do not exist yet: that is the speculative abstraction `gf-start-coding`' YAGNI rule forbids, and it yields harder-to-read components, not more reusable ones. When unsure whether a variation is real, build the concrete version and generalize when the **second real use** arrives (Rule of Three). Detecting actual duplication that should be extracted is `gf-review-reuse-duplication`'s job; this rule is about how you shape a component in the first place.

## Componentization

- **Single responsibility.** One component does one visual/behavioural job. If it renders several unrelated sections or juggles multiple concerns, split it into named child components.
- **Compose, don't duplicate.** Build screens by composing smaller components. When the same visual/behaviour appears in ≥2 **real** places, extract a shared component rather than copy-paste.
- **Right granularity.** Prefer small, focused components over one giant component — but don't over-fragment into single-use wrappers that add indirection with no clarity gain.

## Dynamic by props, not hardcoded

- **Content comes in as props/data**, not baked into the markup — text, labels, counts, list items, image sources (genuinely fixed chrome excepted).
- **Variants via a constrained prop, not copies.** Real visual states (size, tone, primary/secondary) are one component with a typed `variant`/`size` prop, not a near-duplicate component per state.
- **Tokens, not magic values.** Colours, spacing, typography, radius come from the design-system tokens/theme, never inline hex/px — so theming and dark mode work.
- **Data-driven lists.** Render collections by mapping over data with a stable key; never hand-write N near-identical rows.

## State & data boundaries

- **Local state stays local; lift only when shared.** Keep state in the lowest component that needs it; lift up only when a real sibling needs it. Don't reach for global state by default.
- **Split data-fetching from presentation when it clarifies** — a leaf that both fetches and renders is fine; separate them when the same view is reused with different data sources.
- **Props are a typed contract.** Give components explicit, precise props; don't funnel a giant untyped object when a few named props suffice.

## Accessibility & states (baseline)

- Use semantic elements/roles, label interactive controls, keep keyboard focus usable.
- Handle the loading / empty / error states the design specifies — not just the happy path.

## Project-specific standards

This layer can be overridden or extended per project. Consult, when present:

- `{project_knowledge}` and `{project-root}/**/project-context.md` — the project's own component/UI conventions.
- The existing component library and design-system tokens in the repo — an existing pattern wins over anything here.
- Any linter/formatter config — the tool config is the source of truth for style.

When project rules conflict with this layer, the project rules win.
