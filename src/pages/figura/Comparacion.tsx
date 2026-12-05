// Tabla "frente a otras figuras": mismas métricas del corte para varias figuras de la campaña.
import { Link } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { REL, compacto, iniciales, neto, pct } from '../../lib/formato';
import type { FiguraCampana } from '../../lib/tipos';
import { riesgoDot } from './comun';

export function Comparacion({ titulo, filas, actual, base }: { titulo: string; filas: FiguraCampana[]; actual: string; base: string }) {
  const max = Math.max(1, ...filas.map((f) => f.participacion ?? 0));
  return (
    <section className="fg-sec" aria-label={titulo}>
      <div className="fg-sec-head">
        <div className="fg-sec-title">
          <h2>{titulo}</h2>
          <span className="fg-count">{filas.length}</span>
        </div>
      </div>
      <div className="fg-table-wrap">
        <table className="fg-table">
          <thead>
            <tr>
              <th scope="col">Figura</th>
              <th scope="col" style={{ width: '28%' }}>Participación</th>
              <th scope="col" className="r">Sentimiento neto</th>
              <th scope="col" className="r">Alcance</th>
              <th scope="col" className="r">Interacción</th>
              <th scope="col">Riesgo</th>
            </tr>
          </thead>
          <tbody>
            {filas.map((f) => {
              const rel = REL[f.relacion] ?? REL['A observar'];
              const esta = f.figura_id === actual;
              const esPropia = f.relacion === 'Propia';
              return (
                <tr key={f.id} aria-current={esta ? 'true' : undefined} className={esta ? 'fg-actual' : undefined}>
                  <td>
                    <div className="fg-who">
                      <span className={`fg-ini ${rel.cls}`} aria-hidden="true">{f.iniciales || iniciales(f.nombre)}</span>
                      <div className="fg-who-id">
                        {esta ? (
                          <span className="fg-who-name">{f.nombre}</span>
                        ) : (
                          <Link className="fg-who-link" to={`${base}/figuras/${f.figura_id}`}>{f.nombre}</Link>
                        )}
                        <span className="fg-meta">{[f.partido, f.relacion].filter(Boolean).join(' · ')}</span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div className="fg-part">
                      <span className="fg-part-val">{pct(f.participacion)}</span>
                      <div className="fg-bar-track" aria-hidden="true">
                        <i
                          className="fg-bar-fill"
                          style={{
                            width: `${(((f.participacion ?? 0) / max) * 100).toFixed(1)}%`,
                            background: esPropia ? '#285A32' : '#8C958E',
                          }}
                        />
                      </div>
                    </div>
                  </td>
                  <td className="r">
                    <span className={f.neto == null ? 'fg-meta' : f.neto >= 0 ? 'fg-num-b tf' : 'fg-num-b tu'}>
                      {neto(f.neto)}
                    </span>
                  </td>
                  <td className="r">
                    {f.alcance == null ? <span className="fg-meta">Sin datos</span> : <span className="fg-num">{compacto(f.alcance)}</span>}
                  </td>
                  <td className="r">
                    {f.interaccion == null ? <span className="fg-meta">Sin datos</span> : <span className="fg-num">{pct(f.interaccion)}</span>}
                  </td>
                  <td>
                    {f.riesgo == null ? (
                      <span className="fg-meta">Sin datos</span>
                    ) : (
                      <span className="fg-risk-cell">
                        <StatusDot
                          variant={riesgoDot(f.riesgo_nivel)}
                          label={`Riesgo ${f.riesgo_nivel ?? 'sin nivel'}`}
                          isPulsing={f.riesgo_nivel === 'Alto'}
                        />
                        <span className="fg-num-b">{f.riesgo}</span>
                        {f.riesgo_nivel === 'Alto' ? (
                          <Badge variant="error" label="Alto" />
                        ) : f.riesgo_nivel ? (
                          <span className="fg-meta">{f.riesgo_nivel}</span>
                        ) : null}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
