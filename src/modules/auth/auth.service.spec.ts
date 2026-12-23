import { Test } from '@nestjs/testing';
import {
  UnauthorizedException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { AuthRepository } from './auth.repository';
import { UserRole, JwtPayload } from './dto/auth.dto';

jest.mock('bcrypt');

describe('AuthService', () => {
  let service: AuthService;
  let repository: jest.Mocked<AuthRepository>;
  let jwtService: jest.Mocked<JwtService>;
  let configService: jest.Mocked<ConfigService>;

  const mockUser = {
    id: 'user-uuid-1',
    email: 'admin@test.com',
    password_hash: '$2b$12$hashedpassword',
    rol: UserRole.SUPERADMIN,
    tenant_id: null,
    activo: true,
    tenant_estado: null as string | null,
  };

  /** Estado vigente en la base del usuario que trae el token. */
  const status = {
    id: 'user-uuid-1',
    email: 'admin@test.com',
    rol: UserRole.SUPERADMIN as UserRole,
    tenant_id: null as string | null,
    activo: true,
    tenant_estado: null as string | null,
  };
  const tenantUser = {
    rol: UserRole.ADMIN,
    tenant_id: 'tenant-uuid',
    tenant_estado: 'ACTIVO',
  };

  const mockDecodedToken = {
    sub: 'user-uuid-1',
    email: 'admin@test.com',
    rol: UserRole.SUPERADMIN,
    tenantId: null,
    type: 'access',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 28800,
  };

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: AuthRepository,
          useValue: {
            findByEmail: jest.fn(),
            emailExists: jest.fn(),
            activeTenantExists: jest.fn(),
            createUser: jest.fn(),
            findProfile: jest.fn(),
            findCredentials: jest.fn(),
            findStatus: jest.fn(),
            updateLastLogin: jest.fn(),
            updatePassword: jest.fn(),
          },
        },
        {
          provide: JwtService,
          useValue: {
            sign: jest.fn(),
            verify: jest.fn(),
            decode: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string, defaultValue?: any) => {
              if (key === 'jwt.expiresIn') return '8h';
              return defaultValue;
            }),
          },
        },
      ],
    }).compile();

    service = module.get(AuthService);
    repository = module.get(AuthRepository);
    jwtService = module.get(JwtService);
    configService = module.get(ConfigService);

    jest.clearAllMocks();
  });

  describe('login', () => {
    const loginDto = { email: 'admin@test.com', password: 'Admin123!' };

    it('debe retornar tokens cuando las credenciales son válidas', async () => {
      repository.findByEmail.mockResolvedValueOnce(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);
      jwtService.sign.mockReturnValueOnce('access-token');
      jwtService.sign.mockReturnValueOnce('refresh-token');
      jwtService.decode.mockReturnValueOnce(mockDecodedToken);

      const result = await service.login(loginDto);

      expect(result.accessToken).toBe('access-token');
      expect(result.refreshToken).toBe('refresh-token');
      expect(result.tokenType).toBe('Bearer');
      expect(result.user).toEqual({
        id: mockUser.id,
        email: mockUser.email,
        rol: mockUser.rol,
        tenantId: undefined,
      });
      expect(repository.findByEmail).toHaveBeenCalledWith(loginDto.email);
      expect(repository.updateLastLogin).toHaveBeenCalledWith(mockUser.id);
    });

    it('debe lanzar UnauthorizedException si el usuario no existe', async () => {
      repository.findByEmail.mockResolvedValue(undefined);

      await expect(service.login(loginDto)).rejects.toThrow(
        UnauthorizedException,
      );
      await expect(service.login(loginDto)).rejects.toThrow(
        'Credenciales inválidas',
      );
    });

    it('debe lanzar UnauthorizedException si el usuario está inactivo', async () => {
      repository.findByEmail.mockResolvedValue({ ...mockUser, activo: false });

      await expect(service.login(loginDto)).rejects.toThrow(
        UnauthorizedException,
      );
      await expect(service.login(loginDto)).rejects.toThrow(
        'El usuario está inactivo',
      );
    });

    it('debe lanzar UnauthorizedException si la contraseña es incorrecta', async () => {
      repository.findByEmail.mockResolvedValue(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(service.login(loginDto)).rejects.toThrow(
        UnauthorizedException,
      );
      await expect(service.login(loginDto)).rejects.toThrow(
        'Credenciales inválidas',
      );
    });

    it.each(['SUSPENDIDO', 'INACTIVO'])(
      'debe rechazar el login si el tenant está %s',
      async (tenant_estado) => {
        repository.findByEmail.mockResolvedValue({
          ...mockUser,
          ...tenantUser,
          tenant_estado,
        });
        (bcrypt.compare as jest.Mock).mockResolvedValue(true);

        await expect(service.login(loginDto)).rejects.toThrow(
          new UnauthorizedException('El tenant está suspendido o inactivo'),
        );
        expect(repository.updateLastLogin).not.toHaveBeenCalled();
        expect(jwtService.sign).not.toHaveBeenCalled();
      },
    );

    it('no revela la suspensión si la contraseña es incorrecta', async () => {
      repository.findByEmail.mockResolvedValue({
        ...mockUser,
        ...tenantUser,
        tenant_estado: 'SUSPENDIDO',
      });
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(service.login(loginDto)).rejects.toThrow(
        'Credenciales inválidas',
      );
    });

    it('debe llamar bcrypt.compare con la contraseña y el hash', async () => {
      repository.findByEmail.mockResolvedValueOnce(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);
      jwtService.sign.mockReturnValue('token');
      jwtService.decode.mockReturnValueOnce(mockDecodedToken);

      await service.login(loginDto);

      expect(bcrypt.compare).toHaveBeenCalledWith(
        loginDto.password,
        mockUser.password_hash,
      );
    });
  });

  describe('refreshToken', () => {
    const refreshDto = { refreshToken: 'valid-refresh-token' };
    const refreshPayload: JwtPayload = {
      sub: 'user-uuid-1',
      email: 'admin@test.com',
      rol: UserRole.SUPERADMIN,
      tenantId: null,
      type: 'refresh',
    };

    it('debe refrescar tokens exitosamente con un refresh token válido', async () => {
      jwtService.verify.mockReturnValue(refreshPayload);
      repository.findStatus.mockResolvedValue(status);
      jwtService.sign
        .mockReturnValueOnce('new-access-token')
        .mockReturnValueOnce('new-refresh-token');
      jwtService.decode.mockReturnValueOnce({
        exp: Math.floor(Date.now() / 1000) + 28800,
      });

      const result = await service.refreshToken(refreshDto);

      expect(result.accessToken).toBe('new-access-token');
      expect(result.refreshToken).toBe('new-refresh-token');
      expect(result.user.email).toBe(refreshPayload.email);
    });

    it('debe lanzar UnauthorizedException si el token no es de tipo refresh', async () => {
      jwtService.verify.mockReturnValueOnce({
        ...refreshPayload,
        type: 'access',
      });

      await expect(service.refreshToken(refreshDto)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('debe lanzar UnauthorizedException si el token es inválido/expirado', async () => {
      jwtService.verify.mockImplementation(() => {
        throw new Error('jwt expired');
      });

      await expect(service.refreshToken(refreshDto)).rejects.toThrow(
        UnauthorizedException,
      );
      await expect(service.refreshToken(refreshDto)).rejects.toThrow(
        'Refresh token inválido o expirado',
      );
    });

    it('debe lanzar UnauthorizedException si el usuario está inactivo en BD', async () => {
      jwtService.verify.mockReturnValueOnce(refreshPayload);
      repository.findStatus.mockResolvedValueOnce({ ...status, activo: false });

      await expect(service.refreshToken(refreshDto)).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('refreshToken con datos vigentes', () => {
    const refreshPayload: JwtPayload = {
      sub: 'user-uuid-1',
      email: 'viejo@test.com',
      rol: UserRole.SUPERADMIN,
      tenantId: null,
      type: 'refresh',
    };
    const refresh = () => service.refreshToken({ refreshToken: 'token' });

    beforeEach(() => {
      jwtService.verify.mockReset().mockReturnValue(refreshPayload);
      repository.findStatus.mockReset();
      jwtService.sign.mockReset().mockReturnValue('token');
    });

    it('firma el email, rol y tenant de la base, no los del token', async () => {
      repository.findStatus.mockResolvedValue({ ...status, ...tenantUser });
      jwtService.decode.mockReturnValueOnce(mockDecodedToken);

      const result = await refresh();

      const vigente = {
        email: 'admin@test.com',
        rol: UserRole.ADMIN,
        tenantId: 'tenant-uuid',
      };
      expect(result.user).toEqual({ id: 'user-uuid-1', ...vigente });
      for (const type of ['access', 'refresh']) {
        expect(jwtService.sign).toHaveBeenCalledWith(
          { sub: 'user-uuid-1', ...vigente, type },
          expect.anything(),
        );
      }
    });

    it('rechaza el refresh si el tenant está suspendido', async () => {
      repository.findStatus.mockResolvedValue({
        ...status,
        ...tenantUser,
        tenant_estado: 'SUSPENDIDO',
      });

      await expect(refresh()).rejects.toThrow(
        new UnauthorizedException('Refresh token inválido o expirado'),
      );
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('no convierte un fallo de la base en un 401', async () => {
      const dbError = new Error('conexión perdida');
      repository.findStatus.mockRejectedValue(dbError);

      await expect(refresh()).rejects.toBe(dbError);
    });
  });

  describe('register', () => {
    const registerDto = {
      email: 'newuser@test.com',
      password: 'NewPass123!',
      rol: UserRole.USER,
    };

    it('debe registrar un nuevo usuario exitosamente', async () => {
      repository.emailExists.mockResolvedValueOnce(false);
      repository.createUser.mockResolvedValueOnce({
        id: 'new-uuid',
        email: registerDto.email,
        rol: registerDto.rol,
        tenant_id: null,
      });
      (bcrypt.hash as jest.Mock).mockResolvedValueOnce('hashed-password');

      const result = await service.register(registerDto);

      expect(result).toEqual({
        id: 'new-uuid',
        email: registerDto.email,
        rol: registerDto.rol,
        tenantId: null,
      });
      expect(bcrypt.hash).toHaveBeenCalledWith(registerDto.password, 12);
      expect(repository.createUser).toHaveBeenCalledWith({
        email: registerDto.email,
        password_hash: 'hashed-password',
        rol: registerDto.rol,
        tenant_id: null,
      });
    });

    it('debe asignar rol USER por defecto si no se especifica', async () => {
      repository.emailExists.mockResolvedValueOnce(false);
      repository.createUser.mockResolvedValueOnce({
        id: 'new-uuid',
        email: registerDto.email,
        rol: UserRole.USER,
        tenant_id: null,
      });
      (bcrypt.hash as jest.Mock).mockResolvedValueOnce('hashed-password');

      await service.register({
        email: registerDto.email,
        password: registerDto.password,
      });

      expect(repository.createUser).toHaveBeenCalledWith({
        email: registerDto.email,
        password_hash: 'hashed-password',
        rol: UserRole.USER,
        tenant_id: null,
      });
    });

    it('debe lanzar ConflictException si el email ya existe', async () => {
      repository.emailExists.mockResolvedValueOnce(true);

      await expect(service.register(registerDto)).rejects.toThrow(
        ConflictException,
      );
    });

    it('debe lanzar NotFoundException si el tenantId no existe o está inactivo', async () => {
      repository.emailExists.mockResolvedValueOnce(false);
      repository.activeTenantExists.mockResolvedValueOnce(false);

      await expect(
        service.register({ ...registerDto, tenantId: 'nonexistent-tenant' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('debe validar que el tenant esté ACTIVO al registrar', async () => {
      repository.emailExists.mockResolvedValueOnce(false);
      repository.activeTenantExists.mockResolvedValueOnce(true);
      repository.createUser.mockResolvedValueOnce({
        id: 'new-uuid',
        email: registerDto.email,
        rol: UserRole.ADMIN,
        tenant_id: 'tenant-uuid',
      });
      (bcrypt.hash as jest.Mock).mockResolvedValueOnce('hashed-password');

      await service.register({
        email: registerDto.email,
        password: registerDto.password,
        rol: UserRole.ADMIN,
        tenantId: 'tenant-uuid',
      });

      expect(repository.activeTenantExists).toHaveBeenCalledWith('tenant-uuid');
    });
  });

  describe('changePassword', () => {
    const userId = 'user-uuid-1';
    const currentPassword = 'OldPass123!';
    const newPassword = 'NewPass456!';

    it('debe cambiar la contraseña cuando la actual es válida', async () => {
      repository.findCredentials.mockResolvedValueOnce(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);
      (bcrypt.hash as jest.Mock).mockResolvedValueOnce('new-hash');

      await service.changePassword(userId, currentPassword, newPassword);

      expect(bcrypt.compare).toHaveBeenCalledWith(
        currentPassword,
        mockUser.password_hash,
      );
      expect(bcrypt.hash).toHaveBeenCalledWith(newPassword, 12);
      expect(repository.updatePassword).toHaveBeenCalledWith(
        userId,
        'new-hash',
      );
    });

    it('debe lanzar NotFoundException si el usuario no existe', async () => {
      repository.findCredentials.mockResolvedValueOnce(undefined);

      await expect(
        service.changePassword(userId, currentPassword, newPassword),
      ).rejects.toThrow(NotFoundException);
    });

    it('debe lanzar UnauthorizedException si la contraseña actual es incorrecta', async () => {
      repository.findCredentials.mockResolvedValue(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(
        service.changePassword(userId, currentPassword, newPassword),
      ).rejects.toThrow(UnauthorizedException);
      await expect(
        service.changePassword(userId, currentPassword, newPassword),
      ).rejects.toThrow('La contraseña actual es incorrecta');
    });
  });

  describe('validatePayload', () => {
    const payload: JwtPayload = {
      sub: 'user-uuid-1',
      email: 'admin@test.com',
      rol: UserRole.SUPERADMIN,
      tenantId: null,
      type: 'access',
    };

    it('debe retornar el payload si el usuario existe y está activo', async () => {
      repository.findStatus.mockResolvedValueOnce(status);

      const result = await service.validatePayload(payload);

      expect(result).toEqual(payload);
    });

    it('debe lanzar UnauthorizedException si el usuario no existe', async () => {
      repository.findStatus.mockResolvedValue(undefined);

      await expect(service.validatePayload(payload)).rejects.toThrow(
        UnauthorizedException,
      );
      await expect(service.validatePayload(payload)).rejects.toThrow(
        'Token inválido o usuario inactivo',
      );
    });

    it('debe lanzar UnauthorizedException si el usuario está inactivo', async () => {
      repository.findStatus.mockResolvedValue({ ...status, activo: false });

      await expect(service.validatePayload(payload)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('usa el email, rol y tenant de la base, no los del token', async () => {
      repository.findStatus.mockResolvedValueOnce({ ...status, ...tenantUser });

      expect(await service.validatePayload(payload)).toEqual({
        ...payload,
        rol: UserRole.ADMIN,
        tenantId: 'tenant-uuid',
      });
    });

    it('corta el acceso al suspender el tenant y lo devuelve al reactivarlo', async () => {
      const withEstado = (tenant_estado: string) =>
        repository.findStatus.mockResolvedValueOnce({
          ...status,
          ...tenantUser,
          tenant_estado,
        });

      for (const estado of ['SUSPENDIDO', 'INACTIVO']) {
        withEstado(estado);
        await expect(service.validatePayload(payload)).rejects.toThrow(
          new UnauthorizedException('El tenant está suspendido o inactivo'),
        );
      }
      withEstado('ACTIVO');
      await expect(service.validatePayload(payload)).resolves.toMatchObject({
        tenantId: 'tenant-uuid',
      });
    });

    it('no afecta a un SUPERADMIN ni a un usuario sin tenant', async () => {
      repository.findStatus.mockResolvedValueOnce({
        ...status,
        tenant_id: 'tenant-uuid',
        tenant_estado: 'SUSPENDIDO',
      });
      await expect(service.validatePayload(payload)).resolves.toBeDefined();

      repository.findStatus.mockResolvedValueOnce({
        ...status,
        rol: UserRole.USER,
      });
      await expect(service.validatePayload(payload)).resolves.toBeDefined();
    });

    it('debe rechazar refresh tokens usados como access tokens', async () => {
      repository.findStatus.mockResolvedValue(status);

      await expect(
        service.validatePayload({ ...payload, type: 'refresh' }),
      ).rejects.toThrow(UnauthorizedException);
      await expect(
        service.validatePayload({ ...payload, type: 'refresh' }),
      ).rejects.toThrow(
        'Token de refresco no permitido para acceder a recursos',
      );
    });
  });

  describe('generateTokens (via login)', () => {
    it('debe incluir expiresIn calculado desde el token decodificado', async () => {
      repository.findByEmail.mockResolvedValueOnce(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);

      const futureExp = Math.floor(Date.now() / 1000) + 28800;
      jwtService.sign.mockReturnValueOnce('access-token');
      jwtService.sign.mockReturnValueOnce('refresh-token');
      jwtService.decode.mockReturnValueOnce({
        ...mockDecodedToken,
        exp: futureExp,
      });

      const result = await service.login({
        email: 'admin@test.com',
        password: 'Admin123!',
      });

      expect(result.expiresIn).toBeGreaterThan(0);
      expect(result.expiresIn).toBeLessThanOrEqual(28800);
      expect(result.expiresAt).toBeDefined();
    });

    it('debe usar configService para expiresIn del access token', async () => {
      repository.findByEmail.mockResolvedValueOnce(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);
      jwtService.sign.mockReturnValueOnce('access-token');
      jwtService.sign.mockReturnValueOnce('refresh-token');
      jwtService.decode.mockReturnValueOnce(mockDecodedToken);

      await service.login({ email: 'admin@test.com', password: 'Admin123!' });

      expect(configService.get).toHaveBeenCalledWith('jwt.expiresIn', '8h');
      expect(jwtService.sign).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ type: 'access' }),
        { expiresIn: '8h' },
      );
    });

    it('debe generar refresh token con expiración de 7d', async () => {
      repository.findByEmail.mockResolvedValueOnce(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);
      jwtService.sign.mockReturnValueOnce('access-token');
      jwtService.sign.mockReturnValueOnce('refresh-token');
      jwtService.decode.mockReturnValueOnce(mockDecodedToken);

      await service.login({ email: 'admin@test.com', password: 'Admin123!' });

      expect(jwtService.sign).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ type: 'refresh' }),
        { expiresIn: '7d' },
      );
    });
  });
});
