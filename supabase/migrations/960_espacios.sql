set client_min_messages = warning;
-- Espacios de trabajo por cliente. Corre después de 900_acceso.sql (redefine sus funciones de acceso).
--
-- Cada organización es un espacio: sus campañas, figuras, equipo y datos no se ven desde otro espacio.
--   * Espacio de la plataforma (organizaciones.es_plataforma, el de Wana): quien es Administración ahí es admin maestro.
--     Ve la lista de todos los espacios, crea espacios nuevos y entra a cualquiera como Administración
--     (con una persona "de soporte" propia en ese espacio, marcada extra.plataforma = true).
--   * Espacio de un cliente: dos roles.
--       admin   (rol_org 'admin')   da de alta y desactiva a la gente de su espacio y les manda su enlace de acceso.
--       usuario (rol_org 'miembro') solo ve.
--     Ambos ven todas las campañas de su espacio como Cliente (sin notas internas ni borradores sin revisar).
--     El admin del cliente puede crear campañas en su espacio (queda como Administración de las que crea); el usuario no.
--     Wana puede dar a alguien del cliente un rol mayor en una campaña (Equipo).
-- Una cuenta puede tener una persona en varios espacios (una por espacio). El espacio en que trabaja está en
-- espacio_actual; todas las reglas de acceso miran solo ese espacio, así que cambiar de espacio cambia todo lo que se ve.

-- ---------- estructura ----------
alter table public.organizaciones add column if not exists es_plataforma boolean not null default false;
create unique index if not exists organizaciones_una_plataforma on public.organizaciones (es_plataforma) where es_plataforma;

-- Primera vez: si hay una sola organización, es la de Wana (la plataforma).
do $$
begin
  if not exists (select 1 from public.organizaciones where es_plataforma) and (select count(*) from public.organizaciones) = 1 then
    update public.organizaciones set es_plataforma = true;
  end if;
end $$;

-- Una persona por cuenta y por espacio (antes: una por cuenta).
alter table public.personas drop constraint if exists personas_user_id_key;
create unique index if not exists personas_usuario_org on public.personas (user_id, org_id) where user_id is not null;

create table if not exists public.espacio_actual (
  user_id uuid primary key,
  org_id text not null references public.organizaciones(id) on delete cascade,
  cambiado_en timestamptz not null default now()
);
alter table public.espacio_actual enable row level security;
revoke all on public.espacio_actual from authenticated, anon, public;

-- ---------- quién es quién ----------
-- Espacio en que trabaja quien consulta: el que eligió, si sigue activo ahí; si no, el primero donde está.
create or replace function public.mi_org() returns text
language sql stable security definer set search_path = public as $$
  select p.org_id from public.personas p
  left join public.espacio_actual e on e.user_id = p.user_id and e.org_id = p.org_id
  where p.user_id = auth.uid() and p.activa
  order by (e.org_id is not null) desc, p.creada_en, p.id
  limit 1;
$$;

-- Admin maestro: Administración (rol_org 'admin') en el espacio de la plataforma. No depende del espacio actual.
create or replace function public.es_admin_plataforma() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.personas p join public.organizaciones o on o.id = p.org_id
    where p.user_id = auth.uid() and p.activa and p.rol_org = 'admin' and o.es_plataforma
  );
$$;

create or replace function public.mis_personas() returns setof text
language sql stable security definer set search_path = public as $$
  select p.id from public.personas p where p.user_id = auth.uid() and p.activa and p.org_id = public.mi_org();
$$;

create or replace function public.mis_orgs() returns setof text
language sql stable security definer set search_path = public as $$
  select public.mi_org() where public.mi_org() is not null;
$$;

create or replace function public.orgs_equipo() returns setof text
language sql stable security definer set search_path = public as $$
  select p.org_id from public.personas p
  where p.user_id = auth.uid() and p.activa and p.rol_org in ('admin','miembro') and p.org_id = public.mi_org();
$$;

-- Administra la gente del espacio (cualquier admin, también el del cliente).
create or replace function public.orgs_admin() returns setof text
language sql stable security definer set search_path = public as $$
  select p.org_id from public.personas p
  where p.user_id = auth.uid() and p.activa and p.rol_org = 'admin' and p.org_id = public.mi_org();
$$;

-- Administración total del espacio: admin del espacio de Wana, o persona de soporte de Wana en un espacio de cliente.
create or replace function public.orgs_admin_total() returns setof text
language sql stable security definer set search_path = public as $$
  select p.org_id from public.personas p join public.organizaciones o on o.id = p.org_id
  where p.user_id = auth.uid() and p.activa and p.rol_org = 'admin' and p.org_id = public.mi_org()
    and (o.es_plataforma or coalesce((p.extra->>'plataforma')::boolean, false));
