// POST /api/acceso  { persona_id }
// Genera un enlace de acceso para una persona del equipo, para que quien administra lo pegue en su propio correo.
// Si la persona todavía no tiene cuenta, el enlace la crea (invitación); si ya la tiene, sirve para poner una contraseña nueva.
// Al abrirlo, la app pide crear contraseña. Supabase no manda ningún correo: el enlace solo se devuelve a quien lo pidió.
// Solo la administración de la organización (rol_org 'admin') puede pedirlo, y solo para personas activas de su organización.
// Necesita SUPABASE_SERVICE_ROLE_KEY en Vercel (solo servidor).
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const json = (status: number, cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json' } });

function envProduccion(): Record<string, string> {
  try {
    const texto = readFileSync(join(process.cwd(), '.env.production'), 'utf8');
    return Object.fromEntries(texto.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
  } catch { return {}; }
}

export interface DependenciasAcceso { supabaseUrl?: string; supabaseAnon?: string; servicio?: string }

export async function POST(request: Request): Promise<Response> {
  return manejarAcceso(request, {});
}

export async function manejarAcceso(request: Request, dep: DependenciasAcceso): Promise<Response> {
  const archivo = dep.supabaseUrl && dep.supabaseAnon ? {} : envProduccion();
  const url = dep.supabaseUrl ?? process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL ?? archivo.VITE_SUPABASE_URL;
  const anon = dep.supabaseAnon ?? process.env.VITE_SUPABASE_ANON_KEY ?? process.env.SUPABASE_ANON_KEY ?? archivo.VITE_SUPABASE_ANON_KEY;
  const servicio = dep.servicio ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SERVICE_KEY;
  if (!url || !anon) return json(500, { error: 'Falta la configuración de Supabase en el servidor.' });
  if (!servicio) return json(503, { error: 'Los enlaces de acceso no están configurados (falta SUPABASE_SERVICE_ROLE_KEY en Vercel).' });

  const jwt = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!jwt) return json(401, { error: 'Inicia sesión.' });
  let personaId: string | null = null;
  try {
    const texto = await request.text();
    if (texto.length > 2_000) return json(413, { error: 'Pedido demasiado grande.' });
    const cuerpo = JSON.parse(texto) as { persona_id?: unknown };
    personaId = typeof cuerpo.persona_id === 'string' ? cuerpo.persona_id : null;
  } catch { return json(400, { error: 'Pedido inválido.' }); }
  if (!personaId) return json(400, { error: 'Falta persona_id.' });

  // Quién pide: se valida con su propio token y las reglas de la base.
  const sb = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: u, error: errU } = await sb.auth.getUser(jwt);
  if (errU || !u?.user) return json(401, { error: 'Tu sesión venció. Vuelve a entrar.' });
  const { data: ctx, error: errCtx } = await sb.rpc('mi_contexto');
  const yo = (ctx as { persona?: { rol_org?: string; org_id?: string; activa?: boolean } } | null)?.persona;
  if (errCtx || !yo || yo.rol_org !== 'admin' || !yo.org_id) return json(403, { error: 'Solo la administración de la organización puede generar enlaces de acceso.' });

  const admin = createClient(url, servicio, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: p, error: errP } = await admin.from('personas').select('id, nombre, email, org_id, activa').eq('id', personaId).maybeSingle();
  if (errP) return json(500, { error: 'No se pudo leer a la persona.' });
  if (!p || p.org_id !== yo.org_id) return json(404, { error: 'Esa persona no está en tu organización.' });
  if (!p.activa) return json(409, { error: 'La persona está desactivada. Reactívala primero.' });
  const email = String(p.email ?? '').trim().toLowerCase();
  if (!email) return json(409, { error: 'La persona no tiene correo registrado.' });

  // Vuelve al mismo sitio desde el que se pidió (producción o preview). Supabase solo lo respeta si está en sus Redirect URLs.
  const redirectTo = `${new URL(request.url).origin}/?bienvenida=1`;
  let tipo: 'invite' | 'recovery' = 'invite';
  let r = await admin.auth.admin.generateLink({ type: 'invite', email, options: { redirectTo } });
  if (r.error && /already|registered|exists/i.test(`${r.error.message} ${(r.error as { code?: string }).code ?? ''}`)) {
    tipo = 'recovery';
    r = await admin.auth.admin.generateLink({ type: 'recovery', email, options: { redirectTo } });
  }
  const enlace = r.data?.properties?.action_link;
  if (r.error || !enlace) return json(502, { error: `Supabase no generó el enlace: ${r.error?.message ?? 'sin respuesta'}` });
  return json(200, { enlace, tipo, email, nombre: p.nombre });
}
