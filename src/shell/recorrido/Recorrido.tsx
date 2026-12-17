// Recorrido guiado: resalta partes de la pantalla con una tarjeta de explicación.
// - La primera vez que alguien entra, arranca solo con lo básico de Wana + la pantalla actual.
// - El botón "?" de la barra superior (o la tecla ?) explica la pantalla en la que estás.
// Los pasos viven en ./pasos.ts; un paso cuyo elemento no está en pantalla se salta solo.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useCampanaOpcional, useRol } from '../Campana';
import { useSesion } from '../Sesion';
import { INTRO, NOMBRE_PANTALLA, PASOS, ULTIMO, pantallaDe, type Paso } from './pasos';
import './Recorrido.css';

interface CtxRecorrido {
  /** general = intro de Wana + pantalla actual; si no, solo la pantalla actual. */
  iniciar: (general?: boolean) => void;
  nombrePantalla: string;
}
const Ctx = createContext<CtxRecorrido>({ iniciar: () => {}, nombrePantalla: '' });
export function useRecorrido(): CtxRecorrido { return useContext(Ctx); }

const CLAVE_VISTO = 'wana-recorrido-visto-v1';
const MARGEN = 6;

interface Caja { top: number; left: number; width: number; height: number }

function visible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  if (r.right <= 0 || r.left >= window.innerWidth) return false; // p. ej., menú lateral cerrado en móvil
  const cs = getComputedStyle(el);
  return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
}

function elementosDe(sel: string): HTMLElement[] {
  try { return Array.from(document.querySelectorAll<HTMLElement>(sel)).filter(visible); } catch { return []; }
}

function cajaDe(els: HTMLElement[]): Caja | null {
  if (!els.length) return null;
  let t = Infinity, l = Infinity, b = -Infinity, r = -Infinity;
  for (const el of els) {
    const x = el.getBoundingClientRect();
    t = Math.min(t, x.top); l = Math.min(l, x.left); b = Math.max(b, x.bottom); r = Math.max(r, x.right);
  }
  return { top: t - MARGEN, left: l - MARGEN, width: r - l + MARGEN * 2, height: b - t + MARGEN * 2 };
}

function espera(ms: number) { return new Promise((res) => window.setTimeout(res, ms)); }

/** Espera a que aparezca el elemento del paso (la pantalla puede seguir cargando). */
async function buscar(sel: string, hasta = 1200): Promise<HTMLElement[]> {
  const fin = Date.now() + hasta;
  for (;;) {
    const els = elementosDe(sel);
    if (els.length || Date.now() > fin) return els;
    await espera(120);
  }
}

export function ProveedorRecorrido({ children, listo }: { children: ReactNode; listo: boolean }) {
  const loc = useLocation();
  const campana = useCampanaOpcional();
  const { esCliente, rol } = useRol();
  const { usuario } = useSesion();
  const pantalla = pantallaDe(loc.pathname, campana?.vista === 'compacta');
  // Sin campaña (vista del equipo) no hay rol de campaña: se muestran los pasos de todos.
  const equipo = rol ? !esCliente && rol !== 'Solo lectura' : !campana;
  const [pasos, setPasos] = useState<{ lista: Paso[]; general: boolean } | null>(null);

  const iniciar = useCallback((general = false) => {
    const propios = PASOS[pantalla].filter((p) => !p.para || (p.para === 'equipo' ? equipo : esCliente));
    const lista = [...(general ? INTRO : []), ...(general ? propios.slice(1) : propios), ULTIMO];
    // Esperar a que la pantalla termine de cargar y quitar de entrada los pasos sin elemento,
    // para que la numeración no salte (3 / 14 después de 1 / 14).
    void (async () => {
      const fin = Date.now() + 2500;
      while (document.querySelector('.app [aria-busy="true"], .app .cargando') && Date.now() < fin) await espera(120);
      await espera(150);
      setPasos({ lista: lista.filter((p) => !p.en || elementosDe(p.en).length > 0), general });
    })();
  }, [pantalla, equipo, esCliente]);

  // Primera visita: arranca solo, una vez por persona y navegador.
  const clave = usuario ? `${CLAVE_VISTO}:${usuario.id}` : null;
  useEffect(() => {
    if (!listo || !clave) return;
    let visto = true;
    try { visto = localStorage.getItem(clave) === '1'; } catch { /* modo privado: no insistir */ }
    if (visto) return;
    const t = window.setTimeout(() => {
      try { localStorage.setItem(clave, '1'); } catch { /* ignore */ }
      iniciar(true);
    }, 900);
    return () => window.clearTimeout(t);
    // Solo al entrar; navegar no vuelve a lanzarlo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listo, clave]);

  // Atajo: tecla ? fuera de campos de texto.
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      iniciar(false);
    };
    document.addEventListener('keydown', tecla);
    return () => document.removeEventListener('keydown', tecla);
  }, [iniciar]);

  // Cambiar de pantalla cierra el recorrido.
  useEffect(() => { setPasos(null); }, [loc.pathname]);

  const cerrar = useCallback(() => setPasos(null), []);
  const valor = useMemo(() => ({ iniciar, nombrePantalla: NOMBRE_PANTALLA[pantalla] }), [iniciar, pantalla]);

  return (
    <Ctx.Provider value={valor}>
      {children}
      {pasos ? <Capa key={String(pasos.general) + pasos.lista.length} pasos={pasos.lista} esGeneral={pasos.general} cerrar={cerrar} general={() => iniciar(true)} /> : null}
    </Ctx.Provider>
  );
}

