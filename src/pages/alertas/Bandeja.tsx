// Bandeja de triage a pantalla completa: subbar de estado + filtros + split pane lista/detalle.
// Estado en URL: ?filtro=&sev=&fig=&mias=1&alerta=<id>.
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuSubMenu } from '@astryxdesign/core/DropdownMenu';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import type { Alerta, Campana, Persona } from '../../lib/tipos';
import { CUMPLE, FILTROS, momento, ordenarAlertas, plural, vencida, type Filtro } from './comun';
import { Detalle, type Contexto } from './Detalle';

const VISTAS_PRINCIPALES: Filtro[] = ['Abiertas', 'Pospuestas', 'Cerradas'];
const SEVS = ['Alta', 'Media', 'Baja'] as const;
const SEV_DOT: Record<string, 'error' | 'warning' | 'neutral'> = {
  Alta: 'error',
  Media: 'warning',
  Baja: 'neutral',
};

export function Bandeja({ alertas, campana, cx, responsables, yo, puedeEditar, esCliente }: {
  alertas: Alerta[]; campana: Campana; cx: Contexto; responsables: Persona[]; yo: Persona | null; puedeEditar: boolean; esCliente: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const filtroParam = params.get('filtro') ?? '';
  const filtro: Filtro = (FILTROS as string[]).includes(filtroParam) ? (filtroParam as Filtro) : 'Abiertas';
  const sev = (SEVS as readonly string[]).includes(params.get('sev') ?? '') ? params.get('sev')! : null;
  const figId = params.get('fig') || null;
  const mias = params.get('mias') === '1' && !!yo && puedeEditar;
  const elegida = params.get('alerta');
  // La alerta recién cambiada sigue a la vista aunque ya no cumpla el filtro, hasta que cambie el filtro.
  const [fija, setFija] = useState<string | null>(null);

  const cambiar = (p: Record<string, string | null>, conservarAlerta = false) => {
    const n = new URLSearchParams(params);
    for (const [k, v] of Object.entries(p)) if (v == null) n.delete(k); else n.set(k, v);
    if (!conservarAlerta && !('alerta' in p)) n.delete('alerta');
    setParams(n, { replace: true });
    setFija(null);
  };

  const ordenadas = useMemo(() => ordenarAlertas(alertas), [alertas]);
  const cuenta = (f: (a: Alerta) => boolean) => alertas.filter(f).length;
  const nMias = yo ? cuenta((a) => CUMPLE[filtro](a) && a.responsable_id === yo.id) : 0;

  const figurasEnAlertas = useMemo(() => {
    const ids = [...new Set(alertas.map((a) => a.figura_id).filter((id): id is string => !!id))];
    return ids
      .map((id) => ({
        id,
        nombre: cx.figuras.get(id)?.nombre ?? id,
        cuenta: alertas.filter((a) => CUMPLE[filtro](a) && a.figura_id === id).length,
      }))
      .sort((a, b) => b.cuenta - a.cuenta || a.nombre.localeCompare(b.nombre));
  }, [alertas, cx.figuras, filtro]);

  const visible = (a: Alerta) =>
    CUMPLE[filtro](a)
    && (!sev || a.severidad === sev)
    && (!figId || a.figura_id === figId)
    && (!mias || a.responsable_id === yo?.id);

  // La alerta del enlace (?alerta=) y la recién cambiada se muestran aunque el filtro no las incluya.
  const items = ordenadas.filter((a) => visible(a) || a.id === fija || a.id === elegida);
  const sel = items.find((a) => a.id === elegida) ?? items[0] ?? null;

  const filtroSubEstado = filtro === 'Nuevas' || filtro === 'En revisión';
  const segValor = filtroSubEstado ? 'Abiertas' : filtro;
  const totalFiltros = (sev ? 1 : 0) + (figId ? 1 : 0) + (mias ? 1 : 0) + (filtroSubEstado ? 1 : 0);
  const limpiarFiltros = () => cambiar({ sev: null, fig: null, mias: null, ...(filtroSubEstado ? { filtro: null } : {}) });

  return (
    <>
      <div className="al-subbar">
        <SegmentedControl
          value={segValor}
          onChange={(v) => cambiar({ filtro: v === 'Abiertas' ? null : v })}
          label="Filtrar alertas por estado"
          size="sm"
        >
          {VISTAS_PRINCIPALES.map((v) => (
            <SegmentedControlItem key={v} value={v} label={`${v} · ${cuenta(CUMPLE[v])}`} />
          ))}
        </SegmentedControl>

        {totalFiltros > 0 ? (
          <div className="al-chips" aria-label="Filtros activos">
            {filtroSubEstado ? (
              <button type="button" className="al-chip" onClick={() => cambiar({ filtro: null })} title="Quitar filtro">
                <span className="mu">Estado:</span> {filtro} <span aria-hidden="true">×</span>
              </button>
            ) : null}
            {sev ? (
              <button type="button" className="al-chip" onClick={() => cambiar({ sev: null })} title="Quitar filtro">
                <span className="mu">Severidad:</span> {sev} <span aria-hidden="true">×</span>
              </button>
            ) : null}
            {figId ? (
              <button type="button" className="al-chip" onClick={() => cambiar({ fig: null })} title="Quitar filtro">
                <span className="mu">Figura:</span> {cx.figuras.get(figId)?.nombre ?? figId} <span aria-hidden="true">×</span>
              </button>
            ) : null}
            {mias ? (
              <button type="button" className="al-chip" onClick={() => cambiar({ mias: null })} title="Quitar filtro">
                Asignadas a mí <span aria-hidden="true">×</span>
              </button>
            ) : null}
            <Button variant="ghost" size="sm" label="Limpiar" onClick={limpiarFiltros} />
          </div>
        ) : null}

        <div className="al-subbar-right">
          <span className={totalFiltros ? 'filtro-activo' : undefined}>
            <DropdownMenu
              button={{
                label: totalFiltros ? `Filtrar (${totalFiltros})` : 'Filtrar',
                size: 'sm',
                variant: totalFiltros ? 'primary' : 'secondary',
              }}
              menuWidth={210}
              footer={totalFiltros ? (
                <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '2px 6px' }}>
                  <Button variant="ghost" size="sm" label="Limpiar filtros" onClick={limpiarFiltros} />
                </div>
              ) : undefined}
            >
              <DropdownMenuSubMenu label={sev ? `Severidad (1)` : 'Severidad'} menuWidth={200}>
                {SEVS.map((s) => (
                  <DropdownMenuCheckboxItem
                    key={s}
                    label={s}
                    value={sev === s}
                    onChange={(checked) => cambiar({ sev: checked ? s : null })}
                    endContent={<span className="mu">{cuenta((a) => CUMPLE[filtro](a) && a.severidad === s)}</span>}
                  />
                ))}
              </DropdownMenuSubMenu>

              <DropdownMenuSubMenu label={figId ? 'Figura (1)' : 'Figura'} menuWidth={240}>
                {figurasEnAlertas.length ? (
                  figurasEnAlertas.map((f) => (
                    <DropdownMenuCheckboxItem
                      key={f.id}
                      label={f.nombre}
                      value={figId === f.id}
                      onChange={(checked) => cambiar({ fig: checked ? f.id : null })}
                      endContent={<span className="mu">{f.cuenta}</span>}
                    />
                  ))
                ) : (
                  <DropdownMenuItem label="Sin figuras" isDisabled />
                )}
              </DropdownMenuSubMenu>

              {yo && puedeEditar ? (
                <DropdownMenuCheckboxItem
                  label="Asignadas a mí"
                  value={mias}
                  onChange={(checked) => cambiar({ mias: checked ? '1' : null })}
                  endContent={<span className="mu">{nMias}</span>}
                />
              ) : null}
            </DropdownMenu>
          </span>
        </div>
      </div>

      <div className="al-split">
        <section className="al-list" aria-label="Lista de alertas">
          {items.map((a) => {
            const fig = a.figura_id ? cx.figuras.get(a.figura_id) : undefined;
            const tema = !fig && a.tema_id ? cx.temas.get(a.tema_id) : undefined;
            const esVencida = vencida(a, campana);
            return (
              <button
                key={a.id}
                type="button"
                className={a.estado === 'Nueva' ? 'al-row is-new' : 'al-row'}
                aria-pressed={sel?.id === a.id}
                onClick={() => {
                  cambiar({ alerta: a.id }, true);
                  setFija(fija);
                  if (window.innerWidth < 920) {
                    window.setTimeout(() => document.querySelector('.pg-alertas .al-detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
                  }
                }}
              >
                <div className="al-row-l1">
                  <StatusDot variant={SEV_DOT[a.severidad] ?? 'neutral'} label={`Severidad ${a.severidad.toLowerCase()}`} />
                  <span className="al-row-fig">{fig ? fig.nombre : tema ? `Tema: ${tema.nombre}` : 'Sin figura'}</span>
                  {a.tipo ? <span className="al-row-tipo">· {a.tipo}</span> : null}
                  <span className="al-row-time">{momento(a.detectada_en, campana)}</span>
                </div>
                <div className="al-row-l2">
                  <span className="al-row-title">{a.texto}</span>
                  {a.severidad === 'Alta' ? <Badge variant="error" label="Alta" /> : null}
                  {a.estado === 'Nueva' ? <Badge variant="warning" label="Nueva" /> : null}
                  {esVencida ? <Badge variant="error" label="Vencida" /> : null}
                  {a.estado !== 'Nueva' && !esVencida ? <span className="al-row-st">{a.estado}</span> : null}
                </div>
              </button>
            );
          })}

          {!items.length ? (
            <div className="al-empty">
              <EmptyState
                isCompact
                title="Sin alertas en esta vista"
                description={totalFiltros ? 'Quita un filtro para ver otras alertas.' : 'No hay alertas en este estado.'}
                actions={totalFiltros ? <Button variant="secondary" size="sm" label="Limpiar filtros" onClick={limpiarFiltros} /> : undefined}
              />
            </div>
          ) : null}

          <footer className="al-list-foot">
            <span>{plural(items.length, 'alerta', 'alertas')} · ordenadas por severidad</span>
            <span>Repeticiones en 24 h se agrupan</span>
          </footer>
        </section>

        <section className="al-detail" aria-label="Detalle de la alerta">
          {sel ? (
            <Detalle
              key={sel.id}
              alerta={sel}
              campana={campana}
              cx={cx}
              responsables={responsables}
              yo={yo}
              puedeEditar={puedeEditar}
              esCliente={esCliente}
              alCambiar={(id) => { if (elegida !== id) cambiar({ alerta: id }, true); setFija(id); }}
            />
          ) : (
            <div className="al-empty">
              <EmptyState
                isCompact
                title="Nada por atender"
                description="No quedan alertas en esta vista. Cambia el filtro para ver otras."
              />
            </div>
          )}
        </section>
      </div>
    </>
  );
}
