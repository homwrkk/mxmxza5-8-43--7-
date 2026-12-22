create table if not exists public.books_receipts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.books_organizations(id) on delete cascade,
  file_name text not null,
  storage_key text not null check (storage_key like 'books/receipts/%'),
  receipt_url text not null,
  file_sha256 char(64) not null,
  status text not null default 'pending' check (status in ('pending', 'processing', 'ready', 'failed', 'approved')),
  error_message text,
  vendor text,
  receipt_date date,
  currency_code char(3),
  subtotal_amount numeric(20,4) check (subtotal_amount is null or subtotal_amount >= 0),
  tax_amount numeric(20,4) check (tax_amount is null or tax_amount >= 0),
  total_amount numeric(20,4) check (total_amount is null or total_amount > 0),
  model_used text,
  validation_notes text,
  expense_id uuid references public.books_expenses(id) on delete restrict,
  uploaded_by uuid references auth.users(id) on delete set null,
  status_updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create unique index if not exists books_receipts_org_sha256_idx
  on public.books_receipts (organization_id, file_sha256)
  where status <> 'failed';

create index if not exists books_receipts_org_idx on public.books_receipts (organization_id, created_at desc);

alter table public.books_receipts enable row level security;
drop policy if exists books_receipts_member on public.books_receipts;
create policy books_receipts_member on public.books_receipts for all
  using (organization_id in (select public.user_books_organization_ids()))
  with check (organization_id in (select public.user_books_organization_ids()));

create or replace function public.touch_books_receipt_status()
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

drop trigger if exists touch_books_receipt_status on public.books_receipts;
create trigger touch_books_receipt_status
before update on public.books_receipts
for each row
execute function public.touch_books_receipt_status();

create or replace function public.send_receipt_webhook()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  webhook_secret text;
begin
  if new.status <> 'pending' then
    return new;
  end if;

  select decrypted_secret
    into webhook_secret
    from vault.decrypted_secrets
   where name = 'supabase_webhook_secret'
   limit 1;

  if webhook_secret is null or webhook_secret = '' then
    raise exception 'Vault secret supabase_webhook_secret is not configured';
  end if;

  perform net.http_post(
    url := 'https://us-central1-speshio.cloudfunctions.net/processReceipt',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Webhook-Secret', webhook_secret
    ),
    body := jsonb_build_object(
      'correlationId', gen_random_uuid()::text,
      'receiptId', new.id,
      'organizationId', new.organization_id
    ),
    timeout_milliseconds := 10000
  );

  return new;
end;
$$;

revoke all on function public.send_receipt_webhook() from public;

drop trigger if exists send_receipt_webhook on public.books_receipts;
create trigger send_receipt_webhook
after insert on public.books_receipts
for each row
execute function public.send_receipt_webhook();

create or replace function public.fail_stale_books_receipts()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  failed_count integer;
begin
  with failed as (
    update public.books_receipts
       set status = 'failed',
           error_message = 'Receipt reading did not finish. Upload it again.'
     where status in ('pending', 'processing')
       and status_updated_at < now() - interval '10 minutes'
    returning id
  )
  select count(*) into failed_count from failed;

  return failed_count;
end;
$$;

revoke all on function public.fail_stale_books_receipts() from public, anon, authenticated;

select cron.unschedule(jobid)
from cron.job
where jobname = 'books-receipts-stale-recovery';

select cron.schedule(
  'books-receipts-stale-recovery',
  '*/5 * * * *',
  $$select public.fail_stale_books_receipts();$$
);

create or replace function public.approve_books_receipt(
  p_receipt_id uuid,
  p_description text,
  p_expense_date date,
  p_currency_code char(3),
  p_amount numeric,
  p_tax_amount numeric
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  receipt public.books_receipts;
  new_expense_id uuid;
begin
  select * into receipt
    from public.books_receipts
   where id = p_receipt_id
     and organization_id in (select public.user_books_organization_ids())
   for update;

  if not found then
    raise exception 'Receipt not found';
  end if;
  if receipt.status <> 'ready' then
    raise exception 'Receipt is not ready for approval';
  end if;

  insert into public.books_expenses (
    organization_id, description, expense_date, currency_code, amount, tax_amount, receipt_url
  ) values (
    receipt.organization_id, p_description, p_expense_date, p_currency_code, p_amount, p_tax_amount, receipt.receipt_url
  )
  returning id into new_expense_id;

  update public.books_receipts
     set status = 'approved',
         expense_id = new_expense_id
   where id = receipt.id;

  return new_expense_id;
end;
$$;

revoke all on function public.approve_books_receipt(uuid, text, date, char, numeric, numeric) from public, anon;
grant execute on function public.approve_books_receipt(uuid, text, date, char, numeric, numeric) to authenticated;
