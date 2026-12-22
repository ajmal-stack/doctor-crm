-- Phase 2.4: Role-Based Access Control & Staff Management
-- Target: clinic_invitations hardening, active clinic+member RLS helpers, owner-only administration,
-- staff directory & atomic invitation/membership RPCs in private schema with public SECURITY INVOKER wrappers.

-- 1. Pre-flight safety guards
do $$
begin
  if exists (
    select 1
    from public.clinic_invitations ci
    where ci.role = 'owner'::public.clinic_role
  ) then
    raise exception 'Aborting Phase 2.4 migration: existing clinic_invitations row has owner role.';
  end if;

  if exists (
    select 1
    from public.clinics c
    where c.status = 'active'::public.clinic_status
      and not exists (
        select 1
        from public.clinic_members cm
        where cm.clinic_id = c.id
          and cm.role = 'owner'::public.clinic_role
          and cm.status = 'active'::public.clinic_member_status
      )
  ) then
    raise exception 'Aborting Phase 2.4 migration: active clinic lacks an active owner.';
  end if;
end $$;

-- 2. Harden public.clinic_invitations schema, defaults, and metadata columns
alter table public.clinic_invitations
  add column if not exists accepted_at timestamptz,
  add column if not exists accepted_by uuid references public.profiles(id) on delete set null,
  add column if not exists revoked_at timestamptz,
  add column if not exists revoked_by uuid references public.profiles(id) on delete set null;

alter table public.clinic_invitations
  alter column expires_at set default (now() + interval '48 hours');

alter table public.clinic_invitations
  drop constraint if exists clinic_invitations_non_owner_role_check,
  drop constraint if exists clinic_invitations_email_lowercase_check,
  drop constraint if exists clinic_invitations_token_hash_sha256_check,
  drop constraint if exists clinic_invitations_status_timestamps_check;

alter table public.clinic_invitations
  add constraint clinic_invitations_non_owner_role_check
    check (role in ('manager', 'doctor', 'receptionist')),
  add constraint clinic_invitations_email_lowercase_check
    check (email = lower(pg_catalog.btrim(email))),
  add constraint clinic_invitations_token_hash_sha256_check
    check (token_hash ~ '^[0-9a-f]{64}$'),
  add constraint clinic_invitations_status_timestamps_check
    check (
      (status <> 'accepted'::public.invitation_status or (accepted_at is not null and accepted_by is not null))
      and (status <> 'revoked'::public.invitation_status or (revoked_at is not null and revoked_by is not null))
    );

-- 3. Enforce BOTH active clinic and active caller membership in RLS helpers
create or replace function private.is_clinic_member(p_clinic_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.clinic_members cm
    join public.clinics c on c.id = cm.clinic_id
    where cm.clinic_id = p_clinic_id
      and cm.user_id = (select auth.uid())
      and cm.status = 'active'::public.clinic_member_status
      and c.status = 'active'::public.clinic_status
  );
$$;

create or replace function private.has_clinic_role(
  p_clinic_id uuid,
  p_roles public.clinic_role[]
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.clinic_members cm
    join public.clinics c on c.id = cm.clinic_id
    where cm.clinic_id = p_clinic_id
      and cm.user_id = (select auth.uid())
      and cm.status = 'active'::public.clinic_member_status
      and cm.role = any(p_roles)
      and c.status = 'active'::public.clinic_status
  );
$$;

create or replace function private.shares_active_clinic(p_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- Restrict direct profile visibility across teammates strictly to active clinic owners and managers
  -- (so staff directory renders active/suspended/inactive member profiles, while doctors and
  -- receptionists cannot query arbitrary teammate contact information directly).
  select exists (
    select 1
    from public.clinic_members me
    join public.clinics c on c.id = me.clinic_id
    join public.clinic_members them on them.clinic_id = me.clinic_id
    where me.user_id = (select auth.uid())
      and me.status = 'active'::public.clinic_member_status
      and me.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role)
      and c.status = 'active'::public.clinic_status
      and them.user_id = p_profile_id
  );
$$;

-- 4. Revoke direct client writes on clinic_members and clinic_invitations; protect token_hash & align RLS
revoke all on table public.clinic_members from public, anon, authenticated;
grant select on table public.clinic_members to authenticated;
grant all on table public.clinic_members to service_role;

revoke all on table public.clinic_invitations from public, anon, authenticated;
grant select (
  id,
  clinic_id,
  invited_by,
  email,
  role,
  status,
  expires_at,
  created_at,
  accepted_at,
  accepted_by,
  revoked_at,
  revoked_by
) on table public.clinic_invitations to authenticated;
grant all on table public.clinic_invitations to service_role;

-- Tighten clinic_members SELECT RLS: own membership row, active owner/manager of active clinic, or platform admin
drop policy if exists "clinic_members_select_same_clinic_or_admin" on public.clinic_members;
drop policy if exists "clinic_members_insert_by_owner_or_manager" on public.clinic_members;
drop policy if exists "clinic_members_update_by_owner_or_manager" on public.clinic_members;
drop policy if exists "clinic_members_delete_by_owner_or_admin" on public.clinic_members;

create policy "clinic_members_select_authorized"
  on public.clinic_members for select
  to authenticated
  using (
    (select auth.uid()) = user_id
    or private.has_clinic_role(clinic_id, array['owner', 'manager']::public.clinic_role[])
    or private.is_platform_admin()
  );

