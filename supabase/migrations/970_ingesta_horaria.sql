set client_min_messages = warning;
-- ====================================================================
-- Ingesta cada hora + "Actualizar ahora" (Dec 17 2026)
--
-- 1. Reloj: pg_cron pasa de cada 6 h a cada hora (:17).
--    - Cada hora: noticias y X. Su costo va por llamada y la marca de agua
--      (última mención de cada canal) evita pagar dos veces lo mismo.
--    - 00:17, 06:17, 12:17 y 18:17 UTC: todas las plataformas, como hasta hoy.
--      Instagram, TikTok, YouTube y Facebook cobran por consulta sin importar
--      la ventana (YouTube filtra por día), así que cada hora multiplicaría su
--      gasto por 6 sin traer más datos.
-- 2. Actualizar ahora: quien ve una campaña puede pedir una ingesta completa
--    de esa campaña, hasta 2 por día (día de la zona horaria de la campaña).
--    El equipo de Wana no consume cupo.
--
-- Necesita 950 (pg_cron, pg_net y el secreto github_dispatch_token en Vault).
-- Seguro de volver a correr.
-- ====================================================================

-- ---------- quién disparó cada ejecución ----------
alter table public.pipeline_runs drop constraint if exists pipeline_runs_trigger_check;
alter table public.pipeline_runs add constraint pipeline_runs_trigger_check
  check (trigger in ('cli', 'schedule', 'manual', 'api', 'demanda'));

-- ---------- pedidos de "Actualizar ahora" ----------
create table if not exists public.actualizaciones_demanda (
  id text primary key default public.nuevo_id(),
  campana_id text not null references public.campanas(id) on delete cascade,
  user_id uuid not null,
  -- false: la pidió el equipo de Wana y no cuenta para el cupo diario.
  cuenta boolean not null default true,
  pedida_en timestamptz not null default now(),
  -- id de la llamada de pg_net a GitHub (net._http_response)
  solicitud bigint
);
create index if not exists idx_actualizaciones_demanda_campana
  on public.actualizaciones_demanda (campana_id, pedida_en desc);
-- Sin políticas: nadie la lee ni escribe directo; solo las funciones de abajo.
alter table public.actualizaciones_demanda enable row level security;
revoke all on public.actualizaciones_demanda from anon, authenticated;

-- ---------- disparo a GitHub Actions ----------
-- Reemplaza la versión sin argumentos de 950 (si quedaran las dos, "disparar_ingesta()" sería ambiguo).
drop function if exists public.disparar_ingesta();
create or replace function public.disparar_ingesta(
  p_campana text default 'all',
  p_plataformas text default null,  -- null: las del flujo (todas)
  p_trigger text default 'schedule'
)
returns bigint
language plpgsql
security definer
set search_path = public, extensions, vault
as $$
declare
  v_token text;
  v_inputs jsonb;
begin
  if to_regclass('vault.decrypted_secrets') is null then
    raise warning 'disparar_ingesta: Vault no está disponible';
    return null;
  end if;
  execute $q$select decrypted_secret from vault.decrypted_secrets where name = 'github_dispatch_token' limit 1$q$
    into v_token;
  if v_token is null then
    raise warning 'disparar_ingesta: falta el secreto github_dispatch_token en Vault';
    return null;
  end if;

  v_inputs := jsonb_build_object('trigger', p_trigger, 'campaign', coalesce(p_campana, 'all'));
  if p_plataformas is not null then
    v_inputs := v_inputs || jsonb_build_object('platforms', p_plataformas);
  end if;

  return net.http_post(
    url := 'https://api.github.com/repos/alexhdezgoch/la_iguana/actions/workflows/ingest.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || v_token,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'wana-pg-cron'
    ),
    body := jsonb_build_object('ref', 'main', 'inputs', v_inputs)
  );
end;
$$;
revoke all on function public.disparar_ingesta(text, text, text) from public, anon, authenticated;

-- Lo que corre cada hora: completa cada 6 h, noticias y X el resto.
create or replace function public.ingesta_programada()
returns bigint
language plpgsql
security definer
set search_path = public
as $$
begin
  if extract(hour from now() at time zone 'utc')::int % 6 = 0 then
    return public.disparar_ingesta('all', null, 'schedule');
  end if;
  return public.disparar_ingesta('all', 'news,x', 'schedule');
end;
$$;
revoke all on function public.ingesta_programada() from public, anon, authenticated;

