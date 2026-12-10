set client_min_messages = warning;
-- ====================================================================
-- One mention per URL per campaign.
-- The ingest used to check "does this URL exist?" and then insert, so two runs
-- at the same time (manual + cron) could both insert the same URL. This index
-- makes the database refuse the second copy; the ingest inserts with
-- ON CONFLICT (campana_id, url) DO NOTHING. Rows without a URL are not affected
-- (NULLs never conflict). The index also speeds up the ingest's URL lookups.
-- ====================================================================

-- Remove copies that already exist. Keeps, per (campana_id, url): a Manual row
-- first, then a human-reviewed one, then the oldest. mencion_figuras of deleted
-- copies cascade away with them.
delete from public.menciones m
using (
  select id,
         row_number() over (
           partition by campana_id, url
           order by (origen = 'Manual') desc, revisada desc, creada_en asc, id asc
         ) as n
  from public.menciones
  where url is not null
) d
where m.id = d.id and d.n > 1;

create unique index if not exists menciones_campana_url_unica
  on public.menciones (campana_id, url);
