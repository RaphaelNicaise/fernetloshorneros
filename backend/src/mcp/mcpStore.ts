import crypto from 'crypto';
import { QueryTypes } from 'sequelize';
import sequelize from '@/config/database';
import { getSetting, updateSetting } from '@/services/settingsService';
import { logger } from '@/utils/logger';

/**
 * Persistencia del módulo MCP: tokens de acceso, configuración global
 * y registro de acciones (con snapshots para poder revertirlas).
 */

export type McpPermisos = 'lectura' | 'escritura';
export type McpModoAprobacion = 'sensibles' | 'todas' | 'ninguna';
export type McpAccionEstado =
  | 'pendiente'
  | 'ejecutada'
  | 'rechazada'
  | 'revertida'
  | 'fallida'
  | 'expirada';

export interface McpToken {
  id: number;
  nombre: string;
  token_prefix: string;
  permisos: McpPermisos;
  activo: boolean;
  ultimo_uso: Date | null;
  created_at: Date;
  revocado_at: Date | null;
}

export interface McpAccion {
  id: number;
  token_id: number | null;
  token_nombre?: string | null;
  herramienta: string;
  descripcion: string;
  parametros: Record<string, unknown>;
  estado: McpAccionEstado;
  requiere_aprobacion: boolean;
  revertible: boolean;
  snapshot_antes: any;
  snapshot_despues: any;
  resultado: string | null;
  error: string | null;
  created_at: Date;
  resuelta_at: Date | null;
  revertida_at: Date | null;
}

/** Las acciones pendientes vencen si nadie las aprueba en este plazo. */
export const PENDIENTE_TTL_HORAS = 24;

const TOKEN_PREFIX = 'flh_mcp_';

const SETTING_ENABLED = 'mcp_enabled';
const SETTING_MODO = 'mcp_modo_aprobacion';

export async function ensureMcpTables(): Promise<void> {
  try {
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS mcp_tokens (
        id INT AUTO_INCREMENT PRIMARY KEY,
        nombre VARCHAR(100) NOT NULL,
        token_hash CHAR(64) NOT NULL UNIQUE,
        token_prefix VARCHAR(20) NOT NULL,
        permisos ENUM('lectura','escritura') NOT NULL DEFAULT 'lectura',
        activo BOOLEAN NOT NULL DEFAULT TRUE,
        ultimo_uso TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        revocado_at TIMESTAMP NULL DEFAULT NULL
      );
    `);
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS mcp_acciones (
        id INT AUTO_INCREMENT PRIMARY KEY,
        token_id INT NULL,
        herramienta VARCHAR(64) NOT NULL,
        descripcion VARCHAR(500) NOT NULL,
        parametros LONGTEXT NOT NULL,
        estado ENUM('pendiente','ejecutada','rechazada','revertida','fallida','expirada') NOT NULL,
        requiere_aprobacion BOOLEAN NOT NULL DEFAULT FALSE,
        snapshot_antes LONGTEXT NULL,
        snapshot_despues LONGTEXT NULL,
        resultado TEXT NULL,
        error TEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        resuelta_at TIMESTAMP NULL DEFAULT NULL,
        revertida_at TIMESTAMP NULL DEFAULT NULL,
        INDEX idx_mcp_acciones_estado (estado, created_at),
        INDEX idx_mcp_acciones_token (token_id, created_at),
        FOREIGN KEY (token_id) REFERENCES mcp_tokens(id) ON DELETE SET NULL
      );
    `);
  } catch (error) {
    logger.warn('MCP tables migration check:', error);
  }
}

// ---------------------------------------------------------------------------
// Configuración global
// ---------------------------------------------------------------------------

export async function getMcpConfig(): Promise<{ enabled: boolean; modoAprobacion: McpModoAprobacion }> {
  const [enabled, modo] = await Promise.all([getSetting(SETTING_ENABLED), getSetting(SETTING_MODO)]);
  return {
    enabled: enabled?.value === 'true',
    modoAprobacion: modo?.value === 'todas' || modo?.value === 'ninguna' ? modo.value : 'sensibles',
  };
}

