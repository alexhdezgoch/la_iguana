// Ficha de un evento: cabecera 48px, telemetría plana de 4 segmentos y pestañas Ficha / Participantes / Conversación / Resultados.
// Cualquier evento, en cualquier estado: lo que todavía no se midió se dice, no se inventa.
import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { hoyDe, useCampana, usePagina, useRol } from '../shell/Campana';
import { useAcciones } from '../shell/Acciones';
import { Carga } from '../shell/Estados';
import { Icono } from '../shell/Iconos';
import { useFila, useTabla } from '../lib/hooks';
import { db } from '../lib/db';
import { compacto, corto, diasEntre, fecha, impacto, neto, num, rango } from '../lib/formato';
import type { Evento as EventoFila, EventoMensaje, EventoParticipante, FiguraCampana, Narrativa } from '../lib/tipos';
import { Conversacion } from './evento/Conversacion';
import { Ficha } from './evento/Ficha';
import { Participantes } from './evento/Participantes';
import { Resultados } from './evento/Resultados';
import {
  ESTADO_DOT,
  SIGUIENTE,
  TABS,
  delTipo,
  diaDe,
  errorTexto,
  midiendo,
  notaPara,
  origenTexto,
  ventanaTexto,
  type Tab,
} from './evento/util';
import './Evento.css';

