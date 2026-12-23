import { Controller, Get } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../auth/dto/auth.dto';
import { DatabaseHealthIndicator } from '../status/database.health';
import { RedisHealthIndicator } from '../status/redis.health';
import { SriHealthIndicator } from '../status/sri.health';
import { AdminRepository } from './admin.repository';
import { ResumenResponseDto, SaludResponseDto } from './dto';

const isUp = (check: Promise<unknown>) =>
  check.then(
    () => true,
    () => false,
  );

@ApiTags('Administración')
@ApiBearerAuth('JWT')
@Roles(UserRole.SUPERADMIN)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly repository: AdminRepository,
    private readonly db: DatabaseHealthIndicator,
    private readonly redis: RedisHealthIndicator,
    private readonly sri: SriHealthIndicator,
  ) {}

  @Get('resumen')
  @ApiOperation({ summary: 'Conteos del sistema (solo SUPERADMIN)' })
  @ApiResponse({ status: 200, type: ResumenResponseDto })
  getResumen(): Promise<ResumenResponseDto> {
    return this.repository.count();
  }

  /** Aparte del resumen: el SRI puede tardar hasta 5 s en responder. */
  @Get('salud')
  @ApiOperation({
    summary: 'Estado de la base, Redis y el SRI (solo SUPERADMIN)',
    description: 'Responde 200 aunque una dependencia falle, e indica cuál.',
  })
  @ApiResponse({ status: 200, type: SaludResponseDto })
  async getSalud(): Promise<SaludResponseDto> {
    const [baseDeDatos, redis, sri] = await Promise.all([
      isUp(this.db.isHealthy('database')),
      isUp(this.redis.isHealthy('redis')),
      isUp(this.sri.isHealthy('sri_soap')),
    ]);
    return { baseDeDatos, redis, sri };
  }
}
