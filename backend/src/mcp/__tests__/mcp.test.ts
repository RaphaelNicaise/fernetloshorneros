import express from 'express';
import request from 'supertest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

jest.mock('@/config/database', () => ({
  __esModule: true,
  default: { query: jest.fn(), transaction: jest.fn() },
  connectDB: jest.fn(),
}));

jest.mock('@/mcp/mcpStore', () => {
  const actual = jest.requireActual('@/mcp/mcpStore');
  return {
    ...actual,
    getMcpConfig: jest.fn(),
    findActiveToken: jest.fn(),
    insertAccion: jest.fn(),
    markAccionEjecutada: jest.fn(),
    markAccionEstado: jest.fn(),
    claimAccion: jest.fn(),
    getAccion: jest.fn(),
    expirePendingAcciones: jest.fn(),
    listAcciones: jest.fn(),
  };
});

jest.mock('@/services/productService', () => ({
  getAllProducts: jest.fn(),
  getProductById: jest.fn(),
}));

jest.mock('@/services/audiencesService', () => ({
  audiencesService: { getRecipients: jest.fn(), getProvinces: jest.fn() },
}));
jest.mock('@/services/emailTemplateService', () => ({
  emailTemplateService: { getTemplate: jest.fn(), getAllTemplates: jest.fn() },
}));
jest.mock('@/services/campaignService', () => ({
  campaignService: { createCampaignWithRecipients: jest.fn(), getCampaignById: jest.fn(), getCampaigns: jest.fn() },
}));
jest.mock('@/services/campaignWorker', () => ({
  campaignWorker: { startCampaignWorker: jest.fn(), cancelCampaign: jest.fn() },
}));

import sequelize from '@/config/database';
import { audiencesService } from '@/services/audiencesService';
import { emailTemplateService } from '@/services/emailTemplateService';
import { campaignService } from '@/services/campaignService';
import { campaignWorker } from '@/services/campaignWorker';
import * as store from '@/mcp/mcpStore';
import { getProductById } from '@/services/productService';
import { buildMcpServer } from '@/mcp/server';
import { aprobarAccion, revertirAccion, solicitarAccion, McpConflictError } from '@/mcp/actions';
import { mcpRouter } from '@/routes/mcp';

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

const tokenLectura: store.McpToken = {
  id: 1,
  nombre: 'solo lectura',
  token_prefix: 'flh_mcp_abcd',
  permisos: 'lectura',
  activo: true,
  ultimo_uso: null,
  created_at: new Date(),
  revocado_at: null,
};
const tokenEscritura: store.McpToken = { ...tokenLectura, id: 2, permisos: 'escritura' };

const producto = {
  id: 'fernet-750',
  name: 'Fernet 750ml',
  description: 'x',
  price: 15000,
  image: '',
  limite: 0,
  stock: 10,
  status: 'disponible' as const,
};

async function conectar(token: store.McpToken) {
  const server = buildMcpServer(token);
  const client = new Client({ name: 'test', version: '1.0.0' });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverT), client.connect(clientT)]);
  return client;
}

beforeEach(() => {
  mocked(store.getMcpConfig).mockResolvedValue({ enabled: true, modoAprobacion: 'sensibles' });
  mocked(store.insertAccion).mockResolvedValue(42);
  mocked(getProductById).mockResolvedValue(producto);
});

