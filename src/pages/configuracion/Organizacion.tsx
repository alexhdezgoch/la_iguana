import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import { db } from '../../lib/db';
import { corto, fecha, hora, num } from '../../lib/formato';
import { useTabla } from '../../lib/hooks';
import type { Organizacion as OrganizacionTipo } from '../../lib/tipos';
import { useAcciones } from '../../shell/Acciones';
import { useCampanas } from '../../shell/Campana';
import { useSesion } from '../../shell/Sesion';

type EstadoEjecucion = 'running' | 'completed' | 'partial' | 'failed';

/** Solo columnas operativas de pipeline_runs: nunca se muestra spend_usd ni costos de proveedores. */
interface PipelineRun {
  id: string;
  campana_id: string;
  estado: EstadoEjecucion;
  started_at: string;
  finished_at: string | null;
  received_count: number;
  inserted_count: number;
  classified_count: number;
  errors: Record<string, unknown> | null;
}

const ESTADO_RUN: Record<EstadoEjecucion, { variant: 'success' | 'warning' | 'neutral' | 'error'; label: string }> = {
  completed: { variant: 'success', label: 'Completada' },
  partial: { variant: 'warning', label: 'Parcial' },
  running: { variant: 'neutral', label: 'En curso' },
  failed: { variant: 'error', label: 'Con error' },
};

const PLATAFORMA_LABEL: Record<string, string> = {
  x: 'X',
  twitter: 'X',
  instagram: 'Instagram',
  tiktok: 'TikTok',
  facebook: 'Facebook',
  youtube: 'YouTube',
  reddit: 'Reddit',
  telegram: 'Telegram',
  news: 'Medios',
  gnews: 'Medios',
  noticias: 'Medios',
  web: 'Web',
};

function nombrePlataforma(clave: string): string {
  const k = clave.trim().toLowerCase();
  return PLATAFORMA_LABEL[k] ?? clave;
}

function textoErrorValor(val: unknown): string {
  if (typeof val === 'string') return val.trim();
  if (val && typeof val === 'object') {
    const o = val as Record<string, unknown>;
    if (typeof o.message === 'string' && o.message.trim()) return o.message.trim();
    if (typeof o.error === 'string' && o.error.trim()) return o.error.trim();
    if (typeof o.detail === 'string' && o.detail.trim()) return o.detail.trim();
  }
  return 'fallo en la consulta';
}

function resumenErrores(errors: Record<string, unknown> | null | undefined): string {
  if (!errors || typeof errors !== 'object') return 'Sin errores';
  const entradas = Object.entries(errors).filter(([, v]) => v != null && v !== '' && v !== false);
  if (entradas.length === 0) return 'Sin errores';
  return entradas
    .map(([plat, val]) => {
      const detalle = textoErrorValor(val);
      const cortoDetalle = detalle.length > 90 ? `${detalle.slice(0, 87)}…` : detalle;
      return `${nombrePlataforma(plat)}: ${cortoDetalle}`;
    })
    .join(' · ');
}

function duracionRun(startedAt: string, finishedAt: string | null): string {
  if (!finishedAt) return 'En curso';
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const seg = Math.round(ms / 1000);
  if (seg < 60) return `${seg} s`;
  const min = Math.floor(seg / 60);
  const resto = seg % 60;
  return resto > 0 ? `${min} min ${resto} s` : `${min} min`;
}

