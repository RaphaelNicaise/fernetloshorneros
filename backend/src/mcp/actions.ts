import { QueryTypes } from 'sequelize';
import { z } from 'zod/v4';
import sequelize from '@/config/database';
import { getProductById } from '@/services/productService';
import { getSetting, updateSetting } from '@/services/settingsService';
import { lotesService } from '@/services/lotesService';
import { manualUpdateOrderStatus, getEnvioByOrderId } from '@/services/ordersService';
import { enviarMailComprador } from '@/services/mailService';
import { campaignService } from '@/services/campaignService';
import { campaignWorker } from '@/services/campaignWorker';
import { opcionesCampaniaShape, prepararCampania, validarOpciones } from './campaigns';
import { McpConflictError, McpUserError } from './errors';
import {
  claimAccion,
  expirePendingAcciones,
  getAccion,
  getMcpConfig,
  insertAccion,
  markAccionEjecutada,
  markAccionEstado,
  McpAccion,
} from './mcpStore';

/**
 * Acciones de escritura disponibles vía MCP.
 *
 * Cada acción:
 *  - valida sus parámetros con zod (también al aprobarse, porque se re-leen de la DB),
 *  - indica si es "sensible" (requiere aprobación humana desde el panel),
 *  - guarda un snapshot del estado anterior y posterior,
 *  - sabe revertirse, detectando si alguien cambió el dato después (conflicto).
 *
 * Lo que NO está acá no se puede hacer desde MCP (borrar productos/pedidos/lotes,
 * backups, credenciales, reembolsos, etc.).
 */

export { McpConflictError, McpUserError };

type Snapshot = Record<string, any> | null;

interface EjecucionResultado {
  antes: Snapshot;
  despues: Snapshot;
  resultado: string;
}

