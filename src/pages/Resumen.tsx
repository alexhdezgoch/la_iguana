// Resumen de una campaña: tablero ejecutivo a pantalla completa (Stripe + Apple + Paper + Astryx).
import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import './Resumen.css';
import { hoyDe, useCampana, usePagina, useRol } from '../shell/Campana';
import { Carga } from '../shell/Estados';
import { Icono } from '../shell/Iconos';
import { useAcciones } from '../shell/Acciones';
import { useTabla } from '../lib/hooks';
import { REL, SIN_FECHA_OBJETIVO, diasEntre, fecha, hitoDe, neto, num, pct, rango, textoFaltan } from '../lib/formato';
import { ALERTAS_ABIERTAS, type Alerta, type Evento, type FiguraCampana, type Narrativa, type SerieDiaria, type Tema } from '../lib/tipos';
import { narrativasDe } from './figura/comun';

const DIRECCION: Record<string, { texto: string; dot: StatusDotVariant }> = {
  Favorable: { texto: 'A favor', dot: 'success' },
  Desfavorable: { texto: 'En contra', dot: 'error' },
  Posicionamiento: { texto: 'Posicionamiento', dot: 'neutral' },
  'Sin dirección': { texto: 'Sin dirección', dot: 'neutral' },
};

const SEV_ORDEN: Record<string, number> = { Alta: 0, Media: 1, Baja: 2 };

function riesgoDot(nivel: string | null | undefined): StatusDotVariant {
  if (nivel === 'Alto') return 'error';
  if (nivel === 'Medio') return 'warning';
  return 'success';
}