$$;

create or replace function public.campanas_con_rol(p_roles text[]) returns setof text
language sql stable security definer set search_path = public as $$
  -- Administración total: todas las campañas del espacio.
  select c.id from public.campanas c
  where 'Administración' = any (p_roles) and c.org_id in (select public.orgs_admin_total())
  union
  -- Gente del cliente (admin o usuario) en su propio espacio: todas sus campañas, como Cliente.
  select c.id from public.campanas c
  join public.personas p on p.org_id = c.org_id and p.user_id = auth.uid() and p.activa and p.org_id = public.mi_org()
  join public.organizaciones o on o.id = c.org_id
  where 'Cliente' = any (p_roles) and not o.es_plataforma and p.rol_org in ('admin','miembro')
    and not coalesce((p.extra->>'plataforma')::boolean, false)
  union
  -- Lo asignado campaña por campaña.
  select m.campana_id from public.miembros_campana m
  join public.personas p on p.id = m.persona_id and p.user_id = auth.uid() and p.activa and p.org_id = public.mi_org()
  where m.rol = any (p_roles);
$$;

-- Figuras del directorio: las cambian la administración total y quien tiene Administración o Análisis en una campaña.
create or replace function public.orgs_editoras() returns setof text
language sql stable security definer set search_path = public as $$
  select public.orgs_admin_total()
  union
  select c.org_id from public.campanas c where c.id in (select public.campanas_editables());
$$;

create or replace function public.mi_persona_en(p_campana text) returns text
language sql stable security definer set search_path = public as $$
  select p.id from public.personas p join public.campanas c on c.org_id = p.org_id
  where c.id = p_campana and p.user_id = auth.uid() and p.activa and p.org_id = public.mi_org()
  order by p.creada_en limit 1;
$$;

-- Rol en la campaña: el mayor que tenga quien consulta.
create or replace function public.mi_rol(p_campana text) returns text
language sql stable security definer set search_path = public as $$
  select case
    when p_campana in (select public.campanas_con_rol(array['Administración'])) then 'Administración'
    when p_campana in (select public.campanas_con_rol(array['Análisis'])) then 'Análisis'
    when p_campana in (select public.campanas_con_rol(array['Solo lectura'])) then 'Solo lectura'
    when p_campana in (select public.campanas_con_rol(array['Cliente'])) then 'Cliente'
  end;
$$;

-- Nombres del equipo para quien no lee `personas`: también la administración de los espacios de cliente.
create or replace function public.personas_de_mis_campanas()
returns table (id text, nombre_corto text, iniciales text)
language sql stable security definer set search_path = public as $$
  select p.id, coalesce(p.nombre_corto, p.nombre), p.iniciales
  from public.personas p
  where p.activa and (
    p.id in (select m.persona_id from public.miembros_campana m where m.campana_id in (select public.campanas_visibles()))
    or (p.rol_org = 'admin' and p.org_id in (select c.org_id from public.campanas c where c.id in (select public.campanas_visibles())))
  );
$$;

-- Quién soy, en qué espacio, a qué espacios puedo entrar y qué puedo hacer en este.
create or replace function public.mi_contexto() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'persona', to_jsonb(p) - 'user_id',
    'org', to_jsonb(o),
    'admin_plataforma', public.es_admin_plataforma(),
    'admin_total', o.es_plataforma and p.rol_org = 'admin' or coalesce((p.extra->>'plataforma')::boolean, false),
    'crea_campanas', p.rol_org = 'admin' or (p.rol_org = 'miembro' and (o.es_plataforma or public.es_admin_plataforma())),
    'espacios', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.id, 'nombre', x.nombre, 'iniciales', x.iniciales, 'es_plataforma', x.es_plataforma)
        order by x.es_plataforma desc, x.nombre)
      from public.organizaciones x
      where public.es_admin_plataforma()
         or x.id in (select q.org_id from public.personas q where q.user_id = auth.uid() and q.activa)
    ), '[]'::jsonb)
  )
  from public.personas p join public.organizaciones o on o.id = p.org_id
  where p.user_id = auth.uid() and p.activa and p.org_id = public.mi_org();
$$;

