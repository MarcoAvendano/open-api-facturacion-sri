# Integraciones: API keys

Una API key permite que un sistema externo (ERP, tienda, contabilidad) use la API sin iniciar sesión ni renovar tokens.

Este documento cubre la administración y las reglas de las keys. Para programar la integración, con ejemplos y todos los endpoints, ver la [Guía de integración con API key](./integracion-api-key.md).

## Uso rápido

1. Un usuario con rol `ADMIN` crea la key con su JWT:

   ```bash
   curl -X POST http://localhost:3001/integraciones/api-keys \
     -H "Authorization: Bearer $TOKEN" \
     -H "Content-Type: application/json" \
     -d '{ "nombre": "ERP", "ambiente": "1" }'
   ```

2. Guarda el campo `apiKey` de la respuesta. **Se muestra una sola vez** y no se puede recuperar: el sistema solo conserva su hash SHA-256.
3. Envía la key en cada petición, sin `Authorization`:

   ```bash
   curl http://localhost:3001/sri/comprobantes -H "X-API-Key: $API_KEY"
   ```

Úsala solo desde un servidor. El navegador no puede enviarla (CORS no admite la cabecera), y una key dentro de una página o una app queda a la vista de cualquiera.

## Administración

Requiere JWT de un `ADMIN` con tenant activo. Una key no puede administrar keys.

| Método   | Endpoint                      | Descripción                                  |
| -------- | ----------------------------- | -------------------------------------------- |
| `POST`   | `/integraciones/api-keys`     | Crear. Única respuesta que incluye `apiKey`  |
| `GET`    | `/integraciones/api-keys`     | Listar las del tenant, sin el secreto        |
| `DELETE` | `/integraciones/api-keys/:id` | Revocar, con efecto inmediato e irreversible |

| Campo      | Obligatorio | Descripción                                                    |
| ---------- | ----------- | -------------------------------------------------------------- |
| `nombre`   | Sí          | Para reconocer la key. Máximo 100 caracteres                   |
| `ambiente` | Sí          | `1` pruebas (`sk_test_…`) o `2` producción (`sk_live_…`)       |
| `expiraAt` | No          | Vencimiento ISO 8601, futuro. Sin él, vale hasta que se revoca |

Un `SUPERADMIN` puede listar y revocar las keys de cualquier tenant en `/admin/api-keys`, pero no crearlas ni ver su valor.

**Para rotar una key sin cortes:** crea otra, cámbiala en tu sistema y revoca la anterior.

## Qué puede hacer una key

