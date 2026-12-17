import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const clave = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

/** Falta configuración: la app muestra un aviso en vez de fallar en blanco. */
export const sinConfigurar = !url || !clave;

/**
 * La persona llegó desde un enlace de acceso (invitación o cambio de contraseña): hay que pedirle una contraseña.
 * Se lee antes de crear el cliente, porque supabase-js consume y limpia el #access_token de la URL al iniciar.
 */
export const llegoConEnlace = typeof window !== 'undefined'
  && (/[#&]type=(invite|recovery|signup|magiclink)\b/.test(window.location.hash) || /[?&]bienvenida=1\b/.test(window.location.search));

/** El enlace venció o ya se usó: Supabase regresa #error=...; la pantalla de entrada lo explica. */
export const enlaceFallido = typeof window !== 'undefined' && /[#&]error(_code)?=/.test(window.location.hash);

export const supabase = createClient(url || 'http://sin-configurar.invalid', clave || 'sin-configurar', {
  auth: { persistSession: true, autoRefreshToken: true },
});
