set client_min_messages = warning;
-- ====================================================================
-- Ingest clock in Postgres (Dec 15 2026)
--
-- GitHub's own cron is best-effort and dropped most of our runs (1 run in
-- 25 h after moving it to :17). pg_cron fires on time, and pg_net calls the
-- workflow_dispatch API, so the job still runs on GitHub Actions with the
-- same secrets.
--
-- Needs a GitHub fine-grained token with Actions: Read and write on
-- alexhdezgoch/la_iguana only, stored in Vault (run once, by hand, never commit):
--   select vault.create_secret('<token>', 'github_dispatch_token');
-- Without it the function logs a warning and does nothing.
--
-- Runs after 930_*. Safe to re-run.
-- ====================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.disparar_ingesta()
returns bigint
language plpgsql
security definer
set search_path = public, extensions, vault
as $$
declare
  v_token text;
begin
  select decrypted_secret into v_token
    from vault.decrypted_secrets
   where name = 'github_dispatch_token'
   limit 1;

  if v_token is null then
    raise warning 'disparar_ingesta: falta el secreto github_dispatch_token en Vault';
    return null;
  end if;

  return net.http_post(
    url := 'https://api.github.com/repos/alexhdezgoch/la_iguana/actions/workflows/ingest.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || v_token,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'wana-pg-cron'
    ),
    body := jsonb_build_object(
      'ref', 'main',
      'inputs', jsonb_build_object('trigger', 'schedule')
    )
  );
end;
$$;

revoke all on function public.disparar_ingesta() from public, anon, authenticated;

-- Same slots as before: 00:17, 06:17, 12:17, 18:17 UTC.
select cron.unschedule(jobid) from cron.job where jobname = 'wana-ingesta';
select cron.schedule('wana-ingesta', '17 */6 * * *', $$select public.disparar_ingesta()$$);

-- Check: select * from cron.job_run_details order by start_time desc limit 5;
--        select status_code, content from net._http_response order by created desc limit 5;  -- 204 = dispatched
