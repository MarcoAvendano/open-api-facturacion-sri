import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import {
  AceptarInvitacionDto,
  CreateInvitacionDto,
  InvitacionCreadaResponseDto,
  InvitacionPublicaResponseDto,
  InvitacionResponseDto,
} from './dto';
import { InvitacionesRepository } from './invitaciones.repository';
import { UsuariosRepository } from './usuarios.repository';
import { UsuariosService } from './usuarios.service';

const VIGENCIA_MS = 72 * 60 * 60 * 1000;
const BCRYPT_ROUNDS = 12;

/** Sin sal: el token es aleatorio, de 256 bits (igual que las API keys). */
const hashToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

const newToken = () => {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    tokenHash: hashToken(token),
    expiraAt: new Date(Date.now() + VIGENCIA_MS),
  };
};

const violates = (error: unknown, constraint: string) => {
  const pgError = error as { code?: string; constraint?: string };
  return pgError.code === '23505' && pgError.constraint === constraint;
};

@Injectable()
export class InvitacionesService {
  private readonly logger = new Logger(InvitacionesService.name);

  constructor(
    private readonly repository: InvitacionesRepository,
    private readonly usuarios: UsuariosRepository,
    private readonly usuariosService: UsuariosService,
  ) {}

  /** La respuesta es la única vez que se puede leer el token. */
  async create(
    dto: CreateInvitacionDto,
    creadoPor: string,
  ): Promise<InvitacionCreadaResponseDto> {
    const tenantId = await this.usuariosService.resolveTenant(
      dto.rol,
      dto.tenantId,
    );
    if (await this.usuarios.emailExists(dto.email)) {
      throw this.emailTaken(dto.email);
    }

    const { token, tokenHash, expiraAt } = newToken();
    try {
      const row = await this.repository.create({
        email: dto.email,
        rol: dto.rol,
        tenant_id: tenantId,
        token_hash: tokenHash,
        creado_por: creadoPor,
        expira_at: expiraAt,
      });
      this.logger.log(`Invitación creada: ${row.id} (por ${creadoPor})`);
      return this.withToken(row, token);
    } catch (error) {
      if (violates(error, 'invitaciones_email_pendiente_key')) {
        throw new ConflictException(
          `Ya hay una invitación pendiente para ${dto.email}. Puede regenerar su enlace.`,
        );
      }
      throw error;
    }
  }

  async findPending(): Promise<InvitacionResponseDto[]> {
    const rows = await this.repository.findPending();
    return rows.map((row) => ({
      id: row.id,
      email: row.email,
      rol: row.rol,
      tenantId: row.tenant_id,
      tenantNombre: row.tenant_nombre,
      expiraAt: row.expira_at,
      createdAt: row.created_at,
    }));
  }

  async renew(id: string): Promise<InvitacionCreadaResponseDto> {
    const { token, tokenHash, expiraAt } = newToken();
    const row = await this.repository.renew(id, tokenHash, expiraAt);
    if (!row) throw this.notPending(id);
    this.logger.log(`Invitación regenerada: ${id}`);
    return this.withToken(row, token);
  }

  async cancel(id: string): Promise<void> {
    if (!(await this.repository.cancel(id))) throw this.notPending(id);
    this.logger.log(`Invitación anulada: ${id}`);
  }

  async inspect(token: string): Promise<InvitacionPublicaResponseDto> {
    const row = await this.repository.findUsable(hashToken(token));
    if (!row) throw this.unusable();
    return {
      email: row.email,
      rol: row.rol,
      tenantNombre: row.tenant_nombre,
      expiraAt: row.expira_at,
    };
  }

  async accept({
    token,
    password,
  }: AceptarInvitacionDto): Promise<InvitacionPublicaResponseDto> {
    // Antes de calcular el hash, que es costoso a propósito
    const invitacion = await this.inspect(token);
    if (await this.usuarios.emailExists(invitacion.email)) {
      throw this.emailTaken(invitacion.email);
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    try {
      if (!(await this.repository.accept(hashToken(token), passwordHash))) {
        throw this.unusable();
      }
    } catch (error) {
      if (violates(error, 'usuarios_email_key')) {
        throw this.emailTaken(invitacion.email);
      }
      throw error;
    }
    this.logger.log(`Invitación aceptada: ${invitacion.email}`);
    return invitacion;
  }

  private withToken(
    row: { id: string; email: string; expira_at: Date },
    token: string,
  ): InvitacionCreadaResponseDto {
    return { id: row.id, email: row.email, expiraAt: row.expira_at, token };
  }

  /** No dice por qué: así no revela si el token existió. */
  private unusable() {
    return new NotFoundException('La invitación no es válida o ya venció');
  }

  private notPending(id: string) {
    return new NotFoundException(
      `Invitación con ID ${id} no encontrada o ya resuelta`,
    );
  }

  private emailTaken(email: string) {
    return new ConflictException(`Ya existe un usuario con el email ${email}`);
  }
}
