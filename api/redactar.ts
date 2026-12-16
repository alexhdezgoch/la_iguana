// POST /api/redactar  { envio_id, secciones?: string[] }
// Redacta con Claude las secciones de análisis de un envío en revisión y las guarda en reporte_envios.contenido.
// Todo se lee y se escribe con el token de quien llama: las reglas de acceso de la base aplican igual que en la app.
// Solo Administración y Análisis de la campaña del envío pueden pedirlo. La llave de Anthropic vive solo en el servidor.
import Anthropic from '@anthropic-ai/sdk';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Contenido } from '../src/lib/reportes/documento.js';
import {
  ESQUEMA, MAX_INTENTOS, SISTEMA, aplicarBorrador, calidad, lineaMetodo, mensajeUsuario, porRedactar, seccionesIa,
  type ContextoRedaccion, type MaterialFigura, type MetodoSentimiento,
} from '../src/lib/reportes/redaccion-nucleo.js';

const MODELO = process.env.ANTHROPIC_REPORTES_MODEL || 'claude-opus-5-5';
const ROLES = ['Administración', 'Análisis'];
const ABIERTOS = ['En revisión', 'Borrador'];

const json = (status: number, cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json' } });

export interface Dependencias { anthropic?: Pick<Anthropic, 'beta'>; supabaseUrl?: string; supabaseAnon?: string }

// La URL y la llave pública de Supabase viven en .env.production (las usa el build de la app), no en Vercel.
// vercel.json incluye ese archivo en la función; las variables de entorno, si existen, mandan.
function envProduccion(): Record<string, string> {
  try {
    const texto = readFileSync(join(process.cwd(), '.env.production'), 'utf8');
    return Object.fromEntries(texto.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
  } catch { return {}; }
}

export async function POST(request: Request): Promise<Response> {
  return manejar(request, {});
}

export async function manejar(request: Request, dep: Dependencias): Promise<Response> {
  const archivo = dep.supabaseUrl && dep.supabaseAnon ? {} : envProduccion();
  const url = dep.supabaseUrl ?? process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL ?? archivo.VITE_SUPABASE_URL;
  const anon = dep.supabaseAnon ?? process.env.VITE_SUPABASE_ANON_KEY ?? process.env.SUPABASE_ANON_KEY ?? archivo.VITE_SUPABASE_ANON_KEY;
  if (!url || !anon) return json(500, { error: 'Falta la configuración de Supabase en el servidor.' });
  if (!dep.anthropic && !process.env.ANTHROPIC_API_KEY) return json(503, { error: 'La redacción con IA no está configurada (falta ANTHROPIC_API_KEY en Vercel).' });

  const jwt = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!jwt) return json(401, { error: 'Inicia sesión para redactar.' });
  let cuerpo: { envio_id?: unknown; secciones?: unknown };
  try {
    const texto = await request.text();
    if (texto.length > 10_000) return json(413, { error: 'Pedido demasiado grande.' });
    cuerpo = JSON.parse(texto);
  } catch { return json(400, { error: 'Pedido inválido.' }); }
  const envioId = typeof cuerpo.envio_id === 'string' ? cuerpo.envio_id : null;
  const ids = Array.isArray(cuerpo.secciones) ? cuerpo.secciones.filter((x): x is string => typeof x === 'string') : undefined;
  if (!envioId) return json(400, { error: 'Falta envio_id.' });

  const sb = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: usuario, error: errUsuario } = await sb.auth.getUser(jwt);
  if (errUsuario || !usuario?.user) return json(401, { error: 'Tu sesión venció. Vuelve a entrar.' });

  const envio = await leerEnvio(sb, envioId);
  if (!envio) return json(404, { error: 'Envío no encontrado o sin acceso.' });
  const { data: rol } = await sb.rpc('mi_rol', { p_campana: envio.campana_id });
  if (!ROLES.includes(String(rol))) return json(403, { error: 'Solo Administración y Análisis pueden redactar reportes.' });
  if (!ABIERTOS.includes(envio.estado)) return json(409, { error: 'Este envío ya salió de revisión: no se vuelve a redactar.' });
  const contenido = envio.contenido as Contenido;
  // Sin ids: solo lo que el equipo no ha tocado. Con ids: esas secciones, aunque ya estén editadas (el analista lo pidió).
  const pedidas = ids ?? porRedactar(contenido);
  if (!seccionesIa(contenido, pedidas).length) return json(400, { error: 'No hay secciones de análisis por redactar en este envío.' });
  const intentos = (contenido.redaccion?.intentos ?? 0) + 1;
  if (intentos > MAX_INTENTOS) return json(429, { error: `Este envío ya se redactó ${MAX_INTENTOS} veces. Escribe los cambios a mano.` });
  if (contenido.redaccion?.estado === 'pendiente' && contenido.redaccion.generado_en && Date.now() - Date.parse(contenido.redaccion.generado_en) < 120_000) {
    return json(409, { error: 'Ya se está redactando este envío. Espera un momento.' });
  }

  const conFiguras = seccionesIa(contenido, pedidas).some((s) => s.id === 'figuras');
  const ctx = await contexto(sb, envio.campana_id, conFiguras ? contenido.tipo_doc ?? '' : null);
  if (!ctx) return json(404, { error: 'Campaña no encontrada.' });
  const inicio = new Date().toISOString();
  await guardar(sb, envioId, (c) => ({ ...c, redaccion: { ...c.redaccion, estado: 'pendiente', generado_en: inicio, intentos, error: undefined } }));

  // Dos llamadas en paralelo: "Qué se dijo de cada figura" (la más larga) por un lado y el resto por otro, para no pasar el límite de tiempo.
  const cliente = dep.anthropic ?? new Anthropic({ timeout: 105_000, maxRetries: 0 });
  const objetivo = seccionesIa(contenido, pedidas).map((s) => s.id);
  const grupos = [objetivo.filter((id) => id !== 'figuras'), objetivo.filter((id) => id === 'figuras')].filter((g) => g.length);
  const resultados = await Promise.allSettled(grupos.map((g) => {
    const ctxGrupo = g.includes('figuras') ? ctx : { ...ctx, figuras: undefined, ventana: undefined };
    return llamarModelo(cliente, mensajeUsuario(contenido, ctxGrupo, g), g.includes('figuras') ? 'low' : 'medium');
  }));
  const fallos = resultados.flatMap((r) => (r.status === 'rejected' ? [describir(r.reason)] : []));
  if (fallos.length === resultados.length) {
    const motivo = fallos[0];
    await guardar(sb, envioId, (c) => ({ ...c, redaccion: { ...c.redaccion, estado: 'fallo', error: motivo, intentos, metodo: undefined } }));
    return json(502, { error: `La IA no pudo redactar: ${motivo}` });
  }
  const respuesta = { secciones: resultados.flatMap((r) => (r.status === 'fulfilled' ? ((r.value as { secciones?: unknown[] })?.secciones ?? []) : [])) };

  // Se aplica sobre la copia más reciente del envío: si alguien editó otra sección mientras tanto, no se pisa.
  let avisos: string[] = [];
  const final = await guardar(sb, envioId, (c) => {
    const r = aplicarBorrador(c, ctx, respuesta, ids);
    avisos = r.avisos;
    const cal = calidad(ctx);
    const avisosIa = fallos.map((f) => `Una parte del análisis no se pudo redactar (${f}). Usa "Redactar de nuevo" en las secciones vacías.`);
    return { ...r.contenido, redaccion: { estado: 'lista', modelo: MODELO, generado_en: new Date().toISOString(), intentos, metodo: lineaMetodo(ctx.metodo), avisos: [...avisosIa, ...cal.avisos] } };
  });
  if (!final) return json(409, { error: 'El envío cambió de estado mientras se redactaba.' });
  return json(200, { contenido: final, avisos });
}

