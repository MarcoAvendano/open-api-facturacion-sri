import { ApiProperty } from '@nestjs/swagger';

class TenantsResumenDto {
  @ApiProperty()
  total: number;

  @ApiProperty()
  activos: number;

  @ApiProperty()
  suspendidos: number;

  @ApiProperty()
  inactivos: number;
}

class UsuariosResumenDto {
  @ApiProperty()
  total: number;

  @ApiProperty()
  activos: number;
}

class InvitacionesResumenDto {
  @ApiProperty({ description: 'Sin aceptar y todavía válidas' })
  pendientes: number;

  @ApiProperty({ description: 'Sin aceptar y ya vencidas' })
  vencidas: number;
}

class ApiKeysResumenDto {
  @ApiProperty({ description: 'Ni revocadas ni vencidas' })
  vigentes: number;
}

export class ResumenResponseDto {
  @ApiProperty()
  tenants: TenantsResumenDto;

  @ApiProperty()
  usuarios: UsuariosResumenDto;

  @ApiProperty()
  invitaciones: InvitacionesResumenDto;

  @ApiProperty()
  apiKeys: ApiKeysResumenDto;
}

export class SaludResponseDto {
  @ApiProperty()
  baseDeDatos: boolean;

  @ApiProperty()
  redis: boolean;

  @ApiProperty()
  sri: boolean;
}
