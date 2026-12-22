create extension if not exists pg_cron with schema extensions;

alter table public.books_bank_imports
  add column if not exists status_updated_at timestamptz not null default now(),
  add column if not exists duplicate_rows_skipped integer not null default 0 check (duplicate_rows_skipped >= 0);

create or replace function public.touch_books_bank_import_status()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status is distinct from old.status then
    new.status_updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists touch_books_bank_import_status on public.books_bank_imports;
create trigger touch_books_bank_import_status
before update on public.books_bank_imports
for each row
execute function public.touch_books_bank_import_status();

create or replace function public.books_bank_text_key(value text)
returns text
language sql
immutable
set search_path = public
as $$
  select lower(regexp_replace(btrim(coalesce(value, '')), '\s+', ' ', 'g'));
$$;

create index if not exists books_bank_import_rows_dedupe_idx
  on public.books_bank_import_rows (organization_id, transaction_date, amount);

create or replace function public.finalize_books_bank_import(p_import_id uuid, p_organization_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  removed integer;
begin
  -- Serialises finalization per organization so two overlapping statements cannot both count the same prior rows.
  perform pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 0));

  -- A transaction already present in a ready statement is removed once per existing occurrence,
  -- so identical transactions legitimately repeated within one statement are kept.
  with staged as (
    select r.id,
           r.transaction_date,
           r.amount,
           r.currency_code,
           public.books_bank_text_key(r.description) as description_key,
           public.books_bank_text_key(r.reference) as reference_key,
           row_number() over (
             partition by r.transaction_date, r.amount, r.currency_code,
                          public.books_bank_text_key(r.description), public.books_bank_text_key(r.reference)
             order by r.created_at, r.id
           ) as occurrence
      from public.books_bank_import_rows r
     where r.import_id = p_import_id
       and r.organization_id = p_organization_id
  ),
  already_imported as (
    select r.transaction_date,
           r.amount,
           r.currency_code,
           public.books_bank_text_key(r.description) as description_key,
           public.books_bank_text_key(r.reference) as reference_key,
           count(*) as occurrences
      from public.books_bank_import_rows r
      join public.books_bank_imports i
        on i.id = r.import_id
       and i.organization_id = r.organization_id
     where r.organization_id = p_organization_id
       and i.status in ('ready', 'completed')
     group by 1, 2, 3, 4, 5
  ),
  removed_rows as (
    delete from public.books_bank_import_rows r
    using staged s
    left join already_imported a
      on a.transaction_date = s.transaction_date
     and a.amount = s.amount
     and a.currency_code = s.currency_code
     and a.description_key = s.description_key
     and a.reference_key = s.reference_key
    where r.id = s.id
      and s.occurrence <= coalesce(a.occurrences, 0)
    returning r.id
  )
  select count(*) into removed from removed_rows;

  update public.books_bank_imports
     set status = 'ready',
         duplicate_rows_skipped = removed
   where id = p_import_id
     and organization_id = p_organization_id
     and status = 'processing';

  if not found then
    raise exception 'Bank import is no longer processing';
  end if;

  return removed;
end;
$$;

revoke all on function public.finalize_books_bank_import(uuid, uuid) from public, anon, authenticated;
grant execute on function public.finalize_books_bank_import(uuid, uuid) to service_role;

create or replace function public.fail_stale_books_bank_imports()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  failed_count integer;
begin
  -- Pending imports are abandoned after 10 minutes. Processing imports are abandoned after 20 minutes,
  -- which is longer than the 9-minute Firebase function timeout, so a live run cannot be failed here.
  with stale as (
    select id, organization_id, status
      from public.books_bank_imports
     where (status = 'pending' and status_updated_at < now() - interval '10 minutes')
        or (status = 'processing' and status_updated_at < now() - interval '20 minutes')
     for update skip locked
  ),
  cleared as (
    delete from public.books_bank_import_rows r
    using stale s
    where r.import_id = s.id
      and r.organization_id = s.organization_id
  ),
  failed as (
    update public.books_bank_imports i
       set status = 'failed',
           error_message = case
             when s.status = 'pending' then 'The statement was not picked up for processing. Upload it again.'
             else 'Processing did not finish. Upload the statement again.'
           end
      from stale s
     where i.id = s.id
       and i.organization_id = s.organization_id
    returning i.id
  )
  select count(*) into failed_count from failed;

  return failed_count;
end;
$$;

revoke all on function public.fail_stale_books_bank_imports() from public, anon, authenticated;

select cron.unschedule(jobid)
from cron.job
where jobname = 'books-bank-imports-stale-recovery';

select cron.schedule(
  'books-bank-imports-stale-recovery',
  '*/5 * * * *',
  $$select public.fail_stale_books_bank_imports();$$
);
