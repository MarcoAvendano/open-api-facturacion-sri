import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { existsSync } from 'fs';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/http-exception.filter';
import { createCorsDelegate } from './common/utils/cors.utils';
import { STORAGE_PATHS } from './common/utils/storage-paths';

/**
 * Detect which environment file is being used
 */
function detectEnvFile(): string {
  if (existsSync('.env.development')) return '.env.development';
  if (existsSync('.env.dev')) return '.env.dev';
  if (existsSync('.env')) return '.env';
  return 'variables de sistema';
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Una factura de 500 líneas supera los 100 KB que Express admite por defecto
  app.useBodyParser('json', { limit: '1mb' });
  const configService = app.get(ConfigService);
  const logger = new Logger('Bootstrap');
  const nodeEnv = configService.get<string>('nodeEnv') || 'development';
  const port = configService.get<number>('port')!;

  // ===== SEGURIDAD: HTTP Headers (Helmet) =====
  app.use(
    helmet({
      crossOriginEmbedderPolicy: false, // Necesario para Swagger UI
      contentSecurityPolicy: false, // Configurar por entorno si se requiere
    }),
  );

  // ===== SEGURIDAD: CORS restringido =====
  const allowedOriginsStr = configService.get<string>(
    'cors.allowedOrigins',
    'http://localhost:3000,http://localhost:3001',
  );
  const allowedOrigins = allowedOriginsStr.split(',').map((o) => o.trim());

  app.enableCors(createCorsDelegate(allowedOrigins, nodeEnv === 'production'));

  // ===== VALIDACIÓN GLOBAL =====
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );

  // ===== FILTRO DE EXCEPCIONES GLOBAL =====
  app.useGlobalFilters(new AllExceptionsFilter());

  // ===== SWAGGER — Open API Facturación SRI =====
  if (nodeEnv !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Open API Facturación SRI')
      .setDescription(
        `## API Enterprise de Facturación Electrónica para el SRI Ecuador

**Multi-tenant** | **XAdES-BES** | **SOAP SRI** | **Webhooks** | **JWT Auth**

### 🔐 Autenticación
Todos los endpoints requieren un token JWT.  
Los sistemas externos pueden usar una API key en \`X-API-Key\` en las rutas de facturación.  
1. Ejecuta \`POST /auth/login\` con tus credenciales.  
2. Copia el \`accessToken\` de la respuesta.  
3. Haz clic en el botón **Authorize 🔒** y pégalo.

### 🌐 Ambientes SRI
- **Pruebas:** Usar \`"ambiente": "1"\` en las peticiones.
- **Producción:** Usar \`"ambiente": "2"\` (solo cuando el SRI apruebe la cuenta).`,
      )
      .setVersion('2.0.0')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Token JWT obtenido en POST /auth/login',
        },
        'JWT',
      )
      .addApiKey(
        {
          type: 'apiKey',
          name: 'X-API-Key',
          in: 'header',
          description:
            'API key privada creada en POST /integraciones/api-keys. No se combina con JWT.',
        },
        'API-Key',
      )
      .addTag('Auth - Autenticación', 'Login, registro y gestión de usuarios')
      .addTag('Status', 'Estado del servidor y health checks')
      .addTag(
        'SRI - Facturación Electrónica',
        'Emisión y gestión de comprobantes electrónicos (Facturas, NC, ND, Retenciones, Guías)',
      )
      .addTag('Emisores', 'Gestión de empresas emisoras de documentos')
      .addTag('Clientes', 'Clientes guardados del tenant (solo JWT)')
      .addTag('Productos', 'Productos guardados del tenant (solo JWT)')
      .addTag(
        'Emisores - Puntos de Emisión',
        'Gestión de puntos de emisión (cajas/sucursales)',
      )
      .addTag(
        'Emisores - Secuenciales',
        'Gestión de secuenciales de comprobantes',
      )
      .addTag(
        'Tenants',
        'Gestión de inquilinos/clientes del sistema multi-tenant',
      )
      .addTag('Certificates', 'Gestión de certificados digitales P12')
      .addTag('Webhooks', 'Configuración de notificaciones por eventos')
      .addTag(
        'Integraciones - API Keys',
        'API keys privadas para conectar sistemas externos sin JWT',
      )
      .addTag('Generate PDF', 'Generación de PDFs con Carbone.io')
      .addTag('Documents', 'Generación de documentos multi-formato')
      .addTag('Templates', 'Gestión de plantillas de documentos')
      .addTag('Signature', 'Firma digital de PDFs')
      .addTag('Images', 'Gestión de imágenes')
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api', app, document, {
      swaggerOptions: {
        persistAuthorization: true,
      },
    });
    logger.log(`Swagger UI disponible en http://localhost:${port}/api`);
  } else {
    logger.warn('Swagger UI deshabilitado en producción');
  }

  // ===== INICIALIZAR DIRECTORIOS =====
  const templatesDir = STORAGE_PATHS.templates;
  const pdfDir = STORAGE_PATHS.pdfs;
  const certsDir = STORAGE_PATHS.certs;
  void STORAGE_PATHS.pdfsConFirma;
  void STORAGE_PATHS.pdfsOthers;
  void STORAGE_PATHS.pdfsDocuments;
  void STORAGE_PATHS.pdfsImages;

  // ===== ARRANQUE =====
  const envFile = detectEnvFile();
  const publicUrl = configService.get<string>('publicUrl')!;
  const dbHost = configService.get<string>('database.host') || 'No configurado';
  const dbName = configService.get<string>('database.name') || 'No configurado';

  // ===== GRACEFUL SHUTDOWN =====
  // Permite que NestJS ejecute los hooks OnModuleDestroy (cierra pool DB, etc.)
  // al recibir SIGTERM/SIGINT (Docker stop, Kubernetes pod termination)
  app.enableShutdownHooks();

  await app.listen(port);

  logger.log(`
=======================================================
  Open API Facturación SRI — Facturación Electrónica Ecuador
=======================================================
  Entorno:    ${nodeEnv.toUpperCase()}
  Env File:   ${envFile}
-------------------------------------------------------
  Servidor:   http://localhost:${port}
  URL Pública:${publicUrl}
  Swagger:    http://localhost:${port}/api
-------------------------------------------------------
  Base de Datos: ${dbHost} / ${dbName}
  Certificados:  ${certsDir}
  Templates:     ${templatesDir}
  PDFs:          ${pdfDir}
=======================================================
`);
}
void bootstrap();
