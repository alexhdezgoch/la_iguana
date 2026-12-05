// Eventos de una campaña: directorio editorial a pantalla completa (Astryx + Stripe/Apple/Paper).
// Lee `eventos` y la figura propia de `v_figuras_campana`. No escribe: el filtro vive en la URL (?estado=).
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import { hoyDe, useCampana, usePagina, useRol } from '../shell/Campana';
import { Carga } from '../shell/Estados';
import { Icono } from '../shell/Iconos';
import { useTabla } from '../lib/hooks';
import { aFecha, compacto, corto, diasEntre, fecha, neto, num, rango } from '../lib/formato';
import type { Evento, EstadoEvento, FiguraCampana } from '../lib/tipos';
import './Eventos.css';

type Grupo = 'Activos' | 'Por venir' | 'Cerrados';
const GRUPOS: Grupo[] = ['Activos', 'Por venir', 'Cerrados'];
const GRUPO: Record<EstadoEvento, Grupo> = {
  'En curso': 'Activos',
  'En análisis': 'Activos',
  Programado: 'Por venir',
  Borrador: 'Por venir',
  Cerrado: 'Cerrados',
  Cancelado: 'Cerrados',
};

/** Valor de ?estado= en la URL. */
const CLAVE: Record<Grupo, string> = {
  Activos: 'activos',
  'Por venir': 'por-venir',
  Cerrados: 'cerrados',
};

const ESTADO_DOT: Record<EstadoEvento, StatusDotVariant> = {
  'En curso': 'success',
  'En análisis': 'warning',
  Programado: 'accent',
  Borrador: 'neutral',
  Cerrado: 'neutral',
  Cancelado: 'error',
};

function dias(n: number) {
  return `${n} ${n === 1 ? 'día' : 'días'}`;
}

/** Texto bajo la fecha: la nota guardada o, si no hay, lo que se deriva de las fechas. */
function notaEstado(e: Evento, hoy: string): string {
  if (e.nota_estado) return e.nota_estado;
  if (e.estado === 'En curso' && e.fecha_inicio) {
    const total = (diasEntre(e.fecha_inicio, e.fecha_fin ?? e.fecha_inicio) ?? 0) + 1;
    const dia = (diasEntre(e.fecha_inicio, hoy) ?? 0) + 1;
    return total > 1 && dia >= 1 && dia <= total ? `Día ${dia} de ${total}` : '';
  }
  if ((e.estado === 'Programado' || e.estado === 'Borrador') && e.fecha_inicio) {
    const d = diasEntre(hoy, e.fecha_inicio) ?? 0;
    if (d === 0) return 'Hoy';
    if (d === 1) return 'Mañana';
    return d > 0 ? `En ${dias(d)}` : `La fecha pasó hace ${dias(-d)}`;
  }
  return '';
}

/** Activos y por venir, del más cercano al más lejano; cerrados, del más reciente al más antiguo. Sin fecha, al final. */
function ordenar(lista: Evento[]): Evento[] {
  const t = (e: Evento) => aFecha(e.fecha_inicio)?.getTime();
  return [...lista].sort((a, b) => {
    const ga = GRUPOS.indexOf(GRUPO[a.estado]);
    const gb = GRUPOS.indexOf(GRUPO[b.estado]);
    if (ga !== gb) return ga - gb;
    const ta = t(a);
    const tb = t(b);
    if (ta == null || tb == null) return ta == null ? (tb == null ? 0 : 1) : -1;
    return GRUPO[a.estado] === 'Cerrados' ? tb - ta : ta - tb;
  });
}

