// Figuras de una campaña: directorio a pantalla completa (Astryx + Stripe/Apple/Paper).
// Lee v_figuras_campana. No escribe: la relación y los datos de cada figura se editan en su ficha o al agregarla.
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu, DropdownMenuItem } from '@astryxdesign/core/DropdownMenu';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useCampana, usePagina, useRol } from '../shell/Campana';
import { Carga } from '../shell/Estados';
import { Icono } from '../shell/Iconos';
import { useNombres, useTabla } from '../lib/hooks';
import { responsableDe } from './figura/comun';
import { REL, impacto, iniciales, neto, num, pct, rango } from '../lib/formato';
import type { FiguraCampana, Relacion } from '../lib/tipos';
import './Figuras.css';

const RELACIONES: Relacion[] = ['Propia', 'Aliada', 'Rival', 'A observar'];

const REL_DOT: Record<Relacion, StatusDotVariant> = {
  Propia: 'success',
  Aliada: 'accent',
  Rival: 'warning',
  'A observar': 'neutral',
};

type Orden = 'orden' | 'participacion' | 'menciones' | 'riesgo' | 'neto';

const ORDENES: Array<{ valor: Orden; etiqueta: string }> = [
  { valor: 'orden', etiqueta: 'Orden editorial' },
  { valor: 'participacion', etiqueta: 'Mayor participación' },
  { valor: 'menciones', etiqueta: 'Más menciones' },
  { valor: 'riesgo', etiqueta: 'Mayor riesgo' },
  { valor: 'neto', etiqueta: 'Mejor sentimiento' },
];

function cargoDe(f: FiguraCampana): string | null {
  const c = f.extra_campana?.cargo;
  return typeof c === 'string' && c.trim() ? c : f.cargo;
}

function sinCorte(f: FiguraCampana): boolean {
  return f.periodo == null;
}

function dotRiesgo(nivel: string | null | undefined): StatusDotVariant {
  if (nivel === 'Alto') return 'error';
  if (nivel === 'Medio') return 'warning';
  return 'neutral';
}

function claseNeto(valor: number): string {
  if (valor >= 15) return 'fg-neto tf';
  if (valor <= -15) return 'fg-neto tu';
  return 'fg-neto';
}

