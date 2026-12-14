set client_min_messages = warning;
-- ====================================================================
-- Impact weighting (Alex, Dec 14 2026)
--
-- Each mention keeps the post's numbers (author followers, likes, comments,
-- shares, views) and an impact score built from them. Sentiment, share of
-- voice, risk and alerts are weighted by impact: one post seen by 2 M people
-- outweighs 500 posts nobody saw.
--
-- Privacy: a poster is named only when they are a tracked figure, a media
-- outlet or a public figure worth tracking (verified, or 50,000+ followers).
-- Everyone else is "Cuenta personal" plus the numbers.
--
-- Also: a campaign's target date is any milestone, not only an election
-- (label in campanas.extra->>'hito'; the date stays in campanas.jornada).
--
-- Runs after 920_*. Safe to re-run.
-- ====================================================================

-- ---------- columns ----------
alter table public.menciones
  add column if not exists seguidores_autor bigint,   -- followers/subscribers of the poster, also for "Cuenta personal"
  add column if not exists me_gusta bigint,
  add column if not exists comentarios bigint,
  add column if not exists compartidos bigint,        -- shares, retweets + quotes
  add column if not exists vistas bigint,
  add column if not exists impacto bigint;            -- see public.impacto_mencion()
create index if not exists menciones_campana_impacto on public.menciones (campana_id, impacto desc nulls last);

alter table public.figura_metricas
  add column if not exists impacto bigint,             -- sum of the impact of the figure's mentions
  add column if not exists neto_menciones integer;     -- net sentiment by count; favorable/neutral/desfavorable/neto are by impact

alter table public.series_diarias
  add column if not exists impacto bigint,
  add column if not exists impacto_favorable bigint,
  add column if not exists impacto_desfavorable bigint;

alter table public.eventos
  add column if not exists impacto bigint;

-- ---------- impact score ----------
-- Keep in sync with compute_impacto() in ingest/text_utils.py.
--   exposure    = views; else 10 % of the poster's followers; else the stored reach.
--   interaction = likes + 2 x comments + 3 x shares (else total interactions).
--   impact      = exposure + 10 x interaction, at least 1.
--   No data at all: 5,000 for media (no traffic per article), 100 for social.
create or replace function public.impacto_mencion(
  p_canal text, p_vistas bigint, p_seguidores bigint, p_me_gusta bigint, p_comentarios bigint,
  p_compartidos bigint, p_alcance bigint, p_interacciones bigint
) returns bigint
language sql immutable set search_path = public as $$
  -- greatest() skips NULLs, so negatives are clamped with case to keep "unknown" as NULL.
  with v as (
    select
      case when p_vistas < 0 then 0 else p_vistas end as vistas,
      case when p_seguidores < 0 then 0 else p_seguidores end as seguidores,
      case when p_me_gusta < 0 then 0 else p_me_gusta end as me_gusta,
      case when p_comentarios < 0 then 0 else p_comentarios end as comentarios,
      case when p_compartidos < 0 then 0 else p_compartidos end as compartidos,
      case when p_alcance < 0 then 0 else p_alcance end as alcance,
      case when p_interacciones < 0 then 0 else p_interacciones end as interacciones
  ), x as (
    select
      coalesce(vistas, round(seguidores * 0.10)::bigint, alcance) as exposicion,
      case when me_gusta is not null or comentarios is not null or compartidos is not null
        then coalesce(me_gusta, 0) + 2 * coalesce(comentarios, 0) + 3 * coalesce(compartidos, 0)
        else interacciones end as interaccion
    from v
  )
  select case
    when exposicion is null and interaccion is null
      then case when p_canal in ('Medio digital', 'Radio', 'Televisión') then 5000 else 100 end
    else greatest(1, coalesce(exposicion, 0) + 10 * coalesce(interaccion, 0))
  end
  from x;
$$;

-- ---------- backfill from what the collectors already kept in extra ----------
create or replace function pg_temp.n(j jsonb, k text) returns bigint language sql immutable as $$
  select case when jsonb_typeof(j->k) = 'number' then greatest((j->>k)::numeric, 0)::bigint end
$$;

