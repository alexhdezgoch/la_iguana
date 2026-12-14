-- 940: el análisis de los reportes lo redacta la IA y lo revisa un analista antes de salir.
-- 1. El rol Cliente no ve envíos en revisión ni borradores (ahí está el texto de la IA sin revisar).
-- 2. Un envío no sale de revisión ('En revisión' / 'Borrador') sin documento o con una sección de análisis sin revisar,
--    y al salir se le quitan los avisos internos de la IA. Aplica también a la ingesta (service_role) y a la API directa.
-- 3. Los envíos nuevos nacen 'En revisión'.
-- Idempotente: se puede correr más de una vez.

-- 1. Lectura: el equipo interno ve todo; Cliente solo lo aprobado o enviado.
drop policy if exists reporte_envios_lee on public.reporte_envios;
create policy reporte_envios_lee on public.reporte_envios for select to authenticated using (
  campana_id in (select public.campanas_internas())
  or (campana_id in (select public.campanas_visibles()) and estado not in ('En revisión', 'Borrador'))
);

-- 2. Secciones de análisis (ia = true) que todavía no marcó un analista como revisadas.
create or replace function public.secciones_sin_revisar(p_contenido jsonb) returns integer
language sql immutable set search_path = public as $$
  select count(*)::int
  from jsonb_array_elements(case when jsonb_typeof(p_contenido -> 'secciones') = 'array' then p_contenido -> 'secciones' else '[]'::jsonb end) s
  where coalesce(s ->> 'ia', 'false') = 'true'
    and s ->> 'revision' is distinct from 'revisada';
$$;
grant execute on function public.secciones_sin_revisar(jsonb) to authenticated, service_role;

-- Quita lo que es solo para el equipo (avisos, confianza, error de la IA) antes de que el cliente pueda leerlo.
create or replace function public.contenido_para_cliente(p_contenido jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select case when jsonb_typeof(p_contenido -> 'secciones') = 'array' then
    jsonb_set(p_contenido - 'redaccion', '{secciones}',
      (select coalesce(jsonb_agg(s - 'avisos' - 'confianza' - 'motivo_confianza'), '[]'::jsonb) from jsonb_array_elements(p_contenido -> 'secciones') s))
    || case when p_contenido ? 'redaccion' then jsonb_build_object('redaccion', (p_contenido -> 'redaccion') - 'avisos' - 'error') else '{}'::jsonb end
  else p_contenido end;
$$;
grant execute on function public.contenido_para_cliente(jsonb) to authenticated, service_role;

-- Un envío sale de revisión ('En revisión' / 'Borrador') solo con documento y con todo el análisis revisado.
-- Aplica a la app, a la API directa y a la ingesta (service_role). Los envíos que ya estaban fuera de revisión no se tocan.
create or replace function public.envio_revisado() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.estado in ('En revisión', 'Borrador') then
    return new;
  end if;
  -- Solo se vigila la salida de revisión: un cambio sobre un envío que ya salió, o el registro histórico
  -- (Entregado, Fallido…), no pasa por aquí. Un envío nuevo listo para salir sí.
  if tg_op = 'UPDATE' and old.estado not in ('En revisión', 'Borrador') then
    return new;
  end if;
  if tg_op = 'INSERT' and new.estado <> 'Pendiente de envío' then
    return new;
  end if;
  if jsonb_typeof(new.contenido -> 'secciones') is distinct from 'array' then
    raise exception 'Este envío todavía no tiene documento. Ábrelo para armarlo y revisar el análisis antes de aprobarlo.'
      using errcode = '22023';
  end if;
  if public.secciones_sin_revisar(new.contenido) > 0 then
    raise exception 'Hay secciones de análisis sin revisar. Márcalas como revisadas antes de aprobar el envío.'
      using errcode = '22023';
  end if;
  new.contenido := public.contenido_para_cliente(new.contenido);
  return new;
end;
$$;

drop trigger if exists reporte_envios_revisado on public.reporte_envios;
create trigger reporte_envios_revisado
  before insert or update of estado, contenido on public.reporte_envios
  for each row execute function public.envio_revisado();

-- 3. Por defecto, en revisión.
alter table public.reporte_envios alter column estado set default 'En revisión';
