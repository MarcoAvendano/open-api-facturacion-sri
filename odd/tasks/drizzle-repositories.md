# Drizzle repositories migration

Move every raw SQL call into one typed repository per module, on Drizzle ORM over the existing `pg` pool.
Branch: `refactor/drizzle-repositories`. Pause after T2 so the user can validate the pattern; then migrate module by module.

## Specs

- S1: "refactorizar las consultas a la base a traves del sevicio repository para usar drizzle orm y hacer typesafe las consultas". Path: Controller -> Service -> `<module>.repository.ts` -> `DatabaseService.orm` -> same pool. Repositories hold data access only; HTTP errors, bcrypt and business rules stay in services.
- S2: "migrar modularmente": Drizzle and `query()` coexist on one pool until T9; each module can be migrated and reverted alone.
- S3: Behavior is unchanged: response shapes, `snake_case` rows, `numeric` as string, timestamps as `Date`, 503 when there is no pool, slow-query logging.
- S4: `database/init.sql` stays the source of truth; the Drizzle schema is generated from it. No drizzle-kit migrations.
- S5: `error.code` checks keep working although Drizzle wraps errors (`error.cause.code`).
- S6: Sequential upsert stays atomic; mixed transactions share one `PoolClient`.
- S8: "es necesario crear helpers de select, insert y update por cada tabla para luego importar el tipo en repositorios o donde se necesite".
- S9: Module recipe for T5-T10. Templates: `src/modules/tenants/tenants.repository.ts`, `src/modules/catalogos/catalogos.repository.ts` and their services. Import row types from `src/database/schema.ts` (S8); never redeclare a row or use `any` for one. Text dates and numbers for `numeric` go through `pgInput`. Dynamic filters use `and(...)` with `undefined` for absent ones; dynamic updates treat only `undefined` as absent, `null` is written. No `orm.execute()` for rows. Repository tests go in `test/db/<name>.repository.db-spec.ts` and pass with `--randomize`. Unit specs mock the repository without losing assertions.
- S10: Equivalence proof per module: run the same public service calls (normal, boundary and database errors) against the previous code and the new code, each on a fresh database loaded from `init.sql`, and compare results, error class, code and message, and stored rows. Any difference is a defect.
- S11: Tenant isolation of events (L19a, L22). An event reaches a tenant only when its emisor is known to belong to that tenant; when the owner cannot be determined, fail closed. One shared resolver returns `{ emisorId, tenantId }` or nothing, in this order: `emisorId`; the stored comprobante with that `claveAcceso`; `emisorRuc`, or the RUC inside the clave de acceso (positions 11-23), only if exactly one emisor has it. A lookup error is logged and counts as unknown.
- S12: Webhooks. A webhook with a tenant receives only events of that tenant, and if it names an emisor, only that emisor's. A webhook without a tenant is global: it receives every event, or only its emisor's if it names one; an event with unknown owner reaches only global webhooks that name no emisor. Creating a webhook without a tenant is allowed only to SUPERADMIN; any other user without a tenant gets 403 and nothing is stored.
- S13: Realtime (SSE). `comprobante.*` and `certificado.*` events reach only connections of the owning tenant plus SUPERADMIN; with an unknown owner, only SUPERADMIN. `plantilla.*` events still reach everyone, since templates are shared. The data sent does not change.
- S14: Certificate ownership. For a non-SUPERADMIN user, a certificate file belongs to the tenant when an emisor of that tenant has it as `certificado_nombre`. `list-certs` returns only the tenant's files (totals and pagination included); `cert-info`, `validate-cert` and `delete-cert` answer 404 for any other file, with the same message as a missing file. A user without a tenant owns nothing. SUPERADMIN keeps full access.
- S15: Deleting clears only the emisores of the user's tenant (all of them for SUPERADMIN), and removes the file only when no emisor still references it. Linking updates only the emisor that was authorized, by id, not by RUC. For SUPERADMIN with several emisores sharing the RUC, the RUC identifies the certificate holder, so all are linked.
- S16: Uploading stores the file under a unique, unpredictable name that keeps the sanitized original as suffix and fits `certificado_nombre` (255), so it never replaces an existing file. If anything fails before linking (missing password or RUC, no access, invalid certificate), the new file is removed, no other file is touched, and the error keeps its own status (403 and 404 are not turned into 400). After a successful link, the previous file is removed if no emisor references it, so replaced private keys are not left behind; a failure there is only logged.
- S17: A deleted, replaced or relinked certificate stops signing at once, in every process: the signer reads the emisor's current certificate reference on each signature and uses its in-memory key only if that reference is unchanged.
- S7: "comitea y lanza el patron para validar y luego ir paso a paso migrando cada modulo".

