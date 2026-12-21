import { QueryTypes } from 'sequelize';
import { z } from 'zod/v4';
import sequelize from '@/config/database';
import { McpUserError } from './errors';

/**
 * Búsqueda y totales de pedidos para MCP. Las dos herramientas comparten filtros:
 * los distintos filtros se combinan con "y"; varios valores en uno mismo, con "o".
 */

const ESTADOS = ['pendiente', 'para_despachar', 'enviado', 'cancelado', 'venta_local'] as const;
const ESTADOS_PAGADOS = ['para_despachar', 'enviado', 'venta_local'];

export const ESTADO_SQL = `CASE
  WHEN e.status = 'cancelled' OR p.status IN ('cancelled','failed') THEN 'cancelado'
  WHEN p.status = 'paid' AND e.status = 'local' THEN 'venta_local'
  WHEN p.status = 'paid' AND e.status = 'shipped' THEN 'enviado'
  WHEN p.status = 'paid' THEN 'para_despachar'
  ELSE 'pendiente' END`;

export const ENVIO_JOIN = `LEFT JOIN envios e ON e.id = (
  SELECT e2.id FROM envios e2 WHERE e2.id_pedido = p.id ORDER BY e2.fecha DESC LIMIT 1
)`;

/** Acepta un valor o una lista. */
const unoOVarios = <T extends z.ZodType>(item: T) => z.union([item, z.array(item).min(1).max(100)]).optional();
const textoCorto = z.string().trim().min(1).max(100);
const entero = z.number().int().positive();

export const filtrosPedidosShape = {
  pedido_id: unoOVarios(entero).describe('Uno o varios números de pedido'),
  estado: unoOVarios(z.enum(ESTADOS)).describe('Uno o varios estados'),
  texto: z.string().trim().min(2).max(100).optional().describe('Busca en nombre, email, DNI, teléfono, dirección o tracking'),
  provincia: unoOVarios(textoCorto).describe('Una o varias provincias (nombre completo, sin importar acentos)'),
  ciudad: unoOVarios(textoCorto).describe('Una o varias ciudades. Coincide por parte del nombre, sin importar acentos'),
  codigo_postal: unoOVarios(textoCorto).describe('Uno o varios códigos postales'),
  excluir_provincia: unoOVarios(textoCorto).describe('Todas menos estas provincias'),
  excluir_ciudad: unoOVarios(textoCorto).describe('Todas menos estas ciudades (por parte del nombre)'),
  lote_id: unoOVarios(entero).describe('Uno o varios lotes (ver listar_lotes)'),
  producto: unoOVarios(textoCorto).describe('Pedidos que incluyan estos productos: id exacto o parte del nombre. Las unidades cuentan solo estos productos'),
  unidades_min: entero.optional(),
  unidades_max: entero.optional(),
  total_min: z.number().min(0).optional().describe('Total del pedido en ARS'),
  total_max: z.number().min(0).optional().describe('Total del pedido en ARS'),
  cupon: unoOVarios(textoCorto).describe('Uno o varios códigos de cupón'),
  con_cupon: z.boolean().optional().describe('true: solo con cupón; false: solo sin cupón'),
  medio_pago: unoOVarios(textoCorto).describe('Medio de pago de MercadoPago, ej: credit_card, debit_card, account_money'),
  con_tracking: z.boolean().optional().describe('true: con código de seguimiento; false: sin código'),
  desde: z.string().optional().describe('YYYY-MM-DD o "YYYY-MM-DD HH:MM", hora argentina'),
  hasta: z.string().optional().describe('YYYY-MM-DD o "YYYY-MM-DD HH:MM", hora argentina (inclusive)'),
};

export type FiltrosPedidos = z.infer<z.ZodObject<typeof filtrosPedidosShape>>;

export const buscarPedidosShape = {
  ...filtrosPedidosShape,
  orden: z.enum(['mas_nuevos', 'mas_viejos', 'mayor_total', 'mas_unidades']).optional().describe('Default: mas_nuevos'),
  limite: z.number().int().min(1).max(200).optional().describe('Resultados por página (default 20, máximo 200)'),
  pagina: entero.optional().describe('Página, desde 1'),
  incluir_contacto: z
    .boolean()
    .optional()
    .describe('Agrega email, teléfono, DNI y dirección. Usar solo si hace falta para la tarea, por ejemplo para despachar'),
};

