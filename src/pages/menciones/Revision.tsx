// Panel de revisión de una mención: barra de acciones superior + tabla de propiedades tipo Linear.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TextArea } from '@astryxdesign/core/TextArea';
import { db } from '../../lib/db';
import { CUENTA_PERSONAL, autorDe, cuando, impacto, num } from '../../lib/formato';
import type { Mencion, MencionFigura, NotaInterna, Persona, PersonaVisible, Sentimiento } from '../../lib/tipos';
import { useAcciones } from '../../shell/Acciones';
import { useSesion } from '../../shell/Sesion';
import { useCampana } from '../../shell/Campana';
import { ahoraEn } from '../alertas/comun';
import { IMPORTANCIAS, SENTIMIENTOS, TEXTO_IMP, estadoDe, type Importancia } from './comun';
import { urlSegura } from '../../lib/url';

export interface Borrador { sent?: Sentimiento | null; imp?: Importancia | null; nota?: string }

const SENT_DOT: Record<Sentimiento, 'success' | 'neutral' | 'error'> = {
  Favorable: 'success',
  Neutral: 'neutral',
  Desfavorable: 'error',
};

export function hayCambios(m: Mencion, b: Borrador | undefined, nota: NotaInterna | null): boolean {
  if (!b) return false;
  const sentGuardado = m.sentimiento_manual ?? m.sentimiento;
  return (b.sent !== undefined && b.sent !== sentGuardado)
    || (b.imp !== undefined && b.imp !== m.importancia)
    || (b.nota !== undefined && b.nota.trim() !== (nota?.texto ?? ''));
}

