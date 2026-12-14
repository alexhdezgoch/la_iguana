// Panel lateral con el detalle de una narrativa. Se monta en .app (fuera de <main>), con raíz .pg-temas-panel.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TextArea } from '@astryxdesign/core/TextArea';
import { db } from '../../lib/db';
import { useTabla } from '../../lib/hooks';
import { autorDe, compacto, cuando, fecha, neto, num, pct } from '../../lib/formato';
import type { FiguraCampana, Narrativa, NotaInterna, PersonaVisible, Tema } from '../../lib/tipos';
import { useAcciones } from '../../shell/Acciones';
import { useSesion } from '../../shell/Sesion';
import { DIR, figuraDeNarrativa, pctDeFigura, signoPct, type Canal } from './calculos';
import { NADA, banda, ceros, linea, maximo, sumar, type Marca } from './graficos';

const G4 = ['#285A32', '#6F9A77', '#B4CDB8', '#DDE4DC'];

interface Impulsor { figura_id?: string; medio?: string; porcentaje: number }
interface Publicacion { canal?: string; fuente?: string; descripcion?: string; alcance?: number | null }
interface Relacionada { narrativa_id: string; tipo?: string }

export interface PropsDetalle {
  n: Narrativa;
  base: string;
  campanaId: string;
  hoy: string;
  zona: string;
  dias: string[];
  serie: number[] | undefined;
  marcas: Marca[];
  figs: Map<string, FiguraCampana>;
  temas: Map<string, Tema>;
  narrativas: Map<string, Narrativa>;
  conteos: Map<string, number | null>;
  puedeEditar: boolean;
  esCliente: boolean;
  abrir: (id: string) => void;
  cerrar: () => void;
}

