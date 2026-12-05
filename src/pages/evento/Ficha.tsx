// Pestaña Ficha: datos del evento y mensajes clave con sus términos (alta, edición y baja en evento_mensajes).
import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { TextInput } from '@astryxdesign/core/TextInput';
import { db } from '../../lib/db';
import { fecha, rango } from '../../lib/formato';
import { useAcciones } from '../../shell/Acciones';
import { useCampana } from '../../shell/Campana';
import { Confirmar } from '../../shell/Estados';
import { useTabla } from '../../lib/hooks';
import type { Evento, EventoMensaje, Narrativa, PersonaVisible } from '../../lib/tipos';
import { errorTexto, origenTexto, responsableEquipo, ventanasDe } from './util';

function terminosDe(s: string): string[] {
  return s.split(',').map((t) => t.trim()).filter(Boolean);
}

function FormMensaje({
  inicial,
  guardar,
  cerrar,
}: {
  inicial?: EventoMensaje;
  guardar: (texto: string, terminos: string[]) => Promise<void>;
  cerrar: () => void;
}) {
  const [texto, setTexto] = useState(inicial?.texto ?? '');
  const [terminos, setTerminos] = useState((inicial?.terminos ?? []).join(', '));
  const [ocupado, setOcupado] = useState(false);

  return (
    <form
      className="evd-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!texto.trim()) return;
        setOcupado(true);
        try {
          await guardar(texto.trim(), terminosDe(terminos));
          cerrar();
        } catch {
          /* aviso ya mostrado */
        } finally {
          setOcupado(false);
        }
      }}
    >
      <TextInput
        size="sm"
        label="Mensaje"
        value={texto}
        onChange={(v) => setTexto(v)}
        placeholder="Qué queremos que se repita"
      />
      <TextInput
        size="sm"
        label="Términos de búsqueda, separados por coma"
        value={terminos}
        onChange={(v) => setTerminos(v)}
        placeholder="frase exacta, #hashtag"
      />
      <div className="evd-form-acts">
        <span className="wana-primary-btn">
          <Button
            type="submit"
            variant="primary"
            size="sm"
            label={inicial ? 'Guardar cambios' : 'Añadir mensaje'}
            isDisabled={ocupado || !texto.trim()}
          />
        </span>
        <Button type="button" variant="secondary" size="sm" label="Cancelar" onClick={cerrar} />
      </div>
    </form>
  );
}

