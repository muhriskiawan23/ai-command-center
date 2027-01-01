# BOR AI UI/UX and motion audit — 2026-12-28
Status: source-only audit of core workspace; not a full browser or module audit. No runtime changes or tests executed.

## Evidence
Reviewed public/index.html (blob 2aedb437af61cc9eb59f8ac1a91449e159a9cea5), public/app.css (fa369a6a575b0fdc072152065554584a98f64ca1), public/workspace.css (d06695fabe48bd667677e71b4489d0451fd403b3), public/app.js (03298aa16b785f8ecbf8237f5dc60a57802ade4e), public/workspace.js and public/workspace-theme.js. Review focused on shell, chat, composer, drawer and theme. Revalidate against current head before implementation.

## Findings
| ID | Evidence | Assessment | Priority |
|---|---|---|---|
| A01 | index.html 14–15; workspace.css 2–3, 544–590; app.css 1,343–365 | Multiple generations of component/theme rules; consolidate only after computed-style and screenshot baselines. Later shell rules override earlier sidebar/new-chat gradients. | High |
| A02 | app.css 11–12; workspace.css 79,114,487 | Motion durations/easing distributed across rules; introduce semantic tokens without broad transition:all. | High |
| A03 | app.js 1728–1752 | Drawer transform is animated but backdrop hidden immediately on close; browser history, inert and focus restoration already implemented. Verify rapid toggle/back/escape; preserve history contract. | High |
| A04 | app.js 106–142 | Streaming already uses rAF and text nodes with scroll-follow protection. Scroll geometry reads around writes may incur layout cost; profile before changing. workspace.css 541 disables implicit smooth scrolling and anchoring intentionally. | High |
| A05 | app.js 154–170 | Final matching tail can animate up to roughly 1.9s; test perceived completion latency and cancel behavior. Preserve canonical answer and reduced-motion bypass. | High |
| A06 | app.js 201–208,2992; index.html 5 | Composer uses visualViewport and dynamic sizing. Measure resize bursts and keyboard behavior on real iOS/Android. | Medium |
| A07 | workspace.css 193–227,240,536 | Some declared mobile controls are 34–40px; verify final computed hit areas and expand primary controls to 44px where practical. Short viewport hides composer tools; test alternatives. | Medium |
| A08 | workspace-theme.js 1–17 | Early theme application avoids unnecessary flash; preserve it. Theme transitions optional and must not animate every element. | Medium |
| A09 | app.css 123,285,305; workspace.css 252,365 | Backdrop blur may cost paint on mobile; profile, use solid fallback if needed. | Medium |
| A10 | index.html 18–20,425–436 | Several startup scripts including external OCR; measure network/CPU and evaluate lazy loading separately, preserving integrity/CSP and upload behavior. | Medium |

## Validation matrix
Capture baseline and after screenshots for light/dark at 320,390,768,1440 CSS px. Record drawer open/close/reversal, browser Back, keyboard focus, menu and dialog transitions, chat streaming while reading older messages, stop/cancel, long Markdown, composer resize and keyboard, upload, theme and navigation. Test reduced motion, zoom and short landscape viewport. Use Chromium and WebKit Playwright plus real iOS Safari and Android when available; emulation is not real-device evidence. Profile frame timing, long tasks and layout, and measure field Core Web Vitals separately if available. No live AI calls needed for deterministic mocked streaming tests. Audit authenticated modules, Library, Tasks, settings, billing and landing pages in a subsequent pass.

## Proposed implementation order
1. Baseline screenshots, traces and regression tests; confirm existing CI.
2. Three visual prototypes using identical content, then owner selects direction.
3. Semantic motion tokens and drawer/backdrop continuity, preserving focus/history/reduced motion.
4. Composer and streaming performance only where measurements justify changes.
5. Theme, menus, dialogs and remaining modules; visual token consolidation in small PRs.
6. Device validation and owner-approved release.

No merge/deploy, backend, billing, quota, auth, storage or dependency changes authorized by this report. External skill review remains outstanding.
