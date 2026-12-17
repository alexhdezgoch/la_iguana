-- Cupo de "Actualizar ahora" (970). Corre en una transacción y la deshace: no deja rastro.
-- Uso: PGPASSWORD=rig psql -h 127.0.0.1 -U rig -d iguana -At -f rig/prueba-actualizar.sql
-- Debe imprimir: p1|true, p2|true, p3|sin_cupo, en_curso|en_curso, demo|demo, staff|true|true, ajeno_en_brujula| (vacío).
begin;
-- Sin Vault ni pg_net en el banco: el disparo a GitHub se simula.
create or replace function public.disparar_ingesta(p_campana text default 'all', p_plataformas text default null, p_trigger text default 'schedule')
returns bigint language plpgsql security definer set search_path = public as $$ begin return 42; end $$;
insert into public.campanas (id, org_id, nombre, contienda, titulo_largo, iniciales, ambito, fase, orden, es_demo)
values ('prueba-cupo', 'otra-org', 'Cupo', 'Prueba', 'Cupo', 'CU', 'Municipales', 'Precampaña', 1, false);

-- Cliente (admin del espacio otra-org): 2 por día.
select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where email = 'ajeno@rig.test'))::text, true);
set local role authenticated;
select 'p1', public.actualizar_ahora('prueba-cupo')->>'ok';
select 'en_curso', public.actualizar_ahora('prueba-cupo')->>'motivo';
reset role;
update public.actualizaciones_demanda set pedida_en = now() - interval '40 minutes';
set local role authenticated;
select 'p2', public.actualizar_ahora('prueba-cupo')->>'ok';
reset role;
update public.actualizaciones_demanda set pedida_en = now() - interval '40 minutes';
set local role authenticated;
select 'p3', public.actualizar_ahora('prueba-cupo')->>'motivo';
select 'ajeno_en_brujula', public.actualizacion_estado('vacia');
reset role;

-- Equipo de Wana: sin tope; campañas demo: no se actualizan.
select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where email = 'lector@rig.test'))::text, true);
set local role authenticated;
select 'staff', public.actualizar_ahora('vacia')->>'ok', public.actualizacion_estado('vacia')->>'ilimitado';
select 'demo', public.actualizar_ahora('presidenciales')->>'motivo';
rollback;
