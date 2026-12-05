// Balance (eventos.veredicto), aprendizajes (eventos.aprendizajes) y notas del equipo (notas_internas, el rol Cliente no las ve).
import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { TextArea } from '@astryxdesign/core/TextArea';
import { db } from '../../lib/db';
import { useTabla } from '../../lib/hooks';
import { cuando } from '../../lib/formato';
import { useAcciones } from '../../shell/Acciones';
import { hoyDe, useCampana, useRol } from '../../shell/Campana';
import { Confirmar } from '../../shell/Estados';
import { useSesion } from '../../shell/Sesion';
import type { Evento, NotaInterna, PersonaVisible } from '../../lib/tipos';
import { errorTexto } from './util';

/** Campo de texto largo que se guarda en una columna de eventos. */
function Editor({
  valor,
  etiqueta,
  placeholder,
  guardar,
  cerrar,
}: {
  valor: string;
  etiqueta: string;
  placeholder: string;
  guardar: (v: string) => Promise<void>;
  cerrar: () => void;
}) {
  const [texto, setTexto] = useState(valor);
  const [ocupado, setOcupado] = useState(false);

  return (
    <form
      className="evd-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setOcupado(true);
        try {
          await guardar(texto.trim());
          cerrar();
        } catch {
          /* el aviso ya se mostró */
        } finally {
          setOcupado(false);
        }
      }}
    >
      <TextArea
        size="sm"
        label={etiqueta}
        isLabelHidden
        rows={3}
        placeholder={placeholder}
        value={texto}
        onChange={(v) => setTexto(v)}
      />
      <div className="evd-form-acts">
        <span className="wana-primary-btn">
          <Button
            type="submit"
            variant="primary"
            size="sm"
            label="Guardar"
            isDisabled={ocupado || texto.trim() === valor.trim()}
          />
        </span>
        <Button type="button" variant="secondary" size="sm" label="Cancelar" onClick={cerrar} />
      </div>
    </form>
  );
}

function useGuardarEvento(evento: Evento) {
  const { aviso } = useAcciones();
  return async (cambios: Partial<Evento>, ok: string) => {
    try {
      await db.cambiar<Evento>('eventos', evento.id, cambios);
      aviso(ok);
    } catch (e) {
      aviso(errorTexto(e));
      throw e;
    }
  };
}

export function Balance({ evento, puedeEditar }: { evento: Evento; puedeEditar: boolean }) {
  const [abierto, setAbierto] = useState(false);
  const guardar = useGuardarEvento(evento);

  const editor = abierto ? (
    <Editor
      valor={evento.veredicto ?? ''}
      etiqueta="Balance del evento"
      placeholder="En una o dos frases: quién ganó la conversación y qué mensaje aterrizó"
      guardar={(v) => guardar({ veredicto: v || null }, v ? 'Balance guardado' : 'Balance borrado')}
      cerrar={() => setAbierto(false)}
    />
  ) : null;

  if (evento.veredicto && !abierto) {
    return (
      <section className="evd-balance-band">
        <div className="evd-balance-head">
          <span className="evd-balance-kicker">
            Balance{evento.estado === 'En análisis' ? ' preliminar' : ''}
          </span>
          {puedeEditar ? (
            <button type="button" className="evd-text-btn" onClick={() => setAbierto(true)}>
              Editar
            </button>
          ) : null}
        </div>
        <p className="evd-balance-text">{evento.veredicto}</p>
      </section>
    );
  }

  return (
    <section className="evd-sec">
      <div className="evd-sec-head">
        <div className="evd-sec-title">
          <h2>Balance</h2>
        </div>
        {puedeEditar && !abierto && evento.estado !== 'En curso' ? (
          <Button
            variant="secondary"
            size="sm"
            label="Escribir balance"
            onClick={() => setAbierto(true)}
          />
        ) : null}
      </div>
      <div className="evd-sec-body">
        {editor ?? (
          <span className="evd-item-meta">
            {evento.estado === 'En curso'
              ? 'El evento sigue en curso. El balance se escribe al terminar.'
              : 'Todavía no hay balance del equipo para este evento.'}
          </span>
        )}
      </div>
    </section>
  );
}

