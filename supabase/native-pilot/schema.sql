-- Isolated, opt-in native Android pilot. No browser subscription changes.
create table public.ei_native_push_devices (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 token text not null unique check (length(token) between 40 and 4096),
 enabled boolean not null default false,
 scope text not null default 'mine' check (scope in ('mine','all')),
 confirmed boolean not null default false,
 daily boolean not null default false,
 before15 boolean not null default false,
 results boolean not null default false,
 withdrawn boolean not null default false,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 expires_at timestamptz not null default now(),
 last_error text
);
create index ei_native_push_devices_user_idx on public.ei_native_push_devices(user_id);
alter table public.ei_native_push_devices enable row level security;
revoke all on public.ei_native_push_devices from public, anon, authenticated;
grant select,insert,update,delete on public.ei_native_push_devices to service_role;
create table public.ei_native_push_deliveries (
 alert_id text not null references public.ei_push_alerts(id) on delete cascade,
 device_id uuid not null references public.ei_native_push_devices(id) on delete cascade,
 state text not null check (state in ('sending','sent','failed','gone','uncertain')),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 primary key(alert_id,device_id)
);
alter table public.ei_native_push_deliveries enable row level security;
revoke all on public.ei_native_push_deliveries from public, anon, authenticated;
grant select,insert,update,delete on public.ei_native_push_deliveries to service_role;
