/** Se emite después de guardar un cambio que puede quitar acceso. */
export const ACCESO_CAMBIADO = 'acceso.cambiado';

/** Un usuario, o todos los de un tenant. */
export type AccesoCambiado = { usuarioId: string } | { tenantId: string };