Opera sobre todos los emisores de su tenant y solo en estas rutas ([lista completa](./integracion-api-key.md#endpoints-permitidos)):

| Permitido                                                                   | Cerrado (403)                               |
| --------------------------------------------------------------------------- | ------------------------------------------- |
| `POST /sri/emitir/*`, `/sri/preview/factura`, `/sri/validar`                | `/auth`, `/tenants`, `/webhooks`            |
| `GET /sri/comprobantes`, su detalle, XML y RIDE                             | `/certificates`, PDF, plantillas e imágenes |
| `GET /sri/autorizar/:claveAcceso`, `/sri/verificar/:claveAcceso`            | `/sri/sincronizar`, anulación masiva        |
| Sincronizar uno, reintentar, anular, y crear, responder o consultar solicitudes de anulación | Administración de catálogos                 |
| `GET /catalogos/*`, `GET /emisores`, `GET /emisores/:id`                    | Puntos de emisión y secuenciales            |
|                                                                             | Las propias API keys                        |

### Emisor

En `POST /sri/emitir/factura`, `emisor` es opcional con API key: se completa con el emisor activo del tenant y su único punto de emisión activo (de un establecimiento activo). Sin emisor o punto, o con varios, responde 400 sin emitir. Ver [Sin `emisor`](./integracion-api-key.md#sin-emisor-el-configurado-en-la-cuenta).

### Actualizar un pendiente

`POST /sri/comprobantes/:claveAcceso/sincronizar` (JWT o API key, con los mismos controles de tenant y ambiente que `/reintentar`) consulta la autorización de ese comprobante y guarda el resultado sin reenviar el XML. `POST /sri/sincronizar`, el proceso por lotes, sigue cerrado a las keys. Ver [el detalle](./integracion-api-key.md#actualizar-un-comprobante-pendiente).

### Ambiente

- **Al emitir:** si omites `ambiente`, se usa el de la key. Si envías otro, responde 403.
- **Con una clave de acceso:** si el comprobante es del otro ambiente, responde 403.
- **Al listar:** solo devuelve comprobantes del ambiente de la key. `?ambiente=` es opcional; con el otro ambiente responde 403.

Cada ambiente tiene sus propios secuenciales: emitir en pruebas no avanza la numeración de producción.

Sin API key (JWT), si se omite `ambiente` al emitir se usa el del emisor, no `SRI_ENVIRONMENT`.

## Clientes y productos

No hay que enviar identificadores: cada comprobante se vincula con el catálogo del tenant por el tipo y número de identificación del receptor y por el `codigoPrincipal` de cada línea.

- Se vinculan el cliente en facturas, notas de crédito y de débito, y los productos en facturas y notas de crédito. Retenciones y guías no. Consumidor final nunca es un cliente.
- Lo que ya existe, activo o inactivo, se vincula y **no se modifica**.
- Lo que no existe se crea solo en producción y cuando el comprobante queda `AUTORIZADO`, aunque sea más tarde (sincronización o reintento). En pruebas solo se vincula.
- Emitiendo con API key, el producto nuevo toma código, código auxiliar, descripción, precio unitario y la tarifa de IVA de la línea, con origen `API`.

La key no puede consultar ni modificar `/clientes` ni `/productos` (403).

## Reintentos seguros: `referenciaExterna`

Campo opcional (hasta 100 caracteres) de las cinco emisiones, con key o con JWT. Envíe su número de orden y, ante un corte o un timeout, **repita la misma petición**:

```bash
curl -i -X POST http://localhost:3001/sri/emitir/factura \
  -H "X-API-Key: sk_live_..." -H "Content-Type: application/json" \
  -d @factura.json   # incluye "referenciaExterna": "ORDEN-1042"
```

Es única por emisor, ambiente y tipo de comprobante. Sin ella, cada petición emite un comprobante nuevo.

Para decidir si es el mismo pedido cuenta **todo el cuerpo**. En una factura con `emisor` omitido no cuentan los datos que completa la API.

Un fallo de conexión con el SRI puede responder 500 con el comprobante ya guardado como `PENDIENTE`: repita la misma petición.

| Respuesta | Significado | Qué hacer |
|-----------|-------------|-----------|
| 201 | Emitido (o encolado) ahora | Guardar `claveAcceso` |
| 200 con `duplicado: true` | Ya se había emitido; no se usó secuencial ni se contactó al SRI | Usar ese comprobante y revisar `estado` |
| 409 `La referencia externa ya se usó con otros datos` | El pedido cambió | Revisar; un pedido distinto lleva otra referencia |
| 409 `La emisión con esta referencia está en curso o su resultado es incierto` | Se está emitiendo, o el SRI no respondió | Reintentar más tarde. Si trae `claveAcceso`, consultar `GET /sri/verificar/:claveAcceso` |

```json
{
  "success": false,
  "error": "La emisión con esta referencia está en curso o su resultado es incierto",
  "claveAcceso": "0702202601...49 dígitos"
}
```

Un duplicado puede venir sin autorizar (`success: false`, por ejemplo `PENDIENTE`): la API no lo vuelve a emitir.

La referencia vuelve a quedar libre si el envío falló antes de contactar al SRI, o si el comprobante quedó `DEVUELTA`, `NO AUTORIZADO`, `RECHAZADO` o `ANULADO`. Un comprobante cuya referencia ya pasó a otra emisión no se puede reintentar.

Si el comprobante se envió y la API no llegó a guardarlo (por ejemplo, porque se detuvo en ese momento), la referencia queda en 409 de forma permanente: verifique la `claveAcceso` en el SRI antes de emitir el pedido con otra referencia.

Con emisión encolada, un trabajo que se pierde antes de enviarse deja la referencia en 409 hasta 24 horas; después se puede repetir el pedido.

## Errores

| Código | Causa                                                                                      |
| ------ | ------------------------------------------------------------------------------------------ |
| `401`  | Key inválida, revocada, vencida o de un tenant inactivo (mismo mensaje en todos los casos) |
| `401`  | Se enviaron `X-API-Key` y `Authorization` juntas                                           |
| `403`  | La ruta no admite API keys, el ambiente no coincide o el emisor es de otro tenant          |
| `429`  | Límite de peticiones. Con API key se cuenta por key; sin ella, por IP                      |

## Bases ya instaladas

`database/init.sql` ya incluye la tabla `api_keys`. En una base anterior, ejecuta una vez, antes de desplegar:

```bash
psql -U postgres -d tu_db -f database/actualizaciones/api-keys.sql
psql -v ON_ERROR_STOP=1 -U postgres -d tu_db -f database/actualizaciones/catalogo-clientes-productos.sql
psql -v ON_ERROR_STOP=1 -U postgres -d tu_db -f database/actualizaciones/referencia-externa.sql
```

## Auditoría

Las operaciones hechas con una key quedan en `auditoria` con `usuario_id` vacío y el id de la key en `metadata.apiKeyId`.
