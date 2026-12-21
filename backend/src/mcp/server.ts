import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { QueryTypes } from 'sequelize';
import { z } from 'zod/v4';
import sequelize from '@/config/database';
import { getAllProducts } from '@/services/productService';
import { lotesService } from '@/services/lotesService';
import { produccionService } from '@/services/produccionService';
import { getSetting } from '@/services/settingsService';
import { campaignService } from '@/services/campaignService';
import { logger } from '@/utils/logger';
import {
  ACCIONES_BLOQUEADAS,
  CONFIG_CLAVES,
  estadoEfectivo,
  McpConflictError,
  McpUserError,
  rechazarAccion,
  revertirAccion,
  solicitarAccion,
  WRITE_ACTIONS,
} from './actions';
import { opcionesCampania, opcionesCampaniaShape, previsualizarCampania } from './campaigns';
import { expirePendingAcciones, getAccion, getMcpConfig, listAcciones, McpAccion, McpModoAprobacion, McpToken } from './mcpStore';

/**
 * Servidor MCP de Fernet Los Horneros.
 * Se crea uno por request (modo stateless) con el contexto del token que se conectó.
 */

const INSTRUCCIONES = `Sos un asistente conectado al panel de administración de Fernet Los Horneros (tienda online de fernet artesanal, Argentina, precios en ARS).

Reglas:
- Usá las herramientas de lectura libremente para responder preguntas.
- Antes de una acción de escritura, explicá qué vas a cambiar. Hacé un cambio por vez.
- Según el modo configurado en el panel, las acciones SENSIBLES quedan "pendientes" hasta que un administrador las apruebe (Configuración → MCP) o se aplican al instante. Guiate por el "estado" que devuelve cada acción: si es "pendiente", decíselo claramente al usuario y no digas que el cambio está hecho. El modo actual está en que_puedo_hacer.
- Toda acción ejecutada queda registrada y se puede deshacer con revertir_accion (si nadie cambió el dato después).
- Campañas de email masivo: 1) mostrá las opciones (opciones_campania) y dejá que el usuario elija plantilla, audiencia, lote, estados y provincias, sin asumirlas; 2) usá previsualizar_campania y mostrale asunto, contenido, audiencia y cantidad; 3) solo con su confirmación explícita usá crear_campania. Los emails enviados no se pueden deshacer.
- No se puede borrar nada, tocar backups ni pagos desde acá: si te lo piden, indicá que se hace desde el panel.
- Los datos de clientes (email, DNI, teléfono, dirección) son personales: mostralos solo cuando hagan falta para la tarea.`;

const MODO_APROBACION_TEXTO: Record<McpModoAprobacion, string> = {
  sensibles: 'Las acciones sensibles quedan pendientes de aprobación; el resto se aplica al instante.',
  todas: 'Todas las acciones de escritura quedan pendientes de aprobación.',
  ninguna: 'Todas las acciones se aplican al instante, también las sensibles. Solo crear_campania requiere aprobación.',
};

function texto(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] };
}

function errorTexto(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/** Envuelve un handler para que los errores lleguen al modelo como texto y no como excepción. */
function seguro<A>(nombre: string, fn: (args: A) => Promise<CallToolResult>) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return await fn(args);
    } catch (err: any) {
      if (err instanceof McpUserError || err instanceof McpConflictError) return errorTexto(err.message);
      logger.error(`[MCP] Error en ${nombre}:`, err);
      return errorTexto(`Error interno ejecutando ${nombre}. Probá de nuevo o revisalo desde el panel.`);
    }
  };
}

function accionPublica(a: McpAccion) {
  return {
    id: a.id,
    herramienta: a.herramienta,
    descripcion: a.descripcion,
    estado: a.estado,
    requiere_aprobacion: a.requiere_aprobacion,
    resultado: a.resultado,
    error: a.error,
    creada: a.created_at,
    resuelta: a.resuelta_at,
    revertida: a.revertida_at,
    se_puede_revertir: a.estado === 'ejecutada',
  };
}

// ---------------------------------------------------------------------------
// Consultas de lectura
// ---------------------------------------------------------------------------

const ESTADO_SQL = `CASE
  WHEN e.status = 'cancelled' OR p.status IN ('cancelled','failed') THEN 'cancelado'
  WHEN p.status = 'paid' AND e.status = 'local' THEN 'venta_local'
  WHEN p.status = 'paid' AND e.status = 'shipped' THEN 'enviado'
  WHEN p.status = 'paid' THEN 'para_despachar'
  ELSE 'pendiente' END`;

