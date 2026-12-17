import { useMemo, useState, type FormEvent } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu, DropdownMenuItem, DropdownMenuSubMenu } from '@astryxdesign/core/DropdownMenu';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import { db } from '../../lib/db';
import { supabase } from '../../lib/supabase';
import { corto, iniciales } from '../../lib/formato';
import { useConsulta, useTabla } from '../../lib/hooks';
import type { MiembroCampana, Persona, RolCampana } from '../../lib/tipos';
import { useAcciones } from '../../shell/Acciones';
import { useCampanas } from '../../shell/Campana';
import { useSesion } from '../../shell/Sesion';

type RolOrg = Persona['rol_org'];
type PersonaEquipo = Persona & { user_id?: string | null };

const ROL_ORG_LABEL: Record<RolOrg, string> = {
  admin: 'Administración',
  miembro: 'Miembro',
  externo: 'Externo',
};

const ROLES_CAMPANA: RolCampana[] = ['Administración', 'Análisis', 'Solo lectura', 'Cliente'];
const ROLES_EXTERNO: RolCampana[] = ['Solo lectura', 'Cliente'];
const EMAIL_RE = /^[^@\s<>(),;:"]+@[^@\s<>(),;:"]+\.[a-z]{2,}$/i;

// En el espacio de un cliente: dos roles. Administrador maneja a su gente; Usuario solo ve.
const ROL_ORG_LABEL_CLIENTE: Record<RolOrg, string> = {
  admin: 'Administrador',
  miembro: 'Usuario',
  externo: 'Externo',
};

const esSoporte = (p: Persona) => (p.extra as { plataforma?: boolean } | null)?.plataforma === true;

function rolesPermitidos(rolOrg: RolOrg): RolCampana[] {
  return rolOrg === 'externo' ? ROLES_EXTERNO : ROLES_CAMPANA;
}

