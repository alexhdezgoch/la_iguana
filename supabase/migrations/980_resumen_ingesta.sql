-- A sparse pending queue must not scan every historical mention. Include estado
-- in the key so prepared queries can use the index even with a generic plan.
create index if not exists menciones_campana_estado_id
  on public.menciones (campana_id, estado, id);

-- One snapshot for totals and detail. Return a scalar so the REST row limit
-- cannot truncate a large campaign. No article text or raw post data leaves SQL.
create or replace function public.resumen_ingesta(p_campana text, p_desde timestamptz)
returns json language sql stable security invoker set search_path = pg_catalog, public as $$
with base as materialized (
  select m.id, m.figura_id, m.tema_id, m.evento_id,
         m.publicada_en >= p_desde as reciente,
         (m.publicada_en at time zone 'America/Caracas')::date as fecha,
         (m.publicada_en at time zone 'UTC')::date as fecha_utc,
         coalesce(m.sentimiento_manual, m.sentimiento, 'Neutral') as sent,
         coalesce(nullif(m.canal,''),'Otro') as canal,
         m.canal in ('Medio digital','Radio','Televisión') or
           lower(coalesce(m.fuente_tipo,'')) ~ 'medio|prensa|radio|televisi|diario|portal' as medio,
         coalesce(nullif(m.fuente,''),nullif(m.canal,''),'Otro') as fuente,
         m.importancia = 'alto' as alta,
         coalesce(m.alcance,0) as alcance,
         greatest(1,coalesce(m.impacto,public.impacto_mencion(
           m.canal,m.vistas,m.seguidores_autor,m.me_gusta,m.comentarios,
           m.compartidos,m.alcance,m.interacciones))) as impacto
  from public.menciones m
  where m.campana_id = p_campana and m.estado = 'Procesada'
    and (m.publicada_en >= p_desde or m.evento_id is not null)
), atribuciones as materialized (
  -- Each link replaces the primary figure. A mention without links falls back
  -- to its primary figure. Campaign totals below count each mention only once.
  select b.*, coalesce(f.figura_id,b.figura_id) as fid,
         coalesce(f.sentimiento_manual,f.sentimiento,b.sent) as tono
  from base b left join public.mencion_figuras f
    on f.campana_id = p_campana and f.mencion_id = b.id
  where coalesce(f.figura_id,b.figura_id) is not null
), menciones as (
  select fecha,tema_id,evento_id,canal,medio,sent,
         count(*) as n,sum(alcance) as alcance,sum(impacto) as imp
  from base where reciente group by fecha,tema_id,evento_id,canal,medio,sent
), figuras as (
  select fecha,tema_id,fid,canal,medio,tono as sent,
         count(*) as n,sum(alcance) as alcance,sum(impacto) as imp,
         coalesce(sum(impacto) filter (where alta),0) as imp_alto
  from atribuciones where reciente group by fecha,tema_id,fid,canal,medio,tono
), medios as (
  select fid,fuente,count(*) as n
  from atribuciones where reciente and medio group by fid,fuente
), eventos as (
  -- Event totals retain history outside the rolling window. Event dates were
  -- compared to midnight UTC by the Python pipeline, unlike Caracas daily series.
  select b.evento_id,b.sent,count(*) as n,sum(b.alcance) as alcance,sum(b.impacto) as imp,
         count(*) filter (where b.fecha_utc < e.fecha_inicio) as antes,
         count(*) filter (where b.fecha_utc between e.fecha_inicio and coalesce(e.fecha_fin,e.fecha_inicio)) as durante,
         count(*) filter (where b.fecha_utc > coalesce(e.fecha_fin,e.fecha_inicio)) as despues
  from base b join public.eventos e on e.id = b.evento_id and e.campana_id = p_campana
  group by b.evento_id,b.sent
), participantes as (
  select evento_id,fid,tono as sent,count(*) as n,sum(impacto) as imp
  from atribuciones where evento_id is not null group by evento_id,fid,tono
)
select json_build_object(
  'menciones',coalesce((select json_agg(m) from menciones m),'[]'),
  'figuras',coalesce((select json_agg(f) from figuras f),'[]'),
  'medios',coalesce((select json_agg(d) from medios d),'[]'),
  'eventos',coalesce((select json_agg(e) from eventos e),'[]'),
  'participantes',coalesce((select json_agg(p) from participantes p),'[]')
);
$$;
revoke all on function public.resumen_ingesta(text,timestamptz) from public, anon, authenticated;
grant execute on function public.resumen_ingesta(text,timestamptz) to service_role;
