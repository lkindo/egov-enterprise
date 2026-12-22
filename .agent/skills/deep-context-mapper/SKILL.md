---
name: deep-context-mapper
description: 여러 모듈·DB·DTO 계약에 걸친 변경을 설계하기 전에 쓴다 — 관련 모듈 구조, 물리 스키마, DTO 계약, 거버넌스 원본을 근거와 함께 지도로 만든다.
version: 1.1.0
---

# Deep Context Mapper

Map only the consumers and contracts that can affect the requested change. Current files, manifests, schema metadata and executable checks are authoritative; a large context window is not evidence that the whole repository was read.

## What to map

- **Modules.** Start from the build settings (`settings.gradle`, `frontend/package.json`) and follow the actual callers and dependencies of the code you will change.
- **Physical schema.** When the change touches tables, columns or their mappings, query `information_schema` and the metadata tables (`meta_standard_words`, `meta_standard_domains`, `meta_standard_terms`) with the read-only bridge (`node --env-file=.env .agent/scripts/db-bridge.js`; drop `--env-file` when the `DB_*` values are already in the environment). Confirm lowercase physical names and types before writing JPA mappings or Flyway SQL; H2 and remembered schema details are not evidence.
- **API contract.** `Java DTO -> Controller/OpenAPI -> api-docs.json -> generated types/schemas -> frontend consumer`. Entities are not exposed, so a changed field reaches clients through the DTO that carries it — and also through every query, count, sort and status check that reads it, even when no DTO names the field. Trace both. For regeneration and drift checks follow [the API documentation guide](../../../docs/03-guides/api-documentation-guide.md).
- **Rules.** The evidence guardrails in `AGENTS.md` and the constitution articles that govern the touched layer.

## What to hand over

Keep the map in the task response or PR evidence: affected tables with the query that confirmed them, entity/DTO/controller/consumer paths, the articles checked, and what you did not verify. Do not create a repository session journal; promote only durable, source-backed facts through the shared-memory rules in `AGENTS.md`.
