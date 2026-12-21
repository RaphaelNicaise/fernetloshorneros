'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { api, API_URL } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Bot, Check, Copy, KeyRound, Loader2, RefreshCw, ShieldAlert, Undo2, X } from 'lucide-react';

type Permisos = 'lectura' | 'escritura';
type ModoAprobacion = 'sensibles' | 'todas' | 'ninguna';
type EstadoAccion = 'pendiente' | 'ejecutada' | 'rechazada' | 'revertida' | 'fallida' | 'expirada';

interface McpToken {
  id: number;
  nombre: string;
  token_prefix: string;
  permisos: Permisos;
  activo: boolean;
  ultimo_uso: string | null;
  created_at: string;
  revocado_at: string | null;
}

interface McpStatus {
  enabled: boolean;
  modoAprobacion: ModoAprobacion;
  tokens: McpToken[];
  pendientes: number;
  herramientas_escritura: { nombre: string; titulo: string; descripcion: string }[];
  bloqueadas: string[];
}

interface McpAccion {
  id: number;
  token_nombre: string | null;
  herramienta: string;
  descripcion: string;
  estado: EstadoAccion;
  requiere_aprobacion: boolean;
  resultado: string | null;
  error: string | null;
  created_at: string;
  resuelta_at: string | null;
  revertida_at: string | null;
}

type Confirmacion = {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void>;
} | null;

const ESTADO_ESTILO: Record<EstadoAccion, { label: string; className: string }> = {
  pendiente: { label: 'Pendiente', className: 'bg-amber-500/20 text-amber-300' },
  ejecutada: { label: 'Ejecutada', className: 'bg-emerald-500/20 text-emerald-300' },
  rechazada: { label: 'Rechazada', className: 'bg-white/10 text-white/60' },
  revertida: { label: 'Revertida', className: 'bg-sky-500/20 text-sky-300' },
  fallida: { label: 'Falló', className: 'bg-red-500/20 text-red-300' },
  expirada: { label: 'Expirada', className: 'bg-white/10 text-white/50' },
};

const fecha = (v: string | null) =>
  v ? new Date(v).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }) : '—';

function useMcpUrl() {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const base = API_URL.startsWith('http') ? API_URL : `${window.location.origin}${API_URL}`;
    setUrl(`${base.replace(/\/$/, '')}/mcp`);
  }, []);
  return url;
}