-- Tighten clinic_invitations SELECT RLS strictly to active clinic owner (managers/staff excluded)
drop policy if exists "clinic_invitations_select_owner_or_manager" on public.clinic_invitations;
drop policy if exists "clinic_invitations_insert_owner_or_manager" on public.clinic_invitations;
drop policy if exists "clinic_invitations_update_owner_or_manager" on public.clinic_invitations;
drop policy if exists "clinic_invitations_delete_owner_or_admin" on public.clinic_invitations;

create policy "clinic_invitations_select_owner_only"
  on public.clinic_invitations for select
  to authenticated
  using (
    private.has_clinic_role(clinic_id, array['owner']::public.clinic_role[])
  );

-- Align clinics, clinic_settings, and audit_logs RLS with Phase 2.4 permission matrix
-- (owner-only updates for clinics/settings; platform admin cannot modify clinic records automatically)
drop policy if exists "clinics_update_owner_or_manager_or_admin" on public.clinics;
create policy "clinics_update_owner_only"
  on public.clinics for update
  to authenticated
  using (
    private.has_clinic_role(id, array['owner']::public.clinic_role[])
  )
  with check (
    private.has_clinic_role(id, array['owner']::public.clinic_role[])
  );

drop policy if exists "clinic_settings_update_owner_or_manager_or_admin" on public.clinic_settings;
create policy "clinic_settings_update_owner_only"
  on public.clinic_settings for update
  to authenticated
  using (
    private.has_clinic_role(clinic_id, array['owner']::public.clinic_role[])
  )
  with check (
    private.has_clinic_role(clinic_id, array['owner']::public.clinic_role[])
  );

drop policy if exists "audit_logs_select_clinic_owner_manager_or_admin" on public.audit_logs;
create policy "audit_logs_select_clinic_owner_or_admin"
  on public.audit_logs for select
  to authenticated
  using (
    (
      clinic_id is not null
      and private.has_clinic_role(clinic_id, array['owner']::public.clinic_role[])
    )
    or private.is_platform_admin()
  );

-- 5. Concurrency-safe last active owner invariant triggers on public.clinic_members
create or replace function private.guard_clinic_owner_locks()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role = 'owner'::public.clinic_role and old.status = 'active'::public.clinic_member_status then
    perform pg_advisory_xact_lock(
      pg_catalog.hashtextextended('clinic_owners:' || old.clinic_id::text, 0)
    );
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

revoke all on function private.guard_clinic_owner_locks() from public, anon, authenticated, service_role;

create or replace function private.guard_clinic_owner_invariants()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role = 'owner'::public.clinic_role and old.status = 'active'::public.clinic_member_status then
    perform pg_advisory_xact_lock(
      pg_catalog.hashtextextended('clinic_owners:' || old.clinic_id::text, 0)
    );

    if (
      tg_op = 'DELETE'
      or new.role is distinct from 'owner'::public.clinic_role
      or new.status is distinct from 'active'::public.clinic_member_status
    ) then
      -- Only enforce while parent clinic still exists so legitimate DELETE FROM public.clinics cascades succeed
      if exists (
        select 1
        from public.clinics c
        where c.id = old.clinic_id
      ) and not exists (
        select 1
        from public.clinic_members cm
        where cm.clinic_id = old.clinic_id
          and cm.role = 'owner'::public.clinic_role
          and cm.status = 'active'::public.clinic_member_status
      ) then
        raise exception 'Clinic must retain at least one active owner'
          using errcode = 'P0001';
      end if;
    end if;
  end if;

  return null;
end;
$$;

revoke all on function private.guard_clinic_owner_invariants() from public, anon, authenticated, service_role;

drop trigger if exists guard_clinic_owner_before on public.clinic_members;
create trigger guard_clinic_owner_before
  before update of role, status or delete on public.clinic_members
  for each row
  execute function private.guard_clinic_owner_locks();

drop trigger if exists guard_clinic_owner_after on public.clinic_members;
create trigger guard_clinic_owner_after
  after update of role, status or delete on public.clinic_members
  for each row
  execute function private.guard_clinic_owner_invariants();

-- 6. Staff Directory & Invitation / Membership Private Security Definer Implementations
-- Strict monotonic lock order across all RPCs:
--   1) public.clinics (FOR SHARE)
--   2) pg_advisory_xact_lock ('invite:' || clinic_id || ':' || email  OR  'clinic_owners:' || clinic_id)
--   3) public.clinic_members (ordered by id / inviter FOR SHARE before target FOR UPDATE)
--   4) public.clinic_invitations (FOR UPDATE)