/** Línea de menciones por día. */
function Tendencia({ serie }: { serie: number[] }) {
  if (serie.length < 2) return null;
  const max = Math.max(...serie), min = Math.min(...serie);
  const y = (v: number) => (max === min ? 28 : 46 - ((v - min) / (max - min)) * 36);
  const pts = serie.map((v, i) => `${((i / (serie.length - 1)) * 220).toFixed(1)} ${y(v).toFixed(1)}`);
  const linea = 'M' + pts.join(' L');
  return (
    <svg
      className="r-spark"
      viewBox="0 0 220 56"
      preserveAspectRatio="none"
      role="img"
      aria-label={`Menciones por día en los últimos ${serie.length} días`}
    >
      <path d={`${linea} L220 56 L0 56 Z`} fill="#E7F0E8" />
      <path d={linea} fill="none" stroke="#285A32" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export default function Resumen() {
  usePagina('Resumen');
  const navigate = useNavigate();
  const campana = useCampana();
  const cid = campana.id;
  const hoy = hoyDe(campana);
  const base = `/c/${cid}`;
  const { puedeEditar } = useRol();
  const { abrirDescarga } = useAcciones();

  const figuras = useTabla<FiguraCampana>('v_figuras_campana', { eq: { campana_id: cid }, orden: [['participacion', 'desc'], ['orden', 'asc']] });
  const alertas = useTabla<Alerta>('alertas', { eq: { campana_id: cid, estado: ALERTAS_ABIERTAS }, orden: 'orden' });
  const eventos = useTabla<Evento>('eventos', { eq: { campana_id: cid, estado: ['Programado', 'Borrador'] }, desde: { fecha_inicio: hoy }, orden: 'fecha_inicio', limite: 20 });
  const temas = useTabla<Tema>('temas', { eq: { campana_id: cid }, orden: 'orden' });
  const propiaId = campana.figura_propia_id;
  // Narrativas sobre la figura propia: misma regla que Figura y Temas (figura_id o detalle.figura_ids), por menciones.
  const narrativas = useTabla<Narrativa>('narrativas', { eq: { campana_id: cid }, orden: 'orden' }, !!propiaId);
  const sobrePropia = propiaId ? narrativasDe(narrativas.datos, propiaId) : [];
  const serie = useTabla<SerieDiaria>('series_diarias', { eq: { campana_id: cid, entidad: 'figura', entidad_id: propiaId ?? '' }, orden: 'fecha' }, !!propiaId);

  const propia = figuras.datos.find((f) => f.figura_id === propiaId) ?? null;
  const total = figuras.datos.reduce((n, f) => n + f.menciones, 0);
  const maxPart = Math.max(1, ...figuras.datos.map((f) => f.participacion ?? 0));
  // Con corte: la figura propia tiene participación guardada. Sin corte (campaña nueva), no hay lugar ni comparación.
  const conCorte = !!propia && propia.participacion != null;
  const conPart = figuras.datos.filter((f) => f.participacion != null);
  const lugar = conCorte ? conPart.findIndex((f) => f.figura_id === propia!.figura_id) + 1 : 0;
  const rival = conCorte ? conPart.find((f) => f.figura_id !== propiaId) ?? null : null;
  const conMetricas = figuras.datos.filter((f) => f.periodo != null).length;
  const maxTema = Math.max(1, ...temas.datos.map((t) => t.porcentaje ?? 0));
  // Un borrador no es un evento confirmado: el "próximo evento" es el primer Programado. Si solo hay borradores, se avisa aparte.
  const proximo = eventos.datos.find((e) => e.estado === 'Programado') ?? null;
  const borrador = proximo ? null : eventos.datos.find((e) => e.estado === 'Borrador') ?? null;
  const enDias = proximo ? diasEntre(hoy, proximo.fecha_inicio) : null;

  // Fase: día de campaña y cuenta regresiva a la fecha objetivo, solo si la campaña tiene calendario.
  const dia = campana.inicio_campana ? (diasEntre(campana.inicio_campana, hoy) ?? 0) + 1 : null;
  const dias = campana.inicio_campana && campana.fin_campana ? (diasEntre(campana.inicio_campana, campana.fin_campana) ?? 0) + 1 : null;
  const faltan = campana.jornada ? diasEntre(hoy, campana.jornada) : null;
  const enCampana = campana.fase === 'Campaña' && dia != null && dias != null && dia >= 1 && dia <= dias;

  const alertasOrdenadas = useMemo(
    () => [...alertas.datos].sort((a, b) => (SEV_ORDEN[a.severidad] ?? 3) - (SEV_ORDEN[b.severidad] ?? 3) || (a.orden ?? 0) - (b.orden ?? 0)),
    [alertas.datos],
  );

  return (
    <Carga estados={[figuras, alertas, temas]}>
      <main className="page pg-resumen">
        {/* Slim 48px top command bar */}
        <header className="r-bar">
          <div className="r-bar-left">
            <h1 className="r-h1">Resumen</h1>
            <span className="r-meta">
              {fecha(hoy, 'completo')}
              {campana.periodo_inicio ? ` · ${rango(campana.periodo_inicio, campana.periodo_fin)}` : ''}
            </span>
            <span className="r-sep" aria-hidden="true">·</span>
            <span className="r-phase" aria-label="Fase de la campaña">
              <StatusDot variant={enCampana ? 'success' : 'neutral'} label={campana.fase} />
              <strong>{campana.fase}</strong>
              {enCampana ? <span>Día {dia} de {dias}</span> : null}
              <span className="r-sep" aria-hidden="true">·</span>
              <span>
                {faltan != null && faltan >= 0
                  ? textoFaltan(faltan, hitoDe(campana), campana.jornada)
                  : SIN_FECHA_OBJETIVO}
                {campana.veda_inicio ? ` · veda ${rango(campana.veda_inicio, campana.veda_fin).replace(' a ', ' al ')}` : ''}
              </span>
            </span>
          </div>

          <div className="r-bar-right">
            <Button
              variant="secondary"
              size="sm"
              label="Menciones"
              icon={<Icono n="menciones" t={14} />}
              onClick={() => navigate(`${base}/menciones`)}
            />
            <span className="wana-primary-btn">
              <Button
                variant="primary"
                size="sm"
                label="Descargar reporte"
                icon={<Icono n="reportes" t={14} />}
                onClick={() => abrirDescarga()}
              />
            </span>
          </div>
        </header>

        {enCampana ? (
          <div className="r-progress-track" aria-hidden="true">
            <div className="r-progress-fill" style={{ width: `${((dia! / dias!) * 100).toFixed(1)}%` }} />
          </div>
        ) : null}

        {/* Flat 1px-bordered 4-segment horizontal telemetry strip */}
        {propia ? (
          <section className="r-telemetry" aria-label={`Cifras de ${propia.nombre}`}>
            <div className="r-seg">
              <div className="r-seg-head">
                <span className="r-seg-label">Menciones · {propia.nombre}</span>
                <span className="r-seg-tag">Propia</span>
              </div>
              <div className="r-seg-main">
                <div>
                  <div className="r-seg-val">{propia.periodo != null ? num(propia.menciones) : 'Sin datos'}</div>
                  <div className="r-seg-sub">
                    {propia.periodo != null
                      ? `de ${num(total)} entre ${conMetricas === 1 ? '1 figura monitoreada' : `${conMetricas} figuras monitoreadas`}`
                      : 'Las cifras aparecen con las primeras menciones'}
                  </div>
                </div>
                <Tendencia serie={serie.datos.map((s) => s.menciones)} />
              </div>
            </div>

            <div className="r-seg">
              <div className="r-seg-head">
                <span className="r-seg-label">Participación</span>
              </div>
              <div className="r-seg-val">{pct(propia.participacion)}</div>
              <div className="r-seg-sub">
                {conCorte
                  ? <>{lugar === 1 ? 'Primer lugar.' : lugar ? `Lugar ${lugar}.` : ''}{rival ? ` ${rival.nombre} tiene ${pct(rival.participacion)}` : ''}</>
                  : 'Todavía sin menciones medidas'}
              </div>
            </div>

            <div className="r-seg">
              <div className="r-seg-head">
                <span className="r-seg-label" title="Ponderado por impacto: una publicación vista por millones pesa más que cientos que nadie vio.">Sentimiento neto</span>
              </div>
              <div className={'r-seg-val' + (propia.neto == null ? '' : propia.neto >= 0 ? ' tf' : ' tu')}>
                {neto(propia.neto)}
              </div>
              <div className="r-seg-sub">
                {propia.favorable != null
                  ? `${propia.favorable}% fav · ${propia.desfavorable}% desf, por impacto`
                  : 'Sin desglose todavía'}
              </div>
            </div>

            <div className="r-seg">
              <div className="r-seg-head">
                <span className="r-seg-label">Índice de riesgo</span>
              </div>
              <div className="r-seg-val-wrap">
                <span className="r-seg-val">{propia.riesgo ?? 'Sin datos'}</span>
                {propia.riesgo_nivel ? (
                  <span className="r-risk-status">
                    <StatusDot
                      variant={riesgoDot(propia.riesgo_nivel)}
                      label={`Riesgo ${propia.riesgo_nivel}`}
                      isPulsing={propia.riesgo_nivel === 'Alto'}
                    />
                    {propia.riesgo_nivel}
                  </span>
                ) : null}
              </div>
              <div className="r-seg-sub">Escala de 0 a 100</div>
            </div>
          </section>
        ) : (
          <div className="r-empty-full">
            <EmptyState
              isCompact
              title="Esta campaña todavía no tiene figura propia"
              description={
                puedeEditar
                  ? 'Agrega una figura con relación Propia para ver sus cifras, participación y riesgo aquí.'
                  : 'Cuando el equipo defina la figura propia, sus cifras aparecerán aquí.'
              }
              actions={
                puedeEditar ? (
                  <span className="wana-primary-btn">
                    <Button
                      variant="primary"
                      size="sm"
                      label="Agregar figura"
                      icon={<Icono n="mas" g={2} />}
                      onClick={() => navigate(`${base}/figuras/nueva`)}
                    />
                  </span>
                ) : undefined
              }
            />
          </div>
        )}

        {/* Flat 1px-bordered 2-column executive grid (60% / 40%) */}
        <div className="r-grid">
          {/* Left column (60%, #fff) */}
          <div className="r-col-main">
            <section className="r-sec" aria-label="Participación en la conversación">
              <div className="r-sec-head">
                <div className="r-sec-title">
                  <h2>Participación en la conversación</h2>
                  <span className="r-count">{figuras.datos.length}</span>
                </div>
                <Link className="r-link" to={`${base}/figuras`}>Ver figuras →</Link>
              </div>

              {figuras.datos.length ? (
                <>
                  <div className="r-rows">
                    {figuras.datos.map((f) => (
                      <div className="r-fig-row" key={f.id}>
                        <div className="r-fig-id">
                          <Link className="r-fig-name" to={`${base}/figuras/${f.figura_id}`}>{f.nombre}</Link>
                          <span className="r-fig-sub">
                            {f.relacion}{f.neto != null ? ` · neto ${neto(f.neto)}` : ''}
                          </span>
                        </div>
                        <div className="r-bar-track">
                          <span
                            className="r-bar-fill"
                            style={{
                              width: `${(((f.participacion ?? 0) / maxPart) * 100).toFixed(1)}%`,
                              background: REL[f.relacion].color,
                            }}
                          />
                        </div>
                        <div
                          className={f.participacion != null ? 'r-num' : 'r-num mu'}
                          title={f.participacion != null ? undefined : 'Sin datos todavía'}
                        >
                          {f.participacion != null ? pct(f.participacion) : '–'}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="r-legend">
                    {(Object.keys(REL) as Array<keyof typeof REL>).map((r) => (
                      <span key={r} className="r-legend-item">
                        <span className="r-legend-dot" style={{ background: REL[r].color }} />
                        {r}
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <div className="r-empty-inline">
                  <EmptyState
                    isCompact
                    title="Sin figuras en seguimiento"
                    description="Cuando haya figuras registradas en la campaña, verás aquí su participación."
                    actions={
                      puedeEditar ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          label="Agregar figura"
                          onClick={() => navigate(`${base}/figuras/nueva`)}
                        />
                      ) : undefined
                    }
                  />
                </div>
              )}
            </section>

            <section className="r-sec" aria-label="Temas y narrativas en movimiento">
              <div className="r-sec-head">
                <div className="r-sec-title">
                  <h2>Temas y narrativas en movimiento</h2>
                </div>
                <div className="r-sec-links">
                  <Link className="r-link" to={`${base}/temas`}>Ver temas →</Link>
                  <Link className="r-link" to={`${base}/menciones`}>Explorar menciones →</Link>
                </div>
              </div>

              <div className="r-subhead">Temas del periodo</div>
              {temas.datos.length ? (
                <div className="r-rows">
                  {temas.datos.map((t) => (
                    <Link
                      className="r-tema-row"
                      key={t.id}
                      to={`${base}/menciones?tema=${encodeURIComponent(t.id)}`}
                    >
                      <span className="r-tema-name">{t.nombre}</span>
                      <div className="r-bar-track">
                        <span
                          className="r-bar-fill"
                          style={{
                            width: `${(((t.porcentaje ?? 0) / maxTema) * 100).toFixed(1)}%`,
                            background: '#285A32',
                          }}
                        />
                      </div>
                      <span className="r-tema-val">
                        <strong>{pct(t.porcentaje, 0)}</strong> · {num(t.menciones)}
                      </span>
                    </Link>
                  ))}
                </div>
              ) : (
                <div className="r-empty-inline">
                  <EmptyState
                    isCompact
                    title="Sin temas clasificados"
                    description="Los temas aparecen cuando hay menciones clasificadas."
                  />
                </div>
              )}

              <div className="r-subhead">
                {propia ? `Narrativas sobre ${propia.nombre}` : 'Narrativas'}
              </div>
              {sobrePropia.length ? (
                <div className="r-rows">
                  {sobrePropia.map((n) => {
                    const d = DIRECCION[n.direccion] ?? DIRECCION['Sin dirección'];
                    return (
                      <Link
                        className="r-narr-row"
                        key={n.id}
                        to={`${base}/menciones?narrativa=${encodeURIComponent(n.id)}`}
                      >
                        <div className="r-narr-info">
                          <span className="r-narr-name">{n.nombre}</span>
                          <span className="r-narr-trend">{n.tendencia}</span>
                        </div>
                        <div className="r-narr-right">
                          <span className="r-num">{num(n.menciones)}</span>
                          <span className="r-narr-dir">
                            <StatusDot variant={d.dot} label={d.texto} />
                            {d.texto}
                          </span>
                        </div>
                      </Link>
                    );
                  })}
                </div>
              ) : (
                <div className="r-empty-inline">
                  <EmptyState
                    isCompact
                    title="Sin narrativas detectadas"
                    description="Todavía no hay narrativas asociadas a la figura propia."
                  />
                </div>
              )}
            </section>
          </div>

          {/* Right column (40%, #FAFBF9 warm paper surface) */}
          <aside className="r-col-side" aria-label="Riesgos y próximos pasos">
            <section className="r-sec">
              <div className="r-sec-head">
                <div className="r-sec-title">
                  <h2>Riesgos y próximos pasos</h2>
                  <span className="r-count">{alertasOrdenadas.length} abiertas</span>
                </div>
                <Link className="r-link" to={`${base}/alertas`}>Ver alertas →</Link>
              </div>

              {alertasOrdenadas.length ? (
                <>
                  <div className="r-rows">
                    {[...alertasOrdenadas]
                      .sort((a, b) => {
                        const sev = (s: string) => (s === 'Alta' ? 0 : s === 'Media' ? 1 : 2);
                        const dSev = sev(a.severidad) - sev(b.severidad);
                        if (dSev !== 0) return dSev;
                        const isVol = (t: string | null) => (t === 'Volumen' ? 1 : 0);
                        return isVol(a.tipo) - isVol(b.tipo);
                      })
                      .slice(0, 5)
                      .map((a) => (
                        <div className="r-alert-row" key={a.id}>
                          <div className="r-alert-top">
                            {a.severidad === 'Alta' ? (
                              <Badge variant="error" label="Alta" />
                            ) : (
                              <span className="r-alert-sev">
                                <StatusDot
                                  variant={a.severidad === 'Media' ? 'warning' : 'neutral'}
                                  label={a.severidad}
                                />
                                {a.severidad}
                              </span>
                            )}
                            <Link
                              className="r-link"
                              to={`${base}/alertas?alerta=${encodeURIComponent(a.id)}`}
                            >
                              Revisar alerta →
                            </Link>
                          </div>
                          <p className="r-alert-text">{a.texto}</p>
                        </div>
                      ))}
                  </div>
                  {alertasOrdenadas.length > 5 ? (
                    <div style={{ padding: '10px 20px', borderTop: '1px solid var(--div)' }}>
                      <Link className="r-link" to={`${base}/alertas`}>
                        Ver las {alertasOrdenadas.length} alertas abiertas →
                      </Link>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="r-empty-inline">
                  <EmptyState
                    isCompact
                    title="Sin alertas abiertas"
                    description="Nada que atender por ahora."
                  />
                </div>
              )}
            </section>

            <section className="r-sec" aria-label="Próximo evento">
              <div className="r-sec-head">
                <div className="r-sec-title">
                  <h2>Próximo evento</h2>
                </div>
                <Link className="r-link" to={`${base}/eventos`}>Ver eventos →</Link>
              </div>

              <div className="r-event-body">
                {proximo ? (
                  <>
                    <div className="r-event-kicker">
                      <StatusDot variant="success" label={proximo.estado} />
                      <span>{proximo.estado}</span>
                      {enDias != null ? (
                        <>
                          <span className="r-sep" aria-hidden="true">·</span>
                          <span>{enDias === 0 ? 'Hoy' : `En ${enDias} ${enDias === 1 ? 'día' : 'días'}`}</span>
                        </>
                      ) : null}
                    </div>
                    <h3 className="r-event-name">{proximo.nombre}</h3>
                    <div className="r-event-meta">
                      {fecha(proximo.fecha_inicio, 'dia').replace(/^./, (c) => c.toUpperCase())}
                      {proximo.sede ? ` · ${[proximo.sede, proximo.ciudad].filter(Boolean).join(', ')}` : ''}
                    </div>
                    <div className="r-event-foot">
                      <span className="r-meta">{proximo.tipo} · {proximo.origen.toLowerCase()}</span>
                      <Link className="r-link" to={`${base}/eventos/${proximo.id}`}>Abrir evento →</Link>
                    </div>
                  </>
                ) : (
                  <EmptyState
                    isCompact
                    title={borrador ? 'Sin eventos programados' : 'Sin eventos por venir'}
                    description={
                      borrador
                        ? `Hay un borrador por completar: ${borrador.nombre}.`
                        : 'No hay eventos programados en el calendario de la campaña.'
                    }
                    actions={
                      borrador ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          label="Completar borrador"
                          onClick={() => navigate(`${base}/eventos/${borrador.id}`)}
                        />
                      ) : puedeEditar ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          label="Crear evento"
                          onClick={() => navigate(`${base}/eventos/nuevo`)}
                        />
                      ) : undefined
                    }
                  />
                )}
              </div>
            </section>
          </aside>
        </div>
      </main>
    </Carga>
  );
}
