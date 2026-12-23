import { Controller, Get, Logger } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { HealthCheckError } from '@nestjs/terminus';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../auth/dto/auth.dto';
import { DatabaseHealthIndicator } from '../status/database.health';
import { RedisHealthIndicator } from '../status/redis.health';
import { SriHealthIndicator } from '../status/sri.health';
import { AdminRepository } from './admin.repository';
import { ResumenResponseDto, SaludResponseDto } from './dto';

/** El SRI ya se corta a los 5 s; Redis podría aceptar y no contestar nunca. */
const TIMEOUT_MS = 6000;

@ApiTags('Administración')
@ApiBearerAuth('JWT')
@Roles(UserRole.SUPERADMIN)
@Controller('admin')
export class AdminController {
  private readonly logger = new Logger(AdminController.name);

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
    description:
      'Responde 200 aunque Redis o el SRI fallen, e indica cuál. Sin base de datos no se puede autenticar la petición y falla.',
  })
  @ApiResponse({ status: 200, type: SaludResponseDto })
  async getSalud(): Promise<SaludResponseDto> {
    const [baseDeDatos, redis, sri] = await Promise.all([
      this.isUp(this.db, 'database'),
      this.isUp(this.redis, 'redis'),
      this.isUp(this.sri, 'sri_soap'),
    ]);
    return { baseDeDatos, redis, sri };
  }

  /** El motivo de la falla queda en el log y no en la respuesta. */
  private async isUp(
    indicator: { isHealthy(key: string): Promise<unknown> },
    key: string,
  ): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`sin respuesta en ${TIMEOUT_MS} ms`)),
        TIMEOUT_MS,
      );
    });
    try {
      await Promise.race([indicator.isHealthy(key), timeout]);
      return true;
    } catch (error) {
      const detail =
        error instanceof HealthCheckError
          ? JSON.stringify(error.causes)
          : (error as Error).message;
      this.logger.warn(`${key} no disponible: ${detail}`);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
