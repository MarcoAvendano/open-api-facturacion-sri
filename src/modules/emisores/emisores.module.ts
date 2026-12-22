import { Module } from '@nestjs/common';
import { EmisoresController } from './emisores.controller';
import { EmisoresService } from './emisores.service';
import { EmisoresRepository } from './emisores.repository';
import { DatabaseModule } from '../../database/database.module';

@Module({
  imports: [DatabaseModule],
  controllers: [EmisoresController],
  providers: [EmisoresService, EmisoresRepository],
  exports: [EmisoresService, EmisoresRepository],
})
export class EmisoresModule {}
