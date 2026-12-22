import { randomBytes } from 'crypto';
import { lstatSync } from 'fs';
import { join } from 'path';
import { JwtPayload, UserRole } from '../../modules/auth/dto/auth.dto';
import { generateUniqueFilename, STORAGE_PATHS } from '../utils/storage-paths';

/** Carpetas de PDFS_DIR cuyos archivos tienen dueño. */
export const PRIVATE_FILE_TYPES = ['con_firma', 'others', 'documents'];

/**
 * Prefijo del dueño: el tenant, o el usuario si no tiene. El `~` no sobrevive
 * a `sanitizeFilename`, así que ningún nombre subido puede imitarlo.
 */
function ownerPrefix(user: JwtPayload): string {
  return user.tenantId ? `t~${user.tenantId}_` : `u~${user.sub}_`;
}

/** Nombre nuevo, del usuario, que no reemplaza ningún archivo. */
export function ownedFileName(originalName: string, user: JwtPayload): string {
  const prefix = ownerPrefix(user) + randomBytes(8).toString('hex');

  // Se recorta por delante para que quepa en el filesystem.
  return generateUniqueFilename(originalName.slice(-150), prefix);
}

export function canAccessFile(user: JwtPayload, fileName: string): boolean {
  return (
    user.rol === UserRole.SUPERADMIN || fileName.startsWith(ownerPrefix(user))
  );
}

/**
 * Indica si `fileName` es un archivo regular de la carpeta `type`. Rechaza
 * separadores, `..`, enlaces simbólicos y carpetas.
 */
export function isPrivateFile(type: string, fileName: string): boolean {
  if (
    !PRIVATE_FILE_TYPES.includes(type) ||
    /[/\\\0]|^\.{0,2}$/.test(fileName)
  ) {
    return false;
  }

  try {
    return lstatSync(join(STORAGE_PATHS.pdfs, type, fileName)).isFile();
  } catch {
    return false;
  }
}
