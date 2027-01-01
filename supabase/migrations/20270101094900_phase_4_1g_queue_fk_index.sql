-- Phase 4.1g: Covering index for queue_events_token_fkey (clinic_id, queue_id, queue_token_id)

create index if not exists idx_queue_events_token_fk
  on public.queue_events (clinic_id, queue_id, queue_token_id, token_version);
