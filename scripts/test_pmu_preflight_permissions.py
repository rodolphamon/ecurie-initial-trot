"""Exercise the production GRANT/rollback in disposable PostgreSQL, no network.

CI supplies PGTEST_DSN. Refuse an existing application table before any write.
No Supabase key, production mutation, HTTP or notification is used.
"""
import json
import os
from pathlib import Path

import psycopg2

ROOT = Path(__file__).resolve().parents[1]
dsn = os.environ['PGTEST_DSN']
db = psycopg2.connect(dsn)
db.autocommit = True


def sql(query, args=None):
    with db.cursor() as cur:
        cur.execute(query, args)
        return cur.fetchall() if cur.description else []


def denied(query, args=None):
    try:
        sql(query, args)
    except psycopg2.errors.InsufficientPrivilege:
        return
    raise AssertionError('Expected permission denied')


patch = (ROOT / 'supabase/operations/repair_pmu_preflight_permissions.sql').read_text()
rollback = (ROOT / 'supabase/operations/rollback_pmu_preflight_permissions_20261211.sql').read_text()
try:
    assert sql("select to_regclass('public.ei_contributions_engagements')")[0][0] is None
    sql('create role service_role bypassrls; create role anon; create role authenticated')
    sql('''create table public.ei_contributions_engagements (
      cheval_slug text primary key, engagements jsonb not null,
      updated_at timestamptz not null default clock_timestamp(), auteur_id uuid);
      alter table public.ei_contributions_engagements enable row level security;
      create policy fixture_read on public.ei_contributions_engagements
        for select to anon, authenticated using (true);
      grant select on public.ei_contributions_engagements to service_role,anon,authenticated;
      create schema auth;
      grant usage on schema auth to public;
      create function auth.uid() returns uuid language sql as
        $$select '00000000-0000-4000-8000-000000000001'::uuid$$;
    ''')
    sql(rollback)
    sql('''create trigger ei_engagements_horodater before insert or update
      on public.ei_contributions_engagements for each row
      execute function public.ei_horodater_contribution()''')
    original = [{'date': '2026-12-14', 'statut': 'partant', 'course': 'C2',
                 'numero': 2, 'commentaire_manuel': 'Conserver'}]
    insert = '''insert into public.ei_contributions_engagements(cheval_slug,engagements)
                values ('permission-fixture',%s::jsonb) returning updated_at'''
    update = '''update public.ei_contributions_engagements
                set engagements=%s::jsonb, updated_at=clock_timestamp()
                where cheval_slug='permission-fixture' and updated_at=%s
                returning engagements,updated_at'''
    sql('set role service_role')
    denied(insert, (json.dumps(original),))
    denied("update public.ei_contributions_engagements set engagements='[]',updated_at=now() where false")
    sql('reset role')
    print('PASS: existing server INSERT/PATCH permission failures reproduced', flush=True)

    sql(patch)
    sql(patch)  # GRANT is safe to apply again.
    sql('set role service_role')
    stamp = sql(insert, (json.dumps(original),))[0][0]
    assert sql("select auteur_id from public.ei_contributions_engagements")[0][0] is None
    sql('reset role')
    sql("update public.ei_contributions_engagements set auteur_id='00000000-0000-4000-8000-000000000001'")
    sql('set role service_role')
    stamp = sql('select updated_at from public.ei_contributions_engagements')[0][0]
    corrected = [{**original[0], 'course': 'R1C2'}]
    saved = sql(update, (json.dumps(corrected), stamp))
    assert saved[0][0][0]['commentaire_manuel'] == 'Conserver'
    assert saved[0][0][0]['course'] == 'R1C2'
    assert str(sql('select auteur_id from public.ei_contributions_engagements')[0][0]) == '00000000-0000-4000-8000-000000000001'
    assert sql(update, (json.dumps(original), stamp)) == [], 'stale snapshot must not overwrite newer data'
    denied("update public.ei_contributions_engagements set cheval_slug='another' where false")
    denied("update public.ei_contributions_engagements set auteur_id=null where false")
    denied('delete from public.ei_contributions_engagements where false')
    sql('reset role')
    print('PASS: server writes succeed; manual fields and optimistic concurrency preserved', flush=True)

    for role in ['anon', 'authenticated']:
        sql('set role ' + role)
        assert len(sql('select * from public.ei_contributions_engagements')) == 1
        denied(insert, (json.dumps(original),))
        denied("update public.ei_contributions_engagements set engagements='[]' where false")
        sql('reset role')
    assert sql("select relrowsecurity from pg_class where oid='public.ei_contributions_engagements'::regclass")[0][0]
    print('PASS: no client write permission, author change, deletion or RLS weakening', flush=True)

    sql(rollback)
    sql('set role service_role')
    assert len(sql('select * from public.ei_contributions_engagements')) == 1
    denied(insert, (json.dumps(original),))
    denied(update, (json.dumps(original), saved[0][1]))
    sql('reset role')
    print('PASS: rollback restores write denial while preserving reads and data', flush=True)
finally:
    db.close()