function Capa({ pasos, esGeneral, cerrar, general }: { pasos: Paso[]; esGeneral: boolean; cerrar: () => void; general: () => void }) {
  const [i, setI] = useState(0);
  const [caja, setCaja] = useState<Caja | null>(null);
  const [listo, setListo] = useState(false);
  const dir = useRef(1);
  const els = useRef<HTMLElement[]>([]);
  const tarjeta = useRef<HTMLDivElement>(null);
  const sig = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const paso = pasos[i];

  // Resolver el paso: buscar su elemento, saltarlo si no está, y llevarlo a la vista.
  useEffect(() => {
    let vivo = true;
    setListo(false);
    (async () => {
      if (!paso.en) { els.current = []; if (vivo) { setCaja(null); setListo(true); } return; }
      const encontrados = await buscar(paso.en);
      if (!vivo) return;
      if (!encontrados.length) {
        const n = i + dir.current;
        if (n >= 0 && n < pasos.length) setI(n); else if (n >= pasos.length) cerrar(); else { dir.current = 1; setI(i + 1); }
        return;
      }
      els.current = encontrados;
      const c = cajaDe(encontrados)!;
      if (c.top < 60 || c.top + Math.min(c.height, window.innerHeight * 0.6) > window.innerHeight - 20) {
        encontrados[0].scrollIntoView({ block: c.height > window.innerHeight * 0.6 ? 'start' : 'center', behavior: 'auto' });
        await espera(60);
      }
      if (vivo) { setCaja(cajaDe(encontrados)); setListo(true); }
    })();
    return () => { vivo = false; };
  }, [i, paso, pasos.length, cerrar]);

  // Seguir al elemento si la página se mueve o cambia de tamaño.
  useEffect(() => {
    if (!paso.en) return;
    const medir = () => setCaja(cajaDe(els.current.filter((e) => e.isConnected)));
    window.addEventListener('resize', medir);
    window.addEventListener('scroll', medir, true);
    return () => { window.removeEventListener('resize', medir); window.removeEventListener('scroll', medir, true); };
  }, [paso]);

  // Colocar la tarjeta: abajo, arriba, a la derecha o a la izquierda del resaltado; si no cabe, centrada.
  useLayoutEffect(() => {
    const t = tarjeta.current;
    if (!t) return;
    const w = t.offsetWidth, h = t.offsetHeight, vw = window.innerWidth, vh = window.innerHeight, g = 12;
    const fija = (top: number, left: number) => setPos({ top: Math.max(g, Math.min(top, vh - h - g)), left: Math.max(g, Math.min(left, vw - w - g)) });
    if (!caja) { fija((vh - h) / 2, (vw - w) / 2); return; }
    const cx = caja.left + caja.width / 2 - w / 2;
    if (caja.top + caja.height + g + h <= vh) fija(caja.top + caja.height + g, cx);
    else if (caja.top - g - h >= 0) fija(caja.top - g - h, cx);
    else if (caja.left + caja.width + g + w <= vw) fija(caja.top, caja.left + caja.width + g);
    else if (caja.left - g - w >= 0) fija(caja.top, caja.left - g - w);
    else fija(vh - h - g, cx);
  }, [caja, listo, i]);

  useEffect(() => { if (listo) sig.current?.focus({ preventScroll: true }); }, [listo, i]);

  const ultimo = i === pasos.length - 1;
  const mover = useCallback((d: number) => {
    dir.current = d;
    const n = i + d;
    if (n >= pasos.length) cerrar(); else if (n >= 0) setI(n);
  }, [i, pasos.length, cerrar]);

  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); cerrar(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); mover(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); mover(-1); }
    };
    document.addEventListener('keydown', tecla);
    return () => document.removeEventListener('keydown', tecla);
  }, [mover, cerrar]);

  return (
    <div className="rec" role="presentation">
      <div className="rec-fondo" onClick={cerrar} style={caja ? { background: 'transparent' } : undefined} />
      {caja ? <div className="rec-luz" style={{ top: caja.top, left: caja.left, width: caja.width, height: caja.height }} /> : null}
      <div
        ref={tarjeta}
        className="rec-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rec-t"
        aria-describedby="rec-d"
        style={{ top: pos.top, left: pos.left, visibility: listo ? 'visible' : 'hidden' }}
      >
        <div className="rec-head">
          <span className="rec-n">{i + 1} / {pasos.length}</span>
          <button type="button" className="rec-x" onClick={cerrar} aria-label="Cerrar recorrido">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </div>
        <h2 id="rec-t" className="rec-t">{paso.titulo}</h2>
        <p id="rec-d" className="rec-d">{paso.texto}</p>
        <div className="rec-pie">
          {ultimo && !esGeneral
            ? <button type="button" className="rec-link" onClick={general}>Ver recorrido completo</button>
            : <span />}
          <span className="rec-btns">
            {i > 0 ? <button type="button" className="btn bg" onClick={() => mover(-1)}>Atrás</button> : null}
            <button ref={sig} type="button" className="btn bp" onClick={() => mover(1)}>{ultimo ? 'Terminar' : i === 0 ? 'Empezar' : 'Siguiente'}</button>
          </span>
        </div>
      </div>
    </div>
  );
}

/** Botón "?" de la barra superior: explica la pantalla actual. */
export function BotonAyuda() {
  const { iniciar, nombrePantalla } = useRecorrido();
  return (
    <button
      type="button"
      className="btn bg rec-ayuda"
      data-tour="ayuda"
      onClick={() => iniciar(false)}
      aria-label={`Cómo usar esta pantalla: ${nombrePantalla}`}
      title={`Cómo usar ${nombrePantalla} (tecla ?)`}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="8" cy="8" r="6.25" />
        <path d="M6.25 6.25a1.85 1.85 0 0 1 3.6.6c0 1.25-1.85 1.6-1.85 2.65" />
        <path d="M8 11.6v.05" />
      </svg>
      <span className="rec-ayuda-t">Ayuda</span>
    </button>
  );
}
