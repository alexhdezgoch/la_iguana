// Ficha de una figura en la campaña: cabecera editorial, tira de telemetría y pestañas (en la URL, ?pestana=).
// Lee v_figuras_campana, series_diarias, narrativas, tema_figuras, temas, eventos, evento_participantes,
// mencion_figuras, menciones y notas_internas. Escribe campana_figuras.relacion y notas_internas.
// Funciona con cualquier figura de la campaña: lo que no tiene datos muestra un estado vacío.
import { useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu, DropdownMenuItem } from '@astryxdesign/core/DropdownMenu';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { hoyDe, useCampana, usePagina, useRol } from '../shell/Campana';
import { Carga } from '../shell/Estados';
import { Icono } from '../shell/Iconos';
import { useAcciones } from '../shell/Acciones';
import { useNombres, useTabla } from '../lib/hooks';
import { db } from '../lib/db';
import { REL, compacto, corto, impacto, iniciales, neto, num, pct } from '../lib/formato';
import type { CampanaFigura, Evento, EventoParticipante, FiguraCampana, Mencion, MencionFigura, Narrativa, Relacion, SerieDiaria, Tema, TemaFigura } from '../lib/tipos';
import { REL_DOT, cargoDe, narrativasDe, responsableDe, riesgoDot, type EventoFigura } from './figura/comun';
import { Comparacion } from './figura/Comparacion';
import { Notas } from './figura/Notas';
import { Audiencia, Cobertura, Conversacion, ListaEventos, ListaNarrativas, Publicaciones, Sentimiento, TemasNarrativas } from './figura/Pestanas';
import './Figura.css';

const PESTANAS = [
  { id: 'resumen', texto: 'Resumen' },
  { id: 'conversacion', texto: 'Conversación' },
  { id: 'temas', texto: 'Temas y narrativas' },
  { id: 'publicaciones', texto: 'Publicaciones' },
  { id: 'audiencia', texto: 'Audiencia' },
  { id: 'eventos', texto: 'Eventos' },
  { id: 'comparar', texto: 'Comparar' },
] as const;
type Pestana = typeof PESTANAS[number]['id'];

/** Relaciones que se pueden asignar desde la ficha. "Propia" la fija la campaña (campanas.figura_propia_id). */
const RELACIONES_EDITABLES: Relacion[] = ['Aliada', 'Rival', 'A observar'];

