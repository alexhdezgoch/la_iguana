// Configuración: términos de búsqueda y cuentas sociales por figura.
// Lee campanas (useCampanas), terminos y v_figuras_campana. Escribe en terminos y figuras.cuentas.
import { useMemo, useState, type FormEvent } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useAcciones } from '../../shell/Acciones';
import { useCampanas, usePagina } from '../../shell/Campana';
import { Carga, Confirmar } from '../../shell/Estados';
import { Icono } from '../../shell/Iconos';
import { db } from '../../lib/db';
import { useConsulta, useTabla } from '../../lib/hooks';
import type { Cuenta, Figura, FiguraCampana, Relacion, RolCampana, Termino } from '../../lib/tipos';

const TIPOS_TERMINO = ['Nombre', 'Apodo', 'Hashtag', 'Término', 'Exclusión'] as const;
type TipoTermino = (typeof TIPOS_TERMINO)[number];

const REDES = ['X', 'Instagram', 'TikTok', 'Facebook', 'YouTube'] as const;
type RedSocial = (typeof REDES)[number];

const REL_DOT: Record<Relacion, StatusDotVariant> = {
  Propia: 'success',
  Aliada: 'accent',
  Rival: 'warning',
  'A observar': 'neutral',
};

function normalizarHandle(raw: string): string {
  const limpio = raw.trim().replace(/^@+/, '').replace(/\s+/g, '');
  return limpio ? `@${limpio}` : '';
}