-- ---------- cambiar de espacio y crear espacios ----------
-- Entra a un espacio. El admin maestro entra a cualquiera: si no tiene persona ahí, se crea su persona de soporte.
create or replace function public.entrar_espacio(p_org text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_yo record; v_persona text;
begin
  if auth.uid() is null then raise exception 'Inicia sesión' using errcode = '42501'; end if;
  if not exists (select 1 from public.organizaciones where id = p_org) then
    raise exception 'Ese espacio no existe' using errcode = '22023';
  end if;
  select id, activa, extra into v_yo from public.personas where user_id = auth.uid() and org_id = p_org;
  if v_yo.id is null or not v_yo.activa then
    if not public.es_admin_plataforma() then
      raise exception 'No tienes acceso a ese espacio' using errcode = '42501';
    end if;
    if v_yo.id is null then
      insert into public.personas (org_id, user_id, nombre, nombre_corto, iniciales, email, puesto, rol_org, extra)
      select p_org, auth.uid(), p.nombre, p.nombre_corto, p.iniciales, p.email, 'Equipo Wana', 'admin', '{"plataforma": true}'::jsonb
      from public.personas p join public.organizaciones o on o.id = p.org_id and o.es_plataforma
      where p.user_id = auth.uid() and p.activa
      limit 1;
    else
      update public.personas set activa = true, rol_org = 'admin', extra = extra || '{"plataforma": true}'::jsonb where id = v_yo.id;
    end if;
  end if;
  insert into public.espacio_actual (user_id, org_id) values (auth.uid(), p_org)
  on conflict (user_id) do update set org_id = excluded.org_id, cambiado_en = now();
  return public.mi_contexto();
end;
$$;

-- Crea el espacio de un cliente (solo admin maestro). Deja a quien lo crea dentro, con su persona de soporte,
-- y da de alta a la administración del cliente si viene su correo.
-- p = { nombre, iniciales?, admin?: { nombre, email } }. Devuelve { org_id, admin_persona_id }.
create or replace function public.crear_espacio(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_nombre text := trim(coalesce(p->>'nombre', ''));
  v_ini text := nullif(trim(coalesce(p->>'iniciales', '')), '');
  v_email text := lower(trim(coalesce(p->'admin'->>'email', '')));
  v_admin_nombre text := nullif(trim(coalesce(p->'admin'->>'nombre', '')), '');
  v_org text; v_admin text;
begin
  if not public.es_admin_plataforma() then
    raise exception 'Solo el equipo de Wana crea espacios' using errcode = '42501';
  end if;
  if v_nombre = '' then raise exception 'Falta el nombre del cliente' using errcode = '22023'; end if;
  if v_email <> '' and not public.email_valido(v_email) then
    raise exception 'Correo no válido: %', v_email using errcode = '22023';
  end if;
  if v_ini is null then
    v_ini := upper(left(regexp_replace(initcap(v_nombre), '[^[:upper:]]', '', 'g'), 2));
    if v_ini = '' then v_ini := upper(left(v_nombre, 2)); end if;
  end if;
  insert into public.organizaciones (nombre, iniciales) values (v_nombre, v_ini) returning id into v_org;
  perform public.entrar_espacio(v_org);
  if v_email <> '' then
    insert into public.personas (org_id, nombre, email, rol_org, iniciales)
    values (v_org, coalesce(v_admin_nombre, v_email), v_email, 'admin',
      upper(left(regexp_replace(initcap(coalesce(v_admin_nombre, v_email)), '[^[:upper:]]', '', 'g'), 2)))
    returning id into v_admin;
  end if;
  return jsonb_build_object('org_id', v_org, 'admin_persona_id', v_admin);
end;
$$;

-- Lista de espacios para el admin maestro.
create or replace function public.espacios_resumen()
returns table (id text, nombre text, iniciales text, es_plataforma boolean, creada_en timestamptz,
  campanas integer, personas integer, con_cuenta integer, admins text)
language sql stable security definer set search_path = public as $$
  select o.id, o.nombre, o.iniciales, o.es_plataforma, o.creada_en,
    (select count(*)::int from public.campanas c where c.org_id = o.id),
    (select count(*)::int from public.personas q where q.org_id = o.id and q.activa and not coalesce((q.extra->>'plataforma')::boolean, false)),
    (select count(*)::int from public.personas q where q.org_id = o.id and q.activa and q.user_id is not null and not coalesce((q.extra->>'plataforma')::boolean, false)),
    (select string_agg(coalesce(q.email, q.nombre), ', ' order by q.creada_en) from public.personas q
      where q.org_id = o.id and q.activa and q.rol_org = 'admin' and not coalesce((q.extra->>'plataforma')::boolean, false))
  from public.organizaciones o
  where public.es_admin_plataforma()
  order by o.es_plataforma desc, o.creada_en desc;
$$;

-- ---------- campañas: en espacios de cliente las crean el equipo de Wana y el admin del cliente (el usuario no) ----------
-- Sin security definer: current_user debe ser el rol de quien llama.
create or replace function public.campana_la_crea_wana() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon')
    and not exists (select 1 from public.organizaciones where id = new.org_id and es_plataforma)
    and not public.es_admin_plataforma()
    and new.org_id not in (select public.orgs_admin()) then
    raise exception 'Solo la administración del espacio crea campañas' using errcode = '42501';
  end if;
  return new;
end;
$$;
-- crear_campana() es security definer: current_user ahí es su dueño, no 'authenticated'. Se revisa también dentro.
create or replace function public.revisar_alta_campana(p_org text) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from public.organizaciones where id = p_org and es_plataforma) and not public.es_admin_plataforma()
    and p_org not in (select public.orgs_admin()) then
    raise exception 'Solo la administración del espacio crea campañas' using errcode = '42501';
  end if;
end;
$$;
drop trigger if exists la_iguana_05_alta_wana on public.campanas;
create trigger la_iguana_05_alta_wana before insert on public.campanas
  for each row execute function public.campana_la_crea_wana();

do $$
declare src text;
begin
  select pg_get_functiondef('public.crear_campana(jsonb)'::regprocedure) into src;
  if position('revisar_alta_campana' in src) = 0 then
    src := replace(src, E'  if coalesce(trim(c->>''nombre''), '''') = '''' then',
      E'  perform public.revisar_alta_campana(v_org);\n  if coalesce(trim(c->>''nombre''), '''') = '''' then');
    if position('revisar_alta_campana' in src) = 0 then
      raise exception 'No se pudo agregar la revisión de espacio a crear_campana()';
    end if;
    execute src;
  end if;
end $$;

-- ---------- personas ----------
-- Enlaza una persona nueva (o con correo nuevo) con la cuenta que ya existe con ese correo confirmado:
-- así quien ya usa Wana ve el espacio nuevo al cambiar de espacio, sin crear otra cuenta.
create or replace function public.enlazar_cuenta_existente() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_uid uuid;
begin
  if new.user_id is not null or new.email is null then return new; end if;
  if tg_op = 'UPDATE' and lower(new.email) is not distinct from lower(old.email) then return new; end if;
  begin
    select u.id into v_uid from auth.users u
    where lower(u.email) = lower(new.email) and u.email_confirmed_at is not null limit 1;
  exception when others then return new;
  end;
  if v_uid is not null and not exists (select 1 from public.personas where user_id = v_uid and org_id = new.org_id) then
    new.user_id := v_uid;
  end if;
  return new;
end;
$$;
drop trigger if exists la_iguana_05_enlazar on public.personas;
create trigger la_iguana_05_enlazar before insert or update of email on public.personas
  for each row execute function public.enlazar_cuenta_existente();

-- Al confirmar una cuenta: se enlaza con su persona en cada espacio (la más antigua por espacio, prefiriendo activas).
create or replace function public.al_crear_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if new.email is null or new.email_confirmed_at is null then return new; end if;
  if tg_op = 'UPDATE' and old.email_confirmed_at is not null then return new; end if;
  for r in
    select distinct on (p.org_id) p.id from public.personas p
    where p.user_id is null and p.email is not null and lower(p.email) = lower(new.email)
      and not exists (select 1 from public.personas q where q.user_id = new.id and q.org_id = p.org_id)
    order by p.org_id, p.activa desc, p.creada_en, p.id
  loop
    begin
      update public.personas set user_id = new.id where id = r.id and user_id is null;
    exception when unique_violation then
      raise warning 'Wana: no se enlazó la cuenta % con la persona %', new.id, r.id;
    end;
  end loop;
  return new;
exception when others then
  raise warning 'Wana: al_crear_usuario falló para %: %', new.id, sqlerrm;
  return new;
end;
$$;

-- La persona de soporte de Wana en un espacio de cliente no la cambia ni la desactiva el cliente.
-- Sin security definer: current_user debe ser el rol de quien llama.
create or replace function public.proteger_soporte() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') and coalesce((old.extra->>'plataforma')::boolean, false)
    and not public.es_admin_plataforma() then
    raise exception 'La cuenta de soporte de Wana no se puede cambiar' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists la_iguana_05_soporte on public.personas;
create trigger la_iguana_05_soporte before update on public.personas
  for each row execute function public.proteger_soporte();

-- ---------- permisos ----------
revoke all on function public.mi_org(), public.es_admin_plataforma(), public.orgs_admin_total(), public.entrar_espacio(text),
  public.crear_espacio(jsonb), public.espacios_resumen(), public.revisar_alta_campana(text) from public, anon;
grant execute on function public.mi_org(), public.es_admin_plataforma(), public.orgs_admin_total(), public.entrar_espacio(text),
  public.crear_espacio(jsonb), public.espacios_resumen() to authenticated;
