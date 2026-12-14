-- 940: el análisis de los reportes lo redacta la IA y lo revisa un analista antes de salir.
-- 1. El rol Cliente no ve envíos en revisión ni borradores (ahí está el texto de la IA sin revisar).
-- 2. Un envío no sale de revisión ('En revisión' / 'Borrador') mientras tenga una sección de análisis sin revisar.
--    Aplica a toda escritura, también la de la ingesta (service_role) y la API directa, no solo a la app.
-- 3. Los envíos nuevos nacen 'En revisión'.
-- Idempotente: se puede correr más de una vez.

-- 1. Lectura: el equipo interno ve todo; Cliente solo lo aprobado o enviado.
drop policy if exists reporte_envios_lee on public.reporte_envios;
create policy reporte_envios_lee on public.reporte_envios for select to authenticated using (
  campana_id in (select public.campanas_internas())
  or (campana_id in (select public.campanas_visibles()) and estado not in ('En revisión', 'Borrador'))
);

-- 2. Secciones de análisis (ia = true) que todavía no están revisadas. Solo cuentan las que pasaron por la IA
--    (tienen "revision"): los documentos anteriores a la redacción con IA no se bloquean.
create or replace function public.secciones_sin_revisar(p_contenido jsonb) returns integer
language sql immutable set search_path = public as $$
  select count(*)::int
  from jsonb_array_elements(case when jsonb_typeof(p_contenido -> 'secciones') = 'array' then p_contenido -> 'secciones' else '[]'::jsonb end) s
  where coalesce(s ->> 'ia', 'false') = 'true'
    and s ? 'revision'
    and s ->> 'revision' is distinct from 'revisada';
$$;

grant execute on function public.secciones_sin_revisar(jsonb) to authenticated, service_role;

create or replace function public.envio_revisado() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.estado in ('En revisión', 'Borrador') then
    return new;
  end if;
  if public.secciones_sin_revisar(new.contenido) > 0 then
    raise exception 'Hay secciones de análisis redactadas por la IA sin revisar. Márcalas como revisadas antes de aprobar el envío.'
      using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists reporte_envios_revisado on public.reporte_envios;
create trigger reporte_envios_revisado
  before insert or update of estado, contenido on public.reporte_envios
  for each row execute function public.envio_revisado();

-- 3. Por defecto, en revisión.
alter table public.reporte_envios alter column estado set default 'En revisión';