describe('servidor MCP: herramientas expuestas', () => {
  it('un token de solo lectura no ve herramientas de escritura', async () => {
    const client = await conectar(tokenLectura);
    const { tools } = await client.listTools();
    const nombres = tools.map((t) => t.name);
    expect(nombres).toContain('resumen_negocio');
    expect(nombres).toContain('buscar_pedidos');
    expect(nombres).not.toContain('actualizar_stock');
    expect(nombres).not.toContain('revertir_accion');
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it('un token de escritura ve las acciones y ninguna herramienta de borrado', async () => {
    const client = await conectar(tokenEscritura);
    const { tools } = await client.listTools();
    const nombres = tools.map((t) => t.name);
    expect(nombres).toEqual(expect.arrayContaining(['actualizar_stock', 'cambiar_estado_pedido', 'revertir_accion']));
    expect(nombres.some((n) => /eliminar|borrar|delete|backup/i.test(n))).toBe(false);
  });

  it('una acción sensible queda pendiente y no toca la base', async () => {
    const client = await conectar(tokenEscritura);
    const res: any = await client.callTool({
      name: 'actualizar_producto',
      arguments: { producto_id: 'fernet-750', precio: 18000 },
    });
    const payload = JSON.parse(res.content[0].text);
    expect(payload.estado).toBe('pendiente');
    expect(store.insertAccion).toHaveBeenCalledWith(expect.objectContaining({ estado: 'pendiente', requiereAprobacion: true }));
    expect(sequelize.query).not.toHaveBeenCalled();
  });

  it('parámetros inválidos devuelven error sin registrar nada', async () => {
    const client = await conectar(tokenEscritura);
    const res: any = await client.callTool({ name: 'actualizar_producto', arguments: { producto_id: 'fernet-750' } });
    expect(res.isError).toBe(true);
    expect(store.insertAccion).not.toHaveBeenCalled();
  });
});

describe('flujo de acciones', () => {
  it('modo "todas" exige aprobación incluso para acciones no sensibles', async () => {
    mocked(store.getMcpConfig).mockResolvedValue({ enabled: true, modoAprobacion: 'todas' });
    const r = await solicitarAccion({ tokenId: 2 }, 'actualizar_stock', { producto_id: 'fernet-750', stock: 5 });
    expect(r.estado).toBe('pendiente');
  });

  it('modo "ninguna" aplica al instante una acción sensible', async () => {
    mocked(store.getMcpConfig).mockResolvedValue({ enabled: true, modoAprobacion: 'ninguna' });
    mocked(sequelize.query).mockResolvedValue([[], 1]);
    const r = await solicitarAccion({ tokenId: 2 }, 'actualizar_producto', { producto_id: 'fernet-750', precio: 18000 });
    expect(r.estado).toBe('ejecutada');
    expect(store.insertAccion).toHaveBeenLastCalledWith(expect.objectContaining({ requiereAprobacion: false }));
  });

  it('una acción no sensible se ejecuta y guarda snapshots', async () => {
    mocked(getProductById)
      .mockResolvedValueOnce(producto) // describir
      .mockResolvedValueOnce(producto) // ejecutar: antes
      .mockResolvedValueOnce({ ...producto, stock: 5 }); // ejecutar: después
    mocked(sequelize.query).mockResolvedValue([[], 1]);
    const r = await solicitarAccion({ tokenId: 2 }, 'actualizar_stock', { producto_id: 'fernet-750', stock: 5 });
    expect(r.estado).toBe('ejecutada');
    expect(store.markAccionEjecutada).toHaveBeenCalledWith(42, {
      antes: { producto_id: 'fernet-750', stock: 10, status: 'disponible' },
      despues: { producto_id: 'fernet-750', stock: 5, status: 'disponible' },
      resultado: expect.any(String),
    });
  });

  const accionStock = {
    id: 7,
    token_id: 2,
    herramienta: 'actualizar_stock',
    estado: 'ejecutada',
    snapshot_antes: { producto_id: 'fernet-750', stock: 10, status: 'disponible' },
    snapshot_despues: { producto_id: 'fernet-750', stock: 5, status: 'disponible' },
  };

  it('revertir detecta conflicto si el dato cambió después y no pisa nada', async () => {
    mocked(store.getAccion).mockResolvedValue(accionStock);
    mocked(store.claimAccion).mockResolvedValue(true);
    mocked(getProductById).mockResolvedValue({ ...producto, stock: 3 }); // entraron ventas
    await expect(revertirAccion(7, { force: false })).rejects.toBeInstanceOf(McpConflictError);
    expect(sequelize.query).not.toHaveBeenCalled();
    // vuelve a quedar como ejecutada para poder reintentar o forzar
    expect(store.claimAccion).toHaveBeenLastCalledWith(7, 'revertida', 'ejecutada');
  });

  it('revertir restaura el estado anterior cuando no hubo cambios', async () => {
    mocked(store.getAccion).mockResolvedValue(accionStock);
    mocked(store.claimAccion).mockResolvedValue(true);
    mocked(getProductById).mockResolvedValue({ ...producto, stock: 5 });
    mocked(sequelize.query).mockResolvedValue([[], 1]);
    await revertirAccion(7, { force: false });
    expect(sequelize.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE productos SET stock = ?'),
      expect.objectContaining({ replacements: [10, 'disponible', 'fernet-750'] })
    );
    expect(store.markAccionEstado).toHaveBeenCalledWith(7, 'revertida', expect.anything());
  });

  it('desde el chat no se pueden revertir acciones de otra conexión', async () => {
    mocked(store.getAccion).mockResolvedValue({ ...accionStock, token_id: 99 });
    await expect(revertirAccion(7, { force: false, soloTokenId: 2 })).rejects.toThrow(/misma conexión/);
  });
});

describe('campañas de email', () => {
  const opciones = { plantilla: 'promo', audiencias: ['compradores'], lote: 'todos', estados_pedido: ['enviado'] };
  const gente = (n: number) => Array.from({ length: n }, (_, i) => ({ email: `c${i}@test.com`, nombre: 'Cliente' }));

  beforeEach(() => {
    jest.clearAllMocks();
    mocked(emailTemplateService.getTemplate).mockResolvedValue({ subject: 'Hola {{nombre}}', html_content: '<p>Nuevo lote</p>' });
    mocked(audiencesService.getRecipients).mockResolvedValue(gente(20));
    mocked(store.claimAccion).mockResolvedValue(true);
    mocked(campaignService.createCampaignWithRecipients).mockResolvedValue({ id: 9 });
  });

  async function previsualizar(args: object = opciones) {
    const client = await conectar(tokenEscritura);
    const res: any = await client.callTool({ name: 'previsualizar_campania', arguments: args as any });
    return { isError: res.isError, texto: res.content[0].text as string };
  }

  async function pedido() {
    const p = JSON.parse((await previsualizar()).texto);
    return {
      nombre: 'Promo',
      ...opciones,
      destinatarios: p.destinatarios,
      codigo_confirmacion: p.codigo_confirmacion,
      pedido_envio_email: 'dale, mandá la campaña a los compradores',
    };
  }

  const aprobar = async (parametros: object) => {
    mocked(store.getAccion).mockResolvedValue({ id: 42, estado: 'pendiente', herramienta: 'crear_campania', parametros });
    await aprobarAccion(42);
  };

  it('la vista previa muestra contenido y cantidad, sin emails de clientes ni envíos', async () => {
    const { texto } = await previsualizar();
    expect(JSON.parse(texto)).toMatchObject({ asunto: 'Hola {{nombre}}', contenido: 'Nuevo lote', destinatarios: 20 });
    expect(texto).not.toContain('@test.com');
    expect(campaignService.createCampaignWithRecipients).not.toHaveBeenCalled();
  });

  it('exige elegir lote y estados para compradores', async () => {
    const r = await previsualizar({ plantilla: 'promo', audiencias: ['compradores'] });
    expect(r.isError).toBe(true);
    expect(r.texto).toMatch(/lote/);
  });

  it('rechaza plantillas con variables que quedarían sin completar', async () => {
    mocked(emailTemplateService.getTemplate).mockResolvedValue({ subject: 'Pedido {{pedidoId}}', html_content: '<p>x</p>' });
    expect((await previsualizar()).texto).toContain('{{pedidoId}}');
  });

  it.each(['Prueba', 'test lote 3', 'Demo envío'])('una campaña llamada "%s" no se registra ni se envía', async (nombre) => {
    const r = await solicitarAccion({ tokenId: 2 }, 'crear_campania', { ...(await pedido()), nombre });
    expect(r.estado).toBe('rechazada');
    expect(r.mensaje).toMatch(/previsualizar_campania/);
    expect(store.insertAccion).not.toHaveBeenCalled();
  });

  it.each([
    ['sin pedido explícito', undefined],
    ['un pedido de prueba', 'mandame un mail de prueba de la campaña'],
    ['un mensaje que no pide mandar', 'armá la campaña para los compradores'],
  ])('no registra ni envía la campaña con %s', async (_caso, pedido_envio_email) => {
    const r = await solicitarAccion({ tokenId: 2 }, 'crear_campania', { ...(await pedido()), pedido_envio_email });
    expect(r.estado).toBe('rechazada');
    expect(store.insertAccion).not.toHaveBeenCalled();
  });

  it.each([
    ['sin pedido explícito', undefined, false],
    ['un pedido de prueba', 'probá mandarle el mail de seguimiento', false],
    ['un pedido explícito', 'marcalo enviado y mandale el mail de seguimiento', true],
    ['un mensaje que solo cambia el estado', 'marcalo como enviado con el código de seguimiento TN123', false],
    ['un mail ya enviado', 'el mail ya fue enviado, marcalo', false],
    ['otra forma de pedirlo', 'hacé el envío del correo al cliente', true],
  ])('email de seguimiento con %s', async (_caso, pedido_envio_email, permitido) => {
    mocked(sequelize.query).mockResolvedValue([{ id: 5, status: 'paid', stock_reserved: 0, total: 1, nombre_cliente: 'Ana' }]);
    const r = await solicitarAccion({ tokenId: 2 }, 'cambiar_estado_pedido', {
      pedido_id: 5, estado: 'enviado', codigo_seguimiento: 'TN123', enviar_email: true, pedido_envio_email,
    });
    expect(r.estado === 'rechazada').toBe(!permitido);
    expect(store.insertAccion).toHaveBeenCalledTimes(permitido ? 1 : 0);
  });

  it('no registra la campaña sin un código de vista previa válido', async () => {
    const r = await solicitarAccion({ tokenId: 2 }, 'crear_campania', { ...(await pedido()), codigo_confirmacion: 'inventado' });
    expect(r.estado).toBe('rechazada');
    expect(store.insertAccion).not.toHaveBeenCalled();
  });

  it.each(['sensibles', 'ninguna'])('modo "%s": queda pendiente y solo envía al aprobarse', async (modoAprobacion) => {
    mocked(store.getMcpConfig).mockResolvedValue({ enabled: true, modoAprobacion });
    const args = await pedido();
    expect((await solicitarAccion({ tokenId: 2 }, 'crear_campania', args)).estado).toBe('pendiente');
    expect(campaignWorker.startCampaignWorker).not.toHaveBeenCalled();
    await aprobar(args);
    expect(campaignService.createCampaignWithRecipients).toHaveBeenCalledWith(
      expect.objectContaining({ template_key: 'promo', recipients: gente(20) })
    );
    expect(campaignWorker.startCampaignWorker).toHaveBeenCalledWith(9);
  });

  it.each([
    ['cambió la plantilla', () => mocked(emailTemplateService.getTemplate).mockResolvedValue({ subject: 'Otro', html_content: '<p>x</p>' })],
    ['creció mucho la audiencia', () => mocked(audiencesService.getRecipients).mockResolvedValue(gente(30))],
  ])('al aprobar no envía si %s', async (_caso, cambiar) => {
    const args = await pedido();
    cambiar();
    await aprobar(args);
    expect(store.markAccionEstado).toHaveBeenCalledWith(42, 'fallida', expect.anything());
    expect(campaignService.createCampaignWithRecipients).not.toHaveBeenCalled();
  });

  it('revertir frena una campaña en curso, pero no una terminada', async () => {
    mocked(store.getAccion).mockResolvedValue({
      id: 42, token_id: 2, estado: 'ejecutada', herramienta: 'crear_campania', snapshot_despues: { campania_id: 9 },
    });
    mocked(campaignService.getCampaignById).mockResolvedValue({ id: 9, estado: 'procesando', enviados_count: 3, total_destinatarios: 20 });
    await revertirAccion(42, { force: false });
    expect(campaignWorker.cancelCampaign).toHaveBeenCalledWith(9);

    mocked(campaignService.getCampaignById).mockResolvedValue({ id: 9, estado: 'completada', enviados_count: 20 });
    await expect(revertirAccion(42, { force: false })).rejects.toThrow(/no se pueden deshacer/);
  });
});

describe('búsqueda de pedidos', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mocked(sequelize.query).mockImplementation(async (sql: string) =>
      sql.includes('DISTINCT TRIM(provincia)') ? [{ provincia: 'Buenos Aires' }, { provincia: 'Córdoba' }] : []
    );
  });

  async function llamar(name: string, args: object) {
    const client = await conectar(tokenLectura);
    const res: any = await client.callTool({ name, arguments: args as any });
    return { isError: res.isError, texto: res.content[0].text as string };
  }
  const consultas = () => mocked(sequelize.query).mock.calls.filter(([sql]) => sql.includes('FROM pedidos p'));

  it('acepta un valor o una lista en el mismo filtro y los combina', async () => {
    await llamar('buscar_pedidos', { ciudad: ['Bahía Blanca', 'Córdoba'], provincia: 'cordoba', lote_id: 3 });
    const [sql, { replacements }] = consultas()[0];
    expect(sql).toContain('(e.ciudad LIKE :ciudad0 OR e.ciudad LIKE :ciudad1)');
    expect(replacements).toMatchObject({ ciudad0: '%Bahía Blanca%', ciudad1: '%Córdoba%', provincias: ['cordoba'], lotes: [3] });
  });

  it('una provincia inexistente avisa cuáles hay en vez de devolver vacío', async () => {
    const r = await llamar('buscar_pedidos', { provincia: 'Narnia' });
    expect(r.isError).toBe(true);
    expect(r.texto).toContain('Buenos Aires, Córdoba');
  });

  it('solo pide datos de contacto si se solicitan', async () => {
    await llamar('buscar_pedidos', {});
    expect(consultas().some(([sql]) => sql.includes('e.telefono_cliente'))).toBe(false);
    await llamar('buscar_pedidos', { incluir_contacto: true });
    expect(consultas().some(([sql]) => sql.includes('e.telefono_cliente'))).toBe(true);
  });

  it('interpreta las fechas en hora argentina y rechaza las inválidas', async () => {
    await llamar('buscar_pedidos', { desde: '2026-09-15', hasta: '2026-09-15' });
    expect(consultas()[0][1].replacements).toEqual({ desde: '2026-09-15 03:00:00', hasta: '2026-09-16 03:00:00' });
    expect((await llamar('buscar_pedidos', { desde: '2026-02-31' })).isError).toBe(true);
  });

  it('el resumen cuenta solo pedidos pagados si no se elige estado', async () => {
    const r = await llamar('resumen_pedidos', { agrupar_por: 'provincia', limite: 5 });
    expect(JSON.parse(r.texto).estados_incluidos).toEqual(['para_despachar', 'enviado', 'venta_local']);
  });
});

