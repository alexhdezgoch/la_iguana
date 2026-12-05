// Notas del equipo sobre una figura. Tabla notas_internas (entidad 'figura'). El rol Cliente no las ve:
// la pantalla no monta este bloque para Cliente y la base tampoco se las devuelve.
import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { TextArea } from '@astryxdesign/core/TextArea';
import { db } from '../../lib/db';
import { useTabla } from '../../lib/hooks';
import { cuando } from '../../lib/formato';
import type { NotaInterna, PersonaVisible } from '../../lib/tipos';
import { Confirmar } from '../../shell/Estados';
import { useSesion } from '../../shell/Sesion';
import { useAcciones } from '../../shell/Acciones';

interface Props { campanaId: string; figuraId: string; hoy: string; zona: string; puedeEditar: boolean }

export function Notas({ campanaId, figuraId, hoy, zona, puedeEditar }: Props) {
  const { persona } = useSesion();
  const { aviso } = useAcciones();
  const notas = useTabla<NotaInterna>('notas_internas', { eq: { campana_id: campanaId, entidad: 'figura', entidad_id: figuraId }, orden: [['creada_en', 'desc']] });
  const autorIds = [...new Set(notas.datos.map((n) => n.autor_id).filter((x): x is string => !!x))];
  const autores = useTabla<PersonaVisible>('v_personas_campana', { eq: { id: autorIds } }, autorIds.length > 0);
  const [texto, setTexto] = useState('');
  const [editando, setEditando] = useState<{ id: string; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [borrando, setBorrando] = useState<string | null>(null);

  const nombre = (id: string | null) => autores.datos.find((p) => p.id === id)?.nombre_corto ?? 'Alguien del equipo';

  async function guardar() {
    const t = texto.trim();
    if (!t) return;
    setOcupado(true);
    try {
      await db.crear<NotaInterna>('notas_internas', { campana_id: campanaId, entidad: 'figura', entidad_id: figuraId, texto: t, autor_id: persona?.id ?? null });
      setTexto('');
      aviso('Nota guardada');
    } catch (e) {
      aviso(e instanceof Error ? e.message : String(e));
    } finally { setOcupado(false); }
  }
  async function cambiar() {
    if (!editando) return;
    const t = editando.texto.trim();
    if (!t) return;
    setOcupado(true);
    try {
      await db.cambiar<NotaInterna>('notas_internas', editando.id, { texto: t, actualizada_en: new Date().toISOString() });
      setEditando(null);
      aviso('Nota actualizada');
    } catch (e) {
      aviso(e instanceof Error ? e.message : String(e));
    } finally { setOcupado(false); }
  }
  async function borrar(id: string) {
    setBorrando(null);
    try {
      await db.borrar('notas_internas', id);
      aviso('Nota borrada');
    } catch (e) {
      aviso(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section className="fg-sec fg-sec-paper" aria-label="Notas del equipo">
      <div className="fg-sec-head">
        <div className="fg-sec-title">
          <h2>Notas del equipo</h2>
          {notas.datos.length ? <span className="fg-count">{notas.datos.length}</span> : null}
        </div>
        <span className="fg-meta">Solo las ve el equipo, no el cliente</span>
      </div>

      <div className="fg-sec-body">
        {notas.error ? <p className="error-txt">{notas.error}</p> : null}

        {puedeEditar ? (
          <div className="fg-nueva">
            <TextArea
              label="Nueva nota"
              value={texto}
              onChange={(val) => setTexto(val)}
              placeholder="Contexto, acuerdos o seguimiento sobre esta figura"
              rows={3}
              width="100%"
              htmlMaxLength={2000}
            />
            <div className="fg-nueva-acc">
              <span className="wana-primary-btn">
                <Button
                  variant="primary"
                  size="sm"
                  label="Guardar nota"
                  isLoading={ocupado && !editando}
                  isDisabled={ocupado || !texto.trim()}
                  onClick={() => void guardar()}
                />
              </span>
            </div>
          </div>
        ) : null}

        {notas.cargando ? (
          <p className="fg-meta">Cargando notas…</p>
        ) : notas.datos.length ? (
          <div className="fg-rows fg-rows-inset">
            {notas.datos.map((n) => {
              const mia = !!persona && n.autor_id === persona.id;
              const enEdicion = editando?.id === n.id;
              return (
                <div className="fg-nota-row" key={n.id}>
                  <div className="fg-nota-main">
                    <span className="fg-meta">
                      {nombre(n.autor_id)} · {cuando(n.creada_en, hoy, zona)}
                      {n.actualizada_en && n.actualizada_en !== n.creada_en ? ' · editada' : ''}
                    </span>
                    {enEdicion ? (
                      <div className="fg-nueva">
                        <TextArea
                          label="Editar nota"
                          isLabelHidden
                          value={editando.texto}
                          onChange={(val) => setEditando({ id: n.id, texto: val })}
                          rows={3}
                          width="100%"
                          htmlMaxLength={2000}
                        />
                        <div className="fg-acc">
                          <span className="wana-primary-btn">
                            <Button
                              variant="primary"
                              size="sm"
                              label="Guardar cambios"
                              isLoading={ocupado}
                              isDisabled={ocupado || !editando.texto.trim()}
                              onClick={() => void cambiar()}
                            />
                          </span>
                          <Button variant="secondary" size="sm" label="Cancelar" onClick={() => setEditando(null)} />
                        </div>
                      </div>
                    ) : (
                      <p className="fg-txt">{n.texto}</p>
                    )}
                  </div>
                  {puedeEditar && mia && !enEdicion && borrando === n.id ? (
                    <Confirmar pregunta="¿Borrar esta nota? No se puede deshacer." si="Sí, borrar" alConfirmar={() => borrar(n.id)} alCancelar={() => setBorrando(null)} />
                  ) : puedeEditar && mia && !enEdicion ? (
                    <div className="fg-acc">
                      <Button variant="ghost" size="sm" label="Editar" onClick={() => setEditando({ id: n.id, texto: n.texto })} />
                      <Button variant="ghost" size="sm" label="Borrar" onClick={() => setBorrando(n.id)} />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="fg-empty-inline">
            <EmptyState
              isCompact
              title="Sin notas del equipo"
              description={puedeEditar ? 'Todavía no hay notas. Escribe la primera arriba.' : 'Todavía no hay notas del equipo sobre esta figura.'}
            />
          </div>
        )}
      </div>
    </section>
  );
}
