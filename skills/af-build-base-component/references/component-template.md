# Component template

Paths in the code blocks below are illustrative (a common Tailwind v4 + tailwind-variants layout) — use the project's actual locations, discovered per Step 2 of the main skill.

## Shared merge config (set up once)

```ts
// src/lib/tw-merge-config.ts — single source for cn() and tv()
export const twMergeConfig = {
  extend: {
    classGroups: {
      // keep in sync with the type scale in @theme
      'font-size': [{ text: ['title-1', 'title-2', 'title-3', 'body-1', 'body-2', 'body-3'] }],
    },
  },
};
```

```ts
// src/lib/tv.ts
import { createTV } from 'tailwind-variants';
import { twMergeConfig } from './tw-merge-config';
export const tv = createTV({ twMergeConfig });
export type { VariantProps } from 'tailwind-variants';
```

`cn.ts` uses `extendTailwindMerge(twMergeConfig)`. Check the option name against the installed tailwind-variants major version.

## Single-element component

```tsx
// src/components/ui/Button.tsx
import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { tv, type VariantProps } from '@/lib/tv';

// 1. Styles
export const buttonStyles = tv({
  base: [
    'inline-flex items-center justify-center gap-2 rounded-md text-body-2 font-medium transition-colors',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
    'disabled:pointer-events-none disabled:bg-disabled disabled:text-on-disabled',
    'motion-reduce:transition-none',
  ],
  variants: {
    variant: {
      primary: 'bg-primary text-on-primary hover:bg-primary-hover',
      primaryDark: 'bg-primary-dark text-on-primary',
      primaryFlat: 'bg-transparent text-primary hover:bg-primary-subtle',
    },
    size: { sm: 'h-8 px-3', md: 'h-10 px-4', lg: 'h-12 px-5 text-body-1' },
    fullWidth: { true: 'w-full' },
  },
  compoundVariants: [{ variant: 'primaryFlat', size: 'sm', class: 'px-2' }],
  defaultVariants: { variant: 'primary', size: 'md' },
});

// 2. Types
export interface ButtonProps
  extends Omit<ComponentPropsWithoutRef<'button'>, 'color'>,
    VariantProps<typeof buttonStyles> {}

// 3. Component
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant, size, fullWidth, className, type = 'button', ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={buttonStyles({ variant, size, fullWidth, className })}
      {...props}
    />
  ),
);
Button.displayName = 'Button';
```

Token names above are illustrative — use the real ones from the project's stylesheet.

Export `buttonStyles` so a router `Link` or `<a>` can look like a button without nesting interactive elements.

## Multi-part component (slots)

```tsx
export const checkboxStyles = tv({
  slots: {
    root: 'inline-flex items-center gap-2',
    box: 'size-5 rounded-sm border border-border aria-checked:bg-primary aria-invalid:border-danger',
    label: 'text-body-2 text-foreground',
    hint: 'text-body-3 text-muted',
  },
  variants: {
    size: { sm: { box: 'size-4', label: 'text-body-3' }, md: {} },
  },
  defaultVariants: { size: 'md' },
});

const { root, box, label } = checkboxStyles({ size });
// <div className={root({ className })}> ... <span className={box()} /> ...
```

## Form-field defaults

- `useId()` for `id`; wire `<label htmlFor>`, `aria-describedby` → hint/error, `aria-invalid` when in error.
- Input font size on mobile must be ≥ 16px (check the mobile type-scale override) so iOS Safari does not zoom on focus.

## React 19 note

In React 19 `ref` is a normal prop and `forwardRef` is optional. Keep `forwardRef` until the project is on React 19, then migrate all components together, not one at a time.
