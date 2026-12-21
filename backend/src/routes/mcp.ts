import { Router, Request, Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { adminAuth } from '@/middleware/adminAuth';
import { buildMcpServer } from '@/mcp/server';
import {
  createToken,
  expirePendingAcciones,
  findActiveToken,
  getMcpConfig,
  listAcciones,
  listTokens,
  McpAccionEstado,
  McpToken,
  revokeToken,
  setMcpConfig,
} from '@/mcp/mcpStore';
import {
  ACCIONES_BLOQUEADAS,
  aprobarAccion,
  McpConflictError,
  McpUserError,
  rechazarAccion,
  revertirAccion,
  WRITE_ACTIONS,
} from '@/mcp/actions';
import { logger } from '@/utils/logger';

// ===========================================================================
// Endpoint MCP (Streamable HTTP, sin estado).
//   POST /mcp            con header  Authorization: Bearer <token>
//   POST /mcp/<token>    para clientes que solo aceptan una URL (Claude.ai, Claude Desktop)
// ===========================================================================

export const mcpRouter = Router();

// Rate limit simple en memoria por token: 120 requests por minuto.
const hits = new Map<number, { count: number; resetAt: number }>();
function rateLimited(tokenId: number): boolean {
  const now = Date.now();
  const rec = hits.get(tokenId);
  if (!rec || rec.resetAt <= now) {
    hits.set(tokenId, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  rec.count++;
  return rec.count > 120;
}

function jsonRpcError(res: Response, status: number, message: string) {
  return res.status(status).json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });
}

async function autenticar(req: Request, res: Response): Promise<McpToken | null> {
  const { enabled } = await getMcpConfig();
  if (!enabled) {
    jsonRpcError(res, 403, 'La conexión MCP está deshabilitada. Activala en el panel: Configuración → MCP.');
    return null;
  }
  const header = req.headers.authorization || '';
  const secret = (header.startsWith('Bearer ') ? header.slice(7) : '') || req.params.token || '';
  const token = await findActiveToken(secret.trim());
  if (!token) {
    jsonRpcError(res, 401, 'Token MCP inválido o revocado.');
    return null;
  }
  if (rateLimited(token.id)) {
    jsonRpcError(res, 429, 'Demasiadas solicitudes. Esperá un minuto.');
    return null;
  }
  return token;
}

async function handleMcpPost(req: Request, res: Response) {
  try {
    const token = await autenticar(req, res);
    if (!token) return;

    const server = buildMcpServer(token);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless: cada request es independiente
      enableJsonResponse: true, // respuesta JSON simple (evita problemas de buffering de SSE detrás de Nginx)
    });
    res.on('close', () => {
      transport.close().catch(() => undefined);
      server.close().catch(() => undefined);
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    logger.error('[MCP] Error manejando request:', error);
    if (!res.headersSent) jsonRpcError(res, 500, 'Error interno del servidor MCP');
  }
}

function methodNotAllowed(_req: Request, res: Response) {
  res.setHeader('Allow', 'POST');
  return jsonRpcError(res, 405, 'Método no permitido: este servidor MCP es stateless, usá POST.');
}

mcpRouter.post('/', handleMcpPost);
mcpRouter.post('/:token', handleMcpPost);
mcpRouter.get('/', methodNotAllowed);
mcpRouter.get('/:token', methodNotAllowed);
mcpRouter.delete('/', methodNotAllowed);
mcpRouter.delete('/:token', methodNotAllowed);

// ===========================================================================
// Gestión desde el panel (requiere sesión de admin): /admin/mcp/*
// ===========================================================================

export const mcpAdminRouter = Router();
mcpAdminRouter.use(adminAuth);

function handleError(res: Response, error: unknown) {
  if (error instanceof McpConflictError) return res.status(409).json({ message: error.message, conflict: true });
  if (error instanceof McpUserError) return res.status(400).json({ message: error.message });
  logger.error('[MCP admin] Error:', error);
  return res.status(500).json({ message: 'Error interno' });
}

const ESTADOS: McpAccionEstado[] = ['pendiente', 'ejecutada', 'rechazada', 'revertida', 'fallida', 'expirada'];

mcpAdminRouter.get('/status', async (_req, res) => {
  try {
    await expirePendingAcciones();
    const [config, tokens, pendientes] = await Promise.all([
      getMcpConfig(),
      listTokens(),
      listAcciones({ estado: 'pendiente', limit: 100 }),
    ]);
    res.json({
      ...config,
      tokens,
      pendientes: pendientes.length,
      herramientas_escritura: WRITE_ACTIONS.map((w) => ({ nombre: w.name, titulo: w.title, descripcion: w.description })),
      bloqueadas: ACCIONES_BLOQUEADAS,
    });
  } catch (error) {
    handleError(res, error);
  }
});

mcpAdminRouter.put('/config', async (req, res) => {
  try {
    const { enabled, modoAprobacion } = req.body ?? {};
    if (enabled !== undefined && typeof enabled !== 'boolean') return res.status(400).json({ message: 'enabled inválido' });
    if (modoAprobacion !== undefined && !['sensibles', 'todas', 'ninguna'].includes(modoAprobacion)) {
      return res.status(400).json({ message: 'modoAprobacion inválido' });
    }
    await setMcpConfig({ enabled, modoAprobacion });
    res.json(await getMcpConfig());
  } catch (error) {
    handleError(res, error);
  }
});

mcpAdminRouter.post('/tokens', async (req, res) => {
  try {
    const nombre = String(req.body?.nombre ?? '').trim();
    const permisos = req.body?.permisos;
    if (!nombre || nombre.length > 100) return res.status(400).json({ message: 'Poné un nombre (máx 100 caracteres).' });
    if (permisos !== 'lectura' && permisos !== 'escritura') return res.status(400).json({ message: 'Permisos inválidos.' });
    const { token, id } = await createToken(nombre, permisos);
    // El token en claro solo se devuelve esta única vez.
    res.status(201).json({ id, token });
  } catch (error) {
    handleError(res, error);
  }
});

mcpAdminRouter.delete('/tokens/:id', async (req, res) => {
  try {
    const ok = await revokeToken(Number(req.params.id));
    if (!ok) return res.status(404).json({ message: 'Token no encontrado o ya revocado.' });
    res.json({ success: true });
  } catch (error) {
    handleError(res, error);
  }
});

mcpAdminRouter.get('/acciones', async (req, res) => {
  try {
    await expirePendingAcciones();
    const estado = ESTADOS.includes(req.query.estado as McpAccionEstado) ? (req.query.estado as McpAccionEstado) : undefined;
    res.json(await listAcciones({ estado, limit: Number(req.query.limit) || 50 }));
  } catch (error) {
    handleError(res, error);
  }
});

mcpAdminRouter.post('/acciones/:id/aprobar', async (req, res) => {
  try {
    res.json(await aprobarAccion(Number(req.params.id)));
  } catch (error) {
    handleError(res, error);
  }
});

mcpAdminRouter.post('/acciones/:id/rechazar', async (req, res) => {
  try {
    const motivo = typeof req.body?.motivo === 'string' ? req.body.motivo : 'Rechazada desde el panel';
    res.json(await rechazarAccion(Number(req.params.id), motivo));
  } catch (error) {
    handleError(res, error);
  }
});

mcpAdminRouter.post('/acciones/:id/revertir', async (req, res) => {
  try {
    const { accion, mensaje } = await revertirAccion(Number(req.params.id), { force: req.body?.force === true });
    res.json({ accion, mensaje });
  } catch (error) {
    handleError(res, error);
  }
});
