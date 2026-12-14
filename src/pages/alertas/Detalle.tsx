// Panel de detalle de una alerta: barra de acciones fija, explicación, gráfica, evidencia, pasos, notas y actividad.
// Cada cambio de estado pasa por la función cambiar_alerta (850_funciones.sql): cambia `alertas` y deja la fila de
// `alerta_actividad` (y la nota interna, si la hay) en una sola transacción, firmada por la persona de la sesión.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TextArea } from '@astryxdesign/core/TextArea';
import { avisar, db } from '../../lib/db';
import { useTabla } from '../../lib/hooks';
import { autorDe, compacto, fecha, num, pct } from '../../lib/formato';
import type { Alerta, AlertaActividad, Campana, EstadoAlerta, Evento, FiguraCampana, Narrativa, NotaInterna, Persona, ReglaAlerta, Tema } from '../../lib/tipos';
import { useAcciones } from '../../shell/Acciones';
import { Grafica } from './Grafica';
import {
  MOTIVOS_DESCARTE, PREFIJO_PASO, ahoraEn, alas7, diasAlLunes, masHoras, momento, textoActividad, vencida,
} from './comun';

export interface Contexto {
  figuras: Map<string, FiguraCampana>;
  narrativas: Map<string, Narrativa>;
  temas: Map<string, Tema>;
  eventos: Map<string, Evento>;
  reglas: Map<string, ReglaAlerta>;
  personas: Map<string, Persona>;
}

const DIR: Record<string, string> = { Favorable: 'a favor', Desfavorable: 'en contra', Posicionamiento: 'posicionamiento', 'Sin dirección': 'sin dirección' };
const SEV_DOT: Record<string, 'error' | 'warning' | 'neutral'> = { Alta: 'error', Media: 'warning', Baja: 'neutral' };
const SENT_DOT: Record<string, 'success' | 'neutral' | 'error'> = { Favorable: 'success', Neutral: 'neutral', Desfavorable: 'error' };

/** Contexto derivado de las filas ligadas (narrativa, evento, tema) más el texto guardado en detalle.contexto. */
function contextoDe(a: Alerta, cx: Contexto): string {
  const partes: string[] = [];
  const n = a.narrativa_id ? cx.narrativas.get(a.narrativa_id) : undefined;
  const e = a.evento_id ? cx.eventos.get(a.evento_id) : undefined;
  const t = a.tema_id ? cx.temas.get(a.tema_id) : undefined;
  if (t) partes.push(`Tema "${t.nombre}"${t.porcentaje != null ? ` (${pct(t.porcentaje, 0)} de la conversación)` : ''}`);
  if (n) partes.push(`narrativa "${n.nombre}" (${[DIR[n.direccion], `${num(n.menciones)} menciones`, n.tendencia?.toLowerCase()].filter(Boolean).join(', ')})`);
  if (e) partes.push(`evento "${e.nombre}"${e.fecha_inicio ? `, ${fecha(e.fecha_inicio)}` : ''}, ${e.estado.toLowerCase()}${e.nota_estado ? ` (${e.nota_estado.toLowerCase()})` : ''}`);
  const base = partes.length ? partes.join(' · ').replace(/^./, (c) => c.toUpperCase()) + '.' : '';
  const texto: string | null = a.detalle?.contexto?.texto ?? null;
  return [base, texto].filter(Boolean).join(' ');
}

/** Filtro de Menciones (?narrativa=, ?tema=, ?evento=, ?figura=) con lo más específico que la alerta tenga. */
function filtroMenciones(a: Alerta): string {
  const [k, v] = a.narrativa_id ? ['narrativa', a.narrativa_id] : a.evento_id ? ['evento', a.evento_id] : a.tema_id ? ['tema', a.tema_id] : a.figura_id ? ['figura', a.figura_id] : [null, null];
  return k && v ? `?${k}=${encodeURIComponent(v)}` : '';
}