export async function setMcpConfig(input: { enabled?: boolean; modoAprobacion?: McpModoAprobacion }): Promise<void> {
  if (typeof input.enabled === 'boolean') {
    await updateSetting(SETTING_ENABLED, input.enabled ? 'true' : 'false');
  }
  if (input.modoAprobacion) {
    await updateSetting(SETTING_MODO, input.modoAprobacion);
  }
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function createToken(nombre: string, permisos: McpPermisos): Promise<{ token: string; id: number }> {
  const token = TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
  const [id] = await sequelize.query(
    `INSERT INTO mcp_tokens (nombre, token_hash, token_prefix, permisos) VALUES (?, ?, ?, ?)`,
    {
      replacements: [nombre, hashToken(token), token.slice(0, TOKEN_PREFIX.length + 4), permisos],
      type: QueryTypes.INSERT,
    }
  );
  return { token, id: Number(id) };
}

export async function listTokens(): Promise<McpToken[]> {
  const rows = await sequelize.query<McpToken>(
    `SELECT id, nombre, token_prefix, permisos, activo, ultimo_uso, created_at, revocado_at
     FROM mcp_tokens ORDER BY activo DESC, created_at DESC`,
    { type: QueryTypes.SELECT }
  );
  return rows.map((r) => ({ ...r, activo: Boolean(r.activo) }));
}

export async function revokeToken(id: number): Promise<boolean> {
  const [, meta]: any = await sequelize.query(
    `UPDATE mcp_tokens SET activo = FALSE, revocado_at = NOW() WHERE id = ? AND activo = TRUE`,
    { replacements: [id], type: QueryTypes.UPDATE }
  );
  const affected = typeof meta === 'number' ? meta : meta?.affectedRows ?? 0;
  return affected > 0;
}

/** Devuelve el token activo que corresponde al secreto, o null. */
export async function findActiveToken(secret: string): Promise<McpToken | null> {
  if (!secret || !secret.startsWith(TOKEN_PREFIX)) return null;
  const rows = await sequelize.query<McpToken>(
    `SELECT id, nombre, token_prefix, permisos, activo, ultimo_uso, created_at, revocado_at
     FROM mcp_tokens WHERE token_hash = ? AND activo = TRUE LIMIT 1`,
    { replacements: [hashToken(secret)], type: QueryTypes.SELECT }
  );
  if (rows.length === 0) return null;
  // Registrar último uso sin bloquear la request
  sequelize
    .query(`UPDATE mcp_tokens SET ultimo_uso = NOW() WHERE id = ?`, {
      replacements: [rows[0].id],
      type: QueryTypes.UPDATE,
    })
    .catch(() => undefined);
  return { ...rows[0], activo: true };
}

// ---------------------------------------------------------------------------
// Registro de acciones
// ---------------------------------------------------------------------------

function parseJson(value: unknown): any {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function mapAccion(row: any): McpAccion {
  return {
    ...row,
    parametros: parseJson(row.parametros) ?? {},
    snapshot_antes: parseJson(row.snapshot_antes),
    snapshot_despues: parseJson(row.snapshot_despues),
    requiere_aprobacion: Boolean(row.requiere_aprobacion),
    revertible: row.estado === 'ejecutada',
  };
}

export async function insertAccion(input: {
  tokenId: number | null;
  herramienta: string;
  descripcion: string;
  parametros: Record<string, unknown>;
  estado: McpAccionEstado;
  requiereAprobacion: boolean;
}): Promise<number> {
  const [id] = await sequelize.query(
    `INSERT INTO mcp_acciones (token_id, herramienta, descripcion, parametros, estado, requiere_aprobacion)
     VALUES (?, ?, ?, ?, ?, ?)`,
    {
      replacements: [
        input.tokenId,
        input.herramienta,
        input.descripcion.slice(0, 500),
        JSON.stringify(input.parametros ?? {}),
        input.estado,
        input.requiereAprobacion,
      ],
      type: QueryTypes.INSERT,
    }
  );
  return Number(id);
}

export async function markAccionEjecutada(
  id: number,
  data: { antes: unknown; despues: unknown; resultado: string }
): Promise<void> {
  await sequelize.query(
    `UPDATE mcp_acciones
     SET estado = 'ejecutada', snapshot_antes = ?, snapshot_despues = ?, resultado = ?, error = NULL, resuelta_at = NOW()
     WHERE id = ?`,
    {
      replacements: [JSON.stringify(data.antes ?? null), JSON.stringify(data.despues ?? null), data.resultado, id],
      type: QueryTypes.UPDATE,
    }
  );
}

export async function markAccionEstado(
  id: number,
  estado: McpAccionEstado,
  extra?: { error?: string | null; resultado?: string | null }
): Promise<void> {
  const sets = ['estado = ?'];
  const replacements: unknown[] = [estado];
  if (estado === 'revertida') {
    sets.push('revertida_at = NOW()');
  } else {
    sets.push('resuelta_at = COALESCE(resuelta_at, NOW())');
  }
  if (extra && 'error' in extra) {
    sets.push('error = ?');
    replacements.push(extra.error ?? null);
  }
  if (extra && 'resultado' in extra) {
    sets.push('resultado = ?');
    replacements.push(extra.resultado ?? null);
  }
  replacements.push(id);
  await sequelize.query(`UPDATE mcp_acciones SET ${sets.join(', ')} WHERE id = ?`, {
    replacements,
    type: QueryTypes.UPDATE,
  });
}

/**
 * Cambia el estado solo si la acción sigue en el estado esperado.
 * Sirve como "lock" optimista para que una acción no se apruebe/revierta dos veces.
 */
export async function claimAccion(id: number, from: McpAccionEstado, to: McpAccionEstado): Promise<boolean> {
  const [, meta]: any = await sequelize.query(`UPDATE mcp_acciones SET estado = ? WHERE id = ? AND estado = ?`, {
    replacements: [to, id, from],
    type: QueryTypes.UPDATE,
  });
  const affected = typeof meta === 'number' ? meta : meta?.affectedRows ?? 0;
  return affected > 0;
}

export async function expirePendingAcciones(): Promise<void> {
  await sequelize.query(
    `UPDATE mcp_acciones
     SET estado = 'expirada', resuelta_at = NOW(), error = 'Nadie la aprobó a tiempo'
     WHERE estado = 'pendiente' AND created_at < DATE_SUB(NOW(), INTERVAL ${PENDIENTE_TTL_HORAS} HOUR)`,
    { type: QueryTypes.UPDATE }
  );
}

export async function getAccion(id: number): Promise<McpAccion | null> {
  const rows = await sequelize.query<any>(
    `SELECT a.*, t.nombre AS token_nombre
     FROM mcp_acciones a LEFT JOIN mcp_tokens t ON t.id = a.token_id
     WHERE a.id = ? LIMIT 1`,
    { replacements: [id], type: QueryTypes.SELECT }
  );
  return rows.length ? mapAccion(rows[0]) : null;
}

export async function listAcciones(filters: {
  estado?: McpAccionEstado;
  tokenId?: number;
  limit?: number;
}): Promise<McpAccion[]> {
  const where: string[] = [];
  const replacements: unknown[] = [];
  if (filters.estado) {
    where.push('a.estado = ?');
    replacements.push(filters.estado);
  }
  if (filters.tokenId) {
    where.push('a.token_id = ?');
    replacements.push(filters.tokenId);
  }
  const limit = Math.min(Math.max(Number(filters.limit) || 50, 1), 200);
  const rows = await sequelize.query<any>(
    `SELECT a.*, t.nombre AS token_nombre
     FROM mcp_acciones a LEFT JOIN mcp_tokens t ON t.id = a.token_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT ${limit}`,
    { replacements, type: QueryTypes.SELECT }
  );
  return rows.map(mapAccion);
}
