// Pestaña Participantes: figuras en el evento (evento_participantes). Solo se añaden figuras que ya están en seguimiento.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { db } from '../../lib/db';
import { REL, iniciales, neto, num } from '../../lib/formato';
import { useAcciones } from '../../shell/Acciones';
import { useCampana } from '../../shell/Campana';
import { Icono } from '../../shell/Iconos';
import { Confirmar } from '../../shell/Estados';
import type { Evento, EventoParticipante, FiguraCampana } from '../../lib/tipos';
import { REL_DOT, ROLES, errorTexto, midiendo } from './util';

export function Participantes({
  evento,
  participantes,
  figuras,
  puedeEditar,
}: {
  evento: Evento;
  participantes: EventoParticipante[];
  figuras: FiguraCampana[];
  puedeEditar: boolean;
}) {
  const campana = useCampana();
  const base = `/c/${campana.id}`;
  const { aviso } = useAcciones();
  const [abierto, setAbierto] = useState(false);
  const [figuraId, setFiguraId] = useState('');
  const [rol, setRol] = useState('Invitada/o');
  const [ocupado, setOcupado] = useState(false);
  const [quitando, setQuitando] = useState<string | null>(null);

  const porFigura = new Map(figuras.map((f) => [f.figura_id, f]));
  const disponibles = figuras.filter((f) => !participantes.some((p) => p.figura_id === f.figura_id));
  const medido = participantes.some((p) => p.menciones != null);

  async function anadir(e: React.FormEvent) {
    e.preventDefault();
    if (!figuraId) return;
    setOcupado(true);
    try {
      await db.crear<EventoParticipante>('evento_participantes', {
        campana_id: campana.id,
        evento_id: evento.id,
        figura_id: figuraId,
        rol,
        orden: Math.max(0, ...participantes.map((p) => p.orden)) + 1,
      });
      aviso(
        midiendo(evento.estado)
          ? 'Participante añadido. Sus cifras aparecen cuando se procese la ventana.'
          : 'Participante añadido',
      );
      setAbierto(false);
      setFiguraId('');
      setRol('Invitada/o');
    } catch (err) {
      aviso(errorTexto(err));
    } finally {
      setOcupado(false);
    }
  }

  async function cambiarRol(p: EventoParticipante, nuevo: string) {
    try {
      await db.cambiar<EventoParticipante>('evento_participantes', p.id, { rol: nuevo });
      aviso('Rol actualizado');
    } catch (err) {
      aviso(errorTexto(err));
    }
  }

  async function quitar(p: EventoParticipante) {
    setQuitando(null);
    try {
      await db.borrar('evento_participantes', p.id);
      aviso('Participante quitado');
    } catch (err) {
      aviso(errorTexto(err));
    }
  }

  return (
    <div className="evd-content">
      <div className="evd-sec-head">
        <div className="evd-sec-title">
          <h2>Participantes</h2>
          <span className="evd-count">
            {participantes.length
              ? `${participantes.length} ${participantes.length === 1 ? 'participante' : 'participantes'}`
              : 'Sin participantes'}
          </span>
        </div>
        {puedeEditar && !abierto ? (
          <span className="wana-primary-btn">
            <Button
              variant="primary"
              size="sm"
              label="Añadir participante"
              icon={<Icono n="mas" g={2} />}
              isDisabled={!disponibles.length}
              onClick={() => setAbierto(true)}
            />
          </span>
        ) : null}
      </div>

      {abierto ? (
        <form className="evd-form-band evd-form" onSubmit={anadir} aria-label="Añadir participante">
          <div className="evd-form-row">
            <label className="evd-field">
              <span className="evd-field-label">Figura</span>
              <select
                className="evd-select"
                name="figura"
                value={figuraId}
                onChange={(e) => setFiguraId(e.target.value)}
                autoFocus
              >
                <option value="">Elige una figura</option>
                {disponibles.map((f) => (
                  <option key={f.figura_id} value={f.figura_id}>
                    {f.nombre} · {f.relacion}
                  </option>
                ))}
              </select>
            </label>
            <label className="evd-field">
              <span className="evd-field-label">Rol en el evento</span>
              <select
                className="evd-select"
                name="rol"
                value={rol}
                onChange={(e) => setRol(e.target.value)}
              >
                {ROLES.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="evd-form-acts">
            <span className="wana-primary-btn">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                label="Añadir"
                isDisabled={ocupado || !figuraId}
              />
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              label="Cancelar"
              onClick={() => setAbierto(false)}
            />
          </div>
        </form>
      ) : null}

      {participantes.length ? (
        <div className="evd-table-wrap">
          <table className="evd-table">
            <thead>
              <tr>
                <th scope="col">Figura</th>
                <th scope="col">Relación</th>
                <th scope="col">Rol en el evento</th>
                <th scope="col" className="r">Menciones en la ventana</th>
                <th scope="col" className="r">Sentimiento neto</th>
                {puedeEditar ? (
                  <th scope="col" className="r">
                    <span className="sr-only">Acciones</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {participantes.map((p) => {
                const f = porFigura.get(p.figura_id);
                const nombre = f?.nombre ?? p.figura_id;
                const cls = f ? REL[f.relacion].cls : 'watch';
                const esPropia = f?.relacion === 'Propia';

                return (
                  <tr key={p.id} className={esPropia ? 'evd-row is-propia' : 'evd-row'}>
                    <td>
                      <div className="evd-who">
                        <span className={`evd-ini ${cls}`} aria-hidden="true">
                          {f?.iniciales ?? iniciales(nombre)}
                        </span>
                        <div className="evd-id">
                          {f ? (
                            <Link className="evd-name" to={`${base}/figuras/${f.figura_id}`}>
                              {nombre}
                            </Link>
                          ) : (
                            <span className="evd-item-title">{nombre}</span>
                          )}
                          <span className="evd-item-meta">
                            {[f?.partido, f?.coalicion].filter(Boolean).join(' · ') || 'Sin partido'}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td>
                      {f ? (
                        esPropia ? (
                          <Badge variant="success" label="Propia" />
                        ) : (
                          <span className="evd-status-cell">
                            <StatusDot variant={REL_DOT[f.relacion] ?? 'neutral'} label={f.relacion} />
                            <span>{f.relacion}</span>
                          </span>
                        )
                      ) : (
                        <span className="evd-item-meta">Fuera de seguimiento</span>
                      )}
                    </td>
                    <td>
                      {puedeEditar ? (
                        <select
                          className="evd-select is-inline"
                          aria-label={`Rol de ${nombre}`}
                          value={p.rol}
                          onChange={(e) => cambiarRol(p, e.target.value)}
                        >
                          {(ROLES.includes(p.rol) ? ROLES : [p.rol, ...ROLES]).map((r) => (
                            <option key={r}>{r}</option>
                          ))}
                        </select>
                      ) : (
                        p.rol
                      )}
                    </td>
                    <td className="r">
                      {p.menciones != null ? (
                        <span className="evd-num">{num(p.menciones)}</span>
                      ) : (
                        <span className="evd-item-meta">Sin medir</span>
                      )}
                    </td>
                    <td className="r">
                      {p.neto != null ? (
                        <span className={p.neto >= 0 ? 'evd-neto tf' : 'evd-neto tu'}>{neto(p.neto)}</span>
                      ) : (
                        <span className="evd-item-meta">Sin medir</span>
                      )}
                    </td>
                    {puedeEditar ? (
                      <td className="r">
                        {quitando === p.id ? (
                          <Confirmar
                            pregunta={`¿Quitar a ${nombre} del evento?`}
                            si="Sí, quitar"
                            alConfirmar={() => quitar(p)}
                            alCancelar={() => setQuitando(null)}
                          />
                        ) : (
                          <button
                            type="button"
                            className="evd-text-btn"
                            onClick={() => setQuitando(p.id)}
                            aria-label={`Quitar a ${nombre}`}
                          >
                            Quitar
                          </button>
                        )}
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="evd-empty-inline">
          <EmptyState
            isCompact
            title="Sin participantes todavía"
            description="Los rivales en el mismo escenario también cuentan."
          />
        </div>
      )}

      <div className="evd-foot">
        <span>
          Solo se pueden añadir figuras que ya están en seguimiento en esta campaña.{' '}
          {puedeEditar && !disponibles.length ? (
            <>
              Todas ya participan.{' '}
              <Link className="evd-link" to={`${base}/figuras/nueva`}>
                Agregar una figura →
              </Link>
            </>
          ) : null}
          {!medido && participantes.length
            ? ' Las cifras por figura aparecen cuando se procesa la ventana de medición.'
            : ''}
        </span>
      </div>
    </div>
  );
}
