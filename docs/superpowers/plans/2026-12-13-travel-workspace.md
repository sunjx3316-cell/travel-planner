# Travel workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Shorten the map → itinerary flow with four destinations.
**Architecture:** Keep the current FastAPI and vanilla JS shell. Serve a lightweight same-origin discovery index and use native ECharts layers.
**Tech Stack:** FastAPI, SQLite, ECharts, CSS, plain JS.
**Spec:** docs/superpowers/specs/2026-12-13-travel-workspace-design.md

## Global Constraints
No production data edits, no external APIs for UI tests, no release; preserve existing drafts, rights gates and offline modes.

## Review Focus
- Visitor cannot see local-only image URLs.
- Missing image must not take down search.
- Returning from details restores the relevant list.
- Edited days override a prior recommendation.
- A prior final itinerary must not supply the destination for a new plan.

---

### Task 1: Discovery and unified workspace
**Files:** backend/app/routers/cities.py, frontend/index.html, frontend/css/workspace.css, frontend/js/app.js, frontend/js/explore.js, frontend/js/rail.js, frontend/js/workshop.js, frontend/service-worker.js, backend/tests/test_discovery.py, scripts/test_workspace.cjs
**Interfaces:** GET /api/discovery returns compact spot rows with permitted media; switchTab(name) selects the correct primary group, TravelRail.open consumes current trip settings.
- [x] Test owner and visitor responses, missing photos, filter and return behavior, days and rail prefill.
- [x] Run node scripts/test_workspace.cjs and pytest backend/tests/test_discovery.py; expect missing discovery and workspace contracts.
- [x] Implement discovery, four destinations, unified preferences, handoff, workshop and timeline. Update shell cache assets.
- [x] Run node scripts/test_workspace.cjs, existing scripts/test_* JS, node --test scripts/rail-tests/*.test.mjs and backend/tests; expect green. Exercise real local browser flows at desktop and phone widths against a separate test DB.
- [x] Commit only task files locally on codex/travel-workspace-ui; preview in a separate origin.
