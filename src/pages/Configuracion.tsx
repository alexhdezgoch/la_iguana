// Configuración de la organización: equipo y roles, términos y cuentas sociales, y estado de recolección.
import { useSearchParams } from 'react-router-dom';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { usePagina } from '../shell/Campana';
import { useSesion } from '../shell/Sesion';
import { Equipo } from './configuracion/Equipo';
import { Organizacion } from './configuracion/Organizacion';
import { Terminos } from './configuracion/Terminos';
import './Configuracion.css';

type TabCfg = 'equipo' | 'terminos' | 'org';

export default function Configuracion() {
  usePagina('Configuración');
  const { org, adminTotal } = useSesion();
  // En el espacio de un cliente, su gente no configura términos ni cuentas: eso lo hace el equipo de Wana.
  const verTerminos = adminTotal || org?.es_plataforma !== false;
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab') ?? 'equipo';
  const tab: TabCfg = (raw === 'terminos' && verTerminos) || raw === 'org' ? raw : 'equipo';

  function cambiarTab(next: string) {
    const p = new URLSearchParams(params);
    if (next === 'equipo') p.delete('tab');
    else p.set('tab', next);
    setParams(p, { replace: true });
  }

  return (
    <main className="page pg-cfg">
      <header className="cfg-bar">
        <div className="cfg-bar-left">
          <h1 className="cfg-h1">Configuración</h1>
          {org ? <span className="cfg-org-sub">{org.nombre}</span> : null}
        </div>
        <div className="cfg-bar-right">
          <SegmentedControl
            value={tab}
            onChange={cambiarTab}
            label="Secciones de configuración"
            size="sm"
          >
            <SegmentedControlItem value="equipo" label="Equipo y accesos" />
            {verTerminos ? <SegmentedControlItem value="terminos" label="Términos y cuentas" /> : null}
            <SegmentedControlItem value="org" label="Organización" />
          </SegmentedControl>
        </div>
      </header>

      <div className="cfg-body">
        {tab === 'equipo' ? <Equipo /> : null}
        {tab === 'terminos' ? <Terminos /> : null}
        {tab === 'org' ? <Organizacion /> : null}
      </div>
    </main>
  );
}
