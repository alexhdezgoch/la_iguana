import { Link } from 'react-router-dom';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { REL, iniciales as inicialesDe, neto, num } from '../../lib/formato';
import type { FiguraPanorama } from './derivar';

const RIESGO_DOT: Record<string, StatusDotVariant> = {
  Bajo: 'success',
  Medio: 'warning',
  Alto: 'error',
};

/** Tabla de figuras de todas las campañas. Cada nombre y cada enlace de campaña abre la ficha en esa campaña. */
export function TablaFiguras({ filas, cortoDe }: { filas: FiguraPanorama[]; cortoDe: (campanaId: string) => string }) {
  return (
    <div className="pn-table-wrap">
      <table className="pn-table pn-table-figuras">
        <thead>
          <tr>
            <th scope="col" className="col-fig">Figura</th>
            <th scope="col">Campañas y relación</th>
            <th scope="col" className="r col-num">Menciones</th>
            <th scope="col" className="r col-num">Sentimiento neto</th>
            <th scope="col" className="col-riesgo">Riesgo</th>
          </tr>
        </thead>
        <tbody>
          {filas.map((f) => {
            const principal = f.vinculos[0];
            return (
              <tr key={f.figura_id}>
                <td>
                  <div className="pn-who">
                    <span className={`pn-fig-ini ${REL[principal.relacion].cls}`} aria-hidden="true">
                      {f.iniciales ?? inicialesDe(f.nombre)}
                    </span>
                    <div className="pn-camp-text">
                      <Link className="pn-camp-name" to={`/c/${principal.campana_id}/figuras/${f.figura_id}`}>
                        {f.nombre}
                      </Link>
                      {f.partido ? <span className="pn-sub">{f.partido}</span> : null}
                    </div>
                  </div>
                </td>
                <td>
                  <div className="pn-vinc-list">
                    {f.vinculos.map((v) => (
                      <Link
                        key={v.campana_id}
                        className={`pn-vinc ${REL[v.relacion].cls}`}
                        to={`/c/${v.campana_id}/figuras/${f.figura_id}`}
                      >
                        <span className="pn-vinc-camp">{cortoDe(v.campana_id)}</span>
                        <span className="pn-vinc-sep">·</span>
                        <span>{v.relacion}</span>
                      </Link>
                    ))}
                  </div>
                </td>
                <td className="r tn">
                  {f.menciones ? <span className="pn-val">{num(f.menciones)}</span> : <span className="pn-muted">—</span>}
                </td>
                <td className="r tn">
                  {f.neto != null ? (
                    <span className={`pn-val ${f.neto >= 0 ? 'tf' : 'tu'}`}>{neto(f.neto)}</span>
                  ) : (
                    <span className="pn-muted">—</span>
                  )}
                </td>
                <td>
                  {f.riesgo != null ? (
                    <span className="pn-dot-row tn">
                      <StatusDot
                        variant={RIESGO_DOT[f.riesgo_nivel ?? ''] ?? 'neutral'}
                        label={f.riesgo_nivel ?? 'Riesgo'}
                      />
                      <span className="pn-val">{f.riesgo}</span>
                      {f.riesgo_nivel ? <span className="pn-sub">{f.riesgo_nivel}</span> : null}
                    </span>
                  ) : (
                    <span className="pn-muted">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
