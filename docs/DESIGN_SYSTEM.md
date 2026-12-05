# Wana Design System Contract (Astryx + Editorial Intelligence)

Every screen in Wana (`~/dev/la-iguana/app`) follows this contract so a campaign analyst can understand what happened in the last days, spot an incoming risk, and take the next action in under 3 minutes without training.

## 1. Visual Philosophy (Stripe + Apple + Paper)
- **Stripe (Information clarity):** Show what changed vs. prior days (deltas, trends, rank). Use flat `1px` hairline tables and compact telemetry strips. Never stack decorative KPI boxes or drop shadows.
- **Apple (Visual gaze path & dark-cockpit rule):** Give each screen one clear focal point, strict `4px/8px` spacing, calm neutral surfaces (`#fff` and `#FAFBF9`), and at most 3 text sizes (`18–20px` title, `14px` body, `12px` metadata) with `tabular-nums`. Keep 90% of the UI neutral; use color only for active risks, anomalies, or primary actions.
- **Paper (Self-evident use):** Every control, filter, and risk row must state its next action clearly. Pair active risks and alerts with direct links or buttons (review mentions, open figure, assign/resolve alert, open source).

## 2. Layout & Surface Rules
- **Full-bleed workspace:** Primary work screens (`Menciones`, `Alertas`, `Figuras`, `Resumen`, `Panorama`) use full-bleed edge-to-edge framing (`max-width: none; padding: 0; gap: 0; background: #fff; min-height: calc(100vh - 49px)`) with a slim `48px` top command bar (`.m-bar` pattern) and `1px solid var(--div)` dividers.
- **No card soup:** Do not wrap every metric or list in rounded floating white cards with shadows. Use `1px` hairline rules and flat subtle background tint (`#FAFBF9` for secondary/detail panes, `#EEF5EF` for active selection).
- **One focal toolbar:** Collapse multi-filter controls into one Astryx `DropdownMenu` (`Filtrar`) with `DropdownMenuSubMenu` flyouts, plus an Astryx `TextInput` (`startIcon="search"`) when searching a list. Show active filters as compact dismissible chips only when selected.

## 3. Approved Astryx Components (`@astryxdesign/core`)
- **Primary & secondary actions:** `Button` (`@astryxdesign/core/Button`). Wrap primary buttons in `<span className="wana-primary-btn">` so they inherit Wana forest green (`#285A32`).
- **Mode / status switchers:** `SegmentedControl` + `SegmentedControlItem` (`@astryxdesign/core/SegmentedControl`, `size="sm"`).
- **Repeated row status:** `StatusDot` (`@astryxdesign/core/StatusDot`) paired with plain text (`success`, `neutral`, `warning`, `error`). Never spam colored badges on every row.
- **Rare high-attention tags:** `Badge` (`@astryxdesign/core/Badge`) ONLY for active risks, `Alta` severity, `Pendiente`, `Sin guardar`, or `Manual`.
- **Search & forms:** `TextInput` (`startIcon="search"`, `isLabelHidden`), `TextArea`, `Divider`, `DropdownMenu` (`DropdownMenuSubMenu`, `DropdownMenuCheckboxItem`, `DropdownMenuItem`), `EmptyState`.

## 4. Non-Negotiable Engineering Rules
- Never hardcode or invent campaign data. Read from Supabase hooks (`useTabla`, `useCampana`, `useCampanas`, `useRol`).
- Preserve all existing Supabase writes, URL search-param state (`useSearchParams`), empty-campaign handling, and `Cliente` role privacy (`notas_internas` hidden from `Cliente`).
- Scope all page-specific CSS under `.pg-<pantalla>` so screens never collide.
- Verify `npm run build` (`tsc --noEmit && vite build`) passes with `0` errors.
