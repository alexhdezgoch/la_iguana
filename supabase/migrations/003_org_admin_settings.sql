-- 003_org_admin_settings.sql
-- Permite a los administradores de cada organización editar el nombre/iniciales de su propia organización
-- y dar de alta o desactivar miembros de su propio equipo (public.personas), sin tocar otras organizaciones.

-- 1. Organización: el admin puede actualizar nombre e iniciales de su propia organización.
drop policy if exists org_cambia on public.organizaciones;
create policy org_cambia on public.organizaciones
  for update
  using (id in (select public.orgs_admin()))
  with check (id in (select public.orgs_admin()));

-- 2. Personas: conceder INSERT y UPDATE solo sobre columnas seguras (nunca user_id) y restringir con RLS a orgs_admin().
grant insert (org_id, nombre, nombre_corto, iniciales, email, puesto, rol_org, activa)
  on public.personas to authenticated;
grant update (nombre, nombre_corto, iniciales, email, puesto, rol_org, activa)
  on public.personas to authenticated;

drop policy if exists per_crea on public.personas;
create policy per_crea on public.personas
  for insert
  with check (org_id in (select public.orgs_admin()));

drop policy if exists per_cambia on public.personas;
create policy per_cambia on public.personas
  for update
  using (org_id in (select public.orgs_admin()))
  with check (org_id in (select public.orgs_admin()));
