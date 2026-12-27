import { Module } from '@nestjs/common';
import { PuntosEmisionController } from './puntos-emision.controller';
import { SecuencialesController } from './secuenciales.controller';
import { PuntosEmisionService } from './puntos-emision.service';
import { PuntosEmisionRepository } from './puntos-emision.repository';
import { DatabaseModule } from '../../database';
import { EmisoresModule } from '../emisores/emisores.module';

@Module({
  imports: [DatabaseModule, EmisoresModule],
  controllers: [PuntosEmisionController, SecuencialesController],
  providers: [PuntosEmisionService, PuntosEmisionRepository],
  exports: [PuntosEmisionService, PuntosEmisionRepository],
})
export class PuntosEmisionModule {}
