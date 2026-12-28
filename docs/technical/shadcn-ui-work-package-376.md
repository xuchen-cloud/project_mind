# shadcn/ui migration — Issue #376

Issue: [#376](https://github.com/xuchen-cloud/project_mind/issues/376).

Dependency: existing React 19, Tailwind v4, local layout/theme preferences and the
shared UI component contracts. The official shadcn/ui new-york-v4 source is
adapted locally with its MIT license; no standalone UI library is loaded.

Delivery: the modern application shares the shadcn theme, controls, compact
hierarchy and interaction states across the app shell, project/workspace home,
sidebars, record/file toolbars, planning/conversation hosts, Todo, settings and
shared dialogs/menus. Existing business controllers, state and layout ownership
remain in their current modules. Classic mode remains available.

Non-goals: migrating DSH's internal editor or upstream control implementations;
changing Office/web documents, Markdown/Record user typography, native platform
protocols, split ownership, drag ordering or data persistence.

Acceptance: real callers compose the shared shadcn primitives; explicit layouts
keep their geometry; light and dark remain readable; keyboard focus, disabled
controls, pointer interaction and reduced motion work; existing business state
and classic mode remain intact. Document content is not restyled as UI.

Verification scope: shared primitives (including Slot/ref/layout/class merging),
directory tab pointer/click/keyboard behavior, choices, Todo status callbacks,
settings selection/navigation and affected application integration. TypeScript,
UI standards, production build/bundle boundaries and independent desktop
acceptance are the final integration checks. The root implementation agent
records these final checks and release status; a component-stage pass is not
Issue completion.

Coverage and ownership:

| Area | Shared contract / implementation |
| --- | --- |
| Project/workspace home and sidebars | UI tokens, Button/layout, Input/layout, Tabs, SingleChoice; business owners retain list and drag controllers |
| Record, Markdown, file and Office viewers | Shared toolbar controls, menu/dialog shells, theme; viewer/editor document styles stay local |
| Conversation, history and planning windows | Shared controls and shell tokens; DSH theme bridge adapts upstream UI |
| Todo and subtasks | Shared toolbar/search, controlled Checkbox, existing status and completion animation controllers |
| Settings | Shared controls, button select triggers, toggles, native form theme, existing grouped selection/scrolling controllers |
| Dialogs, popovers and menus | Neutral theme, hierarchy, border/shadow/focus/state tokens; established portal and focus controllers |
| Tooltips | Official Tooltip recipe in modern shared icon and toolbar buttons; native titles in classic |
| Voice/system surfaces | Shared token/control coverage where application layout is active; platform-owned windows and native webviews retain platform ownership |

See [design-system.md](../design-system.md) and the
[recipe integration notes](../../src/ui/shadcn/README.md) for reuse and exceptions.
