alter table public.books_bank_imports
  add column if not exists file_sha256 char(64);

create unique index if not exists books_bank_imports_org_file_sha256_idx
  on public.books_bank_imports (organization_id, file_sha256)
  where file_sha256 is not null and status <> 'failed';
