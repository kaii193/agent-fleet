# Wrapping Headless UI primitives

Headless UI v2 exposes state as data attributes on the rendered element: `data-focus`, `data-hover`, `data-active`, `data-selected`, `data-checked`, `data-open`, `data-disabled`, `data-invalid`. Style with Tailwind v4 data variants so classes stay static and `tv()` owns them.

```tsx
import { ComboboxOption } from '@headlessui/react';
import { tv } from '@/lib/tv';

const option = tv({
  base: 'px-3 py-2 text-body-2 cursor-default data-focus:bg-primary-subtle data-selected:font-medium data-disabled:opacity-50',
});

<ComboboxOption value={item} className={option()}>
  {children}
</ComboboxOption>;
```

Avoid render-prop classes (`className={({ focus }) => cn(...)}`): they bypass `tv()`, break merge ordering, and hide state from a component showcase's demos.

## Wrapper rules

- Expose the design-system API (`variant`, `size`, `label`, `errorMessage`, `options`, `value`, `onChange`), not Headless UI internals.
- Forward `ref` and remaining props to the primitive's root so callers keep native control.
- Use Headless UI's `Field`, `Label`, `Description` for labelling instead of manual `id` wiring where they fit.
- Use the `anchor` prop for floating panels (Listbox/Combobox/Menu/Popover) instead of custom positioning code.
- Transitions: use the `transition` prop with `data-closed:` / `data-enter:` / `data-leave:` variants and animation tokens from `@theme`; add `motion-reduce:` fallbacks.
- Never re-implement keyboard navigation, focus trapping, or ARIA roles that the primitive already provides.
