// Pestaña Resultados: balance, fases, quién ganó, mensajes clave, cobertura, rivales, aprendizajes y notas del equipo.
// Cada bloque aparece solo si su dato existe. Si no hay medición todavía, se dice cuándo empieza.
import { Link } from 'react-router-dom';
import { Badge } from '@astryxdesign/core/Badge';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { useTabla } from '../../lib/hooks';
import type { Evento, EventoMensaje, EventoParticipante, FiguraCampana, Narrativa } from '../../lib/tipos';
import { REL, corto, diaEn, diasEntre, fecha, horaEn, iniciales, neto, num, pct } from '../../lib/formato';
import { useCampana } from '../../shell/Campana';
import { Aprendizajes, Balance, NotasEquipo } from './Notas';
import { COLOR_REL, ESTADO_MENSAJE_DOT, delTipo, diaDe, resultadosDe, ventanasDe } from './util';

function ancho(v: number, max: number) {
  return `${(max > 0 ? Math.min(100, (v / max) * 100) : 0).toFixed(1)}%`;
}

function mas(n: number, s: string, p: string) {
  return `${num(n)} ${n === 1 ? s : p}`;
}

export function Resultados({
  evento,
  participantes,
  mensajes,
  figuras,
  narrativas,
  puedeEditar,
  hoy,
}: {
  evento: Evento;
  participantes: EventoParticipante[];
  mensajes: EventoMensaje[];
  figuras: FiguraCampana[];
  narrativas: Narrativa[];
  puedeEditar: boolean;
  hoy: string;
}) {
  const campana = useCampana();
  const base = `/c/${campana.id}`;
  const zona = campana.zona_horaria;
  const r = resultadosDe(evento);
  const porFigura = new Map(figuras.map((f) => [f.figura_id, f]));
  const narr = new Map(narrativas.map((n) => [n.id, n]));

  const proximos = useTabla<Evento>('eventos', {
    eq: { campana_id: campana.id, tipo: evento.tipo, estado: ['Programado', 'Borrador'] },
    desde: { fecha_inicio: hoy },
    orden: 'fecha_inicio',
    limite: 1,
  });
  const proximo = proximos.datos.find((e) => e.id !== evento.id) ?? null;

  const { antes: vAntes, despues: vDespues } = ventanasDe(evento);
  const enCurso = evento.estado === 'En curso';
  const propiaId = campana.figura_propia_id;
  const propia = propiaId ? porFigura.get(propiaId) ?? null : null;

  // ---------- sin medición todavía ----------
  const sinCifras =
    evento.menciones == null &&
    evento.alcance == null &&
    evento.neto == null &&
    evento.notas_medios == null &&
    evento.menciones_antes == null;

  if (sinCifras && !evento.veredicto && !participantes.some((p) => p.menciones != null)) {
    let titulo = 'Todavía no hay resultados';
    let texto: string;
    if (evento.estado === 'Cancelado') {
      titulo = 'Evento cancelado';
      texto = 'Un evento cancelado no se mide.';
    } else if (evento.estado === 'Borrador' || evento.estado === 'Programado') {
      const desde = evento.fecha_inicio
        ? new Date(new Date(`${evento.fecha_inicio}T00:00:00`).getTime() - vAntes * 3600_000)
        : null;
      const falta = desde ? diasEntre(hoy, desde) : null;
      texto = desde
        ? `La medición empieza ${vAntes} horas antes del evento, el ${fecha(desde, 'dia')}${
            falta != null && falta > 0 ? ` (en ${falta} ${falta === 1 ? 'día' : 'días'})` : ''
          }, y sigue ${vDespues} horas después.`
        : `La medición empieza ${vAntes} horas antes del evento. Falta definir la fecha.`;
      if (evento.estado === 'Borrador') texto += ' Un borrador no se mide hasta que se programe.';
    } else {
      texto =
        'La ventana del evento todavía no se ha procesado. Las cifras aparecen aquí en cuanto lleguen las menciones.';
    }

    return (
      <div className="evd-content">
        <div className="evd-empty-inline">
          <EmptyState
            isCompact
            title={titulo}
            description={texto}
            actions={
              puedeEditar && mensajes.length === 0 && evento.estado !== 'Cancelado' ? (
                <div className="evd-inline-links">
                  <Link className="evd-link" to="?tab=ficha">
                    Definir mensajes clave →
                  </Link>
                  <Link className="evd-link" to="?tab=participantes">
                    Añadir participantes →
                  </Link>
                </div>
              ) : undefined
            }
          />
        </div>
        {evento.estado !== 'Cancelado' ? <NotasEquipo evento={evento} puedeEditar={puedeEditar} /> : null}
      </div>
    );
  }

  // ---------- antes / durante / después ----------
  const dia = enCurso ? diaDe(evento, hoy) : null;
  const fases = (
    [
      ['Antes', `${vAntes} horas previas`, evento.menciones_antes, '#B5BCB6'],
      [
        'Durante',
        enCurso
          ? dia
            ? `Hasta hoy, día ${dia.dia} de ${dia.dias}`
            : 'Hasta hoy'
          : evento.tipo === 'Debate'
            ? 'Transmisión del debate'
            : `Mientras duró ${delTipo(evento.tipo).replace(/^del /, 'el ').replace(/^de la /, 'la ')}`,
        evento.menciones_durante,
        '#285A32',
      ],
      ['Después', `${vDespues} horas posteriores`, evento.menciones_despues, '#454E48'],
    ] as const
  ).filter((f) => f[2] != null) as unknown as Array<[string, string, number, string]>;
  const maxFase = Math.max(0, ...fases.map((f) => f[2]));
  const pico = r.pico?.por_minuto != null && r.pico.en ? r.pico : null;
  const picoDia = pico ? diaEn(pico.en, zona) : null;

  // ---------- quién ganó ----------
  const medidos = participantes
    .filter((p) => p.menciones != null)
    .sort((a, b) => (b.participacion ?? 0) - (a.participacion ?? 0));
  const ganadores = medidos.map((p) => {
    const f = porFigura.get(p.figura_id);
    return {
      id: p.figura_id,
      nombre: f?.nombre ?? p.figura_id,
      part: p.participacion,
      men: p.menciones,
      neto: p.neto,
      color: f ? COLOR_REL[f.relacion] : '#8A928C',
      fav: p.favorable,
      neu: p.neutral,
      des: p.desfavorable,
    };
  });
  const maxGan = Math.max(0, ...ganadores.map((g) => g.part ?? 0), r.otros?.participacion ?? 0);
  const desglose = ganadores
    .filter((g) => g.fav != null)
    .map((g) => `${g.nombre} ${g.fav} / ${g.neu ?? 0} / ${g.des ?? 0}`);

  // ---------- mensajes ----------
  const protagonista = participantes.find((p) => p.figura_id === propiaId && p.menciones != null) ?? null;
  const filasMsj = mensajes.filter((m) => m.menciones != null || m.porcentaje != null || m.estado);
  const sinMsj = r.sin_mensaje?.menciones != null || r.sin_mensaje?.porcentaje != null ? r.sin_mensaje : null;
  const maxMsj = Math.max(0, ...filasMsj.map((m) => m.porcentaje ?? 0), sinMsj?.porcentaje ?? 0);
  const pendientesMsj = mensajes.filter((m) => !filasMsj.includes(m));

  // ---------- cobertura y rivales ----------
  const cob = r.cobertura ?? null;
  const cobTotal = cob ? (cob.digitales ?? 0) + (cob.radio ?? 0) + (cob.television ?? 0) : 0;
  const reacciones = r.reacciones ?? [];

  const hayDesglose = fases.length || ganadores.length || filasMsj.length || cob || reacciones.length;

  return (
    <div className="evd-content">
      <Balance evento={evento} puedeEditar={puedeEditar} />

      {fases.length || ganadores.length ? (
        <div className={fases.length && ganadores.length ? 'evd-grid-2' : 'evd-sec'}>
          {fases.length ? (
            <section className={ganadores.length ? 'evd-col-main' : ''}>
              <div className="evd-sec-head">
                <div className="evd-sec-title">
                  <h2>Antes, durante y después</h2>
                </div>
              </div>
              <div className="evd-rows">
                {fases.map(([n, w, c, color]) => (
                  <div className="evd-phase-row" key={n}>
                    <div className="evd-item-main">
                      <span className="evd-item-title">{n}</span>
                      <span className="evd-item-meta">{w}</span>
                    </div>
                    <div className="evd-bar-track">
                      <span className="evd-bar-fill" style={{ width: ancho(c, maxFase), background: color }} />
                    </div>
                    <span className="evd-num-sm">{num(c)}</span>
                  </div>
                ))}
              </div>
              {enCurso && evento.menciones_despues == null ? (
                <div className="evd-sec-foot">
                  <span className="evd-item-meta">El después se mide al terminar el evento.</span>
                </div>
              ) : null}
              {pico ? (
                <div className="evd-sec-foot">
                  <span className="evd-item-meta">
                    Pico de <strong>{num(pico.por_minuto)} menciones/min</strong>{' '}
                    {picoDia && picoDia !== evento.fecha_inicio ? `el ${fecha(picoDia, 'corto')} ` : ''}a las{' '}
                    {horaEn(pico.en, zona)}
                    {pico.contexto ? `, ${pico.contexto}` : ''}.
                  </span>
                </div>
              ) : null}
            </section>
          ) : null}

          {ganadores.length ? (
            <section className={fases.length ? 'evd-col-side' : ''}>
              <div className="evd-sec-head">
                <div className="evd-sec-title">
                  <h2>{enCurso ? 'Quién lleva la conversación' : 'Quién ganó la conversación'}</h2>
                </div>
              </div>
              <div className="evd-rows">
                {ganadores.map((g) => (
                  <div className="evd-phase-row" key={g.id}>
                    <div className="evd-item-main">
                      <Link className="evd-name" to={`${base}/figuras/${g.id}`}>
                        {g.nombre}
                      </Link>
                      {g.neto != null ? (
                        <span className={g.neto >= 0 ? 'evd-meta-tf' : 'evd-meta-tu'}>Neto {neto(g.neto)}</span>
                      ) : (
                        <span className="evd-item-meta">Sin sentimiento</span>
                      )}
                    </div>
                    <div className="evd-bar-track">
                      <span
                        className="evd-bar-fill"
                        style={{ width: ancho(g.part ?? 0, maxGan), background: g.color }}
                      />
                    </div>
                    <span className="evd-num-sm">
                      <strong>{pct(g.part, 0)}</strong> · {num(g.men)}
                    </span>
                  </div>
                ))}
                {r.otros?.menciones != null ? (
                  <div className="evd-phase-row">
                    <div className="evd-item-main">
                      <span className="evd-item-title">Otros</span>
                      <span className="evd-item-meta">Sin figura asignada</span>
                    </div>
                    <div className="evd-bar-track">
                      <span
                        className="evd-bar-fill"
                        style={{ width: ancho(r.otros.participacion ?? 0, maxGan), background: '#B5BCB6' }}
                      />
                    </div>
                    <span className="evd-num-sm">
                      <strong>{pct(r.otros.participacion, 0)}</strong> · {num(r.otros.menciones)}
                    </span>
                  </div>
                ) : null}
              </div>
              {desglose.length ? (
                <div className="evd-sec-foot">
                  <span className="evd-item-meta">
                    Favorable / neutral / desfavorable: {desglose.join(' · ')}.
                  </span>
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}

      {filasMsj.length || sinMsj ? (
        <section className="evd-sec evd-border-top">
          <div className="evd-sec-head">
            <div className="evd-sec-title">
              <h2>Desempeño de mensajes clave</h2>
            </div>
          </div>
          <div className="evd-table-wrap">
            <table className="evd-table">
              <thead>
                <tr>
                  <th scope="col">Mensaje clave</th>
                  <th scope="col" style={{ width: '34%' }}>
                    {protagonista && propia
                      ? `Parte de las ${num(protagonista.menciones)} menciones de ${corto(propia)}`
                      : 'Parte de las menciones'}
                  </th>
                  <th scope="col" className="r">Menciones</th>
                  <th scope="col">Resultado</th>
                </tr>
              </thead>
              <tbody>
                {filasMsj.map((m) => (
                  <tr className="evd-row" key={m.id}>
                    <td className="evd-item-title">{m.texto}</td>
                    <td>
                      <div className="evd-msg-bar">
                        <div className="evd-bar-track">
                          <span
                            className="evd-bar-fill"
                            style={{ width: ancho(m.porcentaje ?? 0, maxMsj), background: '#285A32' }}
                          />
                        </div>
                        <span className="evd-num-sm">{pct(m.porcentaje, 0)}</span>
                      </div>
                    </td>
                    <td className="r">
                      <span className="evd-num">{num(m.menciones)}</span>
                    </td>
                    <td>
                      {m.estado ? (
                        m.estado === 'No aterrizó' ? (
                          <Badge variant="error" label={m.estado} />
                        ) : (
                          <span className="evd-status-cell">
                            <StatusDot variant={ESTADO_MENSAJE_DOT[m.estado] ?? 'neutral'} label={m.estado} />
                            <span>{m.estado}</span>
                          </span>
                        )
                      ) : (
                        <span className="evd-item-meta">Sin evaluar</span>
                      )}
                    </td>
                  </tr>
                ))}
                {sinMsj ? (
                  <tr className="evd-row">
                    <td className="evd-item-title">Menciones sin mensaje clave</td>
                    <td>
                      <div className="evd-msg-bar">
                        <div className="evd-bar-track">
                          <span
                            className="evd-bar-fill"
                            style={{ width: ancho(sinMsj.porcentaje ?? 0, maxMsj), background: '#8C958E' }}
                          />
                        </div>
                        <span className="evd-num-sm">{pct(sinMsj.porcentaje ?? null, 0)}</span>
                      </div>
                    </td>
                    <td className="r">
                      <span className="evd-num">{num(sinMsj.menciones ?? null)}</span>
                    </td>
                    <td>
                      <span className="evd-status-cell">
                        <StatusDot variant="neutral" label="Sin mensaje" />
                        <span>Sin mensaje</span>
                      </span>
                    </td>
                  </tr>
                ) : null}
                {pendientesMsj.map((m) => (
                  <tr className="evd-row" key={m.id}>
                    <td className="evd-item-title">{m.texto}</td>
                    <td colSpan={2}>
                      <span className="evd-item-meta">Sin medir todavía</span>
                    </td>
                    <td>
                      <span className="evd-item-meta">Pendiente</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {cob || reacciones.length ? (
        <div className={cob && reacciones.length ? 'evd-grid-2 evd-border-top' : 'evd-sec evd-border-top'}>
          {cob ? (
            <section className={reacciones.length ? 'evd-col-main' : ''}>
              <div className="evd-sec-head">
                <div className="evd-sec-title">
                  <h2>Cobertura en medios</h2>
                  <span className="evd-count">{mas(evento.notas_medios ?? cobTotal, 'nota', 'notas')}</span>
                </div>
              </div>
              <div className="evd-sec-body">
                {cobTotal ? (
                  <div
                    className="evd-stack-bar"
                    role="img"
                    aria-label={`${cob.digitales ?? 0} notas digitales, ${cob.radio ?? 0} de radio, ${cob.television ?? 0} de televisión`}
                  >
                    <i style={{ width: ancho(cob.digitales ?? 0, cobTotal), background: '#454E48' }} />
                    <i style={{ width: ancho(cob.radio ?? 0, cobTotal), background: '#8A928C' }} />
                    <i style={{ width: ancho(cob.television ?? 0, cobTotal), background: '#C5CAC4' }} />
                  </div>
                ) : null}
                <div className="evd-cob-metrics">
                  <div className="evd-cob-item">
                    <span className="evd-cob-val">{num(cob.digitales ?? 0)}</span>
                    <span className="evd-item-meta">Medios digitales</span>
                  </div>
                  <div className="evd-cob-item">
                    <span className="evd-cob-val">{num(cob.radio ?? 0)}</span>
                    <span className="evd-item-meta">Radio</span>
                  </div>
                  <div className="evd-cob-item">
                    <span className="evd-cob-val">{num(cob.television ?? 0)}</span>
                    <span className="evd-item-meta">Televisión</span>
                  </div>
                </div>
                {cob.favorables != null ? (
                  <div className="evd-cob-sent">
                    <span className="evd-status-cell">
                      <StatusDot variant="success" label="Favorables" />
                      <span>{mas(cob.favorables, 'favorable', 'favorables')}</span>
                    </span>
                    <span className="evd-status-cell">
                      <StatusDot variant="neutral" label="Neutrales" />
                      <span>{mas(cob.neutrales ?? 0, 'neutral', 'neutrales')}</span>
                    </span>
                    <span className="evd-status-cell">
                      <StatusDot variant="error" label="Desfavorables" />
                      <span>{mas(cob.desfavorables ?? 0, 'desfavorable', 'desfavorables')}</span>
                    </span>
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}

          {reacciones.length ? (
            <section className={cob ? 'evd-col-side' : ''}>
              <div className="evd-sec-head">
                <div className="evd-sec-title">
                  <h2>Reacciones de rivales</h2>
                  <span className="evd-count">{reacciones.length}</span>
                </div>
              </div>
              <div className="evd-rows">
                {reacciones.map((x) => {
                  const f = porFigura.get(x.figura_id);
                  const n = x.narrativa_id ? narr.get(x.narrativa_id) : null;
                  const nombre = f?.nombre ?? x.figura_id;
                  return (
                    <div className="evd-item-row" key={x.figura_id}>
                      <div className="evd-who">
                        <span className={`evd-ini ${f ? REL[f.relacion].cls : 'watch'}`} aria-hidden="true">
                          {f?.iniciales ?? iniciales(nombre)}
                        </span>
                        <div className="evd-item-main">
                          <span className="evd-item-title">
                            {nombre}
                            {x.publicaciones != null ? ` · ${mas(x.publicaciones, 'publicación', 'publicaciones')}` : ''}
                          </span>
                          <span className="evd-item-meta">
                            {n
                              ? `Contra-narrativa "${n.nombre}"${x.menciones != null ? `: ${num(x.menciones)} menciones en la ventana.` : '.'}`
                              : 'Sin contra-narrativa detectada.'}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      {!hayDesglose ? (
        <div className="evd-sec-foot evd-border-top">
          <span className="evd-item-meta">
            El desglose por fase, participantes, mensajes y medios aparece cuando se procese la ventana de medición del evento.
          </span>
        </div>
      ) : null}

      <Aprendizajes
        evento={evento}
        puedeEditar={puedeEditar}
        proximo={proximo ? `el ${proximo.nombre.charAt(0).toLowerCase()}${proximo.nombre.slice(1)}` : null}
      />
      <NotasEquipo evento={evento} puedeEditar={puedeEditar} />
    </div>
  );
}
