-- Quita de la base real los datos de ejemplo del 16 de noviembre que siguen a la vista en la
-- campaña viva 'presidenciales' y en la organización. Una sola vez, en producción.
-- Inventario de origen: rig/auditar-semilla.py (14 dic 2026).
--
-- Antes de tocar nada copia cada fila afectada al esquema respaldo_20261214, así que se puede
-- deshacer. Todo corre en una transacción: si algo falla, no cambia nada.
--
-- Lo que NO toca: menciones, mencion_figuras, series_diarias y temas.menciones (son reales),
-- figuras (nombres, cargos y partidos son públicos y reales), campana_figuras (configuración),
-- reporte_plantillas (formatos sin cifras) y las campañas demo zulia y chacao.
--
-- Uso: npx supabase@latest db query --remote --file supabase/datos/2026-12-14-quitar-semilla.sql

begin;

create schema if not exists respaldo_20261214;

create table respaldo_20261214.campanas as select * from public.campanas where id = 'presidenciales';
create table respaldo_20261214.campana_fases as select * from public.campana_fases where campana_id = 'presidenciales';
create table respaldo_20261214.figura_metricas as select * from public.figura_metricas where campana_id = 'presidenciales';
create table respaldo_20261214.temas as select * from public.temas where campana_id = 'presidenciales';
create table respaldo_20261214.tema_figuras as select * from public.tema_figuras where campana_id = 'presidenciales';
create table respaldo_20261214.narrativas as select * from public.narrativas where campana_id = 'presidenciales';
create table respaldo_20261214.menciones_narrativa as
  select id, narrativa_id from public.menciones where campana_id = 'presidenciales' and narrativa_id is not null;
create table respaldo_20261214.reglas_alerta as select * from public.reglas_alerta where campana_id = 'presidenciales';
create table respaldo_20261214.reportes as select * from public.reportes where campana_id = 'presidenciales';
create table respaldo_20261214.personas as select * from public.personas;
create table respaldo_20261214.miembros_campana as select * from public.miembros_campana;
create table respaldo_20261214.borradores as select * from public.borradores;
create table respaldo_20261214.organizaciones as select * from public.organizaciones;

-- 1. Cifras inventadas en métricas de figura. La ingesta no mide interacción ni seguidores de
--    la figura: quedan vacías ("Sin datos"). El reparto por canal y la cobertura en medios
--    (detalle) se rellenan con datos reales en la siguiente corrida (ingest/detalles.py).
update public.figura_metricas
   set interaccion = null, seguidores = null, detalle = '{}'::jsonb
 where campana_id = 'presidenciales';

-- 2. Reparto por canal inventado en temas (todas mostraban X 38 %, Facebook 22 %…). Se
--    recalcula con datos reales en la siguiente corrida.
update public.temas set detalle = '{}'::jsonb where campana_id = 'presidenciales';

-- 3. Comparaciones "hace 7 días" y "publicaciones propias" por tema: nunca se midieron.
update public.tema_figuras
   set porcentaje_propias = null, porcentaje_propias_hace_7d = null, porcentaje_hace_7d = null
 where campana_id = 'presidenciales';

-- 4. Calendario electoral inventado (jornada 6 jun 2027, veda, fases) y textos de ejemplo.
--    Sin fecha objetivo hasta que el cliente fije una.
update public.campanas
   set inicio_campana = null, fin_campana = null, veda_inicio = null, veda_fin = null,
       jornada = null, fase = 'Precampaña', fecha_corte = null,
       extra = coalesce(extra, '{}'::jsonb) - 'nota_temas' - 'marca_cliente' - 'listas_destinatarios'
 where id = 'presidenciales';
delete from public.campana_fases where campana_id = 'presidenciales';

-- 5. Narrativas: 49 filas con duplicados y conteos que no cuadran con sus menciones. Son datos
--    derivados (sin textos del equipo), así que se borran y la siguiente corrida las reconstruye
--    sin duplicados y contadas desde sus menciones (ingest/narrativas.py).
update public.menciones set narrativa_id = null where campana_id = 'presidenciales' and narrativa_id is not null;
delete from public.narrativas where campana_id = 'presidenciales';

-- 6. Reglas de alerta: contadores y fechas de disparo de la demo (2027). Las reglas que el motor
--    no sabe evaluar (narrativa, rival en tema propio, nota de medio, coordinación) se apagan:
--    hoy nunca se disparan y mostraban disparos inventados.
update public.reglas_alerta
   set disparos_30d = 0, ultimo_disparo = null
 where campana_id = 'presidenciales' and (ultimo_disparo is null or ultimo_disparo > now());
update public.reglas_alerta
   set activa = false
 where campana_id = 'presidenciales'
   and coalesce(condicion->>'metrica', '') !~* '(riesgo|desfavorable|neto|sentimiento|mencion|volumen|impacto)'
   and coalesce(tipo, '') !~* '(riesgo|desfavorable|sentimiento|neto|volumen|mencion|impacto)';
update public.reglas_alerta set destinatarios = '[]'::jsonb where campana_id = 'presidenciales';

-- 7. Reportes de la demo: sus destinatarios son listas y personas de ejemplo. Quedan en pausa y
--    sin destinatarios hasta definir los reales (nunca se envió ninguno).
update public.reportes
   set estado = 'Pausado', destinatarios = '[]'::jsonb, ultimo_envio = null, proximo_envio = null
 where campana_id = 'presidenciales';

-- 8. Personas de ejemplo (Lucía G., Tomás Arráiz… y las de @brujula.example): ninguna tiene
--    cuenta. Se queda solo quien tiene cuenta real. Sus membresías se van en cascada.
delete from public.borradores where id = 'borrador-maracaibo';
delete from public.personas p
 where p.email is null
    or p.email ilike '%@brujula.example'
    or not exists (select 1 from auth.users u where lower(u.email) = lower(p.email));

-- 9. Nombre de la organización de ejemplo. Cambia 'Wana' por el nombre real antes de correrlo.
update public.organizaciones set nombre = 'Wana', iniciales = 'WA' where id = 'brujula';

commit;

-- Deshacer (solo si hace falta), por tabla, por ejemplo:
--   update public.figura_metricas f set interaccion = r.interaccion, seguidores = r.seguidores, detalle = r.detalle
--     from respaldo_20261214.figura_metricas r where f.id = r.id;
