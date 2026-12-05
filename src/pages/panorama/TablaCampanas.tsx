import { Link, useNavigate } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { hoyDe } from '../../shell/Campana';
import { neto, pct } from '../../lib/formato';
import { contienda, reloj, type CampanaPanorama } from './derivar';

const RIESGO_DOT: Record<string, StatusDotVariant> = {
  Bajo: 'success',
  Medio: 'warning',
  Alto: 'error',
};

function faseDot(fase: string): StatusDotVariant {
  if (fase === 'Campaña') return 'success';
  if (fase === 'Precampaña') return 'accent';
  return 'neutral';
}

/** Directorio plano de campañas (estilo Stripe): 1px hairline, sin tarjetas flotantes. */
export function TablaCampanas({
  filas,
  severidadMax,
  puedeEditar,
}: {
  filas: CampanaPanorama[];
  severidadMax: Map<string, string>;
  puedeEditar: (cid: string) => boolean;
}) {
  const navigate = useNavigate();

  return (
    <div className="pn-table-wrap">
      <table className="pn-table pn-table-campanas">
        <thead>
          <tr>
            <th scope="col" className="col-camp">Campaña</th>
            <th scope="col" className="col-fase">Fase</th>
            <th scope="col" className="r col-num">Participación</th>
            <th scope="col" className="r col-num">Sentimiento neto</th>
            <th scope="col" className="col-riesgo">Riesgo</th>
            <th scope="col" className="col-pend">Pendientes</th>
            <th scope="col" className="r col-act"><span className="sr-only">Acción</span></th>
          </tr>
        </thead>
        <tbody>
          {filas.map((x) => {
            const { c, r } = x;
            const base = `/c/${c.id}`;
            const { texto: textoReloj } = reloj(c, hoyDe(c));
            const abiertas = r?.alertas_abiertas ?? 0;
            const porRevisar = r?.menciones_por_revisar ?? 0;
            const conCifras = r?.menciones != null;
            const sev = severidadMax.get(c.id) ?? null;
            const sub = contienda(x);

            return (
              <tr key={c.id}>
                <td>
                  <div className="pn-camp-cell">
                    <span className="pn-ini" aria-hidden="true">{c.iniciales}</span>
                    <div className="pn-camp-text">
                      <div className="pn-camp-head">
                        <Link className="pn-camp-name" to={base}>{c.nombre}</Link>
                        {c.es_demo ? (
                          <span title="Personas y partidos reales. Cifras, menciones y eventos de ejemplo.">
                            <Badge variant="warning" label="Demo" />
                          </span>
                        ) : null}
                      </div>
                      {sub ? <span className="pn-sub">{sub}</span> : null}
                    </div>
                  </div>
                </td>

                <td>
                  <div className="pn-fase-cell">
                    <span className="pn-dot-row">
                      <StatusDot variant={faseDot(c.fase)} label={c.fase} isPulsing={c.fase === 'Campaña'} />
                      <span className="pn-fase-name">{c.fase}</span>
                    </span>
                    <span className="pn-sub">{textoReloj}</span>
                  </div>
                </td>

                <td className="r tn">
                  {conCifras ? (
                    <span className="pn-val">{pct(r!.participacion)}</span>
                  ) : (
                    <span className="pn-muted">—</span>
                  )}
                </td>

                <td className="r tn">
                  {conCifras && r!.neto != null ? (
                    <span className={`pn-val ${r!.neto >= 0 ? 'tf' : 'tu'}`}>{neto(r!.neto)}</span>
                  ) : (
                    <span className="pn-muted">—</span>
                  )}
                </td>

                <td>
                  {conCifras && r!.riesgo != null ? (
                    <span className="pn-dot-row tn">
                      <StatusDot
                        variant={RIESGO_DOT[r!.riesgo_nivel ?? ''] ?? 'neutral'}
                        label={r!.riesgo_nivel ?? 'Riesgo'}
                      />
                      <span className="pn-val">{r!.riesgo}</span>
                      {r!.riesgo_nivel ? <span className="pn-sub">{r!.riesgo_nivel}</span> : null}
                    </span>
                  ) : !r?.figura_propia_id && puedeEditar(c.id) ? (
                    <Link className="pn-inline-lk" to={`${base}/figuras/nueva`}>Agregar figura</Link>
                  ) : (
                    <span className="pn-muted">—</span>
                  )}
                </td>

                <td>
                  {abiertas > 0 || porRevisar > 0 ? (
                    <div className="pn-pend-links">
                      {abiertas > 0 ? (
                        <Link className="pn-pend-lk" to={`${base}/alertas`}>
                          <StatusDot
                            variant={sev === 'Alta' ? 'error' : 'warning'}
                            label={`${abiertas} ${abiertas === 1 ? 'alerta' : 'alertas'}`}
                          />
                          <span>{abiertas} {abiertas === 1 ? 'alerta' : 'alertas'}</span>
                        </Link>
                      ) : null}
                      {porRevisar > 0 ? (
                        <Link className="pn-pend-lk" to={`${base}/menciones?vista=Pendientes`}>
                          <StatusDot variant="warning" label={`${porRevisar} por revisar`} />
                          <span>{porRevisar} por revisar</span>
                        </Link>
                      ) : null}
                    </div>
                  ) : (
                    <span className="pn-muted">Al día</span>
                  )}
                </td>

                <td className="r">
                  <Button
                    variant="secondary"
                    size="sm"
                    label="Abrir →"
                    href={base}
                    onClick={(e) => {
                      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                        e.preventDefault();
                        navigate(base);
                      }
                    }}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
