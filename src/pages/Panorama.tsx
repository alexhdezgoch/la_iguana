// Panorama (/): vista del equipo sobre todas las campañas que la persona puede ver.
// Fuera de /c/:campanaId no hay campaña actual: se usan useCampanas() y consultas sin filtro de campaña
// (las reglas de acceso de la base dejan solo lo visible).
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import { hoyDe, useCampanas, usePagina } from '../shell/Campana';
import { Carga } from '../shell/Estados';
import { Icono } from '../shell/Iconos';
import { useSesion } from '../shell/Sesion';
import { useTabla } from '../lib/hooks';
import { fecha, num } from '../lib/formato';
import { ALERTAS_ABIERTAS, type Alerta, type CampanaResumen, type Evento, type FiguraCampana, type MiembroCampana } from '../lib/tipos';
import { agruparFiguras, alertasParaHoy, corto, etiqueta, lasCampanas, type CampanaPanorama } from './panorama/derivar';
import { TablaCampanas } from './panorama/TablaCampanas';
import { TablaFiguras } from './panorama/TablaFiguras';
import './Panorama.css';

const RANGO_SEV: Record<string, number> = { Alta: 0, Media: 1, Baja: 2 };

const SEV_DOT: Record<string, StatusDotVariant> = {
  Alta: 'error',
  Media: 'warning',
  Baja: 'neutral',
};

const ESTADO_DOT: Record<string, StatusDotVariant> = {
  'En curso': 'success',
  'En análisis': 'accent',
  Programado: 'neutral',
};

