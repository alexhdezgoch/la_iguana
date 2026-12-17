// Reportes de una campaña: programados, historial de envíos y plantillas, más el editor y la vista de un envío.
// El envío por correo es de la fase 2: "Poner en cola", "Aprobar" y "Volver a poner en cola" dejan la fila en reporte_envios
// con estado 'Pendiente de envío' y la interfaz lo dice así. Nunca se marca nada como enviado.
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuSubMenu } from '@astryxdesign/core/DropdownMenu';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { hoyDe, useCampana, usePagina, useRol } from '../shell/Campana';
import { useSesion } from '../shell/Sesion';
import { useAcciones } from '../shell/Acciones';
import { Carga } from '../shell/Estados';
import { Icono } from '../shell/Iconos';
import { useTabla } from '../lib/hooks';
import { db } from '../lib/db';
import { diaEn, fecha, rango } from '../lib/formato';
import type { Evento, Persona, Reporte, ReporteEnvio, ReportePlantilla } from '../lib/tipos';
import { Editor } from './reportes/Editor';
import { VerEnvio } from './reportes/VerEnvio';
import type { Contenido, SeccionCfg } from '../lib/reportes/documento';
import { listoParaAprobar, sinRevisar } from '../lib/reportes/redaccion-nucleo';
import { COLA, aLas, descripcionDe, enDias, gmt, listasDe, momento, nombreDest, periodoEnvio, ponerEnCola, resumenDest } from './reportes/util';
import './Reportes.css';

const ORDEN_ESTADOS = ['Pendiente de envío', 'En revisión', 'Borrador', 'Entregado', 'Envío parcial', 'Fallido'];
const ABIERTOS = ['Pendiente de envío', 'En revisión', 'Borrador'];
const TIPO_CORTO: Record<string, string> = { 'Semanal de narrativas': 'Semanal' };

const DOT_ENVIO: Record<string, 'success' | 'warning' | 'error' | 'neutral'> = {
  Entregado: 'success',
  Enviado: 'success',
  'Envío parcial': 'warning',
  'En revisión': 'warning',
  'Pendiente de envío': 'warning',
  Borrador: 'neutral',
  Fallido: 'error',
};

