import { Module } from '@nestjs/common';
import { SriModule } from '../sri/sri.module';
import { CatalogosAdminController } from './catalogos-admin.controller';
import { CatalogosAdminService } from './catalogos-admin.service';
import { CatalogosRepository } from './catalogos.repository';

@Module({
  imports: [SriModule],
  controllers: [CatalogosAdminController],
  providers: [CatalogosAdminService, CatalogosRepository],
})
export class CatalogosModule {}
