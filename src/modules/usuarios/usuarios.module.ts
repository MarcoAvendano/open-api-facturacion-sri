import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database';
import {
  InvitacionesController,
  InvitacionesPublicasController,
} from './invitaciones.controller';
import { InvitacionesRepository } from './invitaciones.repository';
import { InvitacionesService } from './invitaciones.service';
import { UsuariosController } from './usuarios.controller';
import { UsuariosRepository } from './usuarios.repository';
import { UsuariosService } from './usuarios.service';

@Module({
  imports: [DatabaseModule],
  controllers: [
    UsuariosController,
    InvitacionesController,
    InvitacionesPublicasController,
  ],
  providers: [
    UsuariosService,
    UsuariosRepository,
    InvitacionesService,
    InvitacionesRepository,
  ],
})
export class UsuariosModule {}