export default function Eventos() {
  usePagina('Eventos');
  const campana = useCampana();
  const cid = campana.id;
  const hoy = hoyDe(campana);
  const base = `/c/${cid}`;
  const navigate = useNavigate();
  const { puedeEditar } = useRol();
  const [params, setParams] = useSearchParams();
  const [busqueda, setBusqueda] = useState('');

  const sel = GRUPOS.find((g) => CLAVE[g] === params.get('estado')) ?? null;

  const eventos = useTabla<Evento>('eventos', { eq: { campana_id: cid }, orden: 'fecha_inicio' });
  const propiaId = campana.figura_propia_id;
  const propia = useTabla<FiguraCampana>(
    'v_figuras_campana',
    { eq: { campana_id: cid, figura_id: propiaId ?? '' }, limite: 1 },
    !!propiaId,
  );
  const nombrePropia = propia.datos[0]?.nombre ?? null;
  const cortoPropia = propia.datos[0] ? corto(propia.datos[0]) : null;

  const todos = useMemo(() => ordenar(eventos.datos), [eventos.datos]);
  const q = busqueda.trim().toLowerCase();

  const buscados = useMemo(() => {
    if (!q) return todos;
    return todos.filter((e) => {
      const lugar = [e.sede, e.ciudad, e.extra?.estado_region].filter(Boolean).join(' ');
      return `${e.nombre} ${e.tipo} ${e.origen} ${e.estado} ${e.nota_estado ?? ''} ${lugar}`
        .toLowerCase()
        .includes(q);
    });
  }, [todos, q]);

  const cuentaGrupo = (g: Grupo | null) =>
    g === null ? buscados.length : buscados.filter((e) => GRUPO[e.estado] === g).length;

  const filas = useMemo(
    () => (sel ? buscados.filter((e) => GRUPO[e.estado] === sel) : buscados),
    [buscados, sel],
  );

  const enCursoCount = useMemo(() => todos.filter((e) => e.estado === 'En curso').length, [todos]);
  const crisisCount = useMemo(() => todos.filter((e) => e.es_crisis).length, [todos]);
  const activosTotal = useMemo(() => todos.filter((e) => GRUPO[e.estado] === 'Activos').length, [todos]);
  const porVenirTotal = useMemo(() => todos.filter((e) => GRUPO[e.estado] === 'Por venir').length, [todos]);

  const ventanas = new Set(todos.map((e) => e.ventana_horas));
  const ventana = ventanas.size === 1 ? `${[...ventanas][0]} h antes y después` : 'antes, durante y después';

  const elegir = (g: Grupo | null) => {
    const p = new URLSearchParams(params);
    if (g) p.set('estado', CLAVE[g]);
    else p.delete('estado');
    setParams(p, { replace: true });
  };

  const hayFiltroActivo = sel !== null || Boolean(q);
  const limpiar = () => {
    setBusqueda('');
    if (sel !== null) elegir(null);
  };

  return (
    <Carga estados={[eventos, propia]}>
      <main className="page pg-eventos">
        {/* Slim 48px edge-to-edge top command bar */}
        <header className="ev-bar">
          <div className="ev-bar-left">
            <h1 className="ev-h1">Eventos</h1>
            {todos.length > 0 ? (
              <span className="ev-summary">
                <b>{todos.length}</b> {todos.length === 1 ? 'evento' : 'eventos'}
                <span className="ev-sep" aria-hidden="true">·</span>
                <span><b>{activosTotal}</b> {activosTotal === 1 ? 'activo' : 'activos'}</span>
                <span className="ev-sep" aria-hidden="true">·</span>
                <span><b>{porVenirTotal}</b> por venir</span>
                {enCursoCount > 0 ? (
                  <>
                    <span className="ev-sep" aria-hidden="true">·</span>
                    <span className="ev-live-summary">
                      <StatusDot variant="success" label="En curso" isPulsing />
                      <b>{enCursoCount}</b> en curso
                    </span>
                  </>
                ) : null}
                {crisisCount > 0 ? (
                  <>
                    <span className="ev-sep" aria-hidden="true">·</span>
                    <span className="ev-live-summary">
                      <StatusDot variant="error" label="Crisis" />
                      <b>{crisisCount}</b> crisis
                    </span>
                  </>
                ) : null}
              </span>
            ) : null}
          </div>

          <div className="ev-bar-right">
            {todos.length > 0 ? (
              <div className="ev-search">
                <TextInput
                  type="search"
                  size="sm"
                  label="Buscar eventos"
                  isLabelHidden
                  startIcon="search"
                  value={busqueda}
                  onChange={(val) => setBusqueda(val)}
                  placeholder="Buscar evento…"
                />
              </div>
            ) : null}

            {puedeEditar ? (
              <span className="wana-primary-btn">
                <Button
                  variant="primary"
                  size="sm"
                  label="Crear evento"
                  icon={<Icono n="mas" g={2} />}
                  onClick={() => navigate(`${base}/eventos/nuevo`)}
                />
              </span>
            ) : null}
          </div>
        </header>

        {todos.length === 0 ? (
          <div className="ev-empty">
            <EmptyState
              title="Todavía no hay eventos en esta campaña"
              description={
                puedeEditar
                  ? 'Crea un evento para medir la conversación antes, durante y después.'
                  : 'Cuando el equipo cree eventos, aparecerán aquí con su medición.'
              }
              actions={
                puedeEditar ? (
                  <span className="wana-primary-btn">
                    <Button
                      variant="primary"
                      label="Crear evento"
                      icon={<Icono n="mas" g={2} />}
                      onClick={() => navigate(`${base}/eventos/nuevo`)}
                    />
                  </span>
                ) : undefined
              }
            />
          </div>
        ) : (
          <>
            {/* #FAFBF9 subbar with SegmentedControl */}
            <div className="ev-subbar">
              <SegmentedControl
                value={sel ?? 'Todos'}
                onChange={(v) => elegir(v === 'Todos' ? null : (v as Grupo))}
                label="Filtrar por estado"
                size="sm"
              >
                <SegmentedControlItem value="Todos" label={`Todos · ${cuentaGrupo(null)}`} />
                {GRUPOS.map((g) => (
                  <SegmentedControlItem key={g} value={g} label={`${g} · ${cuentaGrupo(g)}`} />
                ))}
              </SegmentedControl>

              <div className="ev-subbar-right">
                <span className="ev-count">
                  {filas.length} de {todos.length} {todos.length === 1 ? 'evento' : 'eventos'}
                </span>
              </div>
            </div>

            {filas.length === 0 ? (
              <div className="ev-empty">
                <EmptyState
                  isCompact
                  title="Sin coincidencias"
                  description={
                    q
                      ? `Ningún evento coincide con "${busqueda.trim()}"${sel ? ` en ${sel}` : ''}.`
                      : `No hay eventos en ${sel ?? 'esta campaña'}.`
                  }
                  actions={
                    hayFiltroActivo ? (
                      <Button variant="secondary" size="sm" label="Ver todos" onClick={limpiar} />
                    ) : undefined
                  }
                />
              </div>
            ) : (
              <div className="ev-table-wrap">
                <table className="ev-table">
                  <thead>
                    <tr>
                      <th scope="col" className="col-evento">Evento</th>
                      <th scope="col" className="col-tipo">Tipo</th>
                      <th scope="col" className="col-fecha">Fecha</th>
                      <th scope="col" className="col-estado">Estado</th>
                      <th scope="col" className="col-num r">Menciones</th>
                      <th
                        scope="col"
                        className="col-neto r"
                        title={nombrePropia ? `Sentimiento neto de ${nombrePropia}` : undefined}
                      >
                        {cortoPropia ? `Neto de ${cortoPropia}` : 'Sentimiento neto'}
                      </th>
                      <th scope="col" className="col-act"><span className="sr-only">Abrir</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filas.map((e) => (
                      <Fila key={e.id} e={e} hoy={hoy} base={base} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <footer className="ev-foot">
              <span>
                El estado lo decide el equipo y no se deduce de las fechas. Un evento sin medición muestra "Sin datos", nunca cero.
              </span>
              <span className="ev-period">
                Ventana: {ventana} · Hoy: {fecha(hoy, 'corto')}
              </span>
            </footer>
          </>
        )}
      </main>
    </Carga>
  );
}

function Fila({ e, hoy, base }: { e: Evento; hoy: string; base: string }) {
  const d = aFecha(e.fecha_inicio);
  const lugar = [e.sede, e.ciudad].filter(Boolean).join(', ') || (e.extra?.estado_region as string | undefined) || '';
  const nota = notaEstado(e, hoy);
  const enCurso = e.estado === 'En curso';

  return (
    <tr className={enCurso ? 'ev-row is-live' : 'ev-row'}>
      <td className="col-evento">
        <div className="ev-who">
          <span className="ev-cal" aria-hidden="true">
            {d ? (
              <>
                <span className="ev-cal-mes">{fecha(d, 'corto').split(' ')[1]}</span>
                <span className="ev-cal-dia">{d.getDate()}</span>
              </>
            ) : (
              <span className="ev-cal-mes">—</span>
            )}
          </span>
          <div className="ev-id">
            <Link className="ev-name" to={`${base}/eventos/${e.id}`}>
              {e.nombre}
            </Link>
            <span className="ev-meta">{lugar || 'Sin sede definida'}</span>
          </div>
        </div>
      </td>

      <td className="col-tipo">
        <div className="ev-stack">
          <span className="ev-primary-txt">{e.tipo}</span>
          <span className="ev-meta">{e.origen}</span>
        </div>
      </td>

      <td className="col-fecha">
        <div className="ev-stack">
          <span className="ev-primary-txt ev-num">
            {e.fecha_inicio ? rango(e.fecha_inicio, e.fecha_fin) : 'Sin fecha'}
          </span>
          {nota ? <span className="ev-meta">{nota}</span> : null}
        </div>
      </td>

      <td className="col-estado">
        <div className="ev-status-wrap">
          {enCurso ? (
            <Badge variant="success" label="En curso" />
          ) : (
            <span className="ev-status-cell">
              <StatusDot variant={ESTADO_DOT[e.estado] ?? 'neutral'} label={e.estado} />
              <span>{e.estado}</span>
            </span>
          )}
          {e.es_crisis ? <Badge variant="error" label="Crisis" /> : null}
        </div>
      </td>

      <td className="col-num r">
        {e.menciones != null ? (
          <div className="ev-stack-r">
            <span className="ev-num">{num(e.menciones)}</span>
            {e.alcance != null ? <span className="ev-meta">{compacto(e.alcance)} alc.</span> : null}
          </div>
        ) : (
          <span className="ev-muted">Sin datos</span>
        )}
      </td>

      <td className="col-neto r">
        {e.neto != null ? (
          <span className={e.neto >= 0 ? 'ev-neto tf' : 'ev-neto tu'}>{neto(e.neto)}</span>
        ) : (
          <span className="ev-muted">Sin datos</span>
        )}
      </td>

      <td className="col-act r">
        <Link className="ev-act" to={`${base}/eventos/${e.id}`}>
          Ver →
        </Link>
      </td>
    </tr>
  );
}