const DIMENSIONES = ['provincia', 'ciudad', 'estado', 'lote', 'producto', 'cupon', 'dia', 'mes'] as const;

export const resumenPedidosShape = {
  ...filtrosPedidosShape,
  agrupar_por: z.enum(DIMENSIONES),
  orden: z.enum(['unidades', 'pedidos', 'monto']).optional().describe('De mayor a menor (default unidades). dia y mes van por fecha'),
  limite: z.number().int().min(1).max(200).optional().describe('Cantidad de grupos (default 50), ej: 5 para un top 5'),
};

const lista = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const contiene = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;
const normalizar = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

/** Convierte fecha/hora argentina (UTC-3, sin horario de verano) al UTC que guarda la base. */
export function fechaArgentinaAUtc(valor: string, campo: 'desde' | 'hasta'): string {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?$/.exec(valor.trim());
  const d = m ? new Date(`${m[1]}T${m[2] ?? '00:00'}:00-03:00`) : null;
  // La vuelta a texto detecta fechas inexistentes, como 2026-02-31.
  const vuelta = d && !isNaN(d.getTime()) ? new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 10) : null;
  if (!m || !d || vuelta !== m[1]) throw new McpUserError(`"${campo}" debe ser una fecha válida YYYY-MM-DD o "YYYY-MM-DD HH:MM".`);
  // "hasta" es inclusivo: se compara con "<" contra el día o minuto siguiente.
  if (campo === 'hasta') d.setTime(d.getTime() + (m[2] ? 60_000 : 86_400_000));
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

async function validarProvincias(pedidas: string[]): Promise<void> {
  if (pedidas.length === 0) return;
  const rows = await sequelize.query<{ provincia: string }>(
    `SELECT DISTINCT TRIM(provincia) AS provincia FROM envios WHERE provincia IS NOT NULL AND provincia != '' ORDER BY provincia`,
    { type: QueryTypes.SELECT }
  );
  const existentes = new Set(rows.map((x) => normalizar(x.provincia)));
  const desconocidas = pedidas.filter((p) => !existentes.has(normalizar(p)));
  if (desconocidas.length > 0) {
    throw new McpUserError(
      `No hay pedidos con provincia: ${desconocidas.join(', ')}. Disponibles: ${rows.map((x) => x.provincia).join(', ')}.`
    );
  }
}

interface Consulta {
  from: string;
  where: string;
  condicionProducto: string;
  r: Record<string, unknown>;
}