export function Aprendizajes({
  evento,
  puedeEditar,
  proximo,
}: {
  evento: Evento;
  puedeEditar: boolean;
  proximo: string | null;
}) {
  const [abierto, setAbierto] = useState(false);
  const guardar = useGuardarEvento(evento);
  const hay = !!evento.aprendizajes;

  return (
    <section className="evd-sec">
      <div className="evd-sec-head">
        <div className="evd-sec-title">
          <h2>Aprendizajes</h2>
          <span className="evd-count">
            {hay ? 'Alimentan el reporte post-evento' : 'Sin registrar'}
          </span>
        </div>
        {puedeEditar && !abierto ? (
          <Button
            variant="secondary"
            size="sm"
            label={hay ? 'Editar' : 'Añadir aprendizajes'}
            onClick={() => setAbierto(true)}
          />
        ) : null}
      </div>
      <div className="evd-sec-body">
        {abierto ? (
          <Editor
            valor={evento.aprendizajes ?? ''}
            etiqueta="Aprendizajes del evento"
            placeholder={`Qué funcionó, qué no y qué cambiamos${proximo ? ` para ${proximo}` : ''}`}
            guardar={(v) =>
              guardar({ aprendizajes: v || null }, v ? 'Aprendizajes guardados' : 'Aprendizajes borrados')
            }
            cerrar={() => setAbierto(false)}
          />
        ) : hay ? (
          <p className="evd-pre">{evento.aprendizajes}</p>
        ) : (
          <span className="evd-item-meta">
            Aún no hay aprendizajes. Lo que se escriba aquí alimenta el reporte post-evento.
          </span>
        )}
      </div>
    </section>
  );
}

export function NotasEquipo({ evento, puedeEditar }: { evento: Evento; puedeEditar: boolean }) {
  const campana = useCampana();
  const hoy = hoyDe(campana);
  const { esCliente } = useRol();
  const { persona } = useSesion();
  const { aviso } = useAcciones();
  const [texto, setTexto] = useState('');
  const [abierto, setAbierto] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [borrando, setBorrando] = useState<string | null>(null);

  const notas = useTabla<NotaInterna>(
    'notas_internas',
    { eq: { campana_id: campana.id, entidad: 'evento', entidad_id: evento.id }, orden: [['creada_en', 'desc']] },
    !esCliente,
  );
  const personas = useTabla<PersonaVisible>('v_personas_campana', {}, !esCliente);

  if (esCliente) return null;

  const nombre = (id: string | null) => personas.datos.find((p) => p.id === id)?.nombre_corto ?? 'Equipo';

  async function crear(e: React.FormEvent) {
    e.preventDefault();
    if (!texto.trim()) return;
    setOcupado(true);
    try {
      await db.crear<NotaInterna>('notas_internas', {
        campana_id: campana.id,
        entidad: 'evento',
        entidad_id: evento.id,
        texto: texto.trim(),
        autor_id: persona?.id ?? null,
      });
      aviso('Nota guardada. Solo la ve el equipo.');
      setTexto('');
      setAbierto(false);
    } catch (err) {
      aviso(errorTexto(err));
    } finally {
      setOcupado(false);
    }
  }

  async function borrar(n: NotaInterna) {
    setBorrando(null);
    try {
      await db.borrar('notas_internas', n.id);
      aviso('Nota borrada');
    } catch (err) {
      aviso(errorTexto(err));
    }
  }

  return (
    <section className="evd-sec evd-sec-tint">
      <div className="evd-sec-head">
        <div className="evd-sec-title">
          <h2>Notas del equipo</h2>
          <span className="evd-count">Solo internas · no se exportan al cliente</span>
        </div>
        {puedeEditar && !abierto ? (
          <Button variant="secondary" size="sm" label="Añadir nota" onClick={() => setAbierto(true)} />
        ) : null}
      </div>

      {abierto ? (
        <div className="evd-form-band">
          <form className="evd-form" onSubmit={crear}>
            <TextArea
              size="sm"
              label="Nota del equipo"
              isLabelHidden
              rows={3}
              placeholder="Contexto, pendientes o dudas sobre este evento"
              value={texto}
              onChange={(v) => setTexto(v)}
            />
            <div className="evd-form-acts">
              <span className="wana-primary-btn">
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  label="Guardar nota"
                  isDisabled={ocupado || !texto.trim()}
                />
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                label="Cancelar"
                onClick={() => {
                  setAbierto(false);
                  setTexto('');
                }}
              />
            </div>
          </form>
        </div>
      ) : null}

      {notas.error ? (
        <div className="evd-sec-body">
          <span className="evd-item-meta">{notas.error}</span>
        </div>
      ) : notas.datos.length ? (
        <div className="evd-rows">
          {notas.datos.map((n) => (
            <div className="evd-item-row" key={n.id}>
              <div className="evd-item-main">
                <span className="evd-pre">{n.texto}</span>
                <span className="evd-item-meta">
                  {nombre(n.autor_id)} · {cuando(n.creada_en, hoy, campana.zona_horaria)}
                </span>
              </div>
              {puedeEditar && n.autor_id === persona?.id ? (
                borrando === n.id ? (
                  <Confirmar
                    pregunta="¿Borrar esta nota?"
                    si="Sí, borrar"
                    alConfirmar={() => borrar(n)}
                    alCancelar={() => setBorrando(null)}
                  />
                ) : (
                  <button type="button" className="evd-text-btn" onClick={() => setBorrando(n.id)}>
                    Borrar
                  </button>
                )
              ) : null}
            </div>
          ))}
        </div>
      ) : !abierto ? (
        <div className="evd-sec-body">
          <span className="evd-item-meta">Aún no hay notas del equipo.</span>
        </div>
      ) : null}
    </section>
  );
}