export function Ficha({
  evento,
  mensajes,
  narrativas,
  puedeEditar,
  guardando,
  cancelar,
}: {
  evento: Evento;
  mensajes: EventoMensaje[];
  narrativas: Narrativa[];
  puedeEditar: boolean;
  guardando: boolean;
  cancelar: () => void;
}) {
  const campana = useCampana();
  const { aviso } = useAcciones();
  const [editando, setEditando] = useState<string | null>(null);
  const [confirmando, setConfirmando] = useState<string | null>(null);

  const responsable = useTabla<PersonaVisible>(
    'v_personas_campana',
    { eq: { id: evento.responsable_id ?? '' }, limite: 1 },
    !!evento.responsable_id,
  );
  const { antes, despues } = ventanasDe(evento);
  const narrativa = narrativas.find((n) => n.id === evento.narrativa_id) ?? null;
  const region = typeof evento.extra?.estado_region === 'string' ? (evento.extra.estado_region as string) : null;
  const horaFin = typeof evento.extra?.hora_fin === 'string' ? (evento.extra.hora_fin as string) : null;

  const varios = evento.fecha_fin && evento.fecha_inicio && evento.fecha_fin !== evento.fecha_inicio;
  const filas: Array<[string, string | null]> = [
    ['Tipo y origen', `${evento.tipo} · ${origenTexto(evento.origen)}${evento.es_crisis ? ' · crisis' : ''}`],
    [
      'Fecha',
      evento.fecha_inicio
        ? varios
          ? `${rango(evento.fecha_inicio, evento.fecha_fin)} de ${evento.fecha_inicio.slice(0, 4)}`
          : fecha(evento.fecha_inicio, 'completo')
        : null,
    ],
    ['Hora', evento.hora ? (horaFin ? `${evento.hora} a ${horaFin}` : evento.hora) : null],
    ['Sede', [evento.sede, evento.ciudad].filter(Boolean).join(', ') || null],
    ['Ciudad y estado', [evento.ciudad, region].filter(Boolean).join(', ') || null],
    ['Objetivo', evento.objetivos],
    ['Narrativa a impulsar', narrativa?.nombre ?? null],
    ['Ventana de medición', `${antes} horas antes y ${despues} horas después`],
    ['Asistencia', evento.asistencia != null ? `${evento.asistencia.toLocaleString('en-US')} personas` : null],
    [
      'Responsable',
      evento.responsable_id
        ? responsable.datos[0]?.nombre_corto ?? 'Equipo de la campaña'
        : responsableEquipo(evento.extra),
    ],
  ];

  async function guardarMensaje(texto: string, terminos: string[], m?: EventoMensaje) {
    try {
      if (m) await db.cambiar<EventoMensaje>('evento_mensajes', m.id, { texto, terminos });
      else {
        await db.crear<EventoMensaje>('evento_mensajes', {
          campana_id: campana.id,
          evento_id: evento.id,
          texto,
          terminos,
          orden: Math.max(0, ...mensajes.map((x) => x.orden)) + 1,
        });
      }
      aviso(m ? 'Mensaje actualizado' : 'Mensaje añadido. Se mide cuando se procese la ventana del evento.');
    } catch (e) {
      aviso(errorTexto(e));
      throw e;
    }
  }

  async function quitar(m: EventoMensaje) {
    setConfirmando(null);
    try {
      await db.borrar('evento_mensajes', m.id);
      aviso('Mensaje quitado');
    } catch (e) {
      aviso(errorTexto(e));
    }
  }

  const cancelable =
    puedeEditar && (evento.estado === 'Borrador' || evento.estado === 'Programado' || evento.estado === 'En curso');

  return (
    <div className="evd-grid-2">
      {/* Left column (#fff): Ficha del evento */}
      <section className="evd-col-main">
        <div className="evd-sec-head">
          <div className="evd-sec-title">
            <h2>Ficha del evento</h2>
          </div>
        </div>

        <div className="evd-rows">
          {filas.map(([l, v]) => (
            <div className="evd-kv-row" key={l}>
              <span className="evd-kv-label">{l}</span>
              <span className={v ? 'evd-kv-val' : 'evd-kv-val is-empty'}>{v ?? 'Sin definir'}</span>
            </div>
          ))}
        </div>

        {cancelable ? (
          <div className="evd-sec-foot">
            {confirmando === 'cancelar' ? (
              <Confirmar
                pregunta="¿Cancelar este evento? Se puede reprogramar después."
                si="Sí, cancelar"
                no="No, mantenerlo"
                ocupado={guardando}
                alConfirmar={() => {
                  setConfirmando(null);
                  cancelar();
                }}
                alCancelar={() => setConfirmando(null)}
              />
            ) : (
              <button
                type="button"
                className="evd-text-btn is-danger"
                disabled={guardando}
                onClick={() => setConfirmando('cancelar')}
              >
                Cancelar evento
              </button>
            )}
          </div>
        ) : null}
      </section>

      {/* Right column (#FAFBF9): Mensajes clave & Hashtags oficiales */}
      <section className="evd-col-side">
        <div className="evd-sec-head">
          <div className="evd-sec-title">
            <h2>Mensajes clave</h2>
            <span className="evd-count">
              {mensajes.length ? `${mensajes.length} ${mensajes.length === 1 ? 'mensaje' : 'mensajes'}` : 'Ninguno'}
            </span>
          </div>
          {puedeEditar && editando !== 'nuevo' ? (
            <Button
              variant="secondary"
              size="sm"
              label="Añadir mensaje"
              onClick={() => setEditando('nuevo')}
            />
          ) : null}
        </div>

        {editando === 'nuevo' ? (
          <div className="evd-form-band">
            <FormMensaje guardar={(t, ts) => guardarMensaje(t, ts)} cerrar={() => setEditando(null)} />
          </div>
        ) : null}

        {mensajes.length ? (
          <div className="evd-rows">
            {mensajes.map((m) =>
              editando === m.id ? (
                <div className="evd-form-band" key={m.id}>
                  <FormMensaje
                    inicial={m}
                    guardar={(t, ts) => guardarMensaje(t, ts, m)}
                    cerrar={() => setEditando(null)}
                  />
                </div>
              ) : (
                <div className="evd-item-row" key={m.id}>
                  <div className="evd-item-main">
                    <span className="evd-item-title">{m.texto}</span>
                    <span className="evd-item-meta">
                      {m.terminos.length ? `Términos: ${m.terminos.join(', ')}` : 'Sin términos de búsqueda'}
                    </span>
                  </div>
                  {puedeEditar ? (
                    confirmando === m.id ? (
                      <Confirmar
                        pregunta="¿Quitar este mensaje?"
                        si="Sí, quitar"
                        alConfirmar={() => quitar(m)}
                        alCancelar={() => setConfirmando(null)}
                      />
                    ) : (
                      <div className="evd-mini-acts">
                        <button
                          type="button"
                          className="evd-text-btn"
                          onClick={() => setEditando(m.id)}
                          aria-label={`Editar ${m.texto}`}
                        >
                          Editar
                        </button>
                        {m.menciones == null ? (
                          <button
                            type="button"
                            className="evd-text-btn"
                            onClick={() => setConfirmando(m.id)}
                            aria-label={`Quitar ${m.texto}`}
                          >
                            Quitar
                          </button>
                        ) : null}
                      </div>
                    )
                  ) : null}
                </div>
              ),
            )}
          </div>
        ) : (
          <div className="evd-empty-inline">
            <EmptyState
              isCompact
              title="Sin mensajes clave"
              description="Cada mensaje lleva sus propios términos y después del evento se mide cuánto lo repitieron terceros."
            />
          </div>
        )}

        <div className="evd-subband">
          <span className="evd-subhead-label">Hashtags oficiales</span>
          {evento.hashtags.length ? (
            <div className="evd-tags">
              {evento.hashtags.map((h) => (
                <span key={h} className="evd-tag">
                  {h}
                </span>
              ))}
            </div>
          ) : (
            <span className="evd-item-meta">Sin hashtags oficiales.</span>
          )}
        </div>

        {mensajes.length ? (
          <div className="evd-sec-foot">
            <span className="evd-item-meta">
              Cada mensaje lleva sus propios términos de búsqueda. Después del evento se mide cuánto lo repitieron terceros.
            </span>
          </div>
        ) : null}
      </section>
    </div>
  );
}