-- ---------- Actualizar ahora ----------
create or replace function public.limite_actualizaciones() returns integer
language sql immutable as $$ select 2 $$;

-- Estado del botón para quien ve la campaña. Solo horas y cupo: nada de costos.
create or replace function public.actualizacion_estado(p_campana text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_campana public.campanas%rowtype;
  v_ilimitado boolean;
  v_usadas integer;
  v_ultima_pedida timestamptz;
  v_ultima_ejecucion timestamptz;
  v_en_curso boolean;
begin
  if public.mi_rol(p_campana) is null then
    return null;
  end if;
  select * into v_campana from public.campanas where id = p_campana;

  v_ilimitado := public.es_admin_plataforma()
    or exists (select 1 from public.organizaciones o where o.id = v_campana.org_id and o.es_plataforma);

  select count(*) filter (
           where a.cuenta
             and (a.pedida_en at time zone v_campana.zona_horaria)::date = (now() at time zone v_campana.zona_horaria)::date
         ),
         max(a.pedida_en)
    into v_usadas, v_ultima_pedida
    from public.actualizaciones_demanda a
   where a.campana_id = p_campana;

  select max(r.finished_at) into v_ultima_ejecucion
    from public.pipeline_runs r
   where r.campana_id = p_campana and r.estado in ('completed', 'partial');

  -- En curso: hay una ejecución abierta para la campaña, o un pedido de hace menos de 30 min que aún no termina.
  v_en_curso := exists (
      select 1 from public.pipeline_runs r
       where r.campana_id = p_campana and r.estado = 'running' and r.started_at > now() - interval '1 hour'
    )
    or (v_ultima_pedida is not null and v_ultima_pedida > now() - interval '30 minutes'
        and (v_ultima_ejecucion is null or v_ultima_ejecucion < v_ultima_pedida));

  return jsonb_build_object(
    'limite', public.limite_actualizaciones(),
    'usadas', v_usadas,
    'restantes', case when v_ilimitado then null else greatest(0, public.limite_actualizaciones() - v_usadas) end,
    'ilimitado', v_ilimitado,
    'en_curso', v_en_curso,
    'es_demo', v_campana.es_demo,
    'ultima_pedida', v_ultima_pedida,
    'ultima_ejecucion', v_ultima_ejecucion
  );
end;
$$;
revoke all on function public.actualizacion_estado(text) from public, anon;
grant execute on function public.actualizacion_estado(text) to authenticated;

-- Pide una ingesta completa de la campaña ya. Devuelve el estado nuevo y, si no se pudo, "motivo".
create or replace function public.actualizar_ahora(p_campana text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_estado jsonb;
  v_solicitud bigint;
begin
  -- Un pedido a la vez por campaña, aunque lleguen dos clics juntos.
  perform pg_advisory_xact_lock(hashtext('actualizar_ahora:' || coalesce(p_campana, '')));

  v_estado := public.actualizacion_estado(p_campana);
  if v_estado is null then
    raise exception 'No tienes acceso a esta campaña' using errcode = '42501';
  end if;
  if (v_estado->>'es_demo')::boolean then
    return v_estado || jsonb_build_object('ok', false, 'motivo', 'demo');
  end if;
  if (v_estado->>'en_curso')::boolean then
    return v_estado || jsonb_build_object('ok', false, 'motivo', 'en_curso');
  end if;
  if not (v_estado->>'ilimitado')::boolean and (v_estado->>'restantes')::int <= 0 then
    return v_estado || jsonb_build_object('ok', false, 'motivo', 'sin_cupo');
  end if;

  v_solicitud := public.disparar_ingesta(p_campana, null, 'demanda');
  if v_solicitud is null then
    return v_estado || jsonb_build_object('ok', false, 'motivo', 'no_disponible');
  end if;

  insert into public.actualizaciones_demanda (campana_id, user_id, cuenta, solicitud)
  values (p_campana, auth.uid(), not (v_estado->>'ilimitado')::boolean, v_solicitud);

  return public.actualizacion_estado(p_campana) || jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.actualizar_ahora(text) from public, anon;
grant execute on function public.actualizar_ahora(text) to authenticated;

-- ---------- reloj ----------
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'wana-ingesta';
    perform cron.schedule('wana-ingesta', '17 * * * *', 'select public.ingesta_programada()');
  end if;
end;
$$;

-- Check: select jobname, schedule, command from cron.job;
--        select * from cron.job_run_details order by start_time desc limit 5;
--        select status_code, content from net._http_response order by created desc limit 5;  -- 204 = dispatched
