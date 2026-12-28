create unique index if not exists patient_account_links_one_active_self_idx
  on public.patient_account_links (clinic_id, user_id)
  where link_status = 'active'::public.patient_account_link_status and relationship_label = 'self'::public.patient_account_link_relation;

create index if not exists idx_patient_account_links_clinic_user_status
  on public.patient_account_links (clinic_id, user_id, link_status, linked_at desc);

create index if not exists idx_patient_account_links_user_id on public.patient_account_links (user_id);
create index if not exists idx_patient_account_links_created_by on public.patient_account_links (created_by);

alter table public.patient_account_links enable row level security;
revoke all on table public.patient_account_links from public, anon, authenticated;