function CopyField({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const { toast } = useToast();
  return (
    <div className="space-y-1">
      <p className="text-xs uppercase tracking-wider text-white/50">{label}</p>
      <div className="flex items-center gap-2">
        <code
          className={cn(
            'flex-1 overflow-x-auto whitespace-nowrap rounded-md border border-white/10 bg-black/30 px-3 py-2 text-xs text-white/90',
            secret && 'border-amber-500/40'
          )}
        >
          {value}
        </code>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="border-white/20 text-white hover:bg-white/10"
          onClick={() => {
            navigator.clipboard.writeText(value);
            toast({ title: 'Copiado', description: label });
          }}
        >
          <Copy className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

export default function McpSection() {
  const { toast } = useToast();
  const mcpUrl = useMcpUrl();

  const [status, setStatus] = useState<McpStatus | null>(null);
  const [acciones, setAcciones] = useState<McpAccion[]>([]);
  const [filtro, setFiltro] = useState<'todas' | EstadoAccion>('todas');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const [nuevoNombre, setNuevoNombre] = useState('');
  const [nuevoPermisos, setNuevoPermisos] = useState<Permisos>('lectura');
  const [tokenCreado, setTokenCreado] = useState<{ nombre: string; token: string } | null>(null);

  const [confirmacion, setConfirmacion] = useState<Confirmacion>(null);

  const cargar = useCallback(async () => {
    try {
      const qs = filtro === 'todas' ? '' : `?estado=${filtro}`;
      const [s, a] = await Promise.all([api.get('/admin/mcp/status'), api.get(`/admin/mcp/acciones${qs}`)]);
      setStatus(s.data);
      setAcciones(a.data);
    } catch (e: any) {
      toast({ title: 'Error', description: e.message || 'No se pudo cargar MCP.', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, [filtro, toast]);

  useEffect(() => {
    cargar();
    // Refresco periódico para ver acciones pendientes que llegan desde el chat
    const id = setInterval(cargar, 20_000);
    return () => clearInterval(id);
  }, [cargar]);

  const pendientes = useMemo(() => acciones.filter((a) => a.estado === 'pendiente'), [acciones]);
  const tokensActivos = status?.tokens.filter((t) => t.activo) ?? [];
  const tokensRevocados = status?.tokens.filter((t) => !t.activo) ?? [];

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  const guardarConfig = (body: Partial<Pick<McpStatus, 'enabled' | 'modoAprobacion'>>) =>
    run('config', async () => {
      try {
        const res = await api.put('/admin/mcp/config', body);
        setStatus((prev) => (prev ? { ...prev, ...res.data } : prev));
        toast({ title: 'Guardado', description: 'Configuración MCP actualizada.' });
      } catch (e: any) {
        toast({ title: 'Error', description: e.message, variant: 'destructive' });
      }
    });

  const crearToken = () =>
    run('crear', async () => {
      if (!nuevoNombre.trim()) {
        toast({ title: 'Atención', description: 'Poné un nombre para identificar la conexión.', variant: 'destructive' });
        return;
      }
      try {
        const res = await api.post('/admin/mcp/tokens', { nombre: nuevoNombre.trim(), permisos: nuevoPermisos });
        setTokenCreado({ nombre: nuevoNombre.trim(), token: res.data.token });
        setNuevoNombre('');
        await cargar();
      } catch (e: any) {
        toast({ title: 'Error', description: e.message, variant: 'destructive' });
      }
    });

  const revocarToken = (t: McpToken) =>
    setConfirmacion({
      title: `Revocar "${t.nombre}"`,
      description:
        'El chat que use este token pierde el acceso de inmediato. No se puede deshacer: si lo necesitás de nuevo, generá otro token.',
      confirmLabel: 'Revocar acceso',
      destructive: true,
      onConfirm: async () => {
        await api.delete(`/admin/mcp/tokens/${t.id}`);
        toast({ title: 'Token revocado', description: t.nombre });
        if (tokenCreado) setTokenCreado(null);
        await cargar();
      },
    });

  const aprobar = (a: McpAccion) =>
    setConfirmacion({
      title: `Aprobar acción #${a.id}`,
      description:
        a.herramienta === 'crear_campania'
          ? `${a.descripcion}. El envío empieza al aprobar y los emails que salgan no se pueden deshacer.`
          : `Se va a aplicar: ${a.descripcion}`,
      confirmLabel: a.herramienta === 'crear_campania' ? 'Aprobar y enviar emails' : 'Aprobar y ejecutar',
      onConfirm: async () => {
        const res = await api.post(`/admin/mcp/acciones/${a.id}/aprobar`, {});
        const ok = res.data.estado === 'ejecutada';
        toast({
          title: ok ? 'Acción ejecutada' : 'La acción falló',
          description: ok ? res.data.resultado : res.data.error,
          variant: ok ? 'default' : 'destructive',
        });
        await cargar();
      },
    });

  const rechazar = (a: McpAccion) =>
    run(`rechazar-${a.id}`, async () => {
      try {
        await api.post(`/admin/mcp/acciones/${a.id}/rechazar`, {});
        toast({ title: 'Acción rechazada', description: `#${a.id} no se aplicará.` });
        await cargar();
      } catch (e: any) {
        toast({ title: 'Error', description: e.message, variant: 'destructive' });
      }
    });

  const revertir = (a: McpAccion, force = false) =>
    setConfirmacion({
      title: force ? `Forzar reversión #${a.id}` : `Revertir acción #${a.id}`,
      description: force
        ? `El dato cambió después de esta acción. Forzar restaura el valor anterior y PISA esos cambios posteriores. Acción: ${a.descripcion}`
        : a.herramienta === 'crear_campania'
          ? `Se frenan los envíos que falten; los emails que ya salieron no se pueden deshacer. ${a.descripcion}`
          : `Se restaura el estado anterior a: ${a.descripcion}`,
      confirmLabel: force ? 'Forzar reversión' : 'Revertir',
      destructive: force,
      onConfirm: async () => {
        try {
          const res = await api.post(`/admin/mcp/acciones/${a.id}/revertir`, { force });
          toast({ title: 'Acción revertida', description: res.data.mensaje });
          await cargar();
        } catch (e: any) {
          // El backend responde 409 con el detalle del conflicto: ofrecer forzar
          if (!force && /cambió después|stock suficiente/i.test(e.message)) {
            setTimeout(
              () =>
                setConfirmacion({
                  title: 'No se pudo revertir automáticamente',
                  description: `${e.message}`,
                  confirmLabel: 'Forzar igual',
                  destructive: true,
                  onConfirm: async () => {
                    const res = await api.post(`/admin/mcp/acciones/${a.id}/revertir`, { force: true });
                    toast({ title: 'Acción revertida (forzada)', description: res.data.mensaje });
                    await cargar();
                  },
                }),
              0
            );
            return;
          }
          throw e;
        }
      },
    });

  const ejecutarConfirmacion = async () => {
    if (!confirmacion) return;
    const c = confirmacion;
    setConfirmacion(null);
    await run('confirm', async () => {
      try {
        await c.onConfirm();
      } catch (e: any) {
        toast({ title: 'Error', description: e.message, variant: 'destructive' });
      }
    });
  };

  if (loading && !status) {
    return (
      <div className="flex items-center gap-2 rounded-xl bg-white/10 p-5 text-white/60">
        <Loader2 className="h-4 w-4 animate-spin" /> Cargando MCP…
      </div>
    );
  }
  if (!status) return null;

  const urlConToken = tokenCreado ? `${mcpUrl}/${tokenCreado.token}` : '';

  return (
    <div className="space-y-4 rounded-xl bg-white/10 p-5">
      {/* Encabezado + switch */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 font-semibold text-white">
            <Bot className="h-5 w-5 text-[#AA6F3B]" /> MCP — Conexión con Claude y otros asistentes
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-white/60">
            Permite consultar el sistema y hacer acciones desde un chat (Claude.ai, Claude Desktop, Claude Code u otro cliente
            MCP). Cada conexión usa su propio token, todo queda registrado y cualquier acción se puede revertir desde acá.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => guardarConfig({ enabled: !status.enabled })}
            disabled={busy === 'config'}
            className={cn(
              'relative inline-flex h-7 w-12 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 disabled:opacity-50',
              status.enabled ? 'bg-emerald-500' : 'bg-white/30'
            )}
            role="switch"
            aria-checked={status.enabled}
            aria-label="Habilitar MCP"
          >
            <span
              className={cn(
                'inline-block h-6 w-6 transform rounded-full bg-white shadow transition duration-200',
                status.enabled ? 'translate-x-5' : 'translate-x-0'
              )}
            />
          </button>
          <span className={cn('text-sm font-medium', status.enabled ? 'text-emerald-300' : 'text-white/70')}>
            {status.enabled ? 'Habilitado' : 'Deshabilitado'}
          </span>
        </div>
      </div>

      {!status.enabled && (
        <p className="rounded-lg border border-white/10 bg-black/20 p-3 text-sm text-white/60">
          Con MCP deshabilitado ningún token funciona (es el interruptor de emergencia para cortar todo el acceso).
        </p>
      )}

      {/* Pendientes de aprobación */}
      {status.pendientes > 0 && (
        <div className="space-y-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-200">
            <ShieldAlert className="h-4 w-4" /> {status.pendientes} acción(es) esperando tu aprobación
          </h3>
          {(filtro === 'todas' || filtro === 'pendiente') && pendientes.length > 0 ? (
            pendientes.map((a) => (
              <div key={a.id} className="flex flex-col gap-3 rounded-lg bg-black/30 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-sm text-white">
                    <span className="text-white/50">#{a.id}</span> {a.descripcion}
                  </p>
                  <p className="text-xs text-white/50">
                    {a.token_nombre ?? 'conexión eliminada'} · {fecha(a.created_at)} · vence a las 24 h
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button size="sm" className="bg-emerald-600 text-white hover:bg-emerald-500" onClick={() => aprobar(a)}>
                    <Check className="mr-1 h-4 w-4" /> Aprobar
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-white/20 text-white hover:bg-white/10"
                    disabled={busy === `rechazar-${a.id}`}
                    onClick={() => rechazar(a)}
                  >
                    <X className="mr-1 h-4 w-4" /> Rechazar
                  </Button>
                </div>
              </div>
            ))
          ) : (
            <Button size="sm" variant="outline" className="border-white/20 text-white" onClick={() => setFiltro('pendiente')}>
              Ver pendientes
            </Button>
          )}
        </div>
      )}

      {/* Modo de aprobación */}
      <div className="rounded-lg border border-white/5 bg-black/20 p-4">
        <h3 className="mb-1 text-sm font-semibold text-white">Confirmación de acciones</h3>
        <p className="mb-3 text-xs text-white/60">
          Las acciones sensibles (precios, cupones, cancelar pedidos, emails a clientes, campañas, configuración, lote actual) quedan
          pendientes hasta que las apruebes acá, salvo que elijas no pedir aprobación.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          {(
            [
              ['sensibles', 'Pedir aprobación solo para acciones sensibles', 'Stock, datos de envío o estados simples se aplican directo (y se pueden revertir).'],
              ['todas', 'Pedir aprobación para todas las escrituras', 'Nada se modifica sin que lo apruebes.'],
              ['ninguna', 'No pedir aprobación', 'Todo se aplica al instante, también precios, cupones y emails de seguimiento. Solo las campañas masivas esperan tu aprobación.'],
            ] as const
          ).map(([value, label, help]) => (
            <button
              key={value}
              type="button"
              disabled={busy === 'config'}
              onClick={() => {
                if (status.modoAprobacion === value) return;
                if (value !== 'ninguna') {
                  guardarConfig({ modoAprobacion: value });
                  return;
                }
                setConfirmacion({
                  title: 'Dejar de pedir aprobación',
                  description:
                    'Cualquier conexión con permiso de escritura va a poder cambiar precios, cupones, pedidos y configuración al instante. Queda en el historial y se puede revertir, salvo los emails de seguimiento enviados. Las campañas masivas siguen pidiendo aprobación.',
                  confirmLabel: 'No pedir aprobación',
                  destructive: true,
                  onConfirm: () => guardarConfig({ modoAprobacion: 'ninguna' }),
                });
              }}
              className={cn(
                'flex-1 rounded-lg border p-3 text-left transition-colors',
                status.modoAprobacion === value
                  ? 'border-[#AA6F3B] bg-[#AA6F3B]/15'
                  : 'border-white/10 hover:border-white/30'
              )}
            >
              <span className="block text-sm font-medium text-white">{label}</span>
              <span className="block text-xs text-white/50">{help}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Tokens */}
      <div className="rounded-lg border border-white/5 bg-black/20 p-4">
        <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
          <KeyRound className="h-4 w-4" /> Conexiones (tokens)
        </h3>

        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
          <Input
            placeholder="Nombre (ej: Claude de Rapha)"
            value={nuevoNombre}
            maxLength={100}
            onChange={(e) => setNuevoNombre(e.target.value)}
            className="border-white/10 bg-black/20 text-white sm:w-64"
          />
          <div className="flex overflow-hidden rounded-md border border-white/10">
            {(['lectura', 'escritura'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setNuevoPermisos(p)}
                className={cn(
                  'px-3 py-2 text-sm transition-colors',
                  nuevoPermisos === p ? 'bg-[#AA6F3B] text-white' : 'text-white/70 hover:bg-white/10'
                )}
              >
                {p === 'lectura' ? 'Solo lectura' : 'Lectura y escritura'}
              </button>
            ))}
          </div>
          <Button onClick={crearToken} disabled={busy === 'crear'}>
            {busy === 'crear' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Generar token
          </Button>
        </div>

        {tokenCreado && (
          <div className="mb-4 space-y-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4">
            <p className="text-sm font-semibold text-amber-200">
              Token de “{tokenCreado.nombre}” — copialo ahora, no se vuelve a mostrar.
            </p>
            <CopyField label="URL para Claude.ai / Claude Desktop (Conectores → Agregar conector personalizado)" value={urlConToken} secret />
            <CopyField
              label="Claude Code (terminal)"
              value={`claude mcp add --transport http fernet-horneros ${mcpUrl} --header "Authorization: Bearer ${tokenCreado.token}"`}
              secret
            />
            <CopyField label="Solo el token (para clientes que aceptan header Authorization: Bearer)" value={tokenCreado.token} secret />
            <p className="text-xs text-white/60">
              Tratá la URL como una contraseña: quien la tenga puede usar esta conexión. Si se filtra, revocala abajo.
              {mcpUrl.includes('localhost') && ' Claude.ai necesita una URL pública con HTTPS: probalo en producción.'}
            </p>
            <Button size="sm" variant="outline" className="border-white/20 text-white" onClick={() => setTokenCreado(null)}>
              Ya lo guardé
            </Button>
          </div>
        )}

        {tokensActivos.length === 0 ? (
          <p className="text-sm text-white/40">No hay conexiones activas.</p>
        ) : (
          <div className="space-y-2">
            {tokensActivos.map((t) => (
              <div key={t.id} className="flex flex-col gap-2 rounded-lg border border-white/5 bg-black/20 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-medium text-white">
                    {t.nombre}{' '}
                    <span
                      className={cn(
                        'ml-1 rounded-full px-2 py-0.5 text-xs',
                        t.permisos === 'escritura' ? 'bg-[#AA6F3B]/20 text-[#e0a36d]' : 'bg-white/10 text-white/70'
                      )}
                    >
                      {t.permisos === 'escritura' ? 'Lectura y escritura' : 'Solo lectura'}
                    </span>
                  </p>
                  <p className="text-xs text-white/50">
                    {t.token_prefix}… · creado {fecha(t.created_at)} · último uso {fecha(t.ultimo_uso)}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="destructive"
                  className="bg-red-500/20 text-white hover:bg-red-500"
                  onClick={() => revocarToken(t)}
                >
                  Revocar
                </Button>
              </div>
            ))}
          </div>
        )}
        {tokensRevocados.length > 0 && (
          <p className="mt-2 text-xs text-white/40">
            {tokensRevocados.length} token(s) revocado(s): {tokensRevocados.map((t) => t.nombre).join(', ')}
          </p>
        )}
      </div>

      {/* Historial */}
      <div className="rounded-lg border border-white/5 bg-black/20 p-4">
        <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-sm font-semibold text-white">Historial de acciones</h3>
          <div className="flex flex-wrap items-center gap-1">
            {(['todas', 'pendiente', 'ejecutada', 'revertida', 'rechazada', 'fallida'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFiltro(f)}
                className={cn(
                  'rounded-full px-3 py-1 text-xs transition-colors',
                  filtro === f ? 'bg-white text-black' : 'bg-white/10 text-white/70 hover:bg-white/20'
                )}
              >
                {f === 'todas' ? 'Todas' : ESTADO_ESTILO[f].label}
              </button>
            ))}
            <Button size="sm" variant="ghost" className="text-white/70 hover:bg-white/10" onClick={() => cargar()}>
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {acciones.length === 0 ? (
          <p className="text-sm text-white/40">Todavía no hay acciones.</p>
        ) : (
          <div className="space-y-2">
            {acciones.map((a) => (
              <div key={a.id} className="rounded-lg border border-white/5 bg-black/20 p-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-sm text-white">
                      <span className="text-white/50">#{a.id}</span> {a.descripcion}
                    </p>
                    <p className="text-xs text-white/50">
                      {a.herramienta} · {a.token_nombre ?? 'conexión eliminada'} · {fecha(a.created_at)}
                      {a.requiere_aprobacion && ' · requirió aprobación'}
                    </p>
                    {a.resultado && <p className="mt-1 whitespace-pre-line text-xs text-white/70">{a.resultado}</p>}
                    {a.error && <p className="mt-1 text-xs text-red-300">{a.error}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className={cn('rounded-full px-2 py-0.5 text-xs', ESTADO_ESTILO[a.estado].className)}>
                      {ESTADO_ESTILO[a.estado].label}
                    </span>
                    {a.estado === 'ejecutada' && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-white/20 text-white hover:bg-white/10"
                        onClick={() => revertir(a)}
                      >
                        <Undo2 className="mr-1 h-4 w-4" /> Revertir
                      </Button>
                    )}
                    {a.estado === 'pendiente' && (
                      <>
                        <Button size="sm" className="bg-emerald-600 text-white hover:bg-emerald-500" onClick={() => aprobar(a)}>
                          Aprobar
                        </Button>
                        <Button size="sm" variant="outline" className="border-white/20 text-white" onClick={() => rechazar(a)}>
                          Rechazar
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Qué se puede y qué no */}
      <details className="rounded-lg border border-white/5 bg-black/20 p-4 text-sm text-white/70">
        <summary className="cursor-pointer font-semibold text-white">Qué puede hacer un asistente conectado</summary>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <div>
            <p className="mb-1 text-xs uppercase tracking-wider text-white/50">Lectura (todas las conexiones)</p>
            <p className="text-xs">
              Resumen del negocio, productos y stock, búsqueda de pedidos con filtros combinables, detalle y totales agrupados, ventas por producto, cupones, lotes,
              producción, lista de espera, campañas de email (opciones, vista previa y estado), configuración e historial de acciones.
            </p>
            <p className="mb-1 mt-3 text-xs uppercase tracking-wider text-white/50">Escritura (solo tokens de escritura)</p>
            <ul className="space-y-1 text-xs">
              {status.herramientas_escritura.map((h) => (
                <li key={h.nombre}>
                  <span className="text-white">{h.titulo}</span> — {h.descripcion}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="mb-1 text-xs uppercase tracking-wider text-white/50">Bloqueado siempre</p>
            <ul className="list-inside list-disc space-y-1 text-xs">
              {status.bloqueadas.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </div>
        </div>
      </details>

      <AlertDialog open={!!confirmacion} onOpenChange={(open) => !open && setConfirmacion(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmacion?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirmacion?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={ejecutarConfirmacion}
              className={cn(confirmacion?.destructive && 'bg-red-600 hover:bg-red-500')}
            >
              {confirmacion?.confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
