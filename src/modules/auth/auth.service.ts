import {
  Injectable,
  Logger,
  UnauthorizedException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { AuthRepository } from './auth.repository';
import {
  LoginDto,
  RegisterUserDto,
  AuthResponseDto,
  JwtPayload,
  UserRole,
  RefreshTokenDto,
} from './dto/auth.dto';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly BCRYPT_ROUNDS = 12;

  constructor(
    private readonly repository: AuthRepository,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Autentica un usuario y devuelve un JWT
   */
  async login(dto: LoginDto): Promise<AuthResponseDto> {
    this.logger.log(`Intento de login para: ${dto.email}`);

    const user = await this.repository.findByEmail(dto.email);

    if (!user) {
      this.logger.warn(`Login fallido - usuario no encontrado: ${dto.email}`);
      throw new UnauthorizedException('Credenciales inválidas');
    }

    if (!user.activo) {
      throw new UnauthorizedException('El usuario está inactivo');
    }

    const passwordValid = await bcrypt.compare(
      dto.password,
      user.password_hash,
    );
    if (!passwordValid) {
      this.logger.warn(`Login fallido - contraseña incorrecta: ${dto.email}`);
      throw new UnauthorizedException('Credenciales inválidas');
    }

    // Actualizar última conexión
    await this.repository.updateLastLogin(user.id);

    this.logger.log(`Login exitoso: ${dto.email} (${user.rol})`);

    return this.generateTokens(user);
  }

  /**
   * Refresca la sesión usando un Refresh Token
   */
  async refreshToken(dto: RefreshTokenDto): Promise<AuthResponseDto> {
    try {
      const payload = this.jwtService.verify<JwtPayload>(dto.refreshToken);

      if (payload.type !== 'refresh') {
        throw new UnauthorizedException('Token inválido para refrescar sesión');
      }

      // Validar que el usuario sigue activo en la BD (permitir refresh tokens)
      await this.validatePayload(payload, true);

      return this.generateTokens(payload);
    } catch (error: any) {
      this.logger.warn(`Refresh token fallido: ${error.message}`);
      throw new UnauthorizedException('Refresh token inválido o expirado');
    }
  }

  private generateTokens(user: any): AuthResponseDto {
    const payload: JwtPayload = {
      sub: user.id || user.sub,
      email: user.email,
      rol: user.rol,
      tenantId: user.tenant_id || user.tenantId,
      type: 'access',
    };

    const expiresInConfig = this.configService.get<string>(
      'jwt.expiresIn',
      '8h',
    );
    const accessToken = this.jwtService.sign(payload, {
      expiresIn: expiresInConfig as any,
    });

    // Decodificar para obtener el exp exacto en segundos
    const decodedAccess = this.jwtService.decode(accessToken);
    const expiresInSeconds = Math.max(
      0,
      decodedAccess.exp - Math.floor(Date.now() / 1000),
    );
    const expiresAtIso = new Date(decodedAccess.exp * 1000).toISOString();

    const refreshPayload: JwtPayload = {
      ...payload,
      type: 'refresh',
    };
    // El refresh token suele tener mayor vida, ej. 7 días
    const refreshToken = this.jwtService.sign(refreshPayload, {
      expiresIn: '7d',
    });

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: expiresInSeconds,
      expiresAt: expiresAtIso,
      user: {
        id: payload.sub,
        email: payload.email,
        rol: payload.rol,
        tenantId: payload.tenantId,
      },
    };
  }

  /**
   * Registra un nuevo usuario (solo SUPERADMIN puede crear usuarios)
   */
  async register(dto: RegisterUserDto): Promise<{
    id: string;
    email: string;
    rol: string;
    tenantId: string | null;
  }> {
    this.logger.log(`Registrando nuevo usuario: ${dto.email}`);

    // Verificar que el email no exista
    const existing = await this.repository.emailExists(dto.email);

    if (existing) {
      throw new ConflictException(
        `Ya existe un usuario con el email ${dto.email}`,
      );
    }

    // Verificar que el tenantId existe si se proporciona
    if (dto.tenantId) {
      const tenant = await this.repository.activeTenantExists(dto.tenantId);
      if (!tenant) {
        throw new NotFoundException(
          `Tenant con ID ${dto.tenantId} no encontrado o inactivo`,
        );
      }
    }

    const passwordHash = await bcrypt.hash(dto.password, this.BCRYPT_ROUNDS);

    const user = await this.repository.createUser({
      email: dto.email,
      password_hash: passwordHash,
      rol: dto.rol || UserRole.USER,
      tenant_id: dto.tenantId || null,
    });

    this.logger.log(
      `Usuario creado: ${dto.email} (${dto.rol || UserRole.USER})`,
    );
    return {
      id: user.id,
      email: user.email,
      rol: user.rol,
      tenantId: user.tenant_id,
    };
  }

  /**
   * Obtiene el perfil del usuario desde la BD (datos frescos, no del JWT)
   */
  async getProfile(userId: string) {
    const user = await this.repository.findProfile(userId);

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    return {
      id: user.id,
      email: user.email,
      rol: user.rol,
      tenantId: user.tenant_id,
      tenantNombre: user.tenant_nombre ?? null,
      activo: user.activo,
    };
  }

  /**
   * Cambia la contraseña del usuario actual
   */
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    const user = await this.repository.findCredentials(userId);

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    const valid = await bcrypt.compare(currentPassword, user.password_hash);
    if (!valid) {
      throw new UnauthorizedException('La contraseña actual es incorrecta');
    }

    const newHash = await bcrypt.hash(newPassword, this.BCRYPT_ROUNDS);
    await this.repository.updatePassword(userId, newHash);

    this.logger.log(`Contraseña cambiada para usuario: ${userId}`);
  }

  /**
   * Valida un payload JWT y retorna el usuario (usado por JwtStrategy)
   */
  async validatePayload(
    payload: JwtPayload,
    allowRefreshToken = false,
  ): Promise<JwtPayload> {
    const user = await this.repository.findStatus(payload.sub);

    if (!user || !user.activo) {
      throw new UnauthorizedException('Token inválido o usuario inactivo');
    }

    if (payload.type === 'refresh' && !allowRefreshToken) {
      // Las estrategias de autenticación normales (JWT Guard) no deberían aceptar refresh tokens
      throw new UnauthorizedException(
        'Token de refresco no permitido para acceder a recursos',
      );
    }

    return payload;
  }
}
