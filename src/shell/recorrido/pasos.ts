// Textos del recorrido guiado. Cada pantalla tiene sus pasos; el recorrido general antepone INTRO.
// `en` son selectores CSS: el paso resalta lo que coincida (si coinciden varios, el área que los cubre a todos).
// Si nada coincide o no está visible (por rol, por datos o por tamaño de pantalla), el paso se salta solo.
// Un paso sin `en` se muestra centrado.

export interface Paso {
  titulo: string;
  texto: string;
  en?: string;
  /** 'equipo' = solo Administración y Análisis; 'cliente' = solo el rol Cliente. Sin valor: todos. */
  para?: 'equipo' | 'cliente';
}

export type Pantalla =
  | 'panorama' | 'resumen' | 'compacta' | 'figuras' | 'figura' | 'agregar-figura'
  | 'eventos' | 'evento' | 'crear-evento' | 'menciones' | 'temas' | 'alertas'
  | 'reportes' | 'configuracion' | 'nueva-campana';

export const NOMBRE_PANTALLA: Record<Pantalla, string> = {
  panorama: 'Todas las campañas',
  resumen: 'Resumen',
  compacta: 'Campaña',
  figuras: 'Figuras',
  figura: 'Perfil de la figura',
  'agregar-figura': 'Agregar figura',
  eventos: 'Eventos',
  evento: 'Evento',
  'crear-evento': 'Crear evento',
  menciones: 'Menciones',
  temas: 'Temas y narrativas',
  alertas: 'Alertas',
  reportes: 'Reportes',
  configuracion: 'Configuración',
  'nueva-campana': 'Nueva campaña',
};

/** Qué pantalla es una ruta. `compacta` = la campaña usa la vista de una sola pantalla. */
export function pantallaDe(ruta: string, compacta: boolean): Pantalla {
  const p = ruta.replace(/\/+$/, '').split('/').filter(Boolean);
  if (p.length === 0) return 'panorama';
  if (p[0] === 'configuracion') return 'configuracion';
  if (p[0] === 'nueva-campana') return 'nueva-campana';
  if (p[0] !== 'c') return 'panorama';
  const [, , sec, sub] = p;
  if (!sec) return compacta ? 'compacta' : 'resumen';
  if (sec === 'figuras') return sub === 'nueva' ? 'agregar-figura' : sub ? 'figura' : compacta ? 'compacta' : 'figuras';
  if (sec === 'eventos') return sub === 'nuevo' ? 'crear-evento' : sub ? 'evento' : compacta ? 'compacta' : 'eventos';
  if (sec === 'menciones') return compacta ? 'compacta' : 'menciones';
  if (sec === 'temas') return compacta ? 'compacta' : 'temas';
  if (sec === 'alertas') return compacta ? 'compacta' : 'alertas';
  if (sec === 'reportes') return 'reportes';
  return 'resumen';
}

/** Lo básico de Wana, antes de los pasos de la pantalla actual. */
export const INTRO: Paso[] = [
  {
    titulo: 'Bienvenido a Wana',
    texto: 'Wana lee lo que se publica en redes y medios sobre las figuras de tu campaña y lo convierte en cifras, alertas y reportes. Este recorrido toma un minuto.',
  },
  {
    titulo: 'Menú',
    texto: 'En pantallas pequeñas, el menú con todas las secciones se abre desde aquí.',
    en: '.menu-btn',
  },
  {
    titulo: 'Campaña',
    texto: 'Aquí ves en qué campaña estás. Si sigues varias, cámbiate desde este selector.',
    en: '.side .swd',
  },
  {
    titulo: 'Secciones',
    texto: 'Resumen es la foto del día. Figuras, Eventos, Menciones y Temas son el detalle de la conversación. Alertas te avisa de cambios bruscos y Reportes guarda los informes.',
    en: '.side .ni, .side .grp',
  },
  {
    titulo: 'Buscar',
    texto: 'Encuentra cualquier figura, evento, tema o mención desde cualquier pantalla. También con Ctrl K (⌘K en Mac).',
    en: '.side .find',
  },
  {
    titulo: 'Periodo',
    texto: 'Elige qué días quieres ver. Todas las cifras de la pantalla se recalculan con ese periodo.',
    en: '.top [data-periodo]',
  },
  {
    titulo: 'Actualizar',
    texto: 'Wana trae noticias y X cada hora, y todas las redes cada 6 horas. Si necesitas lo último de todas las fuentes ya, pídelo aquí: tienes 2 por día.',
    en: '.top .act > button',
  },
  {
    titulo: 'Alertas abiertas',
    texto: 'El punto rojo en la campana significa que hay algo que revisar.',
    en: '.top [data-tour="campana"]',
  },
  {
    titulo: '¿Se te olvidó cómo funciona algo?',
    texto: 'Toca este botón en cualquier pantalla y te explico esa pantalla, paso a paso. También puedes presionar la tecla ?.',
    en: '[data-tour="ayuda"]',
  },
];

