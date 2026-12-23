import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { JwtPayload, UserRole } from '../auth/dto/auth.dto';
import { Ambiente } from '../sri/constants';
import { ApiKeysRepository, type ApiKeyPublica } from './api-keys.repository';
import {
  ApiKeyCreadaResponseDto,
  ApiKeyResponseDto,
  CreateApiKeyDto,
} from './dto';

const PREFIJOS: Record<Ambiente, string> = {
  [Ambiente.PRUEBAS]: 'sk_test_',
  [Ambiente.PRODUCCION]: 'sk_live_',
};
// 32 bytes en base64url son 43 caracteres
const FORMATO = /^sk_(?:test|live)_[A-Za-z0-9_-]{43}$/;

/**
 * SHA-256 sin sal alcanza porque la key es aleatoria, de 256 bits: no se puede
 * adivinar por diccionario como una contraseña, y permite buscarla por hash.
 */
const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

@Injectable()
export class ApiKeysService {
  private readonly logger = new Logger(ApiKeysService.name);

  constructor(private readonly repository: ApiKeysRepository) {}

  /** Crea una key. La respuesta es la única vez que se puede leer completa. */
  async create(
    dto: CreateApiKeyDto,
    user: JwtPayload,
  ): Promise<ApiKeyCreadaResponseDto> {
    const tenantId = await this.requireActiveAdmin(user);
    const expiraAt = dto.expiraAt ? new Date(dto.expiraAt) : null;
    // `!(>)` y no `<=`: una fecha inválida también se rechaza
    if (expiraAt && !(expiraAt.getTime() > Date.now())) {
      throw new BadRequestException('expiraAt debe ser una fecha futura');
    }

    const prefijo = PREFIJOS[dto.ambiente];
    const apiKey = prefijo + randomBytes(32).toString('base64url');
    const row = await this.repository.create({
      tenant_id: tenantId,
      nombre: dto.nombre,
      ambiente: dto.ambiente,
      key_hash: hashKey(apiKey),
      key_hint: `${prefijo}…${apiKey.slice(-4)}`,
      creado_por: user.sub,
      expira_at: expiraAt,
    });
    this.logger.log(`API key creada: ${row.id} (tenant ${tenantId})`);
    return { ...this.toResponse(row), apiKey };
  }

  async findAll(user: JwtPayload): Promise<ApiKeyResponseDto[]> {
    const tenantId = await this.requireActiveAdmin(user);
    const rows = await this.repository.findByTenant(tenantId);
    return rows.map((row) => this.toResponse(row));
  }

  async revoke(id: string, user: JwtPayload): Promise<ApiKeyResponseDto> {
    const tenantId = await this.requireActiveAdmin(user);
    const row = await this.repository.revoke(id, tenantId);
    if (!row) {
      throw new NotFoundException(
        `API key con ID ${id} no encontrada o ya revocada`,
      );
    }
    this.logger.log(`API key revocada: ${id} (tenant ${tenantId})`);
    return this.toResponse(row);
  }

  /**
   * Convierte una key vigente en el usuario del request. Consulta la base en
   * cada petición para que revocar tenga efecto inmediato. El mensaje no dice
   * por qué falló.
   */
  async authenticate(key: string): Promise<JwtPayload> {
    const row = FORMATO.test(key)
      ? await this.repository.findActiveByHash(hashKey(key))
      : undefined;
    if (!row) {
      throw new UnauthorizedException('API key inválida');
    }

    // Sin await: registrar el uso no debe demorar ni hacer fallar la petición
    this.repository.touch(row.id).catch((error: Error) => {
      this.logger.warn(
        `No se registró el uso de la API key ${row.id}: ${error.message}`,
      );
    });

    return {
      sub: row.id,
      email: '',
      rol: UserRole.USER,
      tenantId: row.tenant_id,
      apiKey: { id: row.id, ambiente: row.ambiente },
    };
  }

  /** Devuelve el tenant del usuario, tras comprobar su rol en la base. */
  private async requireActiveAdmin({
    sub,
    tenantId,
  }: JwtPayload): Promise<string> {
    if (!tenantId || !(await this.repository.isActiveAdmin(sub, tenantId))) {
      throw new ForbiddenException(
        'Solo un ADMIN activo de un tenant activo puede administrar API keys',
      );
    }
    return tenantId;
  }

  private toResponse(row: ApiKeyPublica): ApiKeyResponseDto {
    return {
      id: row.id,
      nombre: row.nombre,
      ambiente: row.ambiente,
      keyHint: row.key_hint,
      expiraAt: row.expira_at,
      ultimoUsoAt: row.ultimo_uso_at,
      revocadaAt: row.revocada_at,
      createdAt: row.created_at,
    };
  }
}