const ENVIO_JOIN = `LEFT JOIN envios e ON e.id = (
  SELECT e2.id FROM envios e2 WHERE e2.id_pedido = p.id ORDER BY e2.fecha DESC LIMIT 1
)`;

async function resumenNegocio() {
  const [ventas] = await sequelize.query<any>(
    `SELECT
       COALESCE(SUM(CASE WHEN p.status='paid' AND p.fecha >= CURDATE() THEN p.total END),0) AS facturado_hoy,
       COALESCE(SUM(CASE WHEN p.status='paid' AND p.fecha >= CURDATE() THEN 1 END),0) AS pedidos_hoy,
       COALESCE(SUM(CASE WHEN p.status='paid' AND p.fecha >= DATE_SUB(NOW(), INTERVAL 7 DAY) THEN p.total END),0) AS facturado_7d,
       COALESCE(SUM(CASE WHEN p.status='paid' AND p.fecha >= DATE_SUB(NOW(), INTERVAL 7 DAY) THEN 1 END),0) AS pedidos_7d,
       COALESCE(SUM(CASE WHEN p.status='paid' AND p.fecha >= DATE_SUB(NOW(), INTERVAL 30 DAY) THEN p.total END),0) AS facturado_30d,
       COALESCE(SUM(CASE WHEN p.status='paid' AND p.fecha >= DATE_SUB(NOW(), INTERVAL 30 DAY) THEN 1 END),0) AS pedidos_30d,
       COALESCE(SUM(CASE WHEN p.status='pending' THEN 1 END),0) AS esperando_pago,
       COALESCE(SUM(CASE WHEN p.status='paid' AND (e.status IS NULL OR e.status NOT IN ('shipped','cancelled','local')) THEN 1 END),0) AS para_despachar
     FROM pedidos p ${ENVIO_JOIN}`,
    { type: QueryTypes.SELECT }
  );
  const [espera] = await sequelize.query<any>(`SELECT COUNT(*) AS total FROM usuario_lista_espera`, {
    type: QueryTypes.SELECT,
  });
  const [productos, lote, mantenimiento] = await Promise.all([
    getAllProducts(),
    lotesService.getLoteActual(),
    getSetting('maintenance_mode'),
  ]);
  const num = (v: unknown) => Number(v) || 0;
  return {
    ventas_pagadas: {
      hoy: { pedidos: num(ventas.pedidos_hoy), facturado: num(ventas.facturado_hoy) },
      ultimos_7_dias: { pedidos: num(ventas.pedidos_7d), facturado: num(ventas.facturado_7d) },
      ultimos_30_dias: { pedidos: num(ventas.pedidos_30d), facturado: num(ventas.facturado_30d) },
    },
    pedidos_esperando_pago: num(ventas.esperando_pago),
    pedidos_para_despachar: num(ventas.para_despachar),
    lista_de_espera: num(espera?.total),
    lote_actual: lote ? { id: lote.id, nombre: lote.nombre } : null,
    modo_mantenimiento: mantenimiento?.value === 'true',
    stock: productos.map((p) => ({ id: p.id, nombre: p.name, stock: p.stock, estado: p.status })),
  };
}

const buscarPedidosShape = {
  estado: z.enum(['pendiente', 'para_despachar', 'enviado', 'cancelado', 'venta_local']).optional(),
  texto: z.string().min(2).max(100).optional().describe('Busca en nombre, email, DNI, teléfono o tracking'),
  lote_id: z.number().int().positive().optional(),
  desde: z.string().optional().describe('Fecha inicial YYYY-MM-DD'),
  hasta: z.string().optional().describe('Fecha final YYYY-MM-DD (inclusive)'),
  limite: z.number().int().min(1).max(50).optional().describe('Máximo de resultados (default 20)'),
};