async function armarConsulta(a: FiltrosPedidos): Promise<Consulta> {
  const where: string[] = [];
  const r: Record<string, unknown> = {};

  const en = (columna: string, clave: string, valores: unknown[]) => {
    if (valores.length === 0) return;
    where.push(`${columna} IN (:${clave})`);
    r[clave] = valores;
  };
  const alguno = (columna: string, clave: string, valores: string[]) =>
    valores
      .map((v, i) => {
        r[`${clave}${i}`] = contiene(v);
        return `${columna} LIKE :${clave}${i}`;
      })
      .join(' OR ');

  const provincias = lista(a.provincia);
  const sinProvincias = lista(a.excluir_provincia);
  await validarProvincias([...provincias, ...sinProvincias]);

  en('p.id', 'ids', lista(a.pedido_id));
  en(`(${ESTADO_SQL})`, 'estados', lista(a.estado));
  en('p.lote_id', 'lotes', lista(a.lote_id));
  en('TRIM(e.provincia)', 'provincias', provincias);
  en('TRIM(e.codigo_postal)', 'cps', lista(a.codigo_postal));
  en('p.cupon_codigo', 'cupones', lista(a.cupon));
  if (sinProvincias.length > 0) {
    where.push(`COALESCE(TRIM(e.provincia), '') NOT IN (:sinProvincias)`);
    r.sinProvincias = sinProvincias;
  }
  const ciudades = lista(a.ciudad);
  if (ciudades.length > 0) where.push(`(${alguno('e.ciudad', 'ciudad', ciudades)})`);
  const sinCiudades = lista(a.excluir_ciudad);
  if (sinCiudades.length > 0) where.push(`NOT (${alguno("COALESCE(e.ciudad, '')", 'sinCiudad', sinCiudades)})`);

  if (a.texto) {
    const columnas = ['nombre_cliente', 'email_cliente', 'dni_cliente', 'telefono_cliente', 'tracking_code'].map((c) => `e.${c}`);
    where.push(`(${[...columnas, `CONCAT_WS(' ', e.direccion, e.numero, e.extra)`].map((c) => `${c} LIKE :q`).join(' OR ')})`);
    r.q = contiene(a.texto);
  }
  if (a.con_cupon !== undefined) where.push(`COALESCE(p.cupon_codigo, '') ${a.con_cupon ? '!=' : '='} ''`);
  if (a.con_tracking !== undefined) where.push(`COALESCE(e.tracking_code, '') ${a.con_tracking ? '!=' : '='} ''`);

  const medios = lista(a.medio_pago);
  if (medios.length > 0) {
    where.push(`EXISTS (SELECT 1 FROM pagos pg WHERE pg.id_pedido = p.id AND pg.payment_method IN (:medios))`);
    r.medios = medios;
  }

  const comparar = (sql: string, clave: string, valor: unknown) => {
    if (valor === undefined) return;
    where.push(`${sql} :${clave}`);
    r[clave] = valor;
  };
  comparar('p.total >=', 'totalMin', a.total_min);
  comparar('p.total <=', 'totalMax', a.total_max);
  comparar('COALESCE(it.unidades, 0) >=', 'unidadesMin', a.unidades_min);
  comparar('COALESCE(it.unidades, 0) <=', 'unidadesMax', a.unidades_max);
  comparar('p.fecha >=', 'desde', a.desde && fechaArgentinaAUtc(a.desde, 'desde'));
  comparar('p.fecha <', 'hasta', a.hasta && fechaArgentinaAUtc(a.hasta, 'hasta'));

  const productos = lista(a.producto);
  let condicionProducto = '';
  if (productos.length > 0) {
    r.productos = productos;
    condicionProducto = `(pi.id_producto IN (:productos) OR ${alguno('pi.title', 'producto', productos)})`;
    where.push('it.id_pedido IS NOT NULL');
  }

  return {
    from: `FROM pedidos p ${ENVIO_JOIN}
      LEFT JOIN (
        SELECT pi.id_pedido, SUM(pi.cantidad) AS unidades FROM pedido_items pi
        ${condicionProducto && `WHERE ${condicionProducto}`} GROUP BY pi.id_pedido
      ) it ON it.id_pedido = p.id`,
    where: where.length ? `WHERE ${where.join(' AND ')}` : '',
    condicionProducto,
    r,
  };
}

const num = (v: unknown) => Number(v) || 0;

const ORDEN_BUSQUEDA = {
  mas_nuevos: 'p.fecha DESC, p.id DESC',
  mas_viejos: 'p.fecha ASC, p.id ASC',
  mayor_total: 'p.total DESC, p.id DESC',
  mas_unidades: 'unidades DESC, p.id DESC',
};

export async function buscarPedidos(a: z.infer<z.ZodObject<typeof buscarPedidosShape>>) {
  const { from, where, r } = await armarConsulta(a);
  const limite = a.limite ?? 20;
  const pagina = a.pagina ?? 1;
  const contacto = a.incluir_contacto
    ? ', e.email_cliente, e.telefono_cliente, e.dni_cliente, e.direccion, e.numero, e.extra, e.codigo_postal'
    : '';

  const [[totales], rows] = await Promise.all([
    sequelize.query<any>(`SELECT COUNT(*) AS pedidos, SUM(it.unidades) AS unidades, SUM(p.total) AS monto ${from} ${where}`, {
      replacements: r,
      type: QueryTypes.SELECT,
    }),
    sequelize.query<any>(
      `SELECT p.id, p.fecha, p.total, p.cupon_codigo, p.lote_id, ${ESTADO_SQL} AS estado,
         e.nombre_cliente, e.provincia, e.ciudad, e.tracking_code${contacto}, COALESCE(it.unidades, 0) AS unidades,
         (SELECT GROUP_CONCAT(CONCAT(x.cantidad, 'x ', x.title) SEPARATOR ', ') FROM pedido_items x WHERE x.id_pedido = p.id) AS items
       ${from} ${where}
       ORDER BY ${ORDEN_BUSQUEDA[a.orden ?? 'mas_nuevos']}
       LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`,
      { replacements: r, type: QueryTypes.SELECT }
    ),
  ]);

  const total = num(totales?.pedidos);
  const paginas = Math.ceil(total / limite);
  return {
    total_pedidos: total,
    total_unidades: num(totales?.unidades),
    total_monto: num(totales?.monto),
    pagina,
    paginas,
    ...(pagina < paginas && { aviso: `Hay más resultados: pedí la página ${pagina + 1} para seguir.` }),
    pedidos: rows.map((p) => ({ ...p, total: Number(p.total), unidades: num(p.unidades) })),
  };
}

