create or replace function public.sync_user_profile_email()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.user_profiles
     set email = coalesce(new.email, '')
   where user_id = new.id
     and email is distinct from coalesce(new.email, '');
  return new;
end;
$$;

revoke all on function public.sync_user_profile_email() from public, anon, authenticated;

drop trigger if exists sync_user_profile_email on auth.users;
create trigger sync_user_profile_email
  after update of email on auth.users
  for each row
  when (old.email is distinct from new.email)
  execute function public.sync_user_profile_email();
