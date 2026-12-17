import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { llegoConEnlace, supabase } from '../lib/supabase';
import { alCambiar, db } from '../lib/db';
import type { Espacio, Organizacion, Persona } from '../lib/tipos';

export interface Sesion {
  cargando: boolean;
  /** Cuenta con la que se entró. null = sin sesión. */
  usuario: { id: string; email: string } | null;
  /** Persona del equipo ligada a la cuenta. null con sesión = la cuenta no está en ningún equipo. */
  persona: Persona | null;
  org: Organizacion | null;
  /** Espacios a los que puede entrar (todos, si es admin maestro). */
  espacios: Espacio[];
  /** Admin maestro: Administración en el espacio de Wana. Ve y crea los espacios de los clientes. */
  adminPlataforma: boolean;
  /** Administración total del espacio actual (equipo de Wana). La administración del cliente solo maneja a su gente. */
  adminTotal: boolean;
  /** Puede crear campañas en el espacio actual (en espacios de cliente, solo el equipo de Wana). */
  creaCampanas: boolean;
  /** Entra a otro espacio y recarga la app: todo lo que se ve pasa a ser de ese espacio. */
  cambiarEspacio: (orgId: string) => Promise<void>;
  salir: () => Promise<void>;
  /** Entró con un enlace de acceso o de recuperación: falta que cree su contraseña. */
  debeCrearClave: boolean;
  claveCreada: () => void;
}

interface Contexto {
  persona: Persona; org: Organizacion; espacios?: Espacio[];
  admin_plataforma?: boolean; admin_total?: boolean; crea_campanas?: boolean;
}

const Ctx = createContext<Sesion | null>(null);
export function useSesion(): Sesion {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSesion fuera de <ProveedorSesion>');
  return s;
}

export function ProveedorSesion({ children }: { children: ReactNode }) {
  const [usuario, setUsuario] = useState<Sesion['usuario']>(null);
  const [listo, setListo] = useState(false);
  const [contexto, setContexto] = useState<Contexto | null>(null);
  const [contextoListo, setContextoListo] = useState(false);
  const [debeCrearClave, setDebeCrearClave] = useState(llegoConEnlace);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      const u = data.session?.user;
      setUsuario(u ? { id: u.id, email: u.email ?? '' } : null);
      setListo(true);
    }).catch(() => setListo(true));
    const { data: sub } = supabase.auth.onAuthStateChange((evento, s) => {
      if (evento === 'PASSWORD_RECOVERY') setDebeCrearClave(true);
      const u = s?.user;
      setUsuario((prev) => (u ? (prev?.id === u.id ? prev : { id: u.id, email: u.email ?? '' }) : null));
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  const uid = usuario?.id;
  useEffect(() => {
    setContextoListo(false);
    if (!uid) { setContexto(null); return; }
    let vivo = true;
    const cargar = () => {
      db.rpc<Contexto | null>('mi_contexto')
        .then((c) => { if (vivo) { setContexto(c?.persona ? c : null); setContextoListo(true); } })
        .catch(() => { if (vivo) { setContexto(null); setContextoListo(true); } });
    };
    cargar();
    const quitar = alCambiar('organizaciones', cargar);
    return () => { vivo = false; quitar(); };
  }, [uid]);

  const valor = useMemo<Sesion>(() => ({
    cargando: !listo || (!!usuario && !contextoListo),
    usuario,
    persona: contexto?.persona ?? null,
    org: contexto?.org ?? null,
    espacios: contexto?.espacios ?? [],
    adminPlataforma: !!contexto?.admin_plataforma,
    // Sin la migración 960 la base no manda estas banderas: se conserva el comportamiento anterior.
    adminTotal: contexto?.admin_total ?? contexto?.persona.rol_org === 'admin',
    creaCampanas: contexto?.crea_campanas ?? (!!contexto && contexto.persona.rol_org !== 'externo'),
    cambiarEspacio: async (orgId: string) => {
      await db.rpc('entrar_espacio', { p_org: orgId });
      window.location.assign('/');
    },
    salir: async () => { setDebeCrearClave(false); await supabase.auth.signOut(); },
    debeCrearClave,
    claveCreada: () => {
      setDebeCrearClave(false);
      if (/[?&]bienvenida=1\b/.test(window.location.search)) window.history.replaceState(null, '', window.location.pathname);
    },
  }), [listo, usuario, contexto, contextoListo, debeCrearClave]);

  return <Ctx.Provider value={valor}>{children}</Ctx.Provider>;
}
