alter table public.miebaraclient add column if not exists closed_by uuid references public.miebarakasir (id) on delete set null;
alter table public.miebaraclient add column if not exists closed_at timestamptz;
alter table public.miebaraclient add column if not exists close_reason text;

alter table public.miebaraclient drop constraint if exists miebaraclient_status_allowed;
alter table public.miebaraclient add constraint miebaraclient_status_allowed
  check (status in ('menunggu_bayar', 'dikonfirmasi', 'selesai', 'dibatalkan', 'direfund'));

alter table public.miebaraclient drop constraint if exists miebaraclient_close_reason_length;
alter table public.miebaraclient add constraint miebaraclient_close_reason_length
  check (close_reason is null or char_length(close_reason) between 1 and 200);

alter table public.miebaraclient drop constraint if exists miebaraclient_closure_consistency;
alter table public.miebaraclient add constraint miebaraclient_closure_consistency
  check ((status in ('dibatalkan', 'direfund')) = (closed_at is not null));

alter table public.miebaraclient drop constraint if exists miebaraclient_refund_reason_required;
alter table public.miebaraclient add constraint miebaraclient_refund_reason_required
  check (status <> 'direfund' or close_reason is not null);

create index if not exists miebaraclient_closed_by_idx on public.miebaraclient (closed_by);