export default function Panorama() {
  usePagina('Todas las campañas');
  const { campanas } = useCampanas();
  const { persona } = useSesion();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [busqueda, setBusqueda] = useState('');

  // "Hoy" del equipo: si hay alguna campaña activa en vivo (fecha_corte === null), usar la fecha real de hoy.
  // Solo usar fecha_corte cuando todas las campañas activas son escenarios con corte fijo.
  const hoy = useMemo(() => {
    const hayViva = campanas.some((c) => c.estado === 'Activa' && c.fecha_corte === null);
    if (hayViva) return hoyDe(null);
    const cortes = campanas.map((c) => c.fecha_corte).filter((f): f is string => !!f).sort();
    return cortes.length ? cortes[cortes.length - 1] : hoyDe(null);
  }, [campanas]);
  const desde = useMemo(() => campanas.map((c) => hoyDe(c)).sort()[0] ?? hoy, [campanas, hoy]);

  const resumenes = useTabla<CampanaResumen>('v_campanas_resumen', { orden: 'orden' });
  const figuras = useTabla<FiguraCampana>('v_figuras_campana', { orden: 'orden' });
  const alertas = useTabla<Alerta>('alertas', { eq: { estado: ALERTAS_ABIERTAS }, orden: [['detectada_en', 'desc']] });
  const misRoles = useTabla<MiembroCampana>('miembros_campana', { eq: { persona_id: persona?.id ?? '' } }, !!persona);
  const eventos = useTabla<Evento>('eventos', { neq: { estado: 'Cancelado' }, desde: { fecha_inicio: desde }, orden: [['fecha_inicio', 'asc'], ['hora', 'asc']] });

  const lista: CampanaPanorama[] = useMemo(
    () => campanas.map((c) => ({ c, r: resumenes.datos.find((r) => r.id === c.id) ?? null })),
    [campanas, resumenes.datos],
  );
  const porId = useMemo(() => new Map(lista.map((x) => [x.c.id, x])), [lista]);
  const ordenCampana = useMemo(() => new Map(lista.map((x, i) => [x.c.id, i])), [lista]);
  const cortoDe = (id: string) => { const x = porId.get(id); return x ? corto(x) : id; };
  const etiquetaDe = (id: string) => { const x = porId.get(id); return x ? etiqueta(x) : id; };

  const q = busqueda.trim().toLowerCase();
  const campanasFiltradas = useMemo(() => {
    if (!q) return lista;
    return lista.filter((x) =>
      `${x.c.nombre} ${x.c.nombre_corto ?? ''} ${x.c.contienda ?? ''} ${x.r?.figura_propia ?? ''} ${x.c.fase}`
        .toLowerCase()
        .includes(q),
    );
  }, [lista, q]);

  const todas = useMemo(() => agruparFiguras(figuras.datos, ordenCampana), [figuras.datos, ordenCampana]);
  const compartidas = todas.filter((f) => f.vinculos.length > 1).length;
  const sel = params.get('campana');
  const filtro = sel && porId.has(sel) ? sel : null;
  const filas = filtro ? todas.filter((f) => f.vinculos.some((v) => v.campana_id === filtro)) : todas;
  const elegir = (id: string | null) => {
    const p = new URLSearchParams(params);
    if (id) p.set('campana', id); else p.delete('campana');
    setParams(p, { replace: true });
  };

  // Severidad más alta abierta por campaña.
  const severidadMax = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of alertas.datos) {
      const ya = m.get(a.campana_id);
      if (!ya || (RANGO_SEV[a.severidad] ?? 9) < (RANGO_SEV[ya] ?? 9)) m.set(a.campana_id, a.severidad);
    }
    return m;
  }, [alertas.datos]);

  // Totales compactos para la barra superior y franja de atención.
  const activas = campanas.filter((c) => c.estado === 'Activa');
  const totalAbiertas = lista.reduce((n, x) => n + (x.r?.alertas_abiertas ?? 0), 0);
  const totalAltas = lista.reduce((n, x) => n + (x.r?.alertas_altas ?? 0), 0);
  const totalPendientes = lista.reduce((n, x) => n + (x.r?.menciones_por_revisar ?? 0), 0);
  const conAtencion = lista.filter((x) => (x.r?.alertas_abiertas ?? 0) > 0 || (x.r?.menciones_por_revisar ?? 0) > 0);

  // La lista junta las alertas repetidas en varias campañas: se cuentan las distintas, no la suma por campaña.
  const distintas = alertasParaHoy(alertas.datos, ordenCampana, Infinity);
  const paraHoy = distintas.slice(0, 5);
  // Un borrador no es un evento confirmado: no se presenta como próximo.
  const proximos = eventos.datos
    .filter((e) => e.estado !== 'Borrador' && e.fecha_inicio && porId.has(e.campana_id) && e.fecha_inicio >= hoyDe(porId.get(e.campana_id)!.c))
    .slice(0, 4);
  const demos = lista.filter((x) => x.c.es_demo).length;
  const primera = lista[0] ?? null;
  const conAlertas = lista.find((x) => (x.r?.alertas_abiertas ?? 0) > 0) ?? primera;
  // Misma regla que crear_campana y que el asistente: cualquier persona activa del equipo que no sea externa.
  const puedeCrear = !!persona && persona.rol_org !== 'externo';
  // Enlaces a altas (figura, evento) solo hacia campañas donde la persona puede escribir.
  const editable = (cid: string | null | undefined) => !!cid && !!persona
    && (persona.rol_org === 'admin' || misRoles.datos.some((m) => m.campana_id === cid && (m.rol === 'Administración' || m.rol === 'Análisis')));
  const hoyTexto = fecha(hoy, 'completo');

  return (
    <Carga estados={[resumenes, figuras, alertas, eventos]}>
      <main className="page pg-panorama">
        {/* Slim 48px edge-to-edge command bar */}
        <header className="pn-bar">
          <div className="pn-bar-left">
            <h1 className="pn-h1">Todas las campañas</h1>
            <span className="pn-date">{hoyTexto}</span>
            {lista.length > 0 ? (
              <span className="pn-summary tn">
                <b>{num(activas.length)}</b> {activas.length === 1 ? 'activa' : 'activas'}
                <span className="pn-sep">·</span>
                <b>{num(todas.length)}</b> {todas.length === 1 ? 'figura' : 'figuras'}
                <span className="pn-sep">·</span>
                <b>{num(totalAbiertas)}</b> {totalAbiertas === 1 ? 'alerta abierta' : 'alertas abiertas'}
                <span className="pn-sep">·</span>
                <b>{num(totalPendientes)}</b> por revisar
              </span>
            ) : null}
          </div>

          <div className="pn-bar-right">
            {lista.length > 0 ? (
              <div className="pn-search">
                <TextInput
                  type="search"
                  size="sm"
                  label="Buscar campañas"
                  isLabelHidden
                  startIcon="search"
                  value={busqueda}
                  onChange={(val) => setBusqueda(val)}
                  placeholder="Filtrar campañas…"
                />
              </div>
            ) : null}
            {puedeCrear ? (
              <span className="wana-primary-btn">
                <Button
                  variant="primary"
                  size="sm"
                  label="Nueva campaña"
                  icon={<Icono n="mas" g={2} />}
                  href="/nueva-campana"
                  onClick={(e) => {
                    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                      e.preventDefault();
                      navigate('/nueva-campana');
                    }
                  }}
                />
              </span>
            ) : null}
          </div>
        </header>

        {!lista.length ? (
          <div className="pn-empty">
            <EmptyState
              title="Todavía no hay campañas"
              description={puedeCrear ? 'Crea una campaña para empezar a monitorear menciones, figuras y alertas.' : 'Cuando te sumen a una campaña aparecerá aquí.'}
              actions={puedeCrear ? (
                <span className="wana-primary-btn">
                  <Button
                    variant="primary"
                    label="Nueva campaña"
                    icon={<Icono n="mas" g={2} />}
                    href="/nueva-campana"
                    onClick={(e) => {
                      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                        e.preventDefault();
                        navigate('/nueva-campana');
                      }
                    }}
                  />
                </span>
              ) : undefined}
            />
          </div>
        ) : (
          <>
            {/* Conditional #FAFBF9 attention strip only when alerts or mentions require review */}
            {conAtencion.length > 0 ? (
              <section className="pn-attn" aria-label="Pendientes por atender">
                <span className="pn-attn-lead">
                  <StatusDot variant={totalAltas > 0 ? 'error' : 'warning'} label="Atención requerida" />
                  <span>Atención:</span>
                </span>
                <div className="pn-attn-items">
                  {conAtencion.map((x) => {
                    const abiertas = x.r?.alertas_abiertas ?? 0;
                    const porRevisar = x.r?.menciones_por_revisar ?? 0;
                    const nombre = corto(x);
                    return (
                      <span key={x.c.id} className="pn-attn-group">
                        <span className="pn-attn-camp">{nombre}</span>
                        {abiertas > 0 ? (
                          <Link className="pn-attn-lk" to={`/c/${x.c.id}/alertas`}>
                            {abiertas} {abiertas === 1 ? 'alerta' : 'alertas'}
                          </Link>
                        ) : null}
                        {porRevisar > 0 ? (
                          <Link className="pn-attn-lk" to={`/c/${x.c.id}/menciones?vista=Pendientes`}>
                            {porRevisar} por revisar
                          </Link>
                        ) : null}
                      </span>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {/* Primary flat 1px-bordered campaign directory table */}
            <section className="pn-section" aria-label="Directorio de campañas">
              {campanasFiltradas.length > 0 ? (
                <TablaCampanas filas={campanasFiltradas} severidadMax={severidadMax} puedeEditar={editable} />
              ) : (
                <div className="pn-empty">
                  <EmptyState
                    isCompact
                    title="Ninguna campaña coincide"
                    description="Prueba con otro nombre, contienda o fase."
                    actions={<Button variant="secondary" size="sm" label="Limpiar búsqueda" onClick={() => setBusqueda('')} />}
                  />
                </div>
              )}
            </section>

            {/* Cross-campaign shared figures section */}
            <section className="pn-section pn-section-figuras" aria-label="Figuras de todas las campañas">
              <div className="pn-sec-bar">
                <div className="pn-sec-left">
                  <h2 className="pn-h2">Figuras de todas las campañas</h2>
                  <span className="pn-meta tn">
                    {num(filas.length)} de {num(todas.length)} {todas.length === 1 ? 'figura' : 'figuras'}
                    {compartidas > 0 ? ` · ${compartidas} ${compartidas === 1 ? 'compartida' : 'compartidas'}` : ''}
                  </span>
                </div>
                <div className="pn-sec-right">
                  <SegmentedControl
                    value={filtro ?? '__todas__'}
                    onChange={(v) => elegir(v === '__todas__' ? null : v)}
                    label="Filtrar figuras por campaña"
                    size="sm"
                  >
                    <SegmentedControlItem value="__todas__" label="Todas" />
                    {lista.map((x) => (
                      <SegmentedControlItem key={x.c.id} value={x.c.id} label={corto(x)} />
                    ))}
                  </SegmentedControl>
                </div>
              </div>

              {filas.length > 0 ? (
                <TablaFiguras filas={filas} cortoDe={cortoDe} />
              ) : (
                <div className="pn-empty">
                  <EmptyState
                    isCompact
                    title={filtro ? `${etiquetaDe(filtro)} todavía no tiene figuras` : 'Todavía no hay figuras en seguimiento'}
                    description={editable(filtro ?? primera?.c.id)
                      ? 'Agrega una figura para ver sus cifras consolidadas aquí.'
                      : 'Cuando el equipo agregue figuras, aparecerán aquí con sus cifras.'}
                    actions={editable(filtro ?? primera?.c.id) ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        label="Agregar figura"
                        href={`/c/${filtro ?? primera?.c.id}/figuras/nueva`}
                        onClick={(e) => {
                          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                            e.preventDefault();
                            navigate(`/c/${filtro ?? primera?.c.id}/figuras/nueva`);
                          }
                        }}
                      />
                    ) : undefined}
                  />
                </div>
              )}
            </section>

            {/* Flat 2-column hairline split: Alertas abiertas + Próximos eventos */}
            <section className="pn-split" aria-label="Actividad reciente y agenda">
              <div className="pn-pane">
                <div className="pn-pane-head">
                  <h2 className="pn-h2">Alertas abiertas <span className="pn-meta tn">· {num(distintas.length)}</span></h2>
                  {conAlertas ? (
                    <Link className="pn-inline-lk" to={`/c/${conAlertas.c.id}/alertas`} title={`Abre las alertas de ${etiqueta(conAlertas)}`}>
                      Ver alertas →
                    </Link>
                  ) : null}
                </div>
                {paraHoy.length > 0 ? (
                  <ul className="pn-list">
                    {paraHoy.map(({ alerta: a, campanas: cs }) => (
                      <li key={a.id}>
                        <Link className="pn-row-lk" to={`/c/${a.campana_id}/alertas?alerta=${encodeURIComponent(a.id)}`}>
                          <span className="pn-sev">
                            {a.severidad === 'Alta' ? (
                              <Badge variant="error" label="Alta" />
                            ) : (
                              <span className="pn-dot-row">
                                <StatusDot variant={SEV_DOT[a.severidad] ?? 'neutral'} label={a.severidad} />
                                <span className="pn-sub">{a.severidad}</span>
                              </span>
                            )}
                          </span>
                          <span className="pn-row-body">
                            <span className="pn-row-title">{a.texto}</span>
                            <span className="pn-sub">{cs.map(etiquetaDe).join(' · ')}</span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="pn-pane-empty">Nada que atender por ahora.</p>
                )}
                {distintas.length > paraHoy.length || distintas.length !== totalAbiertas ? (
                  <p className="pn-pane-foot">
                    {distintas.length > paraHoy.length ? `Las ${paraHoy.length} más urgentes de ${distintas.length}. ` : ''}
                    {distintas.length !== totalAbiertas ? 'Una alerta repetida en varias campañas se cuenta una vez.' : ''}
                  </p>
                ) : null}
              </div>

              <div className="pn-pane">
                <div className="pn-pane-head">
                  <h2 className="pn-h2">Próximos eventos</h2>
                  {primera ? (
                    <Link
                      className="pn-inline-lk"
                      to={`/c/${(proximos[0] ? porId.get(proximos[0].campana_id) ?? primera : primera).c.id}/eventos`}
                      title={`Abre los eventos de ${etiqueta(proximos[0] ? porId.get(proximos[0].campana_id) ?? primera : primera)}`}
                    >
                      Ver eventos →
                    </Link>
                  ) : null}
                </div>
                {proximos.length > 0 ? (
                  <ul className="pn-list">
                    {proximos.map((e) => {
                      const [dia, mes] = fecha(e.fecha_inicio, 'corto').split(' ');
                      return (
                        <li key={e.id}>
                          <Link className="pn-row-lk" to={`/c/${e.campana_id}/eventos/${e.id}`}>
                            <span className="pn-cal tn" aria-hidden="true">
                              <span className="pn-cal-mes">{mes}</span>
                              <span className="pn-cal-dia">{dia}</span>
                            </span>
                            <span className="pn-row-body">
                              <span className="pn-row-title">{e.nombre}</span>
                              <span className="pn-sub">{e.tipo} · {etiquetaDe(e.campana_id)}</span>
                            </span>
                            <span className="pn-dot-row pn-ev-est">
                              <StatusDot variant={ESTADO_DOT[e.estado] ?? 'neutral'} label={e.estado} />
                              <span className="pn-sub">{e.estado}</span>
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="pn-pane-empty">
                    Sin eventos por venir.
                    {primera && editable(primera.c.id) ? (
                      <> <Link className="pn-inline-lk" to={`/c/${primera.c.id}/eventos/nuevo`}>Crear evento</Link></>
                    ) : null}
                  </p>
                )}
              </div>
            </section>

            <footer className="pn-foot">
              Cada figura se guarda una sola vez y se enlaza a cada campaña con su propia relación. Las cifras de esta pantalla suman {lasCampanas(lista.length)}{demos && demos < lista.length ? `, incluidas ${demos === 1 ? 'la de demostración (escenario hipotético)' : `las ${demos} de demostración (escenario hipotético)`}` : ''}. Dentro de una campaña, todo se calcula solo con sus figuras.
            </footer>
          </>
        )}
      </main>
    </Carga>
  );
}