async function buscarPedidos(a: {
  estado?: string;
  texto?: string;
  lote_id?: number;
  desde?: string;
  hasta?: string;
  limite?: number;
}) {
  const where: string[] = [];
  const r: Record<string, unknown> = {};
  if (a.estado) {
    where.push(`${ESTADO_SQL} = :estado`);
    r.estado = a.estado;
  }
  if (a.texto) {
    where.push(
      `(e.nombre_cliente LIKE :q OR e.email_cliente LIKE :q OR e.dni_cliente LIKE :q OR e.telefono_cliente LIKE :q OR e.tracking_code LIKE :q)`
    );
    r.q = `%${a.texto}%`;
  }
  if (a.lote_id) {
    where.push('p.lote_id = :lote');
    r.lote = a.lote_id;
  }
  const fecha = /^\d{4}-\d{2}-\d{2}$/;
  if (a.desde) {
    if (!fecha.test(a.desde)) throw new McpUserError('"desde" debe ser YYYY-MM-DD');
    where.push('p.fecha >= :desde');
    r.desde = a.desde;
  }
  if (a.hasta) {
    if (!fecha.test(a.hasta)) throw new McpUserError('"hasta" debe ser YYYY-MM-DD');
    where.push('p.fecha < DATE_ADD(:hasta, INTERVAL 1 DAY)');
    r.hasta = a.hasta;
  }
  const limite = a.limite ?? 20;
  const rows = await sequelize.query<any>(
    `SELECT p.id, p.fecha, p.total, p.cupon_codigo, p.lote_id, ${ESTADO_SQL} AS estado,
       e.nombre_cliente, e.email_cliente, e.provincia, e.ciudad, e.tracking_code,
       (SELECT GROUP_CONCAT(CONCAT(pi.cantidad, 'x ', pi.title) SEPARATOR ', ') FROM pedido_items pi WHERE pi.id_pedido = p.id) AS items
     FROM pedidos p ${ENVIO_JOIN}
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY p.fecha DESC
     LIMIT ${limite}`,
    { replacements: r, type: QueryTypes.SELECT }
  );
  return { cantidad: rows.length, pedidos: rows.map((p) => ({ ...p, total: Number(p.total) })) };
}

async function verPedido(id: number) {
  const pedidos = await sequelize.query<any>(`SELECT * FROM pedidos WHERE id = ?`, {
    replacements: [id],
    type: QueryTypes.SELECT,
  });
  if (!pedidos.length) throw new McpUserError(`No existe el pedido #${id}.`);
  const [items, envios, pagos] = await Promise.all([
    sequelize.query<any>(`SELECT id_producto, title, cantidad, precio_unitario FROM pedido_items WHERE id_pedido = ?`, {
      replacements: [id],
      type: QueryTypes.SELECT,
    }),
    sequelize.query<any>(`SELECT * FROM envios WHERE id_pedido = ? ORDER BY fecha DESC LIMIT 1`, {
      replacements: [id],
      type: QueryTypes.SELECT,
    }),
    sequelize.query<any>(`SELECT mp_payment_id, status, payment_method, total, fecha FROM pagos WHERE id_pedido = ? ORDER BY fecha DESC`, {
      replacements: [id],
      type: QueryTypes.SELECT,
    }),
  ]);
  const p = pedidos[0];
  const e = envios[0] ?? null;
  return {
    id: p.id,
    fecha: p.fecha,
    estado: estadoEfectivo(p.status, e?.status ?? null),
    total: Number(p.total),
    cupon: p.cupon_codigo ? { codigo: p.cupon_codigo, descuento: Number(p.cupon_descuento) } : null,
    lote_id: p.lote_id,
    items: items.map((i) => ({ ...i, precio_unitario: Number(i.precio_unitario) })),
    envio: e
      ? {
          costo: Number(e.costo),
          estado_envio: e.status,
          tracking: e.tracking_code,
          cliente: {
            nombre: e.nombre_cliente,
            email: e.email_cliente,
            dni: e.dni_cliente,
            telefono: e.telefono_cliente,
          },
          direccion: [e.direccion, e.numero, e.extra].filter(Boolean).join(' '),
          ciudad: e.ciudad,
          provincia: e.provincia,
          codigo_postal: e.codigo_postal,
        }
      : null,
    pagos: pagos.map((pg) => ({ ...pg, total: Number(pg.total) })),
  };
}

