// Un envío del historial: la copia guardada del documento (reporte_envios.contenido) y su estado de entrega.
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { hoyDe, useCampana, useRol } from '../../shell/Campana';
import { useSesion } from '../../shell/Sesion';
import { useAcciones } from '../../shell/Acciones';
import { useNombres, useTabla } from '../../lib/hooks';
import type { Persona, Reporte, ReporteEnvio } from '../../lib/tipos';
import { Documento, imprimir, paginas } from '../../lib/reportes/DocumentoVista';
import type { Contenido } from '../../lib/reportes/documento';
import { sinRevisar } from '../../lib/reportes/redaccion-nucleo';
import { COLA, armarDocumento, marcaDe, momento, periodoEnvio, pieDe } from './util';
import { PanelRevision, useRevision } from './Revision';

const DOT_ENVIO: Record<string, 'success' | 'warning' | 'error' | 'neutral'> = {
  Entregado: 'success',
  Enviado: 'success',
  'Envío parcial': 'warning',
  'En revisión': 'warning',
  'Pendiente de envío': 'warning',
  Borrador: 'neutral',
  Fallido: 'error',
};

export function VerEnvio({ envio, reporte, volver, editar, aprobar, reenviar, ocupado }: {
  envio: ReporteEnvio | null; reporte: Reporte | null; volver: () => void; editar: (id: string) => void;
  aprobar: (e: ReporteEnvio) => Promise<void>; reenviar: (e: ReporteEnvio) => Promise<void>; ocupado: string | null;
}) {
  const campana = useCampana();
  const hoy = hoyDe(campana);
  const zona = campana.zona_horaria;
  const { puedeEditar } = useRol();
  const { org, persona } = useSesion();
  const { aviso } = useAcciones();
  const personas = useTabla<Persona>('personas', { eq: { org_id: campana.org_id } });
  // Cliente no lee personas: quien aprobó sale de v_personas_campana.
  const { nombres } = useNombres();
  const rev = useRevision(envio, { puedeEditar, personaId: persona?.id ?? null, armar: reporte ? () => armarDocumento(reporte, { campana, hoy }) : null });

  const atras = (
    <Button
      variant="ghost"
      size="sm"
      label="Reportes"
      icon={<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>}
      onClick={volver}
    />
  );

  if (!envio) {
    return (
      <main className="page pg-reportes">
        <header className="rep-bar">
          <div className="rep-bar-left">{atras}</div>
        </header>
        <div className="rep-empty">
          <EmptyState
            title="Envío no disponible"
            description="Puede que se haya borrado o que tu rol no lo vea."
            actions={<Button variant="secondary" size="sm" label="Volver a reportes" onClick={volver} />}
          />
        </div>
      </main>
    );
  }

  const contenido: Contenido = rev.local;
  const faltan = sinRevisar(contenido);
  const conDoc = !!contenido?.secciones?.length;
  const pags = conDoc ? paginas(contenido) : [];
  const marca = marcaDe(contenido?.marca, campana, org);
  const pie = pieDe(contenido?.marca, reporte?.extra?.confidencial !== false, campana, org);
  const aprobo = personas.datos.find((p) => p.id === envio.aprobado_por)?.nombre ?? (envio.aprobado_por ? nombres.get(envio.aprobado_por)?.nombre_corto : undefined);
  const facts: Array<[string, string]> = [
    ['Periodo', periodoEnvio(envio.periodo_inicio, envio.periodo_fin, zona)],
    ['Generado', momento(envio.generado_en, hoy, zona)],
    ['Enviado', envio.enviado_en ? momento(envio.enviado_en, hoy, zona) : envio.estado === 'Pendiente de envío' ? 'En cola, sin enviar' : 'Sin enviar'],
    ['Entregados', `${envio.entregados ?? 0} de ${envio.destinatarios ?? 0}`],
  ];
  if (aprobo) facts.push(['Aprobado por', aprobo]);
  if (envio.extra?.nota) facts.push(['Nota', envio.extra.nota]);
  const bloqueado = rev.abierto && (!conDoc || faltan.length > 0 || rev.sucias.size > 0 || !!rev.redactando);
  const accion = !puedeEditar ? null
    : envio.estado === 'En revisión' ? { t: faltan.length ? `Aprobar (faltan ${faltan.length})` : 'Aprobar', f: () => aprobar(envio) }
      : envio.estado === 'Borrador' ? { t: faltan.length ? `Poner en cola (faltan ${faltan.length})` : 'Poner en cola', f: () => aprobar(envio) }
        : envio.estado === 'Pendiente de envío' ? null
          : { t: 'Volver a poner en cola', f: () => reenviar(envio) };

  return (
    <main className="page pg-reportes">
      <header className="rep-bar">
        <div className="rep-bar-left">
          {atras}
          <span className="rep-dot-sep">/</span>
          <h1 className="rep-h1">{envio.titulo ?? reporte?.nombre ?? 'Reporte'}</h1>
          <span className="rep-pulse">
            {reporte?.tipo ?? 'Reporte'}
            <span className="rep-dot-sep">·</span>
            {conDoc ? `${pags.length} ${pags.length === 1 ? 'página' : 'páginas'}` : 'sin copia del documento'}
          </span>
        </div>

        <div className="rep-bar-right">
          {conDoc ? (
            <Button
              variant="secondary"
              size="sm"
              label="Descargar PDF"
              icon={<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" /></svg>}
              onClick={() => { if (!imprimir({ contenido, marca, pie })) aviso('El navegador bloqueó la ventana de impresión. Permite ventanas emergentes para este sitio.'); }}
            />
          ) : null}
          {accion ? (
            <span className="wana-primary-btn">
              <Button variant="primary" size="sm" label={accion.t} isDisabled={!!ocupado || bloqueado} onClick={accion.f} />
            </span>
          ) : null}
        </div>
      </header>

      <div className="rep-envio-grid">
        <aside className="rep-pane rep-pane-left" aria-label="Detalle del envío">
          <div className="rep-pane-head">
            <h2 className="rep-pane-title">Envío</h2>
            {envio.estado === 'Pendiente de envío' ? (
              <Badge variant="warning" label="Pendiente de envío" />
            ) : (
              <span className="rep-status">
                <StatusDot variant={DOT_ENVIO[envio.estado] ?? 'neutral'} label={envio.estado} />
                <span>{envio.estado}</span>
              </span>
            )}
          </div>

          <dl className="rep-kv">
            {facts.map(([l, v]) => (
              <div className="rep-kv-row" key={l}>
                <dt>{l}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>

          {envio.estado === 'Pendiente de envío' ? <p className="rep-note">{COLA}</p> : null}

          {conDoc && contenido.secciones!.some((s) => s.ia) ? (
            <>
              <Divider />
              <PanelRevision r={rev} editable={puedeEditar && rev.abierto} />
            </>
          ) : null}

          {conDoc ? (
            <>
              <Divider />
              <div className="rep-pane-sec">
                <h2 className="rep-pane-title">Secciones</h2>
                <ol className="secs">{contenido.secciones!.map((s) => <li key={s.id}>{s.titulo}</li>)}</ol>
              </div>
            </>
          ) : null}

          {reporte ? (
            <>
              <Divider />
              <div>
                <Button variant="secondary" size="sm" label={puedeEditar ? 'Editar el reporte' : 'Ver el reporte'} onClick={() => editar(reporte.id)} />
              </div>
            </>
          ) : null}
        </aside>

        <section className="rep-pv" aria-label={envio.enviado_en ? 'Documento enviado' : 'Copia guardada del documento'}>
          {conDoc ? <Documento contenido={contenido} marca={marca} pie={pie} /> : (
            <div className="rep-empty">
              <EmptyState
                isCompact
                title={rev.redactando ? 'Armando el documento…' : 'Sin copia guardada'}
                description={rev.redactando ? 'Se arma con los datos de hoy y luego la IA redacta el análisis.' : 'Este envío no guardó una copia del documento.'}
              />
            </div>
          )}
          {conDoc ? <p className="mu" style={{ textAlign: 'center', maxWidth: 560 }}>Copia guardada del documento tal como se generó.</p> : null}
        </section>
      </div>
    </main>
  );
}
