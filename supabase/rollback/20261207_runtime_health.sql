-- Stop the new monitor only; preserve all diagnostic history and receipts.
select cron.unschedule('ei_runtime_health');
select cron.unschedule('ei_public_application_health');
-- For application rollback, restore only affected files from
-- rollback/audit-20261207-main and redeploy push-dispatch. Nullable receipt_id
-- can remain: the previous dispatcher does not use it. Never delete accounts,
-- subscriptions, events or receipts as part of a rollback.
