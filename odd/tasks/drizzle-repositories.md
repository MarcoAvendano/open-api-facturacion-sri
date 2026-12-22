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
- S7: "comitea y lanza el patron para validar y luego ir paso a paso migrando cada modulo".

## Tasks

- [x] T1 (S7) Commit pending work as the base. Inline.
- [x] T2 (S1-S5) Foundation: dependencies, 30-table schema, `orm`, real-Postgres test harness. Inline.
- [x] T3 (S1, S3, S7) `auth` repository, the template. Inline. Pause here for validation.
- [x] T3b (S8) `<Tabla>Select`, `<Tabla>Insert`, `<Tabla>Update` types for the 30 tables. Inline.
- [x] T4 `tenants` and `catalogos` (admin and validator).
- [x] T5 `webhooks` and `audit`.
- [x] T6 `emisores`, `certificate`, `xml-signer`.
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
