-- Cierra las copias viejas de una misma alerta. Antes del 10 de diciembre cada corrida creaba una
-- alerta nueva por (regla, figura) en vez de sumar disparos, y nadie las cerró: la bandeja de
-- 'presidenciales' muestra la misma figura varias veces. Por cada (regla, figura) se queda abierta
-- la más reciente; las demás pasan a 'Resuelta' con el motivo. Respaldo en respaldo_20261214b.
-- Uso: npx supabase@latest db query --remote --yes --file supabase/datos/2026-12-14-cerrar-alertas-duplicadas.sql

begin;

create schema if not exists respaldo_20261214b;
create table respaldo_20261214b.alertas as
  select * from public.alertas where campana_id = 'presidenciales' and estado in ('Nueva', 'En revisión');

with ordenadas as (
  select id,
         row_number() over (
           partition by regla_id, figura_id
           order by coalesce((detalle->>'ultimo_disparo')::timestamptz, detectada_en) desc, detectada_en desc
         ) as n
    from public.alertas
   where campana_id = 'presidenciales' and estado in ('Nueva', 'En revisión') and regla_id is not null
)
update public.alertas a
   set estado = 'Resuelta', resuelta_en = now(),
       motivo_cierre = 'Duplicada: copia vieja de una alerta que sigue abierta para la misma regla y figura.'
  from ordenadas o
 where a.id = o.id and o.n > 1;

commit;

select estado, count(*) from public.alertas where campana_id = 'presidenciales' group by 1;
