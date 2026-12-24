import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { IdentificacionValidatorService } from '../sri/services/identificacion-validator.service';
import { ClientesController } from './clientes.controller';
import { ClientesRepository } from './clientes.repository';
import { ClientesService } from './clientes.service';

@Module({
  imports: [DatabaseModule],
  controllers: [ClientesController],
  providers: [
    ClientesService,
    ClientesRepository,
    IdentificacionValidatorService,
  ],
})
export class ClientesModule {}
