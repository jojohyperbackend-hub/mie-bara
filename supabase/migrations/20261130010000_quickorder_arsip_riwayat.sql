alter table public.miebaraclient add column if not exists archived_at timestamptz;
alter table public.miebaraclient add column if not exists archived_by uuid references public.miebarakasir (id) on delete set null;

alter table public.miebaraclient drop constraint if exists miebaraclient_archive_only_history;
alter table public.miebaraclient add constraint miebaraclient_archive_only_history
  check (archived_at is null or status in ('selesai', 'dibatalkan', 'direfund'));

create index if not exists miebaraclient_history_visible_idx
  on public.miebaraclient (created_at desc, id desc)
  where archived_at is null and status in ('selesai', 'dibatalkan', 'direfund');
