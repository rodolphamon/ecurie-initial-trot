-- Applied on 2026-12-07; explicit device authorization, no default activation.
alter table public.ei_native_push_devices add column if not exists pilot_authorized_at timestamptz;
comment on column public.ei_native_push_devices.pilot_authorized_at is 'Explicit server-side device approval for the limited native Android race pilot. NULL means no automatic delivery.';
