create index if not exists clinic_invitations_accepted_by_idx
  on public.clinic_invitations (accepted_by)
  where accepted_by is not null;

create index if not exists clinic_invitations_revoked_by_idx
  on public.clinic_invitations (revoked_by)
  where revoked_by is not null;