async function ventasPorProducto(a: { desde?: string; hasta?: string; lote_id?: number }) {
  const where = [`p.status = 'paid'`];
  const r: Record<string, unknown> = {};
  const fecha = /^\d{4}-\d{2}-\d{2}$/;
  if (a.desde) {
    if (!fecha.test(a.desde)) throw new McpUserError('"desde" debe ser YYYY-MM-DD');
    where.push('p.fecha >= :desde');
    r.desde = a.desde;
  }
  if (a.hasta) {
    if (!fecha.test(a.hasta)) throw new McpUserError('"hasta" debe ser YYYY-MM-DD');
    where.push('p.fecha < DATE_ADD(:hasta, INTERVAL 1 DAY)');
    r.hasta = a.hasta;
  }
  if (a.lote_id) {
    where.push('p.lote_id = :lote');
    r.lote = a.lote_id;
  }
  const rows = await sequelize.query<any>(
    `SELECT pi.id_producto, MAX(pi.title) AS producto, SUM(pi.cantidad) AS unidades,
       SUM(pi.cantidad * pi.precio_unitario) AS facturado, COUNT(DISTINCT p.id) AS pedidos
     FROM pedido_items pi JOIN pedidos p ON p.id = pi.id_pedido
     WHERE ${where.join(' AND ')}
     GROUP BY pi.id_producto ORDER BY unidades DESC`,
    { replacements: r, type: QueryTypes.SELECT }
  );
  return rows.map((x) => ({ ...x, unidades: Number(x.unidades), facturado: Number(x.facturado), pedidos: Number(x.pedidos) }));
}

async function listaEsperaResumen() {
  const [total] = await sequelize.query<any>(`SELECT COUNT(*) AS n FROM usuario_lista_espera`, { type: QueryTypes.SELECT });
  const porProvincia = await sequelize.query<any>(
    `SELECT provincia, COUNT(*) AS cantidad FROM usuario_lista_espera GROUP BY provincia ORDER BY cantidad DESC`,
    { type: QueryTypes.SELECT }
  );
  const ultimos7 = await sequelize.query<any>(
    `SELECT COUNT(*) AS n FROM usuario_lista_espera WHERE fecha_registro >= DATE_SUB(NOW(), INTERVAL 7 DAY)`,
    { type: QueryTypes.SELECT }
  );
  return {
    total: Number(total?.n) || 0,
    nuevos_ultimos_7_dias: Number(ultimos7[0]?.n) || 0,
    por_provincia: porProvincia.map((p) => ({ provincia: p.provincia, cantidad: Number(p.cantidad) })),
  };
}

// ---------------------------------------------------------------------------
// Construcción del servidor
// ---------------------------------------------------------------------------

