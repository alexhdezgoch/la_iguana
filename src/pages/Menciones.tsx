// Menciones: bandeja editorial a pantalla completa (Astryx + layout tipo Linear/Front).
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuSubMenu } from '@astryxdesign/core/DropdownMenu';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import './Menciones.css';
import { hoyDe, useCampana, usePagina, useRol } from '../shell/Campana';
import { Carga } from '../shell/Estados';
import { Icono } from '../shell/Iconos';
import { useAcciones } from '../shell/Acciones';
import { alCambiar, db } from '../lib/db';
import { supabase } from '../lib/supabase';
import { useConsulta, useCuenta, useNombres, useTabla } from '../lib/hooks';
import { autorDe, cuando, impacto, num, pct } from '../lib/formato';
import type { Evento, FiguraCampana, Mencion, MencionFigura, Narrativa, NotaInterna, Persona, Sentimiento, Tema } from '../lib/tipos';
import { SENTIMIENTOS, SIN, VISTAS, enVista, estadoDe, lista, momento, sentimientoDe, type Vista } from './menciones/comun';
import { type Opcion } from './menciones/Filtro';
import { Revision, hayCambios, type Borrador } from './menciones/Revision';

type ClaveFiltro = 'canal' | 'figura' | 'tema' | 'narrativa' | 'sentimiento' | 'evento';
const FILTROS: ClaveFiltro[] = ['canal', 'figura', 'tema', 'narrativa', 'sentimiento', 'evento'];

const SENT_DOT: Record<Sentimiento, 'success' | 'neutral' | 'error'> = {
  Favorable: 'success',
  Neutral: 'neutral',
  Desfavorable: 'error',
};

function valoresDe(m: Mencion, k: ClaveFiltro, figs: Map<string, string[]>): string[] {
  if (k === 'figura') { const f = figs.get(m.id) ?? (m.figura_id ? [m.figura_id] : []); return f.length ? f : [SIN]; }
  return [valorDe(m, k)];
}
function valorDe(m: Mencion, k: Exclude<ClaveFiltro, 'figura'>): string {
  switch (k) {
    case 'canal': return m.canal;
    case 'tema': return m.tema_id ?? SIN;
    case 'narrativa': return m.narrativa_id ?? SIN;
    case 'sentimiento': return sentimientoDe(m) ?? SIN;
    case 'evento': return m.evento_id ?? SIN;
  }
}