export default function Reportes() {
  usePagina('Reportes');
  const campana = useCampana();
  const cid = campana.id;
  const hoy = hoyDe(campana);
  const zona = campana.zona_horaria;
  const { puedeEditar, esCliente } = useRol();
  const { persona } = useSesion();
  const { aviso, abrirDescarga } = useAcciones();
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab') ?? 'prog';
  // El cliente solo ve los reportes que ya se le entregaron (aprobados): la programación, destinatarios y plantillas son del equipo.
  const tab = esCliente ? 'hist' : rawTab === 'hist' || rawTab === 'plant' ? rawTab : 'prog';
  const ver = params.get('ver');
  const envioId = params.get('envio');
  const fTipo = params.get('ftipo') ?? 'todos';
  const fEst = params.get('festado') ?? 'todos';
  const [ocupado, setOcupado] = useState<string | null>(null);

  const reportes = useTabla<Reporte>('reportes', { eq: { campana_id: cid }, orden: 'orden' });
  const plantillas = useTabla<ReportePlantilla>('reporte_plantillas', { eq: { campana_id: cid }, orden: 'orden' });
  const envios = useTabla<ReporteEnvio>('reporte_envios', { eq: { campana_id: cid }, orden: [['generado_en', 'desc']] });
  const personas = useTabla<Persona>('personas', { eq: { org_id: campana.org_id }, orden: 'nombre' });
  const eventos = useTabla<Evento>('eventos', { eq: { campana_id: cid }, orden: 'fecha_inicio' });

  const listas = listasDe(campana);
  const ir = (cambios: Record<string, string | null>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(cambios)) { if (v == null) p.delete(k); else p.set(k, v); }
    setParams(p);
    window.scrollTo(0, 0);
  };
  const repDe = (id: string) => reportes.datos.find((r) => r.id === id) ?? null;

  async function correr(clave: string, fn: () => Promise<unknown>, ok: string, enlace?: { texto: string; a: string }) {
    setOcupado(clave);
    try { await fn(); aviso(ok, enlace); } catch (e) { aviso(e instanceof Error ? e.message : String(e)); } finally { setOcupado(null); }
  }
  // Un envío nuevo nace en revisión: se abre para que la IA redacte el análisis y el analista lo corrija.
  const enviarAhora = (r: Reporte) => correr(`env-${r.id}`, async () => { const e = await ponerEnCola(r, { campana, hoy, listas }); ir({ ver: null, plantilla: null, envio: e.id }); },
    `La IA está redactando "${r.nombre}". Corrige lo que haga falta y apruébalo.`);
  // Un paso: abre el borrador de hoy de este reporte (si ya existe) o lo crea y la IA lo redacta.
  const borradorDeHoy = (r: Reporte) => envios.datos.find((e) => e.reporte_id === r.id && (e.estado === 'En revisión' || e.estado === 'Borrador') && diaEn(e.generado_en, zona) === hoy) ?? null;
  const redactar = async (r: Reporte) => { const b = borradorDeHoy(r); if (b) ir({ ver: null, plantilla: null, envio: b.id }); else await enviarAhora(r); };
  const etiquetaRedactar = (r: Reporte) => (ocupado === `env-${r.id}` ? 'Redactando…' : borradorDeHoy(r) ? 'Abrir borrador de hoy' : 'Redactar ahora');
  const pausar = (r: Reporte) => correr(`pau-${r.id}`, () => db.cambiar('reportes', r.id, { estado: r.estado === 'Pausado' ? 'Activo' : 'Pausado' }),
    r.estado === 'Pausado' ? `"${r.nombre}" vuelve a estar activo.` : `"${r.nombre}" quedó en pausa.`);
  const aprobar = (e: ReporteEnvio) => correr(`apr-${e.id}`, async () => {
    const c = e.contenido as Contenido;
    if (!c?.secciones?.length) throw new Error('Este envío todavía no tiene documento. Ábrelo con "Revisar" para armarlo y revisar el análisis.');
    const faltan = sinRevisar(c);
    if (faltan.length) throw new Error(`Falta revisar: ${faltan.map((s) => s.titulo).join(', ')}. Ábrelo con "Revisar".`);
    await db.cambiar('reporte_envios', e.id, { estado: 'Pendiente de envío', aprobado_por: persona?.id ?? null, extra: { ...e.extra, nota: 'Aprobado, en cola de envío' } });
  }, `Aprobado. ${COLA}`);
  const reenviar = (e: ReporteEnvio) => correr(`ree-${e.id}`, () => db.crear('reporte_envios', {
    campana_id: cid, reporte_id: e.reporte_id, titulo: `${e.titulo ?? 'Reporte'} · reenvío`, periodo_inicio: e.periodo_inicio, periodo_fin: e.periodo_fin,
    estado: 'En revisión', destinatarios: e.estado === 'Entregado' ? e.destinatarios : Math.max(0, (e.destinatarios ?? 0) - (e.entregados ?? 0)), entregados: 0,
    contenido: e.contenido, extra: { reenvio_de: e.id, nota: e.estado === 'Entregado' ? 'Reenvío a todos, en revisión' : 'Reenvío a quienes no lo recibieron, en revisión', origen: 'manual', pedido_por: persona?.id ?? null },
  }), 'Reenvío en revisión: apruébalo para ponerlo en cola.');
  const sacarDeCola = (e: ReporteEnvio) => correr(`sac-${e.id}`, () => db.cambiar('reporte_envios', e.id, { estado: 'Borrador', extra: { ...e.extra, nota: 'Sacado de la cola' } }), 'Quedó como borrador, fuera de la cola.');

  // ---------- editor y vista de un envío ----------
  if (ver) {
    const rep = ver === 'nuevo' ? null : repDe(ver);
    if (ver !== 'nuevo' && !rep && !reportes.cargando) {
      return (
        <main className="page pg-reportes">
          <div className="rep-empty">
            <EmptyState
              title="Este reporte no está disponible"
              description="Puede que se haya borrado o que tu rol no tenga acceso."
              actions={<Button variant="secondary" size="sm" label="Volver a reportes" onClick={() => ir({ ver: null, plantilla: null })} />}
            />
          </div>
        </main>
      );
    }
    return (
      <Carga estados={[reportes, plantillas, personas, eventos, envios]}>
        <Editor
          key={ver + (params.get('plantilla') ?? '')}
          reporte={rep}
          plantilla={plantillas.datos.find((p) => p.id === params.get('plantilla')) ?? null}
          plantillas={plantillas.datos}
          reportes={reportes.datos}
          personas={personas.datos}
          eventos={eventos.datos}
          volver={() => ir({ ver: null, plantilla: null })}
          abrir={(id) => ir({ ver: id, plantilla: null })}
          enviarAhora={redactar}
          etiquetaRedactar={etiquetaRedactar}
          ocupado={ocupado}
        />
      </Carga>
    );
  }
  if (envioId) {
    return (
      <Carga estados={[reportes, envios]}>
        <VerEnvio
          key={envioId}
          envio={envios.datos.find((e) => e.id === envioId) ?? null}
          reporte={repDe(envios.datos.find((e) => e.id === envioId)?.reporte_id ?? '')}
          volver={() => ir({ envio: null })}
          editar={(id) => ir({ envio: null, ver: id })}
          aprobar={aprobar} reenviar={reenviar} ocupado={ocupado}
        />
      </Carga>
    );
  }

  // ---------- programados ----------
  const enRevision = envios.datos.filter((e) => e.estado === 'En revisión');
  const proximosBorradores = reportes.datos.filter((r) => r.estado === 'Activo' && r.extra?.borrador_hora && r.proximo_envio);
  const vacia = !reportes.datos.length;
  const programados = reportes.datos.filter((r) => r.frecuencia !== 'Una vez');
  const aPedido = reportes.datos.filter((r) => r.frecuencia === 'Una vez');
  const activosCount = reportes.datos.filter((r) => r.estado !== 'Pausado').length;

  // ---------- historial ----------
  const tipoDe = (e: ReporteEnvio) => repDe(e.reporte_id)?.tipo ?? 'Sin tipo';
  const ordenados = [...envios.datos].sort((a, b) => {
    const pa = ABIERTOS.includes(a.estado) ? 0 : 1, pb = ABIERTOS.includes(b.estado) ? 0 : 1;
    return pa - pb || b.generado_en.localeCompare(a.generado_en);
  });
  const tiposHist = [...new Set(envios.datos.map(tipoDe))];
  const estadosHist = ORDEN_ESTADOS.filter((s) => envios.datos.some((e) => e.estado === s));
  const hist = ordenados.filter((e) => (fTipo === 'todos' || tipoDe(e) === fTipo) && (fEst === 'todos' || e.estado === fEst));
  const filtrosHist = (fTipo !== 'todos' ? 1 : 0) + (fEst !== 'todos' ? 1 : 0);

  // ---------- plantillas ----------
  const metaPlantilla = (p: ReportePlantilla) => {
    const uso = reportes.datos.find((r) => r.plantilla_id === p.id && r.frecuencia !== 'Una vez' && r.estado === 'Activo');
    if (uso) {
      const h = (uso.hora ?? '').replace(/^0(\d)/, '$1');
      return uso.frecuencia === 'Diario' ? `En uso · diario ${h}` : uso.frecuencia === 'Semanal' ? `En uso · ${uso.extra?.dia ?? 'semanal'} ${h}` : 'En uso · automático';
    }
    return p.usos ? `Usada ${p.usos} ${p.usos === 1 ? 'vez' : 'veces'}` : 'Sin uso todavía';
  };

  const sub = [campana.contienda ?? campana.nombre, `zona horaria ${zona.split('/').pop()?.replace(/_/g, ' ')} (${gmt(zona, hoy)})`, fecha(hoy, 'dia') + ' de ' + hoy.slice(0, 4)].join(' · ');

  return (
    <Carga estados={[reportes, plantillas, envios, personas, eventos]}>
      <main className="page pg-reportes">
        {/* Slim 48px edge-to-edge command bar */}
        <header className="rep-bar">
          <div className="rep-bar-left">
            <h1 className="rep-h1">Reportes</h1>
            <span className="rep-pulse" title={sub}>
              {esCliente ? null : <><b>{activosCount}</b> {activosCount === 1 ? 'activo' : 'activos'}
              <span className="rep-dot-sep">·</span></>}
              <b>{envios.datos.length}</b> {envios.datos.length === 1 ? 'envío' : 'envíos'}
            </span>
          </div>

          <div className="rep-bar-right">
            {esCliente ? null : <SegmentedControl
              value={tab}
              onChange={(v) => ir({ tab: v === 'prog' ? null : v })}
              label="Secciones de reportes"
              size="sm"
            >
              <SegmentedControlItem value="prog" label={`Programados · ${reportes.datos.length}`} />
              <SegmentedControlItem value="hist" label={`Historial · ${envios.datos.length}`} />
              <SegmentedControlItem value="plant" label={`Plantillas · ${plantillas.datos.length}`} />
            </SegmentedControl>}

            {vacia ? null : (
              <Button variant="secondary" size="sm" label="Descargar ahora" onClick={() => abrirDescarga()} />
            )}
            {puedeEditar ? (
              <span className="wana-primary-btn">
                <Button
                  variant="primary"
                  size="sm"
                  label="Nuevo reporte"
                  icon={<Icono n="mas" g={2} />}
                  onClick={() => ir({ ver: 'nuevo' })}
                />
              </span>
            ) : null}
          </div>
        </header>

        {tab === 'prog' ? (
          vacia ? (
            <div className="rep-empty">
              <EmptyState
                title="Todavía no hay reportes programados"
                description={puedeEditar ? 'Programa un reporte para el equipo o el cliente: queda armado y en cola en cada fecha.' : 'Cuando el equipo programe un reporte aparecerá aquí.'}
                actions={puedeEditar ? (
                  <>
                    <span className="wana-primary-btn">
                      <Button variant="primary" size="sm" label="Crear reporte" icon={<Icono n="mas" g={2} />} onClick={() => ir({ ver: 'nuevo' })} />
                    </span>
                    {plantillas.datos.length ? (
                      <Button variant="secondary" size="sm" label="Partir de una plantilla" onClick={() => ir({ tab: 'plant' })} />
                    ) : null}
                  </>
                ) : undefined}
              />
            </div>
          ) : (
            <div className="rep-body">
              {programados.length ? (
                <section className="rep-sec" aria-label="Reportes programados">
                  <div className="rep-table-wrap">
                    <table className="rep-table">
                      <thead>
                        <tr>
                          <th scope="col">Reporte</th>
                          <th scope="col">Estado</th>
                          <th scope="col">Destinatarios</th>
                          <th scope="col">Último envío</th>
                          <th scope="col">Próximo envío</th>
                          <th scope="col">Acciones</th>
                        </tr>
                      </thead>
                      <tbody>
                        {programados.map((r) => {
                          const pausado = r.estado === 'Pausado';
                          const ultimo = envios.datos.filter((e) => e.reporte_id === r.id && e.enviado_en).sort((a, b) => (b.enviado_en ?? '').localeCompare(a.enviado_en ?? ''))[0];
                          const enCola = envios.datos.filter((e) => e.reporte_id === r.id && e.estado === 'Pendiente de envío').length;
                          const evProx = r.extra?.proximo_evento_id ? eventos.datos.find((e) => e.id === r.extra.proximo_evento_id) : null;
                          const ultimoTxt = ultimo
                            ? (ultimo.extra?.evento_id && eventos.datos.find((e) => e.id === ultimo.extra.evento_id)
                              ? `${fecha(diaEn(ultimo.enviado_en, zona), 'corto')} · ${eventos.datos.find((e) => e.id === ultimo.extra.evento_id)!.nombre}, ${ultimo.entregados ?? 0} de ${ultimo.destinatarios ?? 0}`
                              : `${momento(ultimo.enviado_en, hoy, zona)} · ${ultimo.entregados ?? 0} de ${ultimo.destinatarios ?? 0}`)
                            : r.ultimo_envio ? momento(r.ultimo_envio, hoy, zona) : 'Sin envíos todavía';
                          const proxTxt = pausado
                            ? 'En pausa, no se enviará'
                            : evProx
                              ? `${evProx.nombre}${r.proximo_envio ? ` · borrador el ${fecha(diaEn(r.proximo_envio, zona), 'corto')}` : ''}`
                              : r.proximo_envio
                                ? momento(r.proximo_envio, hoy, zona)
                                : r.frecuencia === 'Una vez' ? 'Se envía cuando lo pidas' : 'Sin programar';

                          return (
                            <tr key={r.id}>
                              <td>
                                <div className="rep-cell-main">
                                  <div className="rep-cell-title-row">
                                    <button type="button" className="rep-link-title" onClick={() => (puedeEditar ? redactar(r) : ir({ ver: r.id }))}>{r.nombre}</button>
                                    {r.requiere_aprobacion ? <Badge variant="info" label="Requiere aprobación" /> : null}
                                  </div>
                                  <span className="rep-cell-sub">{descripcionDe(r)}</span>
                                  {enCola ? (
                                    <div className="rep-queue-inline" role="status">
                                      <Badge variant="warning" label="Pendiente de envío" />
                                      <span>{enCola === 1 ? '1 envío en cola' : `${enCola} envíos en cola`}</span>
                                      <button type="button" className="lkb" onClick={() => ir({ tab: 'hist', ftipo: null, festado: 'Pendiente de envío' })}>Ver en historial</button>
                                    </div>
                                  ) : null}
                                </div>
                              </td>
                              <td>
                                <span className="rep-status">
                                  <StatusDot variant={pausado ? 'warning' : 'success'} label={pausado ? 'Pausado' : 'Activo'} />
                                  <span>{pausado ? 'Pausado' : 'Activo'}</span>
                                </span>
                              </td>
                              <td className="rep-cell-val">{resumenDest(r.destinatarios, listas, personas.datos)}</td>
                              <td className="rep-cell-val">{ultimoTxt}</td>
                              <td className="rep-cell-val">{proxTxt}</td>
                              <td>
                                <div className="rep-acts">
                                  {puedeEditar ? (
                                    <>
                                      <Button
                                        variant="secondary"
                                        size="sm"
                                        label={etiquetaRedactar(r)}
                                        isDisabled={!!ocupado}
                                        onClick={() => redactar(r)}
                                      />
                                      <Button variant="ghost" size="sm" label="Configurar" onClick={() => ir({ ver: r.id })} />
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        label={pausado ? 'Activar' : 'Pausar'}
                                        isDisabled={!!ocupado}
                                        onClick={() => pausar(r)}
                                      />
                                    </>
                                  ) : <Button variant="ghost" size="sm" label="Vista previa" onClick={() => ir({ ver: r.id })} />}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}

              {aPedido.length ? (
                <>
                  {programados.length ? <Divider /> : null}
                  <section className="rep-sec" aria-label="Reportes a pedido">
                    <div className="rep-sec-head">
                      <h2 className="rep-sec-title">A pedido</h2>
                      <span className="rep-sec-sub">Sin programación: salen cuando alguien los envía</span>
                    </div>
                    <div className="rep-list">
                      {aPedido.map((r) => {
                        const ultimo = envios.datos.filter((e) => e.reporte_id === r.id)[0];
                        const enCola = envios.datos.filter((e) => e.reporte_id === r.id && e.estado === 'Pendiente de envío').length;
                        return (
                          <div className="rep-list-row" key={r.id}>
                            <div className="rep-list-main">
                              <div className="rep-cell-title-row">
                                <button type="button" className="rep-link-title" onClick={() => (puedeEditar ? redactar(r) : ir({ ver: r.id }))}>{r.nombre}</button>
                                {r.requiere_aprobacion ? <Badge variant="info" label="Requiere aprobación" /> : null}
                                {enCola ? <Badge variant="warning" label="Pendiente de envío" /> : null}
                              </div>
                              <span className="rep-cell-sub">
                                {[r.tipo, resumenDest(r.destinatarios, listas, personas.datos), ultimo ? `último: ${ultimo.estado.toLowerCase()}, ${aLas(ultimo.generado_en, hoy, zona)}` : 'sin envíos todavía', enCola ? `${enCola} en cola` : null].filter(Boolean).join(' · ')}
                              </span>
                            </div>
                            <div className="rep-list-acts">
                              {puedeEditar ? (
                                <>
                                  <Button variant="secondary" size="sm" label={etiquetaRedactar(r)} isDisabled={!!ocupado} onClick={() => redactar(r)} />
                                  <Button variant="ghost" size="sm" label="Configurar" onClick={() => ir({ ver: r.id })} />
                                </>
                              ) : <Button variant="ghost" size="sm" label="Vista previa" onClick={() => ir({ ver: r.id })} />}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                </>
              ) : null}

              {enRevision.length || proximosBorradores.length ? (
                <>
                  <Divider />
                  <section className="rep-sec" aria-label="Borradores por aprobar">
                    <div className="rep-sec-head">
                      <h2 className="rep-sec-title">Por aprobar</h2>
                      <span className="rep-sec-sub">
                        {enRevision.length ? `${enRevision.length} ${enRevision.length === 1 ? 'borrador espera' : 'borradores esperan'} revisión` : 'Nada pendiente hoy'}
                      </span>
                    </div>
                    <div className="rep-list">
                      {enRevision.map((e) => {
                        const r = repDe(e.reporte_id);
                        const nombres = r ? (r.destinatarios as Array<{ lista?: string; persona_id?: string }>).map((d) => (d.lista ? `la lista "${listas.find((l) => l.id === d.lista)?.nombre ?? d.lista}"` : nombreDest(d, listas, personas.datos).nombre)) : [];
                        const listo = listoParaAprobar(e.contenido as Contenido);
                        const faltan = sinRevisar(e.contenido as Contenido).length;
                        const para = nombres.length ? (nombres.length > 1 ? `${nombres.slice(0, -1).join(', ')} y ${nombres[nombres.length - 1]}` : nombres[0]) : null;
                        return (
                          <div className="rep-list-row" key={e.id}>
                            <div className="rep-list-main">
                              <div className="rep-cell-title-row">
                                <button type="button" className="rep-link-title" onClick={() => ir({ envio: e.id })}>{e.titulo ?? r?.nombre}</button>
                                <span className="rep-status">
                                  <StatusDot variant="warning" label="En revisión" />
                                  <span>En revisión</span>
                                </span>
                              </div>
                              <span className="rep-cell-sub">
                                {[!e.contenido?.secciones?.length ? 'Sin documento todavía: se arma y la IA lo redacta al abrirlo.' : faltan ? `${faltan} ${faltan === 1 ? 'sección de análisis por revisar' : 'secciones de análisis por revisar'}.` : 'Análisis revisado.', para ? `Para ${para}, ${e.destinatarios ?? 0} ${e.destinatarios === 1 ? 'contacto' : 'contactos'}.` : null, e.extra?.cierra_en ? `Se cierra ${aLas(e.extra.cierra_en, hoy, zona)}.` : null, e.extra?.nota ?? null].filter(Boolean).join(' ')}
                              </span>
                            </div>
                            <div className="rep-list-acts">
                              <Button variant="secondary" size="sm" label="Revisar" onClick={() => ir({ envio: e.id })} />
                              {puedeEditar && listo ? (
                                <span className="wana-primary-btn">
                                  <Button variant="primary" size="sm" label="Aprobar" isDisabled={!!ocupado} onClick={() => aprobar(e)} />
                                </span>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                      {proximosBorradores.map((r) => (
                        <div className="rep-list-row" key={r.id}>
                          <div className="rep-list-main">
                            <span className="rep-cell-strong">{r.nombre} del {fecha(diaEn(r.proximo_envio, zona), 'dia')}</span>
                            <span className="rep-cell-sub">
                              El borrador se genera a las {String(r.extra.borrador_hora).replace(/^0/, '')}{r.extra.borrador_cierre ? ` y se cierra a las ${String(r.extra.borrador_cierre).replace(/^0/, '')}` : ''}.
                              {' La IA redacta el análisis y un analista lo revisa antes de que salga.'}
                            </span>
                          </div>
                          <span className="rep-status">
                            <StatusDot variant="neutral" label={enDias(r.proximo_envio, hoy, zona)} />
                            <span>{enDias(r.proximo_envio, hoy, zona)}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                </>
              ) : null}

              {campana.veda_inicio ? (
                <p className="rep-note">Veda electoral del {rango(campana.veda_inicio, campana.veda_fin).replace(' a ', ' al ')}: los reportes programados deben salir solo a destinatarios internos; los envíos al cliente y los enlaces con acceso no se programan esos días. El monitoreo continúa.</p>
              ) : null}
            </div>
          )
        ) : null}

        {tab === 'hist' ? (
          envios.datos.length ? (
            <>
              <div className="rep-subbar">
                <span className={filtrosHist ? 'filtro-activo' : undefined}>
                  <DropdownMenu
                    button={{
                      label: filtrosHist ? `Filtrar (${filtrosHist})` : 'Filtrar',
                      size: 'sm',
                      variant: filtrosHist ? 'primary' : 'secondary',
                    }}
                    menuWidth={210}
                    footer={
                      filtrosHist ? (
                        <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '2px 6px' }}>
                          <Button variant="ghost" size="sm" label="Limpiar filtros" onClick={() => ir({ ftipo: null, festado: null })} />
                        </div>
                      ) : undefined
                    }
                  >
                    <DropdownMenuSubMenu label={fTipo !== 'todos' ? 'Tipo (1)' : 'Tipo'} menuWidth={230}>
                      {tiposHist.length ? (
                        tiposHist.map((t) => (
                          <DropdownMenuCheckboxItem
                            key={t}
                            label={TIPO_CORTO[t] ?? t}
                            value={fTipo === t}
                            onChange={(checked) => ir({ ftipo: checked ? t : null })}
                          />
                        ))
                      ) : (
                        <DropdownMenuItem label="Sin tipos" isDisabled />
                      )}
                    </DropdownMenuSubMenu>
                    <DropdownMenuSubMenu label={fEst !== 'todos' ? 'Estado (1)' : 'Estado'} menuWidth={230}>
                      {estadosHist.length ? (
                        estadosHist.map((s) => (
                          <DropdownMenuCheckboxItem
                            key={s}
                            label={s}
                            value={fEst === s}
                            onChange={(checked) => ir({ festado: checked ? s : null })}
                          />
                        ))
                      ) : (
                        <DropdownMenuItem label="Sin estados" isDisabled />
                      )}
                    </DropdownMenuSubMenu>
                  </DropdownMenu>
                </span>

                {filtrosHist > 0 ? (
                  <div className="rep-chips" aria-label="Filtros activos">
                    {fTipo !== 'todos' ? (
                      <button type="button" className="rep-chip" onClick={() => ir({ ftipo: null })} title="Quitar filtro">
                        <span className="mu">Tipo:</span> {TIPO_CORTO[fTipo] ?? fTipo} <span aria-hidden="true">×</span>
                      </button>
                    ) : null}
                    {fEst !== 'todos' ? (
                      <button type="button" className="rep-chip" onClick={() => ir({ festado: null })} title="Quitar filtro">
                        <span className="mu">Estado:</span> {fEst} <span aria-hidden="true">×</span>
                      </button>
                    ) : null}
                    <Button variant="ghost" size="sm" label="Limpiar" onClick={() => ir({ ftipo: null, festado: null })} />
                  </div>
                ) : null}

                <span className="rep-subbar-count">{hist.length} de {envios.datos.length} reportes</span>
              </div>

              <div className="rep-body">
                {hist.length ? (
                  <div className="rep-table-wrap">
                    <table className="rep-table hist-table">
                      <thead>
                        <tr>
                          <th scope="col">Reporte</th>
                          <th scope="col">Periodo cubierto</th>
                          <th scope="col">Generado</th>
                          <th scope="col">Enviado</th>
                          <th scope="col">Entregados</th>
                          <th scope="col">Estado</th>
                          <th scope="col">Acciones</th>
                        </tr>
                      </thead>
                      <tbody>
                        {hist.map((e) => {
                          const conDoc = !!e.contenido?.secciones?.length;
                          const pendiente = (e.estado === 'En revisión' || e.estado === 'Borrador') && !listoParaAprobar(e.contenido as Contenido);
                          const accion = pendiente ? ['Revisar', () => ir({ envio: e.id })] as const
                            : e.estado === 'En revisión' ? ['Aprobar', () => aprobar(e)] as const
                            : e.estado === 'Borrador' ? ['Enviar', () => aprobar(e)] as const
                              : e.estado === 'Pendiente de envío' ? ['Quitar de cola', () => sacarDeCola(e)] as const
                                : ['Reenviar', () => reenviar(e)] as const;
                          return (
                            <tr key={e.id}>
                              <td>
                                <div className="rep-cell-main">
                                  <button type="button" className="rep-link-title" onClick={() => ir({ envio: e.id })}>{e.titulo ?? 'Reporte sin título'}</button>
                                  <span className="rep-cell-sub">{tipoDe(e)}</span>
                                </div>
                              </td>
                              <td className="rep-cell-val">{periodoEnvio(e.periodo_inicio, e.periodo_fin, zona)}</td>
                              <td className="rep-cell-val">{momento(e.generado_en, hoy, zona)}</td>
                              <td className="rep-cell-val">{e.enviado_en ? momento(e.enviado_en, hoy, zona) : 'Sin enviar'}</td>
                              <td>
                                <div className="rep-cell-main" style={{ minWidth: 96 }}>
                                  <span className="rep-cell-strong">{e.entregados ?? 0} de {e.destinatarios ?? 0}</span>
                                  {e.extra?.nota ? <span className="rep-cell-sub">{e.extra.nota}</span> : null}
                                </div>
                              </td>
                              <td>
                                {e.estado === 'Pendiente de envío' ? (
                                  <Badge variant="warning" label="Pendiente de envío" />
                                ) : (
                                  <span className="rep-status">
                                    <StatusDot variant={DOT_ENVIO[e.estado] ?? 'neutral'} label={e.estado} />
                                    <span>{e.estado}</span>
                                  </span>
                                )}
                              </td>
                              <td>
                                <div className="rep-acts">
                                  <Button variant="ghost" size="sm" label={conDoc ? 'Ver' : 'Detalle'} onClick={() => ir({ envio: e.id })} />
                                  {puedeEditar ? (
                                    <Button variant="ghost" size="sm" label={accion[0]} isDisabled={!!ocupado} onClick={accion[1]} />
                                  ) : null}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="rep-empty">
                    <EmptyState
                      isCompact
                      title="Sin coincidencias"
                      description="Ningún reporte coincide con estos filtros."
                      actions={<Button variant="secondary" size="sm" label="Limpiar filtros" onClick={() => ir({ ftipo: null, festado: null })} />}
                    />
                  </div>
                )}

                <p className="rep-note">"Entregados" cuenta destinatarios que recibieron el reporte, no aperturas. Los envíos pendientes esperan en cola: el envío por correo todavía no está conectado. En un envío parcial o fallido, "Volver a poner en cola" incluye solo a quienes no lo recibieron.</p>
              </div>
            </>
          ) : (
            <div className="rep-empty">
              <EmptyState
                title="Todavía no hay envíos"
                description="Cada vez que un reporte se genere o se ponga en cola aparecerá aquí."
              />
            </div>
          )
        ) : null}

        {tab === 'plant' ? (
          <div className="rep-body">
            {plantillas.datos.length ? (
              <div className="rep-table-wrap">
                <table className="rep-table">
                  <thead>
                    <tr>
                      <th scope="col">Plantilla</th>
                      <th scope="col">Secciones</th>
                      <th scope="col">Uso</th>
                      <th scope="col" className="r">Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plantillas.datos.map((p) => (
                      <tr key={p.id}>
                        <td>
                          <div className="rep-cell-main">
                            <div className="rep-cell-title-row">
                              <span className="rep-cell-strong">{p.nombre}</span>
                              {p.etiqueta ? <span className="rep-tpl-tag">{p.etiqueta}</span> : null}
                            </div>
                            {p.descripcion ? <span className="rep-cell-sub">{p.descripcion}</span> : null}
                          </div>
                        </td>
                        <td>
                          <ol className="secs">{(p.secciones as SeccionCfg[]).map((s) => <li key={s.id}>{s.titulo}</li>)}</ol>
                        </td>
                        <td className="rep-cell-val" style={{ whiteSpace: 'nowrap' }}>{metaPlantilla(p)}</td>
                        <td className="r">
                          {puedeEditar ? (
                            <Button variant="secondary" size="sm" label="Usar plantilla" onClick={() => ir({ ver: 'nuevo', plantilla: p.id })} />
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="rep-empty">
                <EmptyState
                  title="Todavía no hay plantillas"
                  description={puedeEditar ? 'Arma un reporte y usa "Guardar como plantilla".' : 'Las plantillas del equipo aparecerán aquí.'}
                  actions={puedeEditar ? (
                    <span className="wana-primary-btn">
                      <Button variant="primary" size="sm" label="Crear un reporte" onClick={() => ir({ ver: 'nuevo' })} />
                    </span>
                  ) : undefined}
                />
              </div>
            )}
            <p className="rep-note">Ninguna plantilla incluye valor monetario de medios: la cobertura se cuenta por medio y por tono. Las plantillas y las listas de destinatarios son de esta campaña y no se comparten con otras.</p>
          </div>
        ) : null}

        {!puedeEditar && !esCliente ? (
          <p className="rep-role-note">Tu rol en esta campaña permite ver y descargar reportes, no programarlos ni enviarlos.</p>
        ) : null}
      </main>
    </Carga>
  );
}
