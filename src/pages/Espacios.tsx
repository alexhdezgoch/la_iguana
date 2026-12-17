// Espacios de clientes (solo admin maestro: Administración en el espacio de Wana).
// Cada cliente tiene su propio espacio: sus campañas, figuras, equipo y datos no se ven desde otro.
// Aquí se crea el espacio de un cliente con su administración, se copia su enlace de acceso y se entra a cualquier espacio.
import { useState, type FormEvent } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { db } from '../lib/db';
import { supabase } from '../lib/supabase';
import { useConsulta } from '../lib/hooks';
import { usePagina } from '../shell/Campana';
import { useSesion } from '../shell/Sesion';
import { useAcciones } from '../shell/Acciones';
import './Configuracion.css';

interface FilaEspacio {
  id: string; nombre: string; iniciales: string | null; es_plataforma: boolean; creada_en: string;
  campanas: number; personas: number; con_cuenta: number; admins: string | null;
}

const EMAIL_RE = /^[^@\s<>(),;:"]+@[^@\s<>(),;:"]+\.[a-z]{2,}$/i;

async function pedirEnlace(personaId: string): Promise<{ enlace: string; tipo: string; email: string }> {
  const { data } = await supabase.auth.getSession();
  const r = await fetch('/api/acceso', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${data.session?.access_token ?? ''}` },
    body: JSON.stringify({ persona_id: personaId }),
  });
  const cuerpo = (await r.json().catch(() => ({}))) as { enlace?: string; tipo?: string; email?: string; error?: string };
  if (!r.ok || !cuerpo.enlace) throw new Error(cuerpo.error ?? `No se pudo generar el enlace (${r.status}).`);
  return { enlace: cuerpo.enlace, tipo: cuerpo.tipo ?? 'invite', email: cuerpo.email ?? '' };
}

export default function Espacios() {
  usePagina('Espacios de clientes');
  const { org, cambiarEspacio } = useSesion();
  const { aviso } = useAcciones();
  const lista = useConsulta<FilaEspacio[]>(() => db.rpc<FilaEspacio[]>('espacios_resumen'), [], [], ['organizaciones', 'personas']);

  const [mostrandoForm, setMostrandoForm] = useState(false);
  const [cliente, setCliente] = useState('');
  const [adminNombre, setAdminNombre] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [creado, setCreado] = useState<{ orgId: string; cliente: string; admin: string; email: string; enlace: string | null; tipo: string; errorEnlace: string | null } | null>(null);

  async function crear(e: FormEvent) {
    e.preventDefault();
    const nombre = cliente.trim();
    const email = adminEmail.trim().toLowerCase();
    if (!nombre) { setError('Escribe el nombre del cliente.'); return; }
    if (email && !EMAIL_RE.test(email)) { setError('Escribe un correo válido para su administración.'); return; }
    setError(null);
    setOcupado('crear');
    try {
      const r = await db.rpc<{ org_id: string; admin_persona_id: string | null }>('crear_espacio', {
        p: { nombre, admin: email ? { nombre: adminNombre.trim() || email, email } : null },
      });
      // crear_espacio deja la sesión dentro del espacio nuevo: ahí se pide el enlace de su administración.
      let enlace: string | null = null; let tipo = 'invite'; let errorEnlace: string | null = null;
      if (r.admin_persona_id) {
        try { const x = await pedirEnlace(r.admin_persona_id); enlace = x.enlace; tipo = x.tipo; }
        catch (err) { errorEnlace = err instanceof Error ? err.message : String(err); }
      }
      // Y se vuelve al espacio en que estaba esta pantalla, para que lo que se ve siga siendo coherente.
      if (org) await db.rpc('entrar_espacio', { p_org: org.id });
      setCreado({ orgId: r.org_id, cliente: nombre, admin: adminNombre.trim() || email, email, enlace, tipo, errorEnlace });
      if (enlace) { try { await navigator.clipboard.writeText(enlace); aviso('Espacio creado. Enlace de acceso copiado.'); } catch { aviso('Espacio creado. Copia el enlace del recuadro.'); } }
      else aviso('Espacio creado.');
      setCliente(''); setAdminNombre(''); setAdminEmail(''); setMostrandoForm(false);
      lista.recargar();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
    } finally {
      setOcupado(null);
    }
  }

  async function entrar(id: string) {
    setOcupado(`entrar-${id}`);
    try { await cambiarEspacio(id); } catch (err) { aviso(err instanceof Error ? err.message : String(err)); setOcupado(null); }
  }

  return (
    <main className="page pg-cfg">
      <header className="cfg-bar">
        <div className="cfg-bar-left">
          <h1 className="cfg-h1">Espacios de clientes</h1>
          <span className="cfg-org-sub">Cada cliente ve solo su espacio. Tú y el equipo de Wana entran a todos.</span>
        </div>
      </header>

      <div className="cfg-body">
        <section className="cfg-sec" aria-label="Espacios">
          <div className="cfg-sec-head">
            <div>
              <h2 className="cfg-sec-title">Espacios</h2>
              <p className="cfg-sec-sub">{lista.cargando ? 'Cargando…' : `${lista.datos.length} ${lista.datos.length === 1 ? 'espacio' : 'espacios'}`}</p>
            </div>
            {!mostrandoForm ? (
              <span className="wana-primary-btn">
                <Button variant="primary" size="sm" label="Nuevo espacio de cliente" onClick={() => { setError(null); setMostrandoForm(true); }} />
              </span>
            ) : null}
          </div>

          {mostrandoForm ? (
            <form className="cfg-form" onSubmit={crear}>
              <div className="cfg-form-grid">
                <TextInput size="sm" label="Cliente" isRequired width="100%" value={cliente} onChange={setCliente} placeholder="Ej. Comando Rosales" />
                <TextInput size="sm" label="Nombre de quien administra (cliente)" width="100%" value={adminNombre} onChange={setAdminNombre} placeholder="Ej. Lucía Gómez" />
                <TextInput size="sm" type="email" label="Correo de quien administra" width="100%" value={adminEmail} onChange={setAdminEmail} placeholder="lucia@cliente.com" />
              </div>
              <p className="cfg-note">
                Se crea vacío: entra al espacio para crear sus campañas y figuras, o deja que su administración las cree. Quien administra del lado del cliente
                agrega y quita a su gente y crea campañas; el resto ve todas las campañas del espacio como cliente (reportes aprobados, sin notas internas ni borradores).
              </p>
              {error ? <p className="cfg-err" role="alert">{error}</p> : null}
              <div className="cfg-form-acts">
                <span className="wana-primary-btn">
                  <Button type="submit" variant="primary" size="sm" label="Crear espacio" isLoading={ocupado === 'crear'} isDisabled={!!ocupado || !cliente.trim()} />
                </span>
                <Button type="button" variant="secondary" size="sm" label="Cancelar" isDisabled={ocupado === 'crear'} onClick={() => setMostrandoForm(false)} />
              </div>
            </form>
          ) : null}

          {creado ? (
            <div className="cfg-form" role="status" aria-label="Espacio creado">
              <p className="cfg-cell-strong" style={{ margin: 0 }}>Espacio de {creado.cliente} creado</p>
              {creado.enlace ? (
                <>
                  <input className="cfg-enlace" readOnly value={creado.enlace} onFocus={(e) => e.currentTarget.select()} aria-label="Enlace de acceso" />
                  <p className="cfg-note" style={{ margin: 0 }}>
                    Enlace de acceso para {creado.admin} ({creado.email}). Pégalo en tu correo: al abrirlo {creado.tipo === 'invite' ? 'crea su contraseña' : 'pone una contraseña nueva'} y entra a su espacio.
                    Sirve una vez y vence en 24 horas; si vence, entra al espacio y genera otro en Configuración, Equipo.
                  </p>
                </>
              ) : creado.errorEnlace ? (
                <p className="cfg-err" style={{ margin: 0 }}>No se generó el enlace: {creado.errorEnlace}. Entra al espacio y usa Configuración, Equipo.</p>
              ) : null}
              <div className="cfg-form-acts">
                {creado.enlace ? <Button type="button" variant="secondary" size="sm" label="Copiar enlace" onClick={() => { void navigator.clipboard.writeText(creado.enlace ?? '').then(() => aviso('Enlace copiado.'), () => aviso('Selecciona el enlace y cópialo.')); }} /> : null}
                <span className="wana-primary-btn">
                  <Button type="button" variant="primary" size="sm" label="Entrar y crear su primera campaña" isLoading={ocupado === `entrar-${creado.orgId}`} isDisabled={!!ocupado} onClick={() => void entrar(creado.orgId)} />
                </span>
                <Button type="button" variant="ghost" size="sm" label="Cerrar" onClick={() => setCreado(null)} />
              </div>
            </div>
          ) : null}

          {lista.error ? (
            <p className="cfg-err" role="alert">No se pudo cargar la lista: {lista.error}</p>
          ) : (
            <div className="cfg-table-wrap">
              <table className="cfg-table">
                <thead>
                  <tr>
                    <th scope="col">Espacio</th>
                    <th scope="col">Administración del cliente</th>
                    <th scope="col">Campañas</th>
                    <th scope="col">Personas</th>
                    <th scope="col" className="r">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {lista.datos.map((e) => {
                    const cur = e.id === org?.id;
                    return (
                      <tr key={e.id}>
                        <td>
                          <div className="cfg-cell-main">
                            <div className="cfg-cell-title">
                              <span className="cfg-cell-strong">{e.nombre}</span>
                              {e.es_plataforma ? <span className="cfg-tag">Wana</span> : null}
                              {cur ? <span className="cfg-tag">Estás aquí</span> : null}
                            </div>
                            <span className="cfg-cell-sub">Creado el {new Date(e.creada_en).toLocaleDateString('es')}</span>
                          </div>
                        </td>
                        <td className="cfg-cell-val">{e.es_plataforma ? '—' : e.admins ?? 'Sin administración todavía'}</td>
                        <td className="cfg-cell-val">{e.campanas}</td>
                        <td className="cfg-cell-val">{e.personas} ({e.con_cuenta} con cuenta)</td>
                        <td className="r">
                          <div className="cfg-acts">
                            {!cur ? (
                              <Button variant="secondary" size="sm" label="Entrar" isLoading={ocupado === `entrar-${e.id}`} isDisabled={!!ocupado} onClick={() => void entrar(e.id)} />
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