describe('endpoint HTTP /mcp', () => {
  const app = express();
  app.use(express.json());
  app.use('/mcp', mcpRouter);
  const headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
  const initialize = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
  };

  it('rechaza si MCP está deshabilitado', async () => {
    mocked(store.getMcpConfig).mockResolvedValue({ enabled: false, modoAprobacion: 'sensibles' });
    const res = await request(app).post('/mcp').set(headers).send(initialize);
    expect(res.status).toBe(403);
  });

  it('rechaza tokens inválidos', async () => {
    mocked(store.findActiveToken).mockResolvedValue(null);
    const res = await request(app).post('/mcp/flh_mcp_falso').set(headers).send(initialize);
    expect(res.status).toBe(401);
  });

  it('acepta token por URL o por header y responde initialize y tools/list', async () => {
    mocked(store.findActiveToken).mockResolvedValue(tokenLectura);
    const init = await request(app).post('/mcp/flh_mcp_valido').set(headers).send(initialize);
    expect(init.status).toBe(200);
    expect(init.body.result.serverInfo.name).toBe('fernet-los-horneros');

    const list = await request(app)
      .post('/mcp')
      .set({ ...headers, Authorization: 'Bearer flh_mcp_valido', 'mcp-protocol-version': '2025-06-18' })
      .send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    expect(list.status).toBe(200);
    expect(list.body.result.tools.length).toBeGreaterThan(5);
    expect(store.findActiveToken).toHaveBeenLastCalledWith('flh_mcp_valido');
  });

  it('GET no está permitido (servidor stateless)', async () => {
    const res = await request(app).get('/mcp');
    expect(res.status).toBe(405);
  });
});