export default function Figuras() {
  usePagina('Figuras');
  const campana = useCampana();
  const cid = campana.id;
  const base = `/c/${cid}`;
  const navigate = useNavigate();
  const { puedeEditar } = useRol();
  const [params, setParams] = useSearchParams();
  const [busqueda, setBusqueda] = useState('');
  const [orden, setOrden] = useState<Orden>('orden');

  const figuras = useTabla<FiguraCampana>('v_figuras_campana', { eq: { campana_id: cid }, orden: 'orden' });
  const todas = figuras.datos;
  const { nombres } = useNombres();

  const pedida = params.get('relacion');
  const sel: Relacion | 'Todas' = RELACIONES.includes(pedida as Relacion) ? (pedida as Relacion) : 'Todas';

  const elegir = (r: Relacion | 'Todas') => {
    const p = new URLSearchParams(params);
    if (r === 'Todas') p.delete('relacion');
    else p.set('relacion', r);
    setParams(p, { replace: true });
  };

  const q = busqueda.trim().toLowerCase();

  const buscadas = useMemo(() => {
    if (!q) return todas;
    return todas.filter((f) => {
      const cargo = cargoDe(f) ?? '';
      const resp = responsableDe(f, nombres) ?? '';
      return `${f.nombre} ${f.partido ?? ''} ${cargo} ${resp} ${f.relacion}`.toLowerCase().includes(q);
    });
  }, [todas, q, nombres]);

  const filas = useMemo(() => {
    const baseFilas = sel === 'Todas' ? buscadas : buscadas.filter((f) => f.relacion === sel);
    if (orden === 'orden') return baseFilas;
    return [...baseFilas].sort((a, b) => {
      const av =
        orden === 'participacion' ? a.participacion
          : orden === 'menciones' ? a.menciones
            : orden === 'riesgo' ? a.riesgo
              : a.neto;
      const bv =
        orden === 'participacion' ? b.participacion
          : orden === 'menciones' ? b.menciones
            : orden === 'riesgo' ? b.riesgo
              : b.neto;
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return bv - av;
    });
  }, [buscadas, sel, orden]);

  const cuentaRel = (r: Relacion | 'Todas') =>
    r === 'Todas' ? buscadas.length : buscadas.filter((f) => f.relacion === r).length;

  const conCorte = useMemo(() => todas.filter((f) => !sinCorte(f)), [todas]);
  const totalMenciones = useMemo(() => conCorte.reduce((n, f) => n + (f.menciones ?? 0), 0), [conCorte]);
  const altas = useMemo(() => conCorte.filter((f) => f.riesgo_nivel === 'Alto'), [conCorte]);
  const maxPart = useMemo(() => Math.max(1, ...todas.map((f) => f.participacion ?? 0)), [todas]);

  const hayFiltroActivo = sel !== 'Todas' || Boolean(q);
  const limpiar = () => {
    setBusqueda('');
    if (sel !== 'Todas') elegir('Todas');
  };

  const etiquetaOrden = ORDENES.find((o) => o.valor === orden)?.etiqueta ?? 'Orden editorial';

  return (
    <Carga estados={[figuras]}>
      <main className="page pg-figuras">
        {/* Slim 48px edge-to-edge top command bar */}
        <header className="fg-bar">
          <div className="fg-bar-left">
            <h1 className="fg-h1">Figuras</h1>
            {todas.length > 0 ? (
              <span className="fg-summary">
                <b>{todas.length}</b> {todas.length === 1 ? 'figura' : 'figuras'}
                <span className="fg-sep" aria-hidden="true">·</span>
                <span>{conCorte.length ? `${num(totalMenciones)} menciones` : 'Sin menciones'}</span>
                {altas.length > 0 ? (
                  <>
                    <span className="fg-sep" aria-hidden="true">·</span>
                    <span className="fg-risk-summary">
                      <StatusDot variant="error" label="Riesgo alto" />
                      <b>{altas.length}</b> {altas.length === 1 ? 'riesgo alto' : 'riesgos altos'}
                    </span>
                  </>
                ) : null}
              </span>
            ) : null}
          </div>

          <div className="fg-bar-right">
            {todas.length > 0 ? (
              <div className="fg-search">
                <TextInput
                  type="search"
                  size="sm"
                  label="Buscar figuras"
                  isLabelHidden
                  startIcon="search"
                  value={busqueda}
                  onChange={(val) => setBusqueda(val)}
                  placeholder="Buscar figura…"
                />
              </div>
            ) : null}

            {puedeEditar ? (
              <span className="wana-primary-btn">
                <Button
                  variant="primary"
                  size="sm"
                  label="Agregar figura"
                  icon={<Icono n="mas" g={2} />}
                  onClick={() => navigate(`${base}/figuras/nueva`)}
                />
              </span>
            ) : null}
          </div>
        </header>

        {todas.length === 0 ? (
          <div className="fg-empty">
            <EmptyState
              title="Todavía no hay figuras en esta campaña"
              description={
                puedeEditar
                  ? 'Agrega la figura propia, sus aliadas, rivales y a observar. Las cifras aparecen cuando lleguen las primeras menciones.'
                  : 'Cuando el equipo agregue figuras, aparecerán aquí con sus cifras.'
              }
              actions={
                puedeEditar ? (
                  <span className="wana-primary-btn">
                    <Button
                      variant="primary"
                      label="Agregar figura"
                      icon={<Icono n="mas" g={2} />}
                      onClick={() => navigate(`${base}/figuras/nueva`)}
                    />
                  </span>
                ) : undefined
              }
            />
          </div>
        ) : (
          <>
            {/* Slim subbar: SegmentedControl + sort/count */}
            <div className="fg-subbar">
              <SegmentedControl
                value={sel}
                onChange={(v) => elegir(v as Relacion | 'Todas')}
                label="Filtrar por relación"
                size="sm"
              >
                {(['Todas', ...RELACIONES] as const).map((r) => (
                  <SegmentedControlItem key={r} value={r} label={`${r} · ${cuentaRel(r)}`} />
                ))}
              </SegmentedControl>

              <div className="fg-subbar-right">
                <span className="fg-count">
                  {filas.length} de {todas.length} {todas.length === 1 ? 'figura' : 'figuras'}
                </span>

                <DropdownMenu
                  button={{
                    label: orden === 'orden' ? 'Ordenar' : etiquetaOrden,
                    size: 'sm',
                    variant: 'secondary',
                  }}
                  menuWidth={210}
                >
                  {ORDENES.map((op) => (
                    <DropdownMenuItem
                      key={op.valor}
                      label={op.etiqueta}
                      onClick={() => setOrden(op.valor)}
                      endContent={orden === op.valor ? <span className="fg-check" aria-hidden="true">✓</span> : undefined}
                    />
                  ))}
                </DropdownMenu>
              </div>
            </div>

            {filas.length === 0 ? (
              <div className="fg-empty">
                <EmptyState
                  isCompact
                  title="Sin coincidencias"
                  description={
                    q
                      ? `Ninguna figura coincide con "${busqueda.trim()}"${sel !== 'Todas' ? ` en ${sel}` : ''}.`
                      : `No hay figuras con relación ${sel} en esta campaña.`
                  }
                  actions={
                    hayFiltroActivo ? (
                      <Button variant="secondary" size="sm" label="Ver todas" onClick={limpiar} />
                    ) : undefined
                  }
                />
              </div>
            ) : (
              <div className="fg-table-wrap">
                <table className="fg-table">
                  <thead>
                    <tr>
                      <th scope="col" className="col-figura">Figura</th>
                      <th scope="col" className="col-rel">Relación</th>
                      <th scope="col" className="col-part" title="Parte del impacto total de la conversación">Participación por impacto</th>
                      <th scope="col" className="col-num r">Menciones</th>
                      <th scope="col" className="col-neto r" title="Ponderado por impacto: favorable / neutral / desfavorable, en % del impacto">Sentimiento neto</th>
                      <th scope="col" className="col-riesgo">Riesgo</th>
                      <th scope="col" className="col-act"><span className="sr-only">Perfil</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filas.map((f) => {
                      const rel = REL[f.relacion] ?? REL['A observar'];
                      const cargo = cargoDe(f);
                      const responsable = responsableDe(f, nombres);
                      const subtitulo = [cargo, f.partido, responsable].filter(Boolean).join(' · ') || 'Sin cargo';
                      const vacia = sinCorte(f);
                      const esPropia = f.relacion === 'Propia';
                      const pctAncho = (((f.participacion ?? 0) / maxPart) * 100).toFixed(1);

                      return (
                        <tr key={f.id} className={esPropia ? 'fg-row is-propia' : 'fg-row'}>
                          <td className="col-figura">
                            <div className="fg-who">
                              <span className={`fg-ini ${rel.cls}`} aria-hidden="true">
                                {f.iniciales || iniciales(f.nombre)}
                              </span>
                              <div className="fg-id">
                                <Link className="fg-name" to={`${base}/figuras/${f.figura_id}`}>
                                  {f.nombre}
                                </Link>
                                <span className="fg-meta">{subtitulo}</span>
                              </div>
                            </div>
                          </td>

                          <td className="col-rel">
                            {esPropia ? (
                              <Badge variant="success" label="Propia" />
                            ) : (
                              <span className="fg-rel-cell">
                                <StatusDot variant={REL_DOT[f.relacion] ?? 'neutral'} label={f.relacion} />
                                <span>{f.relacion}</span>
                              </span>
                            )}
                          </td>

                          {vacia ? (
                            <td colSpan={4} className="fg-nocorte">
                              Sin corte de 30 días todavía. Las cifras aparecen cuando la ingesta procese sus menciones.
                            </td>
                          ) : (
                            <>
                              <td className="col-part">
                                {f.participacion != null ? (
                                  <div className="fg-part">
                                    <span className="fg-part-val">{pct(f.participacion)}</span>
                                    <div className="fg-bar-track" aria-hidden="true">
                                      <i
                                        className="fg-bar-fill"
                                        style={{
                                          width: `${pctAncho}%`,
                                          background: esPropia ? '#285A32' : '#8C958E',
                                        }}
                                      />
                                    </div>
                                  </div>
                                ) : (
                                  <span className="mu">–</span>
                                )}
                              </td>

                              <td className="col-num r">
                                <span className="fg-num">{num(f.menciones)}</span>
                                {f.impacto != null ? <span className="fg-dist" title="Impacto de sus menciones"> · {impacto(f.impacto)}</span> : null}
                              </td>

                              <td className="col-neto r">
                                {f.neto != null ? (
                                  <div className="fg-neto-cell">
                                    <span className={claseNeto(f.neto)}>{neto(f.neto)}</span>
                                    {f.favorable != null && f.neutral != null && f.desfavorable != null ? (
                                      <span className="fg-dist">
                                        {f.favorable} / {f.neutral} / {f.desfavorable}
                                      </span>
                                    ) : null}
                                  </div>
                                ) : (
                                  <span className="mu">Sin datos</span>
                                )}
                              </td>

                              <td className="col-riesgo">
                                {f.riesgo != null ? (
                                  <span className="fg-risk-cell">
                                    <StatusDot
                                      variant={dotRiesgo(f.riesgo_nivel)}
                                      label={`Riesgo ${f.riesgo_nivel ?? 'sin nivel'}`}
                                    />
                                    <span className="fg-num-b">{f.riesgo}</span>
                                    {f.riesgo_nivel === 'Alto' ? (
                                      <Badge variant="error" label="Alto" />
                                    ) : f.riesgo_nivel ? (
                                      <span className="fg-risk-lvl">{f.riesgo_nivel}</span>
                                    ) : null}
                                  </span>
                                ) : (
                                  <span className="mu">Sin datos</span>
                                )}
                              </td>
                            </>
                          )}

                          <td className="col-act r">
                            <Link className="fg-act" to={`${base}/figuras/${f.figura_id}`}>
                              Ver perfil →
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <footer className="fg-foot">
              <span>
                Sentimiento neto = % favorables menos % desfavorables (debajo: fav / neu / desf).
              </span>
              {campana.periodo_inicio ? (
                <span className="fg-period">
                  Corte: {rango(campana.periodo_inicio, campana.periodo_fin)}
                </span>
              ) : null}
            </footer>
          </>
        )}
      </main>
    </Carga>
  );
}