export function Organizacion() {
  const { org, persona } = useSesion();
  const { campanas } = useCampanas();
  const { aviso } = useAcciones();

  const esAdmin = persona?.rol_org === 'admin';

  const [nombre, setNombre] = useState(org?.nombre ?? '');
  const [inicialesTxt, setInicialesTxt] = useState(org?.iniciales ?? '');
  const [guardado, setGuardado] = useState({
    nombre: org?.nombre ?? '',
    iniciales: org?.iniciales ?? '',
  });
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState<string | null>(null);

  useEffect(() => {
    if (!org) return;
    const base = { nombre: org.nombre, iniciales: org.iniciales ?? '' };
    setNombre(base.nombre);
    setInicialesTxt(base.iniciales);
    setGuardado(base);
  }, [org]);

  const campanaIds = useMemo(() => campanas.map((c) => c.id), [campanas]);
  const campanasPorId = useMemo(() => new Map(campanas.map((c) => [c.id, c])), [campanas]);

  const runs = useTabla<PipelineRun>(
    'pipeline_runs',
    campanaIds.length > 0
      ? { eq: { campana_id: campanaIds }, orden: [['started_at', 'desc']], limite: 10 }
      : undefined,
    campanaIds.length > 0,
  );

  const sinCambios =
    nombre.trim() === guardado.nombre.trim() &&
    inicialesTxt.trim() === guardado.iniciales.trim();

  async function guardarOrg(e: FormEvent) {
    e.preventDefault();
    if (!org || !esAdmin) return;

    const nombreLimpio = nombre.trim();
    const inicialesLimpias = inicialesTxt.trim() ? inicialesTxt.trim().toUpperCase().slice(0, 4) : null;

    if (!nombreLimpio) {
      setErrorForm('El nombre de la organización no puede quedar vacío.');
      return;
    }

    setErrorForm(null);
    setGuardando(true);
    try {
      await db.cambiar<OrganizacionTipo>('organizaciones', org.id, {
        nombre: nombreLimpio,
        iniciales: inicialesLimpias,
      });
      setNombre(nombreLimpio);
      setInicialesTxt(inicialesLimpias ?? '');
      setGuardado({ nombre: nombreLimpio, iniciales: inicialesLimpias ?? '' });
      aviso('Datos de la organización actualizados.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorForm(msg);
      aviso(msg);
    } finally {
      setGuardando(false);
    }
  }

  if (!org) return null;

  return (
    <div className="cfg-stack">
      <section className="cfg-sec" aria-label="Datos de la organización">
        <div className="cfg-sec-head">
          <div>
            <h2 className="cfg-sec-title">Organización</h2>
            <p className="cfg-sec-sub">Nombre e iniciales visibles en la consola y en los reportes.</p>
          </div>
        </div>

        <form className="cfg-form" onSubmit={guardarOrg}>
          <div className="cfg-form-grid">
            <TextInput
              size="sm"
              label="Nombre"
              isRequired
              width="100%"
              value={nombre}
              isDisabled={!esAdmin || guardando}
              onChange={(v) => setNombre(v)}
              placeholder="Nombre de la organización"
            />
            <TextInput
              size="sm"
              label="Iniciales"
              width="100%"
              value={inicialesTxt}
              isDisabled={!esAdmin || guardando}
              onChange={(v) => setInicialesTxt(v)}
              placeholder="Ej. LI"
            />
          </div>

          {errorForm ? (
            <p className="cfg-err" role="alert">
              {errorForm}
            </p>
          ) : null}

          {esAdmin ? (
            <div className="cfg-form-acts">
              <span className="wana-primary-btn">
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  label="Guardar cambios"
                  isLoading={guardando}
                  isDisabled={guardando || sinCambios || !nombre.trim()}
                />
              </span>
            </div>
          ) : (
            <p className="cfg-note">
              Solo quienes administran la organización pueden modificar el nombre o las iniciales.
            </p>
          )}
        </form>
      </section>

      <Divider />

      <section className="cfg-sec" aria-label="Estado de recolección">
        <div className="cfg-sec-head">
          <div>
            <h2 className="cfg-sec-title">Estado de recolección</h2>
            <p className="cfg-sec-sub">Últimas 10 ejecuciones de recolección y clasificación de menciones.</p>
          </div>
        </div>

        {runs.error ? (
          <p className="cfg-err" role="alert">
            No se pudo cargar el historial de recolección: {runs.error}
          </p>
        ) : runs.cargando && campanaIds.length > 0 ? (
          <div className="cfg-loading" aria-busy="true">
            Cargando ejecuciones…
          </div>
        ) : runs.datos.length === 0 ? (
          <div className="cfg-empty">
            <EmptyState
              isCompact
              title="Sin ejecuciones recientes"
              description="Cuando el sistema recolecte menciones para las campañas de esta organización, el estado aparecerá aquí."
            />
          </div>
        ) : (
          <div className="cfg-table-wrap">
            <table className="cfg-table">
              <thead>
                <tr>
                  <th scope="col">Campaña</th>
                  <th scope="col">Estado</th>
                  <th scope="col">Inicio</th>
                  <th scope="col">Duración</th>
                  <th scope="col" className="r">Recibidas</th>
                  <th scope="col" className="r">Nuevas</th>
                  <th scope="col" className="r">Clasificadas</th>
                  <th scope="col">Incidencias</th>
                </tr>
              </thead>
              <tbody>
                {runs.datos.map((run) => {
                  const camp = campanasPorId.get(run.campana_id);
                  const est = ESTADO_RUN[run.estado] ?? { variant: 'neutral' as const, label: run.estado };
                  const incidencias = resumenErrores(run.errors);
                  const inicioTxt = `${fecha(run.started_at, 'corto')}, ${hora(run.started_at)}`;

                  return (
                    <tr key={run.id}>
                      <td>
                        <span className="cfg-cell-strong">{camp ? corto(camp) : run.campana_id}</span>
                      </td>
                      <td>
                        <span className="cfg-status">
                          <StatusDot variant={est.variant} label={est.label} />
                          <span>{est.label}</span>
                        </span>
                      </td>
                      <td className="cfg-cell-val">{inicioTxt}</td>
                      <td className="cfg-cell-val">{duracionRun(run.started_at, run.finished_at)}</td>
                      <td className="cfg-cell-val r">{num(run.received_count)}</td>
                      <td className="cfg-cell-val r">{num(run.inserted_count)}</td>
                      <td className="cfg-cell-val r">{num(run.classified_count)}</td>
                      <td>
                        <span className={incidencias === 'Sin errores' ? 'cfg-cell-sub' : 'cfg-err-inline'}>
                          {incidencias}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
