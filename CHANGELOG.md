# Changelog

Todos los cambios notables del proyecto **Open API Facturación Electrónica SRI** se documentan en este archivo.

Este formato sigue el estándar [Keep a Changelog](https://keepachangelog.com/es/1.0.0/) y el proyecto adhiere al [Versionado Semántico](https://semver.org/lang/es/).

---

## [Sin publicar]

### Añadido

- **Factura con el emisor de la API key:** `emisor` es opcional en `POST /sri/emitir/factura` con API key; se completa con el emisor activo del tenant y su único punto de emisión activo. Con `referenciaExterna`, editar el emisor no cambia el pedido.
- **Sincronizar un comprobante:** `POST /sri/comprobantes/:claveAcceso/sincronizar` (JWT o API key) guarda la autorización del SRI sin reenviar el XML.
- **Módulo Integraciones:** el `ADMIN` de un tenant crea, lista y revoca API keys privadas (`sk_test_` y `sk_live_`) en `/integraciones/api-keys`. Un sistema externo las envía en `X-API-Key` para emitir, consultar y anular sin JWT. Ver [docs/integraciones.md](./docs/integraciones.md).
- **Actualización de base de datos:** las instalaciones existentes deben ejecutar `database/actualizaciones/api-keys.sql` antes de desplegar.
- **Administración:** `/admin/resumen` y `/admin/salud` dan los conteos y el estado de las dependencias al `SUPERADMIN`.
- **API keys:** el `SUPERADMIN` lista y revoca las de cualquier tenant en `/admin/api-keys`. No puede crearlas ni ver la key.
- El login y el registro no distinguen mayúsculas en el email.
- **Usuarios:** el `SUPERADMIN` lista usuarios y cambia su rol, tenant o estado en `/usuarios`.
- **Invitaciones:** en `/invitaciones` genera un enlace de un solo uso, válido por 72 horas, con el que cada persona define su contraseña. Las instalaciones existentes deben ejecutar `database/actualizaciones/invitaciones.sql` antes de desplegar.
- **Tenants:** `GET /tenants?q=` busca por nombre, combinable con los demás filtros.
- **Secuenciales por ambiente:** pruebas y producción numeran por separado. Las rutas de secuenciales y de puntos de emisión aceptan `?ambiente=1|2`; sin él usan el del emisor. Cada secuencial devuelve su `ambiente`.
- **Factura:** `propina` opcional en `POST /sri/emitir/factura`. Se suma al total, no a la base ni al IVA.
- **Comprobantes:** `GET /sri/comprobantes?ambiente=1|2` filtra por ambiente. Una API key solo puede pedir el suyo (403 con el otro).
- **Logo del emisor:** `PUT`, `GET` y `DELETE /emisores/:id/logo` (PNG o JPEG de hasta 1 MB, guardado en la base). `ADMIN` lo cambia y cualquier usuario del tenant lo lee; las API keys no acceden a estas rutas. Los emisores devuelven `tieneLogo` y el RIDE imprime el logo.
- **Clientes y productos:** catálogo por tenant en `/clientes` y `/productos` (solo JWT). Los comprobantes se vinculan solos por identificación y código; en producción, al autorizarse, se crea el cliente que falte y, si emitió una API key, también el producto.
- **Referencia externa:** `referenciaExterna` opcional en las cinco emisiones. Repetir el mismo pedido devuelve el comprobante ya emitido (200, `duplicado: true`); con otros datos o en curso responde 409. El listado y el detalle la devuelven.

### Cambiado

- **RIDE:** nuevo diseño de `templates/ride.html`, con secciones para factura, nota de crédito, nota de débito, guía de remisión y retención. La fecha de emisión sale sin hora. Las instalaciones con su propia copia de `templates/` deben actualizar `ride.html`, y el renderizado necesita un Carbone con el conversor Chrome.
- **Ambiente al emitir:** con JWT y sin `ambiente`, se usa el del emisor y **ya no el del servidor** (`SRI_ENVIRONMENT`). Un emisor en producción emite comprobantes con validez fiscal aunque el servidor esté en `development`. Se respeta el `ambiente` enviado y, con API key, el de la key.
- **Un emisor por tenant:** crear o asignar un segundo emisor, activo o inactivo, responde 409 `El tenant ya tiene un emisor`.
- **Permisos:** solo `ADMIN` y `SUPERADMIN` crean, editan o inactivan el emisor y sus puntos de emisión, cambian secuenciales y suben o eliminan certificados. `USER` conserva la lectura y la emisión.

### Corregido

- `SRI_RECEPCION_TIMEOUT_MS` y `SRI_AUTORIZACION_TIMEOUT_MS` limitan cada llamada SOAP, incluida la carga del WSDL. Antes se leían y no se usaban.
- Omitir `emisor` donde es obligatorio responde 400 `emisor es obligatorio`; antes, 500.
- Documentación: rutas reales de `/catalogos` y variables WSDL obligatorias.
- Si el SRI contesta que la clave de acceso ya está registrada (43) o en procesamiento (70), se consulta su autorización. Antes el comprobante quedaba `DEVUELTA` aunque el SRI lo tuviera.
- Si el SRI no responde, las notas de crédito y de débito, retenciones y guías quedan guardadas como `PENDIENTE`, igual que las facturas. Antes no quedaba registro de ellas.
- La factura ya no rechaza un descuento igual al subtotal por errores de redondeo (por ejemplo, 29 sobre 100 × 0.29).
- El RIDE de notas, guías y retenciones imprime sus datos propios: documento modificado y motivo, razones, destinatarios con sus ítems e impuestos retenidos.
- El RIDE muestra los detalles adicionales de cada línea, hasta 6 decimales en cantidad y precio unitario, el régimen RIMPE y el número de resolución del agente de retención.
- Se guardan el período fiscal de la retención y, en la guía, la ruta, el establecimiento destino, el documento aduanero y la autorización del sustento (recortados al tamaño de su columna). Los comprobantes anteriores no tienen estos datos.
- `GET /sri/comprobantes` respeta `page`: antes devolvía siempre la primera página.

### Seguridad

- Los errores 500 de la base de datos o del sistema ya no devuelven su mensaje interno; queda solo en el log.
- **Suspensión de tenants:** los usuarios de un tenant `SUSPENDIDO` o `INACTIVO` ya no pueden iniciar sesión, renovarla, usar la API ni abrir `/realtime/events`. Antes solo se bloqueaban sus API keys.
- Al suspender un tenant, o cambiar el rol, tenant o estado de un usuario, se cierran sus conexiones abiertas a `/realtime/events`. Con varias instancias de la API, solo las de la instancia que recibe el cambio.
- El rol y el tenant de cada petición salen de la base y no del token: un cambio de rol se aplica de inmediato.
- `/realtime/events` rechaza también usuarios inactivos y refresh tokens.
- **Aislamiento por RUC:** un emisor sin tenant ya no es accesible para usuarios que no son SUPERADMIN.
- El RUC es único en todo el sistema (antes, único por tenant).

### Cómo actualizar

1. En una base existente ejecute `psql -v ON_ERROR_STOP=1 -d tu_db -f database/actualizaciones/ruc-unico.sql`. Si hay RUC repetidos, los lista y no cambia nada.
2. Ejecute `psql -v ON_ERROR_STOP=1 -d tu_db -f database/actualizaciones/emisor-unico-por-tenant.sql`. Si hay tenants con varios emisores, los lista con sus RUC y no cambia nada: decida cuál conserva cada tenant y mueva o elimine los demás (eliminar un emisor borra sus comprobantes).
3. Revise el `ambiente` de cada emisor: ahora decide con qué ambiente emiten los usuarios que no lo envían.
4. **Detenga la API**, ejecute `psql -v ON_ERROR_STOP=1 -d tu_db -f database/actualizaciones/secuenciales-por-ambiente.sql` y despliegue la versión nueva: la anterior no puede emitir sobre el esquema nuevo. Cada contador se copia a pruebas y a producción para no repetir números; si un ambiente debe empezar en otro valor, cámbielo con `PATCH /emisores/secuenciales/...?ambiente=`.
5. Asigne tenant a los emisores que no lo tengan (`ruc-unico.sql` los lista): como SUPERADMIN, `PUT /emisores/:id` con `{ "tenantId": "<uuid de un tenant activo>" }`. Solo se puede asignar una vez y a un tenant sin emisor.
6. Ejecute `psql -v ON_ERROR_STOP=1 -d tu_db -f database/actualizaciones/logo-emisor.sql` antes de desplegar. Si usa su propia copia de `templates/` (volumen `HOST_TEMPLATES_PATH`), actualice `ride.html` para que el RIDE muestre el logo.
7. Ejecute `psql -v ON_ERROR_STOP=1 -d tu_db -f database/actualizaciones/catalogo-clientes-productos.sql` antes de desplegar. Crea las tablas, crea los clientes de los comprobantes de producción autorizados (con los datos más recientes) y vincula los comprobantes existentes. No crea productos ni borra datos, y se puede repetir: hágalo otra vez después de desplegar para incluir lo emitido entre tanto.
8. Ejecute `psql -v ON_ERROR_STOP=1 -d tu_db -f database/actualizaciones/referencia-externa.sql` antes de desplegar.

---

## [1.1.0] — 2026-08-09 · Portal Web Angular + Mejoras de Backend

> **Propósito:** Evolución del proyecto hacia una plataforma completa con portal web SPA para gestión visual de todos los módulos, mejoras de estabilidad y experiencia de usuario.

### Añadido

- **Portal Web Angular 22 (SPA):** aplicación frontend completa con TailwindCSS y PrimeNG, servida independientemente con hot-reload via Vite.
  - **Dashboard** con métricas resumidas y navegación principal.
  - **Módulo Comprobantes:** lista paginada con filtros reactivos (RUC emisor, receptor, tipo, estado, fechas, establecimiento, punto emisión), vista de detalle con información general, totales, detalles itemizados, información adicional, descarga de RIDE/XML, verificación SRI, reintentar y anular.
  - **Módulo Emitir:** formularios completos para los 5 tipos de comprobante (Factura, Nota de Crédito, Nota de Débito, Retención, Guía de Remisión) con validación reactiva, preview XML, cálculo automático de totales y emisión síncrona.
  - **Módulo Emisores:** CRUD completo con gestión de certificados digitales y información tributaria.
  - **Módulo Puntos de Emisión:** CRUD con rutas anidadas RESTful (`/emisores/:emisorId/puntos-emision`), vista de secuenciales por tipo de comprobante con cards de colores, auto-redirect al primer emisor.
  - **Módulo Certificados:** carga, validación y gestión de certificados P12 con extracción de metadata.
  - **Módulo Catálogos:** visualización de catálogos SRI (impuestos, retenciones, formas de pago).
  - **Módulo Webhooks:** CRUD de webhooks con regeneración de secreto y visualización de logs.
  - **Módulo Tenants:** gestión de inquilinos (solo SUPERADMIN) con planes y estados.
  - **Módulo RIDE/Documentos:** visualización y descarga de representaciones impresas.
  - **Módulo Perfil:** información de usuario con cambio de contraseña y medidor de fortaleza.
- **Notificaciones en tiempo real (SSE):** actualización reactiva del listado de comprobantes ante eventos del SRI via Server-Sent Events.
- **Soporte IVA 15%:** actualización de catálogos según Circular SRI N° NAC-DGERCGC25-00000001.
- **Paginación keyset con cursor:** implementación de paginación eficiente basada en cursor para el listado de comprobantes.
- **Endpoint `/auth/me` enriquecido:** retorna datos frescos desde BD incluyendo `tenantNombre` y estado `activo`.
- **Debounce por campo en filtros:** gestión independiente de timers de debounce para múltiples campos de texto en el listado de comprobantes.

### Corregido

- **Error NG0600 (Angular):** eliminado anti-patrón de escritura de signals dentro de `computed` en `ComprobanteService.meta`; el computed ahora lee directamente del resource reactivo.
- **Doble fetch en `loadDetalle`:** optimizado para evitar petición redundante cuando la clave de acceso no cambia.
- **Debounce de filtros de texto:** cada input ahora tiene su propio timer independiente, evitando pérdida de cambios cuando se modifican múltiples campos rápidamente.
- **Botón "Buscar" del listado:** ahora limpia todos los timers de debounce activos antes de ejecutar la búsqueda.
- **Extracción de mensajes de error:** unificación del patrón `err.error?.error ?? err.error?.message` en servicios frontend para manejo consistente de errores del backend.
- **Validación de formularios:** añadido atributo `novalidate` y clase `form-submitted` para validación visual consistente en todos los formularios de emisión.
- **Cálculo de `total_impuestos`:** corregido subquery en repositorio para obtener impuestos desde `comprobante_totales` en lugar de columna inexistente en tabla `comprobantes`.
- **Perfil de usuario:** endpoint `/auth/me` ahora consulta BD en lugar de retornar datos stale del JWT.

### Cambiado

- **Estructura de rutas de Puntos de Emisión:** migrado de query params a rutas anidadas RESTful con `paramsInheritanceStrategy: 'always'` para herencia de parámetros en child routes.
- **UI de Puntos de Emisión:** tabla responsive con scroll horizontal en móvil, cards de secuenciales con colores por tipo de comprobante en vista detalle.
- **UI de Comprobantes:** badges de estado con colores semánticos (success, warn, danger, info) via componente `StatusBadgeComponent`.
- **Configuración de Angular:** `withRouterConfig({ paramsInheritanceStrategy: 'always' })` para soporte de rutas anidadas.

---

## [Sin publicar]

### Corregido

- Un usuario sin tenant ya no ve los comprobantes de todos al listar sin `rucEmisor`: recibe una lista vacía.
- Un comprobante con una solicitud de anulación pendiente no se puede reintentar ni anular directamente (400), y una solicitud no se puede aceptar si el SRI ya autorizó el comprobante.
- El evento `comprobante.anulado` informa el estado real anterior al aceptar una solicitud, en lugar de `AUTORIZADO` siempre.
- El RIDE imprime el subtotal de cada línea, que salía en 0.
- `POST /sri/sincronizar` solo procesa los comprobantes del `rucEmisor` indicado; antes alcanzaba a los de todos los tenants.
- Las notas de crédito, notas de débito y guías de remisión emiten `comprobante.autorizado` y `comprobante.rechazado`, como ya hacían facturas y retenciones. Los webhooks suscritos empiezan a recibir los tipos 04, 05 y 06.
- Las facturas avisan cuando el SRI las rechaza en la autorización (`NO AUTORIZADO`); las retenciones ya no avisan un rechazo mientras el SRI las procesa.
- Reintentar un comprobante emite `comprobante.autorizado` o `comprobante.rechazado` según el resultado.
- Los cambios en un emisor, su certificado o un punto de emisión se aplican enseguida al emitir, sin esperar los 5 minutos de la caché.
- La caché de emisores y puntos de emisión se guarda en Redis (base 1) y la comparten todas las instancias; antes quedaba en la memoria de cada proceso. No incluye el certificado ni sus contraseñas, y si Redis no responde se lee de PostgreSQL.

> Los siguientes cambios están planificados y propuestos para las próximas versiones del proyecto.

---

## [2.0.0] — Propuesta · Portal Multi-Tenant con Dashboard Web

> **Propósito:** Ofrecer una interfaz web completa que permita a los administradores gestionar tenants, emisores, comprobantes y webhooks sin necesidad de consumir la API directamente.

### Añadido

- **Dashboard Web React/Next.js** embebible como módulo estático servido por la propia API NestJS (`/dashboard`).
- **Módulo de Reportes SRI:** generación y descarga de reportes mensuales/anuales en PDF y Excel (totales por tipo de comprobante, por emisor, por rango de fechas).
- **Módulo de Notificaciones por Email:** envío automático del RIDE (PDF) y XML al receptor al momento de la autorización del SRI, usando Nodemailer o Resend.
- **Soporte para Firma en la Nube (HSM):** integración opcional con proveedores de firma remota para no depender de un `.p12` físico.
- **Rate Limiting por Tenant:** cuotas independientes de peticiones por tenant para evitar que un cliente afecte a los demás.
- **Módulo de Auditoría UI:** visualización de los logs de auditoría desde el dashboard con filtros por usuario, acción y fecha.

### Cambiado

- **Autenticación OAuth2 / OpenID Connect:** soporte para login con proveedores externos (Google, Microsoft) además del sistema JWT actual.
- **WebSockets para estado en tiempo real:** reemplazar el polling de estado de comprobantes por notificaciones push via WebSocket al cliente.

### Seguridad

- **2FA (Autenticación de Dos Factores):** soporte TOTP (Google Authenticator) para usuarios SUPERADMIN.
- **Rotación automática de Refresh Tokens:** invalidar el refresh token anterior al emitir uno nuevo (ya parcialmente implementado).

---

## [1.6.0] — Propuesta · Mejoras de Resiliencia y Observabilidad

> **Propósito:** Hacer el sistema más robusto, observable y fácil de operar en producción.

### Añadido

- **Integración con OpenTelemetry:** trazas distribuidas exportadas a Jaeger/Grafana Tempo para monitoreo de latencia en cada fase de emisión.
- **Métricas Prometheus:** endpoint `/metrics` con contadores de comprobantes emitidos/fallidos, latencia de cola BullMQ, y uso de pool de base de datos.
- **Dead Letter Queue (DLQ):** los trabajos de BullMQ que fallen exhaustivamente se mueven a una cola DLQ con alerta por webhook configurable.
- **Circuit Breaker para SRI:** patrón Circuit Breaker en el cliente SOAP para evitar cascada de errores cuando los Web Services del SRI están caídos.
- **Reintentos con Back-off Exponencial:** mejorar la lógica de reintentos (`SRI_MAX_RETRIES`) con retardo exponencial y jitter.
- **Health checks granulares:** separar el endpoint `/status` en `/status/live` (liveness) y `/status/ready` (readiness) para uso con Kubernetes.

### Cambiado

- **Logging estructurado JSON:** reemplazar el logger de NestJS por `pino` con formato JSON para facilitar el indexado en Loki/Elasticsearch.
- **Pool de conexiones PostgreSQL mejorado:** migrar de `pg` directo a `pg-pool` con métricas de saturación del pool.

### Corregido

- **Timeout configurable por tipo de comprobante:** actualmente todos los comprobantes comparten el mismo timeout SOAP; se permitirá configurarlo por tipo.

---

## [1.5.0] — Propuesta · Facturación Masiva y Async Avanzado

> **Propósito:** Soportar volúmenes altos de emisión mediante procesamiento por lotes.

### Añadido

- **Endpoint `POST /sri/emitir/lote`:** recibe un array de hasta 500 comprobantes y los encola automáticamente en BullMQ para procesamiento asíncrono.
- **Endpoint `GET /sri/lote/:loteId`:** consulta el estado de procesamiento de un lote (pendientes, autorizados, fallidos).
- **Priorización de colas BullMQ:** soporte para comprobantes urgentes (`priority: HIGH`) que saltan la cola normal.
- **Exportación de comprobantes autorizados:** endpoint `GET /sri/exportar` para descargar un ZIP con los XMLs y RIDEs de un rango de fechas.

### Cambiado

- **Procesador de colas paralelo:** actualmente el procesador BullMQ es secuencial por tenant; permitir concurrencia configurable.

---

## [1.4.0] — Propuesta · Soporte para Liquidaciones de Compra y Notas de Débito SRI

> **Propósito:** Completar la cobertura de tipos de comprobante soportados por el SRI.

### Añadido

- **Liquidación de Compra (tipo `03`):** nuevo endpoint `POST /sri/liquidacion-compra/emitir`.
- **Comprobante de Retención para Liquidación de Compra:** manejo del caso especial donde la retención referencia una liquidación.
- **Validador de Número de Autorización SRI:** utilitario para verificar la autenticidad de un número de autorización consultando directamente el servicio del SRI.

---

## [1.3.0] — Propuesta · Mejoras de Seguridad y Compliance

> **Propósito:** Robustecer la seguridad del sistema para cumplir estándares empresariales.

### Añadido

- **Módulo de Políticas de Contraseña:** validación de fortaleza, historial de contraseñas usadas, y expiración configurable.
- **IP Allowlisting por Tenant:** cada tenant puede restringir qué IPs pueden consumir su API.
- **Registro de eventos de acceso:** log inmutable de inicios de sesión (IP, user-agent, timestamp) accesible solo por SUPERADMIN.
- **Encriptación de datos sensibles en reposo:** los campos `certificatePassword` y claves de webhook almacenados en BD deben migrarse a cifrado AES-256-GCM (actualmente ya cifrados en memoria; revisar persistencia).

### Cambiado

- **Headers de seguridad adicionales:** `Permissions-Policy`, `Referrer-Policy`, y `Strict-Transport-Security` (HSTS) como parte de la configuración Helmet.
- **Scopes JWT por módulo:** en lugar de roles genéricos, emitir tokens con scopes granulares (`sri:emitir`, `webhooks:read`, `admin:full`).

---

## [1.2.0] — Propuesta · Mejoras de Documentación y DX (Developer Experience)

> **Propósito:** Facilitar la adopción del proyecto por desarrolladores externos.

### Añadido

- **SDK cliente para TypeScript/JavaScript:** paquete NPM auto-generado desde la especificación OpenAPI para facilitar la integración.
- **Colección Postman actualizada automáticamente:** script en CI que sincroniza la colección Postman con la especificación Swagger al hacer merge a `main`.
- **Ejemplos de integración:** carpeta `examples/` con proyectos de demostración para Node.js, PHP y Python.
- **Video tutoriales:** enlace a serie de videos explicando el flujo completo de emisión.
- **Guía de migración:** documento para equipos que migran desde facturación con la librería `datil-py` o `sri-sdk`.

### Cambiado

- **Swagger UI mejorado:** añadir ejemplos de request/response en cada endpoint con casos de éxito y error.
- **Mensajes de error más descriptivos:** mapear los códigos de error del SRI a mensajes en español con sugerencia de solución.

---

## [1.0.0] — 2026-05-04 · Lanzamiento Inicial

> Primera versión publicada en el Repositorio Nacional de Software Público — [Minka Gob Ec](https://minka.gob.ec/angelo_barzola/api-facturacion-electronica-sri).

### Añadido

- **Arquitectura Multitenant completa:** aislamiento por `X-Tenant-ID` con gestión de tenants, emisores, sucursales y puntos de emisión.
- **Firma XAdES-BES:** firma de XMLs con certificado P12 usando `xadesjs` cumpliendo el estándar del SRI Ecuador.
- **Integración SOAP con el SRI:**
  - `RecepcionComprobantesOffline` — envío de comprobantes.
  - `AutorizacionComprobantesOffline` — consulta de autorización.
  - Soporte para ambientes de **pruebas** (`celcer.sri.gob.ec`) y **producción** (`cel.sri.gob.ec`).
- **Comprobantes soportados:**
  - `01` Factura Electrónica
  - `04` Nota de Crédito Electrónica
  - `05` Nota de Débito Electrónica
  - `06` Guía de Remisión Electrónica
  - `07` Comprobante de Retención Electrónico
- **Cola asíncrona BullMQ + Redis:** procesamiento de emisión en background con reintentos automáticos.
- **Sistema de Webhooks:** notificaciones HTTP a URLs configuradas por tenant cuando un comprobante es autorizado/rechazado.
- **Motor RIDE con Carbone.io:** generación de representaciones impresas (PDF) desde plantillas Word/Excel con código QR embebido.
- **Firma digital de PDFs:** módulo de firma de archivos PDF con certificado P12 usando `@signpdf`.
- **Gestión de Certificados P12:** carga, validación de expiración y lectura de metadata del certificado.
- **Autenticación JWT con roles:** sistema completo de autenticación con roles `SUPERADMIN`, `ADMIN`, `USER` y rotación de refresh tokens.
- **Caché Redis:** caché de catalogos y configuraciones con TTL configurable (`CACHE_TTL_SECONDS`).
- **Auditoría:** interceptor global de auditoría para registrar todas las acciones sensibles.
- **Encriptación AES-256:** servicio de cifrado para datos sensibles (contraseñas de certificados, tokens de webhook).
- **Rate Limiting:** throttler global configurable (`THROTTLE_TTL`, `THROTTLE_LIMIT`).
- **Health Checks:** endpoint `/status` con verificación de PostgreSQL, Redis y filesystem.
- **Documentación Swagger interactiva:** disponible en `/api` con autorización JWT persistida.
- **Docker listo para producción:** imagen multi-stage, `docker-compose.yml` para desarrollo y `docker-compose.prod.yml` para servidor.
- **Colección Postman:** `Collection/Api_Facturacion_Sri.json` con todos los endpoints preconfigurados.
- **Catálogos SRI completos:** endpoints `/catalogos/*` con todos los códigos oficiales del SRI (tipos de IVA 15%, formas de pago, tipos de identificación, motivos de traslado, etc.).

### Seguridad

- **Helmet:** headers HTTP de seguridad habilitados por defecto.
- **CORS restringido:** lista blanca de orígenes configurada por variable de entorno.
- **Validación global:** `ValidationPipe` con `whitelist: true` y `forbidNonWhitelisted: true`.
- **Graceful Shutdown:** hooks de cierre correcto para Docker/Kubernetes (`SIGTERM`/`SIGINT`).
- **`.env` no versionado:** el `.gitignore` excluye todos los archivos `.env.*` (excepto `.env.example`).

---

## Autores

- **Angelo Michelle Barzola Villamar** — [angelobarzola05@gmail.com](mailto:angelobarzola05@gmail.com)

## Repositorio

[https://minka.gob.ec/angelo_barzola/api-facturacion-electronica-sri](https://minka.gob.ec/angelo_barzola/api-facturacion-electronica-sri)
