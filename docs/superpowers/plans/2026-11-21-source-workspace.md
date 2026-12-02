# Source workspace implementation plan

This is the completed plan for 2026-11-21. See the [README](../../../README.md) and [design](../../DESIGN.md) for the current article directory and source management.

**Goal** Build a browsable source directory and a sustainable workflow from source operations to item evidence and decision records.

**Architecture** The React app deploys independently from Fastify and PostgreSQL. The HTTP contract defines the boundary. The existing background scheduler, collectors, and MCP integration keep owning collection. Group and format hints orient readers at the source level, while topic and provenance belong to evidence.

**Stack** TypeScript, React, Vite, Fastify, PostgreSQL. Use the existing repository, request validation and migration runner.

| Ownership | Files | Verification |
| --- | --- | --- |
| Source directory | `src/workspace/sources.ts`, `src/engine/impl.ts` collection writes, migration 0003 | Pending and imported source status, disabled idempotent import, manual preview and summaries |
| Evidence and decisions | `src/workspace/evidence.ts`, migration 0004 | Evidence survives refresh, cases require two distinct materials, missing results remain optional |
| Browser app | `web/` | Source filters, item search, evidence editing and decision linking from API responses |
| Integration | `src/server.ts`, item query contract, documentation, Compose | Backend tests, frontend build and browser workflows with temporary PostgreSQL |

- [x] Verify the source, item, evidence and decision contracts with automated tests.
- [x] Connect both deployable applications through the HTTP proxy. Development and the compiled frontend were exercised against PostgreSQL. Docker Compose configuration was validated.
- [x] Run the browser workflow for importing and inspecting sources, then search and link two pieces of evidence.