function enlaceDe(a: Alerta, base: string): { texto: string; a: string } | null {
  const pref: string | undefined = a.detalle?.contexto?.enlace;
  const orden = pref === 'temas' ? ['temas', 'evento', 'figura'] : pref === 'figura' ? ['figura', 'evento', 'temas'] : ['evento', 'figura', 'temas'];
  for (const k of orden) {
    if (k === 'evento' && a.evento_id) return { texto: 'Ver evento →', a: `${base}/eventos/${a.evento_id}` };
    if (k === 'figura' && a.figura_id) return { texto: 'Ver figura →', a: `${base}/figuras/${a.figura_id}` };
    if (k === 'temas' && (a.tema_id || a.narrativa_id)) return { texto: 'Ver temas →', a: `${base}/temas` };
  }
  return null;
}

type Menu = null | 'posponer' | 'descartar' | 'resolver' | 'asignar';

export function Detalle({ alerta: a, campana, cx, responsables, yo, puedeEditar, esCliente, alCambiar }: {
  alerta: Alerta; campana: Campana; cx: Contexto; responsables: Persona[]; yo: Persona | null;
  puedeEditar: boolean; esCliente: boolean; alCambiar: (id: string) => void;
}) {
  const { aviso } = useAcciones();
  const base = `/c/${campana.id}`;
  const [menu, setMenu] = useState<Menu>(null);
  const [motivo, setMotivo] = useState('');
  const [nota, setNota] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [nuevas, setNuevas] = useState<string[]>([]);

  const actividad = useTabla<AlertaActividad>('alerta_actividad', { eq: { alerta_id: a.id }, orden: [['creada_en', 'desc'], ['id', 'desc']] });
  const notas = useTabla<NotaInterna>('notas_internas', { eq: { campana_id: campana.id, entidad: 'alerta', entidad_id: a.id }, orden: 'creada_en' }, !esCliente);

  const fig = a.figura_id ? cx.figuras.get(a.figura_id) : undefined;
  const regla = a.regla_id ? cx.reglas.get(a.regla_id) : undefined;
  const resp = a.responsable_id ? cx.personas.get(a.responsable_id) : undefined;
  const respTxt = a.responsable_id ? (resp?.nombre ?? 'equipo de la campaña') : 'sin asignar';
  const g = a.detalle?.grafica;
  const evidencia: Array<Record<string, unknown>> = Array.isArray(a.detalle?.evidencia) ? a.detalle.evidencia : [];
  const pasos: string[] = Array.isArray(a.detalle?.pasos) ? a.detalle.pasos : [];
  const hechos = new Set(actividad.datos.filter((l) => l.texto.startsWith(PREFIJO_PASO)).map((l) => l.texto.slice(PREFIJO_PASO.length)));
  const ctx = contextoDe(a, cx);
  const enlace = enlaceDe(a, base);
  const esVencida = vencida(a, campana);

  /** Cambia la alerta y deja constancia en la actividad. */
  async function registrar(cambios: Partial<Alerta>, texto: string, ok: string) {
    if (ocupado) return;
    setOcupado(true);
    try {
      const id = await db.rpc<string>('cambiar_alerta', { p_alerta: a.id, p_cambios: cambios, p_texto: texto, p_en: ahoraEn(campana) });
      avisar('alertas', 'alerta_actividad');
      setNuevas((l) => [...l, id]);
      setMenu(null); setMotivo('');
      alCambiar(a.id);
      aviso(ok);
    } catch (e) {
      aviso(e instanceof Error ? e.message : String(e));
    } finally { setOcupado(false); }
  }

  const tomar = (verbo: string) => registrar(
    { estado: 'En revisión', responsable_id: yo?.id ?? a.responsable_id, pospuesta_hasta: null, resuelta_en: null, motivo_cierre: null },
    `${verbo} la alerta · En revisión`, 'Alerta en revisión',
  );
  const cerrar = (estado: EstadoAlerta, m: string, texto: string, ok: string) => registrar(
    { estado, motivo_cierre: m, resuelta_en: ahoraEn(campana), pospuesta_hasta: null, responsable_id: a.responsable_id ?? yo?.id ?? null }, texto, ok,
  );
  const posponer = (hasta: string) => registrar(
    { estado: 'Pospuesta', pospuesta_hasta: hasta, responsable_id: a.responsable_id ?? yo?.id ?? null },
    `pospuso la alerta hasta ${momento(hasta, campana)}`, `Alerta pospuesta hasta ${momento(hasta, campana)}`,
  );
  const asignar = (p: Persona | null) => registrar(
    { responsable_id: p?.id ?? null }, p ? `asignó la alerta a ${p.nombre}` : 'quitó el responsable de la alerta', p ? `Asignada a ${p.nombre}` : 'Alerta sin responsable',
  );

  async function guardarNota() {
    const t = nota.trim();
    if (!t || ocupado) return;
    setOcupado(true);
    try {
      const id = await db.rpc<string>('cambiar_alerta', { p_alerta: a.id, p_cambios: {}, p_texto: 'agregó una nota interna', p_nota: t, p_en: ahoraEn(campana) });
      avisar('alerta_actividad', 'notas_internas');
      setNuevas((l) => [...l, id]);
      setNota('');
      aviso('Nota guardada');
    } catch (e) { aviso(e instanceof Error ? e.message : String(e)); } finally { setOcupado(false); }
  }

  // Nota de estado: se deriva de las columnas guardadas.
  let notaEstado = '';
  if (a.estado === 'Pospuesta') {
    notaEstado = a.pospuesta_hasta
      ? (esVencida ? `El plazo venció ${momento(a.pospuesta_hasta, campana)}. Retómala o vuelve a posponerla.` : `Pospuesta hasta ${momento(a.pospuesta_hasta, campana)}.`)
      : 'Pospuesta sin fecha.';
    if (a.detalle?.nota_estado) notaEstado += ' ' + a.detalle.nota_estado;
  } else if (a.estado === 'Resuelta') {
    notaEstado = `Resuelta${resp ? ` por ${resp.nombre}` : ''}${a.resuelta_en ? `, ${momento(a.resuelta_en, campana)}` : ''}.${a.motivo_cierre ? ' ' + a.motivo_cierre : ''}`;
  } else if (a.estado === 'Descartada') {
    notaEstado = `Descartada${resp ? ` por ${resp.nombre}` : ''}.${a.motivo_cierre ? ` Motivo: ${a.motivo_cierre.replace(/\.$/, '').toLowerCase()}.` : ''}`;
  }

  const ahora = ahoraEn(campana);
  const opcionesPosponer: Array<[string, string]> = [
    ['2 horas', masHoras(ahora, 2)],
    ['Hasta mañana 7:00', alas7(campana, 1)],
    ['Hasta el lunes 7:00', alas7(campana, diasAlLunes(campana))],
  ];

  const abierta = a.estado === 'Nueva' || a.estado === 'En revisión' || a.estado === 'Pospuesta';

  return (
    <aside className="det" aria-label="Detalle de la alerta">
      {/* Sticky top action bar */}
      <div className="det-bar">
        <div className="det-bar-left">
          <StatusDot variant={SEV_DOT[a.severidad] ?? 'neutral'} label={`Severidad ${a.severidad.toLowerCase()}`} />
          <span className="det-status-txt">{a.estado}</span>
          {a.severidad === 'Alta' ? <Badge variant="error" label="Alta" /> : null}
          {esVencida ? <Badge variant="error" label="Vencida" /> : null}
        </div>

        <div className="det-bar-acts">
          {puedeEditar ? (
            abierta ? (
              <>
                {a.estado !== 'En revisión' ? (
                  <span className="wana-primary-btn">
                    <Button
                      variant="primary"
                      size="sm"
                      label="En revisión"
                      isLoading={ocupado}
                      onClick={() => void tomar(a.estado === 'Pospuesta' ? 'retomó' : 'tomó')}
                    />
                  </span>
                ) : null}
                {a.estado === 'En revisión' ? (
                  <span className="wana-primary-btn">
                    <Button
                      variant="primary"
                      size="sm"
                      label="Resolver"
                      isDisabled={ocupado}
                      onClick={() => setMenu(menu === 'resolver' ? null : 'resolver')}
                    />
                  </span>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    label="Resolver"
                    isDisabled={ocupado}
                    onClick={() => setMenu(menu === 'resolver' ? null : 'resolver')}
                  />
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  label="Posponer"
                  isDisabled={ocupado}
                  onClick={() => setMenu(menu === 'posponer' ? null : 'posponer')}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  label="Descartar"
                  isDisabled={ocupado}
                  onClick={() => setMenu(menu === 'descartar' ? null : 'descartar')}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  label="Asignar"
                  isDisabled={ocupado}
                  onClick={() => setMenu(menu === 'asignar' ? null : 'asignar')}
                />
              </>
            ) : (
              <span className="wana-primary-btn">
                <Button variant="primary" size="sm" label="Reabrir" isLoading={ocupado} onClick={() => void tomar('reabrió')} />
              </span>
            )
          ) : null}
        </div>
      </div>

      {/* Inline action drawers directly under sticky bar */}
      {menu === 'posponer' ? (
        <div className="det-drawer">
          <span className="kl">Posponer hasta</span>
          <div className="det-drawer-acts">
            {opcionesPosponer.map(([t, hasta]) => (
              <Button key={t} variant="secondary" size="sm" label={t} isDisabled={ocupado} onClick={() => void posponer(hasta)} />
            ))}
            <Button variant="ghost" size="sm" label="Cancelar" onClick={() => setMenu(null)} />
          </div>
          <span className="mu">Al llegar la hora, la alerta aparece como vencida en Pospuestas para retomarla.</span>
        </div>
      ) : null}

      {menu === 'descartar' ? (
        <div className="det-drawer">
          <span className="kl">Motivo para descartar</span>
          <div className="det-drawer-acts">
            {MOTIVOS_DESCARTE.map((m) => (
              <Button
                key={m}
                variant="secondary"
                size="sm"
                label={m}
                isDisabled={ocupado}
                onClick={() => void cerrar('Descartada', m, `descartó la alerta · ${m}`, 'Alerta descartada')}
              />
            ))}
            <Button variant="ghost" size="sm" label="Cancelar" onClick={() => setMenu(null)} />
          </div>
        </div>
      ) : null}

      {menu === 'resolver' ? (
        <div className="det-drawer">
          <TextArea
            label="Cómo se resolvió"
            placeholder="Qué se hizo o por qué ya no requiere atención"
            value={motivo}
            onChange={(val) => setMotivo(val)}
          />
          <div className="det-drawer-acts">
            <span className="wana-primary-btn">
              <Button
                variant="primary"
                size="sm"
                label="Resolver alerta"
                isLoading={ocupado}
                isDisabled={!motivo.trim()}
                onClick={() => void cerrar('Resuelta', motivo.trim(), 'resolvió la alerta', 'Alerta resuelta')}
              />
            </span>
            <Button variant="ghost" size="sm" label="Cancelar" onClick={() => setMenu(null)} />
            <span className="mu">El motivo queda en la alerta y en su actividad.</span>
          </div>
        </div>
      ) : null}

      {menu === 'asignar' ? (
        <div className="det-drawer">
          <span className="kl">Asignar a</span>
          <div className="det-drawer-acts">
            {responsables.filter((p) => p.id !== a.responsable_id).map((p) => (
              <Button
                key={p.id}
                variant="secondary"
                size="sm"
                label={`${p.nombre}${p.id === yo?.id ? ' (tú)' : ''}`}
                isDisabled={ocupado}
                onClick={() => void asignar(p)}
              />
            ))}
            {a.responsable_id ? (
              <Button variant="ghost" size="sm" label="Quitar responsable" isDisabled={ocupado} onClick={() => void asignar(null)} />
            ) : null}
            <Button variant="ghost" size="sm" label="Cancelar" onClick={() => setMenu(null)} />
          </div>
        </div>
      ) : null}

      {/* Main detail body */}
      <div className="det-body">
        <div className="det-head">
          <div className="det-meta">
            {a.tipo ? <span>{a.tipo}</span> : null}
            {a.tipo ? <span>·</span> : null}
            <span>Disparada {momento(a.detectada_en, campana)}</span>
            <span>·</span>
            <span>Responsable: {respTxt}</span>
          </div>
          <h2 className="det-title">{a.texto}</h2>
          <div className="det-links">
            <Link className="det-next" to={`${base}/menciones${filtroMenciones(a)}`}>Ver menciones →</Link>
            {fig ? (
              <Link className="det-next" to={`${base}/figuras/${fig.figura_id}`}>Ver figura ({fig.nombre}) →</Link>
            ) : enlace ? (
              <Link className="det-next" to={enlace.a}>{enlace.texto}</Link>
            ) : null}
          </div>
          {notaEstado ? <p className="det-notice">{notaEstado}</p> : null}
          {!puedeEditar ? <p className="mu">Tu rol en esta campaña es de consulta: puedes ver la alerta, pero no cambiarla.</p> : null}
        </div>

        <Divider variant="subtle" />

        {/* Por qué se disparó */}
        <section className="det-sec">
          <div className="det-sec-head">
            <h3 className="det-sec-title">Por qué se disparó</h3>
            <span className="mu">{a.disparos > 1 ? `${a.disparos} disparos agrupados` : '1 disparo'}</span>
          </div>
          {a.explicacion ? <p className="det-explain">{a.explicacion}</p> : null}

          <div className="det-metrics">
            <div className="det-metric">
              <span className="det-metric-k">Regla</span>
              <span className="det-metric-v" title={regla?.nombre ?? undefined}>{regla?.nombre ?? 'Sin regla'}</span>
            </div>
            <div className="det-metric">
              <span className="det-metric-k">Valor</span>
              <span className="det-metric-v">{a.valor ?? 'Sin datos'}</span>
            </div>
            <div className="det-metric">
              <span className="det-metric-k">Umbral</span>
              <span className="det-metric-v">{a.umbral ?? 'Sin datos'}</span>
            </div>
            <div className="det-metric">
              <span className="det-metric-k">Ventana</span>
              <span className="det-metric-v">{a.ventana ?? 'Sin datos'}</span>
            </div>
          </div>

          {g ? (
            <div className="det-chart">
              <Grafica g={g} disparo={momento(a.detectada_en, campana)} campana={campana} />
            </div>
          ) : (
            <p className="mu">Esta alerta no trae la serie que la disparó.</p>
          )}
        </section>

        <Divider variant="subtle" />

        {/* Evidencia */}
        <section className="det-sec">
          <div className="det-sec-head">
            <h3 className="det-sec-title">Evidencia</h3>
            <Link className="det-next" to={`${base}/menciones${filtroMenciones(a)}`}>Ver menciones →</Link>
          </div>
          {evidencia.length ? (
            <div className="det-ev-list">
              {evidencia.map((e, i) => {
                const s = e.sentimiento ? String(e.sentimiento) : null;
                return (
                  <div className="det-ev-row" key={i}>
                    <div className="det-ev-main">
                      <span className="det-ev-meta">
                        <b>{e.fuente ? autorDe({ fuente: String(e.fuente) }) : 'Fuente'}</b>
                        {e.canal ? ` · ${e.canal}` : ''}
                        {e.publicada_en ? ` · ${momento(String(e.publicada_en), campana)}` : ''}
                      </span>
                      <span className="det-ev-desc">{String(e.descripcion ?? '')}</span>
                    </div>
                    <div className="det-ev-side">
                      {typeof e.alcance === 'number' ? (
                        <span><b>{e.alcance >= 1_000_000 ? compacto(e.alcance) : num(e.alcance)}</b> <span className="mu">alcance</span></span>
                      ) : null}
                      {s ? (
                        <span className="det-ev-sent">
                          <StatusDot variant={SENT_DOT[s] ?? 'neutral'} label={s} />
                          <span>{s}</span>
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="mu">Sin publicaciones guardadas como evidencia.</p>
          )}
          {ctx || enlace ? (
            <p className="mu">
              <span className="b" style={{ color: 'var(--ink2)' }}>Contexto:</span> {ctx}{' '}
              {enlace ? <Link className="det-next" to={enlace.a}>{enlace.texto}</Link> : null}
            </p>
          ) : null}
          <p className="mu">Solo publicaciones públicas. Las cuentas ciudadanas se muestran sin nombre ni usuario.</p>
        </section>

        {/* Siguiente paso sugerido */}
        {pasos.length ? (
          <>
            <Divider variant="subtle" />
            <section className="det-sec">
              <div className="det-sec-head">
                <h3 className="det-sec-title">Siguiente paso sugerido</h3>
                <span className="mu">Decide el equipo</span>
              </div>
              <div className="det-drawer-acts">
                {pasos.map((p) => {
                  if (/^crear evento de crisis$/i.test(p.trim())) {
                    return puedeEditar
                      ? <Link key={p} className="det-next" to={`${base}/eventos/nuevo?tipo=Crisis`}>{p} →</Link>
                      : <Button key={p} variant="secondary" size="sm" label={p} isDisabled />;
                  }
                  const hecho = hechos.has(p);
                  return (
                    <Button
                      key={p}
                      variant={hecho ? 'ghost' : 'secondary'}
                      size="sm"
                      label={(hecho ? 'Hecho: ' : 'Marcar como hecho: ') + p.charAt(0).toLowerCase() + p.slice(1)}
                      isDisabled={!puedeEditar || hecho || ocupado}
                      onClick={() => void registrar({}, PREFIJO_PASO + p, 'Paso anotado en la actividad')}
                    />
                  );
                })}
              </div>
              <p className="mu">Nada se publica ni se envía desde aquí: marcar un paso solo deja constancia en la actividad.</p>
            </section>
          </>
        ) : null}

        {/* Notas internas (oculta al rol Cliente) */}
        {!esCliente ? (
          <>
            <Divider variant="subtle" />
            <section className="det-sec">
              <div className="det-sec-head">
                <h3 className="det-sec-title">Notas internas</h3>
                <span className="mu">Ocultas al cliente y fuera de reportes</span>
              </div>
              {notas.datos.map((n) => (
                <div className="det-note-item" key={n.id}>
                  <span className="b">{n.autor_id ? (cx.personas.get(n.autor_id)?.nombre ?? 'Equipo') : 'Equipo'}</span>{' '}
                  <span className="mu">· {momento(n.creada_en, campana)}</span>
                  <div>{n.texto}</div>
                </div>
              ))}
              {!notas.datos.length && !puedeEditar ? <p className="mu">Sin notas en esta alerta.</p> : null}
              {puedeEditar ? (
                <div className="det-note-form">
                  <TextArea
                    label="Nueva nota interna"
                    isLabelHidden
                    placeholder="Qué se revisó y qué se decidió…"
                    value={nota}
                    onChange={(val) => setNota(val)}
                  />
                  <div className="det-drawer-acts">
                    <Button
                      variant="secondary"
                      size="sm"
                      label="Guardar nota"
                      isLoading={ocupado}
                      isDisabled={!nota.trim()}
                      onClick={() => void guardarNota()}
                    />
                    <span className="mu">No viajan en avisos por WhatsApp, Telegram o Slack.</span>
                  </div>
                </div>
              ) : null}
            </section>
          </>
        ) : null}

        <Divider variant="subtle" />

        {/* Actividad */}
        <section className="det-sec">
          <div className="det-sec-head">
            <h3 className="det-sec-title">Actividad</h3>
            <span className="mu">Registro interno</span>
          </div>
          {actividad.datos.length ? (
            <div className="tlx">
              {actividad.datos.map((l) => (
                <div key={l.id} className={nuevas.includes(l.id) ? 'tle nw' : 'tle'}>
                  <span className="sm">{textoActividad(l, cx.personas)}</span>
                  <span className="mu">{momento(l.creada_en, campana)}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="mu">{actividad.cargando ? 'Cargando…' : 'Sin actividad registrada.'}</p>
          )}
        </section>
      </div>
    </aside>
  );
}
