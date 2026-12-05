// Pestaña "Reglas de alerta": tabla plana con bordes de 1px, activar/pausar, edición y constructor.
// ?regla=nueva abre el constructor vacío; ?regla=<id> lo abre con esa regla.
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { db } from '../../lib/db';
import type { Campana, FiguraCampana, Persona, ReglaAlerta, Tema } from '../../lib/tipos';
import { useAcciones } from '../../shell/Acciones';
import { Icono } from '../../shell/Iconos';
import { momento, plural } from './comun';
import { Constructor } from './Constructor';

export function Reglas({ reglas, campana, temas, figuras, personas, internos, yo, puedeEditar }: {
  reglas: ReglaAlerta[]; campana: Campana; temas: Tema[]; figuras: FiguraCampana[];
  personas: Map<string, Persona>; internos: Persona[]; yo: Persona | null; puedeEditar: boolean;
}) {
  const { aviso } = useAcciones();
  const [params, setParams] = useSearchParams();
  const [creada, setCreada] = useState<string | null>(null);
  const [cambiando, setCambiando] = useState<string | null>(null);
  const abierta = puedeEditar ? params.get('regla') : null;
  const editando = abierta && abierta !== 'nueva' ? reglas.find((r) => r.id === abierta) ?? null : null;
  const construyendo = abierta === 'nueva' || !!editando;

  const abrir = (id: string | null) => {
    const n = new URLSearchParams(params);
    if (id) n.set('regla', id); else n.delete('regla');
    setParams(n, { replace: true });
  };

  async function alternar(r: ReglaAlerta) {
    setCambiando(r.id);
    try {
      await db.cambiar<ReglaAlerta>('reglas_alerta', r.id, { activa: !r.activa });
      aviso(r.activa ? `Regla "${r.nombre}" pausada` : `Regla "${r.nombre}" activa`);
    } catch (e) { aviso(e instanceof Error ? e.message : String(e)); } finally { setCambiando(null); }
  }

  const ordenNuevo = reglas.length ? Math.min(...reglas.map((r) => r.orden)) - 1 : 1;

  return (
    <div className="al-reglas">
      <div className="al-reglas-note" role="note">
        <span className="b">Las reglas todavía no vigilan.</span> Puedes crearlas, editarlas, activarlas o pausarlas, y quedan guardadas.
        La detección automática y el envío de avisos llegan con la ingesta: hasta entonces ninguna regla dispara alertas nuevas.
      </div>

      {creada ? (
        <div className="al-reglas-banner" role="status">
          <span>
            <span className="b">Regla guardada y activa.</span> "{creada}" queda lista y empezará a disparar alertas cuando se conecte la ingesta.
          </span>
          <Button variant="ghost" size="sm" label="Entendido" onClick={() => setCreada(null)} />
        </div>
      ) : null}

      {construyendo ? (
        <Constructor
          key={abierta ?? ''}
          regla={editando}
          campana={campana}
          temas={temas}
          figuras={figuras}
          personas={internos}
          yo={yo}
          ordenNuevo={ordenNuevo}
          alTerminar={(nombre) => { abrir(null); if (nombre) setCreada(nombre); }}
        />
      ) : null}

      {reglas.length ? (
        <section className="al-table-wrap" aria-label="Reglas de alerta">
          <table className="al-table">
            <thead>
              <tr>
                <th>Regla</th>
                <th>Umbral</th>
                <th>Alcance</th>
                <th>Entrega</th>
                <th>Destinatarios</th>
                <th>Disparos 30 d</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {reglas.map((r) => {
                const nombres = (r.destinatarios ?? []).map((d) => personas.get(d.persona_id)?.nombre).filter(Boolean).join(', ');
                const n = (r.destinatarios ?? []).length;
                return (
                  <tr key={r.id}>
                    <td>
                      <div className="al-regla-name">
                        {puedeEditar ? (
                          <button type="button" className="al-regla-link" onClick={() => abrir(r.id)} aria-label={`Editar la regla ${r.nombre}`}>
                            {r.nombre}
                          </button>
                        ) : (
                          <span className="b">{r.nombre}</span>
                        )}
                        <span className="al-regla-meta">
                          <span>{r.tipo ?? 'Sin disparador'}</span>
                          <span>·</span>
                          {r.severidad === 'Alta' ? (
                            <Badge variant="error" label="Alta" />
                          ) : (
                            <span>severidad {r.severidad.toLowerCase()}</span>
                          )}
                        </span>
                      </div>
                    </td>
                    <td>{r.condicion?.texto ?? 'Sin umbral'}</td>
                    <td>{r.condicion?.alcance_texto ?? 'Todas las figuras'}</td>
                    <td>
                      <span className="al-chan-list">
                        {(r.canales ?? []).map((c) => <span key={c} className="al-chan-tag">{c}</span>)}
                      </span>
                    </td>
                    <td title={nombres || undefined}>{n ? plural(n, 'persona', 'personas') : 'Nadie'}</td>
                    <td>
                      <div className="gr">
                        <span className="b">{r.disparos_30d}</span>
                        <span className="mu" style={{ whiteSpace: 'nowrap' }}>
                          {r.ultimo_disparo ? `Último: ${momento(r.ultimo_disparo, campana)}` : 'Sin disparos'}
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="al-state-cell">
                        <button
                          type="button"
                          className="swt"
                          role="switch"
                          aria-checked={r.activa}
                          aria-label={`${r.activa ? 'Pausar' : 'Activar'} la regla ${r.nombre}`}
                          disabled={!puedeEditar || cambiando === r.id}
                          onClick={() => void alternar(r)}
                        >
                          <i />
                        </button>
                        <StatusDot variant={r.activa ? 'success' : 'neutral'} label={r.activa ? 'Activa' : 'Pausada'} />
                        <span className={r.activa ? 'sm' : 'mu'}>{r.activa ? 'Activa' : 'Pausada'}</span>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ) : !construyendo ? (
        <div className="al-empty">
          <EmptyState
            title="Todavía no hay reglas de alerta"
            description={puedeEditar ? 'Una regla avisa cuando la conversación cambia de forma brusca.' : 'Quien administra la campaña puede crearlas.'}
            actions={puedeEditar ? (
              <span className="wana-primary-btn">
                <Button variant="primary" size="sm" label="Crear regla" icon={<Icono n="mas" g={2} />} onClick={() => abrir('nueva')} />
              </span>
            ) : undefined}
          />
        </div>
      ) : null}

      <p className="mu">
        Cada regla guarda su horario silencioso (23:00 a 6:00 para severidad media y baja; las alertas altas avisarían siempre).{' '}
        {puedeEditar ? 'Toca el nombre de una regla para editarla. ' : ''}
        Las alertas nunca asignan valor en dinero a la cobertura en medios.
      </p>
    </div>
  );
}
