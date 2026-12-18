---
name: gf-build-base-component
description: Build, refactor, or review a base (atomic) UI component in a Tailwind CSS v4 (CSS-first, @theme tokens) + tailwind-variants (tv()) + Headless UI design system — Button, Badge, Checkbox, Chips, Combobox, and similar primitives. Use when the user asks to create, add, port, restyle, add a variant/size to, or review a UI component, design token, or component-showcase entry — even if they never say "component". Infers the project's actual token file, merge-config helper, and canonical example component from its own conventions rather than assuming fixed paths. Not for page/feature composition that only consumes existing components, not for data fetching or business logic (see gf-start-coding for those).
---

# Build a base UI component

A base component is **one file, one visual contract**: tokens in, variants out, no text or data inside. Callers pick a named variant; they never re-style the component with loose classes. Every rule below exists because breaking it has already caused a bug or a regression in projects that use this stack — keep the stated reasons when you touch the code.

## Job, in order

1. Restate what is being built: new component, new variant/size, a port from a legacy or reference prototype, or a review. If a new variant is really a one-off page style, say so and push it back to the page.
2. Read the current sources of truth before writing anything — infer these from the project's own layout rather than assuming fixed paths:
   - The token/theme file (a Tailwind v4 `@theme` block, typically in the project's main stylesheet — check for a mobile `@media (width < Xrem)` override block for the type scale).
   - The `cn`/class-merge helper and its shared merge config.
   - One existing base component in the same design-system folder, as the canonical example of this project's conventions.
   - The project's component showcase / style-guide page, if one exists.
   Never assume a token name — grep for it. If the component or its tokens have a Figma source, prefer running `gf-figma-audit-base-components` first (or its token-library audit, when a Figma variable reference is given) to get real variable names/values instead of guessing them from the design.
3. List the tokens the component needs. If one is missing, **add it to `@theme`** (or to the mobile override block for type scale) — never inline a hex, px, or arbitrary value.
4. Write the component with the file anatomy in `references/component-template.md`: styles (`tv`) → types (`VariantProps` + native props) → component (`forwardRef`, `displayName`) → exports (component **and** styles function).
5. If the component needs behaviour (listbox, dialog, popover, combobox, switch…), wrap the Headless UI primitive per `references/headless-ui.md`. Do not hand-roll keyboard/focus/ARIA logic that Headless UI already provides.
6. If the project has a component showcase / style-guide page, add or update its entry: every variant × size × state (default, hover, focus-visible, disabled, error/invalid, loading if any), at desktop and mobile widths.
7. Run the checklist in `references/review-checklist.md`, then typecheck/lint.
8. Report: files changed, tokens added, variants added, and anything intentionally left out.

## Non-negotiable rules

1. **Tokens only.** Colours, type scale, radius, shadow, gradient, animation all come from `@theme` in the project's stylesheet. No hex, no loose px, no `[arbitrary]` values. If the project deliberately fixes line-height to `normal` rather than `1`, treat that as intentional — check the stylesheet's own notes before "simplifying" it.
2. **Mobile type scale is overridden by variables** inside a `@media (width < Xrem)` block, when the project has one. Never fork a component or add `md:text-*` pairs per screen to fix mobile sizes.
3. **Real variants, not caller className.** A new look = a named variant in `tv()` (`primaryDark`, `primaryFlat`…). Caller `className` is for layout only (margin, width, grid/flex placement). This keeps state overrides (disabled, invalid) winning in the order `tv()` resolves them.
4. **One merge config for `cn` and `tv`.** `tv()` runs tailwind-merge internally. Import `tv` from the project's shared helper (created with `createTV({ twMergeConfig })` or equivalent), never straight from `tailwind-variants` — otherwise custom tokens (e.g. a `text-title-*` / `text-body-*` type scale) can get mis-merged.
5. **State lives in CSS variants, not JS branches.** Use `disabled:`, `aria-invalid:`, `aria-selected:`, `aria-expanded:`, `data-focus:`, `data-open:`, `data-disabled:`. Tailwind v4 orders variant utilities after base utilities, so state overrides are independent of class order.
6. **No hardcoded text or data.** Visible text via `children` or props (`label`, `placeholder`, `errorMessage`, `aria-label`). Locale formatting (dates, currency) belongs to the caller or `Intl`, not the base component.
7. **Porting from a legacy or reference prototype is layout/CSS reference only.** Copy structure and visual intent, re-express it in this project's tokens and `tv()`. Never import its types, logic, mock data, or colour literals — a prototype's types rarely match this project's data model or locale needs. If the team has a written policy for this (an ADR, a reuse matrix, etc.), follow it; otherwise this rule alone governs.

## Variant design

- Name variants by **intent** (`primary`, `primaryDark`, `danger`, `ghost`), never by value (`blue`, `gray900`).
- Axes: `variant` (look), `size`, plus true booleans only for on/off traits (`fullWidth`, `loading`, `iconOnly`). No boolean that chooses a look (`isOutline`, `isDark`).
- Use `compoundVariants` for real interactions between axes (e.g. `primaryFlat` + `sm` padding), not to patch a caller.
- Always set `defaultVariants` so the bare component renders correctly.
- Multi-part components (Checkbox, Chips, DateField, Combobox) use `slots`, not several separate `tv()` calls.

## Before finishing, check

- Every value is a token; any new token is in `@theme` with a name matching the existing scale.
- `tv` comes from the project's shared helper; `className` is passed into the styles call, not wrapped in an outer `cn()`.
- Props extend native element props; variant types come from `VariantProps`; `forwardRef` + `displayName` present.
- States use CSS variants / Headless UI data attributes; no render-prop class logic.
- No text, data, or locale formatting inside the component.
- If the project has a component showcase page, it shows every variant × size × state, including mobile.
- Nothing carried over from a legacy/reference prototype other than layout/CSS intent.
- Final response lists files changed and tokens/variants added.