export default function Menciones() {
  usePagina('Menciones');
  const campana = useCampana();
  const cid = campana.id;
  const hoy = hoyDe(campana);
  const zona = campana.zona_horaria;
  const base = `/c/${cid}`;
  const { puedeEditar, esCliente } = useRol();
  const { abrirAgregarUrl } = useAcciones();
  const [params, setParams] = useSearchParams();
  const [borradores, setBorradores] = useState<Record<string, Borrador | undefined>>({});
  const [busqueda, setBusqueda] = useState('');
  const [resultadosBusqueda, setResultadosBusqueda] = useState<Mencion[]>([]);
  const [mfBusqueda, setMfBusqueda] = useState<MencionFigura[]>([]);
  const [buscando, setBuscando] = useState(false);
  const [searchTick, setSearchTick] = useState(0);
  const [limiteLista, setLimiteLista] = useState(100);

  const menciones = useTabla<Mencion>('menciones', { eq: { campana_id: cid }, orden: [['publicada_en', 'desc']] });
  const totalCampana = useCuenta('menciones', { eq: { campana_id: cid }, neq: { estado: 'Descartada' } });
  const pendientes = useTabla<Mencion>('menciones', {
    eq: { campana_id: cid, requiere_revision: true, revisada: false },
    neq: { estado: 'Descartada' },
    orden: [['publicada_en', 'desc']],
  });
  const mf = useTabla<MencionFigura>('mencion_figuras', { eq: { campana_id: cid } });
  const idsPendientes = useMemo(() => pendientes.datos.map((m) => m.id), [pendientes.datos]);
  const mfPendientes = useConsulta<MencionFigura[]>(
    async () => {
      if (!idsPendientes.length) return [];
      const lotes: Promise<MencionFigura[]>[] = [];
      for (let i = 0; i < idsPendientes.length; i += 100) {
        lotes.push(db.listar<MencionFigura>('mencion_figuras', { eq: { campana_id: cid, mencion_id: idsPendientes.slice(i, i + 100) } }));
      }
      return (await Promise.all(lotes)).flat();
    },
    [cid, idsPendientes],
    [],
    ['mencion_figuras'],
  );
  const figuras = useTabla<FiguraCampana>('v_figuras_campana', { eq: { campana_id: cid }, orden: 'orden' });
  const temas = useTabla<Tema>('temas', { eq: { campana_id: cid }, orden: 'orden' });
  const narrativas = useTabla<Narrativa>('narrativas', { eq: { campana_id: cid }, orden: [['menciones', 'desc']] });
  const eventos = useTabla<Evento>('eventos', { eq: { campana_id: cid }, orden: [['fecha_inicio', 'desc']] });
  const notas = useTabla<NotaInterna>('notas_internas', { eq: { campana_id: cid, entidad: 'mencion' }, orden: [['actualizada_en', 'desc']] }, !esCliente);
  const personas = useTabla<Persona>('personas', { orden: 'nombre' });
  const { nombres: visibles } = useNombres();

  const vista: Vista = (VISTAS as string[]).includes(params.get('vista') ?? '') ? (params.get('vista') as Vista) : 'Todas';
  const elegidos = Object.fromEntries(FILTROS.map((k) => [k, lista(params.get(k))])) as Record<ClaveFiltro, string[]>;

  function fijar(cambios: Record<string, string | null>) {
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(cambios)) { if (v) n.set(k, v); else n.delete(k); }
      return n;
    }, { replace: true });
  }

  const nombres = useMemo(() => new Map(figuras.datos.map((f) => [f.figura_id, f.nombre])), [figuras.datos]);
  const temaN = useMemo(() => new Map(temas.datos.map((t) => [t.id, t.nombre])), [temas.datos]);
  const narrN = useMemo(() => new Map(narrativas.datos.map((n) => [n.id, n.nombre])), [narrativas.datos]);
  const evN = useMemo(() => new Map(eventos.datos.map((e) => [e.id, e.nombre])), [eventos.datos]);
  const porPersona = useMemo(() => new Map(personas.datos.map((p) => [p.id, p])), [personas.datos]);
  const notaDe = useMemo(() => {
    const m = new Map<string, NotaInterna>();
    notas.datos.forEach((n) => { if (!m.has(n.entidad_id)) m.set(n.entidad_id, n); });
    return m;
  }, [notas.datos]);

  const mfTodas = useMemo(() => {
    const porId = new Map<string, MencionFigura>();
    mf.datos.forEach((f) => porId.set(f.id, f));
    mfPendientes.datos.forEach((f) => { if (!porId.has(f.id)) porId.set(f.id, f); });
    mfBusqueda.forEach((f) => { if (!porId.has(f.id)) porId.set(f.id, f); });
    return [...porId.values()];
  }, [mf.datos, mfPendientes.datos, mfBusqueda]);

  const figsDe = useMemo(() => {
    const m = new Map<string, string[]>();
    mfTodas.forEach((f) => m.set(f.mencion_id, [...(m.get(f.mencion_id) ?? []), f.figura_id]));
    return m;
  }, [mfTodas]);

  const todas = useMemo(() => {
    const porId = new Map<string, Mencion>();
    menciones.datos.forEach((m) => porId.set(m.id, m));
    pendientes.datos.forEach((m) => { if (!porId.has(m.id)) porId.set(m.id, m); });
    return [...porId.values()].sort(
      (a, b) => (a.publicada_en ? 1 : 0) - (b.publicada_en ? 1 : 0) || (Date.parse(momento(b)) || 0) - (Date.parse(momento(a)) || 0),
    );
  }, [menciones.datos, pendientes.datos]);

  const q = busqueda.trim();

  useEffect(() => {
    setLimiteLista(100);
  }, [q, vista]);

  useEffect(() => {
    if (!q) return;
    const bajaM = alCambiar('menciones', () => setSearchTick((t) => t + 1));
    const bajaMf = alCambiar('mencion_figuras', () => setSearchTick((t) => t + 1));
    return () => { bajaM(); bajaMf(); };
  }, [q]);

  useEffect(() => {
    if (!q) {
      setResultadosBusqueda([]);
      setMfBusqueda([]);
      setBuscando(false);
      return;
    }
    const term = q.replace(/[%*,()]/g, ' ').trim();
    if (!term) {
      setResultadosBusqueda([]);
      setMfBusqueda([]);
      setBuscando(false);
      return;
    }
    let vivo = true;
    setBuscando(true);
    const timer = window.setTimeout(async () => {
      try {
        const { data, error } = await supabase
          .from('menciones')
          .select('*')
          .eq('campana_id', cid)
          .or(`titulo.ilike.%${term}%,resumen.ilike.%${term}%,fuente.ilike.%${term}%`)
          .order('publicada_en', { ascending: false, nullsFirst: false })
          .limit(200);
        if (error) throw error;
        const filas = (data ?? []) as Mencion[];
        const ids = filas.map((m) => m.id);
        let figs: MencionFigura[] = [];
        if (ids.length) {
          const lotes: Promise<MencionFigura[]>[] = [];
          for (let i = 0; i < ids.length; i += 100) {
            lotes.push(db.listar<MencionFigura>('mencion_figuras', { eq: { campana_id: cid, mencion_id: ids.slice(i, i + 100) } }));
          }
          figs = (await Promise.all(lotes)).flat();
        }
        if (vivo) {
          setResultadosBusqueda(filas);
          setMfBusqueda(figs);
        }
      } catch {
        if (vivo) {
          setResultadosBusqueda([]);
          setMfBusqueda([]);
        }
      } finally {
        if (vivo) setBuscando(false);
      }
    }, 300);
    return () => {
      vivo = false;
      window.clearTimeout(timer);
    };
  }, [cid, q, searchTick]);

  const baseMenciones = q ? resultadosBusqueda : todas;
  const filtradas = baseMenciones.filter((m) =>
    FILTROS.every((k) => !elegidos[k].length || valoresDe(m, k, figsDe).some((v) => elegidos[k].includes(v))),
  );
  // ?orden=impacto: lo que más gente vio primero. Por defecto, lo más reciente.
  const porImpacto = params.get('orden') === 'impacto';
  const enLaVista = filtradas.filter((m) => enVista(m, vista));
  const items = porImpacto ? [...enLaVista].sort((a, b) => (b.impacto ?? 0) - (a.impacto ?? 0)) : enLaVista;
  const enEstaVista = baseMenciones.filter((m) => enVista(m, vista));
  const cuentaVista = (v: Vista) => filtradas.filter((m) => enVista(m, v)).length;
  const totalHistorial = Math.max(totalCampana.datos, todas.length);

  const selId = params.get('m');
  const sel = items.find((m) => m.id === selId) ?? items[0] ?? null;

  const cuenta = (k: ClaveFiltro, v: string) => enEstaVista.filter((m) => valoresDe(m, k, figsDe).includes(v)).length;
  const conSin = (k: ClaveFiltro, ops: Opcion[], texto: string) => {
    const n = cuenta(k, SIN);
    return n ? [...ops, { valor: SIN, texto, cuenta: n }] : ops;
  };
  const canales = [...new Set(baseMenciones.map((m) => m.canal))]
    .map((c) => ({ valor: c, texto: c, cuenta: cuenta('canal', c) }))
    .sort((a, b) => b.cuenta - a.cuenta);
  const opciones: Record<ClaveFiltro, Opcion[]> = {
    canal: canales,
    figura: conSin('figura', figuras.datos.map((f) => ({ valor: f.figura_id, texto: f.nombre, cuenta: cuenta('figura', f.figura_id) })), 'Sin figura'),
    tema: conSin('tema', temas.datos.map((t) => ({ valor: t.id, texto: t.nombre, cuenta: cuenta('tema', t.id) })), 'Sin tema'),
    narrativa: conSin('narrativa', narrativas.datos.map((n) => ({ valor: n.id, texto: n.nombre, cuenta: cuenta('narrativa', n.id) })), 'Sin narrativa'),
    sentimiento: conSin('sentimiento', SENTIMIENTOS.map((s) => ({ valor: s, texto: s, cuenta: cuenta('sentimiento', s) })), 'Sin clasificar'),
    evento: conSin('evento', eventos.datos.map((e) => ({ valor: e.id, texto: e.nombre, cuenta: cuenta('evento', e.id) })), 'Sin evento'),
  };
  const ETIQUETA: Record<ClaveFiltro, string> = {
    canal: 'Canal', figura: 'Figura', tema: 'Tema', narrativa: 'Narrativa', sentimiento: 'Sentimiento', evento: 'Evento',
  };

  const totalFiltros = FILTROS.reduce((sum, k) => sum + elegidos[k].length, 0);
  const hayFiltros = totalFiltros > 0 || Boolean(q);
  const limpiarFiltros = () => {
    setBusqueda('');
    fijar(Object.fromEntries([...FILTROS.map((k) => [k, null]), ['m', null]]));
  };
  const alternarFiltro = (k: ClaveFiltro, v: string, checked: boolean) => {
    const cur = elegidos[k];
    const next = checked ? (cur.includes(v) ? cur : [...cur, v]) : cur.filter((x) => x !== v);
    fijar({ [k]: next.length ? next.join(',') : null, m: null });
  };
  const etiquetaValor = (k: ClaveFiltro, v: string) => opciones[k].find((o) => o.valor === v)?.texto ?? v;

  const propia = figuras.datos.find((f) => f.figura_id === campana.figura_propia_id) ?? null;
  const vistasVisibles = VISTAS.filter((v) => v !== 'Descartadas' || vista === 'Descartadas' || cuentaVista(v) > 0);

  return (
    <Carga estados={[menciones, pendientes, mf, figuras, temas, narrativas, eventos]}>
      <main className="page pg-menciones">
        {/* Single edge-to-edge command bar */}
        <header className="m-bar">
          <div className="m-bar-left">
            <h1 className="m-h1">Menciones</h1>
            {propia ? (
              <span className="m-pulse" title={`Menciones de ${propia.nombre}. Sentimiento ponderado por impacto: cuenta más lo que más gente vio.`}>
                <b>{num(propia.menciones)}</b>
                <span className="m-dot-sep">·</span>
                <span className="tf">{pct(propia.favorable, 0)} fav</span>
                <span className="m-dot-sep">/</span>
                <span className="tu">{pct(propia.desfavorable, 0)} desf</span>
              </span>
            ) : null}
          </div>

          <div className="m-bar-right">
            <div className="m-search">
              <TextInput
                type="search"
                size="sm"
                label="Buscar menciones"
                isLabelHidden
                startIcon="search"
                value={busqueda}
                onChange={(val) => setBusqueda(val)}
                placeholder="Buscar…"
              />
            </div>

            <span className={porImpacto ? 'wana-primary-btn' : undefined}>
            <Button
              variant={porImpacto ? 'primary' : 'secondary'}
              size="sm"
              label={porImpacto ? 'Mayor impacto' : 'Más recientes'}
              tooltip={porImpacto ? 'Ordenadas por impacto. Clic para ver las más recientes.' : 'Ordenadas por fecha. Clic para ver primero las de mayor impacto.'}
              onClick={() => fijar({ orden: porImpacto ? null : 'impacto', m: null })}
            />
            </span>

            <span className={totalFiltros ? 'filtro-activo' : undefined}>
              <DropdownMenu
                button={{
                  label: totalFiltros ? `Filtrar (${totalFiltros})` : 'Filtrar',
                  size: 'sm',
                  variant: totalFiltros ? 'primary' : 'secondary',
                }}
                menuWidth={210}
                footer={
                  totalFiltros ? (
                    <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '2px 6px' }}>
                      <Button variant="ghost" size="sm" label="Limpiar filtros" onClick={limpiarFiltros} />
                    </div>
                  ) : undefined
                }
              >
                {FILTROS.map((k) => (
                  <DropdownMenuSubMenu
                    key={k}
                    label={elegidos[k].length ? `${ETIQUETA[k]} (${elegidos[k].length})` : ETIQUETA[k]}
                    menuWidth={260}
                  >
                    {opciones[k].length ? (
                      opciones[k].map((o) => (
                        <DropdownMenuCheckboxItem
                          key={o.valor}
                          label={o.texto}
                          value={elegidos[k].includes(o.valor)}
                          onChange={(checked) => alternarFiltro(k, o.valor, checked)}
                          endContent={<span className="mu">{o.cuenta}</span>}
                        />
                      ))
                    ) : (
                      <DropdownMenuItem label="Sin opciones" isDisabled />
                    )}
                  </DropdownMenuSubMenu>
                ))}
              </DropdownMenu>
            </span>

            {puedeEditar ? (
              <span className="wana-primary-btn">
                <Button variant="primary" size="sm" label="Agregar URL" icon={<Icono n="mas" g={2} />} onClick={abrirAgregarUrl} />
              </span>
            ) : null}
          </div>
        </header>

        {/* Sub-bar: view switcher + active filter chips only */}
        <div className="m-subbar">
          <SegmentedControl
            value={vista}
            onChange={(v) => fijar({ vista: v === 'Todas' ? null : v, m: null })}
            label="Filtrar por estado"
            size="sm"
          >
            {vistasVisibles.map((v) => (
              <SegmentedControlItem key={v} value={v} label={`${v} · ${cuentaVista(v)}`} />
            ))}
          </SegmentedControl>

          {totalFiltros > 0 ? (
            <div className="m-chips" aria-label="Filtros activos">
              {FILTROS.flatMap((k) =>
                elegidos[k].map((v) => (
                  <button
                    key={`${k}:${v}`}
                    type="button"
                    className="m-chip"
                    onClick={() => alternarFiltro(k, v, false)}
                    title="Quitar filtro"
                  >
                    <span className="mu">{ETIQUETA[k]}:</span> {etiquetaValor(k, v)} <span aria-hidden="true">×</span>
                  </button>
                )),
              )}
              <Button variant="ghost" size="sm" label="Limpiar" onClick={limpiarFiltros} />
            </div>
          ) : null}
        </div>

        {!todas.length ? (
          <div className="m-empty">
            <EmptyState
              title="Todavía no hay menciones en esta campaña"
              description={`Las menciones llegan cuando la ingesta procesa las fuentes de la campaña.${puedeEditar ? ' Mientras tanto puedes sumar una nota o publicación a mano.' : ''}`}
              actions={puedeEditar ? <span className="wana-primary-btn"><Button variant="primary" label="Agregar URL" icon={<Icono n="mas" g={2} />} onClick={abrirAgregarUrl} /></span> : undefined}
            />
          </div>
        ) : (
          <div className="m-split">
            {/* Left: dense 2-line triage list */}
            <section className="m-list" aria-label="Lista de menciones">
              {buscando ? (
                <div style={{ padding: '8px 16px', fontSize: '12px', color: 'var(--ink3)', borderBottom: '1px solid var(--div)', background: '#FAFBF9' }}>
                  Buscando en todo el historial…
                </div>
              ) : null}
              {items.slice(0, limiteLista).map((m) => {
                const s = sentimientoDe(m) as Sentimiento | null;
                const est = estadoDe(m, hayCambios(m, borradores[m.id], notaDe.get(m.id) ?? null));
                const temaTxt = m.tema_id ? temaN.get(m.tema_id) : null;
                return (
                  <button
                    key={m.id}
                    type="button"
                    className="mi"
                    aria-pressed={sel?.id === m.id}
                    onClick={() => {
                      fijar({ m: m.id });
                      if (window.innerWidth < 900) window.setTimeout(() => document.querySelector('.pg-menciones .m-detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
                    }}
                  >
                    <div className="mi-l1">
                      <StatusDot variant={s ? SENT_DOT[s] : 'neutral'} label={s ?? 'Sin clasificar'} />
                      <span className="mi-src">{autorDe(m)}</span>
                      <span className="mi-chan">{m.canal}</span>
                      {m.impacto != null ? <span className="mi-imp" title="Impacto: vistas o alcance estimado más interacciones">{impacto(m.impacto)}</span> : null}
                      <span className="mi-time">{m.publicada_en ? cuando(m.publicada_en, hoy, zona) : 'Sin fecha'}</span>
                    </div>
                    <div className="mi-l2">
                      <span className="mi-title">{m.titulo ?? m.url ?? 'Mención sin título'}</span>
                      {m.importancia === 'alto' ? <Badge variant="warning" label="Alta" /> : null}
                      {est.texto === 'Pendiente' ? <Badge variant="warning" label="Pendiente" /> : null}
                      {est.texto === 'Sin guardar' ? <Badge variant="info" label="Sin guardar" /> : null}
                      {temaTxt ? <span className="mi-tema">{temaTxt}</span> : null}
                    </div>
                  </button>
                );
              })}

              {items.length > limiteLista ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '12px 16px', borderTop: '1px solid var(--div)' }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    label={`Mostrar más (${items.length - limiteLista} restantes)`}
                    onClick={() => setLimiteLista((n) => n + 100)}
                  />
                </div>
              ) : null}

              {!items.length && !buscando ? (
                <div className="m-empty">
                  <EmptyState
                    isCompact
                    title="Sin coincidencias"
                    description={hayFiltros ? 'Quita un filtro o cambia la búsqueda.' : 'No hay menciones en esta vista.'}
                    actions={hayFiltros ? <Button variant="secondary" size="sm" label="Limpiar filtros" onClick={limpiarFiltros} /> : undefined}
                  />
                </div>
              ) : null}

              <footer className="m-list-foot">
                <span>
                  {q
                    ? `${num(items.length)} resultado${items.length === 1 ? '' : 's'} en ${num(totalHistorial)} menciones`
                    : `${num(items.length)} de ${num(totalHistorial)} menciones`}
                </span>
                <span>Cuentas personales anonimizadas</span>
              </footer>
            </section>

            {/* Right: full-height Linear-style detail pane */}
            <section className="m-detail" aria-label="Detalle de la mención">
              {sel ? (
                <Revision
                  key={sel.id}
                  m={sel}
                  borrador={borradores[sel.id]}
                  setBorrador={(b) => setBorradores((x) => ({ ...x, [sel.id]: b }))}
                  figuras={mfTodas.filter((f) => f.mencion_id === sel.id)}
                  nombres={nombres}
                  tema={sel.tema_id ? temaN.get(sel.tema_id) ?? null : null}
                  narrativa={sel.narrativa_id ? narrN.get(sel.narrativa_id) ?? null : null}
                  evento={sel.evento_id && evN.has(sel.evento_id) ? { id: sel.evento_id, nombre: evN.get(sel.evento_id)! } : null}
                  nota={notaDe.get(sel.id) ?? null}
                  personas={porPersona}
                  visibles={visibles}
                  base={base}
                  hoy={hoy}
                  zona={zona}
                  puedeEditar={puedeEditar}
                  verNotas={!esCliente}
                />
              ) : (
                <div className="m-empty">
                  <EmptyState
                    isCompact
                    title={vista === 'Pendientes' ? 'Cola al día' : 'Selecciona una mención'}
                    description="No quedan menciones en esta vista."
                  />
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </Carga>
  );
}