export interface WriteActionDef {
  name: string;
  title: string;
  description: string;
  shape: z.ZodRawShape;
  /** Validaciones extra que zod no cubre fácil (ej: "al menos un campo"). */
  refine?: (args: any) => string | null;
  sensible: (args: any) => boolean;
  /** Pide aprobación en cualquier modo, incluso en "ninguna" (para lo que no tiene vuelta atrás a gran escala). */
  siempreAprobacion?: boolean;
  describir: (args: any) => Promise<string>;
  ejecutar: (args: any) => Promise<EjecucionResultado>;
  revertir: (antes: any, despues: any, opts: { force: boolean }) => Promise<string>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const money = (n: unknown) => `$${Number(n).toLocaleString('es-AR', { maximumFractionDigits: 2 })}`;

function affectedRows(meta: any): number {
  return typeof meta === 'number' ? meta : meta?.affectedRows ?? 0;
}

function toIso(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return isNaN(d.getTime()) ? String(value) : d.toISOString();
}

/** Compara valores normalizando números/decimales y fechas. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === null || a === undefined || b === null || b === undefined) {
    return (a ?? null) === (b ?? null);
  }
  if (typeof a === 'boolean' || typeof b === 'boolean') return Boolean(Number(a)) === Boolean(Number(b));
  const na = Number(a);
  const nb = Number(b);
  if (!isNaN(na) && !isNaN(nb) && String(a).trim() !== '' && String(b).trim() !== '') return na === nb;
  return String(a) === String(b);
}

/**
 * Ningún email sale sin que el usuario lo pida con todas las letras. El servidor no ve el chat,
 * así que cada envío trae textual el mensaje del usuario: se valida y queda en el historial.
 */
const pedidoEnvioEmail = z
  .string()
  .trim()
  .min(8)
  .max(300)
  .describe(
    'Copiá textual el mensaje del usuario donde pide MANDAR este email. Si no lo pidió con palabras propias, no llames a esta herramienta con email.'
  );

// "enviado" describe un estado del pedido, no es un pedido de envío.
const PIDE_ENVIAR = /(^|[^\p{L}])(mand(?!ad[oa]s?(?![\p{L}]))\p{L}*|envi(?!ad[oa]s?(?![\p{L}]))\p{L}*|envío)(?![\p{L}])/iu;
const HABLA_DE_EMAIL = /(^|[^\p{L}])(e-?mails?|mails?|correos?|campañas?)(?![\p{L}])/iu;
const ES_PRUEBA = /\b(prueba\w*|prob\w*|test\w*|demo|ejemplo|simul\w*)\b/i;

function validarPedidoEnvio(texto: string | undefined): string | null {
  if (!texto) return 'Falta pedido_envio_email: un email solo sale si el usuario pide explícitamente mandarlo.';
  if (ES_PRUEBA.test(texto)) {
    return 'El usuario habla de una prueba: no se manda ningún email. Mostrale la vista previa y esperá que pida mandarlo de verdad.';
  }
  if (!PIDE_ENVIAR.test(texto) || !HABLA_DE_EMAIL.test(texto)) {
    return 'Ese mensaje no pide mandar un email. Un email solo sale si el usuario escribe explícitamente que lo mandes.';
  }
  return null;
}

function assertSinCambios(actual: Record<string, any>, esperado: Record<string, any>, force: boolean, que: string) {
  if (force) return;
  const distintos = Object.keys(esperado).filter((k) => !sameValue(actual[k], esperado[k]));
  if (distintos.length > 0) {
    throw new McpConflictError(
      `${que} cambió después de esta acción (campos: ${distintos.join(', ')}). ` +
        'Revertir pisaría esos cambios; si igual querés hacerlo, usá "forzar" desde el panel.'
    );
  }
}

async function getCouponByCodigo(codigo: string): Promise<any | null> {
  const rows = await sequelize.query<any>(`SELECT * FROM cupones WHERE codigo = ? LIMIT 1`, {
    replacements: [codigo],
    type: QueryTypes.SELECT,
  });
  return rows[0] ?? null;
}

async function getCouponRow(id: number): Promise<any | null> {
  const rows = await sequelize.query<any>(`SELECT * FROM cupones WHERE id = ? LIMIT 1`, {
    replacements: [id],
    type: QueryTypes.SELECT,
  });
  return rows[0] ?? null;
}

async function getPedidoSnapshot(pedidoId: number) {
  const pedidos = await sequelize.query<any>(`SELECT id, status, stock_reserved, total FROM pedidos WHERE id = ?`, {
    replacements: [pedidoId],
    type: QueryTypes.SELECT,
  });
  if (pedidos.length === 0) return null;
  const envios = await sequelize.query<any>(
    `SELECT id, status, tracking_code, nombre_cliente, email_cliente FROM envios
     WHERE id_pedido = ? ORDER BY fecha DESC LIMIT 1`,
    { replacements: [pedidoId], type: QueryTypes.SELECT }
  );
  const p = pedidos[0];
  const e = envios[0] ?? null;
  return {
    pedido: { status: p.status, stock_reserved: Boolean(Number(p.stock_reserved)) },
    envio: e ? { id: e.id, status: e.status, tracking_code: e.tracking_code ?? null } : null,
    estado_efectivo: estadoEfectivo(p.status, e?.status ?? null),
    cliente: e ? { nombre: e.nombre_cliente, email: e.email_cliente } : null,
    total: Number(p.total),
  };
}

export function estadoEfectivo(orderStatus: string, envioStatus: string | null): string {
  if (envioStatus === 'cancelled' || orderStatus === 'cancelled' || orderStatus === 'failed') return 'cancelado';
  if (orderStatus === 'paid') {
    if (envioStatus === 'local') return 'venta_local';
    if (envioStatus === 'shipped') return 'enviado';
    return 'para_despachar';
  }
  return 'pendiente';
}

const ENVIO_CAMPOS = [
  'nombre_cliente',
  'email_cliente',
  'dni_cliente',
  'telefono_cliente',
  'provincia',
  'ciudad',
  'codigo_postal',
  'direccion',
  'numero',
  'extra',
] as const;

const PRODUCTO_CAMPOS: Record<string, string> = {
  nombre: 'name',
  descripcion: 'description',
  precio: 'price',
  estado: 'status',
  limite: 'limite',
};

export const CONFIG_CLAVES = [
  'min_purchase_amount',
  'fixed_shipping_cost',
  'maintenance_mode',
  'province_shipping_costs',
  'city_shipping_costs',
] as const;

function validarValorConfig(clave: string, valor: string): string | null {
  if (clave === 'maintenance_mode') {
    return valor === 'true' || valor === 'false' ? null : 'maintenance_mode solo acepta "true" o "false".';
  }
  if (clave === 'min_purchase_amount' || clave === 'fixed_shipping_cost') {
    const n = Number(valor);
    return valor.trim() !== '' && !isNaN(n) && n >= 0 ? null : `${clave} debe ser un número mayor o igual a 0.`;
  }
  try {
    const parsed = JSON.parse(valor);
    if (clave === 'province_shipping_costs' && (typeof parsed !== 'object' || Array.isArray(parsed) || parsed === null)) {
      return 'province_shipping_costs debe ser un objeto JSON { "Provincia": "costo" }.';
    }
    if (clave === 'city_shipping_costs' && !Array.isArray(parsed)) {
      return 'city_shipping_costs debe ser un array JSON de { province, city, cost }.';
    }
    return null;
  } catch {
    return `${clave} debe ser JSON válido.`;
  }
}

// ---------------------------------------------------------------------------
// Definiciones
// ---------------------------------------------------------------------------

const actualizarStock: WriteActionDef = {
  name: 'actualizar_stock',
  title: 'Actualizar stock de un producto',
  description:
    'Fija el stock disponible de un producto (valor absoluto, no suma). Si queda en 0 el producto pasa a "agotado" ' +
    'y si sube desde 0 vuelve a "disponible". Revertible.',
  shape: {
    producto_id: z.string().min(1).describe('ID del producto (ver listar_productos)'),
    stock: z.number().int().min(0).max(1_000_000).describe('Nuevo stock total'),
  },
  sensible: () => false,
  async describir({ producto_id, stock }) {
    const p = await getProductById(producto_id);
    if (!p) throw new McpUserError(`No existe el producto "${producto_id}".`);
    return `Stock de "${p.name}": ${p.stock} → ${stock}`;
  },
  async ejecutar({ producto_id, stock }) {
    const p = await getProductById(producto_id);
    if (!p) throw new McpUserError(`No existe el producto "${producto_id}".`);
    await sequelize.query(
      `UPDATE productos SET stock = :stock,
         status = CASE
           WHEN :stock = 0 AND status != 'proximamente' THEN 'agotado'
           WHEN :stock > 0 AND status = 'agotado' THEN 'disponible'
           ELSE status END
       WHERE id = :id`,
      { replacements: { id: producto_id, stock }, type: QueryTypes.UPDATE }
    );
    const after = await getProductById(producto_id);
    return {
      antes: { producto_id, stock: p.stock, status: p.status },
      despues: { producto_id, stock: after?.stock, status: after?.status },
      resultado: `Stock de "${p.name}" actualizado de ${p.stock} a ${after?.stock} (estado: ${after?.status}).`,
    };
  },
  async revertir(antes, despues, { force }) {
    const actual = await getProductById(antes.producto_id);
    if (!actual) throw new McpUserError('El producto ya no existe.');
    assertSinCambios(actual, { stock: despues.stock, status: despues.status }, force, 'El stock del producto');
    await sequelize.query(`UPDATE productos SET stock = ?, status = ? WHERE id = ?`, {
      replacements: [antes.stock, antes.status, antes.producto_id],
      type: QueryTypes.UPDATE,
    });
    return `Stock de "${actual.name}" restaurado a ${antes.stock}.`;
  },
};

const actualizarProducto: WriteActionDef = {
  name: 'actualizar_producto',
  title: 'Editar datos de un producto',
  description:
    'Modifica nombre, descripción, precio, estado o límite por compra de un producto. Solo se cambian los campos enviados. ' +
    'Cambiar precio o estado es SENSIBLE: queda pendiente hasta que un administrador lo apruebe en el panel. Revertible.',
  shape: {
    producto_id: z.string().min(1),
    nombre: z.string().min(1).max(100).optional(),
    descripcion: z.string().min(1).max(5000).optional(),
    precio: z.number().positive().max(100_000_000).optional().describe('Precio en ARS'),
    estado: z.enum(['disponible', 'proximamente', 'agotado']).optional(),
    limite: z.number().int().min(0).max(1000).optional().describe('Máximo por compra (0 = sin límite)'),
  },
  refine: (a) => (Object.keys(PRODUCTO_CAMPOS).some((k) => a[k] !== undefined) ? null : 'Indicá al menos un campo a cambiar.'),
  sensible: (a) => a.precio !== undefined || a.estado !== undefined,
  async describir(a) {
    const p: any = await getProductById(a.producto_id);
    if (!p) throw new McpUserError(`No existe el producto "${a.producto_id}".`);
    const cambios = Object.entries(PRODUCTO_CAMPOS)
      .filter(([k]) => a[k] !== undefined)
      .map(([k, col]) => {
        if (k === 'descripcion') return 'descripción';
        if (k === 'precio') return `precio ${money(p.price)} → ${money(a.precio)}`;
        return `${k} "${p[col]}" → "${a[k]}"`;
      });
    return `Producto "${p.name}": ${cambios.join(', ')}`;
  },
  async ejecutar(a) {
    const p: any = await getProductById(a.producto_id);
    if (!p) throw new McpUserError(`No existe el producto "${a.producto_id}".`);
    const campos = Object.entries(PRODUCTO_CAMPOS).filter(([k]) => a[k] !== undefined);
    const antes: Record<string, any> = { producto_id: a.producto_id };
    const sets: string[] = [];
    const replacements: Record<string, any> = { id: a.producto_id };
    for (const [k, col] of campos) {
      antes[col] = p[col];
      sets.push(`${col} = :${col}`);
      replacements[col] = a[k];
    }
    await sequelize.query(`UPDATE productos SET ${sets.join(', ')} WHERE id = :id`, {
      replacements,
      type: QueryTypes.UPDATE,
    });
    const after: any = await getProductById(a.producto_id);
    const despues: Record<string, any> = { producto_id: a.producto_id };
    for (const [, col] of campos) despues[col] = after?.[col];
    return { antes, despues, resultado: `Producto "${after?.name ?? p.name}" actualizado.` };
  },
  async revertir(antes, despues, { force }) {
    const actual: any = await getProductById(antes.producto_id);
    if (!actual) throw new McpUserError('El producto ya no existe.');
    const { producto_id, ...esperado } = despues;
    assertSinCambios(actual, esperado, force, 'El producto');
    const { producto_id: _id, ...previos } = antes;
    const cols = Object.keys(previos);
    await sequelize.query(`UPDATE productos SET ${cols.map((c) => `${c} = :${c}`).join(', ')} WHERE id = :id`, {
      replacements: { ...previos, id: producto_id },
      type: QueryTypes.UPDATE,
    });
    return `Producto "${actual.name}" restaurado (${cols.join(', ')}).`;
  },
};

const crearCupon: WriteActionDef = {
  name: 'crear_cupon',
  title: 'Crear cupón de descuento',
  description:
    'Crea un cupón nuevo y activo. SENSIBLE: queda pendiente hasta que un administrador lo apruebe. ' +
    'Revertir lo borra (o lo desactiva si ya fue usado).',
  shape: {
    codigo: z
      .string()
      .regex(/^[A-Za-z0-9_-]{3,50}$/, 'Solo letras, números, guion y guion bajo (3 a 50)')
      .transform((s) => s.toUpperCase()),
    tipo: z.enum(['porcentaje', 'fijo', 'envio_gratis']),
    valor: z.number().min(0).describe('Porcentaje (1-100), monto fijo en ARS, o 0 para envío gratis'),
    fecha_expiracion: z.string().datetime({ offset: true }).optional().describe('ISO 8601, ej 2027-01-31T23:59:00-03:00'),
  },
  refine: (a) => {
    if (a.tipo === 'porcentaje' && (a.valor <= 0 || a.valor > 100)) return 'Un porcentaje debe estar entre 1 y 100.';
    if (a.tipo === 'fijo' && a.valor <= 0) return 'El monto fijo debe ser mayor a 0.';
    return null;
  },
  sensible: () => true,
  async describir(a) {
    if (await getCouponByCodigo(a.codigo)) throw new McpUserError(`Ya existe un cupón con el código ${a.codigo}.`);
    const valor = a.tipo === 'porcentaje' ? `${a.valor}%` : a.tipo === 'fijo' ? money(a.valor) : 'envío gratis';
    return `Crear cupón ${a.codigo} (${valor}${a.fecha_expiracion ? `, vence ${a.fecha_expiracion}` : ', sin vencimiento'})`;
  },
  async ejecutar(a) {
    if (await getCouponByCodigo(a.codigo)) throw new McpUserError(`Ya existe un cupón con el código ${a.codigo}.`);
    await sequelize.query(
      `INSERT INTO cupones (codigo, tipo_descuento, valor, fecha_expiracion) VALUES (?, ?, ?, ?)`,
      {
        replacements: [a.codigo, a.tipo, a.tipo === 'envio_gratis' ? 0 : a.valor, a.fecha_expiracion ? new Date(a.fecha_expiracion) : null],
        type: QueryTypes.INSERT,
      }
    );
    const row = await getCouponByCodigo(a.codigo);
    return { antes: null, despues: { cupon_id: row.id, codigo: row.codigo }, resultado: `Cupón ${a.codigo} creado y activo.` };
  },
  async revertir(_antes, despues) {
    const row = await getCouponRow(despues.cupon_id);
    if (!row) return `El cupón ${despues.codigo} ya no existía.`;
    if (Number(row.usos_actuales) > 0) {
      await sequelize.query(`UPDATE cupones SET activo = FALSE WHERE id = ?`, {
        replacements: [row.id],
        type: QueryTypes.UPDATE,
      });
      return `El cupón ${row.codigo} ya tenía ${row.usos_actuales} uso(s): se desactivó en lugar de borrarse.`;
    }
    await sequelize.query(`DELETE FROM cupones WHERE id = ?`, { replacements: [row.id], type: QueryTypes.DELETE });
    return `Cupón ${row.codigo} eliminado.`;
  },
};

const actualizarCupon: WriteActionDef = {
  name: 'actualizar_cupon',
  title: 'Activar, desactivar o editar un cupón',
  description:
    'Cambia estado activo, valor o vencimiento de un cupón existente. Desactivar se ejecuta directo; ' +
    'activar o cambiar valor/vencimiento es SENSIBLE (requiere aprobación). Revertible.',
  shape: {
    codigo: z.string().min(1).transform((s) => s.toUpperCase()),
    activo: z.boolean().optional(),
    valor: z.number().min(0).optional(),
    fecha_expiracion: z
      .string()
      .datetime({ offset: true })
      .nullable()
      .optional()
      .describe('ISO 8601, o null para quitar el vencimiento'),
  },
  refine: (a) =>
    a.activo === undefined && a.valor === undefined && a.fecha_expiracion === undefined
      ? 'Indicá al menos un campo a cambiar.'
      : null,
  sensible: (a) => a.activo === true || a.valor !== undefined || a.fecha_expiracion !== undefined,
  async describir(a) {
    const c = await getCouponByCodigo(a.codigo);
    if (!c) throw new McpUserError(`No existe el cupón ${a.codigo}.`);
    const cambios: string[] = [];
    if (a.activo !== undefined) cambios.push(a.activo ? 'activar' : 'desactivar');
    if (a.valor !== undefined) cambios.push(`valor ${Number(c.valor)} → ${a.valor}`);
    if (a.fecha_expiracion !== undefined) cambios.push(`vencimiento → ${a.fecha_expiracion ?? 'sin vencimiento'}`);
    return `Cupón ${a.codigo}: ${cambios.join(', ')}`;
  },
  async ejecutar(a) {
    const c = await getCouponByCodigo(a.codigo);
    if (!c) throw new McpUserError(`No existe el cupón ${a.codigo}.`);
    if (a.valor !== undefined && c.tipo_descuento === 'porcentaje' && (a.valor <= 0 || a.valor > 100)) {
      throw new McpUserError('Un porcentaje debe estar entre 1 y 100.');
    }
    const antes = {
      cupon_id: c.id,
      activo: Boolean(Number(c.activo)),
      valor: Number(c.valor),
      fecha_expiracion: toIso(c.fecha_expiracion),
    };
    const nuevo = {
      activo: a.activo ?? antes.activo,
      valor: a.valor ?? antes.valor,
      fecha_expiracion: a.fecha_expiracion === undefined ? antes.fecha_expiracion : a.fecha_expiracion,
    };
    await sequelize.query(`UPDATE cupones SET activo = ?, valor = ?, fecha_expiracion = ? WHERE id = ?`, {
      replacements: [nuevo.activo, nuevo.valor, nuevo.fecha_expiracion ? new Date(nuevo.fecha_expiracion) : null, c.id],
      type: QueryTypes.UPDATE,
    });
    const after = await getCouponRow(c.id);
    const despues = {
      cupon_id: c.id,
      activo: Boolean(Number(after.activo)),
      valor: Number(after.valor),
      fecha_expiracion: toIso(after.fecha_expiracion),
    };
    return { antes, despues, resultado: `Cupón ${a.codigo} actualizado.` };
  },
  async revertir(antes, despues, { force }) {
    const row = await getCouponRow(antes.cupon_id);
    if (!row) throw new McpUserError('El cupón ya no existe.');
    const actual = { activo: Boolean(Number(row.activo)), valor: Number(row.valor), fecha_expiracion: toIso(row.fecha_expiracion) };
    const { cupon_id, ...esperado } = despues;
    assertSinCambios(actual, esperado, force, 'El cupón');
    await sequelize.query(`UPDATE cupones SET activo = ?, valor = ?, fecha_expiracion = ? WHERE id = ?`, {
      replacements: [antes.activo, antes.valor, antes.fecha_expiracion ? new Date(antes.fecha_expiracion) : null, cupon_id],
      type: QueryTypes.UPDATE,
    });
    return `Cupón ${row.codigo} restaurado.`;
  },
};

const cambiarEstadoPedido: WriteActionDef = {
  name: 'cambiar_estado_pedido',
  title: 'Cambiar estado de un pedido',
  description:
    'Cambia el estado efectivo de un pedido: pendiente, para_despachar, enviado (con código de seguimiento) o cancelado. ' +
    'Cancelar, volver a pendiente o enviar el email de seguimiento al cliente es SENSIBLE (requiere aprobación). ' +
    'Revertible, salvo el email: un email enviado no se puede deshacer.',
  shape: {
    pedido_id: z.number().int().positive(),
    estado: z.enum(['pendiente', 'para_despachar', 'enviado', 'cancelado']),
    codigo_seguimiento: z.string().min(3).max(100).optional().describe('Tracking de Correo Argentino (para "enviado")'),
    reponer_stock: z.boolean().optional().describe('Al cancelar: devolver las unidades al stock. Default false'),
    enviar_email: z
      .boolean()
      .optional()
      .describe('Al marcar enviado: mandar email con el seguimiento. Default false. Solo si el usuario lo pidió explícitamente'),
    pedido_envio_email: pedidoEnvioEmail.optional(),
  },
  refine: (a) => {
    if (a.enviar_email && (a.estado !== 'enviado' || !a.codigo_seguimiento)) {
      return 'El email solo se puede enviar al marcar "enviado" con código de seguimiento.';
    }
    if (a.enviar_email) {
      const problema = validarPedidoEnvio(a.pedido_envio_email);
      if (problema) return problema;
    }
    if (!a.enviar_email && a.pedido_envio_email) return 'pedido_envio_email solo va junto con enviar_email.';
    if (a.reponer_stock && a.estado !== 'cancelado') return 'reponer_stock solo aplica al cancelar.';
    return null;
  },
  sensible: (a) => a.estado === 'cancelado' || a.estado === 'pendiente' || Boolean(a.enviar_email),
  async describir(a) {
    const snap = await getPedidoSnapshot(a.pedido_id);
    if (!snap) throw new McpUserError(`No existe el pedido #${a.pedido_id}.`);
    const extras = [
      a.codigo_seguimiento ? `tracking ${a.codigo_seguimiento}` : null,
      a.reponer_stock ? 'reponiendo stock' : null,
      a.enviar_email ? `enviando email al cliente; pedido: "${a.pedido_envio_email}"` : null,
    ].filter(Boolean);
    return (
      `Pedido #${a.pedido_id} (${snap.cliente?.nombre ?? 'sin cliente'}, ${money(snap.total)}): ` +
      `${snap.estado_efectivo} → ${a.estado}${extras.length ? ` (${extras.join(', ')})` : ''}`
    );
  },
  async ejecutar(a) {
    const antes = await getPedidoSnapshot(a.pedido_id);
    if (!antes) throw new McpUserError(`No existe el pedido #${a.pedido_id}.`);

    let stockRepuesto: Array<{ id_producto: string; cantidad: number }> | null = null;
    if (a.estado === 'cancelado' && a.reponer_stock && antes.estado_efectivo !== 'cancelado') {
      stockRepuesto = await sequelize.query<any>(
        `SELECT id_producto, cantidad FROM pedido_items WHERE id_pedido = ?`,
        { replacements: [a.pedido_id], type: QueryTypes.SELECT }
      );
    }

    await manualUpdateOrderStatus(a.pedido_id, a.estado, a.codigo_seguimiento ?? null, Boolean(a.reponer_stock));

    let emailEnviado = false;
    let emailError: string | null = null;
    if (a.estado === 'enviado' && a.enviar_email && a.codigo_seguimiento) {
      try {
        const envio = await getEnvioByOrderId(a.pedido_id);
        if (envio) {
          const trackingUrl = `https://www.correoargentino.com.ar/formularios/e-commerce?tracking=${a.codigo_seguimiento}`;
          await enviarMailComprador(envio.email_cliente, envio.nombre_cliente, trackingUrl, String(a.pedido_id), a.codigo_seguimiento);
          emailEnviado = true;
        }
      } catch (err: any) {
        emailError = err?.message ?? String(err);
      }
    }

    const despues = await getPedidoSnapshot(a.pedido_id);
    let resultado = `Pedido #${a.pedido_id}: ${antes.estado_efectivo} → ${despues?.estado_efectivo}.`;
    if (stockRepuesto) resultado += ' Stock repuesto.';
    if (emailEnviado) resultado += ' Email de seguimiento enviado.';
    if (emailError) resultado += ` No se pudo enviar el email: ${emailError}`;
    return {
      antes: { pedido_id: a.pedido_id, pedido: antes.pedido, envio: antes.envio },
      despues: {
        pedido_id: a.pedido_id,
        pedido: despues?.pedido,
        envio: despues?.envio,
        stock_repuesto: stockRepuesto,
        email_enviado: emailEnviado,
      },
      resultado,
    };
  },
  async revertir(antes, despues, { force }) {
    const actual = await getPedidoSnapshot(antes.pedido_id);
    if (!actual) throw new McpUserError('El pedido ya no existe.');
    assertSinCambios(
      {
        status: actual.pedido.status,
        stock_reserved: actual.pedido.stock_reserved,
        envio_status: actual.envio?.status ?? null,
        tracking_code: actual.envio?.tracking_code ?? null,
      },
      {
        status: despues.pedido?.status,
        stock_reserved: despues.pedido?.stock_reserved,
        envio_status: despues.envio?.status ?? null,
        tracking_code: despues.envio?.tracking_code ?? null,
      },
      force,
      'El pedido'
    );

    const transaction = await sequelize.transaction();
    try {
      await sequelize.query(`UPDATE pedidos SET status = ?, stock_reserved = ? WHERE id = ?`, {
        replacements: [antes.pedido.status, antes.pedido.stock_reserved ? 1 : 0, antes.pedido_id],
        type: QueryTypes.UPDATE,
        transaction,
      });
      if (antes.envio) {
        await sequelize.query(`UPDATE envios SET status = ?, tracking_code = ? WHERE id = ?`, {
          replacements: [antes.envio.status, antes.envio.tracking_code, antes.envio.id],
          type: QueryTypes.UPDATE,
          transaction,
        });
      }
      // Si al cancelar se repuso stock, al des-cancelar hay que volver a descontarlo.
      for (const item of (despues.stock_repuesto ?? []) as Array<{ id_producto: string; cantidad: number }>) {
        const [, meta]: any = await sequelize.query(
          force
            ? `UPDATE productos SET stock = GREATEST(stock - :q, 0),
                 status = CASE WHEN GREATEST(stock - :q, 0) = 0 AND status != 'proximamente' THEN 'agotado' ELSE status END
               WHERE id = :id`
            : `UPDATE productos SET stock = stock - :q,
                 status = CASE WHEN (stock - :q) <= 0 AND status != 'proximamente' THEN 'agotado' ELSE status END
               WHERE id = :id AND stock >= :q`,
          { replacements: { id: item.id_producto, q: Number(item.cantidad) }, type: QueryTypes.UPDATE, transaction }
        );
        if (!force && affectedRows(meta) === 0) {
          throw new McpConflictError(
            `No hay stock suficiente de "${item.id_producto}" para volver a descontar ${item.cantidad} unidad(es). ` +
              'Usá "forzar" desde el panel para revertir igual (el stock quedará en 0).'
          );
        }
      }
      await transaction.commit();
    } catch (err) {
      await transaction.rollback();
      throw err;
    }
    let msg = `Pedido #${antes.pedido_id} restaurado a su estado anterior.`;
    if (despues.email_enviado) msg += ' Ojo: el email que se le mandó al cliente no se puede deshacer.';
    return msg;
  },
};

const actualizarDatosEnvio: WriteActionDef = {
  name: 'actualizar_datos_envio',
  title: 'Corregir datos de envío/cliente de un pedido',
  description:
    'Corrige datos del cliente o la dirección de envío de un pedido (solo los campos enviados). No toca ítems ni montos. Revertible.',
  shape: {
    pedido_id: z.number().int().positive(),
    nombre_cliente: z.string().min(1).max(100).optional(),
    email_cliente: z.string().email().max(100).optional(),
    dni_cliente: z.string().min(5).max(20).optional(),
    telefono_cliente: z.string().min(6).max(30).optional(),
    provincia: z.string().min(1).max(100).optional(),
    ciudad: z.string().min(1).max(100).optional(),
    codigo_postal: z.string().min(1).max(10).optional(),
    direccion: z.string().min(1).max(255).optional(),
    numero: z.string().min(1).max(20).optional(),
    extra: z.string().max(255).nullable().optional(),
  },
  refine: (a) => (ENVIO_CAMPOS.some((k) => a[k] !== undefined) ? null : 'Indicá al menos un campo a cambiar.'),
  sensible: () => false,
  async describir(a) {
    const envio: any = await getEnvioByOrderId(a.pedido_id);
    if (!envio) throw new McpUserError(`El pedido #${a.pedido_id} no tiene datos de envío.`);
    const cambios = ENVIO_CAMPOS.filter((k) => a[k] !== undefined).map((k) => `${k}: "${envio[k] ?? ''}" → "${a[k] ?? ''}"`);
    return `Pedido #${a.pedido_id}: ${cambios.join(', ')}`;
  },
  async ejecutar(a) {
    const envio: any = await getEnvioByOrderId(a.pedido_id);
    if (!envio) throw new McpUserError(`El pedido #${a.pedido_id} no tiene datos de envío.`);
    const campos = ENVIO_CAMPOS.filter((k) => a[k] !== undefined);
    const antes: Record<string, any> = { pedido_id: a.pedido_id, envio_id: envio.id };
    const despues: Record<string, any> = { pedido_id: a.pedido_id, envio_id: envio.id };
    const replacements: Record<string, any> = { id: envio.id };
    for (const k of campos) {
      antes[k] = envio[k] ?? null;
      despues[k] = a[k] ?? null;
      replacements[k] = a[k] ?? null;
    }
    await sequelize.query(`UPDATE envios SET ${campos.map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`, {
      replacements,
      type: QueryTypes.UPDATE,
    });
    return { antes, despues, resultado: `Datos de envío del pedido #${a.pedido_id} actualizados (${campos.join(', ')}).` };
  },
  async revertir(antes, despues, { force }) {
    const rows = await sequelize.query<any>(`SELECT * FROM envios WHERE id = ?`, {
      replacements: [antes.envio_id],
      type: QueryTypes.SELECT,
    });
    if (!rows.length) throw new McpUserError('El envío ya no existe.');
    const { pedido_id, envio_id, ...esperado } = despues;
    assertSinCambios(rows[0], esperado, force, 'Los datos de envío');
    const { pedido_id: _p, envio_id: _e, ...previos } = antes;
    const cols = Object.keys(previos);
    await sequelize.query(`UPDATE envios SET ${cols.map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`, {
      replacements: { ...previos, id: envio_id },
      type: QueryTypes.UPDATE,
    });
    return `Datos de envío del pedido #${pedido_id} restaurados.`;
  },
};

const actualizarConfiguracion: WriteActionDef = {
  name: 'actualizar_configuracion',
  title: 'Cambiar configuración de la tienda',
  description:
    'Cambia una configuración de la tienda: monto mínimo de compra, costo de envío general, tarifas por provincia/ciudad ' +
    '(JSON) o modo mantenimiento. SIEMPRE es SENSIBLE (requiere aprobación). Revertible.',
  shape: {
    clave: z.enum(CONFIG_CLAVES),
    valor: z.string().max(20_000).describe('Valor nuevo como texto (números, "true"/"false" o JSON según la clave)'),
  },
  refine: (a) => validarValorConfig(a.clave, a.valor),
  sensible: () => true,
  async describir(a) {
    const actual = await getSetting(a.clave);
    const corto = (v: string | undefined | null) => (v == null ? '(sin valor)' : v.length > 80 ? `${v.slice(0, 80)}…` : v);
    return `Configuración ${a.clave}: ${corto(actual?.value)} → ${corto(a.valor)}`;
  },
  async ejecutar(a) {
    const actual = await getSetting(a.clave);
    await updateSetting(a.clave, a.valor);
    return {
      antes: { clave: a.clave, valor: actual?.value ?? null },
      despues: { clave: a.clave, valor: a.valor },
      resultado: `Configuración ${a.clave} actualizada.`,
    };
  },
  async revertir(antes, despues, { force }) {
    const actual = await getSetting(antes.clave);
    assertSinCambios({ valor: actual?.value ?? null }, { valor: despues.valor }, force, 'La configuración');
    if (antes.valor === null) {
      await sequelize.query(`DELETE FROM settings WHERE key_name = ?`, {
        replacements: [antes.clave],
        type: QueryTypes.DELETE,
      });
    } else {
      await updateSetting(antes.clave, antes.valor);
    }
    return `Configuración ${antes.clave} restaurada.`;
  },
};

const fijarLoteActual: WriteActionDef = {
  name: 'fijar_lote_actual',
  title: 'Cambiar el lote de producción actual',
  description:
    'Marca un lote como el lote actual (los pedidos nuevos se asignan a él). SENSIBLE (requiere aprobación). Revertible.',
  shape: { lote_id: z.number().int().positive() },
  sensible: () => true,
  async describir(a) {
    const lotes = await lotesService.getAllLotes();
    const nuevo = lotes.find((l) => l.id === a.lote_id);
    if (!nuevo) throw new McpUserError(`No existe el lote ${a.lote_id}.`);
    const actual = lotes.find((l) => Boolean(l.activo));
    return `Lote actual: "${actual?.nombre ?? 'ninguno'}" → "${nuevo.nombre}"`;
  },
  async ejecutar(a) {
    const lotes = await lotesService.getAllLotes();
    const nuevo = lotes.find((l) => l.id === a.lote_id);
    if (!nuevo) throw new McpUserError(`No existe el lote ${a.lote_id}.`);
    const actual = lotes.find((l) => Boolean(l.activo));
    await lotesService.setLoteActual(a.lote_id);
    return {
      antes: { lote_id: actual?.id ?? null },
      despues: { lote_id: a.lote_id },
      resultado: `"${nuevo.nombre}" es ahora el lote actual.`,
    };
  },
  async revertir(antes, despues, { force }) {
    const actual = await lotesService.getLoteActual();
    assertSinCambios({ lote_id: actual?.id ?? null }, { lote_id: despues.lote_id }, force, 'El lote actual');
    if (antes.lote_id) {
      await lotesService.setLoteActual(antes.lote_id);
    } else {
      await sequelize.query(`UPDATE lotes SET activo = FALSE`, { type: QueryTypes.UPDATE });
    }
    return 'Lote actual restaurado.';
  },
};

const crearCampania: WriteActionDef = {
  name: 'crear_campania',
  title: 'Crear campaña de email masivo',
  description:
    'Pide el envío de una campaña de email. Antes: elegí las opciones con el usuario (opciones_campania), mostrale la vista previa ' +
    '(previsualizar_campania) y esperá su confirmación explícita. SIEMPRE requiere aprobación, en cualquier modo: no sale ningún email hasta que un ' +
    'administrador la apruebe en el panel. Es solo para envíos reales: para probar una campaña usá previsualizar_campania. Revertir frena los envíos que falten; los emails ya enviados no se pueden deshacer.',
  shape: {
    nombre: z.string().trim().min(3).max(100).describe('Nombre interno de la campaña'),
    ...opcionesCampaniaShape,
    destinatarios: z.number().int().positive().describe('Cantidad que mostró previsualizar_campania'),
    codigo_confirmacion: z.string().describe('Código que devolvió previsualizar_campania para estas mismas opciones'),
    pedido_envio_email: pedidoEnvioEmail,
  },
  refine: (a) =>
    /\b(prueba|pruebas|probar|test|testing|testeo|demo|ejemplo)\b/i.test(a.nombre)
      ? 'Las pruebas no crean campañas ni mandan emails: usá previsualizar_campania. crear_campania es solo para envíos reales.'
      : validarPedidoEnvio(a.pedido_envio_email) ?? validarOpciones(a),
  sensible: () => true,
  siempreAprobacion: true,
  async describir(a) {
    const p = await prepararCampania(a);
    if (p.codigo !== a.codigo_confirmacion || p.recipients.length !== a.destinatarios) {
      throw new McpUserError(
        'Las opciones, la plantilla o la cantidad no coinciden con la vista previa. Volvé a usar previsualizar_campania y confirmá con el usuario.'
      );
    }
    return `Enviar campaña "${a.nombre}" a ${a.destinatarios} destinatario(s). Asunto: "${p.asunto}". Plantilla: ${a.plantilla}. Audiencia: ${p.audiencia}. Pedido: "${a.pedido_envio_email}"`;
  },
  async ejecutar(a) {
    const p = await prepararCampania(a);
    if (p.codigo !== a.codigo_confirmacion) {
      throw new McpUserError('La plantilla cambió después de la vista previa. No se envió nada: hay que previsualizar y pedir la campaña de nuevo.');
    }
    // Puede sumarse algún contacto entre el pedido y la aprobación, pero no un salto grande.
    if (p.recipients.length > Math.ceil(a.destinatarios * 1.1)) {
      throw new McpUserError(
        `La audiencia pasó de ${a.destinatarios} a ${p.recipients.length} destinatarios. No se envió nada: hay que previsualizar y pedir la campaña de nuevo.`
      );
    }
    const campania = await campaignService.createCampaignWithRecipients({
      nombre: a.nombre,
      template_key: a.plantilla,
      asunto: p.asunto,
      recipients: p.recipients,
      creado_por: 'mcp',
    });
    campaignWorker.startCampaignWorker(campania.id);
    return {
      antes: null,
      despues: { campania_id: campania.id },
      resultado: `Campaña #${campania.id} en marcha para ${p.recipients.length} destinatario(s). Se sigue con ver_campanias o en el panel (Emails).`,
    };
  },
  async revertir(_antes, despues) {
    const c = await campaignService.getCampaignById(despues.campania_id);
    if (!c) throw new McpUserError('La campaña ya no existe.');
    if (c.estado === 'completada') {
      throw new McpUserError(`La campaña #${c.id} ya terminó (${c.enviados_count} enviados): los emails no se pueden deshacer.`);
    }
    if (c.estado !== 'cancelada') await campaignWorker.cancelCampaign(c.id);
    return `Campaña #${c.id} frenada. Ya habían salido unos ${c.enviados_count} de ${c.total_destinatarios} emails, que no se pueden deshacer.`;
  },
};

export const WRITE_ACTIONS: WriteActionDef[] = [
  actualizarStock,
  actualizarProducto,
  crearCupon,
  actualizarCupon,
  cambiarEstadoPedido,
  actualizarDatosEnvio,
  actualizarConfiguracion,
  fijarLoteActual,
  crearCampania,
];

const ACTIONS_BY_NAME = new Map(WRITE_ACTIONS.map((a) => [a.name, a]));

/** Acciones que nunca se exponen por MCP (se muestran en el panel como referencia). */
export const ACCIONES_BLOQUEADAS = [
  'Eliminar productos, pedidos, lotes, cupones o barriles',
  'Generar, descargar o restaurar backups de la base de datos',
  'Reembolsos o cualquier operación con MercadoPago',
  'Ver o cambiar credenciales, tokens o usuarios del panel',
  'Importar o borrar la lista de espera',
];

// ---------------------------------------------------------------------------
// Ejecución, aprobación y reversión
// ---------------------------------------------------------------------------

function parseArgs(def: WriteActionDef, raw: unknown): any {
  const parsed = z.object(def.shape).safeParse(raw);
  if (!parsed.success) {
    throw new McpUserError(`Parámetros inválidos: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const problema = def.refine?.(parsed.data);
  if (problema) throw new McpUserError(problema);
  return parsed.data;
}

async function ejecutarRegistrada(accionId: number, def: WriteActionDef, args: any): Promise<{ ok: boolean; mensaje: string }> {
  try {
    const r = await def.ejecutar(args);
    await markAccionEjecutada(accionId, r);
    return { ok: true, mensaje: r.resultado };
  } catch (err: any) {
    const mensaje = err?.message ?? String(err);
    await markAccionEstado(accionId, 'fallida', { error: mensaje });
    return { ok: false, mensaje };
  }
}

export interface SolicitudResultado {
  accion_id: number | null;
  estado: 'ejecutada' | 'pendiente' | 'fallida' | 'rechazada';
  mensaje: string;
}

/** Punto de entrada de las herramientas de escritura del servidor MCP. */
export async function solicitarAccion(
  ctx: { tokenId: number },
  nombre: string,
  rawArgs: unknown
): Promise<SolicitudResultado> {
  const def = ACTIONS_BY_NAME.get(nombre);
  if (!def) return { accion_id: null, estado: 'rechazada', mensaje: `Acción desconocida: ${nombre}` };

  let args: any;
  let descripcion: string;
  try {
    args = parseArgs(def, rawArgs);
    descripcion = await def.describir(args);
  } catch (err: any) {
    return { accion_id: null, estado: 'rechazada', mensaje: err?.message ?? String(err) };
  }

  const { modoAprobacion } = await getMcpConfig();
  const requiereAprobacion =
    def.siempreAprobacion || modoAprobacion === 'todas' || (modoAprobacion === 'sensibles' && def.sensible(args));

  const accionId = await insertAccion({
    tokenId: ctx.tokenId,
    herramienta: def.name,
    descripcion,
    parametros: args,
    estado: requiereAprobacion ? 'pendiente' : 'ejecutada',
    requiereAprobacion,
  });

  if (requiereAprobacion) {
    return {
      accion_id: accionId,
      estado: 'pendiente',
      mensaje:
        `Acción #${accionId} registrada y PENDIENTE DE APROBACIÓN: "${descripcion}". ` +
        'Todavía no se aplicó. Un administrador tiene que aprobarla en el panel (Configuración → MCP). ' +
        'Podés ver cómo sigue con consultar_accion.',
    };
  }

  const r = await ejecutarRegistrada(accionId, def, args);
  return {
    accion_id: accionId,
    estado: r.ok ? 'ejecutada' : 'fallida',
    mensaje: r.ok ? `Acción #${accionId} ejecutada: ${r.mensaje} (se puede revertir con revertir_accion).` : `Acción #${accionId} falló: ${r.mensaje}`,
  };
}

export async function aprobarAccion(id: number): Promise<McpAccion> {
  await expirePendingAcciones();
  const accion = await getAccion(id);
  if (!accion) throw new McpUserError('La acción no existe.');
  if (accion.estado !== 'pendiente') throw new McpUserError(`La acción está "${accion.estado}", no pendiente.`);
  const def = ACTIONS_BY_NAME.get(accion.herramienta);
  if (!def) throw new McpUserError(`Herramienta desconocida: ${accion.herramienta}`);
  // Lock optimista: evita doble aprobación.
  if (!(await claimAccion(id, 'pendiente', 'ejecutada'))) throw new McpUserError('La acción ya fue procesada.');

  let args: any;
  try {
    args = parseArgs(def, accion.parametros);
  } catch (err: any) {
    await markAccionEstado(id, 'fallida', { error: err?.message ?? String(err) });
    return (await getAccion(id))!;
  }
  await ejecutarRegistrada(id, def, args);
  return (await getAccion(id))!;
}

export async function rechazarAccion(id: number, motivo?: string): Promise<McpAccion> {
  if (!(await claimAccion(id, 'pendiente', 'rechazada'))) {
    throw new McpUserError('Solo se pueden rechazar/cancelar acciones pendientes.');
  }
  await markAccionEstado(id, 'rechazada', { error: motivo ? motivo.slice(0, 500) : null });
  return (await getAccion(id))!;
}

export async function revertirAccion(
  id: number,
  opts: { force: boolean; soloTokenId?: number }
): Promise<{ accion: McpAccion; mensaje: string }> {
  const accion = await getAccion(id);
  if (!accion) throw new McpUserError('La acción no existe.');
  if (opts.soloTokenId !== undefined && accion.token_id !== opts.soloTokenId) {
    throw new McpUserError('Solo podés revertir acciones hechas con esta misma conexión. Las demás se revierten desde el panel.');
  }
  if (accion.estado !== 'ejecutada') throw new McpUserError(`Solo se pueden revertir acciones ejecutadas (esta está "${accion.estado}").`);
  const def = ACTIONS_BY_NAME.get(accion.herramienta);
  if (!def) throw new McpUserError(`Herramienta desconocida: ${accion.herramienta}`);

  if (!(await claimAccion(id, 'ejecutada', 'revertida'))) throw new McpUserError('La acción ya fue revertida.');
  try {
    const mensaje = await def.revertir(accion.snapshot_antes, accion.snapshot_despues, { force: opts.force });
    await markAccionEstado(id, 'revertida', { resultado: `${accion.resultado ?? ''}\n↩ Revertida: ${mensaje}`.trim() });
    return { accion: (await getAccion(id))!, mensaje };
  } catch (err) {
    // Devolver al estado anterior para poder reintentar
    await claimAccion(id, 'revertida', 'ejecutada');
    throw err;
  }
}
