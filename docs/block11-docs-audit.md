# Block 11 API documentation audit

The generated OpenAPI 3.1 document includes the source health forecast and read-only node pool plan from the canonical route table. Both operations use the panel cookie security scheme and advertise the `/api/v1` alias. The generator intentionally does not infer request/response schemas from route summaries; operation responses are generic descriptions only.

Run `npm run api:docs` to regenerate `api-openapi.json` and its summary after route-table changes. Run `npm run api:docs:check` and `node --test tests/block11-docs-audit.test.mjs` to verify consistency and the no-invented-schema contract.
