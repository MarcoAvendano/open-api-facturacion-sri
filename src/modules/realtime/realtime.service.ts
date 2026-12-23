import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Subject, Observable } from 'rxjs';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { AuthService } from '../auth/auth.service';
import { JwtPayload, UserRole } from '../auth/dto/auth.dto';
import {
  ACCESO_CAMBIADO,
  type AccesoCambiado,
} from '../../common/events/acceso.events';
import { EventOwnerService } from '../../common/events/event-owner.service';

export interface RealtimeEvent {
  event: string;
  data: Record<string, unknown>;
}

interface ClientConnection {
  id: string;
  usuarioId: string;
  tenantId: string | null;
  rol: UserRole;
  subject: Subject<RealtimeEvent>;
}

@Injectable()
export class RealtimeService {
  private readonly logger = new Logger(RealtimeService.name);
  private readonly connections = new Map<string, ClientConnection>();
  private readonly jwtSecret: string;
  /** Última entrega en curso de cada comprobante, para conservar su orden. */
  private readonly pending = new Map<unknown, Promise<void>>();

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly eventOwner: EventOwnerService,
    private readonly authService: AuthService,
  ) {
    this.jwtSecret = this.configService.get<string>('jwt.secret')!;
  }

  /**
   * La ruta es pública (el token llega en la URL), así que aplica aquí las
   * reglas de acceso que en el resto de la API aplica JwtStrategy.
   */
  async validateToken(token: string): Promise<JwtPayload | null> {
    let payload: JwtPayload;
    try {
      payload = this.jwtService.verify<JwtPayload>(token, {
        secret: this.jwtSecret,
      });
    } catch {
      return null;
    }
    return this.authService.validatePayload(payload);
  }

  createConnection(
    clientId: string,
    payload: JwtPayload,
  ): Observable<RealtimeEvent> {
    const subject = new Subject<RealtimeEvent>();
    const connection: ClientConnection = {
      id: clientId,
      usuarioId: payload.sub,
      tenantId: payload.tenantId,
      rol: payload.rol,
      subject,
    };
    this.connections.set(clientId, connection);
    this.logger.log(
      `Cliente SSE conectado: ${clientId} (tenant: ${payload.tenantId}, rol: ${payload.rol})`,
    );

    return new Observable<RealtimeEvent>((subscriber) => {
      const sub = subject.subscribe(subscriber);
      return () => {
        sub.unsubscribe();
        this.removeConnection(clientId);
      };
    });
  }

  removeConnection(clientId: string): void {
    const conn = this.connections.get(clientId);
    if (conn) {
      conn.subject.complete();
      this.connections.delete(clientId);
      this.logger.log(`Cliente SSE desconectado: ${clientId}`);
    }
  }

  /** Solo para datos compartidos por todos los tenants (plantillas). */
  private broadcastToAll(event: string, data: Record<string, unknown>): void {
    for (const conn of this.connections.values()) {
      conn.subject.next({ event, data });
    }
  }

  /** Al tenant dueño y a SUPERADMIN; sin dueño conocido, solo a SUPERADMIN. */
  private sendToTenant(
    event: string,
    data: Record<string, unknown>,
    tenantId: string | null | undefined,
  ): void {
    for (const conn of this.connections.values()) {
      if (
        conn.rol === UserRole.SUPERADMIN ||
        (tenantId && conn.tenantId === tenantId)
      ) {
        conn.subject.next({ event, data });
      }
    }
  }

  /** Los emisores de estos eventos no indican tenant: hay que resolverlo. */
  private sendComprobante(
    event: string,
    data: Record<string, unknown>,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const clave = payload.claveAcceso;
    const previous = this.pending.get(clave) ?? Promise.resolve();
    const delivery = previous.then(async () => {
      const owner = await this.eventOwner.resolve(payload);
      this.sendToTenant(event, data, owner?.tenantId);
    });

    const settled = delivery
      .catch(() => undefined)
      .finally(() => {
        if (this.pending.get(clave) === settled) this.pending.delete(clave);
      });
    this.pending.set(clave, settled);
    return delivery;
  }

  /**
   * Cierra los streams afectados. El cliente se reconecta solo y vuelve a pasar
   * por el control de acceso, con sus datos vigentes.
   */
  @OnEvent(ACCESO_CAMBIADO)
  handleAccesoCambiado(cambio: AccesoCambiado): void {
    for (const conn of [...this.connections.values()]) {
      const affected =
        'usuarioId' in cambio
          ? conn.usuarioId === cambio.usuarioId
          : conn.tenantId === cambio.tenantId;
      if (affected) this.removeConnection(conn.id);
    }
  }

  @OnEvent('comprobante.autorizado')
  handleComprobanteAutorizado(payload: any): Promise<void> {
    return this.sendComprobante(
      'comprobante.autorizado',
      {
        claveAcceso: payload.claveAcceso,
        estado: payload.estado,
        tipoComprobante: payload.tipoComprobante,
      },
      payload,
    );
  }

  @OnEvent('comprobante.rechazado')
  handleComprobanteRechazado(payload: any): Promise<void> {
    return this.sendComprobante(
      'comprobante.rechazado',
      {
        claveAcceso: payload.claveAcceso,
        estado: payload.estado,
        tipoComprobante: payload.tipoComprobante,
      },
      payload,
    );
  }

  @OnEvent('comprobante.creado')
  handleComprobanteCreado(payload: any): Promise<void> {
    return this.sendComprobante(
      'comprobante.creado',
      {
        claveAcceso: payload.claveAcceso,
        estado: payload.estado,
        tipoComprobante: payload.tipoComprobante,
      },
      payload,
    );
  }

  @OnEvent('comprobante.anulado')
  handleComprobanteAnulado(payload: any): Promise<void> {
    return this.sendComprobante(
      'comprobante.anulado',
      {
        claveAcceso: payload.claveAcceso,
      },
      payload,
    );
  }

  @OnEvent('comprobante.persistencia_fallida')
  handleComprobantePersistenciaFallida(payload: any): Promise<void> {
    this.logger.warn(
      `Persistencia fallida para comprobante ${payload.claveAcceso}`,
    );
    return this.sendComprobante(
      'comprobante.persistencia_fallida',
      {
        claveAcceso: payload.claveAcceso,
        tipoComprobante: payload.tipoComprobante,
        emisorRuc: payload.emisorRuc,
      },
      payload,
    );
  }

  @OnEvent('plantilla.creada')
  handlePlantillaCreada(payload: any): void {
    this.broadcastToAll('plantilla.creada', payload);
  }

  @OnEvent('plantilla.eliminada')
  handlePlantillaEliminada(payload: any): void {
    this.broadcastToAll('plantilla.eliminada', payload);
  }

  @OnEvent('certificado.subido')
  handleCertificadoSubido(payload: any): void {
    this.sendToTenant('certificado.subido', payload, payload.tenantId);
  }

  @OnEvent('certificado.eliminado')
  handleCertificadoEliminado(payload: any): void {
    const { tenantId, ...data } = payload;
    this.sendToTenant('certificado.eliminado', data, tenantId);
  }
}
