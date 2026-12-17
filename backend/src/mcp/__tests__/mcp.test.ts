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

import sequelize from '@/config/database';
import * as store from '@/mcp/mcpStore';
import { getProductById } from '@/services/productService';
import { buildMcpServer } from '@/mcp/server';
import { revertirAccion, solicitarAccion, McpConflictError } from '@/mcp/actions';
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
    expect(nombres.some((n) => /eliminar|borrar|delete|backup|campania|campaña/i.test(n))).toBe(false);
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
