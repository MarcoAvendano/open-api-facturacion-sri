# Integraciones: tenant API keys

Tenant ADMIN users create private API keys; external systems call the API with `X-API-Key` instead of a JWT.
Branch: `feat/integraciones-api-keys`. Inline, one commit per task. Checks: `pnpm test`, `pnpm run test:db`, `pnpm run test:e2e`, `pnpm run build`, ESLint.

## Specs

- S1: "un nuevo modulo de integraciones para que el usario admin de un tenant pueda crear api keys privadas que luego el usuario podra usar para conectarse a nuestra api sin pedirle access token". Table `api_keys`; only the SHA-256 of the key is stored. `init.sql` and `schema.ts` match, and an upgrade SQL gives an existing database the same table.
- S2: Key format `sk_test_` (ambiente 1) or `sk_live_` (ambiente 2) plus 32 random bytes in base64url. The secret is returned once, on creation; list and revoke never return it or its hash.
- S3: `POST /integraciones/api-keys`, `GET /integraciones/api-keys`, `DELETE /integraciones/api-keys/:id`: only an ADMIN with an active tenant, only with JWT. Role and tenant are read from the database on the three routes. A key of another tenant, or already revoked, answers 404. `expiraAt` is optional and must be in the future (400).
- S4: `X-API-Key` authenticates as the key's tenant with rol USER. Malformed, unknown, revoked, expired, or inactive tenant: the same 401. `X-API-Key` together with `Authorization`: 401. Revocation is immediate (no cache). Last use is stored at most once per minute.
- S5: A key only enters routes marked `@AllowApiKey()`; any other non-public route answers 403. Allowed ("Acceso completo a facturación"): emit (5), preview, validar, list, detail, XML, RIDE, autorizar, verificar, reintentar, anular, cancellation requests (create, answer, read), catalog reads, emisores reads. Closed: users, tenants, certificates, webhooks, catalog admin, `/sri/sincronizar`, bulk cancel, debug, and the keys themselves.
- S6: "Sí, sk_test_ y sk_live_". On emission a missing `ambiente` takes the key's, before queueing; a different one answers 403. Routes with a clave de acceso answer 403 when its ambiente differs. Lists return only the key's ambiente. A cancellation request of the other ambiente answers like one that does not exist.
- S7: "Todos los del tenant": existing tenant isolation applies unchanged.
- S8: In production, CORS accepts a request without `Origin` when it carries `X-API-Key`. Other rules do not change.
- S9: Audit: `usuario_id` stays NULL for keys (FK to `usuarios`); the id goes to `metadata.apiKeyId`.
- S10: Rate limit counts per key; JWT and public traffic still counts per IP.
- S11: Behavior with a JWT does not change on any route.

## Tasks

- [x] T1 (S1, S2, S4) Table, upgrade SQL, repository, service, database tests. Commit 56c7d6f.
- [x] T2 (S2, S3) Admin endpoints. Commit `feat(integraciones): add API key endpoints`.
- [x] T3 (S4-S11) Guard, allowed routes, ambiente, CORS, audit, rate limit. High risk: security. Commit `feat(integraciones): accept API keys on billing routes`.
- [x] T4 Docs, Postman collection, changelog. Commit `docs(integraciones): document API keys`.

## Log

- L1: "vamos a implementar un nuevo modulo de integraciones para que el usario admin de un tenant pueda crear api keys privadas que luego el usuario podra usar para conectarse a nuestra api sin pedirle access token. vamos a estructurar el plan paso a paso con todo lo que necesitaremos, empezando por el schema de base de datos, modulos repository, service, controllers y la logica de guardado y consumo de apis usando la secret key generada por nuestro sistema."
- L2: Answers: "Acceso completo a facturación"; "Todos los del tenant"; "Sí, sk_test_ y sk_live_".
- L3: Plan approved: "arranca".
- L4: Decision: a separate global `ApiKeyGuard` runs before `JwtAuthGuard`, which lets an already authenticated key through. JWT validation is untouched.
- L5: Forecast about 900 authored lines; ask for the PR shape only when publishing.
- L6: Slices so far: T1 (schema and service), T2 (endpoints), T3 (guard) and T4 (docs) are separate commits, each a possible PR.
- L7: T3 evidence: unit 1142/1142, database 208/208, build OK. `test:e2e` failed 45/45 before the change too. The compiled app ran with NODE_ENV=production on scratch PostgreSQL and Redis: create, use without Origin, other ambiente 403, closed routes 403, both headers 401, audit row, revoke then 401, secret not logged.
- L8: Older behavior that keys inherit, not changed (S7): `validateRucAccess` finds an emisor by RUC only, so a RUC registered in two tenants, or an emisor without tenant, is not isolated. Test and production share the sequentials.
- L9: Independent verify of 56c7d6f..75926c8: S1, S2, S4-S11 pass; S3 failed narrowly (list and revoke trusted the JWT role). Fixed in `fix(integraciones): check the ADMIN on every API key route`, with its tests.
- L10: Native review of 3ea1d0f..b5d169d (risk, reliability): approved. Three non-blocking notes left as later work: rejected keys are not rate limited; no service-level test for the list `ambiente` filter (`listarComprobantes` spreads its filters into the repository call); the access HTTP test runs without ValidationPipe.
- L11: The isolation gap of L8 is closed by branch `fix/ruc-unico-por-tenant` (unique RUC, emisores without tenant only for SUPERADMIN), merged here. Publish that branch first. Shared sequentials remain.
