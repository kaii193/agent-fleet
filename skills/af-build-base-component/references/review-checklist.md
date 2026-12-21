# Review checklist

## Tokens & styling
- [ ] No hex, loose px, or `[arbitrary]` values; every value maps to an `@theme` token.
- [ ] New tokens added to `@theme` (type scale also to the mobile override block, when relevant).
- [ ] Line-height matches the project's own convention (check the stylesheet's notes before changing it).
- [ ] `tv` imported from the project's shared helper; `className` passed into the styles call.
- [ ] No per-screen `md:text-*` patches for mobile type.

## API
- [ ] Variants named by intent; booleans only for on/off traits.
- [ ] `defaultVariants` set; `compoundVariants` only for real axis interactions.
- [ ] Props extend native props; types via `VariantProps`; `forwardRef` + `displayName`.
- [ ] Styles function exported alongside the component.
- [ ] No hardcoded text, mock data, or locale formatting.

## State & behaviour
- [ ] States via `disabled:` / `aria-*:` / `data-*:` variants, not JS class branches.
- [ ] Behavioural primitives come from Headless UI, styled via data attributes.
- [ ] `type="button"` default on buttons.

## Accessibility
- [ ] Visible `focus-visible` ring using the ring token.
- [ ] Hit target ≥ 24px desktop, ≥ 44px on mobile (expand with a pseudo-element if the visual is smaller).
- [ ] Icon-only controls require `aria-label` (enforce in types when possible).
- [ ] Form fields: label association, `aria-describedby`, `aria-invalid`; mobile input font ≥ 16px.
- [ ] Animations respect `motion-reduce:`.
- [ ] Colour contrast meets WCAG AA for text on every variant, including disabled readability.

## Provenance & docs
- [ ] Anything taken from a legacy/reference prototype is layout/CSS intent only, re-expressed in tokens.
- [ ] If the project has a component showcase page, it covers every variant × size × state, desktop and mobile.
