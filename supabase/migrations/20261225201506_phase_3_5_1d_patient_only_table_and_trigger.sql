create table if not exists private.patient_only_accounts (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  created_source text not null default 'online_booking' check (created_source in ('online_booking')),
  created_at timestamptz not null default now()
);

alter table private.patient_only_accounts enable row level security;
revoke all on table private.patient_only_accounts from public, anon, authenticated;

drop policy if exists patient_only_accounts_deny_all on private.patient_only_accounts;
create policy patient_only_accounts_deny_all on private.patient_only_accounts
  as restrictive for all to anon, authenticated using (false) with check (false);

create or replace function private.handle_new_user()
returns trigger language plpgsql security definer set search_path to ''
as $function$
declare
  v_raw_name text := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(new.raw_user_meta_data ->> 'full_name', ''), E'[\x01-\x1F\x7F]+', ' ', 'g'));
  v_prefix text := pg_catalog.btrim(pg_catalog.regexp_replace(split_part(coalesce(new.email, ''), '@', 1), E'[\x01-\x1F\x7F]+', ' ', 'g'));
  v_name text := case when pg_catalog.char_length(v_raw_name) >= 2 then pg_catalog.left(v_raw_name, 100) when pg_catalog.char_length(v_prefix) >= 2 then pg_catalog.left(v_prefix, 100) else 'Patient User' end;
  v_phone text := nullif(pg_catalog.btrim(coalesce(new.phone, new.raw_user_meta_data ->> 'phone', '')), '');
  v_avatar text := nullif(pg_catalog.btrim(coalesce(new.raw_user_meta_data ->> 'avatar_url', '')), '');
begin
  if v_phone is not null and not (pg_catalog.char_length(v_phone) between 7 and 20 and v_phone ~ '^\+?[0-9][0-9\s\-]{5,18}[0-9]$') then v_phone := null; end if;
  if v_avatar is not null and (pg_catalog.char_length(v_avatar) > 2048 or v_avatar ~ E'[\x01-\x1F\x7F]' or v_avatar !~* '^https://[a-z0-9.-]+\.[a-z]{2,63}(?::[0-9]{1,5})?(?:/[^\s<>"''`\\]*)?$') then v_avatar := null; end if;
  insert into public.profiles (id, full_name, phone, avatar_url) values (new.id, v_name, v_phone, v_avatar) on conflict (id) do nothing;
  return new;
end;
$function$;