export function Revision({ m, borrador, setBorrador, figuras, nombres, tema, narrativa, evento, nota, personas, visibles, base, hoy, zona, puedeEditar, verNotas }: {
  m: Mencion;
  borrador: Borrador | undefined;
  setBorrador: (b: Borrador | undefined) => void;
  figuras: MencionFigura[];
  nombres: Map<string, string>;
  tema: string | null;
  narrativa: string | null;
  evento: { id: string; nombre: string } | null;
  nota: NotaInterna | null;
  personas: Map<string, Persona>;
  visibles: Map<string, PersonaVisible>;
  base: string;
  hoy: string;
  zona: string;
  puedeEditar: boolean;
  verNotas: boolean;
}) {
  const { aviso } = useAcciones();
  const { persona } = useSesion();
  const [guardando, setGuardando] = useState(false);

  const b = borrador ?? {};
  const sent = b.sent !== undefined ? b.sent : (m.sentimiento_manual ?? m.sentimiento);
  const campana = useCampana();
  const href = urlSegura(m.url);
  const imp = b.imp !== undefined ? b.imp : m.importancia;
  const textoNota = b.nota !== undefined ? b.nota : (nota?.texto ?? '');
  const cambios = hayCambios(m, borrador, nota);
  const est = estadoDe(m, cambios);
  const descartada = m.estado === 'Descartada';
  const editable = puedeEditar && !descartada;

  const ids = figuras.length ? figuras.map((f) => f.figura_id) : m.figura_id ? [m.figura_id] : [];
  const revisor = m.revisada_por ? (personas.get(m.revisada_por)?.nombre ?? visibles.get(m.revisada_por)?.nombre_corto) : undefined;
  const estadoVariant = est.texto === 'Pendiente' ? 'warning' : est.texto === 'Sin guardar' ? 'info' : 'neutral';

  async function guardar() {
    setGuardando(true);
    const ahora = ahoraEn(campana);
    try {
      const manual = sent && sent !== m.sentimiento ? sent : null;
      await db.cambiar('menciones', m.id, {
        sentimiento_manual: manual,
        importancia: imp ?? null,
        revisada: true,
        revisada_por: persona?.id ?? null,
        revisada_en: ahora,
      });
      const principal = figuras.find((f) => f.figura_id === m.figura_id);
      if (principal && principal.sentimiento_manual !== manual) await db.cambiar('mencion_figuras', principal.id, { sentimiento_manual: manual });
      if (verNotas) {
        const t = textoNota.trim();
        if (nota && t && t !== nota.texto) await db.cambiar('notas_internas', nota.id, { texto: t, actualizada_en: ahora });
        else if (nota && !t) await db.borrar('notas_internas', nota.id);
        else if (!nota && t) await db.crear('notas_internas', { campana_id: m.campana_id, entidad: 'mencion', entidad_id: m.id, texto: t, autor_id: persona?.id ?? null });
      }
      setBorrador(undefined);
      aviso(manual ? `Revisión guardada. Sentimiento corregido a ${manual}.` : 'Revisión guardada.');
    } catch (e) {
      aviso(e instanceof Error ? e.message : String(e));
    } finally {
      setGuardando(false);
    }
  }

  async function descartar() {
    setGuardando(true);
    try {
      await db.cambiar('menciones', m.id, { estado: 'Descartada', extra: { ...m.extra, estado_antes: m.estado } });
      setBorrador(undefined);
      aviso('Mención descartada. Queda en la vista Descartadas y no cuenta como pendiente.');
    } catch (e) {
      aviso(e instanceof Error ? e.message : String(e));
    } finally {
      setGuardando(false);
    }
  }

  async function restaurar() {
    setGuardando(true);
    try {
      const { estado_antes, ...resto } = m.extra ?? {};
      const previo = estado_antes === 'Por procesar' ? 'Por procesar' : 'Procesada';
      await db.cambiar('menciones', m.id, { estado: previo, extra: resto });
      aviso('Mención restaurada.');
    } catch (e) {
      aviso(e instanceof Error ? e.message : String(e));
    } finally {
      setGuardando(false);
    }
  }

  return (
    <aside className="rev" aria-label="Revisión de la mención">
      {/* Pinned action bar at the top of the detail pane */}
      <div className="rev-bar">
        <div className="rev-bar-left">
          <Badge variant={estadoVariant} label={est.texto} />
          {m.origen === 'Manual' ? <Badge variant="green" label="Manual" /> : null}
        </div>
        <div className="rev-bar-acts">
          {puedeEditar ? (
            descartada ? (
              <span className="wana-primary-btn">
                <Button variant="primary" size="sm" label="Restaurar" isLoading={guardando} onClick={() => void restaurar()} />
              </span>
            ) : (
              <>
                {cambios ? (
                  <Button variant="ghost" size="sm" label="Deshacer" isDisabled={guardando} onClick={() => setBorrador(undefined)} />
                ) : null}
                <Button variant="ghost" size="sm" label="Descartar" isDisabled={guardando} onClick={() => void descartar()} />
                <span className="wana-primary-btn">
                  <Button variant="primary" size="sm" label="Guardar" isLoading={guardando} onClick={() => void guardar()} />
                </span>
              </>
            )
          ) : null}
          {href ? <Button variant="secondary" size="sm" label="Fuente ↗" href={href} /> : null}
        </div>
      </div>

      {/* Editorial body */}
      <div className="rev-body">
        <div className="rev-meta">
          <span className="mi-chan">{m.canal}</span>
          <span>·</span>
          <span className="b" title={autorDe(m) === CUENTA_PERSONAL ? 'No es una figura seguida ni una figura pública: solo se muestran sus números.' : undefined}>{autorDe(m)}</span>
          <span>·</span>
          <span>{m.publicada_en ? cuando(m.publicada_en, hoy, zona) : 'Sin fecha'}</span>
        </div>
        <h2 className="rev-title">{m.titulo ?? m.url ?? 'Mención sin título'}</h2>
        {m.resumen ? <p className="rev-excerpt">{m.resumen}</p> : null}
        {m.estado === 'Por procesar' ? (
          <p className="rev-notice">En cola para procesar: los metadatos completos llegan al analizar el enlace.</p>
        ) : null}

        <Divider variant="subtle" />

        {/* Linear-style 2-column property table */}
        <dl className="props">
          <div className="prop-row">
            <dt>Sentimiento</dt>
            <dd>
              <SegmentedControl
                value={sent ?? ''}
                onChange={(v) => setBorrador({ ...b, sent: v as Sentimiento })}
                label="Sentimiento para la figura"
                size="sm"
                isDisabled={!editable}
              >
                {SENTIMIENTOS.map((s) => (
                  <SegmentedControlItem
                    key={s}
                    value={s}
                    label={s}
                    icon={<StatusDot variant={SENT_DOT[s]} label={s} />}
                  />
                ))}
              </SegmentedControl>
            </dd>
          </div>

          <div className="prop-row">
            <dt>Importancia</dt>
            <dd>
              {editable ? (
                <SegmentedControl
                  value={imp ?? ''}
                  onChange={(v) => setBorrador({ ...b, imp: v as Importancia })}
                  label="Importancia"
                  size="sm"
                >
                  {IMPORTANCIAS.map((i) => (
                    <SegmentedControlItem key={i} value={i} label={TEXTO_IMP[i]} />
                  ))}
                </SegmentedControl>
              ) : (
                <span>{imp ? TEXTO_IMP[imp] : 'Sin asignar'}</span>
              )}
            </dd>
          </div>

          <div className="prop-row">
            <dt>Impacto</dt>
            <dd>
              {m.impacto != null ? (
                <span title="Vistas (o 10 % de los seguidores del autor) más 10 × interacciones: me gusta + 2 × comentarios + 3 × compartidos.">
                  <strong>{impacto(m.impacto)}</strong>
                  {detalleImpacto(m) ? <span className="mu"> · {detalleImpacto(m)}</span> : null}
                </span>
              ) : (
                <span className="mu">Sin datos</span>
              )}
            </dd>
          </div>

          <div className="prop-row">
            <dt>Tema</dt>
            <dd>{tema ?? <span className="mu">Sin tema</span>}</dd>
          </div>

          <div className="prop-row">
            <dt>Narrativa</dt>
            <dd>{narrativa ?? <span className="mu">Sin narrativa</span>}</dd>
          </div>

          <div className="prop-row">
            <dt>Evento</dt>
            <dd>{evento ? <Link className="tl" to={`${base}/eventos/${evento.id}`}>{evento.nombre}</Link> : <span className="mu">Ninguno</span>}</dd>
          </div>

          <div className="prop-row">
            <dt>Figuras</dt>
            <dd>
              {ids.length ? ids.map((id, i) => (
                <span key={id}>{i ? ', ' : ''}<Link className="tl" to={`${base}/figuras/${id}`}>{nombres.get(id) ?? id}</Link></span>
              )) : <span className="mu">Sin figuras</span>}
            </dd>
          </div>
        </dl>

        {verNotas ? (
          <>
            <Divider variant="subtle" />
            <div className="rev-note">
              {editable ? (
                <TextArea
                  label="Nota interna"
                  description={nota ? `${personas.get(nota.autor_id ?? '')?.nombre ?? 'Equipo'} · ${cuando(nota.actualizada_en, hoy, zona)} · oculta al cliente` : 'Oculta al cliente'}
                  placeholder="Añade contexto o motivo de la corrección…"
                  value={textoNota}
                  onChange={(val) => setBorrador({ ...b, nota: val })}
                />
              ) : (
                <>
                  <span className="kl">Nota interna</span>
                  <p className="sm">{nota?.texto ?? 'Sin nota.'}</p>
                </>
              )}
            </div>
          </>
        ) : null}

        <p className="rev-audit">
          {m.revisada
            ? `Revisada${revisor ? ` por ${revisor}` : ''}${m.revisada_en ? ` · ${cuando(m.revisada_en, hoy, zona)}` : ''}. `
            : ''}
          {m.sentimiento && sent && sent !== m.sentimiento ? `Automática: ${m.sentimiento}. ` : ''}
          {puedeEditar ? 'Correcciones registradas con autor y fecha.' : 'Solo lectura.'}
        </p>
      </div>
    </aside>
  );
}

/** "60,000 vistas · 1,200 me gusta · 150 comentarios · 450 compartidos · autor con 2,000 seguidores". */
function detalleImpacto(m: Mencion): string {
  const partes: string[] = [];
  if (m.vistas != null) partes.push(`${num(m.vistas)} vistas`);
  if (m.me_gusta != null) partes.push(`${num(m.me_gusta)} me gusta`);
  if (m.comentarios != null) partes.push(`${num(m.comentarios)} comentarios`);
  if (m.compartidos != null) partes.push(`${num(m.compartidos)} compartidos`);
  if (m.seguidores_autor != null) partes.push(`autor con ${num(m.seguidores_autor)} seguidores`);
  return partes.join(' · ');
}
