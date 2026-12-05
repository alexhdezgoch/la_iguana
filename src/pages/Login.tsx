import { useState, type CSSProperties, type FormEvent } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Logo } from '../shell/Iconos';
import { supabase } from '../lib/supabase';
import { useSesion } from '../shell/Sesion';

const PAGE_STYLE: CSSProperties = {
  minHeight: '100vh',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '24px 16px',
  background: '#FAFBF9',
  color: 'var(--ink)',
};

const BOX_STYLE: CSSProperties = {
  width: '100%',
  maxWidth: 380,
  background: '#fff',
  border: '1px solid var(--line)',
  borderRadius: 10,
  padding: '32px 28px',
  display: 'flex',
  flexDirection: 'column',
  gap: 20,
};

const HEAD_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const TITLE_STYLE: CSSProperties = {
  margin: 0,
  font: "600 20px/26px 'Libre Franklin', system-ui, sans-serif",
  letterSpacing: '-0.02em',
  color: 'var(--ink)',
};

const FIELDS_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
};

const FOOT_STYLE: CSSProperties = {
  margin: 0,
  paddingTop: 14,
  borderTop: '1px solid var(--div)',
  fontSize: 12,
  lineHeight: '18px',
  color: 'var(--ink3)',
};

/** Entrada con correo y contraseña. Las cuentas las crea quien administra Wana: no hay registro abierto. */
export default function Login() {
  const [email, setEmail] = useState('');
  const [clave, setClave] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    setCargando(true);
    setError(null);
    try {
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password: clave });
      if (error) setError(/invalid login credentials/i.test(error.message) ? 'Correo o contraseña incorrectos.' : error.message);
    } catch {
      setError('No se pudo conectar. Intenta de nuevo.');
    } finally {
      setCargando(false);
    }
  }

  return (
    <main style={PAGE_STYLE}>
      <form style={BOX_STYLE} onSubmit={enviar}>
        <span className="logo" style={{ padding: 0, fontSize: 18 }}>
          <Logo t={20} />
          Wana
        </span>

        <div style={HEAD_STYLE}>
          <h1 style={TITLE_STYLE}>Entrar</h1>
          <p className="mu" style={{ margin: 0 }}>
            Consola de monitoreo para campañas políticas.
          </p>
        </div>

        <div style={FIELDS_STYLE}>
          <TextInput
            type="email"
            label="Correo"
            htmlName="email"
            autoComplete="email"
            isRequired
            width="100%"
            value={email}
            onChange={(val) => setEmail(val)}
            placeholder="nombre@organizacion.org"
          />

          <TextInput
            type="password"
            label="Contraseña"
            htmlName="password"
            autoComplete="current-password"
            isRequired
            width="100%"
            value={clave}
            onChange={(val) => setClave(val)}
          />
        </div>

        {error ? (
          <p className="error-txt" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        ) : null}

        <span className="wana-primary-btn" style={{ display: 'block', width: '100%' }}>
          <Button
            type="submit"
            variant="primary"
            label="Entrar"
            width="100%"
            isLoading={cargando}
          />
        </span>

        <p style={FOOT_STYLE}>¿No tienes cuenta? Pídela a quien administra tu equipo.</p>
      </form>
    </main>
  );
}

/** Sesión válida pero la cuenta no está ligada a ninguna persona de un equipo. */
export function SinAcceso() {
  const { usuario, salir } = useSesion();
  return (
    <main style={PAGE_STYLE}>
      <div style={BOX_STYLE}>
        <span className="logo" style={{ padding: 0, fontSize: 18 }}>
          <Logo t={20} />
          Wana
        </span>

        <div style={HEAD_STYLE}>
          <h1 style={TITLE_STYLE}>Tu cuenta todavía no tiene acceso</h1>
          <p className="sm" style={{ margin: 0, color: 'var(--ink2)' }}>
            {usuario?.email} no está en ningún equipo. Pide a quien administra Wana que te agregue con este correo.
          </p>
        </div>

        <Button
          type="button"
          variant="secondary"
          label="Cerrar sesión"
          width="100%"
          onClick={() => void salir()}
        />
      </div>
    </main>
  );
}
