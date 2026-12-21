-- Switch clinic creation helper to SECURITY INVOKER backed by an atomic AFTER INSERT trigger
-- Eliminates public SECURITY DEFINER RPC exposure while guaranteeing atomic owner membership,
-- default clinic_settings, and audit_logs on every clinic creation.

grant insert on table public.clinics to authenticated;

create policy "clinics_insert_creator"
  on public.clinics for insert
  to authenticated
  with check (
    (select auth.uid()) = created_by
    and status = 'active'
  );

create or replace function private.handle_new_clinic()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.clinic_members (clinic_id, user_id, role, status)
  values (new.id, new.created_by, 'owner', 'active');

  insert into public.clinic_settings (clinic_id)
  values (new.id);

  insert into public.audit_logs (
    clinic_id,
    actor_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    new.id,
    new.created_by,
    'clinic.created',
    'clinic',
    new.id::text,
    jsonb_build_object('slug', new.slug)
  );

  return new;
end;
$$;

revoke all on function private.handle_new_clinic() from public, anon, authenticated, service_role;

drop trigger if exists on_clinic_created on public.clinics;
create trigger on_clinic_created
  after insert on public.clinics
  for each row
  execute function private.handle_new_clinic();

create or replace function public.create_clinic_with_owner(
  p_name text,
  p_slug text,
  p_email text default null,
  p_phone text default null,
  p_address text default null,
  p_city text default null,
  p_state text default null,
  p_pincode text default null
)
returns public.clinics
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic_id uuid := gen_random_uuid();
  v_clinic public.clinics;
begin
  if v_user_id is null then
    raise exception 'Authentication required to create a clinic'
      using errcode = '42501';
  end if;

  insert into public.clinics (
    id,
    name,
    slug,
    email,
    phone,
    address,
    city,
    state,
    pincode,
    created_by
  )
  values (
    v_clinic_id,
    trim(p_name),
    lower(trim(p_slug)),
    nullif(trim(coalesce(p_email, '')), ''),
    nullif(trim(coalesce(p_phone, '')), ''),
    nullif(trim(coalesce(p_address, '')), ''),
    nullif(trim(coalesce(p_city, '')), ''),
    nullif(trim(coalesce(p_state, '')), ''),
    nullif(trim(coalesce(p_pincode, '')), ''),
    v_user_id
  );

  select *
  into v_clinic
  from public.clinics c
  where c.id = v_clinic_id;

  return v_clinic;
end;
$$;

revoke all on function public.create_clinic_with_owner(
  text, text, text, text, text, text, text, text
) from public, anon;

grant execute on function public.create_clinic_with_owner(
  text, text, text, text, text, text, text, text
) to authenticated, service_role;