export function Equipo() {
  const { org, persona, adminTotal } = useSesion();
  const { campanas } = useCampanas();
  const { aviso } = useAcciones();

  const esAdmin = persona?.rol_org === 'admin';
  // Espacio de un cliente: la gente del cliente ve todas sus campañas como Cliente; solo el equipo de Wana asigna roles por campaña.
  const espacioCliente = !!org && org.es_plataforma === false;
  const asignaCampanas = esAdmin && adminTotal;
  const etiquetas = espacioCliente ? ROL_ORG_LABEL_CLIENTE : ROL_ORG_LABEL;

  const personas = useTabla<PersonaEquipo>(
    'personas',
    org ? { eq: { org_id: org.id }, orden: 'nombre' } : undefined,
    !!org,
  );
  const miembros = useTabla<MiembroCampana>('miembros_campana', {}, !!org);
  const conCuenta = useConsulta<string[]>(
    () => (org && esAdmin ? db.rpc<string[]>('personas_con_cuenta', {}).catch(() => []) : Promise.resolve([])),
    [org?.id, esAdmin],
    [],
  );
  const conCuentaSet = useMemo(() => new Set(conCuenta.datos), [conCuenta.datos]);

  const [mostrandoForm, setMostrandoForm] = useState(false);
  const [nombre, setNombre] = useState('');
  const [email, setEmail] = useState('');
  const [puesto, setPuesto] = useState('');
  const [rolOrg, setRolOrg] = useState<RolOrg>('miembro');
  const [campanaInicialId, setCampanaInicialId] = useState('');
  const [rolCampanaInicial, setRolCampanaInicial] = useState<RolCampana>('Análisis');
  const [errorForm, setErrorForm] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [enlace, setEnlace] = useState<{ nombre: string; email: string; url: string; tipo: string } | null>(null);

  const campanasPorId = useMemo(
    () => new Map(campanas.map((c) => [c.id, c])),
    [campanas],
  );

  const miembrosPorPersona = useMemo(() => {
    const mapa = new Map<string, MiembroCampana[]>();
    for (const m of miembros.datos) {
      if (!campanasPorId.has(m.campana_id)) continue;
      const lista = mapa.get(m.persona_id);
      if (lista) lista.push(m);
      else mapa.set(m.persona_id, [m]);
    }
    return mapa;
  }, [miembros.datos, campanasPorId]);

  const rolesIniciales = rolesPermitidos(rolOrg);

  function cambiarRolOrgForm(siguiente: RolOrg) {
    setRolOrg(siguiente);
    if (siguiente === 'admin') {
      setCampanaInicialId('');
    } else if (siguiente === 'externo' && !ROLES_EXTERNO.includes(rolCampanaInicial)) {
      setRolCampanaInicial('Cliente');
    }
  }

  function limpiarForm() {
    setNombre('');
    setEmail('');
    setPuesto('');
    setRolOrg('miembro');
    setCampanaInicialId('');
    setRolCampanaInicial('Análisis');
    setErrorForm(null);
  }

  async function agregarPersona(e: FormEvent) {
    e.preventDefault();
    if (!org || !esAdmin) return;

    const nombreLimpio = nombre.trim();
    const emailLimpio = email.trim().toLowerCase();
    const puestoLimpio = puesto.trim() || null;

    if (!nombreLimpio) {
      setErrorForm('Escribe el nombre completo.');
      return;
    }
    if (!EMAIL_RE.test(emailLimpio)) {
      setErrorForm('Escribe un correo electrónico válido.');
      return;
    }
    if (personas.datos.some((p) => (p.email ?? '').toLowerCase() === emailLimpio)) {
      setErrorForm('Ya existe una persona en el equipo con este correo.');
      return;
    }

    setErrorForm(null);
    setOcupado('crear');
    try {
      const creada = await db.crear<Persona>('personas', {
        org_id: org.id,
        nombre: nombreLimpio,
        iniciales: iniciales(nombreLimpio) || null,
        email: emailLimpio,
        puesto: puestoLimpio,
        rol_org: rolOrg,
        activa: true,
      });

      if (rolOrg !== 'admin' && campanaInicialId && asignaCampanas) {
        const rolValido = rolesPermitidos(rolOrg).includes(rolCampanaInicial)
          ? rolCampanaInicial
          : rolesPermitidos(rolOrg)[0];
        await db.crear<MiembroCampana>('miembros_campana', {
          campana_id: campanaInicialId,
          persona_id: creada.id,
          rol: rolValido,
        });
      }

      aviso(`${nombreLimpio} quedó en el equipo. Cuando confirme su cuenta con ese correo, su acceso se vinculará automáticamente.`);
      limpiarForm();
      setMostrandoForm(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorForm(msg);
      aviso(msg);
    } finally {
      setOcupado(null);
    }
  }

  async function toggleActiva(p: PersonaEquipo) {
    if (!esAdmin || p.id === persona?.id) return;
    const siguiente = !p.activa;
    setOcupado(`activa-${p.id}`);
    try {
      await db.cambiar<Persona>('personas', p.id, { activa: siguiente });
      aviso(siguiente ? `${p.nombre} fue reactivada.` : `${p.nombre} fue desactivada.`);
    } catch (err) {
      aviso(err instanceof Error ? err.message : String(err));
    } finally {
      setOcupado(null);
    }
  }

  /** Enlace de acceso para pegar en un correo propio: crea la cuenta (o permite una contraseña nueva) al abrirlo. */
  async function generarEnlace(p: PersonaEquipo) {
    if (!esAdmin) return;
    setOcupado(`enlace-${p.id}`);
    try {
      const { data } = await supabase.auth.getSession();
      const r = await fetch('/api/acceso', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${data.session?.access_token ?? ''}` },
        body: JSON.stringify({ persona_id: p.id }),
      });
      const cuerpo = (await r.json().catch(() => ({}))) as { enlace?: string; tipo?: string; email?: string; error?: string };
      if (!r.ok || !cuerpo.enlace) throw new Error(cuerpo.error ?? `No se pudo generar el enlace (${r.status}).`);
      setEnlace({ nombre: p.nombre, email: cuerpo.email ?? p.email ?? '', url: cuerpo.enlace, tipo: cuerpo.tipo ?? 'invite' });
      try { await navigator.clipboard.writeText(cuerpo.enlace); aviso(`Enlace de ${p.nombre} copiado. Pégalo en tu correo.`); } catch { aviso('Enlace listo: cópialo del recuadro.'); }
    } catch (err) {
      aviso(err instanceof Error ? err.message : String(err));
    } finally {
      setOcupado(null);
    }
  }

  async function asignarCampana(p: PersonaEquipo, campanaId: string, rol: RolCampana) {
    if (!esAdmin) return;
    setOcupado(`camp-${p.id}-${campanaId}`);
    try {
      await db.crear<MiembroCampana>('miembros_campana', {
        campana_id: campanaId,
        persona_id: p.id,
        rol,
      });
      const camp = campanasPorId.get(campanaId);
      aviso(`${p.nombre} quedó en ${camp ? corto(camp) : 'la campaña'} como ${rol}.`);
    } catch (err) {
      aviso(err instanceof Error ? err.message : String(err));
    } finally {
      setOcupado(null);
    }
  }

  async function cambiarRolCampana(p: PersonaEquipo, m: MiembroCampana, rol: RolCampana) {
    if (!esAdmin || m.rol === rol) return;
    setOcupado(`rol-${m.id}`);
    try {
      await db.cambiar<MiembroCampana>('miembros_campana', m.id, { rol });
      const camp = campanasPorId.get(m.campana_id);
      aviso(`Rol de ${p.nombre} en ${camp ? corto(camp) : 'la campaña'} actualizado a ${rol}.`);
    } catch (err) {
      aviso(err instanceof Error ? err.message : String(err));
    } finally {
      setOcupado(null);
    }
  }

  async function quitarDeCampana(p: PersonaEquipo, m: MiembroCampana) {
    if (!esAdmin) return;
    setOcupado(`del-${m.id}`);
    try {
      await db.borrar('miembros_campana', m.id);
      const camp = campanasPorId.get(m.campana_id);
      aviso(`${p.nombre} dejó de tener acceso a ${camp ? corto(camp) : 'la campaña'}.`);
    } catch (err) {
      aviso(err instanceof Error ? err.message : String(err));
    } finally {
      setOcupado(null);
    }
  }

  if (!org) return null;

  const activasCount = personas.datos.filter((p) => p.activa).length;

  return (
    <section className="cfg-sec" aria-label="Equipo de la organización">
      <div className="cfg-sec-head">
        <div>
          <h2 className="cfg-sec-title">Equipo</h2>
          <p className="cfg-sec-sub">
            {personas.cargando
              ? 'Cargando equipo…'
              : `${activasCount} ${activasCount === 1 ? 'persona activa' : 'personas activas'} de ${personas.datos.length} en ${org.nombre}`}
          </p>
        </div>

        {esAdmin && !mostrandoForm ? (
          <span className="wana-primary-btn">
            <Button
              variant="primary"
              size="sm"
              label="Agregar persona"
              onClick={() => {
                limpiarForm();
                setMostrandoForm(true);
              }}
            />
          </span>
        ) : null}
      </div>

      {esAdmin && mostrandoForm ? (
        <form className="cfg-form" onSubmit={agregarPersona}>
          <div className="cfg-form-grid">
            <TextInput
              size="sm"
              label="Nombre"
              isRequired
              width="100%"
              value={nombre}
              onChange={(v) => setNombre(v)}
              placeholder="Ej. Lucía Gómez"
            />
            <TextInput
              size="sm"
              type="email"
              label="Correo electrónico"
              isRequired
              width="100%"
              value={email}
              onChange={(v) => setEmail(v)}
              placeholder="lucia@organizacion.org"
            />
            <TextInput
              size="sm"
              label="Puesto (opcional)"
              width="100%"
              value={puesto}
              onChange={(v) => setPuesto(v)}
              placeholder="Ej. Coordinación de análisis"
            />
            <div className="cfg-field">
              <label className="cfg-label" htmlFor="cfg-rol-org">
                Rol en la organización
              </label>
              <select
                id="cfg-rol-org"
                className="cfg-select"
                value={rolOrg}
                onChange={(e) => cambiarRolOrgForm(e.target.value as RolOrg)}
              >
                <option value="miembro">{etiquetas.miembro}</option>
                <option value="admin">{etiquetas.admin}</option>
                {espacioCliente ? null : <option value="externo">Externo</option>}
              </select>
            </div>

            {rolOrg !== 'admin' && campanas.length > 0 && asignaCampanas ? (
              <>
                <div className="cfg-field">
                  <label className="cfg-label" htmlFor="cfg-camp-inicial">
                    Campaña inicial (opcional)
                  </label>
                  <select
                    id="cfg-camp-inicial"
                    className="cfg-select"
                    value={campanaInicialId}
                    onChange={(e) => setCampanaInicialId(e.target.value)}
                  >
                    <option value="">Sin asignar por ahora</option>
                    {campanas.map((c) => (
                      <option key={c.id} value={c.id}>
                        {corto(c)}
                      </option>
                    ))}
                  </select>
                </div>

                {campanaInicialId ? (
                  <div className="cfg-field">
                    <label className="cfg-label" htmlFor="cfg-rol-camp-inicial">
                      Rol en la campaña
                    </label>
                    <select
                      id="cfg-rol-camp-inicial"
                      className="cfg-select"
                      value={rolCampanaInicial}
                      onChange={(e) => setRolCampanaInicial(e.target.value as RolCampana)}
                    >
                      {rolesIniciales.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
              </>
            ) : null}
          </div>

          <p className="cfg-note">
            Después de guardarla, usa "Copiar enlace de acceso" en su fila y pégalo en tu correo: al abrirlo crea su contraseña y entra.
            {espacioCliente
              ? ' Todas las personas del espacio ven sus campañas como cliente. Administrador además agrega y quita personas y crea campañas.'
              : rolOrg === 'admin' ? ' Las cuentas con rol de administración acceden a todas las campañas de la organización.' : ''}
          </p>

          {errorForm ? (
            <p className="cfg-err" role="alert">
              {errorForm}
            </p>
          ) : null}

          <div className="cfg-form-acts">
            <span className="wana-primary-btn">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                label="Guardar persona"
                isLoading={ocupado === 'crear'}
                isDisabled={!!ocupado || !nombre.trim() || !email.trim()}
              />
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              label="Cancelar"
              isDisabled={ocupado === 'crear'}
              onClick={() => {
                limpiarForm();
                setMostrandoForm(false);
              }}
            />
          </div>
        </form>
      ) : null}

      {enlace ? (
        <div className="cfg-form" role="status" aria-label="Enlace de acceso">
          <p className="cfg-cell-strong" style={{ margin: 0 }}>Enlace de acceso para {enlace.nombre} ({enlace.email})</p>
          <input className="cfg-enlace" readOnly value={enlace.url} onFocus={(e) => e.currentTarget.select()} aria-label="Enlace de acceso" />
          <p className="cfg-note" style={{ margin: 0 }}>
            Pégalo en tu correo. Al abrirlo, {enlace.nombre} {enlace.tipo === 'invite' ? 'crea su contraseña y entra directo a sus campañas' : 'pone una contraseña nueva y entra'}.
            Sirve una sola vez y vence en 24 horas; si vence, genera otro aquí. Después entra en {window.location.origin} con su correo y contraseña.
          </p>
          <div className="cfg-form-acts">
            <Button type="button" variant="secondary" size="sm" label="Copiar enlace" onClick={() => { void navigator.clipboard.writeText(enlace.url).then(() => aviso('Enlace copiado.'), () => aviso('Selecciona el enlace y cópialo.')); }} />
            <Button type="button" variant="ghost" size="sm" label="Cerrar" onClick={() => setEnlace(null)} />
          </div>
        </div>
      ) : null}

      {personas.error ? (
        <p className="cfg-err" role="alert">
          No se pudo cargar el equipo: {personas.error}
        </p>
      ) : personas.cargando || miembros.cargando ? (
        <div className="cfg-loading" aria-busy="true">
          Cargando integrantes…
        </div>
      ) : personas.datos.length === 0 ? (
        <div className="cfg-empty">
          <EmptyState
            isCompact
            title="Todavía no hay personas en el equipo"
            description={
              esAdmin
                ? 'Agrega a las personas de tu equipo o clientes para darles acceso a las campañas.'
                : 'Cuando la administración agregue integrantes aparecerán aquí.'
            }
          />
        </div>
      ) : (
        <div className="cfg-table-wrap">
          <table className="cfg-table">
            <thead>
              <tr>
                <th scope="col">Persona</th>
                <th scope="col">Rol en organización</th>
                <th scope="col">Estado de cuenta</th>
                <th scope="col">Campañas</th>
                {esAdmin ? <th scope="col" className="r">Acciones</th> : null}
              </tr>
            </thead>
            <tbody>
              {personas.datos.map((p) => {
                const esYo = p.id === persona?.id;
                const cuentaActiva = conCuentaSet.has(p.id) || Boolean(p.user_id) || esYo;
                const asignaciones = miembrosPorPersona.get(p.id) ?? [];
                const asignadasIds = new Set(asignaciones.map((m) => m.campana_id));
                const disponibles = campanas.filter((c) => !asignadasIds.has(c.id));
                const rolesDisp = rolesPermitidos(p.rol_org);

                return (
                  <tr key={p.id} className={p.activa ? undefined : 'cfg-row-muted'}>
                    <td>
                      <div className="cfg-cell-main">
                        <div className="cfg-cell-title">
                          <span className="cfg-cell-strong">{p.nombre}</span>
                          {esYo ? <span className="cfg-tag">Tú</span> : null}
                          {esSoporte(p) ? <span className="cfg-tag">Equipo Wana</span> : null}
                          {!p.activa ? <span className="cfg-tag">Inactiva</span> : null}
                        </div>
                        <span className="cfg-cell-sub">
                          {[p.email, p.puesto].filter(Boolean).join(' · ') || 'Sin correo registrado'}
                        </span>
                      </div>
                    </td>

                    <td className="cfg-cell-val">{etiquetas[p.rol_org] ?? p.rol_org}</td>

                    <td>
                      {!p.activa ? (
                        <span className="cfg-status">
                          <StatusDot variant="neutral" label="Inactiva" />
                          <span>Acceso desactivado</span>
                        </span>
                      ) : cuentaActiva ? (
                        <span className="cfg-status">
                          <StatusDot variant="success" label="Cuenta activa" />
                          <span>Cuenta activa</span>
                        </span>
                      ) : (
                        <span className="cfg-status">
                          <StatusDot variant="warning" label="Pendiente de registro" />
                          <span>Pendiente de registro</span>
                        </span>
                      )}
                    </td>

                    <td>
                      {p.rol_org === 'admin' && (!espacioCliente || esSoporte(p)) ? (
                        <span className="cfg-cell-sub">Todas las campañas (Administración)</span>
                      ) : espacioCliente && p.rol_org !== 'externo' && (miembrosPorPersona.get(p.id) ?? []).length === 0 && !asignaCampanas ? (
                        <span className="cfg-cell-sub">Todas las campañas (como cliente)</span>
                      ) : (
                        <div className="cfg-camp-list">
                          {asignaciones.length > 0 ? (
                            asignaciones.map((m) => {
                              const camp = campanasPorId.get(m.campana_id);
                              const nombreCamp = camp ? corto(camp) : m.campana_id;
                              return (
                                <div key={m.id} className="cfg-camp-item">
                                  {asignaCampanas ? (
                                    <DropdownMenu
                                      button={{
                                        label: `${nombreCamp} · ${m.rol}`,
                                        size: 'sm',
                                        variant: 'secondary',
                                      }}
                                      menuWidth={210}
                                    >
                                      {rolesDisp.map((r) => (
                                        <DropdownMenuItem
                                          key={r}
                                          label={r === m.rol ? `${r} (actual)` : `Cambiar a ${r}`}
                                          isDisabled={r === m.rol || !!ocupado}
                                          onClick={() => void cambiarRolCampana(p, m, r)}
                                        />
                                      ))}
                                      <DropdownMenuItem
                                        label="Quitar de la campaña"
                                        isDisabled={!!ocupado}
                                        onClick={() => void quitarDeCampana(p, m)}
                                      />
                                    </DropdownMenu>
                                  ) : (
                                    <span className="cfg-cell-sub">
                                      {nombreCamp} · {m.rol}
                                    </span>
                                  )}
                                </div>
                              );
                            })
                          ) : (
                            <span className="cfg-cell-sub">{espacioCliente && p.rol_org !== 'externo' ? 'Todas las campañas (como cliente)' : 'Sin campañas asignadas'}</span>
                          )}

                          {asignaCampanas && disponibles.length > 0 ? (
                            <DropdownMenu
                              button={{
                                label: '+ Campaña',
                                size: 'sm',
                                variant: 'ghost',
                              }}
                              menuWidth={220}
                            >
                              {disponibles.map((c) => (
                                <DropdownMenuSubMenu key={c.id} label={corto(c)} menuWidth={180}>
                                  {rolesDisp.map((r) => (
                                    <DropdownMenuItem
                                      key={r}
                                      label={r}
                                      isDisabled={!!ocupado}
                                      onClick={() => void asignarCampana(p, c.id, r)}
                                    />
                                  ))}
                                </DropdownMenuSubMenu>
                              ))}
                            </DropdownMenu>
                          ) : null}
                        </div>
                      )}
                    </td>

                    {esAdmin ? (
                      <td className="r">
                        <div className="cfg-acts">
                          {!esYo && !esSoporte(p) && p.activa && p.email ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              label={cuentaActiva ? 'Enlace para nueva contraseña' : 'Copiar enlace de acceso'}
                              isLoading={ocupado === `enlace-${p.id}`}
                              isDisabled={!!ocupado}
                              onClick={() => void generarEnlace(p)}
                            />
                          ) : null}
                          {!esYo && !esSoporte(p) ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              label={p.activa ? 'Desactivar' : 'Reactivar'}
                              isDisabled={!!ocupado}
                              onClick={() => void toggleActiva(p)}
                            />
                          ) : null}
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

      {!esAdmin ? (
        <p className="cfg-note">
          Solo quienes administran la organización pueden agregar personas, desactivar cuentas o cambiar roles.
        </p>
      ) : null}
    </section>
  );
}
