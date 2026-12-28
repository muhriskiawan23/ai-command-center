---
name: bor-design-engineering
description: Design and review BOR AI web interfaces for distinctive visual identity, native-like fluid interactions, accessibility and measured performance. Read before any frontend change.
version: 1.0.0
---

# BOR Design Engineering — Native Fluid Experience

Status: proposed design policy, not an implementation or verified performance report.

## 1. Product intent
Human-crafted, native-like, fluid, fast, distinctive. Borrow principles of clarity, continuity and direct manipulation from Apple, not its branding, proprietary fonts or exact interface. Preserve BOR's original logo and product identity. Design for actual user tasks, not decorative screenshots.

## 2. Workflow
Read public/index.html, public/app.css, public/workspace.css, relevant scripts and tests at the current revision. Trace the cascade and event/state ownership before editing. Capture baseline screenshots and interaction traces. Identify concrete issues with file references and reproduction steps. Explore three distinct visual directions using the same real content and states; obtain owner approval before choosing final tokens or changing production UI. Implement in small reversible PRs. Review visual and functional evidence before merge; deploy only with explicit release approval.

## 3. Visual intelligence and anti-patterns
- Establish semantic tokens for surface, text, border, accent, danger, focus, spacing, radius, type and elevation. Use existing theme hooks; do not create competing token systems.
- Prefer a single recognizable accent, neutral surfaces, intentional hierarchy, readable text and whitespace. Preserve the logo. Do not use arbitrary purple gradients, decorative glow, excessive cards, nested pills, glass everywhere, generic hero copy or decorative icons.
- Use a system font stack, clear type scale and comfortable reading width (initial target 65–80 characters for prose). Use consistent SVG icon family. No external font dependency without approval.
- Start with spacing increments 4/8/12/16/24/32 px and role-based radii 6/10/16 px; these are provisional, not mandatory final branding. Use borders before shadows; reserve elevation for overlapping surfaces.
- Design light/dark together. Provide explicit empty, loading, error, disabled, selected, hover, focus and pressed states. Keep Indonesian and English labels consistent with localization conventions.

## 4. Motion engineering
Motion communicates cause, hierarchy and continuity. Input feedback must be immediate; never delay business actions for animation.
Provisional tokens: press 90ms, hover 120ms, menu 180ms, panel 240ms, drawer 280ms. Entry easing cubic-bezier(.2,.8,.2,1), exit cubic-bezier(.4,0,1,1). Tune with device evidence; avoid bounce for routine actions.
Prefer opacity and transform; never transition all. Avoid continuous blur, large animated shadows, expensive filters and layout animation unless profiled. Use CSS first, Web Animations API for interruptible motion where necessary, and feature-detected View Transition API only as progressive enhancement. No new runtime dependency without approval.
Allow interruption and reversal; cancel obsolete animations on rapid toggles. Keep focus, hidden/inert state and accessibility tree synchronized; do not rely solely on transitionend. Restore focus on dialog close. Keep scroll and keyboard behavior independent of motion. Respect prefers-reduced-motion, including JS and smooth scrolling; disable nonessential motion without hiding content.
For streaming chat, batch rendering when justified, avoid per-token entrance animations and repeated forced layout, preserve selection and scroll anchor, follow latest only when user is already near bottom, and keep stop/cancel immediately usable. Measure rather than assume bottlenecks.

## 5. Interaction and mobile
Use semantic controls and native dialog/details where appropriate; preserve existing IDs and contracts unless migration is explicitly tested. Hover is optional enhancement, never the only way to access an action. Target 44x44 CSS px for primary touch controls. Support keyboard, Escape, visible focus, accessible names and logical focus order.
Use dynamic viewport and safe-area handling with fallbacks. Test keyboard open/close, rotation, long conversations, upload progress, narrow widths, zoom and text scaling. Keep composer accessible without obscuring content. Gesture shortcuts must have visible alternatives and must not hijack browser navigation or scrolling. Avoid artificial scroll smoothing and fake loading delays.

## 6. Accessibility and performance
Target WCAG 2.2 AA; contrast 4.5:1 for normal text, 3:1 for large text and relevant UI boundaries. Test keyboard and screen reader behavior manually in addition to automated checks. Do not announce every streamed token.
Targets, not claims: INP <=200ms, LCP <=2.5s, CLS <=0.1 at field p75 where data exists. Profile representative interactions on mid-range mobile, desktop and Safari; target 60fps where supported (16.7ms frame budget), adapt to higher refresh rates without promising them. Record device/browser, scenario, baseline, after measurements and limitations. Lab results are not field INP. Avoid unnecessary runtime bytes and AI calls.

## 7. Quality gate
For each PR provide scope, before/after screenshots (light/dark, desktop/mobile), interaction recording or trace, accessibility findings, regression tests and remaining limitations. Test Chromium and WebKit using existing Playwright setup; real iOS Safari and Android testing are separate and must not be claimed from emulation. Include 320/390/768/1440 CSS px layouts, reduced motion, keyboard, rapid open/close, guest and authenticated flows as applicable. Preserve chat, streaming/cancel, uploads, history, theme, settings and module navigation. Run npm test, npm run check and relevant npm run test:e2e tests when available; report exact outcomes and skipped tests. Do not claim success without evidence. No horizontal overflow except intentional content regions (e.g. code/table).
Never change backend, auth, billing, quotas, storage, security policy or API semantics in a visual-only PR. Do not remove functionality or silently change copy with legal/privacy implications. No merge/deploy without approval.

## 8. Initial audit leads (not verified runtime defects)
At initial source review, public/index.html loads app.css then workspace.css. Both define theme and component styles. Inspect overrides and hard-coded legacy colors before token consolidation. workspace.css includes sidebar radial glow and gradient/shadow on New Chat; evaluate simpler alternatives in prototypes. app.css includes global conversation smooth scrolling; inspect streaming and reduced-motion behavior before changing it. Existing SVG icons, theme hooks, dynamic viewport and native dialogs are foundations to retain. Verify current revision before relying on these observations.

## 9. External reading
References for future review, not installed skills or copied instructions:
- https://github.com/pbakaus/impeccable
- https://github.com/nextlevelbuilder/ui-ux-pro-max-skill
- https://github.com/emilkowalski/skills
- https://developer.apple.com/design/human-interface-guidelines/
- https://web.dev/vitals/
Review upstream licenses, current content and compatibility before importing anything. Do not execute third-party install scripts automatically.

## 10. ChatGPT / Claude usage
Provide this file as context at the start of every frontend task (upload to Project or attach/paste in chat if repository access is unavailable). Ask the assistant to identify the revision, relevant sections, scope and evidence. This Markdown file is a portable instruction guide, not an automatically installed or enforced agent capability. Keep the repository version canonical.