async function llamarModelo(cliente: Pick<Anthropic, 'beta'>, mensaje: string, effort: 'low' | 'medium'): Promise<unknown> {
  const r = await cliente.beta.messages.create({
    model: MODELO,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SISTEMA,
    messages: [{ role: 'user', content: mensaje }],
    output_config: { effort, format: { type: 'json_schema', schema: ESQUEMA as unknown as Record<string, unknown> } },
  });
  if (r.stop_reason === 'refusal') throw new Error('el modelo se negó a redactar este contenido');
  if (r.stop_reason === 'max_tokens') throw new Error('la respuesta quedó cortada');
  const bloque = r.content.find((b) => b.type === 'text');
  if (!bloque || bloque.type !== 'text') throw new Error('el modelo no devolvió texto');
  return JSON.parse(bloque.text);
}

function describir(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'la llave de Anthropic no es válida';
  if (e instanceof Anthropic.RateLimitError) return 'límite de uso de Anthropic, intenta en unos minutos';
  if (e instanceof Anthropic.APIConnectionTimeoutError) return 'tardó demasiado, intenta de nuevo';
  if (e instanceof Anthropic.APIError) return `error ${e.status ?? ''} de Anthropic`.trim();
  return e instanceof Error ? e.message.slice(0, 200) : 'error desconocido';
}

