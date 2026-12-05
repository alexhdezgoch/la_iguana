// Temas y narrativas: tablero analítico a pantalla completa (Stripe + Apple + Paper + Astryx).
// Filtros, tema elegido y narrativa abierta viven en la URL (?p, fig, can, ev, tema, tab, modo, narrativa).
import { useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuSubMenu } from '@astryxdesign/core/DropdownMenu';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { hoyDe, useCampana, usePagina, useRol } from '../shell/Campana';
import { Carga } from '../shell/Estados';
import { Icono } from '../shell/Iconos';
import { useAcciones } from '../shell/Acciones';
import { useTabla } from '../lib/hooks';
import { REL, fecha, num } from '../lib/formato';
import type { Alerta, Evento, FiguraCampana, Narrativa, SerieDiaria, Tema, TemaFigura } from '../lib/tipos';
import {
  DIR, ORDEN_REL, cambioVentana, conteo, diasDelPeriodo, figuraDeNarrativa, nombresCortos, pctDeFigura,
  seriesPorEntidad, signoPct, ventanaEvento, type Canal, type Ventana,
} from './temas/calculos';
import { banda, ceros, linea, marcas, maximo, sumar } from './temas/graficos';
import { Detalle } from './temas/Detalle';
import './Temas.css';

const G4 = ['#285A32', '#6F9A77', '#B4CDB8', '#DDE4DC'];
const ESTADOS_CON_DATOS = ['En curso', 'En análisis', 'Cerrado'];
const pctTxt = (v: number) => `${Number.isInteger(v) ? v : v.toFixed(1)}%`;

interface Opcion { valor: string; texto: string }

