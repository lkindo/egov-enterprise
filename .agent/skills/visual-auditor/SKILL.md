---
name: visual-auditor
description: 화면 변경을 마무리하기 전에 렌더 결과를 확인할 때 쓴다 — 반응형 구간·상호작용 상태·접근성·디자인 시스템 계약을 도구 중립으로 검토한다.
version: 1.1.0
---

# Visual Auditor Skill

**Use this skill when:** Building or refactoring web pages, verifying frontend UI components, testing responsive layouts, or auditing the project design system and accessibility requirements.

---

## 1. Core Objectives

Verify that the rendered interface is usable, responsive, accessible, and consistent with the repository's frontend constitution and design tokens. DOM assertions and screenshots complement one another; neither alone proves full correctness.

---

## 2. Real-Time Verification Flow

### Phase 1: Environment Readiness
Resolve the app URL and startup command from current project configuration. Do not kill unrelated processes or assume a port; inspect ownership. In this repository, interact only with the isolated stack that [verify-app](../verify-app/SKILL.md) brings up — `npm run dev` loads `.env` and can reach the shared DB, where interaction states would write data (AGENTS.md safety boundary). Reading an already-running page without changing data is fine; anything that submits, toggles or saves goes through verify-app.

### Phase 2: Capture
Use an available browser-capable tool or the repository's Playwright setup. Capture representative desktop, tablet, and mobile widths; test keyboard focus, zoom/reflow, light/dark themes, reduced motion, and relevant interaction states.

### Phase 3: Visual Inspection Checklist
Evaluate the rendered evidence against these core constraints:

#### 1. Typography & Information Hierarchy
* Use the project's declared font and semantic typography tokens; do not introduce a new font family by preference.
* Headings, landmarks, labels, and reading order must communicate the intended hierarchy.

#### 2. Tokens, Contrast & Themes
* Use semantic color/spacing tokens and preserve existing product identity.
* Verify text, controls, focus indicators, and status colors in light and dark themes; decorative gradients or glass effects are optional, not a requirement.

#### 3. Motion, Interaction & Responsiveness
* Verify keyboard-visible focus and interaction feedback without requiring `transition: all`; reduced-motion mode must disable nonessential motion according to the frontend constitution.
* Check narrow and wide layouts for clipping, horizontal overflow, obscured controls, and touch-target regressions.

---

## 3. Report

After completing the audit, return the report in the current task/PR evidence or an ignored test-artifact directory. Do not create a repository session journal; promote only durable, source-backed facts through the shared-memory rules in `AGENTS.md`.

Report the audited URL and state, the evidence files (screenshots, trace), what you checked at each width and theme, each defect with its element and visible symptom, the fix, and what you did not check.

---

## 4. Common Anti-Patterns to Avoid

* **Relying solely on "PASS" test runner logs**: A Playwright test might pass even if the primary login button is misaligned or has raw black-on-white fallback borders.
* **Mouse-only review**: Hover screenshots do not prove keyboard, touch, or screen-reader usability.
* **Preference-driven redesign**: Do not add gradients, glassmorphism, animation, fonts, or imagery unless the task and existing design system support them.

---
