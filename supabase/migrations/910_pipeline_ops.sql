set client_min_messages = warning;
-- ====================================================================
-- Pipeline operations: run history and vendor cost tracking
-- Runs after 900_acceso.sql (needs public.campanas_internas()). Was 002, which
-- failed on a fresh database because 900 had not created the function yet.
-- ====================================================================

create table if not exists public.pipeline_runs (
  id text primary key default public.nuevo_id(),
  campana_id text not null references public.campanas(id) on delete cascade,
  trigger text not null default 'cli' check (trigger in ('cli', 'schedule', 'manual', 'api')),
  estado text not null default 'running' check (estado in ('running', 'completed', 'partial', 'failed')),
  platforms text[] not null default '{}',
  window_since timestamptz,
  window_until timestamptz,
  received_count integer not null default 0,
  inserted_count integer not null default 0,
  classified_count integer not null default 0,
  alerts_created integer not null default 0,
  reports_created integer not null default 0,
  spend_usd numeric(10, 4) not null default 0,
  errors jsonb not null default '{}'::jsonb,
  summary jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists idx_pipeline_runs_campana_started
  on public.pipeline_runs (campana_id, started_at desc);

create table if not exists public.cost_events (
  id text primary key default public.nuevo_id(),
  run_id text references public.pipeline_runs(id) on delete cascade,
  campana_id text not null references public.campanas(id) on delete cascade,
  vendor text not null,
  usd numeric(10, 4) not null default 0,
  detail text,
  recorded_at timestamptz not null default now()
);
create index if not exists idx_cost_events_campana_recorded
  on public.cost_events (campana_id, recorded_at desc);
create index if not exists idx_cost_events_run
  on public.cost_events (run_id);

-- RLS: backend workers use service_role (bypasses RLS).
-- Internal team members (excluding Cliente role) can read run and cost logs.
alter table public.pipeline_runs enable row level security;
alter table public.cost_events enable row level security;

drop policy if exists pipeline_runs_select on public.pipeline_runs;
create policy pipeline_runs_select on public.pipeline_runs
  for select to authenticated
  using (campana_id in (select public.campanas_internas()));

drop policy if exists cost_events_select on public.cost_events;
create policy cost_events_select on public.cost_events
  for select to authenticated
  using (campana_id in (select public.campanas_internas()));

-- Older runs of 900 applied the generic campana_id policies here, which let the Cliente
-- role read vendor spend and Análisis write run logs. Remove them if present.
do $$
declare t text; accion text;
begin
  foreach t in array array['pipeline_runs', 'cost_events'] loop
    foreach accion in array array['_lee','_alta','_cambia','_baja'] loop
      execute format('drop policy if exists %I on public.%I', t || accion, t);
    end loop;
  end loop;
end $$;
