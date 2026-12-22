alter table public.books_bank_imports
  drop constraint if exists books_bank_imports_storage_key_prefix_check;

alter table public.books_bank_imports
  add constraint books_bank_imports_storage_key_prefix_check
  check (storage_key is null or storage_key like 'books/bank-imports/%');

create or replace function public.send_bank_import_webhook()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  webhook_secret text;
begin
  if new.status <> 'pending' or new.storage_key is null then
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
    url := 'https://us-central1-speshio.cloudfunctions.net/importBankCSV',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Webhook-Secret', webhook_secret
    ),
    body := jsonb_build_object(
      'correlationId', gen_random_uuid()::text,
      'importId', new.id,
      'organizationId', new.organization_id,
      'storageKey', new.storage_key
    ),
    timeout_milliseconds := 10000
  );

  return new;
end;
$$;

revoke all on function public.send_bank_import_webhook() from public;

drop trigger if exists send_bank_import_webhook on public.books_bank_imports;
create trigger send_bank_import_webhook
after insert on public.books_bank_imports
for each row
execute function public.send_bank_import_webhook();