## Tasks

- [x] T1 (S7) Commit pending work as the base. Inline.
- [x] T2 (S1-S5) Foundation: dependencies, 30-table schema, `orm`, real-Postgres test harness. Inline.
- [x] T3 (S1, S3, S7) `auth` repository, the template. Inline. Pause here for validation.
- [x] T3b (S8) `<Tabla>Select`, `<Tabla>Insert`, `<Tabla>Update` types for the 30 tables. Inline.
- [x] T4 `tenants` and `catalogos` (admin and validator).
- [x] T5 `webhooks` and `audit`.
- [x] T6 `emisores`, `certificate`, `xml-signer`.
- [x] T6b (S11-S13) Fix: tenant isolation of webhook and realtime events. Worker.
- [x] T6c (S14-S17) Fix: certificate ownership, storage and signer cache. Worker.
- [ ] T7 (S6) `puntos-emision`.
- [ ] T8 (S5) `sri` reads.
- [ ] T9 (S6) `sri` writes and loose SQL in its services.
- [ ] T10 Cleanup: remove `query()`, helpers and `PoolClient`; lint rule against `pg` outside `src/database/`.

## Log

- L1 (user): "vamos a trabajar en refactorizar las consultas a la base a traves del sevicio repository para usar drizzle orm y hacer typesafe las consultas, crea un plan para migrar modularmente"
- L2 (user, after the plan): "ok, comitea y lanza el patron para validar y luego ir paso a paso migrando cada modulo"
- L3 Baseline before the migration: 37 spec files pass, 8 fail: auth.controller, factura.service.emitir, guia-remision, nota-credito, nota-debito, retencion, sri-controller-consultas, sri-controller-emitir. ESLint reports 2021 existing problems.
- L4 To check in T9: `sri-repository` writes to `destinatarios_guia`, `detalles_guia` and `impuestos_doc_sustento`, which `init.sql` does not create.
- L5 T2: the schema was generated once with `drizzle-kit pull` and hand-fixed (`bytea`, array default). `drizzle-kit` is not kept as a dependency; `pnpm run test:db` compares the schema with `init.sql` instead.
- L6 T2 decisions: `DrizzleQueryError` puts SQL and params in `message`, and `AllExceptionsFilter` returns `message` to the client, so `drizzle-errors.ts` rethrows the native `pg` error (also satisfies S5). `date` columns use `localDate` because `pg` reads them at local midnight and Drizzle at UTC.
- L7 T3: `AuthRepository` holds the 9 auth queries. Evidence: `test:db` 14/14; unit suites identical to the L3 baseline; build and HTTP login/register/duplicate/refresh/profile checked against real PostgreSQL. Waiting for the user to validate the pattern before T4.
- L8 Native review of T2+T3 (`21c875f..d51757a`): approved, 3 non-blocking findings (serial db suite, temporary database cleanup on setup failure, loopback-only port in the docs), all fixed in the follow-up commit.
- L9 Independent verification of T2+T3: S1-S5 met, no defects; old and new AuthService gave identical results on the same database. Its 30-table parity test was added (`test:db` 17/17).
- L10 Rules for T4-T10: do not use `orm.execute()` for rows with dates (it returns strings). Before T7, make transactions log slow and failed queries, and confirm whether a failed `BEGIN` leaks the client in Drizzle 0.45.4.
- L11 (user): "1. ok el patron, pero es necesario crear helpers de select, insert y update por cada tabla para luego importar el tipo en repositorios o donde se necesite. 2. ok divide"
- L12 The base commit was split; the final tree is unchanged and `backup/drizzle-before-split` keeps the old history (hashes in L8 belong to it). `e1041a9` is exactly Prettier's output. `14ac494` swaps lockfiles and was checked by building and starting the Docker image. `14ac494..4934d00` passed native review; its only open doubt (Redis healthcheck without a password) was executed and reports healthy.
- L13 T4: `TenantsRepository`, `CatalogosRepository` (admin) and `CatalogosVigentesRepository` (validator, in `sri`). Evidence: `test:db` 28/28; 59 service calls (20 of them errors) gave identical output on the previous and new code; unit suites match L3; the full app boots and serves tenants and catalogos. `pgInput` sends text dates and numbers untouched, so PostgreSQL still rejects invalid dates; reuse it for `sri` writes.
- L14 Native review of T3b+T4 (`e7878e5..f09d354`): approved; its findings (null timestamps dropped from the JSON, an ordering test that did not check order) are fixed in the follow-up commit.
- L15 `test:db` files shared one database, so results depended on file order. Each file now runs on its own copy (`test/db/isolate.ts`); every file also passes alone.
- L16 (user, asked whether to pause per module or do webhooks, audit, emisores and certificate in a row, stopping before puntos-emision): "haslos seguidos"
- L17 T5 (`ebaa542`) and T6: equivalence 165 cases each, 0 differences; `test:db` 56/56 in random order; unit suites match L3; the full app boots. Not run: certificate endpoints and signer cache against real files, because the safety policy does not allow certificate files; that file handling code is unchanged and its queries are covered.
- L18 Drizzle traps found: `.limit()` drops negative values (use `pgRowCount`), and jsonb columns parse string values twice (select them through `sql<unknown>`).
- L19 Existing security problems, kept as they were and pending a user decision: (a) `findSubscribed` has no tenant condition, so webhooks without an emisor receive every tenant's events; (b) deleting a certificate clears it for every emisor with that file name, in any tenant; (c) linking a certificate updates every tenant's emisor with that RUC; (d) the certificate list shows other tenants' RUC and name; (e) deleting a certificate leaves it in the signer cache for up to 1 h.
- L20 Native review of T5 (`f09d354..ebaa542`) and T6 (`ebaa542..4b0fdce`): approved. Fixed after it: negative page limits in tenants and emisores were dropped by Drizzle instead of rejected (`pgRowCount`).
- L21 Independent verification of T6: met, 192 more calls with 0 differences; its two tenant isolation tests were added (`test:db` 60/60). L19 (a) is reachable by any authenticated user: creating a webhook without `emisorId` is enough.
- L22 (user): "corrige las fallas antes de continuar con T7". While exploring it: no comprobante event carries a tenant, so realtime (SSE) sends them to every connected user of every tenant; uploads are written under their original name before the access check, so they can overwrite or delete another tenant's certificate; `cert-info` and `validate-cert` have no ownership check. User decisions: webhooks without a tenant keep receiving everything but only SUPERADMIN can create them; fix realtime too; extend the certificate fix to upload, `cert-info` and `validate-cert` (the returned `fileName` changes).
- L23 `EmisoresService.create` already rejects a RUC that exists in any tenant, so duplicates can only come from outside the app.
- L24 T6b (`01eb8ae`) and T6c. Added after reviewing T6c: with unique names, replacing a certificate would have left the old private key on disk (end of S16).
- L25 Found while fixing, not changed and pending a user decision: (a) `POST` and `GET /sri/anulaciones/:id` have no access check, so any authenticated user with the id can accept a cancellation; (b) generated PDFs are served as static files without authentication; (c) a non-SUPERADMIN without a tenant can create an emisor in any tenant through `dto.tenantId`; (d) an emisor without a tenant is accessible to users of every tenant; (e) the signer finds the certificate by RUC only, which matters only if a RUC is duplicated outside the app. Webhooks already stored without a tenant stay global: check who created them.
- L26 Native review of T6b+T6c (`59be34f..d8135a9`): approved with 8 non-blocking findings. Fixed after it: a failed link now answers 500 and emits no event instead of 201 with a warning; the link statement returns the replaced names under a row lock, so concurrent uploads leave no orphan file; a delete finishes and emits its event even if the file cannot be removed; comprobante events reach SSE in emission order; an unresolved owner is logged with its identifiers. Left as is: a SUPERADMIN delete that affects several tenants notifies only SUPERADMIN.
- L27 Independent verification of `d8135a9` by attacking the real app: isolation of events and certificates held, with one blocker introduced by T6c. `validateRucAccess` accepted the user's own row of a duplicated RUC, but `sri` and the signer then search by RUC alone, so tenant A could read tenant B's comprobantes and use its sequentials. Fixed: `validateRucAccess` is back to its previous rule and only the certificate upload prefers the own row (`findCertificateHolder`). Also fixed: uploads stay in memory until access is validated, so a cut upload leaves no file; `certificado.eliminado` no longer sends the routing `tenantId`; path aliases such as `./x` answer 404 for everyone.
- L28 Native review of the corrections (`d8135a9..0d71c47`): approved. Fixed after it: SSE order is kept per comprobante, so one stalled lookup no longer holds every tenant's events; a disk failure on upload answers 500 without the server path; a failed cleanup never hides the original error.
