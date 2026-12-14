// Pide a la función del servidor (api/redactar.ts) que la IA redacte las secciones de análisis de un envío.
// El servidor guarda el borrador en el envío; aquí solo se avisa a las pantallas que recarguen.
import { supabase } from '../supabase';
import { avisar } from '../db';
import type { Contenido } from './documento';

export async function redactarEnvio(envioId: string, secciones?: string[]): Promise<{ contenido: Contenido; avisos: string[] }> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Tu sesión venció. Vuelve a entrar.');
  let r: Response;
  try {
    r = await fetch('/api/redactar', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ envio_id: envioId, secciones }),
    });
  } catch {
    throw new Error('No se pudo contactar al servidor de redacción.');
  } finally {
    avisar('reporte_envios');
  }
  const cuerpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(cuerpo?.error ?? `La redacción falló (${r.status}).`);
  return cuerpo;
}

/** Hay secciones de análisis sin texto que la IA todavía no intentó redactar. */
export const faltaRedactar = (c: Contenido | null | undefined) =>
  (c?.secciones ?? []).some((s) => s.ia && !s.revision && !s.texto && !s.puntos?.length);