export default function Evento() {
  const { eventoId } = useParams();
  const navigate = useNavigate();
  const campana = useCampana();
  const cid = campana.id;
  const hoy = hoyDe(campana);
  const base = `/c/${cid}`;
  const { puedeEditar } = useRol();
  const { aviso, abrirDescarga } = useAcciones();
  const [params, setParams] = useSearchParams();
  const [guardando, setGuardando] = useState(false);

  const ev = useFila<EventoFila>('eventos', eventoId);
  const evento = ev.datos && ev.datos.campana_id === cid ? ev.datos : null;
  usePagina(evento?.nombre ?? 'Evento', [{ texto: 'Eventos', a: `${base}/eventos` }]);

  const activo = !!evento;
  const participantes = useTabla<EventoParticipante>(
    'evento_participantes',
    { eq: { campana_id: cid, evento_id: eventoId ?? '' }, orden: [['orden', 'asc'], ['menciones', 'desc']] },
    activo,
  );
  const mensajes = useTabla<EventoMensaje>(
    'evento_mensajes',
    { eq: { campana_id: cid, evento_id: eventoId ?? '' }, orden: 'orden' },
    activo,
  );
  const figuras = useTabla<FiguraCampana>('v_figuras_campana', { eq: { campana_id: cid }, orden: 'orden' }, activo);
  const narrativas = useTabla<Narrativa>('narrativas', { eq: { campana_id: cid }, orden: 'orden' }, activo);

  if (ev.cargando || ev.error) return <Carga estados={[ev]}>{null}</Carga>;
  if (!evento) {
    return (
      <main className="page pg-evento">
        <div className="evd-empty">
          <EmptyState
            title="No encontramos este evento"
            description="Puede que se haya borrado o que sea de otra campaña."
            actions={
              <Button
                variant="secondary"
                size="sm"
                label="Volver a Eventos"
                onClick={() => navigate(`${base}/eventos`)}
              />
            }
          />
        </div>
      </main>
    );
  }

  const conResultados = midiendo(evento.estado) || evento.menciones != null;
  const pedida = params.get('tab') as Tab | null;
  const tab: Tab = pedida && TABS.some(([k]) => k === pedida) ? pedida : conResultados ? 'resultados' : 'ficha';
  const elegir = (t: Tab) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.set('tab', t);
        return n;
      },
      { replace: true },
    );

  const varios = evento.fecha_fin && evento.fecha_inicio && evento.fecha_fin !== evento.fecha_inicio;
  const cuandoTxt = evento.fecha_inicio
    ? varios
      ? `${rango(evento.fecha_inicio, evento.fecha_fin)} de ${evento.fecha_inicio.slice(0, 4)}`
      : fecha(evento.fecha_inicio, 'corto')
    : 'Sin fecha';
  const lugar = [evento.sede, evento.ciudad].filter(Boolean).join(', ');
  const dia = evento.estado === 'En curso' ? diaDe(evento, hoy) : null;
  const faltan = evento.fecha_inicio ? diasEntre(hoy, evento.fecha_inicio) : null;
  let marca: string | null = null;
  if (evento.estado === 'En curso') marca = dia ? `Día ${dia.dia} de ${dia.dias}` : null;
  else if ((evento.estado === 'Programado' || evento.estado === 'Borrador') && faltan != null) {
    marca =
      faltan > 1
        ? `En ${faltan} días`
        : faltan === 1
          ? 'Mañana'
          : faltan === 0
            ? 'Hoy'
            : `Fecha pasada hace ${-faltan} ${faltan === -1 ? 'día' : 'días'}`;
  }

  // Un evento programado se marca en curso a partir de su fecha, no antes.
  const siguiente = evento.estado === 'Programado' && faltan != null && faltan > 0 ? null : SIGUIENTE[evento.estado];

  async function cambiarEstado(nuevo: EventoFila['estado']) {
    if (!evento) return;
    if (nuevo === 'Programado' && !evento.fecha_inicio) {
      aviso('Falta la fecha del evento para programarlo.');
      return;
    }
    setGuardando(true);
    try {
      await db.cambiar<EventoFila>('eventos', evento.id, {
        estado: nuevo,
        nota_estado: notaPara(nuevo, evento.nota_estado),
      });
      aviso(`Evento en estado ${nuevo}`);
    } catch (e) {
      aviso(errorTexto(e));
    } finally {
      setGuardando(false);
    }
  }

  const propiaId = campana.figura_propia_id;
  const propia = propiaId ? figuras.datos.find((f) => f.figura_id === propiaId) ?? null : null;
  const enCurso = evento.estado === 'En curso';
  const dif = evento.neto != null && evento.neto_antes != null ? evento.neto - evento.neto_antes : null;

  return (
    <Carga estados={[participantes, mensajes, figuras, narrativas]}>
      <main className="page pg-evento">
        {/* Slim 48px edge-to-edge header bar */}
        <header className="evd-bar">
          <div className="evd-bar-left">
            <h1 className="evd-h1">{evento.nombre}</h1>

            <div className="evd-bar-status">
              {enCurso ? (
                <Badge variant="success" label="En curso" />
              ) : (
                <span className="evd-status-cell">
                  <StatusDot variant={ESTADO_DOT[evento.estado] ?? 'neutral'} label={evento.estado} />
                  <span>{evento.estado}</span>
                </span>
              )}
              {evento.es_crisis ? <Badge variant="error" label="Crisis" /> : null}
            </div>

            <span className="evd-bar-meta">
              <span>{evento.tipo} · {origenTexto(evento.origen)}</span>
              <span className="evd-sep" aria-hidden="true">·</span>
              <span>{cuandoTxt}</span>
              {lugar ? (
                <>
                  <span className="evd-sep" aria-hidden="true">·</span>
                  <span>{lugar}</span>
                </>
              ) : null}
              {marca ? (
                <>
                  <span className="evd-sep" aria-hidden="true">·</span>
                  <strong>{marca}</strong>
                </>
              ) : null}
            </span>
          </div>

          <div className="evd-bar-right">
            {puedeEditar && siguiente ? (
              <Button
                variant="secondary"
                size="sm"
                label={siguiente[1]}
                isDisabled={guardando}
                onClick={() => cambiarEstado(siguiente[0])}
              />
            ) : null}
            {conResultados ? (
              <span className="wana-primary-btn">
                <Button
                  variant="primary"
                  size="sm"
                  label="Descargar reporte"
                  icon={<Icono n="reportes" t={14} />}
                  onClick={() => abrirDescarga('Post-evento')}
                />
              </span>
            ) : null}
          </div>
        </header>

        {/* Flat 1px status notice strip when applicable */}
        {evento.estado === 'Cancelado' ? (
          <div className="evd-notice">
            Este evento está cancelado. No se mide.{' '}
            {puedeEditar ? 'Puedes reprogramarlo desde el botón superior.' : ''}
          </div>
        ) : enCurso ? (
          <div className="evd-notice">
            El evento sigue en curso: las cifras son parciales y cambian con cada corte.
          </div>
        ) : evento.estado === 'En análisis' ? (
          <div className="evd-notice">
            Resultados preliminares: el análisis del equipo sigue abierto.
          </div>
        ) : null}

        {/* Flat 1px 4-segment telemetry bar */}
        <section className="evd-telemetry" aria-label="Cifras del evento">
          <div className="evd-seg">
            <span className="evd-seg-label">Menciones</span>
            <span className={evento.menciones != null ? 'evd-seg-val' : 'evd-seg-val is-muted'}>
              {evento.menciones != null ? num(evento.menciones) : 'Sin datos'}
            </span>
            <span className="evd-seg-sub">
              {enCurso ? 'Hasta hoy, cifra parcial' : `Ventana: ${ventanaTexto(evento)}`}
            </span>
          </div>

          <div className="evd-seg">
            <span className="evd-seg-label" title={evento.impacto != null ? 'Vistas o alcance estimado más interacciones de las menciones del evento' : undefined}>
              {evento.impacto != null ? 'Impacto' : 'Alcance'}
            </span>
            <span className={evento.impacto != null || evento.alcance != null ? 'evd-seg-val' : 'evd-seg-val is-muted'}>
              {evento.impacto != null ? impacto(evento.impacto) : evento.alcance != null ? compacto(evento.alcance) : 'Sin datos'}
            </span>
            <span className="evd-seg-sub">
              {evento.asistencia != null
                ? `${num(evento.asistencia)} asistentes registrados`
                : evento.impacto != null
                  ? 'Sentimiento y participación, ponderados por impacto'
                  : 'Cuentas únicas estimadas'}
            </span>
          </div>

          <div className="evd-seg">
            <span className="evd-seg-label">
              {propia ? `Sentimiento neto · ${corto(propia)}` : 'Sentimiento neto'}
            </span>
            <span
              className={
                evento.neto == null
                  ? 'evd-seg-val is-muted'
                  : evento.neto >= 0
                    ? 'evd-seg-val tf'
                    : 'evd-seg-val tu'
              }
            >
              {neto(evento.neto)}
            </span>
            <span className="evd-seg-sub">
              {dif == null
                ? 'Sin medición previa para comparar'
                : dif === 0
                  ? `Igual que antes ${delTipo(evento.tipo)}`
                  : `${Math.abs(dif)} ${Math.abs(dif) === 1 ? 'punto' : 'puntos'} ${dif > 0 ? 'más' : 'menos'} que antes ${delTipo(evento.tipo)}`}
            </span>
          </div>

          <div className="evd-seg">
            <span className="evd-seg-label">Notas en medios</span>
            <span className={evento.notas_medios != null ? 'evd-seg-val' : 'evd-seg-val is-muted'}>
              {evento.notas_medios != null ? num(evento.notas_medios) : 'Sin datos'}
            </span>
            <span className="evd-seg-sub">Prensa digital, radio y TV</span>
          </div>
        </section>

        {/* #FAFBF9 subbar with Astryx SegmentedControl for event tabs */}
        <div className="evd-subbar">
          <SegmentedControl
            value={tab}
            onChange={(v) => elegir(v as Tab)}
            label="Secciones del evento"
            size="sm"
          >
            {TABS.map(([k, t]) => (
              <SegmentedControlItem key={k} value={k} label={t} />
            ))}
          </SegmentedControl>

          <div className="evd-subbar-right">
            <span className="evd-count">
              {participantes.datos.length}{' '}
              {participantes.datos.length === 1 ? 'participante' : 'participantes'} · {mensajes.datos.length}{' '}
              {mensajes.datos.length === 1 ? 'mensaje' : 'mensajes'}
            </span>
          </div>
        </div>

        {/* Active tab content */}
        {tab === 'ficha' ? (
          <Ficha
            evento={evento}
            mensajes={mensajes.datos}
            narrativas={narrativas.datos}
            puedeEditar={puedeEditar}
            guardando={guardando}
            cancelar={() => cambiarEstado('Cancelado')}
          />
        ) : tab === 'participantes' ? (
          <Participantes
            evento={evento}
            participantes={participantes.datos}
            figuras={figuras.datos}
            puedeEditar={puedeEditar}
          />
        ) : tab === 'conversacion' ? (
          <Conversacion evento={evento} hoy={hoy} />
        ) : (
          <Resultados
            evento={evento}
            participantes={participantes.datos}
            mensajes={mensajes.datos}
            figuras={figuras.datos}
            narrativas={narrativas.datos}
            puedeEditar={puedeEditar}
            hoy={hoy}
          />
        )}
      </main>
    </Carga>
  );
}