const FECHA_LOCAL = 'DATE_SUB(p.fecha, INTERVAL 3 HOUR)';

const COLUMNAS_GRUPO: Record<(typeof DIMENSIONES)[number], Record<string, string>> = {
  provincia: { provincia: `COALESCE(NULLIF(TRIM(e.provincia), ''), 'Sin datos')` },
  ciudad: {
    ciudad: `COALESCE(NULLIF(TRIM(e.ciudad), ''), 'Sin datos')`,
    provincia: `COALESCE(NULLIF(TRIM(e.provincia), ''), 'Sin datos')`,
  },
  estado: { estado: ESTADO_SQL },
  lote: { lote_id: 'p.lote_id', lote: 'l.nombre' },
  producto: { producto_id: 'pi.id_producto' },
  cupon: { cupon: `COALESCE(NULLIF(p.cupon_codigo, ''), 'Sin cupón')` },
  dia: { dia: `DATE_FORMAT(${FECHA_LOCAL}, '%Y-%m-%d')` },
  mes: { mes: `DATE_FORMAT(${FECHA_LOCAL}, '%Y-%m')` },
};

export async function resumenPedidos(a: z.infer<z.ZodObject<typeof resumenPedidosShape>>) {
  const estados = a.estado === undefined ? ESTADOS_PAGADOS : lista<string>(a.estado);
  const { from, where, condicionProducto, r } = await armarConsulta({ ...a, estado: estados as FiltrosPedidos['estado'] });

  const porProducto = a.agrupar_por === 'producto';
  const joinExtra = porProducto
    ? `JOIN pedido_items pi ON pi.id_pedido = p.id ${condicionProducto && `AND ${condicionProducto}`}`
    : a.agrupar_por === 'lote'
      ? 'LEFT JOIN lotes l ON l.id = p.lote_id'
      : '';
  const metricas = porProducto
    ? 'MAX(pi.title) AS producto, COUNT(DISTINCT p.id) AS pedidos, SUM(pi.cantidad) AS unidades, SUM(pi.cantidad * pi.precio_unitario) AS monto'
    : 'COUNT(*) AS pedidos, COALESCE(SUM(it.unidades), 0) AS unidades, SUM(p.total) AS monto';

  const columnas = Object.entries(COLUMNAS_GRUPO[a.agrupar_por]);
  const porFecha = a.agrupar_por === 'dia' || a.agrupar_por === 'mes';
  const limite = a.limite ?? 50;
  const rows = await sequelize.query<any>(
    `SELECT ${columnas.map(([alias, sql]) => `${sql} AS ${alias}`).join(', ')}, ${metricas}
     ${from} ${joinExtra} ${where}
     GROUP BY ${columnas.map(([, sql]) => sql).join(', ')}
     ORDER BY ${porFecha ? `${a.agrupar_por} ASC` : `${a.orden ?? 'unidades'} DESC, pedidos DESC`}
     LIMIT ${limite + 1}`,
    { replacements: r, type: QueryTypes.SELECT }
  );
  return {
    agrupado_por: a.agrupar_por,
    estados_incluidos: estados,
    monto_es: porProducto ? 'cantidad por precio de los productos, sin envío ni descuentos' : 'total de los pedidos, con envío y descuentos',
    ...(rows.length > limite && { aviso: `Hay más grupos: se muestran los primeros ${limite}.` }),
    grupos: rows.slice(0, limite).map((g) => ({ ...g, pedidos: num(g.pedidos), unidades: num(g.unidades), monto: num(g.monto) })),
  };
}
