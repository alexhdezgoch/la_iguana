-- Only for a disposable PostgreSQL instance with migrations 001, 930 and 980.
-- psql -X -v ON_ERROR_STOP=1 -f ingest/tests/resumen_ingesta.sql
begin;
insert into public.organizaciones(id,nombre) values ('test-org','Test'),('org-b','Other');
insert into public.campanas(id,org_id,nombre) values ('test-a','test-org','Test'),('test-b','org-b','Other');
insert into public.figuras(id,org_id,nombre) values ('f1','test-org','One'),('f2','test-org','Two');
insert into public.temas(id,campana_id,nombre) values ('t1','test-a','Topic');
insert into public.eventos(id,campana_id,nombre,tipo,fecha_inicio)
  values ('ev','test-a','Event','Test','2026-12-12');

-- More than the old 50k cap, with text wide enough to expose over-fetching.
insert into public.menciones(id,campana_id,canal,publicada_en,figura_id,tema_id,sentimiento,impacto,alcance,resumen)
select 'm'||i,'test-a',(array['X','Instagram','TikTok','Facebook','YouTube','Blog','Otro','Canal','Social','Web','Stream'])[1+i%11],
       '2026-12-15 15:00Z'::timestamptz - (i%28)*interval '1 day',
       'f1',case when i%13<>0 then 't1' end,
       (array['Neutral','Favorable','Desfavorable'])[1+i%3],3,4,repeat('x',1000)
from generate_series(1,55000) i;
insert into public.mencion_figuras(campana_id,mencion_id,figura_id)
select 'test-a','m'||i,'f1' from generate_series(1,51000) i;
insert into public.menciones(campana_id,canal,estado)
select 'test-a','X','Por procesar' from generate_series(1,57);
insert into public.menciones(id,campana_id,canal,publicada_en,figura_id,evento_id,sentimiento,sentimiento_manual,impacto,importancia,fuente)
values ('special','test-a','Radio','2026-12-12 01:00Z','f2','ev','Desfavorable','Favorable',77,'alto','Station'),
       ('old','test-a','X','2025-01-01 01:00Z','f1','ev','Favorable',null,10,null,null),
       ('other','test-b','X','2026-12-12 01:00Z',null,null,'Neutral',null,999,null,null);
insert into public.mencion_figuras(campana_id,mencion_id,figura_id,sentimiento,sentimiento_manual)
values ('test-a','special','f1','Neutral','Desfavorable'),('test-a','special','f2',null,null);
analyze public.menciones;
analyze public.mencion_figuras;
set local statement_timeout = '8s';
explain (analyze, buffers) select * from public.menciones
where campana_id='test-a' and estado='Por procesar' order by id limit 1000;
explain (analyze, buffers) select public.resumen_ingesta('test-a','2026-11-17 12:00Z');

do $test$
declare
  r jsonb := public.resumen_ingesta('test-a','2026-11-17 12:00Z')::jsonb;
begin
  -- More groups than the REST row limit must reach the worker.
  assert jsonb_array_length(r->'menciones') > 1000;
  assert (select sum((m->>'n')::int) from jsonb_array_elements(r->'menciones') m) = 55001;
  assert (select sum((f->>'n')::int) from jsonb_array_elements(r->'figuras') f) = 55002;
  assert (select sum((m->>'imp')::int) from jsonb_array_elements(r->'menciones') m) = 165077;
  assert r->'menciones' @> '[{"fecha":"2026-12-11","evento_id":"ev","sent":"Favorable","n":1}]';
  assert r->'figuras' @> '[{"fid":"f1","sent":"Desfavorable","imp_alto":77},{"fid":"f2","sent":"Favorable","imp":77}]';
  assert r->'eventos' @> '[{"evento_id":"ev","antes":1,"durante":1,"imp":87}]';
  assert r->'participantes' @> '[{"fid":"f1","imp":10},{"fid":"f2","imp":77}]';
  assert jsonb_array_length(r->'medios')=2;
  assert public.resumen_ingesta('test-b','2026-11-17 12:00Z')::jsonb->'figuras' = '[]'::jsonb;
  assert public.resumen_ingesta('empty','2026-11-17 12:00Z')::jsonb->'menciones' = '[]'::jsonb;
  assert not has_function_privilege('authenticated','public.resumen_ingesta(text,timestamptz)','execute');
  assert not has_function_privilege('anon','public.resumen_ingesta(text,timestamptz)','execute');
  assert has_function_privilege('service_role','public.resumen_ingesta(text,timestamptz)','execute');
end;
$test$;
rollback;
