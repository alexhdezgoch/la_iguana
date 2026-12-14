// Pestaña Conversación: menciones, alertas, hashtags y publicaciones destacadas ligadas al evento.
import { Link } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { useTabla } from '../../lib/hooks';
import { autorDe, compacto, cuando, impacto, num } from '../../lib/formato';
import { ALERTAS_ABIERTAS, type Alerta, type Evento, type Mencion } from '../../lib/tipos';
import { useCampana } from '../../shell/Campana';
import { COLOR_LADO, resultadosDe } from './util';

function ancho(v: number, max: number) {
  return `${(max > 0 ? Math.min(100, (v / max) * 100) : 0).toFixed(1)}%`;
}

export function Conversacion({ evento, hoy }: { evento: Evento; hoy: string }) {
  const campana = useCampana();
  const base = `/c/${campana.id}`;
  const zona = campana.zona_horaria;
  const r = resultadosDe(evento);

  const alertas = useTabla<Alerta>('alertas', {
    eq: { campana_id: campana.id, evento_id: evento.id },
    orden: [['detectada_en', 'desc']],
  });
  const menciones = useTabla<Mencion>('menciones', {
    eq: { campana_id: campana.id, evento_id: evento.id },
    neq: { estado: 'Descartada' },
    // Las de mayor impacto primero: lo que más gente vio del evento.
    orden: [['impacto', 'desc'], ['publicada_en', 'desc']],
    limite: 12,
  });

  const hashtags = (r.hashtags ?? []).filter((h) => h.menciones != null);
  const maxHash = Math.max(0, ...hashtags.map((h) => h.menciones ?? 0));
  const publicaciones = r.publicaciones ?? [];
  const abiertas = alertas.datos.filter((a) => ALERTAS_ABIERTAS.includes(a.estado));

  return (
    <div className="evd-content">
      {/* 2-column flat 1px grid: Menciones + Alertas */}
      <div className="evd-grid-2">
        <section className="evd-col-main">
          <div className="evd-sec-head">
            <div className="evd-sec-title">
              <h2>Menciones del evento</h2>
              <span className="evd-count">{menciones.datos.length}</span>
            </div>
            <Link className="evd-link" to={`${base}/menciones`}>
              Explorar menciones →
            </Link>
          </div>

          {menciones.datos.length ? (
            <div className="evd-rows">
              {menciones.datos.map((m) => (
                <div className="evd-item-row" key={m.id}>
                  <div className="evd-item-main">
                    <span className="evd-item-title">{m.titulo ?? m.resumen ?? 'Mención sin título'}</span>
                    <span className="evd-item-meta">
                      {[m.canal, autorDe(m), cuando(m.publicada_en, hoy, zona)].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                  {m.impacto != null ? (
                    <span className="evd-num-sm" title="Impacto">{impacto(m.impacto)}</span>
                  ) : m.alcance != null ? (
                    <span className="evd-num-sm">{compacto(m.alcance)} alc.</span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <div className="evd-empty-inline">
              <EmptyState
                isCompact
                title="Sin menciones enlazadas"
                description="Cuando la ingesta asocie menciones a este evento, aparecerán aquí."
              />
            </div>
          )}
        </section>

        <section className="evd-col-side">
          <div className="evd-sec-head">
            <div className="evd-sec-title">
              <h2>Alertas del evento</h2>
              <span className="evd-count">
                {abiertas.length ? `${abiertas.length} abiertas` : `${alertas.datos.length}`}
              </span>
            </div>
            <Link className="evd-link" to={`${base}/alertas`}>
              Ver alertas →
            </Link>
          </div>

          {alertas.datos.length ? (
            <div className="evd-rows">
              {alertas.datos.map((a) => (
                <div className="evd-alert-row" key={a.id}>
                  <div className="evd-alert-top">
                    {a.severidad === 'Alta' ? (
                      <Badge variant="error" label="Alta" />
                    ) : (
                      <span className="evd-status-cell">
                        <StatusDot
                          variant={a.severidad === 'Media' ? 'warning' : 'neutral'}
                          label={a.severidad}
                        />
                        <span>{a.severidad}</span>
                      </span>
                    )}
                    <Link
                      className="evd-link"
                      to={`${base}/alertas?alerta=${encodeURIComponent(a.id)}`}
                    >
                      Revisar alerta →
                    </Link>
                  </div>
                  <p className="evd-alert-text">{a.texto}</p>
                  <span className="evd-item-meta">
                    {(a.estado === 'Resuelta' || a.estado === 'Descartada') && a.resuelta_en
                      ? `${a.estado} · ${cuando(a.resuelta_en, hoy, zona)}`
                      : `${a.estado} · detectada ${cuando(a.detectada_en, hoy, zona)}`}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="evd-empty-inline">
              <EmptyState
                isCompact
                title="Sin alertas para este evento"
                description="No se han detectado alertas asociadas a este evento."
              />
            </div>
          )}
        </section>
      </div>

      {/* Hashtags + Publicaciones destacadas */}
      {hashtags.length || publicaciones.length ? (
        <div className="evd-grid-2 evd-border-top">
          <section className="evd-col-main">
            <div className="evd-sec-head">
              <div className="evd-sec-title">
                <h2>Hashtags</h2>
                <span className="evd-count">{hashtags.length}</span>
              </div>
            </div>

            {hashtags.length ? (
              <>
                <div className="evd-rows">
                  {hashtags.map((h) => (
                    <div className="evd-bar-row" key={h.hashtag}>
                      <span className="evd-bar-label">{h.hashtag}</span>
                      <div className="evd-bar-track">
                        <span
                          className="evd-bar-fill"
                          style={{
                            width: ancho(h.menciones ?? 0, maxHash),
                            background: COLOR_LADO[(h.lado ?? 'neutral').toLowerCase()] ?? COLOR_LADO.neutral,
                          }}
                        />
                      </div>
                      <span className="evd-num-sm">{num(h.menciones)}</span>
                    </div>
                  ))}
                </div>
                {hashtags.some((h) => h.nota) ? (
                  <div className="evd-notes-strip">
                    {hashtags.filter((h) => h.nota).map((h) => (
                      <p className="evd-item-meta" key={h.hashtag}>
                        <strong>{h.hashtag}:</strong>{' '}
                        {String(h.nota).replace(/^\p{Lu}(?!\p{Lu})/u, (c) => c.toLowerCase()).replace(/\.\s*$/, '')}.
                      </p>
                    ))}
                  </div>
                ) : null}
                <div className="evd-legend">
                  <span className="evd-legend-item">
                    <span className="evd-legend-dot" style={{ background: COLOR_LADO.propio }} />
                    Propio
                  </span>
                  <span className="evd-legend-item">
                    <span className="evd-legend-dot" style={{ background: COLOR_LADO.rival }} />
                    Rival
                  </span>
                  <span className="evd-legend-item">
                    <span className="evd-legend-dot" style={{ background: COLOR_LADO.neutral }} />
                    Neutral
                  </span>
                </div>
              </>
            ) : (
              <div className="evd-empty-inline">
                <EmptyState
                  isCompact
                  title="Sin hashtags medidos"
                  description="Los hashtags aparecen cuando se procesa la ventana de medición."
                />
              </div>
            )}
          </section>

          <section className="evd-col-side">
            <div className="evd-sec-head">
              <div className="evd-sec-title">
                <h2>Publicaciones destacadas</h2>
                <span className="evd-count">{publicaciones.length}</span>
              </div>
            </div>

            {publicaciones.length ? (
              <div className="evd-rows">
                {publicaciones.map((p, i) => (
                  <div className="evd-item-row" key={i}>
                    <div className="evd-item-main">
                      <span className="evd-item-title">{p.titulo}</span>
                      <span className="evd-item-meta">
                        {[p.canal, p.origen ? (p.origen === 'Propia' ? 'publicación propia' : p.origen.toLowerCase()) : null]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                    {p.valor != null ? (
                      <span className="evd-num-sm">
                        {compacto(p.valor)}
                        {p.metrica ? ` ${p.metrica}` : ''}
                      </span>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <div className="evd-empty-inline">
                <EmptyState
                  isCompact
                  title="Sin publicaciones destacadas"
                  description="Las publicaciones con mayor alcance se listan aquí tras el corte."
                />
              </div>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
