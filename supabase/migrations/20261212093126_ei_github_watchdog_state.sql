-- Dedicated, non-API schema. No GitHub token or reusable HTTP credential in Postgres.
create schema ei_github_watchdog;
revoke all on schema ei_github_watchdog from public, anon, authenticated;
grant usage on schema ei_github_watchdog to service_role;
create table ei_github_watchdog.control (
  singleton boolean primary key default true check(singleton),
  manager uuid not null,
  token_expiry date not null default date '2027-03-12',
  lease uuid, lease_until timestamptz, current_request bigint,
  last_finished timestamptz, state jsonb not null default '{}'::jsonb
);
-- Pin the one verified owner at installation. Never resolve a recipient from HTTP parameters.
insert into ei_github_watchdog.control(manager)
values ((select a.user_id from public.associes a join ei_internal.public_news_settings s
  on a.user_id=s.owner_user_id where a.actif and a.administrateur and s.singleton));

create table ei_github_watchdog.checks (
  request_id bigint primary key, source text not null,
  issued_at timestamptz not null default now(), ticket_hash text unique,
  started_at timestamptz, finished_at timestamptz, result jsonb
);
create index checks_age on ei_github_watchdog.checks(issued_at);
create table ei_github_watchdog.attempts (
  id uuid primary key, workflow text not null check(workflow in ('sync','discovery','notice')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  run_id bigint, status text not null, conclusion text
);
create index attempts_age on ei_github_watchdog.attempts(updated_at);
alter table ei_github_watchdog.control enable row level security;
alter table ei_github_watchdog.checks enable row level security;
alter table ei_github_watchdog.attempts enable row level security;
revoke all on all tables in schema ei_github_watchdog from public,anon,authenticated,service_role;
grant select,update on ei_github_watchdog.control,ei_github_watchdog.checks to service_role;
grant select,insert,update on ei_github_watchdog.attempts to service_role;

-- pg_net only starts the HTTP request after commit. Tickets are random, single-use, valid 90s.
create function ei_github_watchdog.tick(p_source text default 'cron') returns bigint
language plpgsql security invoker set search_path='' as $$
declare ticket text:=gen_random_uuid()::text || gen_random_uuid()::text; rid bigint;
begin
  if p_source not in ('manual','cron','probe') then raise exception 'invalid source'; end if;
  delete from ei_github_watchdog.checks where issued_at < now()-interval '7 days';
  delete from ei_github_watchdog.attempts where updated_at < now()-interval '21 days';
  select net.http_post(
    url:='https://yeecwaaizmvrhwobukfa.supabase.co/functions/v1/github-sync-watchdog',
    headers:=jsonb_build_object('content-type','application/json','x-ei-tick',ticket),
    body:='{}'::jsonb, timeout_milliseconds:=110000) into rid;
  insert into ei_github_watchdog.checks(request_id,source,ticket_hash)
  values(rid,p_source,encode(sha256(convert_to(ticket,'UTF8')),'hex'));
  return rid;
end $$;
revoke all on function ei_github_watchdog.tick(text) from public,anon,authenticated,service_role;

create function public.ei_watchdog_begin(p_ticket text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare rid bigint; origin text; ctl ei_github_watchdog.control%rowtype;
begin
  update ei_github_watchdog.checks set started_at=now(), ticket_hash=null
    where ticket_hash=encode(sha256(convert_to(p_ticket,'UTF8')),'hex')
      and issued_at>=now()-interval '90 seconds' and started_at is null
    returning request_id,source into rid,origin;
  if not found then return null; end if;
  update ei_github_watchdog.control set lease=gen_random_uuid(),lease_until=now()+interval '150 seconds',current_request=rid
    where singleton and (lease_until is null or lease_until<=now()) returning * into ctl;
  if not found then
    update ei_github_watchdog.checks set result='{"busy":true}',finished_at=now() where request_id=rid;
    return jsonb_build_object('busy',true);
  end if;
  return jsonb_build_object('lease',ctl.lease,'source',origin,'state',ctl.state,
    'manager',ctl.manager,'expiry',ctl.token_expiry,'previous',ctl.last_finished);
end $$;

-- Fence every checkpoint. Persist an intent BEFORE any dispatch or push. Each
-- state transition and its matching audit record commit together, including after a crash.
create function public.ei_watchdog_save(p_lease uuid,p_state jsonb,p_event jsonb default null,p_result jsonb default null)
returns boolean language plpgsql security invoker set search_path='' as $$
declare rid bigint;
begin
  update ei_github_watchdog.control set state=p_state,
    last_finished=case when p_result is null then last_finished else now() end,
    lease=case when p_result is null then lease end,
    lease_until=case when p_result is null then lease_until end
    where singleton and lease=p_lease and lease_until>now() returning current_request into rid;
  if not found then return false; end if;
  if p_event is not null then
    insert into ei_github_watchdog.attempts(id,workflow,run_id,status,conclusion)
    values((p_event->>'id')::uuid,p_event->>'workflow',(p_event->>'run')::bigint,p_event->>'status',p_event->>'conclusion')
    on conflict(id) do update set updated_at=now(),run_id=coalesce(excluded.run_id,ei_github_watchdog.attempts.run_id),
      status=excluded.status,conclusion=excluded.conclusion;
  end if;
  if p_result is not null then
    update ei_github_watchdog.checks set result=p_result,finished_at=now() where request_id=rid;
  end if;
  return true;
end $$;
revoke all on function public.ei_watchdog_begin(text), public.ei_watchdog_save(uuid,jsonb,jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function public.ei_watchdog_begin(text), public.ei_watchdog_save(uuid,jsonb,jsonb,jsonb) to service_role;
notify pgrst,'reload schema';
