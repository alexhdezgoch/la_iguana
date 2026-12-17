// "Actualizar ahora" de la barra superior: pide a la ingesta una pasada completa de la campaña.
// La base decide el cupo (2 por día, día de la zona de la campaña; el equipo de Wana no tiene tope): 970_ingesta_horaria.sql.
import { useCallback, useEffect, useRef, useState } from 'react';
import { db } from '../lib/db';
import { useAcciones } from './Acciones';
import { Icono } from './Iconos';
import type { Campana } from '../lib/tipos';
import './Actualizar.css';

interface Estado {
  limite: number;
  usadas: number;
  restantes: number | null;
  ilimitado: boolean;
  en_curso: boolean;
  es_demo: boolean;
  ultima_pedida: string | null;
  ultima_ejecucion: string | null;
  ok?: boolean;
  motivo?: 'demo' | 'en_curso' | 'sin_cupo' | 'no_disponible';
}

function hora(iso: string | null, zona: string): string {
  if (!iso) return 'todavía no';
  const d = new Date(iso);
  const hoy = new Date();
  const dia = (x: Date) => new Intl.DateTimeFormat('es', { timeZone: zona, day: 'numeric', month: 'short' }).format(x);
  const h = new Intl.DateTimeFormat('es', { timeZone: zona, hour: 'numeric', minute: '2-digit' }).format(d);
  return dia(d) === dia(hoy) ? `hoy a las ${h}` : `el ${dia(d)} a las ${h}`;
}

function cupo(e: Estado): string {
  if (e.ilimitado) return 'Sin límite para el equipo de Wana.';
  const r = e.restantes ?? 0;
  return r === 0 ? `Ya usaste las ${e.limite} de hoy.` : `Te ${r === 1 ? 'queda' : 'quedan'} ${r} de ${e.limite} hoy.`;
}

export function BotonActualizar({ campana }: { campana: Campana }) {
  const { aviso } = useAcciones();
  const [estado, setEstado] = useState<Estado | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [pidiendo, setPidiendo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const cargar = useCallback(async () => {
    try { setEstado(await db.rpc<Estado | null>('actualizacion_estado', { p_campana: campana.id })); }
    catch { setEstado(null); }
  }, [campana.id]);

  useEffect(() => { void cargar(); }, [cargar]);
  // Mientras corre, revisa cada minuto para saber cuándo terminó.
  useEffect(() => {
    if (!estado?.en_curso) return;
    const t = window.setInterval(() => void cargar(), 60_000);
    return () => window.clearInterval(t);
  }, [estado?.en_curso, cargar]);
  useEffect(() => {
    if (!abierto) return;
    void cargar();
    const fuera = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setAbierto(false); };
    const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape') setAbierto(false); };
    document.addEventListener('mousedown', fuera);
    document.addEventListener('keydown', tecla);
    return () => { document.removeEventListener('mousedown', fuera); document.removeEventListener('keydown', tecla); };
  }, [abierto, cargar]);

  if (!estado || estado.es_demo) return null;

  const sinCupo = !estado.ilimitado && (estado.restantes ?? 0) <= 0;
  const zona = campana.zona_horaria || 'America/Caracas';

  async function pedir() {
    setPidiendo(true); setError(null);
    try {
      const r = await db.rpc<Estado>('actualizar_ahora', { p_campana: campana.id });
      setEstado(r);
      if (r.ok) {
        setAbierto(false);
        aviso(`Actualizando ${campana.nombre}. Las menciones nuevas llegan en unos 15 minutos. ${cupo(r)}`);
      } else {
        setError(
          r.motivo === 'en_curso' ? 'Ya hay una actualización en curso para esta campaña.'
          : r.motivo === 'sin_cupo' ? `Ya usaste las ${r.limite} actualizaciones de hoy. Mañana tienes ${r.limite} más; la ingesta automática sigue cada hora.`
          : 'No se pudo iniciar la actualización. Intenta de nuevo en unos minutos.',
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo iniciar la actualización.');
    } finally {
      setPidiendo(false);
    }
  }

  return (
    <div className="act" ref={ref}>
      <button
        type="button"
        className="btn bg"
        aria-expanded={abierto}
        aria-haspopup="dialog"
        onClick={() => { setError(null); setAbierto((v) => !v); }}
        title={estado.en_curso ? 'Actualizando datos' : `Datos actualizados ${hora(estado.ultima_ejecucion, zona)}`}
      >
        <span className={estado.en_curso ? 'act-gira' : undefined} style={{ display: 'inline-flex' }}><Icono n="actualizar" /></span>
        {estado.en_curso ? 'Actualizando…' : 'Actualizar'}
      </button>
      {abierto ? (
        <div className="act-pop" role="dialog" aria-label="Actualizar datos">
          <p className="act-t">Actualizar ahora</p>
          <p className="act-mu">
            Wana trae noticias y X cada hora, y todas las redes cada 6 horas. Si necesitas lo último de todas las fuentes, pídelo aquí.
          </p>
          <p className="act-mu">Última actualización: {hora(estado.ultima_ejecucion, zona)}. {cupo(estado)}</p>
          {error ? <p className="act-err" role="alert">{error}</p> : null}
          <button
            type="button"
            className="btn bp act-bt"
            disabled={pidiendo || estado.en_curso || sinCupo}
            onClick={() => void pedir()}
          >
            {estado.en_curso ? 'Actualización en curso' : sinCupo ? 'Sin actualizaciones hoy' : pidiendo ? 'Pidiendo…' : 'Actualizar todas las fuentes'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
