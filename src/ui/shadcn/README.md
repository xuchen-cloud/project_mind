# shadcn/ui in Project Mind

This directory contains locally owned React/TypeScript source adapted from the
[official shadcn/ui new-york-v4 registry](https://ui.shadcn.com/r/styles/new-york-v4/button.json),
licensed under [MIT](LICENSE.md). It is an implementation layer, not a second
application or a bundled component library.

Installed recipes: `button`, `input`, `badge`, `tabs`, `toggle`, `toggle-group`,
`checkbox`, `textarea`, and `tooltip`. Each recipe comes from the corresponding
`https://ui.shadcn.com/r/styles/new-york-v4/{name}.json` registry entry. Keep this
license when updating or copying the recipes.

## Product adaptation

- Preserve the official React prop contracts, CVA variants, Slot composition,
  Radix state/keyboard semantics, refs and `data-slot` identifiers.
- Use individual `@radix-ui/react-*` packages, rather than the umbrella package.
- Move the recipes' presentation into `shadcn.css` in `@layer components`, scoped
  to `.mind-modern`. CVA emits explicit visual and size classes. Existing utility
  classes and business CSS remain able to specify dimensions and layout.
- Map the default shadcn CSS variables onto `src/styles/tokens.css`. The product
  keeps its compact 28/32 px controls, system font, blue interaction accent and
  light/dark preference. No global reset or animation package is installed.
- `utils.ts` uses `clsx` and a configured `tailwind-merge`: the product's
  `text-ui`, `text-body`, etc. are font sizes, not text colors.
- `Button variant="layout" size="layout"` shares disabled/focus/opacity feedback
  while leaving geometry, color and content alignment to its owner. `Input
  data-appearance="layout"` (also supported by Textarea) similarly leaves the existing input geometry intact.
- The Todo checkbox retains a 20 × 24 px hit area, a 16 × 16 px indicator and the
  same blue selected state as its subtasks. Its controlled callback still invokes
  the existing status transition; it does not manage business state.

`src/ui/components` is the stable application API. Its Button, IconButton,
ToolbarButton, TextField, SearchField, StatusBadge, SidebarTabs and SingleChoice
compose these recipes. Settings navigation and select triggers reuse the same
button recipe. IconButton and ToolbarButton use the tooltip recipe in modern
mode and keep native titles in classic mode. Menu triggers show hover hints only,
so restoring focus from a menu cannot add an extra Escape dismissal layer.

The application Dialog and ActionContextMenu retain their established nested
portal, inert, focus restoration, scrolling and dismissal controllers. Their
shells share the shadcn theme and component semantics; replacing those controllers
would change interaction contracts unrelated to this migration. DSH keeps its
upstream components and theme bridge, and Office/web/editor content keeps its
own document formatting.

## Adding or updating a recipe

`components.json`, the TypeScript `@/*` path and the Vite alias support the shadcn
CLI. Install only a recipe that has a real caller, for example
`npx shadcn@latest add separator`. Inspect the generated diff, use individual
Radix imports, adapt presentation to the scoped token stylesheet, preserve the
license, and verify the caller's keyboard, classic and dark-theme behavior.
Do not overwrite the product adapters or add a second preflight/theme reset.