export default function Temas() {
  usePagina('Temas y narrativas');
  const navigate = useNavigate();
  const { abrirDescarga } = useAcciones();
  const campana = useCampana();
  const cid = campana.id;
  const hoy = hoyDe(campana);
  const base = `/c/${cid}`;
  const { puedeEditar, esCliente } = useRol();
  const [sp, setSp] = useSearchParams();

  const temasQ = useTabla<Tema>('temas', { eq: { campana_id: cid }, orden: 'orden' });
  const narrQ = useTabla<Narrativa>('narrativas', { eq: { campana_id: cid }, orden: 'orden' });
  const figQ = useTabla<FiguraCampana>('v_figuras_campana', { eq: { campana_id: cid }, orden: 'orden' });
  const tfQ = useTabla<TemaFigura>('tema_figuras', { eq: { campana_id: cid } });
  const serTQ = useTabla<SerieDiaria>('series_diarias', { eq: { campana_id: cid, entidad: 'tema' }, orden: 'fecha', limite: 10000 });
  const serNQ = useTabla<SerieDiaria>('series_diarias', { eq: { campana_id: cid, entidad: 'narrativa' }, orden: 'fecha', limite: 10000 });
  const evQ = useTabla<Evento>('eventos', { eq: { campana_id: cid, estado: ESTADOS_CON_DATOS }, orden: 'fecha_inicio' });
  const alQ = useTabla<Alerta>('alertas', { eq: { campana_id: cid }, orden: 'orden' });

  // ---------- estado en la URL ----------
  const st = {
    p: sp.get('p') ?? '30', fig: sp.get('fig') ?? 'all', can: sp.get('can') ?? 'all', ev: sp.get('ev') ?? '',
    tema: sp.get('tema') ?? '', tab: sp.get('tab') ?? 'all', modo: sp.get('modo') ?? 't', n: sp.get('narrativa') ?? '',
  };
  const DEF: Record<string, string> = { p: '30', fig: 'all', can: 'all', ev: '', tema: '', tab: 'all', modo: 't', narrativa: '' };
  const fijar = (cambios: Record<string, string>) => {
    const s = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(cambios)) { if (v === DEF[k] || v === '') s.delete(k); else s.set(k, v); }
    setSp(s, { replace: true });
  };

  const d = useMemo(() => {
    const dias = diasDelPeriodo(campana.periodo_inicio, campana.periodo_fin ?? hoy);
    const serT = seriesPorEntidad(serTQ.datos, dias);
    const serN = seriesPorEntidad(serNQ.datos, dias);
    const figs = new Map(figQ.datos.map((f) => [f.figura_id, f]));
    const cortos = nombresCortos(figQ.datos);
    const temas = new Map(temasQ.datos.map((t) => [t.id, t]));
    const narrativas = new Map(narrQ.datos.map((n) => [n.id, n]));
    const eventos = evQ.datos.filter((e) => e.fecha_inicio && e.fecha_inicio >= dias[0] && e.fecha_inicio <= dias[dias.length - 1]);
    return { dias, serT, serN, figs, cortos, temas, narrativas, eventos };
  }, [campana.periodo_inicio, campana.periodo_fin, hoy, serTQ.datos, serNQ.datos, figQ.datos, temasQ.datos, narrQ.datos, evQ.datos]);

  const { dias, serT, serN, figs, cortos } = d;
  const ultimo = dias.length - 1;
  const haySeries = serT.size > 0 || serN.size > 0;
  const propiaId = campana.figura_propia_id;
  const propia = propiaId ? figs.get(propiaId) : undefined;
  const propiaCorto = propia ? cortos.get(propia.figura_id) ?? propia.nombre : null;

  // ---------- ventana ----------
  const evento = st.ev ? d.eventos.find((e) => e.id === st.ev) : undefined;
  const ve = evento && haySeries ? ventanaEvento(evento, dias) : null;
  let v: Ventana;
  if (ve) v = { ...ve, completa: ve.desde === 0 && ve.hasta === ultimo, texto: `ventana de ${evento!.nombre}` };
  else if (st.p === '24' && haySeries) v = { desde: ultimo, hasta: ultimo, completa: false, texto: 'últimas 24 horas' };
  else if (st.p === '7' && haySeries) v = { desde: Math.max(ultimo - 6, 0), hasta: ultimo, completa: false, texto: 'últimos 7 días' };
  else v = { desde: 0, hasta: ultimo, completa: true, texto: `últimos ${dias.length} días` };
  const porEvento = !!ve;

  // canales disponibles (de los repartos guardados)
  const nombresCanal = [...new Set([...temasQ.datos, ...narrQ.datos].flatMap((x) => ((x.detalle?.canales ?? []) as Canal[]).map((c) => c.canal)))];
  const CANALES: Opcion[] = [{ valor: 'all', texto: 'Todos' }];
  if (nombresCanal.length > 1 && nombresCanal.includes('Medios')) CANALES.push({ valor: 'redes', texto: 'Redes sociales' });
  nombresCanal.forEach((c) => CANALES.push({ valor: c, texto: c }));
  const canal = CANALES.some((c) => c.valor === st.can) ? st.can : 'all';
  const canalTxt = CANALES.find((c) => c.valor === canal)!.texto;

  // ---------- temas ----------
  const filasTema = temasQ.datos.map((t) => {
    const serie = serT.get(t.id);
    const c = conteo(t.menciones, serie, v, canal, t.detalle);
    return { t, serie, c };
  });
  const grand = filasTema.reduce((s, x) => s + (x.c ?? 0), 0);
  const tfPorTema = new Map<string, TemaFigura[]>();
  tfQ.datos.forEach((x) => { if (!tfPorTema.has(x.tema_id)) tfPorTema.set(x.tema_id, []); tfPorTema.get(x.tema_id)!.push(x); });
  const temasPrincipales = temasQ.datos.filter((t) => !t.detalle?.otros);
  const otros = temasQ.datos.find((t) => t.detalle?.otros);

  // ---------- narrativas ----------
  const filasNarr = narrQ.datos.map((n) => {
    const serie = serN.get(n.id);
    return { n, serie, c: conteo(n.menciones, serie, v, canal, n.detalle), f: figuraDeNarrativa(n, figs) };
  });
  const conteos = new Map(filasNarr.map((x) => [x.n.id, x.c]));
  const cobertura = filasNarr.reduce((s, x) => s + (x.c ?? 0), 0);
  const activas = narrQ.datos.filter((n) => n.estado === 'Activa');
  const emergentes = filasNarr.filter((x) => x.n.tendencia === 'Emergente');
  const alzas = narrQ.datos.filter((n) => n.direccion === 'Desfavorable' && (n.cambio_24h ?? 0) > 0).sort((a, b) => (b.cambio_24h ?? 0) - (a.cambio_24h ?? 0));
  const alza = alzas[0];

  const relDe = (n: Narrativa) => (n.figura_id ? figs.get(n.figura_id)?.relacion : undefined);
  const figOk = (n: Narrativa) => {
    if (st.fig === 'all') return true;
    if (st.fig === 'propia') return !!propiaId && (n.figura_id === propiaId || ((n.detalle?.figura_ids ?? []) as string[]).includes(propiaId));
    return relDe(n) === (st.fig === 'rivales' ? 'Rival' : 'Aliada');
  };
  const TABS: Array<[string, string, (n: Narrativa) => boolean]> = [
    ['all', 'Todas', () => true],
    ['fav', propiaCorto ? `Favorables a ${propiaCorto}` : 'Favorables', (n) => n.direccion === 'Favorable' && (!propiaId || n.figura_id === propiaId)],
    ['unf', propiaCorto ? `Desfavorables a ${propiaCorto}` : 'Desfavorables', (n) => n.direccion === 'Desfavorable' && (!propiaId || n.figura_id === propiaId)],
    ['riv', 'Sobre rivales', (n) => relDe(n) === 'Rival'],
  ];
  const baseNarr = filasNarr.filter((x) => x.c !== 0 && (!st.tema || x.n.tema_id === st.tema) && figOk(x.n));
  const tabFn = (TABS.find((t) => t[0] === st.tab) ?? TABS[0])[2];
  const orden = (n: Narrativa) => (n.cambio_7d == null ? 1000 + (n.cambio_24h ?? 0) : n.cambio_7d);
  const listaNarr = baseNarr.filter((x) => tabFn(x.n)).sort((a, b) => orden(b.n) - orden(a.n));

  const FIGURAS: Opcion[] = [{ valor: 'all', texto: 'Todas' }];
  if (propia) FIGURAS.push({ valor: 'propia', texto: propia.nombre });
  if (figQ.datos.some((f) => f.relacion === 'Aliada')) FIGURAS.push({ valor: 'aliadas', texto: 'Aliadas' });
  if (figQ.datos.some((f) => f.relacion === 'Rival')) FIGURAS.push({ valor: 'rivales', texto: 'Rivales' });
  const figTxt = (FIGURAS.find((f) => f.valor === st.fig) ?? FIGURAS[0]).texto;
  const EVENTOS: Opcion[] = [{ valor: '', texto: 'Ninguno' }, ...d.eventos.map((e) => ({ valor: e.id, texto: `${e.nombre} · ${fecha(e.fecha_inicio, 'corto')}` }))];

  // ---------- gráfica de evolución ----------
  const conSerie = temasPrincipales.filter((t) => serT.has(t.id)).sort((a, b) => b.menciones - a.menciones);
  const top3 = conSerie.slice(0, 3);
  const restoIds = temasQ.datos.filter((t) => serT.has(t.id) && !top3.includes(t)).map((t) => t.id);
  const capas: Array<{ nombre: string; serie: number[] }> = top3.map((t) => ({ nombre: t.nombre, serie: serT.get(t.id)! }));
  if (restoIds.length) capas.push({ nombre: 'Otros temas', serie: restoIds.reduce((acc, id) => sumar(acc, serT.get(id)!), ceros(dias.length)) });
  let acumulado = ceros(dias.length);
  const pilas = capas.map((c) => { const lo = acumulado; acumulado = sumar(acumulado, c.serie); return { lo, hi: acumulado, nombre: c.nombre }; });
  const emx = maximo(acumulado);
  const itemsMarca = (texto: (e: Evento) => string) => d.eventos.map((e) => ({ i: Math.max(0, Math.min(ultimo, dias.indexOf(e.fecha_inicio!.slice(0, 10)))), texto: texto(e), peso: e.menciones ?? 0 }));
  const marcasTemas = marcas(itemsMarca((e) => fecha(e.fecha_inicio, 'corto')), dias.length, 300, 60);
  const marcasNarr = marcas(itemsMarca((e) => `${e.tipo} · ${fecha(e.fecha_inicio, 'corto')}`), dias.length, 480, 170);
  const notaTemas = (campana.extra?.nota_temas as string | undefined) ?? null;

  // ---------- mapa de calor ----------
  const propias = st.modo === 'p';
  const figsMapa = [...figQ.datos].sort((a, b) => (ORDEN_REL[a.relacion] ?? 9) - (ORDEN_REL[b.relacion] ?? 9) || a.orden - b.orden);
  const valorCelda = (x: TemaFigura | undefined) => (x ? (propias ? x.porcentaje_propias : x.porcentaje) : null);
  const temasMapa = temasPrincipales.filter((t) => tfPorTema.has(t.id));
  const maxMapa = Math.max(1, ...temasMapa.flatMap((t) => (tfPorTema.get(t.id) ?? []).map((x) => valorCelda(x) ?? 0)));
  const marcada = (t: Tema, x: TemaFigura | undefined) => {
    if (!x || !t.es_propio || figs.get(x.figura_id)?.relacion !== 'Rival') return false;
    const ahora = propias ? x.porcentaje_propias : x.porcentaje, antes = propias ? x.porcentaje_propias_hace_7d : x.porcentaje_hace_7d;
    return ahora != null && antes != null && ahora > antes;
  };
  let bandera: { t: Tema; x: TemaFigura; f: FiguraCampana } | null = null;
  for (const t of temasMapa) for (const x of tfPorTema.get(t.id) ?? []) if (!bandera && marcada(t, x) && figs.get(x.figura_id)) bandera = { t, x, f: figs.get(x.figura_id)! };
  const alertaBandera = bandera ? alQ.datos.find((a) => a.tema_id === bandera!.t.id && (a.figura_id === bandera!.f.figura_id || (a.figura_id == null && a.tipo === 'Rival en tema propio'))) : undefined;

  // ---------- detalle ----------
  const sel = st.n ? d.narrativas.get(st.n) : undefined;
  const abrir = (id: string) => fijar({ narrativa: id });
  const cerrar = () => fijar({ narrativa: '' });

  const filtrosMenuActivos = (st.fig !== 'all' ? 1 : 0) + (canal !== 'all' ? 1 : 0) + (evento ? 1 : 0);
  const hayChips = filtrosMenuActivos > 0 || !!st.tema;
  const hayMenuFiltros = FIGURAS.length > 1 || CANALES.length > 1 || (d.eventos.length > 0 && haySeries);
  const limpiarFiltros = () => fijar({ p: '30', fig: 'all', can: 'all', ev: '', tema: '' });

  const cargas = [temasQ, narrQ, figQ, tfQ, serTQ, serNQ, evQ, alQ];
  const chLabel = v.completa ? `Cambio vs. ${dias.length} días previos` : 'Cambio vs. periodo previo';

  if (!temasQ.cargando && !narrQ.cargando && !temasQ.datos.length && !narrQ.datos.length && !temasQ.error && !narrQ.error) {
    return (
      <main className="page pg-temas">
        <header className="t-bar">
          <div className="t-bar-left">
            <h1 className="t-h1">Temas y narrativas</h1>
            <span className="t-meta">0 temas · 0 narrativas activas</span>
          </div>
        </header>
        <div className="t-empty-full">
          <EmptyState
            title="Todavía no hay temas ni narrativas"
            description="Los temas y narrativas aparecen cuando hay menciones clasificadas de las figuras en seguimiento."
            actions={
              figQ.datos.length ? (
                <Button variant="secondary" size="sm" label="Ver menciones" onClick={() => navigate(`${base}/menciones`)} />
              ) : puedeEditar ? (
                <span className="wana-primary-btn">
                  <Button variant="primary" size="sm" label="Agregar figura" icon={<Icono n="mas" g={2} />} onClick={() => navigate(`${base}/figuras/nueva`)} />
                </span>
              ) : undefined
            }
          />
        </div>
      </main>
    );
  }

  return (
    <Carga estados={cargas}>
      <main className="page pg-temas">
        {/* Slim 48px top command bar */}
        <header className="t-bar">
          <div className="t-bar-left">
            <h1 className="t-h1">Temas y narrativas</h1>
            <span className="t-summary">
              <b>{temasPrincipales.length}</b> {temasPrincipales.length === 1 ? 'tema' : 'temas'}
              <span className="t-sep" aria-hidden="true">·</span>
              <b>{activas.length}</b> {activas.length === 1 ? 'narrativa activa' : 'narrativas activas'}
            </span>
            <span className="t-meta">
              {num(grand)} menciones · {v.texto}{canal === 'all' ? '' : ` · ${canalTxt}`}
            </span>
          </div>

          <div className="t-bar-right">
            <SegmentedControl
              value={porEvento ? '' : (haySeries ? st.p : '30')}
              onChange={(val) => fijar({ p: val, ev: '' })}
              label="Periodo"
              size="sm"
            >
              <SegmentedControlItem value="24" label="24 h" isDisabled={!haySeries} />
              <SegmentedControlItem value="7" label="7 días" isDisabled={!haySeries} />
              <SegmentedControlItem value="30" label={`${dias.length} días`} />
            </SegmentedControl>

            {hayMenuFiltros ? (
              <span className={filtrosMenuActivos ? 'filtro-activo' : undefined}>
                <DropdownMenu
                  button={{
                    label: filtrosMenuActivos ? `Filtrar (${filtrosMenuActivos})` : 'Filtrar',
                    size: 'sm',
                    variant: filtrosMenuActivos ? 'primary' : 'secondary',
                  }}
                  menuWidth={210}
                  footer={
                    filtrosMenuActivos ? (
                      <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '2px 6px' }}>
                        <Button variant="ghost" size="sm" label="Limpiar filtros" onClick={limpiarFiltros} />
                      </div>
                    ) : undefined
                  }
                >
                  {FIGURAS.length > 1 ? (
                    <DropdownMenuSubMenu label={st.fig !== 'all' ? `Figura (${figTxt})` : 'Figura'} menuWidth={240}>
                      {FIGURAS.map((o) => (
                        <DropdownMenuCheckboxItem
                          key={o.valor}
                          label={o.texto}
                          value={st.fig === o.valor}
                          onChange={() => fijar({ fig: o.valor })}
                        />
                      ))}
                    </DropdownMenuSubMenu>
                  ) : null}

                  {CANALES.length > 1 ? (
                    <DropdownMenuSubMenu label={canal !== 'all' ? `Canal (${canalTxt})` : 'Canal'} menuWidth={220}>
                      {CANALES.map((o) => (
                        <DropdownMenuCheckboxItem
                          key={o.valor}
                          label={o.texto}
                          value={canal === o.valor}
                          onChange={() => fijar({ can: o.valor })}
                        />
                      ))}
                    </DropdownMenuSubMenu>
                  ) : null}

                  {d.eventos.length && haySeries ? (
                    <DropdownMenuSubMenu label={evento ? 'Evento (1)' : 'Evento'} menuWidth={260}>
                      {EVENTOS.length ? (
                        EVENTOS.map((o) => (
                          <DropdownMenuCheckboxItem
                            key={o.valor || 'ninguno'}
                            label={o.texto}
                            value={(evento ? st.ev : '') === o.valor}
                            onChange={() => fijar({ ev: o.valor })}
                          />
                        ))
                      ) : (
                        <DropdownMenuItem label="Sin eventos" isDisabled />
                      )}
                    </DropdownMenuSubMenu>
                  ) : null}
                </DropdownMenu>
              </span>
            ) : null}

            <span className="wana-primary-btn">
              <Button
                variant="primary"
                size="sm"
                label="Descargar reporte"
                icon={<Icono n="reportes" t={14} />}
                onClick={() => abrirDescarga('Semanal')}
              />
            </span>
          </div>
        </header>

        {/* Compact active-filters sub-bar (only when filters are active) */}
        {hayChips ? (
          <div className="t-subbar" aria-label="Filtros activos">
            {st.tema ? (
              <button type="button" className="t-chip" onClick={() => fijar({ tema: '' })} title="Quitar filtro de tema">
                <span className="t-chip-k">Tema:</span> {d.temas.get(st.tema)?.nombre ?? 'Sin nombre'} <span aria-hidden="true">×</span>
              </button>
            ) : null}
            {st.fig !== 'all' ? (
              <button type="button" className="t-chip" onClick={() => fijar({ fig: 'all' })} title="Quitar filtro de figura">
                <span className="t-chip-k">Figura:</span> {figTxt} <span aria-hidden="true">×</span>
              </button>
            ) : null}
            {canal !== 'all' ? (
              <button type="button" className="t-chip" onClick={() => fijar({ can: 'all' })} title="Quitar filtro de canal">
                <span className="t-chip-k">Canal:</span> {canalTxt} <span aria-hidden="true">×</span>
              </button>
            ) : null}
            {evento ? (
              <button type="button" className="t-chip" onClick={() => fijar({ ev: '' })} title="Quitar filtro de evento">
                <span className="t-chip-k">Evento:</span> {evento.nombre} <span aria-hidden="true">×</span>
              </button>
            ) : null}
            <Button variant="ghost" size="sm" label="Limpiar" onClick={limpiarFiltros} />
          </div>
        ) : null}

        {/* Flat 1px-bordered 4-segment horizontal telemetry strip */}
        <section className="t-telemetry" aria-label="Cifras de temas y narrativas">
          <div className="t-seg">
            <span className="t-seg-label">Temas activos</span>
            <span className="t-seg-val">{temasPrincipales.length}</span>
            <span className="t-seg-sub">
              {otros?.porcentaje != null
                ? `Más "Otros", con ${pctTxt(Math.round(otros.porcentaje))} de las menciones`
                : `${num(grand)} menciones en temas`}
            </span>
          </div>

          <div className="t-seg" aria-label="Conteo de narrativas">
            <span className="t-seg-label">Narrativas activas</span>
            <div className="t-seg-val-wrap">
              <span className="t-seg-val">{activas.length}</span>
              {emergentes.length ? (
                <Badge variant="warning" label={`${emergentes.length} ${emergentes.length === 1 ? 'emergente' : 'emergentes'}`} />
              ) : null}
            </div>
            <span className="t-seg-sub">
              {[
                propia ? `${activas.filter((n) => n.figura_id === propiaId).length} sobre ${propiaCorto}` : null,
                `${activas.filter((n) => n.figura_id && n.figura_id !== propiaId).length} sobre ${propia ? 'otras figuras' : 'figuras'}`,
                `${activas.filter((n) => !n.figura_id).length} sin figura única`,
              ].filter(Boolean).join(' · ')}
            </span>
          </div>

          <div className="t-seg">
            <span className="t-seg-label">Cobertura de narrativas</span>
            <span className="t-seg-val">{num(cobertura)}</span>
            <span className="t-seg-sub">
              menciones con narrativa · {grand ? `${Math.round((cobertura / grand) * 100)}%` : 'Sin datos'} de {num(grand)}
            </span>
          </div>

          {alza ? (
            <button type="button" className="t-seg t-seg-action" onClick={() => abrir(alza.id)}>
              <span className="t-seg-label">Mayor alza desfavorable</span>
              <div className="t-seg-val-wrap">
                <span className="t-seg-val tu">{signoPct(alza.cambio_24h)}</span>
                <span className="t-seg-sub">en 24 h</span>
              </div>
              <span className="t-seg-sub t-seg-ellipsis">
                <strong>{alza.nombre}</strong> · <span className="t-link">Ver detalle →</span>
              </span>
            </button>
          ) : (
            <div className="t-seg">
              <span className="t-seg-label">Mayor alza desfavorable</span>
              <span className="t-seg-val">—</span>
              <span className="t-seg-sub">Ninguna narrativa desfavorable creció en 24&nbsp;h</span>
            </div>
          )}
        </section>

        {/* Narrativas emergentes: flat hairline horizontal strip */}
        {emergentes.length ? (
          <section className="t-emerg" aria-label="Narrativas emergentes">
            <div className="t-sec-head">
              <div className="t-sec-title">
                <h2>Narrativas emergentes</h2>
                <span className="t-count">{emergentes.length}</span>
              </div>
              <span className="t-hint">Menos de 10 días y más del doble de su promedio de 7 días</span>
            </div>
            <div className="t-emerg-grid">
              {emergentes.map(({ n, serie, f }) => {
                const dir = DIR[n.direccion] ?? DIR['Sin dirección'];
                const a = serie ? serie.slice(-14) : [];
                const mx = maximo(a) * 1.05;
                const tema = n.tema_id ? d.temas.get(n.tema_id)?.nombre : null;
                return (
                  <button
                    type="button"
                    className="t-emerg-cell"
                    aria-label={`Narrativa emergente: ${n.nombre}`}
                    key={n.id}
                    onClick={() => abrir(n.id)}
                  >
                    <span className="t-emerg-top">
                      <span className="t-dir">
                        <StatusDot variant={dir.dot} label={dir.texto} />
                        <span>{dir.texto}</span>
                      </span>
                      {n.veces_promedio != null ? <Badge variant="warning" label={`${n.veces_promedio.toFixed(1)}× promedio`} /> : null}
                    </span>
                    <span className="t-emerg-name">{n.nombre}</span>
                    <span className="t-emerg-meta">{[tema, f.corto].filter(Boolean).join(' · ')}</span>
                    <span className="t-emerg-foot">
                      <span className="t-emerg-stat">
                        <span className="t-emerg-num">{num(n.menciones_24h)}</span>
                        <span className="t-emerg-unit">en 24 h{n.detectada_el ? ` · desde ${fecha(n.detectada_el, 'corto')}` : ''}</span>
                      </span>
                      {a.length > 1 ? (
                        <span className="cv" style={{ width: 96, height: 28 }} role="img" aria-label={`Menciones por día, últimos ${a.length} días`}>
                          <i style={{ clipPath: banda(ceros(a.length), a, 96, 22, 3, mx, 28), background: '#E7F0E8' }} />
                          <i style={{ clipPath: linea(a, 96, 22, 3, mx, 28, 1.8), background: '#285A32' }} />
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}

        {/* 2-column flat hairline grid: Temas de agenda (62%) | Evolución (38%) */}
        <div className="t-agenda-grid">
          <section className="t-col-main" aria-label="Temas de agenda">
            <header className="t-sec-head">
              <div className="t-sec-title">
                <h2>Temas de agenda</h2>
                <span className="t-count">{temasQ.datos.length}</span>
              </div>
              <span className="t-hint">
                {narrQ.datos.some((n) => n.tema_id) ? 'Haz clic en un tema para filtrar narrativas' : 'Menciones por tema en el periodo'}
              </span>
            </header>

            {temasQ.datos.length ? (
              <div className="t-table-wrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      <th>Tema</th>
                      <th className="r">Menciones</th>
                      <th className="r">%</th>
                      <th className="r" title={chLabel}>Cambio</th>
                      <th>Tendencia</th>
                      {propia ? <th>Balance · {propiaCorto}</th> : null}
                      <th>Figura líder</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filasTema.map(({ t, serie, c }) => {
                      const on = st.tema === t.id;
                      const filas = tfPorTema.get(t.id) ?? [];
                      const bal = propiaId ? filas.find((x) => x.figura_id === propiaId) : undefined;
                      const lider = t.detalle?.otros ? undefined : filas.filter((x) => x.porcentaje != null).sort((a, b) => (b.porcentaje ?? 0) - (a.porcentaje ?? 0))[0];
                      const pctV = v.completa && canal === 'all' && t.porcentaje != null ? Math.round(t.porcentaje) : c != null && grand ? Math.round((c / grand) * 100) : null;
                      const cambio = t.detalle?.otros ? null : v.completa && !porEvento ? t.cambio : cambioVentana(serie, v);
                      const ventanaCambio = v.completa ? (t.detalle?.cambio_ventana as string | undefined) : undefined;
                      const mx = serie ? maximo(serie) : 0;
                      return (
                        <tr className={on ? 'ck on' : 'ck'} key={t.id} onClick={() => fijar({ tema: on ? '' : t.id })}>
                          <td className="t-nowrap">
                            <button type="button" className="nb t-row-btn" aria-pressed={on} title={t.es_propio ? 'Tema propio de la campaña' : undefined}>
                              {t.nombre}
                            </button>
                          </td>
                          <td className="r t-num b">{c == null ? 'Sin datos' : num(c)}</td>
                          <td className="r t-num">{pctV == null ? '—' : `${pctV}%`}</td>
                          <td className="r t-num t-nowrap">
                            {cambio == null ? (t.detalle?.otros ? '' : '—') : signoPct(cambio)}
                            {ventanaCambio ? <span className="t-muted"> · {ventanaCambio}</span> : null}
                          </td>
                          <td>
                            {serie && mx ? (
                              <span className="cv" style={{ width: 56, height: 22 }} aria-hidden="true">
                                <i style={{ clipPath: linea(serie, 56, 17, 3, mx, 22, 1.5), background: '#454E48' }} />
                              </span>
                            ) : t.tendencia ? (
                              <span className="t-muted">{t.tendencia}</span>
                            ) : (
                              <span className="t-muted">—</span>
                            )}
                          </td>
                          {propia ? (
                            <td>
                              {bal && bal.favorable != null ? (
                                <div className="stack" style={{ minWidth: 68, height: 6 }} title={`${bal.favorable}% favorable · ${bal.neutral ?? 0}% neutral · ${bal.desfavorable ?? 0}% desfavorable`}>
                                  <i style={{ flex: bal.favorable, background: '#3A76C4' }} />
                                  <i style={{ flex: bal.neutral ?? 0, background: '#C5CBC6' }} />
                                  <i style={{ flex: bal.desfavorable ?? 0, background: '#D07A2D' }} />
                                </div>
                              ) : <span className="t-muted">—</span>}
                            </td>
                          ) : null}
                          <td className="t-nowrap t-num">
                            {lider ? <>{cortos.get(lider.figura_id) ?? 'Figura'} <span className="t-muted">· {pctTxt(lider.porcentaje!)}</span></> : <span className="t-muted">—</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="t-empty-inline">
                <EmptyState isCompact title="Sin temas clasificados" description="Todavía no hay temas clasificados para esta campaña." />
              </div>
            )}

            {propia && tfQ.datos.some((x) => x.favorable != null) ? (
              <div className="t-foot-legend">
                <span className="lg"><span className="d df" />Favorable</span>
                <span className="lg"><span className="d" style={{ background: '#C5CBC6' }} />Neutral</span>
                <span className="lg"><span className="d du" />Desfavorable</span>
                <span>Balance de {propiaCorto} en cada tema · {chLabel}</span>
              </div>
            ) : null}
          </section>

          <section className="t-col-side" aria-label="Evolución de los temas">
            <header className="t-sec-head">
              <h2>Evolución de los temas</h2>
              <span className="t-hint">Menciones por día</span>
            </header>
            <div className="t-evol-body">
              {pilas.length && emx ? (
                <>
                  <div className="cv" style={{ aspectRatio: '2' }} role="img" aria-label={`Menciones por día y por tema, del ${fecha(dias[0])} al ${fecha(dias[ultimo])}`}>
                    {pilas.map((p, j) => ({ p, j })).reverse().map(({ p, j }) => (
                      <i key={p.nombre} style={{ clipPath: banda(p.lo, p.hi, 300, 112, 18, emx, 150), background: G4[j] }} />
                    ))}
                    <svg viewBox="0 0 300 150" aria-hidden="true">
                      {marcasTemas.map((m) => <path key={'l' + m.x} d={`M${m.x.toFixed(1)} 14V130`} stroke="#636C66" strokeWidth="1" strokeDasharray="2 3" />)}
                      {marcasTemas.map((m) => <text key={'t' + m.x} x={m.anclaje === 'end' ? 298 : m.x} y="10" textAnchor={m.anclaje} fontSize="11" fill="#454E48">{m.texto}</text>)}
                      <text x="0" y="146" fontSize="11" fill="#636C66">{fecha(dias[0], 'corto')}</text>
                      <text x="300" y="146" textAnchor="end" fontSize="11" fill="#636C66">{fecha(dias[ultimo], 'corto')}</text>
                    </svg>
                  </div>
                  <div className="t-evol-legend">
                    {pilas.map((p, j) => <span className="lg" key={p.nombre}><span className="d" style={{ background: G4[j] }} />{p.nombre}</span>)}
                  </div>
                </>
              ) : (
                <EmptyState isCompact title="Sin serie diaria" description="No hay serie diaria de temas registrada para esta campaña." />
              )}
              {notaTemas ? <p className="t-evol-note">{notaTemas}</p> : null}
            </div>
          </section>
        </div>

        {/* Quién lidera cada tema (Heatmap) */}
        <section className="t-sec" aria-label="Quién lidera cada tema">
          <header className="t-sec-head">
            <div className="t-sec-stack">
              <h2>Quién lidera cada tema</h2>
              <span className="t-hint">
                {propias
                  ? 'De lo que publica cada figura, qué parte dedica a cada tema. Es la agenda que empuja.'
                  : 'De las menciones de cada tema, qué parte nombra a cada figura. Es la agenda que otros le asignan.'}
              </span>
            </div>
            {temasMapa.length ? (
              <SegmentedControl
                value={propias ? 'p' : 't'}
                onChange={(val) => fijar({ modo: val })}
                label="Qué se mide"
                size="sm"
              >
                <SegmentedControlItem value="t" label="Menciones de terceros" />
                <SegmentedControlItem value="p" label="Publicaciones propias" />
              </SegmentedControl>
            ) : null}
          </header>

          {temasMapa.length ? (
            <div className="t-hm-body">
              <div className="hmw">
                <table className="hm" style={{ minWidth: 760 }}>
                  <thead>
                    <tr>
                      <th>Tema</th>
                      {figsMapa.map((f) => (
                        <th key={f.figura_id} title={`${f.nombre} · ${f.relacion}`}>
                          <span className="t-hm-fig">
                            <span className="d" style={{ background: REL[f.relacion]?.color }} />
                            {cortos.get(f.figura_id)}
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {temasMapa.map((t) => {
                      const filas = tfPorTema.get(t.id) ?? [];
                      return (
                        <tr key={t.id} className={st.tema === t.id ? 'on' : ''}>
                          <td className="t-hm-tema">{t.nombre}</td>
                          {figsMapa.map((f) => {
                            const x = filas.find((y) => y.figura_id === f.figura_id);
                            const val = valorCelda(x);
                            if (val == null) return <td key={f.figura_id}><span className="hc" style={{ background: '#F1F3EF', color: '#636C66' }} title={`${f.nombre} · ${t.nombre}: sin datos`}>—</span></td>;
                            const a = Math.min(val / maxMapa, 1) * 0.86 + 0.04;
                            const tip = `${f.nombre} · ${t.nombre}: ${propias ? `${pctTxt(val)} de sus publicaciones propias` : `${pctTxt(val)} de las menciones del tema${x?.neto != null ? ` · sentimiento neto ${x.neto > 0 ? '+' : ''}${x.neto}` : ''}`}`;
                            return (
                              <td key={f.figura_id}>
                                <span
                                  className={marcada(t, x) ? 'hc fl' : 'hc'}
                                  style={{ background: `rgba(40,90,50,${a.toFixed(2)})`, color: a > 0.5 ? '#fff' : '#1B211D' }}
                                  title={tip}
                                >
                                  {pctTxt(Math.round(val))}
                                </span>
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {bandera ? (
                <div className="t-flag-strip">
                  <span className="hc fl t-flag-swatch" aria-hidden="true" />
                  <span className="t-flag-copy">
                    {propias
                      ? `${bandera.f.nombre} dedica ${pctTxt(bandera.x.porcentaje_propias!)} de sus publicaciones a ${bandera.t.nombre}, tema propio de la campaña. Hace 7 días era ${pctTxt(bandera.x.porcentaje_propias_hace_7d!)}.`
                      : `${bandera.f.nombre}, figura rival, tiene ${pctTxt(bandera.x.porcentaje!)} de las menciones de ${bandera.t.nombre}, tema propio de la campaña. Hace 7 días tenía ${pctTxt(bandera.x.porcentaje_hace_7d!)}.`}
                  </span>
                  {alertaBandera ? <Link className="t-link t-nowrap" to={`${base}/alertas?alerta=${alertaBandera.id}`}>Ver alerta →</Link> : null}
                </div>
              ) : null}

              <div className="t-hm-legend">
                {(['Propia', 'Aliada', 'Rival', 'A observar'] as const).filter((r) => figsMapa.some((f) => f.relacion === r)).map((r) => (
                  <span className="lg" key={r}><span className="d" style={{ background: REL[r].color }} />{r}</span>
                ))}
                <span>Mide conversación, no intención de voto. Pasa el cursor por una celda para ver el detalle.</span>
              </div>
            </div>
          ) : (
            <div className="t-empty-inline">
              <EmptyState isCompact title="Sin cruce por figura" description="Todavía no hay cruce de temas por figura para esta campaña." />
            </div>
          )}
        </section>

        {/* Tabla de narrativas */}
        <section className="t-sec" aria-label="Tabla de narrativas">
          <header className="t-sec-head">
            <div className="t-sec-title">
              <h2>Narrativas</h2>
              <span className="t-count">{listaNarr.length} de {narrQ.datos.length} · orden: cambio en 7 d</span>
            </div>
            <SegmentedControl
              value={TABS.some((t) => t[0] === st.tab) ? st.tab : 'all'}
              onChange={(val) => fijar({ tab: val })}
              label="Narrativas por dirección"
              size="sm"
            >
              {TABS.map(([k, l, fn]) => (
                <SegmentedControlItem key={k} value={k} label={`${l} · ${baseNarr.filter((x) => fn(x.n)).length}`} />
              ))}
            </SegmentedControl>
          </header>

          {listaNarr.length ? (
            <div className="t-table-wrap">
              <table className="t-table" style={{ minWidth: 920 }}>
                <thead>
                  <tr>
                    <th>Narrativa</th>
                    <th>Figura</th>
                    <th>Dirección</th>
                    <th>Tema</th>
                    <th className="r">Menciones</th>
                    <th className="r">Cambio 24 h · 7 d</th>
                    <th>Tendencia</th>
                  </tr>
                </thead>
                <tbody>
                  {listaNarr.map(({ n, c, f }) => {
                    const dir = DIR[n.direccion] ?? DIR['Sin dirección'];
                    const pf = pctDeFigura(n, figs);
                    const fuerte = n.direccion === 'Desfavorable' && (n.cambio_24h ?? 0) > 20;
                    return (
                      <tr className={st.n === n.id ? 'ck on' : 'ck'} key={n.id} onClick={() => abrir(n.id)}>
                        <td className="t-narr-cell">
                          <div className="t-narr-head">
                            <button type="button" className="nb t-row-btn">{n.nombre}</button>
                            {n.seguida ? <Badge variant="info" label="Seguida" /> : null}
                            {fuerte ? <Badge variant="error" label="Alza" /> : null}
                          </div>
                          {n.descripcion ? <div className="t-narr-desc">{n.descripcion}</div> : null}
                        </td>
                        <td className="t-nowrap">
                          <div className="t-cell-main">{f.corto}</div>
                          {f.rel ? <div className="t-muted">{f.rel}</div> : null}
                        </td>
                        <td className="t-nowrap">
                          <span className="t-dir">
                            <StatusDot variant={dir.dot} label={dir.texto} />
                            <span>{dir.texto}</span>
                          </span>
                        </td>
                        <td className="t-cell-main">{n.tema_id ? d.temas.get(n.tema_id)?.nombre ?? '—' : '—'}</td>
                        <td className="r t-num t-nowrap">
                          <div className="b">{c == null ? 'Sin datos' : num(c)}</div>
                          <div className="t-muted">{pf == null ? 'sin figura única' : `${pf.toFixed(1)}% de la figura`}</div>
                        </td>
                        <td className="r t-num t-nowrap">
                          {n.cambio_24h == null && n.cambio_7d == null
                            ? <span className="t-muted">—</span>
                            : <span className={fuerte ? 'b tu' : ''}>{signoPct(n.cambio_24h)} · {n.cambio_7d == null ? 'nueva' : signoPct(n.cambio_7d)}</span>}
                        </td>
                        <td className="t-nowrap">
                          {n.tendencia === 'Emergente'
                            ? <Badge variant="warning" label="Emergente" />
                            : n.tendencia
                              ? <span className="t-cell-main">{n.tendencia}</span>
                              : <span className="t-muted">—</span>}
                          {n.detectada_el ? <div className="t-muted">Desde el {fecha(n.detectada_el, 'corto')}</div> : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="t-empty-inline">
              <EmptyState
                isCompact
                title={narrQ.datos.length ? 'No hay narrativas con estos filtros' : 'Todavía no hay narrativas detectadas'}
                description={narrQ.datos.length ? 'Ajusta o limpia los filtros activos para ver otras narrativas.' : 'Las narrativas aparecerán aquí conforme se agrupen las menciones.'}
                actions={
                  narrQ.datos.length ? (
                    <Button variant="secondary" size="sm" label="Quitar filtros" onClick={() => fijar({ tema: '', fig: 'all', tab: 'all' })} />
                  ) : undefined
                }
              />
            </div>
          )}
        </section>

        <footer className="t-footnote">
          Menciones de fuentes monitoreadas. No representa toda la conversación ni la opinión de la población. Las etiquetas de narrativa describen una historia, no afirman que sea cierta. Las narrativas de otras figuras llevan etiquetas neutrales de posicionamiento.
        </footer>

        {sel ? (
          <Detalle
            n={sel} base={base} campanaId={cid} hoy={hoy} zona={campana.zona_horaria} dias={dias} serie={serN.get(sel.id)} marcas={marcasNarr}
            figs={figs} temas={d.temas} narrativas={d.narrativas} conteos={conteos} puedeEditar={puedeEditar} esCliente={esCliente}
            abrir={abrir} cerrar={cerrar}
          />
        ) : null}
      </main>
    </Carga>
  );
}