export default function Figura() {
  const { figuraId = '' } = useParams();
  const navigate = useNavigate();
  const campana = useCampana();
  const cid = campana.id;
  const hoy = hoyDe(campana);
  const base = `/c/${cid}`;
  const { puedeEditar, esCliente, rol } = useRol();
  const { aviso, abrirDescarga } = useAcciones();
  const [params, setParams] = useSearchParams();
  const pedida = params.get('pestana');
  const pestana: Pestana = (PESTANAS.find((p) => p.id === pedida)?.id ?? 'resumen');
  const elegir = (p: Pestana) => setParams((prev) => { const n = new URLSearchParams(prev); if (p === 'resumen') n.delete('pestana'); else n.set('pestana', p); return n; }, { replace: true });

  const figuras = useTabla<FiguraCampana>('v_figuras_campana', { eq: { campana_id: cid }, orden: [['participacion', 'desc'], ['orden', 'asc']] });
  const serie = useTabla<SerieDiaria>('series_diarias', { eq: { campana_id: cid, entidad: 'figura', entidad_id: figuraId }, orden: 'fecha' });
  const narr = useTabla<Narrativa>('narrativas', { eq: { campana_id: cid }, orden: 'orden' });
  const temaFig = useTabla<TemaFigura>('tema_figuras', { eq: { campana_id: cid, figura_id: figuraId } });
  const temas = useTabla<Tema>('temas', { eq: { campana_id: cid }, orden: 'orden' });
  const eventos = useTabla<Evento>('eventos', { eq: { campana_id: cid }, orden: [['fecha_inicio', 'desc']] });
  const partic = useTabla<EventoParticipante>('evento_participantes', { eq: { campana_id: cid, figura_id: figuraId } });
  const enlaces = useTabla<MencionFigura>('mencion_figuras', { eq: { campana_id: cid, figura_id: figuraId }, limite: 80 });
  const idsMencion = enlaces.datos.map((e) => e.mencion_id);
  const menciones = useTabla<Mencion>('menciones', { eq: { campana_id: cid, id: idsMencion }, neq: { estado: 'Descartada' }, orden: [['publicada_en', 'desc']], limite: 50 }, idsMencion.length > 0);

  const f = figuras.datos.find((x) => x.figura_id === figuraId) ?? null;
  const { nombres } = useNombres();
  usePagina(f ? f.nombre : figuras.cargando ? 'Figura' : 'Figura no encontrada', [{ texto: 'Figuras', a: `${base}/figuras` }]);

  const total = figuras.datos.reduce((n, x) => n + (x.menciones ?? 0), 0);
  const narrativas = useMemo(() => narrativasDe(narr.datos, figuraId), [narr.datos, figuraId]);

  // Eventos ya ocurridos o en marcha. Participante: neto del participante. Figura propia: además los eventos de origen Propio, con el neto del evento.
  const eventosFigura = useMemo<EventoFigura[]>(() => {
    const esPropia = campana.figura_propia_id === figuraId;
    return eventos.datos
      .filter((e) => e.estado !== 'Borrador' && e.estado !== 'Cancelado' && e.fecha_inicio != null && e.fecha_inicio <= hoy)
      .flatMap((e): EventoFigura[] => {
        const p = partic.datos.find((x) => x.evento_id === e.id);
        if (p) return [{ evento: e, neto: p.neto, rol: p.rol }];
        if (esPropia && e.origen === 'Propio') return [{ evento: e, neto: e.neto, rol: null }];
        return [];
      });
  }, [eventos.datos, partic.datos, campana.figura_propia_id, figuraId, hoy]);

  // Comparación: las candidaturas de la campaña (extra_campana.candidatura) más esta figura; si no hay, las de mayor participación.
  const comparacion = useMemo(() => {
    if (!f) return { titulo: '', filas: [] as FiguraCampana[] };
    const cand = figuras.datos.filter((x) => x.extra_campana?.candidatura === true || x.figura_id === f.figura_id);
    if (cand.length >= 2 && f.extra_campana?.candidatura === true) return { titulo: 'Frente a las otras figuras', filas: cand };
    if (cand.length >= 2) return { titulo: 'Frente a las figuras principales', filas: cand };
    const top = figuras.datos.slice(0, 4);
    return { titulo: 'Frente a las otras figuras', filas: top.some((x) => x.figura_id === f.figura_id) ? top : [...top.slice(0, 3), f] };
  }, [figuras.datos, f]);

  const [guardandoRel, setGuardandoRel] = useState(false);
  async function cambiarRelacion(r: Relacion) {
    if (!f || r === f.relacion) return;
    setGuardandoRel(true);
    try {
      await db.cambiar<CampanaFigura>('campana_figuras', f.id, { relacion: r });
      aviso(`${f.nombre} ahora es ${r === 'A observar' ? 'figura a observar' : r.toLowerCase()} en esta campaña`);
    } catch (e) {
      aviso(e instanceof Error ? e.message : String(e));
    } finally { setGuardandoRel(false); }
  }

  if (!figuras.cargando && !figuras.error && !f) {
    return (
      <main className="page pg-figura">
        <div className="fg-empty">
          <EmptyState
            title="Esta figura no está en la campaña"
            description={`Puede que el enlace esté mal o que la figura se haya quitado de ${campana.titulo_largo ?? campana.nombre}.`}
            actions={
              <Button
                variant="secondary"
                size="sm"
                label="Ver figuras de la campaña"
                onClick={() => navigate(`${base}/figuras`)}
              />
            }
          />
        </div>
      </main>
    );
  }

  const rel = f ? REL[f.relacion] ?? REL['A observar'] : REL['A observar'];
  const esPropia = f?.relacion === 'Propia';
  const cargo = f ? cargoDe(f) : null;
  const subtitulo = f ? [cargo, f.partido, f.coalicion, f.territorio].filter(Boolean).join(' · ') : '';
  const responsable = f ? responsableDe(f, nombres) : null;
  const sinCorte = f ? f.periodo == null : false;

  return (
    <Carga estados={[figuras, serie, narr, temaFig, temas, eventos, partic, enlaces, menciones]}>
      {f ? (
        <main className="page pg-figura">
          {/* Slim 48px edge-to-edge top bar */}
          <header className="fg-bar">
            <div className="fg-bar-left">
              <span aria-hidden="true" className={`fg-ini ${rel.cls}`}>
                {f.iniciales || iniciales(f.nombre)}
              </span>
              <div className="fg-bar-id">
                <div className="fg-bar-title">
                  <h1 className="fg-h1">{f.nombre}</h1>
                  {esPropia ? (
                    <Badge variant="success" label="Propia" />
                  ) : (
                    <span className="fg-rel-inline">
                      <StatusDot variant={REL_DOT[f.relacion] ?? 'neutral'} label={f.relacion} />
                      <span>{f.relacion}</span>
                    </span>
                  )}
                </div>
                {subtitulo || responsable ? (
                  <span className="fg-bar-meta">
                    {[subtitulo, responsable ? `Responsable: ${responsable}` : null].filter(Boolean).join(' · ')}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="fg-bar-right">
              {puedeEditar && !esPropia ? (
                <DropdownMenu
                  button={{
                    label: `Relación: ${f.relacion}`,
                    size: 'sm',
                    variant: 'secondary',
                    isDisabled: guardandoRel,
                  }}
                  menuWidth={180}
                >
                  {RELACIONES_EDITABLES.map((r) => (
                    <DropdownMenuItem
                      key={r}
                      label={r}
                      onClick={() => void cambiarRelacion(r)}
                      endContent={f.relacion === r ? <span className="fg-check" aria-hidden="true">✓</span> : undefined}
                    />
                  ))}
                </DropdownMenu>
              ) : null}

              <Button
                variant="secondary"
                size="sm"
                label="Menciones"
                icon={<Icono n="menciones" t={14} />}
                onClick={() => navigate(`${base}/menciones?figura=${encodeURIComponent(f.figura_id)}`)}
              />

              <span className="wana-primary-btn">
                <Button
                  variant="primary"
                  size="sm"
                  label="Descargar perfil"
                  icon={<Icono n="reportes" t={14} />}
                  onClick={() => abrirDescarga('Perfil de figura')}
                />
              </span>
            </div>
          </header>

          {sinCorte ? (
            <div className="fg-notice">
              Esta figura todavía no tiene corte de 30 días. Las cifras aparecen cuando la ingesta procese sus menciones.
            </div>
          ) : null}

          {/* Flat 1px-bordered 4-segment telemetry bar */}
          <section className="fg-telemetry" aria-label="Métricas de la figura">
            <div className="fg-seg">
              <span className="fg-seg-label" title="Parte del impacto total de la conversación: cuenta más lo que más gente vio.">Participación</span>
              <span className={f.participacion == null ? 'fg-seg-val is-empty' : 'fg-seg-val'}>
                {pct(f.participacion)}
              </span>
              <span className="fg-seg-sub">
                {f.impacto != null
                  ? `Por impacto · ${impacto(f.impacto)} de impacto`
                  : f.alcance != null
                    ? `Alcance ${compacto(f.alcance)}${f.interaccion != null ? ` · ${pct(f.interaccion)} interacción` : ''}`
                    : 'En la conversación de la campaña'}
              </span>
            </div>

            <div className="fg-seg">
              <span className="fg-seg-label">Menciones</span>
              <span className={f.periodo == null ? 'fg-seg-val is-empty' : 'fg-seg-val'}>
                {f.periodo != null ? num(f.menciones) : 'Sin datos'}
              </span>
              <span className="fg-seg-sub">
                {f.periodo != null
                  ? `de ${num(total)}${f.notas_medios != null ? ` · ${num(f.notas_medios)} en medios` : ' en la campaña'}`
                  : 'Sin menciones medidas todavía'}
              </span>
            </div>

            <div className="fg-seg">
              <span className="fg-seg-label" title="Ponderado por impacto: una publicación vista por millones pesa más que cientos que nadie vio.">Sentimiento neto</span>
              <span className={f.neto == null ? 'fg-seg-val is-empty' : f.neto >= 0 ? 'fg-seg-val tf' : 'fg-seg-val tu'}>
                {neto(f.neto)}
              </span>
              <span className="fg-seg-sub">
                {f.favorable != null && f.desfavorable != null
                  ? `${f.favorable}% fav · ${f.desfavorable}% desf por impacto${f.neto_menciones != null ? ` · ${neto(f.neto_menciones)} por menciones` : ''}`
                  : 'Sin desglose todavía'}
              </span>
            </div>

            <div className="fg-seg">
              <span className="fg-seg-label">Índice de riesgo</span>
              <div className="fg-seg-val-wrap">
                <span className={f.riesgo == null ? 'fg-seg-val is-empty' : 'fg-seg-val'}>
                  {f.riesgo ?? 'Sin datos'}
                </span>
                {f.riesgo_nivel ? (
                  <span className="fg-risk-status">
                    <StatusDot
                      variant={riesgoDot(f.riesgo_nivel)}
                      label={`Riesgo ${f.riesgo_nivel}`}
                      isPulsing={f.riesgo_nivel === 'Alto'}
                    />
                    {f.riesgo_nivel}
                  </span>
                ) : null}
              </div>
              <span className="fg-seg-sub">Escala de 0 a 100</span>
            </div>
          </section>

          {/* Slim #FAFBF9 tab bar with Astryx SegmentedControl */}
          <nav className="fg-tabbar" aria-label="Secciones del perfil">
            <SegmentedControl
              value={pestana}
              onChange={(v) => elegir(v as Pestana)}
              label="Secciones del perfil"
              size="sm"
            >
              {PESTANAS.map((p) => (
                <SegmentedControlItem key={p.id} value={p.id} label={p.texto} />
              ))}
            </SegmentedControl>
          </nav>

          {/* Flat 1px-bordered tab panel */}
          <div id="fg-panel" className="fg-panel">
            {pestana === 'resumen' ? (
              <div className="fg-stack-col">
                <div className="fg-grid-2">
                  <Sentimiento f={f} />
                  <ListaNarrativas narrativas={narrativas} max={4} verTodas={() => elegir('temas')} />
                </div>
                {comparacion.filas.length > 1 ? (
                  <Comparacion titulo={comparacion.titulo} filas={comparacion.filas} actual={f.figura_id} base={base} />
                ) : null}
                <div className="fg-grid-2">
                  <Cobertura f={f} />
                  <ListaEventos eventos={eventosFigura} nombre={corto(f)} base={base} max={4} />
                </div>
                {rol && !esCliente ? (
                  <Notas campanaId={cid} figuraId={f.figura_id} hoy={hoy} zona={campana.zona_horaria} puedeEditar={puedeEditar} />
                ) : null}
              </div>
            ) : null}

            {pestana === 'conversacion' ? <Conversacion f={f} serie={serie.datos} /> : null}
            {pestana === 'temas' ? <TemasNarrativas temaFiguras={temaFig.datos} temas={temas.datos} narrativas={narrativas} base={base} /> : null}
            {pestana === 'publicaciones' ? (
              <Publicaciones menciones={menciones.datos} enlaces={enlaces.datos} figuraId={f.figura_id} hoy={hoy} zona={campana.zona_horaria} base={base} />
            ) : null}
            {pestana === 'audiencia' ? <Audiencia f={f} hoy={hoy} /> : null}
            {pestana === 'eventos' ? <ListaEventos eventos={eventosFigura} nombre={corto(f)} base={base} /> : null}
            {pestana === 'comparar' ? (
              <div className="fg-stack-col">
                <Comparacion titulo="Todas las figuras" filas={figuras.datos} actual={f.figura_id} base={base} />
                <div className="fg-sec-foot">
                  Mismo corte de 30 días y mismo método para todas las figuras. Ordenadas por participación.
                </div>
              </div>
            ) : null}
          </div>
        </main>
      ) : null}
    </Carga>
  );
}
