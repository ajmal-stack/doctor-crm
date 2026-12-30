do $$
begin
  perform pg_catalog.set_config('lock_timeout', '5000', true);
  perform pg_catalog.set_config('statement_timeout', '10000', true);
  execute 'drop trigger if exists verify_appointment_event_paired on public.appointments';
  execute $trig$
    create constraint trigger verify_appointment_event_paired
      after insert or update on public.appointments
      deferrable initially deferred
      for each row
      execute function private.verify_appointment_event_paired()
  $trig$;
end $$;