function normalizarTermino(raw: string, tipo: TipoTermino): string {
  const limpio = raw.trim();
  if (!limpio) return '';
  if (tipo === 'Hashtag') {
    const sinHash = limpio.replace(/^#+/, '').replace(/\s+/g, '');
    return sinHash ? `#${sinHash}` : '';
  }
  return limpio;
}

function claveTexto(s: string): string {
  return s.trim().toLowerCase();
}

const TERMINOS_CSS = `
.page.pg-terminos {
  max-width: none;
  padding: 0;
  gap: 0;
  background: #fff;
  min-height: calc(100vh - 49px);
  display: flex;
  flex-direction: column;
}
.page.pg-terminos > * {
  animation: none;
}
.pg-terminos .wana-primary-btn button {
  background: #285A32 !important;
  color: #fff !important;
  border-color: #285A32 !important;
}
.pg-terminos .wana-primary-btn button:hover:not(:disabled) {
  background: #1F4727 !important;
}
.pg-terminos .tm-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  min-height: 48px;
  padding: 8px 20px;
  border-bottom: 1px solid var(--div);
  background: #fff;
}
.pg-terminos .tm-bar-left {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 12px;
  min-width: 0;
}
.pg-terminos .tm-h1 {
  font: 600 18px/24px 'Libre Franklin', system-ui, sans-serif;
  letter-spacing: -0.015em;
  color: var(--ink);
  margin: 0;
}
.pg-terminos .tm-summary {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 16px;
  color: var(--ink3);
  font-variant-numeric: tabular-nums;
}
.pg-terminos .tm-summary b {
  color: var(--ink);
  font-weight: 600;
}
.pg-terminos .tm-sep {
  opacity: 0.45;
}
.pg-terminos .tm-bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
.pg-terminos .tm-camp-label {
  font-size: 12px;
  color: var(--ink3);
  white-space: nowrap;
}
.pg-terminos .tm-select {
  height: 28px;
  padding: 0 24px 0 9px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: #fff;
  color: var(--ink);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  cursor: pointer;
}
.pg-terminos .tm-select:hover:not(:disabled) {
  border-color: rgb(22 32 25 / .22);
}
.pg-terminos .tm-select:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.pg-terminos .tm-section {
  border-bottom: 1px solid var(--div);
}
.pg-terminos .tm-section:last-child {
  border-bottom: 0;
}
.pg-terminos .tm-sec-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px 12px;
  padding: 14px 20px 10px;
  background: #FAFBF9;
  border-bottom: 1px solid var(--div);
}
.pg-terminos .tm-h2 {
  font: 600 14px/20px 'Libre Franklin', system-ui, sans-serif;
  letter-spacing: -0.01em;
  color: var(--ink);
  margin: 0;
}
.pg-terminos .tm-meta {
  font-size: 12px;
  color: var(--ink3);
  font-variant-numeric: tabular-nums;
}
.pg-terminos .tm-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px 20px;
  background: #fff;
  border-bottom: 1px solid var(--div);
}
.pg-terminos .tm-form-text {
  flex: 1 1 220px;
  max-width: 340px;
  min-width: 180px;
}
.pg-terminos .tm-form-err {
  width: 100%;
  font-size: 12px;
  color: #B42318;
}
.pg-terminos .tm-table-wrap {
  width: 100%;
  overflow-x: auto;
}
.pg-terminos .tm-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
  line-height: 20px;
}
.pg-terminos .tm-table thead th {
  text-align: left;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--ink3);
  padding: 8px 12px;
  border-bottom: 1px solid var(--div);
  background: #fff;
  white-space: nowrap;
}
.pg-terminos .tm-table thead th:first-child,
.pg-terminos .tm-table tbody td:first-child {
  padding-left: 20px;
}
.pg-terminos .tm-table thead th:last-child,
.pg-terminos .tm-table tbody td:last-child {
  padding-right: 20px;
}
.pg-terminos .tm-table tbody td {
  padding: 9px 12px;
  border-bottom: 1px solid var(--div);
  vertical-align: middle;
  color: var(--ink);
}
.pg-terminos .tm-table tbody tr:last-child td {
  border-bottom: 0;
}
.pg-terminos .tm-table tbody tr:hover {
  background: #FAFBF9;
}
.pg-terminos .tm-term-txt {
  font-weight: 500;
  color: var(--ink);
}
.pg-terminos .tm-term-txt.is-paused {
  color: var(--ink3);
  text-decoration: line-through;
}
.pg-terminos .tm-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--ink2);
  white-space: nowrap;
}
.pg-terminos .tm-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  white-space: nowrap;
}
.pg-terminos .tm-empty {
  padding: 36px 20px;
}
.pg-terminos .tm-fig-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 160px;
}
.pg-terminos .tm-fig-name {
  font-weight: 600;
  color: var(--ink);
}
.pg-terminos .tm-fig-rel {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--ink3);
}
.pg-terminos .tm-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.pg-terminos .tm-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 6px 2px 8px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: #FAFBF9;
  font-size: 12.5px;
  line-height: 18px;
  color: var(--ink);
}
.pg-terminos .tm-chip-red {
  font-size: 11px;
  font-weight: 600;
  color: var(--ink3);
}
.pg-terminos .tm-chip-handle {
  font-weight: 500;
  color: var(--ink);
}
.pg-terminos .tm-chip-x {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--ink3);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}
.pg-terminos .tm-chip-x:hover:not(:disabled) {
  background: rgb(22 32 25 / .08);
  color: var(--ink);
}
.pg-terminos .tm-chip-x:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.pg-terminos .tm-handle-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.pg-terminos .tm-handle-input {
  width: 160px;
}
.pg-terminos .tm-readonly {
  padding: 8px 20px;
  border-bottom: 1px solid var(--div);
  background: #FAFBF9;
  font-size: 12.5px;
  color: var(--ink3);
}
`;

export function Terminos() {
  usePagina('Términos y cuentas', [{ texto: 'Configuración' }]);
  const { aviso } = useAcciones();
  const { campanas, cargando: cargandoCampanas, error: errorCampanas } = useCampanas();

  const [campanaElegida, setCampanaElegida] = useState<string>('');
  const cid = useMemo(() => {
    if (campanaElegida && campanas.some((c) => c.id === campanaElegida)) return campanaElegida;
    const real = campanas.find((c) => !c.es_demo);
    return real?.id ?? campanas[0]?.id ?? '';
  }, [campanaElegida, campanas]);

  const terminos = useTabla<Termino>('terminos', { eq: { campana_id: cid }, orden: 'orden' }, !!cid);
  const figuras = useTabla<FiguraCampana>('v_figuras_campana', { eq: { campana_id: cid }, orden: 'orden' }, !!cid);
  const rolQuery = useConsulta<RolCampana | null>(
    () => (cid ? db.rpc<RolCampana | null>('mi_rol', { p_campana: cid }) : Promise.resolve(null)),
    [cid],
    null,
  );
  const puedeEditar = rolQuery.datos === 'Administración' || rolQuery.datos === 'Análisis';
  const soloLectura = !rolQuery.cargando && !puedeEditar;

  // Formulario de nuevo término
  const [texto, setTexto] = useState('');
  const [tipo, setTipo] = useState<TipoTermino>('Término');
  const [figuraId, setFiguraId] = useState('');
  const [guardandoTermino, setGuardandoTermino] = useState(false);
  const [errorTermino, setErrorTermino] = useState<string | null>(null);
  const [terminoOcupadoId, setTerminoOcupadoId] = useState<string | null>(null);
  const [confirmandoId, setConfirmandoId] = useState<string | null>(null);

  // Controles en línea para agregar cuentas por figura
  const [borradorCuenta, setBorradorCuenta] = useState<Record<string, { red: RedSocial; usuario: string }>>({});
  const [figuraOcupadaId, setFiguraOcupadaId] = useState<string | null>(null);
  const [errorCuenta, setErrorCuenta] = useState<Record<string, string | null>>({});

  const figurasPorId = useMemo(
    () => new Map(figuras.datos.map((f) => [f.figura_id, f])),
    [figuras.datos],
  );

  const activos = useMemo(() => terminos.datos.filter((t) => t.activo).length, [terminos.datos]);
  const pausados = terminos.datos.length - activos;
  const totalCuentas = useMemo(
    () => figuras.datos.reduce((sum, f) => sum + (Array.isArray(f.cuentas) ? f.cuentas.length : 0), 0),
    [figuras.datos],
  );

  const cambiarCampana = (nuevoId: string) => {
    setCampanaElegida(nuevoId);
    setFiguraId('');
    setErrorTermino(null);
    setConfirmandoId(null);
    setErrorCuenta({});
  };

  async function agregarTermino(e: FormEvent) {
    e.preventDefault();
    if (!cid || !puedeEditar) return;
    const limpio = normalizarTermino(texto, tipo);
    if (!limpio) {
      setErrorTermino('Escribe un término antes de agregarlo.');
      return;
    }
    const yaExiste = terminos.datos.some((t) => claveTexto(t.texto) === claveTexto(limpio));
    if (yaExiste) {
      setErrorTermino(`"${limpio}" ya existe en esta campaña.`);
      return;
    }
    setGuardandoTermino(true);
    setErrorTermino(null);
    try {
      const orden = terminos.datos.length
        ? Math.max(...terminos.datos.map((t) => t.orden ?? 0)) + 1
        : 1;
      await db.crear<Termino>('terminos', {
        campana_id: cid,
        figura_id: figuraId || null,
        texto: limpio,
        tipo,
        activo: true,
        orden,
      });
      setTexto('');
      aviso(`Término "${limpio}" agregado.`);
    } catch (err) {
      setErrorTermino(err instanceof Error ? err.message : String(err));
    } finally {
      setGuardandoTermino(false);
    }
  }

  async function alternarTermino(t: Termino) {
    if (!puedeEditar) return;
    setTerminoOcupadoId(t.id);
    setErrorTermino(null);
    try {
      const siguiente = !t.activo;
      await db.cambiar<Termino>('terminos', t.id, { activo: siguiente });
      aviso(siguiente ? `Término "${t.texto}" activado.` : `Término "${t.texto}" pausado.`);
    } catch (err) {
      setErrorTermino(err instanceof Error ? err.message : String(err));
    } finally {
      setTerminoOcupadoId(null);
    }
  }

  async function eliminarTermino(t: Termino) {
    if (!puedeEditar) return;
    setTerminoOcupadoId(t.id);
    setErrorTermino(null);
    try {
      await db.borrar('terminos', t.id);
      setConfirmandoId(null);
      aviso(`Término "${t.texto}" eliminado.`);
    } catch (err) {
      setErrorTermino(err instanceof Error ? err.message : String(err));
    } finally {
      setTerminoOcupadoId(null);
    }
  }

  const estadoBorrador = (fid: string) => borradorCuenta[fid] ?? { red: 'X' as RedSocial, usuario: '' };

  async function agregarCuenta(e: FormEvent, f: FiguraCampana) {
    e.preventDefault();
    if (!puedeEditar) return;
    const actual = estadoBorrador(f.figura_id);
    const usuario = normalizarHandle(actual.usuario);
    if (!usuario) {
      setErrorCuenta((prev) => ({ ...prev, [f.figura_id]: 'Escribe un usuario (ej. @cuenta).' }));
      return;
    }
    const existentes: Cuenta[] = Array.isArray(f.cuentas) ? f.cuentas : [];
    const repetida = existentes.some(
      (c) => c.red.toLowerCase() === actual.red.toLowerCase() && claveTexto(normalizarHandle(c.usuario)) === claveTexto(usuario),
    );
    if (repetida) {
      setErrorCuenta((prev) => ({ ...prev, [f.figura_id]: `${actual.red} ${usuario} ya está guardada.` }));
      return;
    }
    setFiguraOcupadaId(f.figura_id);
    setErrorCuenta((prev) => ({ ...prev, [f.figura_id]: null }));
    try {
      const nextCuentas: Cuenta[] = [...existentes, { red: actual.red, usuario }];
      await db.cambiar<Figura>('figuras', f.figura_id, { cuentas: nextCuentas });
      setBorradorCuenta((prev) => ({ ...prev, [f.figura_id]: { red: actual.red, usuario: '' } }));
      aviso(`Cuenta ${usuario} (${actual.red}) agregada a ${f.nombre}.`);
    } catch (err) {
      setErrorCuenta((prev) => ({
        ...prev,
        [f.figura_id]: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setFiguraOcupadaId(null);
    }
  }

  async function quitarCuenta(f: FiguraCampana, idx: number) {
    if (!puedeEditar) return;
    const existentes: Cuenta[] = Array.isArray(f.cuentas) ? f.cuentas : [];
    const removida = existentes[idx];
    const nextCuentas = existentes.filter((_, i) => i !== idx);
    setFiguraOcupadaId(f.figura_id);
    setErrorCuenta((prev) => ({ ...prev, [f.figura_id]: null }));
    try {
      await db.cambiar<Figura>('figuras', f.figura_id, { cuentas: nextCuentas });
      aviso(`Cuenta ${removida?.usuario ?? ''} eliminada de ${f.nombre}.`);
    } catch (err) {
      setErrorCuenta((prev) => ({
        ...prev,
        [f.figura_id]: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setFiguraOcupadaId(null);
    }
  }

  const estadosCarga = [
    { cargando: cargandoCampanas, error: errorCampanas },
    ...(cid ? [terminos, figuras] : []),
  ];

  return (
    <Carga estados={estadosCarga}>
      <style>{TERMINOS_CSS}</style>
      <main className="page pg-terminos">
        <header className="tm-bar">
          <div className="tm-bar-left">
            <h1 className="tm-h1">Términos y cuentas</h1>
            {cid ? (
              <span className="tm-summary">
                <b>{activos}</b> {activos === 1 ? 'término activo' : 'términos activos'}
                {pausados > 0 ? (
                  <>
                    <span className="tm-sep" aria-hidden="true">·</span>
                    <span><b>{pausados}</b> {pausados === 1 ? 'pausado' : 'pausados'}</span>
                  </>
                ) : null}
                <span className="tm-sep" aria-hidden="true">·</span>
                <span><b>{totalCuentas}</b> {totalCuentas === 1 ? 'cuenta social' : 'cuentas sociales'}</span>
              </span>
            ) : null}
          </div>

          {campanas.length > 0 ? (
            <div className="tm-bar-right">
              <label htmlFor="tm-campana-select" className="tm-camp-label">Campaña</label>
              <select
                id="tm-campana-select"
                className="tm-select"
                value={cid}
                onChange={(e) => cambiarCampana(e.target.value)}
              >
                {campanas.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nombre}{c.es_demo ? ' (demo)' : ''}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </header>

        {!cid ? (
          <div className="tm-empty">
            <EmptyState
              title="No hay campañas disponibles"
              description="Crea una campaña primero para configurar sus términos de búsqueda y cuentas sociales."
            />
          </div>
        ) : (
          <>
            {soloLectura ? (
              <div className="tm-readonly">
                Tu rol en esta campaña es de solo lectura. Puedes consultar los términos y cuentas configurados, pero no modificarlos.
              </div>
            ) : null}

            {/* Sección 1 — Términos de búsqueda */}
            <section className="tm-section" aria-labelledby="sec-terminos">
              <div className="tm-sec-head">
                <h2 id="sec-terminos" className="tm-h2">Términos de búsqueda</h2>
                <span className="tm-meta">
                  {terminos.datos.length} {terminos.datos.length === 1 ? 'término' : 'términos'} en la campaña
                </span>
              </div>

              {puedeEditar ? (
                <form className="tm-form" onSubmit={agregarTermino}>
                  <div className="tm-form-text">
                    <TextInput
                      size="sm"
                      label="Texto del término"
                      isLabelHidden
                      value={texto}
                      onChange={(val) => { setTexto(val); if (errorTermino) setErrorTermino(null); }}
                      placeholder="Nombre, apodo, #hashtag o exclusión…"
                    />
                  </div>

                  <select
                    aria-label="Tipo de término"
                    className="tm-select"
                    value={tipo}
                    onChange={(e) => setTipo(e.target.value as TipoTermino)}
                  >
                    {TIPOS_TERMINO.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>

                  <select
                    aria-label="Figura opcional"
                    className="tm-select"
                    value={figuraId}
                    onChange={(e) => setFiguraId(e.target.value)}
                  >
                    <option value="">Figura (opcional)</option>
                    {figuras.datos.map((f) => (
                      <option key={f.figura_id} value={f.figura_id}>{f.nombre}</option>
                    ))}
                  </select>

                  <span className="wana-primary-btn">
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      label="Agregar término"
                      icon={<Icono n="mas" g={2} />}
                      isLoading={guardandoTermino}
                      isDisabled={guardandoTermino || !texto.trim()}
                    />
                  </span>

                  {errorTermino ? <div className="tm-form-err" role="alert">{errorTermino}</div> : null}
                </form>
              ) : null}

              {terminos.datos.length === 0 ? (
                <div className="tm-empty">
                  <EmptyState
                    isCompact
                    title="Todavía no hay términos de búsqueda"
                    description={
                      puedeEditar
                        ? 'Agrega nombres, apodos, hashtags o exclusiones para definir qué monitorea la ingesta.'
                        : 'Cuando el equipo configure términos para esta campaña, aparecerán aquí.'
                    }
                  />
                </div>
              ) : (
                <div className="tm-table-wrap">
                  <table className="tm-table">
                    <thead>
                      <tr>
                        <th scope="col">Término</th>
                        <th scope="col">Tipo</th>
                        <th scope="col">Figura</th>
                        <th scope="col">Estado</th>
                        {puedeEditar ? <th scope="col" className="r">Acciones</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {terminos.datos.map((t) => {
                        const fig = t.figura_id ? figurasPorId.get(t.figura_id) : null;
                        const ocupado = terminoOcupadoId === t.id;
                        return (
                          <tr key={t.id}>
                            <td>
                              <span className={t.activo ? 'tm-term-txt' : 'tm-term-txt is-paused'}>
                                {t.texto}
                              </span>
                            </td>
                            <td>
                              {t.tipo === 'Exclusión' ? (
                                <Badge variant="warning" label="Exclusión" />
                              ) : (
                                <span>{t.tipo}</span>
                              )}
                            </td>
                            <td>
                              {fig ? (
                                <span>{fig.nombre}</span>
                              ) : (
                                <span className="mu">Toda la campaña</span>
                              )}
                            </td>
                            <td>
                              <span className="tm-status">
                                <StatusDot
                                  variant={t.activo ? 'success' : 'neutral'}
                                  label={t.activo ? 'Activo' : 'Pausado'}
                                />
                                <span>{t.activo ? 'Activo' : 'Pausado'}</span>
                              </span>
                            </td>
                            {puedeEditar ? (
                              <td className="r">
                                <div className="tm-actions">
                                  {confirmandoId === t.id ? (
                                    <Confirmar
                                      pregunta="¿Eliminar término?"
                                      si="Sí, eliminar"
                                      ocupado={ocupado}
                                      alConfirmar={() => eliminarTermino(t)}
                                      alCancelar={() => setConfirmandoId(null)}
                                    />
                                  ) : (
                                    <>
                                      <Button
                                        variant="secondary"
                                        size="sm"
                                        label={t.activo ? 'Pausar' : 'Activar'}
                                        isDisabled={ocupado}
                                        onClick={() => alternarTermino(t)}
                                      />
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        label="Eliminar"
                                        isDisabled={ocupado}
                                        onClick={() => setConfirmandoId(t.id)}
                                      />
                                    </>
                                  )}
                                </div>
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Sección 2 — Cuentas sociales por figura */}
            <section className="tm-section" aria-labelledby="sec-cuentas">
              <div className="tm-sec-head">
                <h2 id="sec-cuentas" className="tm-h2">Cuentas sociales por figura</h2>
                <span className="tm-meta">
                  {figuras.datos.length} {figuras.datos.length === 1 ? 'figura' : 'figuras'} · {totalCuentas}{' '}
                  {totalCuentas === 1 ? 'cuenta' : 'cuentas'}
                </span>
              </div>

              {figuras.datos.length === 0 ? (
                <div className="tm-empty">
                  <EmptyState
                    isCompact
                    title="Todavía no hay figuras en esta campaña"
                    description="Agrega figuras en la campaña para vincular sus cuentas de X, Instagram, TikTok, Facebook o YouTube."
                  />
                </div>
              ) : (
                <div className="tm-table-wrap">
                  <table className="tm-table">
                    <thead>
                      <tr>
                        <th scope="col">Figura</th>
                        <th scope="col">Cuentas monitoreadas</th>
                        {puedeEditar ? <th scope="col">Agregar cuenta</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {figuras.datos.map((f) => {
                        const cuentas: Cuenta[] = Array.isArray(f.cuentas) ? f.cuentas : [];
                        const borrador = estadoBorrador(f.figura_id);
                        const ocupada = figuraOcupadaId === f.figura_id;
                        const err = errorCuenta[f.figura_id];
                        return (
                          <tr key={f.id}>
                            <td>
                              <div className="tm-fig-cell">
                                <span className="tm-fig-name">{f.nombre}</span>
                                <span className="tm-fig-rel">
                                  {f.relacion === 'Propia' ? (
                                    <Badge variant="success" label="Propia" />
                                  ) : (
                                    <>
                                      <StatusDot variant={REL_DOT[f.relacion] ?? 'neutral'} label={f.relacion} />
                                      <span>{f.relacion}</span>
                                    </>
                                  )}
                                </span>
                              </div>
                            </td>
                            <td>
                              {cuentas.length === 0 ? (
                                <span className="mu">Sin cuentas registradas</span>
                              ) : (
                                <div className="tm-chips">
                                  {cuentas.map((c, idx) => {
                                    const handle = normalizarHandle(c.usuario) || c.usuario;
                                    return (
                                      <span key={`${c.red}-${c.usuario}-${idx}`} className="tm-chip">
                                        <span className="tm-chip-red">{c.red}</span>
                                        <span className="tm-chip-handle">{handle}</span>
                                        {puedeEditar ? (
                                          <button
                                            type="button"
                                            className="tm-chip-x"
                                            disabled={ocupada}
                                            aria-label={`Quitar ${handle} de ${f.nombre}`}
                                            onClick={() => quitarCuenta(f, idx)}
                                          >
                                            ×
                                          </button>
                                        ) : null}
                                      </span>
                                    );
                                  })}
                                </div>
                              )}
                            </td>
                            {puedeEditar ? (
                              <td>
                                <form className="tm-handle-form" onSubmit={(e) => agregarCuenta(e, f)}>
                                  <select
                                    aria-label={`Red social para ${f.nombre}`}
                                    className="tm-select"
                                    value={borrador.red}
                                    disabled={ocupada}
                                    onChange={(e) =>
                                      setBorradorCuenta((prev) => ({
                                        ...prev,
                                        [f.figura_id]: { ...borrador, red: e.target.value as RedSocial },
                                      }))
                                    }
                                  >
                                    {REDES.map((r) => (
                                      <option key={r} value={r}>{r}</option>
                                    ))}
                                  </select>

                                  <div className="tm-handle-input">
                                    <TextInput
                                      size="sm"
                                      label={`Usuario para ${f.nombre}`}
                                      isLabelHidden
                                      value={borrador.usuario}
                                      onChange={(val) => {
                                        setBorradorCuenta((prev) => ({
                                          ...prev,
                                          [f.figura_id]: { ...borrador, usuario: val },
                                        }));
                                        if (err) setErrorCuenta((prev) => ({ ...prev, [f.figura_id]: null }));
                                      }}
                                      placeholder="@usuario"
                                    />
                                  </div>

                                  <Button
                                    type="submit"
                                    variant="secondary"
                                    size="sm"
                                    label="Agregar"
                                    isLoading={ocupada}
                                    isDisabled={ocupada || !borrador.usuario.trim()}
                                  />

                                  {err ? <div className="tm-form-err" role="alert">{err}</div> : null}
                                </form>
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </main>
    </Carga>
  );
}

export default Terminos;
