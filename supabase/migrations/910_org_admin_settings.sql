-- 910_org_admin_settings.sql
-- Corre después de 900_acceso.sql (usa public.orgs_admin()).
-- 1. Permite a admins de organización editar solo nombre e iniciales de su organización.
-- 2. Permite a admins de organización crear y actualizar personas de su equipo (nunca user_id ni desactivarse a sí mismos).
-- 3. Expone personas_con_cuenta() (solo IDs) para mostrar si una persona ya vinculó cuenta sin exponer user_id.
-- 4. Revoca spend_usd de pipeline_runs y cost_events al rol authenticated para que costos internos no salgan por REST.

-- 1. Organización: solo nombre e iniciales actualizables por orgs_admin().
revoke update on public.organizaciones from authenticated;
grant update (nombre, iniciales) on public.organizaciones to authenticated;

drop policy if exists org_cambia on public.organizaciones;
create policy org_cambia on public.organizaciones
  for update to authenticated
  using (id in (select public.orgs_admin()))
  with check (id in (select public.orgs_admin()));

-- 2. Personas: INSERT y UPDATE solo sobre columnas seguras y sin permitir auto-desactivación.
grant insert (org_id, nombre, nombre_corto, iniciales, email, puesto, rol_org, activa)
  on public.personas to authenticated;
grant update (nombre, nombre_corto, iniciales, email, puesto, rol_org, activa)
  on public.personas to authenticated;

drop policy if exists per_crea on public.personas;
create policy per_crea on public.personas
  for insert to authenticated
  with check (org_id in (select public.orgs_admin()));

drop policy if exists per_cambia on public.personas;
create policy per_cambia on public.personas
  for update to authenticated
  using (org_id in (select public.orgs_admin()))
  with check (
    org_id in (select public.orgs_admin())
    and (activa or user_id is distinct from auth.uid())
  );

-- 3. Helper seguro: IDs de personas de la organización que ya tienen cuenta vinculada (sin exponer user_id).
create or replace function public.personas_con_cuenta() returns setof text
language sql stable security definer set search_path = public as $$
  select p.id
  from public.personas p
  where p.user_id is not null
    and p.org_id in (select public.orgs_admin());
$$;
grant execute on function public.personas_con_cuenta() to authenticated;

-- 4. Costos internos: nunca exponer spend_usd ni cost_events al rol authenticated.
revoke select on public.cost_events from authenticated;
revoke select on public.pipeline_runs from authenticated;
grant select (
  id, campana_id, trigger, estado, platforms,
  window_since, window_until, received_count, inserted_count,
  classified_count, alerts_created, reports_created,
  errors, started_at, finished_at
) on public.pipeline_runs to authenticated;
