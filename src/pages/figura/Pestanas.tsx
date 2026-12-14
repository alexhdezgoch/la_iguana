// Contenido de cada pestaña de la ficha. Reciben los datos ya leídos por Figura.tsx: aquí no se consulta nada.
import { Link } from 'react-router-dom';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { autorDe, compacto, cuando, fecha, num, pct, neto } from '../../lib/formato';
import type { FiguraCampana, Mencion, MencionFigura, Narrativa, SerieDiaria, Tema, TemaFigura } from '../../lib/tipos';
import { DIRECCION, SENTIMIENTO_DOT, SerieDia, cargoDe, estadoEventoDot, fechaCorta, type EventoFigura } from './comun';
import { urlSegura } from '../../lib/url';

const COLOR_SENT = { fav: '#285A32', neu: '#C5CAC4', unf: '#B42318' };

export function Sentimiento({ f }: { f: FiguraCampana }) {
  const total = f.menciones ?? 0;
  const tiene = f.favorable != null && f.neutral != null && f.desfavorable != null;
  const partes = tiene ? [
    { k: 'Favorable', v: f.favorable!, c: COLOR_SENT.fav, cls: 'fg-sent-val tf' },
    { k: 'Neutral', v: f.neutral!, c: COLOR_SENT.neu, cls: 'fg-sent-val' },
    { k: 'Desfavorable', v: f.desfavorable!, c: COLOR_SENT.unf, cls: 'fg-sent-val tu' },
  ] : [];
  return (
    <section className="fg-sec" aria-label="Sentimiento">
      <div className="fg-sec-head">
        <div className="fg-sec-title">
          <h2>Sentimiento</h2>
          <span className="fg-count">{num(total)} menciones</span>
        </div>
      </div>
      <div className="fg-sec-body">
        {tiene ? (
          <>
            <div className="fg-stack" role="img" aria-label={partes.map((p) => `${p.v}% ${p.k.toLowerCase()}`).join(', ')}>
              {partes.map((p) => <i key={p.k} style={{ width: `${p.v}%`, background: p.c }} />)}
            </div>
            <div className="fg-sent-grid">
              {partes.map((p) => (
                <div key={p.k} className="fg-sent-item">
                  <span className={p.cls}>{p.v}%</span>
                  <span className="fg-meta">{p.k} · {num((total * p.v) / 100)}</span>
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="fg-empty-inline">
            <EmptyState
              isCompact
              title="Sin desglose de sentimiento"
              description="Todavía no hay desglose de sentimiento para esta figura en el periodo."
            />
          </div>
        )}
        <p className="fg-note-inline">Favorable y desfavorable se miden respecto a la figura, con el mismo método para propias y rivales.</p>
      </div>
    </section>
  );
}

export function ListaNarrativas({ narrativas, max, verTodas }: { narrativas: Narrativa[]; max?: number; verTodas?: () => void }) {
  const lista = max ? narrativas.slice(0, max) : narrativas;
  return (
    <section className="fg-sec" aria-label="Narrativas">
      <div className="fg-sec-head">
        <div className="fg-sec-title">
          <h2>Narrativas</h2>
          {narrativas.length ? <span className="fg-count">{narrativas.length}</span> : null}
        </div>
        {verTodas && max && narrativas.length > max ? (
          <button type="button" className="fg-link-btn" onClick={verTodas}>
            Ver las {narrativas.length} →
          </button>
        ) : null}
      </div>
      {lista.length ? (
        <div className="fg-rows">
          {lista.map((n) => {
            const d = DIRECCION[n.direccion] ?? DIRECCION['Sin dirección'];
            return (
              <div className="fg-row-item" key={n.id}>
                <div className="fg-row-info">
                  <span className="fg-row-title">{n.nombre}</span>
                  <span className="fg-meta">{n.tendencia ?? 'Sin tendencia'}</span>
                </div>
                <div className="fg-row-right">
                  <span className="fg-num-b">{num(n.menciones)}</span>
                  <span className="fg-status-pill">
                    <StatusDot variant={d.dot} label={d.texto} />
                    {d.texto}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="fg-empty-inline">
          <EmptyState
            isCompact
            title="Sin narrativas detectadas"
            description="Todavía no hay narrativas detectadas sobre esta figura."
          />
        </div>
      )}
    </section>
  );
}

export function Cobertura({ f }: { f: FiguraCampana }) {
  const c = f.detalle?.cobertura as { favorables?: number; neutrales?: number; desfavorables?: number; por_medio?: Array<{ medio: string; notas: number }> } | undefined;
  const medios = Array.isArray(c?.por_medio) ? [...c!.por_medio].sort((a, b) => b.notas - a.notas) : [];
  const max = Math.max(1, ...medios.map((m) => m.notas));
  return (
    <section className="fg-sec" aria-label="Cobertura en medios">
      <div className="fg-sec-head">
        <div className="fg-sec-title">
          <h2>Cobertura en medios</h2>
          {f.notas_medios != null ? <span className="fg-count">{num(f.notas_medios)} notas</span> : null}
        </div>
      </div>
      <div className="fg-sec-body">
        {c && (c.favorables != null || medios.length) ? (
          <>
            {c.favorables != null ? (
              <div className="fg-status-strip">
                <span className="fg-status-pill">
                  <StatusDot variant="success" label="Favorables" />
                  <strong>{num(c.favorables)}</strong> favorables
                </span>
                <span className="fg-status-pill">
                  <StatusDot variant="neutral" label="Neutrales" />
                  <strong>{num(c.neutrales ?? 0)}</strong> neutrales
                </span>
                <span className="fg-status-pill">
                  <StatusDot variant="error" label="Desfavorables" />
                  <strong>{num(c.desfavorables ?? 0)}</strong> desfavorables
                </span>
              </div>
            ) : null}
            {medios.length ? (
              <div className="fg-bars">
                {medios.map((m) => (
                  <div className="fg-bar-row" key={m.medio}>
                    <div className="fg-medio">{m.medio}</div>
                    <div className="fg-bar-track">
                      <i className="fg-bar-fill" style={{ width: `${((m.notas / max) * 100).toFixed(1)}%`, background: '#285A32' }} />
                    </div>
                    <div className="fg-num-b fg-bar-num">{num(m.notas)}</div>
                  </div>
                ))}
              </div>
            ) : null}
          </>
        ) : (
          <div className="fg-empty-inline">
            <EmptyState
              isCompact
              title="Sin cobertura registrada"
              description="Sin notas de prensa, radio o TV contadas para esta figura en el periodo."
            />
          </div>
        )}
        <p className="fg-note-inline">Las notas se cuentan. No se les asigna valor en dinero.</p>
      </div>
    </section>
  );
}

export function ListaEventos({ eventos, nombre, base, max }: { eventos: EventoFigura[]; nombre: string; base: string; max?: number }) {
  const lista = max ? eventos.slice(0, max) : eventos;
  return (
    <section className="fg-sec" aria-label={max ? 'Eventos recientes' : 'Eventos'}>
      <div className="fg-sec-head">
        <div className="fg-sec-title">
          <h2>{max ? 'Eventos recientes' : 'Eventos'}</h2>
          {!max ? <span className="fg-count">{eventos.length}</span> : null}
        </div>
        <Link className="fg-link" to={`${base}/eventos`}>Ver eventos →</Link>
      </div>
      {lista.length ? (
        <>
          <div className="fg-rows">
            {lista.map(({ evento: e, neto: n, rol }) => (
              <div className="fg-row-item" key={e.id}>
                <div className="fg-row-info">
                  <Link className="fg-who-link" to={`${base}/eventos/${e.id}`}>{e.nombre}</Link>
                  <span className="fg-meta">
                    {[e.tipo, fechaCorta(e.fecha_inicio, e.fecha_fin), max ? e.estado : null, rol].filter(Boolean).join(' · ')}
                  </span>
                </div>
                <div className="fg-row-right">
                  {!max ? (
                    <span className="fg-status-pill">
                      <StatusDot variant={estadoEventoDot(e.estado)} label={e.estado} />
                      {e.estado}
                    </span>
                  ) : null}
                  <span className={n == null ? 'fg-meta' : n >= 0 ? 'fg-num-b tf' : 'fg-num-b tu'}>
                    {neto(n)}
                  </span>
                </div>
              </div>
            ))}
          </div>
          <div className="fg-sec-foot">
            La cifra es el sentimiento neto de {nombre} en la ventana de cada evento.
          </div>
        </>
      ) : (
        <div className="fg-empty-inline">
          <EmptyState
            isCompact
            title="Sin eventos registrados"
            description="Sin eventos registrados con esta figura hasta hoy."
          />
        </div>
      )}
    </section>
  );
}

export function Conversacion({ f, serie }: { f: FiguraCampana; serie: SerieDiaria[] }) {
  const canales = (Array.isArray(f.detalle?.canales) ? f.detalle.canales : []) as Array<{ canal: string; menciones: number }>;
  const totalCanal = canales.reduce((s, c) => s + (c.menciones ?? 0), 0);
  const maxCanal = Math.max(1, ...canales.map((c) => c.menciones ?? 0));
  return (
    <div className="fg-stack-col">
      <section className="fg-sec" aria-label="Menciones por día">
        <div className="fg-sec-head">
          <div className="fg-sec-title">
            <h2>Menciones por día</h2>
            {serie.length ? <span className="fg-count">{num(serie.reduce((s, p) => s + p.menciones, 0))} en {serie.length} días</span> : null}
          </div>
        </div>
        <div className="fg-sec-body">
          {serie.length > 1 ? (
            <SerieDia puntos={serie.map((s) => ({ fecha: s.fecha, menciones: s.menciones }))} />
          ) : (
            <div className="fg-empty-inline">
              <EmptyState
                isCompact
                title="Sin serie diaria"
                description={`El total de ${num(f.menciones)} menciones viene del corte de 30 días.`}
              />
            </div>
          )}
        </div>
      </section>
      <div className="fg-grid-2">
        <section className="fg-sec" aria-label="Por canal">
          <div className="fg-sec-head">
            <div className="fg-sec-title">
              <h2>Por canal</h2>
              {totalCanal ? <span className="fg-count">{num(totalCanal)} menciones</span> : null}
            </div>
          </div>
          <div className="fg-sec-body">
            {canales.length ? (
              <div className="fg-bars">
                {canales.map((c) => (
                  <div className="fg-bar-row" key={c.canal}>
                    <div className="fg-medio">{c.canal}</div>
                    <div className="fg-bar-track">
                      <i className="fg-bar-fill" style={{ width: `${(((c.menciones ?? 0) / maxCanal) * 100).toFixed(1)}%`, background: '#285A32' }} />
                    </div>
                    <div className="fg-canal-val">
                      <strong>{pct(totalCanal ? ((c.menciones ?? 0) / totalCanal) * 100 : null, 0)}</strong> · {num(c.menciones)}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="fg-empty-inline">
                <EmptyState
                  isCompact
                  title="Sin desglose por canal"
                  description="Sin desglose por canal para esta figura en el periodo."
                />
              </div>
            )}
          </div>
        </section>
        <Sentimiento f={f} />
      </div>
    </div>
  );
}

export function TemasNarrativas({ temaFiguras, temas, narrativas, base }: { temaFiguras: TemaFigura[]; temas: Tema[]; narrativas: Narrativa[]; base: string }) {
  const filas = temaFiguras
    .map((tf) => ({ tf, tema: temas.find((t) => t.id === tf.tema_id) }))
    .sort((a, b) => (a.tema?.orden ?? 999) - (b.tema?.orden ?? 999));
  const conNeto = filas.some((x) => x.tf.neto != null);
  const max = Math.max(1, ...filas.map((x) => x.tf.porcentaje_propias ?? 0));
  return (
    <div className="fg-stack-col">
      <section className="fg-sec" aria-label="Temas de la figura">
        <div className="fg-sec-head">
          <div className="fg-sec-title">
            <h2>Temas de la figura</h2>
            {filas.length ? <span className="fg-count">{filas.length}</span> : null}
          </div>
          <Link className="fg-link" to={`${base}/temas`}>Ver temas y narrativas →</Link>
        </div>
        {filas.length ? (
          <>
            <div className="fg-table-wrap">
              <table className="fg-table">
                <thead>
                  <tr>
                    <th scope="col">Tema</th>
                    <th scope="col" style={{ width: '34%' }}>De sus publicaciones</th>
                    <th scope="col" className="r">Del tema</th>
                    <th scope="col" className="r">Menciones</th>
                    {conNeto ? <th scope="col" className="r">Neto</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {filas.map(({ tf, tema }) => (
                    <tr key={tf.id}>
                      <td className="fg-who-name">{tema?.nombre ?? 'Tema'}</td>
                      <td>
                        <div className="fg-part">
                          <span className="fg-part-val">{pct(tf.porcentaje_propias, 0)}</span>
                          <div className="fg-bar-track" aria-hidden="true">
                            <i className="fg-bar-fill" style={{ width: `${(((tf.porcentaje_propias ?? 0) / max) * 100).toFixed(1)}%`, background: '#285A32' }} />
                          </div>
                        </div>
                      </td>
                      <td className="r fg-num">{pct(tf.porcentaje, 0)}</td>
                      <td className="r fg-num">{num(tf.menciones)}</td>
                      {conNeto ? (
                        <td className="r">
                          <span className={tf.neto == null ? 'fg-meta' : tf.neto >= 0 ? 'fg-num-b tf' : 'fg-num-b tu'}>
                            {neto(tf.neto)}
                          </span>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="fg-sec-foot">
              “De sus publicaciones”: qué parte de lo que publica la figura toca cada tema. “Del tema”: qué parte de la conversación del tema la menciona.
            </div>
          </>
        ) : (
          <div className="fg-empty-inline">
            <EmptyState
              isCompact
              title="Sin temas clasificados"
              description="Los temas aparecen cuando hay menciones de esta figura clasificadas por tema."
            />
          </div>
        )}
      </section>
      <ListaNarrativas narrativas={narrativas} />
    </div>
  );
}

export function Publicaciones({ menciones, enlaces, figuraId, hoy, zona, base }: { menciones: Mencion[]; enlaces: MencionFigura[]; figuraId: string; hoy: string; zona: string; base: string }) {
  return (
    <section className="fg-sec" aria-label="Menciones recientes">
      <div className="fg-sec-head">
        <div className="fg-sec-title">
          <h2>Menciones recientes</h2>
          {menciones.length ? <span className="fg-count">{menciones.length}</span> : null}
        </div>
        <Link className="fg-link" to={`${base}/menciones?figura=${encodeURIComponent(figuraId)}`}>
          Ver todas en Menciones →
        </Link>
      </div>
      {menciones.length ? (
        <div className="fg-rows">
          {menciones.map((m) => {
            const e = enlaces.find((x) => x.mencion_id === m.id && x.figura_id === figuraId);
            const s = e?.sentimiento_manual ?? e?.sentimiento ?? (m.figura_id === figuraId ? m.sentimiento_manual ?? m.sentimiento : null);
            return (
              <div className="fg-row-item fg-mencion" key={m.id}>
                <div className="fg-row-info">
                  <span className="fg-meta">{[m.canal, autorDe(m), cuando(m.publicada_en, hoy, zona)].filter(Boolean).join(' · ')}</span>
                  {urlSegura(m.url) ? (
                    <a className="fg-who-link" href={urlSegura(m.url)!} target="_blank" rel="noopener noreferrer">
                      {m.titulo ?? m.resumen ?? 'Publicación'}
                    </a>
                  ) : (
                    <span className="fg-row-title">{m.titulo ?? m.resumen ?? 'Publicación'}</span>
                  )}
                  {m.titulo && m.resumen ? <span className="fg-gris">{m.resumen}</span> : null}
                </div>
                <div className="fg-lado">
                  <span className="fg-status-pill">
                    <StatusDot variant={s ? SENTIMIENTO_DOT[s] : 'neutral'} label={s ?? 'Sin clasificar'} />
                    {s ?? 'Sin clasificar'}
                  </span>
                  {m.alcance != null ? <span className="fg-meta">{compacto(m.alcance)} de alcance</span> : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="fg-empty-inline">
          <EmptyState
            isCompact
            title="Sin menciones registradas"
            description="Todavía no hay menciones registradas de esta figura."
          />
        </div>
      )}
    </section>
  );
}

export function Audiencia({ f, hoy }: { f: FiguraCampana; hoy: string }) {
  const cuentas = Array.isArray(f.cuentas) ? f.cuentas : [];
  const datos: Array<[string, string | null]> = [
    ['Cargo', cargoDe(f)],
    ['Partido', f.partido],
    ['Coalición', f.coalicion],
    ['Territorio', f.territorio],
    ['Tipo', f.tipo],
    ['Alcance estimado', f.alcance != null ? compacto(f.alcance) : null],
    ['Tasa de interacción', f.interaccion != null ? pct(f.interaccion) : null],
  ];
  const conDato = datos.filter(([, v]) => v);
  return (
    <div className="fg-grid-2">
      <section className="fg-sec" aria-label="Cuentas monitoreadas">
        <div className="fg-sec-head">
          <div className="fg-sec-title">
            <h2>Cuentas monitoreadas</h2>
            {cuentas.length ? <span className="fg-count">{cuentas.length}</span> : null}
          </div>
          {f.seguidores != null ? (
            <span className="fg-meta">{compacto(f.seguidores)} seguidores · {fecha(hoy, 'corto')}</span>
          ) : null}
        </div>
        {cuentas.length ? (
          <div className="fg-rows">
            {cuentas.map((c) => (
              <div className="fg-row-item" key={`${c.red}-${c.usuario}`}>
                <div className="fg-row-info">
                  <span className="fg-row-title">{c.usuario}</span>
                  <span className="fg-meta">{c.red}{c.verificada ? ' · verificada' : ''}</span>
                </div>
                <span className="fg-num-b">
                  {c.seguidores == null ? <span className="fg-meta">Sin datos</span> : compacto(c.seguidores)}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="fg-empty-inline">
            <EmptyState
              isCompact
              title="Sin cuentas registradas"
              description="Esta figura no tiene cuentas registradas. Sin cuentas no hay publicaciones propias que medir."
            />
          </div>
        )}
      </section>
      <section className="fg-sec fg-sec-paper" aria-label="Perfil">
        <div className="fg-sec-head">
          <div className="fg-sec-title">
            <h2>Perfil</h2>
          </div>
        </div>
        <div className="fg-sec-body">
          {conDato.length ? (
            <div className="fg-dl">
              {conDato.map(([k, v]) => (
                <div key={k}>
                  <span className="fg-meta">{k}</span>
                  <span className="fg-who-name">{v}</span>
                </div>
              ))}
            </div>
          ) : null}
          {f.trayectoria ? <p className="fg-txt">{f.trayectoria}</p> : null}
          {!conDato.length && !f.trayectoria ? (
            <div className="fg-empty-inline">
              <EmptyState
                isCompact
                title="Sin datos de perfil"
                description="Sin datos de perfil registrados para esta figura."
              />
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