export function buildMcpServer(token: McpToken): McpServer {
  const server = new McpServer(
    { name: 'fernet-los-horneros', title: 'Fernet Los Horneros — Admin', version: '1.0.0' },
    { instructions: INSTRUCCIONES }
  );

  const leer = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  server.registerTool(
    'resumen_negocio',
    {
      title: 'Resumen del negocio',
      description: 'Ventas pagadas (hoy, 7 y 30 días), pedidos esperando pago y para despachar, stock, lista de espera, lote actual y modo mantenimiento.',
      inputSchema: {},
      annotations: leer,
    },
    seguro('resumen_negocio', async () => texto(await resumenNegocio()))
  );

  server.registerTool(
    'listar_productos',
    {
      title: 'Listar productos',
      description: 'Todos los productos con id, precio, stock, estado y límite por compra.',
      inputSchema: {},
      annotations: leer,
    },
    seguro('listar_productos', async () => {
      const productos = await getAllProducts();
      return texto(
        productos.map((p) => ({
          id: p.id,
          nombre: p.name,
          precio: Number(p.price),
          stock: p.stock,
          estado: p.status,
          limite_por_compra: p.limite,
          descripcion: p.description,
        }))
      );
    })
  );

  server.registerTool(
    'buscar_pedidos',
    {
      title: 'Buscar pedidos',
      description: 'Busca pedidos por estado, texto (cliente/email/DNI/tracking), lote o rango de fechas. Devuelve los más recientes primero.',
      inputSchema: buscarPedidosShape,
      annotations: leer,
    },
    seguro('buscar_pedidos', async (a) => texto(await buscarPedidos(a)))
  );

  server.registerTool(
    'ver_pedido',
    {
      title: 'Ver detalle de un pedido',
      description: 'Detalle completo de un pedido: ítems, cliente, dirección, envío, tracking y pagos.',
      inputSchema: { pedido_id: z.number().int().positive() },
      annotations: leer,
    },
    seguro('ver_pedido', async ({ pedido_id }) => texto(await verPedido(pedido_id)))
  );

  server.registerTool(
    'ventas_por_producto',
    {
      title: 'Ventas por producto',
      description: 'Unidades y facturación por producto (solo pedidos pagados), con filtro opcional por fechas o lote.',
      inputSchema: {
        desde: z.string().optional().describe('YYYY-MM-DD'),
        hasta: z.string().optional().describe('YYYY-MM-DD (inclusive)'),
        lote_id: z.number().int().positive().optional(),
      },
      annotations: leer,
    },
    seguro('ventas_por_producto', async (a) => texto(await ventasPorProducto(a)))
  );

  server.registerTool(
    'listar_cupones',
    {
      title: 'Listar cupones',
      description: 'Todos los cupones con tipo, valor, usos, vencimiento y si están activos.',
      inputSchema: {},
      annotations: leer,
    },
    seguro('listar_cupones', async () => {
      const rows = await sequelize.query<any>(
        `SELECT codigo, tipo_descuento, valor, usos_actuales, fecha_expiracion, activo FROM cupones ORDER BY created_at DESC`,
        { type: QueryTypes.SELECT }
      );
      return texto(rows.map((c) => ({ ...c, valor: Number(c.valor), activo: Boolean(Number(c.activo)) })));
    })
  );

  server.registerTool(
    'listar_lotes',
    {
      title: 'Listar lotes',
      description: 'Lotes de producción y cuál es el actual.',
      inputSchema: {},
      annotations: leer,
    },
    seguro('listar_lotes', async () => {
      const lotes = await lotesService.getAllLotes();
      return texto(lotes.map((l) => ({ id: l.id, nombre: l.nombre, actual: Boolean(l.activo), creado: l.fecha_creacion })));
    })
  );

  server.registerTool(
    'estado_produccion',
    {
      title: 'Estado de producción',
      description: 'Barriles con su estado, litros, proceso activo y alertas de mezcla pendiente.',
      inputSchema: {},
      annotations: leer,
    },
    seguro('estado_produccion', async () => {
      const barriles: any[] = await produccionService.getAllBarriles();
      return texto(
        barriles.map((b) => ({
          id: b.id,
          identificador: b.identificador,
          nombre: b.nombre,
          categoria: b.categoria_nombre,
          estado: b.estado,
          litros: `${Number(b.litros_actuales)}/${Number(b.capacidad_litros)}`,
          proceso: b.proceso_activo_nombre,
          fin_proceso: b.proceso_activo_fin,
          ultima_mezcla: b.ultima_mezcla,
        }))
      );
    })
  );

  server.registerTool(
    'lista_espera_resumen',
    {
      title: 'Resumen de lista de espera',
      description: 'Cantidad de inscriptos en la lista de espera, nuevos de la última semana y distribución por provincia.',
      inputSchema: {},
      annotations: leer,
    },
    seguro('lista_espera_resumen', async () => texto(await listaEsperaResumen()))
  );

  server.registerTool(
    'opciones_campania',
    {
      title: 'Opciones para una campaña de email',
      description: 'Plantillas, audiencias, lotes, estados de pedido y provincias que se pueden elegir para un envío masivo.',
      inputSchema: {},
      annotations: leer,
    },
    seguro('opciones_campania', async () => texto(await opcionesCampania()))
  );

  server.registerTool(
    'previsualizar_campania',
    {
      title: 'Vista previa de una campaña',
      description:
        'Muestra asunto, contenido, audiencia y cantidad exacta de destinatarios SIN enviar nada. ' +
        'Devuelve el codigo_confirmacion que necesita crear_campania.',
      inputSchema: opcionesCampaniaShape,
      annotations: leer,
    },
    seguro('previsualizar_campania', async (args) => texto(await previsualizarCampania(args)))
  );

  server.registerTool(
    'ver_campanias',
    {
      title: 'Ver campañas de email',
      description: 'Últimas campañas con su estado y cuántos emails se enviaron o fallaron.',
      inputSchema: { limite: z.number().int().min(1).max(50).optional() },
      annotations: leer,
    },
    seguro('ver_campanias', async ({ limite }) => {
      const { campaigns } = await campaignService.getCampaigns({ limit: limite ?? 10 });
      return texto(
        campaigns.map((c) => ({
          id: c.id,
          nombre: c.nombre,
          asunto: c.asunto,
          estado: c.estado,
          destinatarios: c.total_destinatarios,
          enviados: c.enviados_count,
          fallidos: c.fallidos_count,
          creada: c.created_at,
          finalizada: c.fecha_fin,
        }))
      );
    })
  );

  server.registerTool(
    'ver_configuracion',
    {
      title: 'Ver configuración de la tienda',
      description: 'Monto mínimo de compra, costo de envío general, tarifas por provincia/ciudad y modo mantenimiento.',
      inputSchema: {},
      annotations: leer,
    },
    seguro('ver_configuracion', async () => {
      const valores = await Promise.all(CONFIG_CLAVES.map(async (k) => [k, (await getSetting(k))?.value ?? null] as const));
      return texto(Object.fromEntries(valores));
    })
  );

  server.registerTool(
    'historial_acciones',
    {
      title: 'Historial de acciones MCP',
      description: 'Acciones de escritura pedidas por esta conexión: ejecutadas, pendientes de aprobación, revertidas, etc.',
      inputSchema: {
        estado: z.enum(['pendiente', 'ejecutada', 'rechazada', 'revertida', 'fallida', 'expirada']).optional(),
        limite: z.number().int().min(1).max(50).optional(),
      },
      annotations: leer,
    },
    seguro('historial_acciones', async ({ estado, limite }) => {
      await expirePendingAcciones();
      const acciones = await listAcciones({ estado, tokenId: token.id, limit: limite ?? 20 });
      return texto(acciones.map(accionPublica));
    })
  );

  server.registerTool(
    'consultar_accion',
    {
      title: 'Consultar una acción',
      description: 'Estado de una acción (por ejemplo, si una acción pendiente ya fue aprobada o rechazada).',
      inputSchema: { accion_id: z.number().int().positive() },
      annotations: leer,
    },
    seguro('consultar_accion', async ({ accion_id }) => {
      await expirePendingAcciones();
      const a = await getAccion(accion_id);
      if (!a || a.token_id !== token.id) throw new McpUserError('No existe esa acción para esta conexión.');
      return texto(accionPublica(a));
    })
  );

  server.registerTool(
    'que_puedo_hacer',
    {
      title: 'Qué permite esta conexión',
      description: 'Lista qué acciones de escritura están disponibles, cuáles requieren aprobación y qué está bloqueado.',
      inputSchema: {},
      annotations: leer,
    },
    seguro('que_puedo_hacer', async () =>
      texto({
        permisos_de_esta_conexion: token.permisos,
        modo_aprobacion: MODO_APROBACION_TEXTO[(await getMcpConfig()).modoAprobacion],
        escritura: token.permisos === 'escritura' ? WRITE_ACTIONS.map((w) => ({ herramienta: w.name, que_hace: w.description })) : [],
        bloqueado_siempre: ACCIONES_BLOQUEADAS,
      })
    )
  );

  if (token.permisos !== 'escritura') return server;

  // -------------------------------------------------------------------------
  // Escritura
  // -------------------------------------------------------------------------

  for (const def of WRITE_ACTIONS) {
    server.registerTool(
      def.name,
      {
        title: def.title,
        description: def.description,
        inputSchema: def.shape,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      seguro(def.name, async (args: unknown) => {
        const r = await solicitarAccion({ tokenId: token.id }, def.name, args);
        const payload = { accion_id: r.accion_id, estado: r.estado, mensaje: r.mensaje };
        return r.estado === 'rechazada' || r.estado === 'fallida'
          ? { ...texto(payload), isError: true }
          : texto(payload);
      })
    );
  }

  server.registerTool(
    'revertir_accion',
    {
      title: 'Revertir una acción',
      description:
        'Deshace una acción ejecutada por esta conexión, restaurando el estado anterior. Si el dato cambió después ' +
        '(por ejemplo, entraron ventas), no revierte y avisa: en ese caso se resuelve desde el panel.',
      inputSchema: { accion_id: z.number().int().positive() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    seguro('revertir_accion', async ({ accion_id }) => {
      const { mensaje } = await revertirAccion(accion_id, { force: false, soloTokenId: token.id });
      return texto(`Acción #${accion_id} revertida. ${mensaje}`);
    })
  );

  server.registerTool(
    'cancelar_accion_pendiente',
    {
      title: 'Cancelar una acción pendiente',
      description: 'Retira una acción que todavía está pendiente de aprobación (por ejemplo, si el usuario se arrepintió).',
      inputSchema: { accion_id: z.number().int().positive() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    seguro('cancelar_accion_pendiente', async ({ accion_id }) => {
      const a = await getAccion(accion_id);
      if (!a || a.token_id !== token.id) throw new McpUserError('No existe esa acción para esta conexión.');
      await rechazarAccion(accion_id, 'Cancelada desde el chat');
      return texto(`Acción #${accion_id} cancelada; no se aplicará.`);
    })
  );

  return server;
}
