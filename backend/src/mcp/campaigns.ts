import crypto from 'crypto';
import { z } from 'zod/v4';
import { AudienceFilterOptions, AudienceRecipient, audiencesService } from '@/services/audiencesService';
import { emailTemplateService } from '@/services/emailTemplateService';
import { lotesService } from '@/services/lotesService';
import { getDefaultTemplate } from '@/services/mailService';
import { McpUserError } from './errors';

/**
 * Opciones de envío y vista previa de campañas de email para MCP.
 * Usa la misma audiencia, plantillas y cola que "Enviar Mail Masivo" del panel.
 */

const PLANTILLAS_AUTOMATICAS = ['compra_confirmacion', 'envio_tracking', 'notif_vendedor', 'lista_espera_confirmacion'];

/** Variables que el worker de campañas sabe reemplazar. */
const VARIABLES_CAMPANIA = ['{{nombre}}', '{{email}}'];

export const opcionesCampaniaShape = {
  plantilla: z.string().min(1).max(100).describe('Clave de la plantilla (ver opciones_campania)'),
  audiencias: z
    .array(z.enum(['compradores', 'lista_espera', 'manual']))
    .min(1)
    .describe('A quién se envía. Se pueden combinar; los emails repetidos reciben un solo correo.'),
  lote: z
    .union([z.number().int().positive(), z.literal('todos')])
    .optional()
    .describe('Obligatorio con "compradores": id del lote o "todos"'),
  estados_pedido: z
    .array(z.enum(['para_despachar', 'enviado', 'venta_local']))
    .min(1)
    .optional()
    .describe('Obligatorio con "compradores": estados de pedido a incluir'),
  provincias: z
    .array(z.string().min(1))
    .optional()
    .describe('Filtra compradores y lista de espera por provincia. Sin este campo: todas. No filtra la lista manual.'),
  lista_manual: z
    .array(z.object({ email: z.email(), nombre: z.string().max(100).optional() }))
    .max(500)
    .optional()
    .describe('Obligatorio con "manual": destinatarios indicados por el usuario'),
};

export interface OpcionesCampania {
  plantilla: string;
  audiencias: ('compradores' | 'lista_espera' | 'manual')[];
  lote?: number | 'todos';
  estados_pedido?: ('para_despachar' | 'enviado' | 'venta_local')[];
  provincias?: string[];
  lista_manual?: { email: string; nombre?: string }[];
}

export function validarOpciones(o: OpcionesCampania): string | null {
  const compradores = o.audiencias.includes('compradores');
  if (compradores && (o.lote === undefined || !o.estados_pedido)) {
    return 'Para enviar a compradores hay que elegir "lote" (id o "todos") y "estados_pedido". Preguntáselo al usuario.';
  }
  if (!compradores && (o.lote !== undefined || o.estados_pedido)) {
    return '"lote" y "estados_pedido" solo se usan con la audiencia "compradores".';
  }
  if (o.audiencias.includes('manual') !== Boolean(o.lista_manual?.length)) {
    return 'La audiencia "manual" y "lista_manual" van juntas: enviá las dos o ninguna.';
  }
  return null;
}

function variablesSinResolver(subject: string, html: string): string[] {
  const encontradas = `${subject} ${html}`.match(/{{[^{}]*}}/g) ?? [];
  return [...new Set(encontradas)].filter((v) => !VARIABLES_CAMPANIA.includes(v));
}