update public.menciones m set
  seguidores_autor = coalesce(m.seguidores_autor, pg_temp.n(m.extra, 'followers'), pg_temp.n(m.extra, 'page_followers'), pg_temp.n(m.extra, 'subscribers')),
  me_gusta         = coalesce(m.me_gusta, pg_temp.n(m.extra, 'likes')),
  comentarios      = coalesce(m.comentarios, pg_temp.n(m.extra, 'comments'), pg_temp.n(m.extra, 'replies')),
  compartidos      = coalesce(m.compartidos, pg_temp.n(m.extra, 'shares'),
                       case when pg_temp.n(m.extra, 'retweets') is not null or pg_temp.n(m.extra, 'quotes') is not null
                         then coalesce(pg_temp.n(m.extra, 'retweets'), 0) + coalesce(pg_temp.n(m.extra, 'quotes'), 0) end),
  vistas           = coalesce(m.vistas, pg_temp.n(m.extra, 'views'))
where m.extra <> '{}'::jsonb;

-- Recomputed every run of this file so a re-run fixes earlier values.
update public.menciones set impacto = public.impacto_mencion(canal, vistas, seguidores_autor, me_gusta, comentarios, compartidos, alcance, interacciones);

-- ---------- privacy backfill ----------
update public.menciones set fuente = 'Cuenta personal' where fuente = 'Cuenta pública';

-- Accounts that were named under the old, lower bars (5k-10k followers, or X's paid
-- blue check) and are below the new one: anonymize unless a tracked figure uses them.
update public.menciones m set fuente = 'Cuenta personal'
where m.canal in ('X', 'Facebook', 'TikTok', 'Instagram', 'YouTube')
  and m.fuente is not null and m.fuente <> 'Cuenta personal'
  and m.seguidores_autor is not null and m.seguidores_autor < 50000
  and coalesce((m.extra->>'is_tracked')::boolean, false) = false
  and coalesce((m.extra->>'is_official')::boolean, false) = false
  and not exists (
    select 1
    from public.campana_figuras cf
    join public.figuras f on f.id = cf.figura_id
    cross join lateral jsonb_array_elements(case when jsonb_typeof(f.cuentas) = 'array' then f.cuentas else '[]'::jsonb end) c
    where cf.campana_id = m.campana_id
      and lower(ltrim(trim(c->>'usuario'), '@')) = lower(m.fuente)
  );

-- Links that carry a personal account's handle: X and TikTok have handle-free forms.
update public.menciones m set url = 'https://x.com/i/web/status/' || substring(m.url from '/status/([0-9]+)')
where m.canal = 'X' and m.fuente = 'Cuenta personal'
  and m.url ~ '^https://x\.com/[^/]+/status/[0-9]+' and m.url !~ '^https://x\.com/i/web/status/'
  and not exists (select 1 from public.menciones d where d.campana_id = m.campana_id
                  and d.url = 'https://x.com/i/web/status/' || substring(m.url from '/status/([0-9]+)'));

update public.menciones m set url = 'https://www.tiktok.com/@/video/' || substring(m.url from '/video/([0-9]+)')
where m.canal = 'TikTok' and m.fuente = 'Cuenta personal'
  and m.url ~ '^https://www\.tiktok\.com/@[^/]+/video/[0-9]+'
  and not exists (select 1 from public.menciones d where d.campana_id = m.campana_id
                  and d.url = 'https://www.tiktok.com/@/video/' || substring(m.url from '/video/([0-9]+)'));

-- ---------- refresh of posts seen again (ingest, service role only) ----------
-- p: [{campana_id, url, seguidores_autor, me_gusta, comentarios, compartidos, vistas, alcance, interacciones}]
-- Numbers only go up (a post keeps its best reading). Importance only goes up too,
-- and a post that crosses into "alto" asks for review if nobody reviewed it yet.
create or replace function public.refrescar_metricas_menciones(p jsonb) returns integer
language plpgsql set search_path = public as $$
declare
  v_ids text[];
