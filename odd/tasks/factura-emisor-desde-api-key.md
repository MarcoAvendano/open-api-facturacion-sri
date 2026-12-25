# Factura con el emisor de la API key

Lets a system with an API key issue facturas without configuring the issuer, and recover pending ones. Consumer: don-rupa (`odd/tasks/sri-invoicing.md` there).
Branch: `feat/catalogo-api` (current; no new branches, no push).

## Specs

- **S1 Emisor from the key.** User: "El sistema de facturacion ya configura previamente un emisor que se relaciona a traves del api key, no necesitamos configurarlo aca." In `POST /sri/emitir/factura`, with an API key, `emisor` is optional. When omitted, the API completes every issuer field from the tenant's active issuer, and the establishment (with its address as `dirEstablecimiento`) and emission point from its only active emission point (of an active establishment).
  - No issuer, no active point, or more than one: 422 (the request is fine, the account is not) with a clear Spanish message, nothing issued, no sequence consumed. With several points the message asks to send `emisor`.
  - Sending `emisor` keeps working exactly as today, with key or JWT. With JWT, omitting it is still a 400 validation error.
- **S2 Idempotency holds.** With `emisor` omitted, repeating the same body with the same `referenciaExterna` is the same request even if the issuer data was edited in between; uniqueness stays per issuer, environment and type. Tenant and environment checks still apply. Sync and queued emission both work.
- **S3 SRI timeout.** `SRI_RECEPCION_TIMEOUT_MS` and `SRI_AUTORIZACION_TIMEOUT_MS` (already read by configuration, never used) really bound each SOAP call, including loading the WSDL. A reception timeout behaves as today's "no answer" (stored `PENDIENTE`); an authorization timeout behaves as today's failed authorization query.
- **S4 Refresh one pending document.** `POST /sri/comprobantes/:claveAcceso/sincronizar`, for JWT and API key with the same tenant/environment access checks as `/reintentar`: asks the SRI for the authorization and saves the result (state, dates, authorized XML, events) without resending the XML. When the SRI does not have the document it changes nothing and says so in the response. It reuses the logic of the existing bulk synchronization instead of duplicating it. An already `AUTORIZADO` document is returned unchanged.
- **S5 Docs.** Update `docs/integracion-api-key.md`, `docs/integraciones.md`, Swagger, `CHANGELOG.md` for S1-S4. Fix `docs/catalogos.md` (real routes are `/catalogos/*`, only the ones that exist) and `docs/configuracion.md` (the WSDL variables cannot be empty). Document: which fields count for `referenciaExterna` (the whole body), that an SRI connection failure can answer 500 and the same request must be repeated, `numDocModificado` digits 25-39 of `claveAcceso`, and that the API sends no email.

## Tasks

- [x] T1 Emisor from the API key (S1, S2) — worker — commit: the one that adds this file
- [x] T2 SOAP timeouts (S3) — worker — commit: 77e57b5
- [x] T3 Refresh one pending document (S4) — worker — commit: the one that adds this file
- [x] T4 Documentation (S5) — worker — commit: the one that adds this file

## Log

- L1 (user, verbatim): "El sistema de facturacion ya configura previamente un emisor que se relaciona a traves del api key, no necesitamos configurarlo aca."
- L2 (user choice): "Modificar la API de facturación": "La API completa el emisor desde la key; también agrego timeout al SRI y sincronización de pendientes. Autoriza cambios en open-api-facturacion-sri".
- L3 Independent verification of `589af06..02b9811`: S1-S5 met. Defect D1 (repeating `sincronizar` on a rejected document notified again) fixed with a test that failed first; a cross-tenant 403 test was added. Accepted: bulk sync over `AUTORIZADO` documents no longer repeats `comprobante.autorizado`.
- L4 The consumer must tell a wrong account from wrong data to never rebuild an invoice that may exist: the issuer resolution errors answer 422 instead of 400. JSON body limit raised to 1 MB: a 500-line factura exceeds Express's 100 KB.
