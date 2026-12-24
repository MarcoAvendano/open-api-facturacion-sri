# Integraciones: API keys

Una API key permite que un sistema externo (ERP, tienda, contabilidad) use la API sin iniciar sesión ni renovar tokens.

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

Opera sobre todos los emisores de su tenant y solo en estas rutas:

| Permitido                                                                   | Cerrado (403)                               |
| --------------------------------------------------------------------------- | ------------------------------------------- |
| `POST /sri/emitir/*`, `/sri/preview/factura`, `/sri/validar`                | `/auth`, `/tenants`, `/webhooks`            |
| `GET /sri/comprobantes`, su detalle, XML y RIDE                             | `/certificates`, PDF, plantillas e imágenes |
| `GET /sri/autorizar/:claveAcceso`, `/sri/verificar/:claveAcceso`            | `/sri/sincronizar`, anulación masiva        |
| Reintentar, anular, y crear, responder o consultar solicitudes de anulación | Administración de catálogos                 |
| `GET /catalogos/*`, `GET /emisores`, `GET /emisores/:id`                    | Puntos de emisión y secuenciales            |
|                                                                             | Las propias API keys                        |

### Ambiente

- **Al emitir:** si omites `ambiente`, se usa el de la key. Si envías otro, responde 403.
- **Con una clave de acceso:** si el comprobante es del otro ambiente, responde 403.
- **Al listar:** solo devuelve comprobantes del ambiente de la key. `?ambiente=` es opcional; con el otro ambiente responde 403.

Cada ambiente tiene sus propios secuenciales: emitir en pruebas no avanza la numeración de producción.

Sin API key (JWT), si se omite `ambiente` al emitir se usa el del emisor, no `SRI_ENVIRONMENT`.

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
```

## Auditoría

Las operaciones hechas con una key quedan en `auditoria` con `usuario_id` vacío y el id de la key en `metadata.apiKeyId`.