export function Detalle(p: PropsDetalle) {
  const { n, figs } = p;
  const { aviso } = useAcciones();
  const { persona } = useSesion();
  const [modo, setModo] = useState<'t' | 'c'>('t');
  const [como, setComo] = useState(false);
  const [nota, setNota] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const ref = useRef<HTMLElement>(null);

  useEffect(() => { setComo(false); setNota(''); if (ref.current) ref.current.scrollTop = 0; }, [n.id]);
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape') p.cerrar(); };
    document.addEventListener('keydown', tecla);
    return () => document.removeEventListener('keydown', tecla);
  }, [p]);
  // Al abrir, el foco entra al panel; al cerrar vuelve al control que lo abrió.
  useEffect(() => {
    const previo = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => {
      if (previo && previo !== document.body && previo.isConnected && !ref.current?.contains(previo)) {
        try { previo.focus({ preventScroll: true }); } catch { /* nada */ }
      }
    };
  }, []);

  const notas = useTabla<NotaInterna>('notas_internas', { eq: { campana_id: p.campanaId, entidad: 'narrativa', entidad_id: n.id }, orden: [['creada_en', 'desc']] }, !p.esCliente);
  const autores = [...new Set(notas.datos.map((x) => x.autor_id).filter(Boolean) as string[])];
  const personas = useTabla<PersonaVisible>('v_personas_campana', { eq: { id: autores } }, autores.length > 0);
  const nombrePersona = (id: string | null) => personas.datos.find((x) => x.id === id)?.nombre_corto ?? 'Equipo';

  const fig = figuraDeNarrativa(n, figs);
  const tema = n.tema_id ? p.temas.get(n.tema_id) : undefined;
  const dir = DIR[n.direccion] ?? DIR['Sin dirección'];
  const d = n.detalle ?? {};
  const canales = ((d.canales ?? []) as Canal[]).slice().sort((a, b) => b.porcentaje - a.porcentaje);
  const impulsores = (d.impulsores ?? []) as Impulsor[];
  const publicaciones = (d.publicaciones ?? []) as Publicacion[];
  const terminos = (d.terminos ?? []) as string[];
  const relacionadas = ((d.relacionadas ?? []) as Relacionada[]).filter((r) => p.narrativas.has(r.narrativa_id));
  const coord = d.coordinacion as { nivel?: string; senales?: string[] } | undefined;
  const pf = pctDeFigura(n, figs);
  const cambio = `${signoPct(n.cambio_24h)} · ${n.cambio_7d == null ? 'nueva' : signoPct(n.cambio_7d)}`;
  const fuerte = n.direccion === 'Desfavorable' && (n.cambio_24h ?? 0) > 20;

  async function seguir() {
    setOcupado(true);
    try {
      await db.cambiar<Narrativa>('narrativas', n.id, { seguida: !n.seguida });
      aviso(n.seguida ? 'Dejaste de seguir la narrativa' : 'Narrativa en seguimiento');
    } catch (e) { aviso(e instanceof Error ? e.message : String(e)); }
    setOcupado(false);
  }
  async function aprobar() {
    setOcupado(true);
    try {
      await db.cambiar<Narrativa>('narrativas', n.id, { resumen_aprobado: true });
      aviso('Resumen aprobado');
    } catch (e) { aviso(e instanceof Error ? e.message : String(e)); }
    setOcupado(false);
  }
  async function guardarNota() {
    const texto = nota.trim();
    if (!texto) return;
    setGuardando(true);
    try {
      await db.crear<NotaInterna>('notas_internas', { campana_id: p.campanaId, entidad: 'narrativa', entidad_id: n.id, texto, autor_id: persona?.id ?? null });
      setNota('');
      aviso('Nota guardada. Solo la ve el equipo.');
    } catch (e) { aviso(e instanceof Error ? e.message : String(e)); }
    setGuardando(false);
  }

  // línea de tiempo
  const serie = p.serie;
  const mx = serie ? maximo(serie) * 1.12 : 0;
  const bandas = [NADA, NADA, NADA, NADA];
  const leyenda: Array<{ c: string; l: string }> = [];
  let lineaT = NADA;
  if (serie && serie.length > 1) {
    if (modo === 'c' && canales.length) {
      let lo = ceros(serie.length);
      const top = canales.slice(0, 3);
      const resto = 100 - top.reduce((s, c) => s + c.porcentaje, 0);
      const capas = top.map((c) => ({ l: c.canal, v: c.porcentaje }));
      if (resto > 0) capas.push({ l: 'Otros canales', v: resto });
      capas.forEach((c, j) => {
        const hi = sumar(lo, serie.map((v) => (v * c.v) / 100));
        bandas[j] = banda(lo, hi, 480, 110, 20, mx, 150);
        lo = hi;
        leyenda.push({ c: G4[j], l: `${c.l} ${c.v}%` });
      });
    } else {
      bandas[0] = banda(ceros(serie.length), serie, 480, 110, 20, mx, 150);
      lineaT = linea(serie, 480, 110, 20, mx, 150, 2);
    }
  }

  let impulsado = 0;
  const filasImpulso = impulsores.map((x) => {
    impulsado += x.porcentaje;
    const f = x.figura_id ? figs.get(x.figura_id) : undefined;
    return {
      n: f ? f.nombre : x.medio ?? 'Figura',
      t: x.figura_id ? `Figura · ${f?.relacion ?? 'fuera de la campaña'}` : 'Medio · cobertura informativa',
      v: `${x.porcentaje}%`,
      a: f ? `${p.base}/figuras/${f.figura_id}` : null,
    };
  });

  const stats: Array<[string, string]> = [
    ['Menciones', num(n.menciones)],
    ['Alcance', compacto(n.alcance)],
    ['Cuentas únicas', num(n.cuentas_unicas)],
    ['Cambio 24 h · 7 d', cambio],
    ['% de la figura', pf == null ? '—' : pct(pf)],
    ['Sentimiento neto', n.neto == null ? '—' : neto(n.neto)],
  ];

  const raiz = document.querySelector('.app') ?? document.body;
  return createPortal(
    <div className="pg-temas-panel">
      <button type="button" className="ov" aria-label="Cerrar detalle" onClick={p.cerrar} />
      <aside className="so" role="dialog" aria-label="Detalle de la narrativa" ref={ref} tabIndex={-1}>
        <header className="td-bar">
          <div className="td-bar-meta">
            <span className="t-dir">
              <StatusDot variant={dir.dot} label={dir.texto} />
              <span>{dir.texto}</span>
            </span>
            {tema ? <span className="td-sep">·</span> : null}
            {tema ? <span className="td-tema">{tema.nombre}</span> : null}
            {n.tendencia === 'Emergente' ? <Badge variant="warning" label="Emergente" /> : null}
            {fuerte ? <Badge variant="error" label={`Alza ${signoPct(n.cambio_24h)}`} /> : null}
            {n.seguida ? <Badge variant="info" label="Seguida" /> : null}
          </div>
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            label="Cerrar"
            icon={
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            }
            onClick={p.cerrar}
          />
        </header>

        <div className="td-body">
          <div className="td-head">
            <h2 className="td-title">{n.nombre}</h2>
            <div className="td-sub">
              {n.figura_id && figs.has(n.figura_id)
                ? <Link className="td-fig-link" to={`${p.base}/figuras/${n.figura_id}`}>{fig.nombre}</Link>
                : <span className="td-fig-name">{fig.nombre}</span>}
              {fig.rel ? <><span className="td-sep">·</span><span>{fig.rel}</span></> : null}
              {n.tendencia && n.tendencia !== 'Emergente' ? <><span className="td-sep">·</span><span>{n.tendencia}</span></> : null}
              {n.detectada_el ? <><span className="td-sep">·</span><span>Desde el {fecha(n.detectada_el, 'corto')}</span></> : null}
            </div>
          </div>

          <div className="td-follow">
            <div className="td-follow-copy">
              <span className="td-follow-title">Seguir con alerta</span>
              <span className="td-muted">
                {n.seguida
                  ? <>En seguimiento. Los avisos salen de las reglas de <Link className="t-link" to={`${p.base}/alertas`}>Alertas</Link>.</>
                  : 'Sin seguimiento. Actívalo para marcarla para el equipo.'}
              </span>
            </div>
            <button
              type="button"
              className="tg"
              role="switch"
              aria-checked={n.seguida}
              aria-label="Seguir con alerta"
              onClick={seguir}
              disabled={!p.puedeEditar || ocupado}
              title={p.puedeEditar ? undefined : 'Tu rol no permite cambiarlo'}
            >
              <i />
            </button>
          </div>

          <Divider variant="subtle" />

          <section className="td-sec">
            <div className="td-sec-head">
              <span className="td-label">Resumen</span>
              {n.resumen ? (
                n.resumen_aprobado ? (
                  <span className="t-dir td-muted">
                    <StatusDot variant="success" label="Aprobado por analista" />
                    <span>Aprobado por analista</span>
                  </span>
                ) : (
                  <Badge variant="warning" label="Borrador de IA" />
                )
              ) : null}
            </div>
            <p className="td-text">{n.resumen ?? n.descripcion ?? 'Todavía no hay resumen para esta narrativa.'}</p>
            {n.resumen && !n.resumen_aprobado && p.puedeEditar ? (
              <div>
                <Button variant="secondary" size="sm" label="Aprobar resumen" onClick={aprobar} isDisabled={ocupado} />
              </div>
            ) : null}
          </section>

          <Divider variant="subtle" />

          <section className="td-sec">
            <div className="td-stats">
              {stats.map(([l, v]) => (
                <div className="td-stat" key={l}>
                  <span className="td-label">{l}</span>
                  <span className="td-stat-val">{v}</span>
                </div>
              ))}
            </div>
            <span className="td-muted">Las cuentas únicas se cuentan, no se listan.</span>
          </section>

          <Divider variant="subtle" />

          <section className="td-sec">
            <div className="td-sec-head">
              <span className="td-label">Línea de tiempo · {p.dias.length} días</span>
              {serie && canales.length ? (
                <SegmentedControl
                  value={modo}
                  onChange={(val) => setModo(val as 't' | 'c')}
                  label="Vista de la línea de tiempo"
                  size="sm"
                >
                  <SegmentedControlItem value="t" label="Total" />
                  <SegmentedControlItem value="c" label="Por canal" />
                </SegmentedControl>
              ) : null}
            </div>
            {serie ? (
              <>
                <div className="cv" style={{ aspectRatio: '3.2' }} role="img" aria-label="Menciones por día de la narrativa, con marcas de eventos">
                  <i style={{ clipPath: bandas[3], background: G4[3] }} />
                  <i style={{ clipPath: bandas[2], background: G4[2] }} />
                  <i style={{ clipPath: bandas[1], background: G4[1] }} />
                  <i style={{ clipPath: bandas[0], background: modo === 'c' ? G4[0] : '#E7F0E8' }} />
                  <i style={{ clipPath: lineaT, background: '#285A32' }} />
                  <svg viewBox="0 0 480 150" aria-hidden="true">
                    {p.marcas.map((m) => <path key={'l' + m.x} d={`M${m.x.toFixed(1)} 16V130`} stroke="#636C66" strokeWidth="1" strokeDasharray="2 3" />)}
                    <path d="M0 130H480" stroke="#DDE1DC" strokeWidth="1" />
                    {p.marcas.map((m) => <text key={'t' + m.x} x={m.anclaje === 'end' ? 478 : m.x} y="10" textAnchor={m.anclaje} fontSize="11" fill="#454E48">{m.texto}</text>)}
                    <text x="0" y="145" fontSize="11" fill="#636C66">{fecha(p.dias[0], 'corto')}</text>
                    <text x="480" y="145" textAnchor="end" fontSize="11" fill="#636C66">{fecha(p.dias[p.dias.length - 1], 'corto')}</text>
                  </svg>
                </div>
                {modo === 'c' ? (
                  <div className="td-legend">
                    {leyenda.map((l) => <span className="lg" key={l.l}><span className="d" style={{ background: l.c }} />{l.l}</span>)}
                  </div>
                ) : null}
                {p.marcas.length ? <span className="td-muted">Las marcas vienen de <Link className="t-link" to={`${p.base}/eventos`}>Eventos</Link>.</span> : null}
              </>
            ) : <p className="td-muted">Sin serie diaria para esta narrativa.</p>}
          </section>

          {canales.length ? (
            <>
              <Divider variant="subtle" />
              <section className="td-sec">
                <span className="td-label">Canales</span>
                <div className="td-bars">
                  {canales.map((c) => (
                    <div className="td-bar-row" key={c.canal}>
                      <span className="td-bar-name">{c.canal}</span>
                      <div className="td-bar-track"><i style={{ width: `${((c.porcentaje / (canales[0].porcentaje || 1)) * 100).toFixed(0)}%` }} /></div>
                      <span className="td-bar-pct">{c.porcentaje}%</span>
                    </div>
                  ))}
                </div>
              </section>
            </>
          ) : null}

          {impulsores.length ? (
            <>
              <Divider variant="subtle" />
              <section className="td-sec">
                <span className="td-label">Quién la impulsa</span>
                <div className="td-list">
                  {filasImpulso.map((x) => (
                    <div className="td-row" key={x.n}>
                      <div className="td-row-main">
                        {x.a ? <Link className="td-row-title t-link" to={x.a}>{x.n}</Link> : <span className="td-row-title">{x.n}</span>}
                        <span className="td-muted">{x.t}</span>
                      </div>
                      <span className="td-row-val">{x.v}</span>
                    </div>
                  ))}
                  {impulsado < 100 ? (
                    <div className="td-row">
                      <div className="td-row-main">
                        <span className="td-row-title">Cuentas sin afiliación pública</span>
                        <span className="td-muted">Solo en conjunto, sin nombres ni usuarios</span>
                      </div>
                      <span className="td-row-val">{100 - impulsado}%</span>
                    </div>
                  ) : null}
                </div>
                <span className="td-muted">Porcentaje de las menciones de la narrativa. Solo se nombran figuras en seguimiento y medios.</span>
              </section>
            </>
          ) : null}

          {coord ? (
            <>
              <Divider variant="subtle" />
              <section className="td-sec">
                <div className="td-sec-head">
                  <span className="td-label">Señales de posible coordinación</span>
                  {coord.nivel ? <Badge variant="warning" label={`Nivel ${coord.nivel.toLowerCase()}`} /> : null}
                </div>
                {coord.senales?.length ? (
                  <div className="td-notice">
                    {coord.senales.map((s) => <span key={s}>{s}</span>)}
                  </div>
                ) : null}
                <span className="td-muted">
                  Es una señal de posible actividad coordinada, no una conclusión.{' '}
                  <button type="button" className="nb t-link" aria-expanded={como} onClick={() => setComo(!como)}>¿Cómo se calcula?</button>
                </span>
                {como ? (
                  <p className="td-muted">
                    Se comparan tres indicios: textos idénticos o casi idénticos, publicaciones concentradas en pocos minutos y proporción de cuentas creadas hace poco. El nivel es bajo, medio o alto según cuántos coinciden. El mismo método se aplica a todas las figuras.
                  </p>
                ) : null}
              </section>
            </>
          ) : null}

          <Divider variant="subtle" />

          <section className="td-sec">
            <div className="td-sec-head">
              <span className="td-label">Publicaciones destacadas</span>
              <Link className="t-link" to={`${p.base}/menciones?narrativa=${n.id}`}>Ver en Menciones →</Link>
            </div>
            {publicaciones.length ? (
              <div className="td-list">
                {publicaciones.map((x, i) => (
                  <div className="td-row" key={i}>
                    <div className="td-row-main">
                      <span className="td-row-title">{x.descripcion ?? 'Publicación'}</span>
                      <span className="td-muted">{[x.canal, autorDe(x)].filter(Boolean).join(' · ')}</span>
                    </div>
                    {x.alcance != null ? <span className="td-muted td-nowrap">Alcance {num(x.alcance)}</span> : null}
                  </div>
                ))}
              </div>
            ) : <p className="td-muted">Sin publicaciones destacadas para esta narrativa.</p>}
            <span className="td-muted">Solo figuras, medios y publicaciones públicas. Descripciones de ejemplo, sin citas.</span>
          </section>

          {terminos.length ? (
            <>
              <Divider variant="subtle" />
              <section className="td-sec">
                <span className="td-label">Términos asociados</span>
                <div className="td-terms">
                  {terminos.map((t) => <span className="td-term" key={t}>{t}</span>)}
                </div>
              </section>
            </>
          ) : null}

          {relacionadas.length ? (
            <>
              <Divider variant="subtle" />
              <section className="td-sec">
                <span className="td-label">Relacionadas y contranarrativa</span>
                <div className="td-related">
                  {relacionadas.map((r) => {
                    const o = p.narrativas.get(r.narrativa_id)!;
                    const of = figuraDeNarrativa(o, figs);
                    const ot = o.tema_id ? p.temas.get(o.tema_id)?.nombre : null;
                    const c = p.conteos.get(o.id);
                    return (
                      <button type="button" className="td-rel-btn" key={r.narrativa_id} onClick={() => p.abrir(o.id)}>
                        <span className="td-row-main">
                          <span className="td-row-title">{o.nombre}</span>
                          <span className="td-muted">{[of.corto, ot, c == null ? null : `${num(c)} menciones`].filter(Boolean).join(' · ')}</span>
                        </span>
                        <span className="td-rel-kind">{r.tipo ?? 'Relacionada'}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            </>
          ) : null}

          {!p.esCliente ? (
            <>
              <Divider variant="subtle" />
              <section className="td-sec">
                <div className="td-sec-head">
                  <span className="td-label">Notas del equipo</span>
                  <span className="td-muted">Interno · no se exporta</span>
                </div>
                {notas.datos.length ? (
                  <div className="td-list">
                    {notas.datos.map((x) => (
                      <div className="td-row" key={x.id}>
                        <div className="td-row-main">
                          <span className="td-note-text">{x.texto}</span>
                          <span className="td-muted">{nombrePersona(x.autor_id)} · {cuando(x.creada_en, p.hoy, p.zona)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
                {p.puedeEditar ? (
                  <div className="td-note-form">
                    <TextArea
                      label="Agregar nota interna"
                      isLabelHidden
                      placeholder="Qué hacer con esta narrativa, quién responde…"
                      value={nota}
                      onChange={(val) => setNota(val)}
                    />
                    <div>
                      <span className="wana-primary-btn">
                        <Button
                          variant="primary"
                          size="sm"
                          label={guardando ? 'Guardando…' : 'Guardar nota'}
                          onClick={guardarNota}
                          isDisabled={guardando || !nota.trim()}
                        />
                      </span>
                    </div>
                  </div>
                ) : (!notas.datos.length ? <p className="td-muted">Sin notas del equipo.</p> : null)}
              </section>
            </>
          ) : null}
        </div>
      </aside>
    </div>,
    raiz,
  );
}
