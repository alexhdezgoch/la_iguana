set client_min_messages = warning;
-- ====================================================================
-- Actualizar ahora: pedidos rechazados por GitHub (Dec 17 2026)
--
-- pg_net manda el pedido a GitHub después del commit, así que actualizar_ahora
-- no sabe al momento si GitHub lo aceptó. Antes, un pedido rechazado dejaba el
-- botón en "Actualizando…" 30 min y gastaba cupo. Ahora actualizacion_estado
-- lee la respuesta en net._http_response, marca el pedido como fallido, no lo
-- cuenta y lo dice. "En curso" ya no lo apaga una pasada de cada hora.
--
-- Después de 970. Seguro de volver a correr.
-- ====================================================================

alter table public.actualizaciones_demanda add column if not exists fallo text;

-- Estado del botón para quien ve la campaña. Solo horas y cupo: nada de costos.
create or replace function public.actualizacion_estado(p_campana text)
returns jsonb
language plpgsql
volatile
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
  v_ultima_demanda timestamptz;
  v_fallo text;
begin
  if public.mi_rol(p_campana) is null then
    return null;
  end if;
  select * into v_campana from public.campanas where id = p_campana;

  v_ilimitado := public.es_admin_plataforma()
    or exists (select 1 from public.organizaciones o where o.id = v_campana.org_id and o.es_plataforma);

  -- GitHub contesta a pg_net después del commit: aquí se anotan los pedidos que GitHub rechazó,
  -- para que no queden "en curso" ni gasten cupo. net._http_response guarda las respuestas unas 6 h.
  if to_regclass('net._http_response') is not null then
    execute $q$
      update public.actualizaciones_demanda a
         set fallo = coalesce(r.error_msg, 'HTTP ' || r.status_code || ': ' || left(coalesce(r.content, ''), 300))
        from net._http_response r
       where a.campana_id = $1 and a.fallo is null and a.solicitud = r.id
         and (r.error_msg is not null or r.timed_out or r.status_code not between 200 and 299)
    $q$ using p_campana;
  end if;

  select count(*) filter (
           where a.cuenta and a.fallo is null
             and (a.pedida_en at time zone v_campana.zona_horaria)::date = (now() at time zone v_campana.zona_horaria)::date
         ),
         max(a.pedida_en)
    into v_usadas, v_ultima_pedida
    from public.actualizaciones_demanda a
   where a.campana_id = p_campana and a.fallo is null;

  select a.fallo into v_fallo
    from public.actualizaciones_demanda a
   where a.campana_id = p_campana
   order by a.pedida_en desc limit 1;

  select max(r.finished_at) into v_ultima_demanda
    from public.pipeline_runs r
   where r.campana_id = p_campana and r.trigger = 'demanda' and r.estado in ('completed', 'partial', 'failed');

  select max(r.finished_at) into v_ultima_ejecucion
    from public.pipeline_runs r
   where r.campana_id = p_campana and r.estado in ('completed', 'partial');

  -- En curso: un pedido aceptado de hace menos de 45 min cuya pasada "demanda" aún no termina.
  -- (Las pasadas de cada hora no cuentan: solo traen noticias y X.)
  v_en_curso := v_ultima_pedida is not null and v_ultima_pedida > now() - interval '45 minutes'
    and (v_ultima_demanda is null or v_ultima_demanda < v_ultima_pedida);

  return jsonb_build_object(
    'limite', public.limite_actualizaciones(),
    'usadas', v_usadas,
    'restantes', case when v_ilimitado then null else greatest(0, public.limite_actualizaciones() - v_usadas) end,
    'ilimitado', v_ilimitado,
    'en_curso', v_en_curso,
    'es_demo', v_campana.es_demo,
    'ultima_pedida', v_ultima_pedida,
    'ultima_ejecucion', v_ultima_ejecucion,
    -- El último pedido lo rechazó GitHub (no gastó cupo). Solo se dice que falló, no el detalle.
    'ultimo_fallo', v_fallo is not null
  );
end;
$$;
revoke all on function public.actualizacion_estado(text) from public, anon;
grant execute on function public.actualizacion_estado(text) to authenticated;