const ULTIMO: Paso = {
  titulo: 'Listo',
  texto: 'Cuando quieras repasar esta pantalla, toca el botón de ayuda (?) arriba a la derecha.',
  en: '[data-tour="ayuda"]',
};

export const PASOS: Record<Pantalla, Paso[]> = {
  panorama: [
    { titulo: 'Todas las campañas', texto: 'La vista del equipo: todas las campañas a las que tienes acceso, con lo más importante de cada una.' },
    { titulo: 'Lo que pide atención', texto: 'Alertas de nivel alto y pendientes de todas las campañas. Toca uno para ir directo.', en: '[aria-label="Pendientes por atender"]' },
    { titulo: 'Tus campañas', texto: 'Cada fila es una campaña con sus menciones, sentimiento y la alerta más grave. Haz clic para entrar.', en: '[aria-label="Directorio de campañas"]' },
    { titulo: 'Figuras', texto: 'Las personas que siguen todas las campañas, en una sola tabla. Filtra por campaña para comparar.', en: '[aria-label="Figuras de todas las campañas"]' },
    { titulo: 'Alertas y agenda', texto: 'Las alertas abiertas y los próximos eventos de todas las campañas.', en: '[aria-label="Actividad reciente y agenda"]' },
    { titulo: 'Nueva campaña', texto: 'Abre una campaña nueva: contienda, figuras, términos de búsqueda y equipo.', en: '.pn-bar-right .wana-primary-btn', para: 'equipo' },
  ],
  resumen: [
    { titulo: 'Resumen', texto: 'La foto del día de la campaña: cómo va tu figura, qué temas se mueven y qué riesgos hay. Es la primera pantalla que conviene revisar cada mañana.' },
    { titulo: 'Fase y fecha', texto: 'En qué fase está la campaña y cuántos días faltan para la fecha clave.', en: '.r-bar-left' },
    { titulo: 'Cifras de tu figura', texto: 'Menciones, sentimiento y riesgo de la figura propia. Todo está ponderado por impacto: una publicación vista por millones pesa más que cientos que nadie vio.', en: '.r-telemetry' },
    { titulo: 'Participación en la conversación', texto: 'Qué parte de la conversación se lleva cada figura, tuya y rivales. Toca una figura para ver su perfil.', en: '[aria-label="Participación en la conversación"]' },
    { titulo: 'Temas y narrativas', texto: 'Los asuntos y las historias que más crecen. Aquí aparecen primero los riesgos y las oportunidades de mensaje.', en: '[aria-label="Temas y narrativas en movimiento"]' },
    { titulo: 'Riesgos y próximos pasos', texto: 'Las alertas abiertas, de la más grave a la menos grave, con lo que conviene hacer.', en: '[aria-label="Riesgos y próximos pasos"]' },
    { titulo: 'Próximo evento', texto: 'El siguiente evento en el calendario de la campaña.', en: '[aria-label="Próximo evento"]' },
    { titulo: 'Descargar reporte', texto: 'Baja un PDF con lo que ves en pantalla para compartirlo.', en: '.r-bar-right' },
  ],
  compacta: [
    { titulo: 'Campaña', texto: 'Esta campaña usa la vista de una sola pantalla: resumen, figuras, eventos, menciones, temas y alertas, una sección debajo de otra.' },
    { titulo: 'Secciones', texto: 'Salta a cualquier sección desde aquí.', en: '[aria-label="Secciones de la campaña"]' },
  ],
  figuras: [
    { titulo: 'Figuras', texto: 'Las personas que sigue esta campaña: tu figura propia, sus aliadas, rivales y a observar.' },
    { titulo: 'La tabla', texto: 'Cada fila es una figura: cuántas menciones tiene, qué parte del impacto total se lleva, su sentimiento neto y su riesgo. Haz clic en una fila para abrir su perfil.', en: '.fg-table-wrap' },
    { titulo: 'Filtrar', texto: 'Muestra solo propias, aliadas, rivales o a observar.', en: '.fg-subbar, [aria-label="Filtrar por relación"]' },
    { titulo: 'Buscar', texto: 'Busca una figura por nombre.', en: '.fg-search' },
    { titulo: 'Agregar figura', texto: 'Suma una persona a la campaña con sus cuentas y términos de búsqueda. Las menciones empiezan a llegar en la siguiente recolección.', en: '.fg-bar-right .wana-primary-btn', para: 'equipo' },
  ],
  figura: [
    { titulo: 'Perfil de la figura', texto: 'Todo lo que se dice de esta persona en el periodo elegido.' },
    { titulo: 'Cifras', texto: 'Menciones, participación, sentimiento y riesgo de la figura, ponderados por impacto.', en: '[aria-label="Métricas de la figura"]' },
    { titulo: 'Secciones del perfil', texto: 'Conversación muestra qué se dice; Temas, de qué; Publicaciones, lo que ella misma publica; Audiencia, quién la sigue; Comparar, cómo va frente a las demás.', en: 'nav[aria-label="Secciones del perfil"]' },
    { titulo: 'Contenido', texto: 'El detalle de la sección elegida. Las gráficas responden al periodo de arriba.', en: '.fg-panel' },
  ],
  'agregar-figura': [
    { titulo: 'Agregar figura', texto: 'Primero se busca en el directorio del equipo: si la figura ya existe en otra campaña, se vincula en vez de duplicarla.' },
    { titulo: 'Buscar en el directorio', texto: 'Escribe nombre, cuenta o apodo. Si aparece, elige "Vincular".', en: '[aria-label="Buscar por nombre, cuenta o apodo"]' },
    { titulo: 'Crear figura nueva', texto: 'Si no existe, completa sus datos públicos: nombre, cargo, partido y territorio.' },
    { titulo: 'Cuentas y términos', texto: 'Sus cuentas oficiales y las palabras con que se le busca: nombre, apodos, hashtags y errores de escritura frecuentes. Esto decide qué menciones llegan.' },
  ],
  eventos: [
    { titulo: 'Eventos', texto: 'Debates, mítines, entrevistas o crisis. Cada evento mide la conversación antes, durante y después.' },
    { titulo: 'La lista', texto: 'Próximos, en curso y terminados, con sus menciones y resultado. Haz clic en uno para ver su ficha.', en: '.ev-table-wrap' },
    { titulo: 'Filtrar y buscar', texto: 'Filtra por estado o busca por nombre.', en: '.ev-subbar, .ev-search' },
    { titulo: 'Crear evento', texto: 'Registra un evento con fecha, participantes y mensajes clave para medir si funcionó.', en: '.ev-bar-right .wana-primary-btn', para: 'equipo' },
  ],
  evento: [
    { titulo: 'Ficha del evento', texto: 'Qué pasó en la conversación alrededor de este evento.' },
    { titulo: 'Cifras', texto: 'Menciones, alcance, sentimiento y comparación con los días normales.', en: '[aria-label="Cifras del evento"]' },
    { titulo: 'Pestañas', texto: 'Ficha tiene los datos y el plan; Participantes, quién estuvo; Conversación, lo que se dijo; Resultados, si se lograron los objetivos.', en: '.evd-subbar' },
    { titulo: 'Descargar reporte', texto: 'Baja el informe del evento en PDF.', en: '.evd-bar-right' },
  ],
  'crear-evento': [
    { titulo: 'Crear evento', texto: 'Llena lo básico y guarda. Lo demás es opcional y se puede completar después.' },
    { titulo: 'Vista previa', texto: 'Así aparecerá el evento en la lista antes de guardarlo.' },
  ],
  menciones: [
    { titulo: 'Menciones', texto: 'Cada publicación o nota que habla de las figuras de la campaña, en redes y medios.' },
    { titulo: 'Pulso', texto: 'Total de menciones de tu figura y qué parte del impacto es favorable o desfavorable.', en: '.m-pulse' },
    { titulo: 'Vistas', texto: 'Todas, Pendientes de revisar, Revisadas y Descartadas.', en: '.m-subbar' },
    { titulo: 'Orden y filtros', texto: '"Mayor impacto" pone primero lo que más gente vio. Filtra por figura, red, sentimiento, tema o evento.', en: '.m-bar-right' },
    { titulo: 'Lista', texto: 'Toca una mención para leerla completa.', en: '[aria-label="Lista de menciones"]' },
    { titulo: 'Detalle', texto: 'La mención completa con su enlace original, alcance y clasificación.', en: '[aria-label="Detalle de la mención"]' },
    { titulo: 'Corregir y agregar', texto: 'Si la IA clasificó mal el sentimiento o el tema, corrígelo en el detalle. Con "Agregar URL" sumas a mano una nota que no llegó sola.', en: '.m-bar-right .wana-primary-btn', para: 'equipo' },
  ],
  temas: [
    { titulo: 'Temas y narrativas', texto: 'Un tema es de qué se habla (seguridad, economía). Una narrativa es la historia que se repite (por ejemplo, "X no sabe gobernar").' },
    { titulo: 'Cifras', texto: 'Cuántos temas y narrativas están activos y cuánta conversación cubren.', en: '[aria-label="Cifras de temas y narrativas"]' },
    { titulo: 'Narrativas emergentes', texto: 'Historias nuevas que crecen rápido. Sirven para reaccionar antes de que lleguen a su pico.', en: '[aria-label="Narrativas emergentes"]' },
    { titulo: 'Temas de agenda', texto: 'Cuánto se habló de cada tema, si sube o baja y a quién favorece. Toca un tema para filtrar lo demás.', en: '[aria-label="Temas de agenda"]' },
    { titulo: 'Evolución', texto: 'El volumen diario de cada tema. Los picos suelen coincidir con eventos.', en: '[aria-label="Evolución de los temas"]' },
    { titulo: 'Quién lidera cada tema', texto: 'Qué parte de la conversación de cada tema nombra a cada figura. Mide conversación, no intención de voto.', en: '[aria-label="Quién lidera cada tema"]' },
    { titulo: 'Narrativas', texto: 'Todas las historias activas con su figura, dirección y velocidad. Toca una para ver quién la impulsa.', en: '[aria-label="Tabla de narrativas"]' },
  ],
  alertas: [
    { titulo: 'Alertas', texto: 'Wana revisa la conversación varias veces al día y abre una alerta cuando algo cambia de golpe: un pico de menciones, una caída de sentimiento o una narrativa que crece.' },
    { titulo: 'Bandeja y reglas', texto: 'La bandeja tiene las alertas; las reglas definen qué vigilar y con qué umbral.', en: '.al-bar, [aria-label="Secciones de alertas"]' },
    { titulo: 'Lista de alertas', texto: 'Ordenadas por severidad. Toca una para ver por qué se disparó.', en: '[aria-label="Lista de alertas"]' },
    { titulo: 'Detalle', texto: 'Qué regla se disparó, con qué datos, las menciones que más pesaron y el siguiente paso sugerido.', en: '[aria-label="Detalle de la alerta"]' },
    { titulo: 'Atenderla', texto: 'Asígnala, resuélvela, pospónla o descártala. Si la situación se normaliza, la alerta se cierra sola.', para: 'equipo' },
  ],
  reportes: [
    { titulo: 'Reportes', texto: 'Los informes de la campaña. La IA redacta cada borrador y una persona del equipo lo revisa antes de que salga.' },
    { titulo: 'Tus reportes', texto: 'Aquí ves los reportes que el equipo ya aprobó para ti. Ábrelos o descárgalos en PDF.', para: 'cliente' },
    { titulo: 'Pestañas', texto: 'Programados son los que se generan solos; Historial, todo lo que ya se generó; Plantillas, moldes para empezar rápido.', en: '[aria-label="Secciones de reportes"]' },
    { titulo: 'Crear reporte', texto: 'Abre el editor. Al guardar con el botón verde, la IA escribe el borrador de inmediato; "Solo crear" lo deja vacío para escribirlo tú.', en: '.rep-bar-right', para: 'equipo' },
    { titulo: 'Por aprobar', texto: 'Borradores que esperan tu revisión. Corrige lo que haga falta y apruébalo: solo lo aprobado lo ve el cliente.', en: '[aria-label="Borradores por aprobar"]', para: 'equipo' },
    { titulo: 'Programados', texto: 'Reportes que se generan solos con su horario y destinatarios.', en: '[aria-label="Reportes programados"]', para: 'equipo' },
    { titulo: 'Descargar ahora', texto: 'Baja un PDF del periodo actual sin crear un reporte.', en: '.rep-bar-right' },
  ],
  configuracion: [
    { titulo: 'Configuración', texto: 'Quién entra, qué se busca y los datos de la organización.' },
    { titulo: 'Secciones', texto: 'Equipo y accesos: invitar personas y darles rol por campaña. Términos y cuentas: qué palabras y perfiles se rastrean. Organización: nombre y estado de la recolección.', en: '.cfg-bar' },
    { titulo: 'Contenido', texto: 'El detalle de la sección elegida.', en: '.cfg-body' },
  ],
  'nueva-campana': [
    { titulo: 'Nueva campaña', texto: 'Un asistente de seis pasos. Nada se crea hasta el final y puedes volver a cualquier paso ya completado.' },
    { titulo: 'Pasos', texto: 'Contienda, calendario, figuras, términos, equipo y revisión.', en: '[aria-label="Pasos del asistente"]' },
  ],
};

export { ULTIMO };
