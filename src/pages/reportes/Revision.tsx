// Revisión de un envío: el analista corrige lo que redactó la IA, sección por sección, y marca cada una como revisada.
// Mientras quede una sección de análisis sin revisar el envío no se puede aprobar (la base también lo impide, ver 940).
import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { avisar, db } from '../../lib/db';
import type { ReporteEnvio } from '../../lib/tipos';
import type { Contenido, PuntoDoc, SeccionDoc } from '../../lib/reportes/documento';
import { faltaRedactar, redactarEnvio } from '../../lib/reportes/redaccion';
import { PUNTOS_SECCION, porRedactar } from '../../lib/reportes/redaccion-nucleo';

const ETIQ_REV: Record<string, [string, string]> = {
  ia: ['Borrador IA', 'warn'], editada: ['Editada, sin revisar', 'warn'], revisada: ['Revisada', 'live'],
};
const ETIQ_CONF: Record<string, [string, string]> = { alta: ['Confianza alta', 'live'], media: ['Confianza media', 'warn'], baja: ['Confianza baja', 'unf'] };

/** Copia de trabajo del envío con lo que el analista va editando; la vista previa la muestra al instante. */
export function useRevision(envio: ReporteEnvio | null, o: { puedeEditar: boolean; personaId: string | null; armar: (() => Promise<Contenido>) | null }) {
  const guardado = (envio?.contenido ?? {}) as Contenido;
  const [local, setLocal] = useState<Contenido>(guardado);
  const [sucias, setSucias] = useState<Set<string>>(new Set());
  const [redactando, setRedactando] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abierto = envio?.estado === 'En revisión' || envio?.estado === 'Borrador';
  const auto = useRef<string | null>(null);

  // Lo guardado manda, salvo las secciones que el analista está editando.
  useEffect(() => {
    setLocal((l) => ({ ...guardado, secciones: (guardado.secciones ?? []).map((s) => (sucias.has(s.id) ? l.secciones?.find((x) => x.id === s.id) ?? s : s)) }));
  }, [envio?.contenido]); // eslint-disable-line react-hooks/exhaustive-deps

  async function redactar(ids?: string[]) {
    if (!envio) return;
    setRedactando(ids?.[0] ?? 'todo'); setError(null);
    try {
      await redactarEnvio(envio.id, ids);
      if (ids) setSucias((s) => { const n = new Set(s); ids.forEach((i) => n.delete(i)); return n; });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setRedactando(null); }
  }

  // Al abrir: si el envío vino sin documento (ingesta programada) se arma; si el análisis está vacío, la IA lo redacta.
  useEffect(() => {
    if (!envio || !o.puedeEditar || !abierto || auto.current === envio.id) return;
    const sinDoc = !guardado?.secciones?.length;
    if (!sinDoc && (!faltaRedactar(guardado) || guardado.redaccion?.estado === 'fallo')) return;
    if (sinDoc && !o.armar) return;
    auto.current = envio.id;
    (async () => {
      try {
        if (sinDoc) {
          setRedactando('todo');
          const doc = await o.armar!();
          await db.cambiar('reporte_envios', envio.id, { contenido: { ...guardado, ...doc, redaccion: { estado: 'pendiente' } } as ReporteEnvio['contenido'] });
        }
        await redactar();
      } catch (e) { setError(e instanceof Error ? e.message : String(e)); setRedactando(null); }
    })();
  }, [envio?.id, o.puedeEditar, abierto]); // eslint-disable-line react-hooks/exhaustive-deps

  const cambiarSeccion = (id: string, cambios: Partial<SeccionDoc>) => {
    setLocal((l) => ({ ...l, secciones: (l.secciones ?? []).map((s) => (s.id === id ? { ...s, ...cambios, revision: 'editada', revisada_por: undefined, revisada_en: undefined } : s)) }));
    setSucias((s) => new Set(s).add(id));
  };

  async function guardar(id: string, revisada: boolean) {
    if (!envio) return;
    setError(null);
    const fila = await db.uno<ReporteEnvio>('reporte_envios', envio.id);
    if (!fila) { setError('El envío ya no existe.'); return; }
    const mia = local.secciones?.find((s) => s.id === id);
    const actual = fila.contenido as Contenido;
    const secciones = (actual.secciones ?? []).map((s) => {
      if (s.id !== id || !mia) return s;
      const base = sucias.has(id) ? { ...s, texto: mia.texto, puntos: mia.puntos, revision: 'editada' as const } : s;
      return revisada
        ? { ...base, revision: 'revisada' as const, revisada_por: o.personaId ?? undefined, revisada_en: new Date().toISOString() }
        : base;
    });
    try {
      await db.cambiar('reporte_envios', envio.id, { contenido: { ...actual, secciones } as ReporteEnvio['contenido'] });
      setSucias((s) => { const n = new Set(s); n.delete(id); return n; });
      avisar('reporte_envios');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  return { local, sucias, redactando, error, abierto, redactar, cambiarSeccion, guardar };
}

export function PanelRevision({ r, editable }: { r: ReturnType<typeof useRevision>; editable: boolean }) {
  const ia = (r.local.secciones ?? []).filter((s) => s.ia);
  const red = r.local.redaccion;
  if (!ia.length) return null;
  return (
    <div className="rep-pane-sec" aria-label="Análisis para revisar">
      <div className="rep-pane-head">
        <h2 className="rep-pane-title">Análisis para revisar</h2>
        <span className="rep-sec-sub">{ia.filter((s) => s.revision === 'revisada').length} de {ia.length} revisadas</span>
      </div>
      {r.redactando === 'todo' || red?.estado === 'pendiente' && r.redactando ? <p className="rep-note" role="status">La IA está redactando el análisis con los datos del envío. Tarda menos de un minuto.</p> : null}
      {red?.estado === 'fallo' ? <p className="rep-note" role="alert">La IA no pudo redactar: {red.error}</p> : null}
      {r.error ? <p className="rep-note" role="alert">{r.error}</p> : null}
      {red?.avisos?.length ? <ul className="rep-avisos">{red.avisos.map((a, i) => <li key={i}>{a}</li>)}</ul> : null}
      {editable && red?.estado === 'fallo' && porRedactar(r.local).length ? <Button variant="secondary" size="sm" label="Intentar de nuevo" isDisabled={!!r.redactando} onClick={() => r.redactar(porRedactar(r.local))} /> : null}
      {ia.map((s) => <SeccionRevision key={s.id} s={s} r={r} editable={editable} />)}
    </div>
  );
}

function SeccionRevision({ s, r, editable }: { s: SeccionDoc; r: ReturnType<typeof useRevision>; editable: boolean }) {
  const [rev, tonoRev] = ETIQ_REV[s.revision ?? ''] ?? ['Sin redactar', 'watch'];
  const conf = s.confianza ? ETIQ_CONF[s.confianza] : null;
  const sucia = r.sucias.has(s.id);
  const conPuntos = PUNTOS_SECCION.has(s.id) || !!s.puntos?.length;
  const puntos = s.puntos ?? [];
  const cambiarPunto = (i: number, c: Partial<PuntoDoc>) => r.cambiarSeccion(s.id, { puntos: puntos.map((p, j) => (j === i ? { ...p, ...c } : p)) });
  const vacia = !s.texto?.trim() && !puntos.some((p) => p.texto.trim());
  const ocupado = !!r.redactando;
  return (
    <section className="rep-rev" aria-label={`Revisar ${s.titulo}`}>
      <div className="rep-rev-head">
        <span className="b sm">{s.titulo}</span>
        <span className={`chip ${tonoRev}`}>{rev}</span>
        {conf ? <span className={`chip ${conf[1]}`} title={s.motivo_confianza}>{conf[0]}</span> : null}
      </div>
      {s.motivo_confianza ? <span className="rep-cell-sub">{s.motivo_confianza}</span> : null}
      {s.avisos?.length ? <ul className="rep-avisos">{s.avisos.map((a, i) => <li key={i}>{a}</li>)}</ul> : null}
      {r.redactando === s.id ? <p className="rep-note" role="status">Redactando de nuevo…</p> : null}
      {!conPuntos || s.texto ? (
        <textarea className="ta" rows={s.id === 'figuras' ? 12 : 5} aria-label={`Texto de ${s.titulo}`} value={s.texto ?? ''} disabled={!editable || ocupado}
          placeholder="La IA no escribió esta sección. Escríbela o apágala en el reporte." onChange={(e) => r.cambiarSeccion(s.id, { texto: e.target.value })} />
      ) : null}
      {conPuntos ? puntos.map((p, i) => (
        <div className="rep-rev-punto" key={i}>
          <span className="rep-cell-sub">Punto {i + 1}</span>
          <textarea className="ta" rows={2} aria-label={`Punto ${i + 1}`} value={p.texto} disabled={!editable || ocupado} onChange={(e) => cambiarPunto(i, { texto: e.target.value })} />
          <textarea className="ta" rows={2} aria-label={`Por qué importa, punto ${i + 1}`} placeholder="Por qué importa" value={p.por_que ?? ''} disabled={!editable || ocupado} onChange={(e) => cambiarPunto(i, { por_que: e.target.value })} />
          <textarea className="ta" rows={2} aria-label={`Qué hacer, punto ${i + 1}`} placeholder="Qué hacer" value={p.que_hacer ?? ''} disabled={!editable || ocupado} onChange={(e) => cambiarPunto(i, { que_hacer: e.target.value })} />
          {editable ? <button type="button" className="lkb" disabled={ocupado} onClick={() => r.cambiarSeccion(s.id, { puntos: puntos.filter((_, j) => j !== i) })}>Quitar punto</button> : null}
        </div>
      )) : null}
      {editable && conPuntos ? <button type="button" className="lkb" disabled={ocupado} onClick={() => r.cambiarSeccion(s.id, { puntos: [...puntos, { texto: '' }] })}>Agregar punto</button> : null}
      {editable ? (
        <div className="rep-rev-acts">
          {s.revision !== 'revisada' || sucia ? (
            <Button variant="primary" size="sm" label="Marcar revisada" isDisabled={ocupado || vacia} onClick={() => r.guardar(s.id, true)} />
          ) : null}
          {sucia ? <Button variant="secondary" size="sm" label="Guardar sin aprobar" isDisabled={ocupado} onClick={() => r.guardar(s.id, false)} /> : null}
          <Button variant="ghost" size="sm" label="Redactar de nuevo" isDisabled={ocupado} onClick={() => r.redactar([s.id])} />
        </div>
      ) : null}
    </section>
  );
}