create or replace function private.get_clinic_staff_directory(p_clinic_id uuid)
returns table (
  membership_id uuid,
  clinic_id uuid,
  user_id uuid,
  full_name text,
  email text,
  phone text,
  avatar_url text,
  role public.clinic_role,
  status public.clinic_member_status,
  joined_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if not private.has_clinic_role(p_clinic_id, array['owner', 'manager']::public.clinic_role[]) then
    raise exception 'You are not authorized to view this clinic staff directory'
      using errcode = '42501';
  end if;

  return query
  select
    cm.id as membership_id,
    cm.clinic_id,
    cm.user_id,
    p.full_name,
    u.email::text,
    p.phone,
    p.avatar_url,
    cm.role,
    cm.status,
    cm.created_at as joined_at,
    cm.updated_at
  from public.clinic_members cm
  join public.profiles p on p.id = cm.user_id
  join auth.users u on u.id = cm.user_id
  where cm.clinic_id = p_clinic_id
  order by
    case cm.role
      when 'owner'::public.clinic_role then 1
      when 'manager'::public.clinic_role then 2
      when 'doctor'::public.clinic_role then 3
      when 'receptionist'::public.clinic_role then 4
    end,
    cm.created_at asc;
end;
$$;

revoke all on function private.get_clinic_staff_directory(uuid) from public, anon;
grant execute on function private.get_clinic_staff_directory(uuid) to authenticated, service_role;

create or replace function private.create_clinic_invitation(
  p_clinic_id uuid,
  p_email text,
  p_role public.clinic_role,
  p_token_hash text,
  p_expires_in_hours integer default 48
)
returns table (
  id uuid,
  clinic_id uuid,
  email text,
  role public.clinic_role,
  status public.invitation_status,
  expires_at timestamptz,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email text := lower(pg_catalog.btrim(coalesce(p_email, '')));
  v_token_hash text := lower(pg_catalog.btrim(coalesce(p_token_hash, '')));
  v_clinic public.clinics;
  v_owner_member public.clinic_members;
  v_existing_member public.clinic_members;
  v_invite public.clinic_invitations;
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if not exists (
    select 1
    from auth.users u
    where u.id = v_user_id
      and u.email_confirmed_at is not null
  ) then
    raise exception 'Verified email is required to invite staff'
      using errcode = '42501';
  end if;

  if p_clinic_id is null then
    raise exception 'Clinic identifier is required'
      using errcode = '22023';
  end if;

  if v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' or pg_catalog.char_length(v_email) > 254 then
    raise exception 'Invalid invitation email address'
      using errcode = '22023';
  end if;

  if p_role is null or p_role not in ('manager', 'doctor', 'receptionist') then
    raise exception 'Invitations may only assign manager, doctor, or receptionist roles'
      using errcode = '22023';
  end if;

  if v_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid invitation token hash'
      using errcode = '22023';
  end if;

  if p_expires_in_hours is null or p_expires_in_hours < 1 or p_expires_in_hours > 168 then
    raise exception 'Invitation expiration must be between 1 and 168 hours'
      using errcode = '22023';
  end if;

  -- Lock order Level 1: clinics FOR SHARE
  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable for staff invitations'
      using errcode = '42501';
  end if;

  -- Lock order Level 2: per-(clinic, email) advisory lock
  perform pg_advisory_xact_lock(
    pg_catalog.hashtextextended('invite:' || p_clinic_id::text || ':' || v_email, 0)
  );

  -- Lock order Level 3: caller active owner membership FOR SHARE
  select *
  into v_owner_member
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
  for share;

  if not found
     or v_owner_member.role is distinct from 'owner'::public.clinic_role
     or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
    raise exception 'Only active clinic owners can invite staff'
      using errcode = '42501';
  end if;

  -- Reject if invited email already has any membership (active, suspended, or inactive)
  select cm.*
  into v_existing_member
  from auth.users u
  join public.clinic_members cm on cm.user_id = u.id
  where lower(u.email) = v_email
    and cm.clinic_id = p_clinic_id
  for share;

  if found then
    if v_existing_member.status = 'suspended'::public.clinic_member_status then
      raise exception 'This user has a suspended membership in this clinic and cannot be re-invited'
        using errcode = 'P0001';
    elsif v_existing_member.status = 'inactive'::public.clinic_member_status then
      raise exception 'This user has an inactive membership record in this clinic'
        using errcode = 'P0001';
    else
      raise exception 'This email already belongs to an active member of this clinic'
        using errcode = '23505';
    end if;
  end if;

  -- Lock order Level 4: expire overdue pending invitations before checking duplicate pending
  update public.clinic_invitations ci
  set status = 'expired'::public.invitation_status
  where ci.clinic_id = p_clinic_id
    and lower(ci.email) = v_email
    and ci.status = 'pending'::public.invitation_status
    and ci.expires_at <= now();

  if exists (
    select 1
    from public.clinic_invitations ci
    where ci.clinic_id = p_clinic_id
      and lower(ci.email) = v_email
      and ci.status = 'pending'::public.invitation_status
  ) then
    raise exception 'A pending invitation already exists for this email address'
      using errcode = '23505';
  end if;

  insert into public.clinic_invitations (
    clinic_id,
    invited_by,
    email,
    role,
    token_hash,
    status,
    expires_at
  )
  values (
    p_clinic_id,
    v_user_id,
    v_email,
    p_role,
    v_token_hash,
    'pending'::public.invitation_status,
    now() + pg_catalog.make_interval(hours => p_expires_in_hours)
  )
  returning * into v_invite;

  insert into public.audit_logs (
    clinic_id,
    actor_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    p_clinic_id,
    v_user_id,
    'staff.invited',
    'clinic_invitation',
    v_invite.id::text,
    jsonb_build_object(
      'invited_email', v_invite.email,
      'role', v_invite.role,
      'expires_at', v_invite.expires_at
    )
  );

  return query
  select
    v_invite.id,
    v_invite.clinic_id,
    v_invite.email,
    v_invite.role,
    v_invite.status,
    v_invite.expires_at,
    v_invite.created_at;
end;
$$;

revoke all on function private.create_clinic_invitation(uuid, text, public.clinic_role, text, integer) from public, anon;
grant execute on function private.create_clinic_invitation(uuid, text, public.clinic_role, text, integer) to authenticated, service_role;

create or replace function private.revoke_clinic_invitation(p_invitation_id uuid)
returns table (
  id uuid,
  clinic_id uuid,
  email text,
  role public.clinic_role,
  status public.invitation_status,
  revoked_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic_id uuid;
  v_invite_email text;
  v_clinic public.clinics;
  v_owner_member public.clinic_members;
  v_invite public.clinic_invitations;
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if p_invitation_id is null then
    raise exception 'Invitation identifier is required'
      using errcode = '22023';
  end if;

  select ci.clinic_id, ci.email
  into v_clinic_id, v_invite_email
  from public.clinic_invitations ci
  where ci.id = p_invitation_id;

  if not found then
    raise exception 'Invitation not found'
      using errcode = '42501';
  end if;

  -- Lock order Level 1
  select *
  into v_clinic
  from public.clinics c
  where c.id = v_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable'
      using errcode = '42501';
  end if;

  -- Lock order Level 2
  perform pg_advisory_xact_lock(
    pg_catalog.hashtextextended('invite:' || v_clinic_id::text || ':' || v_invite_email, 0)
  );

  -- Lock order Level 3
  select *
  into v_owner_member
  from public.clinic_members cm
  where cm.clinic_id = v_clinic_id
    and cm.user_id = v_user_id
  for share;

  if not found
     or v_owner_member.role is distinct from 'owner'::public.clinic_role
     or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
    raise exception 'Only active clinic owners can revoke invitations'
      using errcode = '42501';
  end if;

  -- Lock order Level 4
  select *
  into v_invite
  from public.clinic_invitations ci
  where ci.id = p_invitation_id
  for update;

  if not found or v_invite.status is distinct from 'pending'::public.invitation_status then
    raise exception 'Only pending invitations can be revoked'
      using errcode = 'P0001';
  end if;

  update public.clinic_invitations ci
  set
    status = 'revoked'::public.invitation_status,
    revoked_at = now(),
    revoked_by = v_user_id
  where ci.id = v_invite.id
  returning * into v_invite;

  insert into public.audit_logs (
    clinic_id,
    actor_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    v_clinic_id,
    v_user_id,
    'staff.invitation_revoked',
    'clinic_invitation',
    v_invite.id::text,
    jsonb_build_object(
      'invited_email', v_invite.email,
      'role', v_invite.role,
      'previous_status', 'pending'
    )
  );

  return query
  select
    v_invite.id,
    v_invite.clinic_id,
    v_invite.email,
    v_invite.role,
    v_invite.status,
    v_invite.revoked_at;
end;
$$;

revoke all on function private.revoke_clinic_invitation(uuid) from public, anon;
grant execute on function private.revoke_clinic_invitation(uuid) to authenticated, service_role;

create or replace function private.regenerate_clinic_invitation(
  p_invitation_id uuid,
  p_new_token_hash text,
  p_expires_in_hours integer default 48
)
returns table (
  id uuid,
  clinic_id uuid,
  email text,
  role public.clinic_role,
  status public.invitation_status,
  expires_at timestamptz,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_token_hash text := lower(pg_catalog.btrim(coalesce(p_new_token_hash, '')));
  v_clinic_id uuid;
  v_invite_email text;
  v_clinic public.clinics;
  v_owner_member public.clinic_members;
  v_old_invite public.clinic_invitations;
  v_new_invite public.clinic_invitations;
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if p_invitation_id is null then
    raise exception 'Invitation identifier is required'
      using errcode = '22023';
  end if;

  if v_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid replacement token hash'
      using errcode = '22023';
  end if;

  if p_expires_in_hours is null or p_expires_in_hours < 1 or p_expires_in_hours > 168 then
    raise exception 'Invitation expiration must be between 1 and 168 hours'
      using errcode = '22023';
  end if;

  select ci.clinic_id, ci.email
  into v_clinic_id, v_invite_email
  from public.clinic_invitations ci
  where ci.id = p_invitation_id;

  if not found then
    raise exception 'Invitation not found'
      using errcode = '42501';
  end if;

  -- Lock order Level 1
  select *
  into v_clinic
  from public.clinics c
  where c.id = v_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable'
      using errcode = '42501';
  end if;

  -- Lock order Level 2
  perform pg_advisory_xact_lock(
    pg_catalog.hashtextextended('invite:' || v_clinic_id::text || ':' || v_invite_email, 0)
  );

  -- Lock order Level 3
  select *
  into v_owner_member
  from public.clinic_members cm
  where cm.clinic_id = v_clinic_id
    and cm.user_id = v_user_id
  for share;

  if not found
     or v_owner_member.role is distinct from 'owner'::public.clinic_role
     or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
    raise exception 'Only active clinic owners can regenerate invitations'
      using errcode = '42501';
  end if;

  if exists (
    select 1
    from auth.users u
    join public.clinic_members cm on cm.user_id = u.id
    where lower(u.email) = v_invite_email
      and cm.clinic_id = v_clinic_id
  ) then
    raise exception 'Cannot regenerate invitation because this user already has a membership record in this clinic'
      using errcode = 'P0001';
  end if;

  -- Lock order Level 4
  select *
  into v_old_invite
  from public.clinic_invitations ci
  where ci.id = p_invitation_id
  for update;

  if not found or v_old_invite.status is distinct from 'pending'::public.invitation_status then
    raise exception 'Only pending invitations can be regenerated'
      using errcode = 'P0001';
  end if;

  if v_old_invite.role not in ('manager', 'doctor', 'receptionist') then
    raise exception 'Invalid invitation role'
      using errcode = '22023';
  end if;

  update public.clinic_invitations ci
  set
    status = 'revoked'::public.invitation_status,
    revoked_at = now(),
    revoked_by = v_user_id
  where ci.id = v_old_invite.id;

  insert into public.clinic_invitations (
    clinic_id,
    invited_by,
    email,
    role,
    token_hash,
    status,
    expires_at
  )
  values (
    v_clinic_id,
    v_user_id,
    v_old_invite.email,
    v_old_invite.role,
    v_token_hash,
    'pending'::public.invitation_status,
    now() + pg_catalog.make_interval(hours => p_expires_in_hours)
  )
  returning * into v_new_invite;

  insert into public.audit_logs (
    clinic_id,
    actor_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    v_clinic_id,
    v_user_id,
    'staff.invitation_regenerated',
    'clinic_invitation',
    v_new_invite.id::text,
    jsonb_build_object(
      'previous_invitation_id', v_old_invite.id,
      'new_invitation_id', v_new_invite.id,
      'invited_email', v_new_invite.email,
      'role', v_new_invite.role,
      'expires_at', v_new_invite.expires_at
    )
  );

  return query
  select
    v_new_invite.id,
    v_new_invite.clinic_id,
    v_new_invite.email,
    v_new_invite.role,
    v_new_invite.status,
    v_new_invite.expires_at,
    v_new_invite.created_at;
end;
$$;

revoke all on function private.regenerate_clinic_invitation(uuid, text, integer) from public, anon;
grant execute on function private.regenerate_clinic_invitation(uuid, text, integer) to authenticated, service_role;

create or replace function private.inspect_clinic_invitation(p_token_hash text)
returns table (
  invitation_state text,
  clinic_name text,
  clinic_slug text,
  role public.clinic_role,
  expires_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_auth_email text;
  v_email_confirmed boolean := false;
  v_token_hash text := lower(pg_catalog.btrim(coalesce(p_token_hash, '')));
  v_invite public.clinic_invitations;
  v_clinic public.clinics;
  v_inviter_active boolean := false;
  v_existing_member public.clinic_members;
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  select lower(pg_catalog.btrim(coalesce(u.email, ''))), (u.email_confirmed_at is not null)
  into v_auth_email, v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not v_email_confirmed then
    raise exception 'Verified email is required'
      using errcode = '42501';
  end if;

  if v_token_hash !~ '^[0-9a-f]{64}$' then
    return query select 'invalid'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  select *
  into v_invite
  from public.clinic_invitations ci
  where ci.token_hash = v_token_hash;

  if not found then
    return query select 'invalid'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  -- Never disclose clinic or role metadata if signed-in user email does not match invited email
  if v_auth_email is distinct from v_invite.email then
    return query select 'email_mismatch'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  if v_invite.status = 'revoked'::public.invitation_status then
    return query select 'revoked'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  if v_invite.status = 'accepted'::public.invitation_status then
    return query select 'accepted'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  if v_invite.status = 'expired'::public.invitation_status or v_invite.expires_at <= now() then
    return query select 'expired'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = v_invite.clinic_id;

  select exists (
    select 1
    from public.clinic_members cm
    where cm.clinic_id = v_invite.clinic_id
      and cm.user_id = v_invite.invited_by
      and cm.role = 'owner'::public.clinic_role
      and cm.status = 'active'::public.clinic_member_status
  )
  into v_inviter_active;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status or not v_inviter_active then
    return query select 'clinic_unavailable'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  select *
  into v_existing_member
  from public.clinic_members cm
  where cm.clinic_id = v_invite.clinic_id
    and cm.user_id = v_user_id;

  if found then
    if v_existing_member.status = 'active'::public.clinic_member_status then
      return query select 'already_member'::text, v_clinic.name, v_clinic.slug, v_existing_member.role, v_invite.expires_at;
    else
      return query select 'restricted_member'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    end if;
    return;
  end if;

  return query select 'valid'::text, v_clinic.name, v_clinic.slug, v_invite.role, v_invite.expires_at;
end;
$$;

revoke all on function private.inspect_clinic_invitation(text) from public, anon;
grant execute on function private.inspect_clinic_invitation(text) to authenticated, service_role;

create or replace function private.accept_clinic_invitation(p_token_hash text)
returns table (
  membership_id uuid,
  clinic_id uuid,
  clinic_name text,
  clinic_slug text,
  role public.clinic_role,
  status public.clinic_member_status
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_auth_email text;
  v_email_confirmed boolean := false;
  v_token_hash text := lower(pg_catalog.btrim(coalesce(p_token_hash, '')));
  v_invite_id uuid;
  v_clinic_id uuid;
  v_invite_email text;
  v_clinic public.clinics;
  v_inviter_member public.clinic_members;
  v_invite public.clinic_invitations;
  v_existing_member public.clinic_members;
  v_new_member public.clinic_members;
begin
  if v_user_id is null then
    raise exception 'Authentication required to accept an invitation'
      using errcode = '42501';
  end if;

  select lower(pg_catalog.btrim(coalesce(u.email, ''))), (u.email_confirmed_at is not null)
  into v_auth_email, v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not found or not v_email_confirmed or v_auth_email = '' then
    raise exception 'Verified email is required to accept an invitation'
      using errcode = '42501';
  end if;

  if not exists (select 1 from public.profiles p where p.id = v_user_id) then
    raise exception 'User profile must exist before accepting an invitation'
      using errcode = '23503';
  end if;

  if v_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invitation link is invalid'
      using errcode = '22023';
  end if;

  select ci.id, ci.clinic_id, ci.email
  into v_invite_id, v_clinic_id, v_invite_email
  from public.clinic_invitations ci
  where ci.token_hash = v_token_hash;

  if not found then
    raise exception 'Invitation link is invalid or unavailable'
      using errcode = 'P0002';
  end if;

  -- Lock order Level 1: clinics FOR SHARE
  select *
  into v_clinic
  from public.clinics c
  where c.id = v_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'This clinic is not currently active'
      using errcode = '42501';
  end if;

  -- Lock order Level 2: per-(clinic, email) advisory lock
  perform pg_advisory_xact_lock(
    pg_catalog.hashtextextended('invite:' || v_clinic_id::text || ':' || v_invite_email, 0)
  );

  -- Lock order Level 3: lock inviter membership FOR SHARE and verify active owner eligibility
  select *
  into v_inviter_member
  from public.clinic_members cm
  where cm.clinic_id = v_clinic_id
    and cm.user_id = (
      select ci.invited_by
      from public.clinic_invitations ci
      where ci.id = v_invite_id
    )
  for share;

  -- Lock order Level 4: lock invitation row FOR UPDATE
  select *
  into v_invite
  from public.clinic_invitations ci
  where ci.id = v_invite_id
  for update;

  if not found then
    raise exception 'Invitation link is invalid or unavailable'
      using errcode = 'P0002';
  end if;

  if v_auth_email is distinct from v_invite.email then
    raise exception 'Your signed-in email address does not match this invitation'
      using errcode = '42501';
  end if;

  if v_invite.status = 'revoked'::public.invitation_status then
    raise exception 'This invitation has been revoked'
      using errcode = 'P0001';
  end if;

  if v_invite.status = 'accepted'::public.invitation_status then
    raise exception 'This invitation has already been accepted'
      using errcode = 'P0001';
  end if;

  if v_invite.status = 'expired'::public.invitation_status or v_invite.expires_at <= now() then
    raise exception 'This invitation has expired'
      using errcode = 'P0001';
  end if;

  if v_inviter_member.id is null
     or v_inviter_member.role is distinct from 'owner'::public.clinic_role
     or v_inviter_member.status is distinct from 'active'::public.clinic_member_status then
    raise exception 'This invitation is no longer valid because the inviting clinic owner is not active'
      using errcode = '42501';
  end if;

  if v_invite.role not in ('manager', 'doctor', 'receptionist') then
    raise exception 'Invalid invitation role'
      using errcode = '22023';
  end if;

  select *
  into v_existing_member
  from public.clinic_members cm
  where cm.clinic_id = v_clinic_id
    and cm.user_id = v_user_id
  for update;

  if found then
    if v_existing_member.status = 'suspended'::public.clinic_member_status then
      raise exception 'Suspended memberships cannot be reactivated through an invitation'
        using errcode = '42501';
    elsif v_existing_member.status = 'inactive'::public.clinic_member_status then
      raise exception 'Deactivated memberships cannot be automatically reactivated through an invitation'
        using errcode = '42501';
    else
      raise exception 'You are already an active member of this clinic'
        using errcode = '23505';
    end if;
  end if;

  insert into public.clinic_members (
    clinic_id,
    user_id,
    role,
    status
  )
  values (
    v_clinic_id,
    v_user_id,
    v_invite.role,
    'active'::public.clinic_member_status
  )
  returning * into v_new_member;

  update public.clinic_invitations ci
  set
    status = 'accepted'::public.invitation_status,
    accepted_at = now(),
    accepted_by = v_user_id
  where ci.id = v_invite.id;

  insert into public.audit_logs (
    clinic_id,
    actor_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    v_clinic_id,
    v_user_id,
    'staff.invitation_accepted',
    'clinic_member',
    v_new_member.id::text,
    jsonb_build_object(
      'invitation_id', v_invite.id,
      'role', v_new_member.role
    )
  );

  return query
  select
    v_new_member.id,
    v_clinic.id,
    v_clinic.name,
    v_clinic.slug,
    v_new_member.role,
    v_new_member.status;
end;
$$;

revoke all on function private.accept_clinic_invitation(text) from public, anon;
grant execute on function private.accept_clinic_invitation(text) to authenticated, service_role;

create or replace function private.update_clinic_member_role(
  p_membership_id uuid,
  p_new_role public.clinic_role
)
returns table (
  id uuid,
  clinic_id uuid,
  user_id uuid,
  role public.clinic_role,
  status public.clinic_member_status,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic_id uuid;
  v_clinic public.clinics;
  v_owner_member public.clinic_members;
  v_target public.clinic_members;
  v_old_role public.clinic_role;
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if p_membership_id is null or p_new_role is null then
    raise exception 'Membership ID and role are required'
      using errcode = '22023';
  end if;

  if p_new_role not in ('manager', 'doctor', 'receptionist') then
    raise exception 'Staff role updates cannot assign the owner role'
      using errcode = '22023';
  end if;

  select cm.clinic_id
  into v_clinic_id
  from public.clinic_members cm
  where cm.id = p_membership_id;

  if not found then
    raise exception 'Staff membership not found'
      using errcode = '42501';
  end if;

  -- Lock order Level 1
  select *
  into v_clinic
  from public.clinics c
  where c.id = v_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable for membership management'
      using errcode = '42501';
  end if;

  -- Lock order Level 2
  perform pg_advisory_xact_lock(
    pg_catalog.hashtextextended('clinic_owners:' || v_clinic_id::text, 0)
  );

  -- Lock order Level 3 (lock owner membership FOR SHARE, then target membership FOR UPDATE)
  select *
  into v_owner_member
  from public.clinic_members cm
  where cm.clinic_id = v_clinic_id
    and cm.user_id = v_user_id
  for share;

  if not found
     or v_owner_member.role is distinct from 'owner'::public.clinic_role
     or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
    raise exception 'Only active clinic owners can change staff roles'
      using errcode = '42501';
  end if;

  select *
  into v_target
  from public.clinic_members cm
  where cm.id = p_membership_id
    and cm.clinic_id = v_clinic_id
  for update;

  if not found then
    raise exception 'Staff membership not found'
      using errcode = '42501';
  end if;

  if v_target.user_id = v_user_id then
    raise exception 'You cannot change your own clinic role'
      using errcode = '42501';
  end if;

  if v_target.role = 'owner'::public.clinic_role then
    raise exception 'Clinic owner roles cannot be modified through staff management'
      using errcode = '42501';
  end if;

  if v_target.status is distinct from 'active'::public.clinic_member_status then
    raise exception 'Only active staff memberships can have their role updated'
      using errcode = 'P0001';
  end if;

  if v_target.role = p_new_role then
    raise exception 'Staff member already holds the selected role'
      using errcode = '22023';
  end if;

  v_old_role := v_target.role;

  update public.clinic_members cm
  set role = p_new_role
  where cm.id = v_target.id
  returning * into v_target;

  insert into public.audit_logs (
    clinic_id,
    actor_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    v_clinic_id,
    v_user_id,
    'staff.role_updated',
    'clinic_member',
    v_target.id::text,
    jsonb_build_object(
      'target_user_id', v_target.user_id,
      'old_role', v_old_role,
      'new_role', v_target.role
    )
  );

  return query
  select
    v_target.id,
    v_target.clinic_id,
    v_target.user_id,
    v_target.role,
    v_target.status,
    v_target.updated_at;
end;
$$;

revoke all on function private.update_clinic_member_role(uuid, public.clinic_role) from public, anon;
grant execute on function private.update_clinic_member_role(uuid, public.clinic_role) to authenticated, service_role;

create or replace function private.update_clinic_member_status(
  p_membership_id uuid,
  p_new_status public.clinic_member_status
)
returns table (
  id uuid,
  clinic_id uuid,
  user_id uuid,
  role public.clinic_role,
  status public.clinic_member_status,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic_id uuid;
  v_clinic public.clinics;
  v_owner_member public.clinic_members;
  v_target public.clinic_members;
  v_old_status public.clinic_member_status;
  v_audit_action text;
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if p_membership_id is null or p_new_status is null then
    raise exception 'Membership ID and status are required'
      using errcode = '22023';
  end if;

  select cm.clinic_id
  into v_clinic_id
  from public.clinic_members cm
  where cm.id = p_membership_id;

  if not found then
    raise exception 'Staff membership not found'
      using errcode = '42501';
  end if;

  -- Lock order Level 1
  select *
  into v_clinic
  from public.clinics c
  where c.id = v_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable for membership management'
      using errcode = '42501';
  end if;

  -- Lock order Level 2
  perform pg_advisory_xact_lock(
    pg_catalog.hashtextextended('clinic_owners:' || v_clinic_id::text, 0)
  );

  -- Lock order Level 3
  select *
  into v_owner_member
  from public.clinic_members cm
  where cm.clinic_id = v_clinic_id
    and cm.user_id = v_user_id
  for share;

  if not found
     or v_owner_member.role is distinct from 'owner'::public.clinic_role
     or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
    raise exception 'Only active clinic owners can change staff membership statuses'
      using errcode = '42501';
  end if;

  select *
  into v_target
  from public.clinic_members cm
  where cm.id = p_membership_id
    and cm.clinic_id = v_clinic_id
  for update;

  if not found then
    raise exception 'Staff membership not found'
      using errcode = '42501';
  end if;

  if v_target.user_id = v_user_id then
    raise exception 'You cannot change your own clinic membership status'
      using errcode = '42501';
  end if;

  if v_target.role = 'owner'::public.clinic_role then
    raise exception 'Clinic owner memberships cannot be modified or removed through staff management'
      using errcode = '42501';
  end if;

  v_old_status := v_target.status;

  if v_old_status = p_new_status then
    raise exception 'Staff member already has the selected membership status'
      using errcode = '22023';
  end if;

  if v_old_status = 'inactive'::public.clinic_member_status then
    raise exception 'Deactivated memberships cannot be restored in the current workflow'
      using errcode = 'P0001';
  end if;

  if v_old_status = 'active'::public.clinic_member_status and p_new_status = 'suspended'::public.clinic_member_status then
    v_audit_action := 'staff.suspended';
  elsif v_old_status = 'suspended'::public.clinic_member_status and p_new_status = 'active'::public.clinic_member_status then
    v_audit_action := 'staff.reactivated';
  elsif p_new_status = 'inactive'::public.clinic_member_status then
    v_audit_action := 'staff.deactivated';
  else
    raise exception 'Unsupported membership status transition'
      using errcode = '22023';
  end if;

  update public.clinic_members cm
  set status = p_new_status
  where cm.id = v_target.id
  returning * into v_target;

  insert into public.audit_logs (
    clinic_id,
    actor_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    v_clinic_id,
    v_user_id,
    v_audit_action,
    'clinic_member',
    v_target.id::text,
    jsonb_build_object(
      'target_user_id', v_target.user_id,
      'role', v_target.role,
      'old_status', v_old_status,
      'new_status', v_target.status
    )
  );

  return query
  select
    v_target.id,
    v_target.clinic_id,
    v_target.user_id,
    v_target.role,
    v_target.status,
    v_target.updated_at;
end;
$$;

revoke all on function private.update_clinic_member_status(uuid, public.clinic_member_status) from public, anon;
grant execute on function private.update_clinic_member_status(uuid, public.clinic_member_status) to authenticated, service_role;

-- 7. Thin public SECURITY INVOKER RPC wrappers (zero SECURITY DEFINER in public schema)
create or replace function public.get_clinic_staff_directory(p_clinic_id uuid)
returns table (
  membership_id uuid,
  clinic_id uuid,
  user_id uuid,
  full_name text,
  email text,
  phone text,
  avatar_url text,
  role public.clinic_role,
  status public.clinic_member_status,
  joined_at timestamptz,
  updated_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.get_clinic_staff_directory(p_clinic_id);
$$;

revoke all on function public.get_clinic_staff_directory(uuid) from public, anon;
grant execute on function public.get_clinic_staff_directory(uuid) to authenticated, service_role;

create or replace function public.create_clinic_invitation(
  p_clinic_id uuid,
  p_email text,
  p_role public.clinic_role,
  p_token_hash text,
  p_expires_in_hours integer default 48
)
returns table (
  id uuid,
  clinic_id uuid,
  email text,
  role public.clinic_role,
  status public.invitation_status,
  expires_at timestamptz,
  created_at timestamptz
)
language sql
security invoker
set search_path = ''
as $$
  select * from private.create_clinic_invitation(
    p_clinic_id,
    p_email,
    p_role,
    p_token_hash,
    p_expires_in_hours
  );
$$;

revoke all on function public.create_clinic_invitation(uuid, text, public.clinic_role, text, integer) from public, anon;
grant execute on function public.create_clinic_invitation(uuid, text, public.clinic_role, text, integer) to authenticated, service_role;

create or replace function public.revoke_clinic_invitation(p_invitation_id uuid)
returns table (
  id uuid,
  clinic_id uuid,
  email text,
  role public.clinic_role,
  status public.invitation_status,
  revoked_at timestamptz
)
language sql
security invoker
set search_path = ''
as $$
  select * from private.revoke_clinic_invitation(p_invitation_id);
$$;

revoke all on function public.revoke_clinic_invitation(uuid) from public, anon;
grant execute on function public.revoke_clinic_invitation(uuid) to authenticated, service_role;

create or replace function public.regenerate_clinic_invitation(
  p_invitation_id uuid,
  p_new_token_hash text,
  p_expires_in_hours integer default 48
)
returns table (
  id uuid,
  clinic_id uuid,
  email text,
  role public.clinic_role,
  status public.invitation_status,
  expires_at timestamptz,
  created_at timestamptz
)
language sql
security invoker
set search_path = ''
as $$
  select * from private.regenerate_clinic_invitation(
    p_invitation_id,
    p_new_token_hash,
    p_expires_in_hours
  );
$$;

revoke all on function public.regenerate_clinic_invitation(uuid, text, integer) from public, anon;
grant execute on function public.regenerate_clinic_invitation(uuid, text, integer) to authenticated, service_role;

create or replace function public.inspect_clinic_invitation(p_token_hash text)
returns table (
  invitation_state text,
  clinic_name text,
  clinic_slug text,
  role public.clinic_role,
  expires_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.inspect_clinic_invitation(p_token_hash);
$$;

revoke all on function public.inspect_clinic_invitation(text) from public, anon;
grant execute on function public.inspect_clinic_invitation(text) to authenticated, service_role;

create or replace function public.accept_clinic_invitation(p_token_hash text)
returns table (
  membership_id uuid,
  clinic_id uuid,
  clinic_name text,
  clinic_slug text,
  role public.clinic_role,
  status public.clinic_member_status
)
language sql
security invoker
set search_path = ''
as $$
  select * from private.accept_clinic_invitation(p_token_hash);
$$;

revoke all on function public.accept_clinic_invitation(text) from public, anon;
grant execute on function public.accept_clinic_invitation(text) to authenticated, service_role;

create or replace function public.update_clinic_member_role(
  p_membership_id uuid,
  p_new_role public.clinic_role
)
returns table (
  id uuid,
  clinic_id uuid,
  user_id uuid,
  role public.clinic_role,
  status public.clinic_member_status,
  updated_at timestamptz
)
language sql
security invoker
set search_path = ''
as $$
  select * from private.update_clinic_member_role(p_membership_id, p_new_role);
$$;

revoke all on function public.update_clinic_member_role(uuid, public.clinic_role) from public, anon;
grant execute on function public.update_clinic_member_role(uuid, public.clinic_role) to authenticated, service_role;

create or replace function public.update_clinic_member_status(
  p_membership_id uuid,
  p_new_status public.clinic_member_status
)
returns table (
  id uuid,
  clinic_id uuid,
  user_id uuid,
  role public.clinic_role,
  status public.clinic_member_status,
  updated_at timestamptz
)
language sql
security invoker
set search_path = ''
as $$
  select * from private.update_clinic_member_status(p_membership_id, p_new_status);
$$;

revoke all on function public.update_clinic_member_status(uuid, public.clinic_member_status) from public, anon;
grant execute on function public.update_clinic_member_status(uuid, public.clinic_member_status) to authenticated, service_role;
