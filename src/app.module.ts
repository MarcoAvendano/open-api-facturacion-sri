import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ServeStaticModule } from '@nestjs/serve-static';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';

import configuration from './config/configuration';
import { staticMounts } from './common/files/static-mounts';

// Common Services
import { EncryptionModule } from './common/services/encryption.module';
import { AuditModule } from './common/services/audit.module';
import { AuditInterceptor } from './common/interceptors/audit.interceptor';
import { GLOBAL_GUARDS } from './common/guards/global-guards';
import { QueueModule } from './common/queues/queue.module';
import { RedisCacheModule } from './common/cache/redis-cache.module';

// Database Module
import { DatabaseModule } from './database';

// Auth Module
import { AuthModule } from './modules/auth/auth.module';

// Feature Modules
import { TemplateModule } from './modules/template/template.module';
import { PdfModule } from './modules/pdf/pdf.module';
import { CertificateModule } from './modules/certificate/certificate.module';
import { DocumentModule } from './modules/document/document.module';
import { ImageModule } from './modules/image/image.module';
import { StatusModule } from './modules/status/status.module';
import { SriModule } from './modules/sri/sri.module';
import { EmisoresModule } from './modules/emisores/emisores.module';
import { WebhooksModule } from './modules/webhooks/webhooks.module';
import { TenantsModule } from './modules/tenants/tenants.module';
import { AdminModule } from './modules/admin/admin.module';
import { UsuariosModule } from './modules/usuarios/usuarios.module';
import { PuntosEmisionModule } from './modules/puntos-emision/puntos-emision.module';
import { RealtimeModule } from './modules/realtime/realtime.module';
import { CatalogosModule } from './modules/catalogos/catalogos.module';
import { IntegracionesModule } from './modules/integraciones/integraciones.module';

import { ClientesModule } from './modules/clientes/clientes.module';
import { ProductosModule } from './modules/productos/productos.module';

import { EventEmitterModule } from '@nestjs/event-emitter';

@Module({
  imports: [
    EventEmitterModule.forRoot(),
    // Configuration Module
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      envFilePath: `.env.${process.env.NODE_ENV || 'development'}`,
    }),

    // Rate Limiting Global
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => [
        {
          ttl: configService.get<number>('throttler.ttl', 60000),
          limit: configService.get<number>('throttler.limit', 100),
        },
      ],
      inject: [ConfigService],
    }),

    // Serve Static Files
    ServeStaticModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => {
        return staticMounts(configService.get<string>('directories.pdfs')!);
      },
      inject: [ConfigService],
    }),

    // Common Services
    EncryptionModule,
    AuditModule,
    QueueModule,
    RedisCacheModule,

    // Database Module
    DatabaseModule,

    // Auth Module (before feature modules)
    AuthModule,

    // Feature Modules
    TemplateModule,
    PdfModule,
    CertificateModule,
    DocumentModule,
    ImageModule,
    StatusModule,
    SriModule,
    EmisoresModule,
    WebhooksModule,
    TenantsModule,
    UsuariosModule,
    AdminModule,
    PuntosEmisionModule,
    RealtimeModule,
    CatalogosModule,
    IntegracionesModule,
    ClientesModule,
    ProductosModule,
  ],
  providers: [
    // API key, JWT, roles y límite de peticiones
    ...GLOBAL_GUARDS,
    // Interceptor de auditoría global
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditInterceptor,
    },
  ],
})
export class AppModule {}