begin
  with r as (
    select x.campana_id, x.url, x.seguidores_autor, x.me_gusta, x.comentarios, x.compartidos, x.vistas, x.alcance, x.interacciones
    from jsonb_to_recordset(coalesce(p, '[]'::jsonb)) as x(
      campana_id text, url text, seguidores_autor bigint, me_gusta bigint, comentarios bigint,
      compartidos bigint, vistas bigint, alcance bigint, interacciones bigint)
    where x.url is not null
  ), u as (
    update public.menciones m set
      seguidores_autor = greatest(m.seguidores_autor, r.seguidores_autor),
      me_gusta         = greatest(m.me_gusta, r.me_gusta),
      comentarios      = greatest(m.comentarios, r.comentarios),
      compartidos      = greatest(m.compartidos, r.compartidos),
      vistas           = greatest(m.vistas, r.vistas),
      alcance          = greatest(m.alcance, r.alcance),
      interacciones    = greatest(m.interacciones, r.interacciones)
    from r
    where m.campana_id = r.campana_id and m.url = r.url
    returning m.id
  )
  select coalesce(array_agg(id), '{}') into v_ids from u;

  update public.menciones m set
    impacto = public.impacto_mencion(m.canal, m.vistas, m.seguidores_autor, m.me_gusta, m.comentarios, m.compartidos, m.alcance, m.interacciones)
  where m.id = any(v_ids);

  update public.menciones m set
    importancia = case when m.impacto >= 50000 then 'alto' else 'medio' end,
    requiere_revision = m.requiere_revision or (m.impacto >= 50000 and not m.revisada)
  where m.id = any(v_ids)
    and m.impacto >= 5000
    and m.importancia is distinct from 'alto'
    and (m.importancia is distinct from 'medio' or m.impacto >= 50000);

  return coalesce(array_length(v_ids, 1), 0);
end;
$$;
revoke all on function public.refrescar_metricas_menciones(jsonb) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.refrescar_metricas_menciones(jsonb) to service_role;
  end if;
end $$;
grant execute on function public.impacto_mencion(text, bigint, bigint, bigint, bigint, bigint, bigint, bigint) to authenticated;

-- ---------- views: append the new columns (create or replace only allows adding at the end) ----------
create or replace view public.v_figuras_campana with (security_invoker = true) as
select
  cf.id, cf.campana_id, cf.figura_id, cf.relacion, cf.orden, cf.responsable_id, cf.extra as extra_campana,
  f.org_id, f.nombre, f.nombre_corto, f.iniciales, f.cargo, f.partido, f.coalicion, f.territorio, f.tipo, f.cuentas, f.trayectoria, f.extra,
  m.periodo, coalesce(m.menciones, 0) as menciones, m.participacion, m.favorable, m.neutral, m.desfavorable, m.neto,
  m.alcance, m.seguidores, m.interaccion, m.notas_medios, m.riesgo, m.riesgo_nivel, coalesce(m.detalle, '{}'::jsonb) as detalle,
  m.impacto, m.neto_menciones
from public.campana_figuras cf
join public.figuras f on f.id = cf.figura_id
left join public.figura_metricas m on m.campana_id = cf.campana_id and m.figura_id = cf.figura_id and m.periodo = '30d';

create or replace view public.v_campanas_resumen with (security_invoker = true) as
select
  c.id, c.id as campana_id, c.org_id, c.nombre, c.nombre_corto, c.contienda, c.titulo_largo, c.iniciales, c.ambito, c.fase, c.vista, c.es_demo, c.orden,
  c.inicio_campana, c.fin_campana, c.veda_inicio, c.veda_fin, c.jornada, c.fecha_corte, c.zona_horaria, c.figura_propia_id,
  fp.nombre as figura_propia,
  m.menciones, m.participacion, m.neto, m.riesgo, m.riesgo_nivel,
  (select count(*)::int from public.campana_figuras cf where cf.campana_id = c.id) as figuras,
  (select count(*)::int from public.alertas a where a.campana_id = c.id and a.estado in ('Nueva','En revisión','Pospuesta')) as alertas_abiertas,
  (select count(*)::int from public.alertas a where a.campana_id = c.id and a.estado in ('Nueva','En revisión','Pospuesta') and a.severidad = 'Alta') as alertas_altas,
  (select count(*)::int from public.menciones x where x.campana_id = c.id and x.requiere_revision and not x.revisada and x.estado <> 'Descartada') as menciones_por_revisar,
  m.impacto, nullif(trim(c.extra->>'hito'), '') as hito
from public.campanas c
left join public.figuras fp on fp.id = c.figura_propia_id
left join public.figura_metricas m on m.campana_id = c.id and m.figura_id = c.figura_propia_id and m.periodo = '30d';
