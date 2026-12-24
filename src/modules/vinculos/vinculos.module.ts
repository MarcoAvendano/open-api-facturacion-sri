import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { VinculoCatalogoService } from './vinculo-catalogo.service';

@Module({
  imports: [DatabaseModule],
  providers: [VinculoCatalogoService],
  exports: [VinculoCatalogoService],
})
export class VinculosModule {}
