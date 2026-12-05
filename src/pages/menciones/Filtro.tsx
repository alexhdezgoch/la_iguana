// Botón de filtro con menú multi-selección construido con Astryx DropdownMenu.
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuItem } from '@astryxdesign/core/DropdownMenu';

export interface Opcion { valor: string; texto: string; cuenta: number }

export function Filtro({ nombre, todos, opciones, elegidos, cambiar, ancho = 260 }: {
  nombre: string;
  /** Texto cuando no hay nada elegido: "Todos" / "Todas". */
  todos: string;
  opciones: Opcion[];
  elegidos: string[];
  cambiar: (v: string[]) => void;
  ancho?: number;
}) {
  const nombres = opciones.filter((o) => elegidos.includes(o.valor)).map((o) => o.texto);
  const valor = !elegidos.length ? todos : elegidos.length === 1 ? (nombres[0] ?? '1 elegido') : `${elegidos.length} elegidos`;
  const alternar = (v: string, checked: boolean) => {
    cambiar(checked ? (elegidos.includes(v) ? elegidos : [...elegidos, v]) : elegidos.filter((x) => x !== v));
  };

  return (
    <span className={elegidos.length ? 'filtro-activo' : undefined}>
      <DropdownMenu
        button={{
          label: `${nombre}: ${valor}`,
          size: 'sm',
          variant: elegidos.length ? 'primary' : 'secondary',
        }}
        menuWidth={ancho}
        menuMaxHeight={320}
        footer={
          elegidos.length ? (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 8px' }}>
              <span className="mu">{elegidos.length} {elegidos.length === 1 ? 'elegido' : 'elegidos'}</span>
              <Button variant="ghost" size="sm" label="Limpiar" onClick={() => cambiar([])} />
            </div>
          ) : undefined
        }
      >
        {opciones.length ? (
          opciones.map((o) => (
            <DropdownMenuCheckboxItem
              key={o.valor}
              label={o.texto}
              value={elegidos.includes(o.valor)}
              onChange={(checked) => alternar(o.valor, checked)}
              endContent={<span className="mu">{o.cuenta}</span>}
            />
          ))
        ) : (
          <DropdownMenuItem label="Sin opciones en esta campaña" isDisabled />
        )}
      </DropdownMenu>
    </span>
  );
}