function htmlATexto(html: string): string {
  return html
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
    .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

async function getPlantilla(key: string): Promise<{ subject: string; html: string } | null> {
  const custom = await emailTemplateService.getTemplate(key);
  if (custom) return { subject: custom.subject, html: custom.html_content };
  const porDefecto = getDefaultTemplate(key);
  return porDefecto.html ? porDefecto : null;
}

export async function opcionesCampania() {
  const [custom, lotes, provincias] = await Promise.all([
    emailTemplateService.getAllTemplates(),
    lotesService.getAllLotes(),
    audiencesService.getProvinces(),
  ]);
  const customKeys = custom.map((t) => t.template_key);
  const automaticas = PLANTILLAS_AUTOMATICAS.filter((k) => !customKeys.includes(k)).map((k) => {
    const t = getDefaultTemplate(k);
    return { template_key: k, subject: t.subject, html_content: t.html };
  });
  return {
    plantillas: [...custom, ...automaticas]
      .filter((t) => variablesSinResolver(t.subject, t.html_content).length === 0)
      .map((t) => ({
        clave: t.template_key,
        asunto: t.subject,
        es_email_automatico: PLANTILLAS_AUTOMATICAS.includes(t.template_key),
      })),
    audiencias: ['compradores', 'lista_espera', 'manual'],
    solo_para_compradores: {
      lotes: ['todos', ...lotes.map((l) => ({ id: l.id, nombre: l.nombre, actual: Boolean(l.activo) }))],
      estados_pedido: ['para_despachar', 'enviado', 'venta_local'],
    },
    provincias,
    nota: 'Las plantillas se crean y editan en el panel (Emails). El envío empieza al aprobarse: no se puede programar para una fecha.',
  };
}

export interface CampaniaPreparada {
  asunto: string;
  html: string;
  recipients: AudienceRecipient[];
  audiencia: string;
  /** Identifica las opciones y el contenido que se mostraron en la vista previa. */
  codigo: string;
}

export async function prepararCampania(o: OpcionesCampania): Promise<CampaniaPreparada> {
  const problema = validarOpciones(o);
  if (problema) throw new McpUserError(problema);

  const plantilla = await getPlantilla(o.plantilla);
  if (!plantilla) throw new McpUserError(`No existe la plantilla "${o.plantilla}". Mirá opciones_campania.`);
  const sinResolver = variablesSinResolver(plantilla.subject, plantilla.html);
  if (sinResolver.length > 0) {
    throw new McpUserError(
      `La plantilla "${o.plantilla}" usa variables que una campaña no completa (${sinResolver.join(', ')}): llegarían sin reemplazar.`
    );
  }

  const detalle: string[] = [];
  if (o.audiencias.includes('compradores')) {
    let lote = 'todos los lotes';
    if (typeof o.lote === 'number') {
      const encontrado = (await lotesService.getAllLotes()).find((l) => Number(l.id) === o.lote);
      if (!encontrado) throw new McpUserError(`No existe el lote ${o.lote}.`);
      lote = `lote ${encontrado.nombre}`;
    }
    detalle.push(`compradores (${lote}; ${o.estados_pedido!.join(', ')})`);
  }
  if (o.audiencias.includes('lista_espera')) detalle.push('lista de espera');
  if (o.audiencias.includes('manual')) detalle.push(`lista manual (${o.lista_manual!.length})`);
  if (o.provincias?.length) {
    const validas = await audiencesService.getProvinces();
    const desconocidas = o.provincias.filter((p) => !validas.some((v) => v.toLowerCase() === p.toLowerCase()));
    if (desconocidas.length > 0) {
      throw new McpUserError(`Provincias sin contactos: ${desconocidas.join(', ')}. Disponibles: ${validas.join(', ')}.`);
    }
    detalle.push(`provincias: ${o.provincias.join(', ')}`);
  }

  const filtros: AudienceFilterOptions = {
    audiences: o.audiencias.flatMap((a) => (a === 'compradores' ? ['buyers'] : a === 'lista_espera' ? ['waitlist'] : [])),
    provinces: o.provincias,
    buyerLoteId: o.lote === 'todos' ? 'all' : o.lote,
    buyerStatuses: o.estados_pedido,
    // El formato es "email,nombre" por línea: se limpian los separadores del nombre.
    manualList: o.lista_manual?.map((m) => `${m.email},${(m.nombre ?? '').replace(/[,\r\n<>]/g, ' ')}`).join('\n'),
  };
  const recipients = await audiencesService.getRecipients(filtros);
  if (recipients.length === 0) throw new McpUserError('Ningún destinatario coincide con esas opciones.');

  const codigo = crypto
    .createHash('sha256')
    .update(JSON.stringify([o.plantilla, plantilla.subject, plantilla.html, filtros]))
    .digest('hex')
    .slice(0, 12);

  return { asunto: plantilla.subject, html: plantilla.html, recipients, audiencia: detalle.join(' + '), codigo };
}

export async function previsualizarCampania(o: OpcionesCampania) {
  const p = await prepararCampania(o);
  return {
    plantilla: o.plantilla,
    asunto: p.asunto,
    contenido: htmlATexto(p.html).slice(0, 4000),
    audiencia: p.audiencia,
    destinatarios: p.recipients.length,
    codigo_confirmacion: p.codigo,
    siguiente_paso:
      'No se envió nada. Mostrale al usuario asunto, contenido, audiencia y cantidad, y esperá su confirmación explícita ' +
      'antes de llamar a crear_campania con estas mismas opciones.',
  };
}