interface FilaEnvio { id: string; campana_id: string; estado: string; contenido: unknown }
async function leerEnvio(sb: SupabaseClient, id: string): Promise<FilaEnvio | null> {
  const { data } = await sb.from('reporte_envios').select('id,campana_id,estado,contenido').eq('id', id).maybeSingle();
  return (data as FilaEnvio | null) ?? null;
}

/** Lee el envío, aplica `f` a su contenido y lo guarda, solo si sigue abierto. Devuelve el contenido guardado. */
async function guardar(sb: SupabaseClient, id: string, f: (c: Contenido) => Contenido): Promise<Contenido | null> {
  const fila = await leerEnvio(sb, id);
  if (!fila || !ABIERTOS.includes(fila.estado)) return null;
  const nuevo = f((fila.contenido ?? {}) as Contenido);
  const { error } = await sb.from('reporte_envios').update({ contenido: nuevo }).eq('id', id).in('estado', ABIERTOS);
  if (error) throw new Error(error.message);
  return nuevo;
}

async function contar(sb: SupabaseClient, campana: string, desde: string | null, filtro?: (q: any) => any): Promise<number> { // eslint-disable-line @typescript-eslint/no-explicit-any
  let q = sb.from('menciones').select('id', { count: 'exact', head: true }).eq('campana_id', campana).neq('estado', 'Descartada');
  if (desde) q = q.gte('publicada_en', desde);
  if (filtro) q = filtro(q);
  const { count, error } = await q;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** Ventana de "qué se dijo de cada figura" según el tipo de reporte, en horas. */
const VENTANA_HORAS: Record<string, number> = { 'Corte diario': 24, 'Semanal de narrativas': 24 * 7, 'Reporte post-evento': 72 };
const ETIQUETA_VENTANA: Record<number, string> = { 24: 'últimas 24 horas', 168: 'últimos 7 días', 72: 'últimas 72 horas', 720: 'últimos 30 días' };
const PUBLICAS = new Set(['Cuenta pública', 'Cuenta personal']);

/** Lo que se dijo de cada figura seguida en la ventana: sus publicaciones de más impacto y sus narrativas. */
async function materialFiguras(sb: SupabaseClient, campanaId: string, tipo: string): Promise<{ figuras: MaterialFigura[]; ventana: string }> {
  const horas = VENTANA_HORAS[tipo] ?? 720;
  const desde = new Date(Date.now() - horas * 3600_000).toISOString();
  const { data: figs, error } = await sb.from('v_figuras_campana').select('figura_id,nombre,relacion,favorable,desfavorable')
    .eq('campana_id', campanaId).order('participacion', { ascending: false, nullsFirst: false }).order('orden').limit(10);
  if (error) throw new Error(error.message);
  const figuras = await Promise.all((figs ?? []).map(async (f): Promise<MaterialFigura> => {
    const [n, top, narr] = await Promise.all([
      contar(sb, campanaId, desde, (q) => q.eq('figura_id', f.figura_id)),
      sb.from('menciones').select('titulo,resumen,canal,fuente,sentimiento,sentimiento_manual')
        .eq('campana_id', campanaId).eq('figura_id', f.figura_id).neq('estado', 'Descartada').gte('publicada_en', desde)
        .order('impacto', { ascending: false, nullsFirst: false }).limit(6),
      sb.from('narrativas').select('nombre,direccion,tendencia').eq('campana_id', campanaId).eq('figura_id', f.figura_id)
        .order('menciones', { ascending: false }).limit(3),
    ]);
    return {
      nombre: f.nombre, relacion: f.relacion, menciones_en_la_ventana: n,
      tono_del_periodo: { favorable: f.favorable ?? null, desfavorable: f.desfavorable ?? null },
      narrativas: (narr.data ?? []).map((x) => ({ nombre: x.nombre, direccion: x.direccion, tendencia: x.tendencia ?? null })),
      publicaciones_destacadas: (top.data ?? []).map((m) => ({
        texto: String(m.titulo ?? m.resumen ?? '').replace(/\s+/g, ' ').slice(0, 300),
        canal: m.canal, quien: !m.fuente || PUBLICAS.has(m.fuente) ? 'Cuenta personal' : m.fuente,
        sentimiento: m.sentimiento_manual ?? m.sentimiento ?? null,
      })).filter((m) => m.texto),
    };
  }));
  return { figuras, ventana: ETIQUETA_VENTANA[horas] ?? `últimas ${horas} horas` };
}

async function contexto(sb: SupabaseClient, campanaId: string, tipoFiguras: string | null): Promise<ContextoRedaccion | null> {
  const { data: c } = await sb.from('campanas').select('id,nombre,titulo_largo,zona_horaria,periodo_inicio,figura_propia_id').eq('id', campanaId).maybeSingle();
  if (!c) return null;
  const desde: string | null = c.periodo_inicio ?? null;
  const [total, ia, clave, manual] = await Promise.all([
    contar(sb, campanaId, desde),
    contar(sb, campanaId, desde, (q) => q.is('sentimiento_manual', null).eq('extra->>sentimiento_metodo', 'ia')),
    contar(sb, campanaId, desde, (q) => q.is('sentimiento_manual', null).eq('extra->>sentimiento_metodo', 'palabras_clave')),
    contar(sb, campanaId, desde, (q) => q.not('sentimiento_manual', 'is', null)),
  ]);
  const metodo: MetodoSentimiento = { total, ia, palabras_clave: clave, manual, sin_registro: Math.max(0, total - ia - clave - manual), desde };
  const ultima = async (col: string) => {
    const { data } = await sb.from('menciones').select(col).eq('campana_id', campanaId).not(col, 'is', null).order(col, { ascending: false }).limit(1);
    return ((data?.[0] as Record<string, string> | undefined)?.[col]) ?? null;
  };
  const [datosHasta, ultimaIngesta, figura, material] = await Promise.all([
    ultima('publicada_en'), ultima('creada_en'),
    c.figura_propia_id ? sb.from('figuras').select('nombre').eq('id', c.figura_propia_id).maybeSingle().then((r) => (r.data?.nombre as string | undefined) ?? null) : Promise.resolve(null),
    tipoFiguras != null ? materialFiguras(sb, campanaId, tipoFiguras) : Promise.resolve(null),
  ]);
  const zona = c.zona_horaria || 'America/Caracas';
  return {
    campana: c.titulo_largo ?? c.nombre, figura_propia: figura, hoy: new Date().toLocaleDateString('en-CA', { timeZone: zona }), zona,
    metodo, datos_hasta: datosHasta, ultima_ingesta: ultimaIngesta,
    ...(material ? { figuras: material.figuras, ventana: material.ventana } : {}),
  };
}
