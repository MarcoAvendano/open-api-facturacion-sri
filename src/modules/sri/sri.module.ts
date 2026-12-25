import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { SriController } from './sri.controller';
import { AnulacionesRepository } from './anulaciones.repository';
import { CatalogosVigentesRepository } from './catalogos-vigentes.repository';
import { CatalogosController } from './catalogos.controller';
import { SriService } from './sri.service';
import {
  ClaveAccesoService,
  XmlBuilderService,
  XmlSignerService,
  SriSoapFactoryService,
  SriSoapClient,
  IdentificacionValidatorService,
  CatalogoValidatorService,
  SriBaseService,
  FacturaService,
  NotaCreditoService,
  NotaDebitoService,
  RetencionService,
  GuiaRemisionService,
} from './services';
import { SriRepositoryService } from './services/sri-repository.service';
import { XmlStorageService } from './services/xml-storage.service';
import { VinculosModule } from '../vinculos/vinculos.module';
import { EmisoresModule } from '../emisores/emisores.module';
import { PuntosEmisionModule } from '../puntos-emision/puntos-emision.module';
import { EmisorDeTenantService } from './services/emisor-de-tenant.service';
import { EventOwnerModule } from '../../common/events/event-owner.module';
import { PdfModule } from '../pdf/pdf.module';
import { TemplateModule } from '../template/template.module';
import { SriEmisionProcessor } from './processors/sri-emision.processor';
import { RideService } from './services/ride.service';
import { ReferenciaExternaService } from './referencias/referencia-externa.service';
import { ReferenciasRepository } from './referencias/referencias.repository';

@Module({
  imports: [
    ConfigModule,
    EmisoresModule,
    PuntosEmisionModule,
    EventOwnerModule,
    VinculosModule,
    PdfModule,
    TemplateModule,
    BullModule.registerQueue({ name: 'sri-emision' }),
  ],
  controllers: [SriController, CatalogosController],
  providers: [
    SriService,
    SriBaseService,
    FacturaService,
    NotaCreditoService,
    NotaDebitoService,
    RetencionService,
    GuiaRemisionService,
    SriRepositoryService,
    ReferenciaExternaService,
    ReferenciasRepository,
    AnulacionesRepository,
    XmlStorageService,
    ClaveAccesoService,
    XmlBuilderService,
    XmlSignerService,
    SriSoapFactoryService,
    SriSoapClient,
    IdentificacionValidatorService,
    CatalogoValidatorService,
    CatalogosVigentesRepository,
    SriEmisionProcessor,
    RideService,
    EmisorDeTenantService,
  ],
  exports: [
    SriService,
    SriBaseService,
    FacturaService,
    NotaCreditoService,
    NotaDebitoService,
    RetencionService,
    GuiaRemisionService,
    SriRepositoryService,
    XmlStorageService,
    ClaveAccesoService,
    XmlBuilderService,
    XmlSignerService,
    SriSoapFactoryService,
    CatalogoValidatorService,
    RideService,
  ],
})
export class SriModule {}
