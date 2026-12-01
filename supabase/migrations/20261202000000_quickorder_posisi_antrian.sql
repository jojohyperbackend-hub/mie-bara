create index if not exists miebaraclient_antrian_aktif_idx
  on public.miebaraclient (created_at)
  where status in ('menunggu_bayar', 'dikonfirmasi');

create or replace function public.get_order_queue_status(p_order_id uuid)
returns table (status text, queue_code text, di_depan integer)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    target_order.status,
    target_order.queue_code,
    case
      when target_order.status in ('menunggu_bayar', 'dikonfirmasi') then (
        select count(*)::integer
        from public.miebaraclient earlier_order
        where earlier_order.status in ('menunggu_bayar', 'dikonfirmasi')
          and (earlier_order.created_at, earlier_order.id) < (target_order.created_at, target_order.id)
      )
      else 0
    end
  from public.miebaraclient target_order
  where target_order.id = p_order_id;
$$;

create or replace function public.get_next_queue_number()
returns bigint
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case when sequence_state.is_called then sequence_state.last_value + 1 else sequence_state.last_value end
  from public.queue_seq sequence_state;
$$;

create or replace function public.set_next_queue_number(p_nomor bigint, p_kasir_id uuid)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_previous bigint;
begin
  if p_nomor is null or p_nomor < 1 or p_nomor > 9999 then
    raise exception 'antrian_tidak_valid' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtext('quickorder.queue_seq'));

  v_previous := public.get_next_queue_number();

  execute format('alter sequence public.queue_seq restart with %s', p_nomor);

  insert into public.kasir_log (kategori, aksi, kasir_id, detail)
  values (
    'sistem',
    'antrian_diatur',
    p_kasir_id,
    jsonb_build_object('sebelum', v_previous, 'sesudah', p_nomor)
  );

  return p_nomor;
end;
$$;

revoke all on function public.get_order_queue_status(uuid) from public;
revoke all on function public.get_next_queue_number() from public;
revoke all on function public.set_next_queue_number(bigint, uuid) from public;

do $$
declare
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = v_role) then
      execute format('revoke all on function public.get_order_queue_status(uuid) from %I', v_role);
      execute format('revoke all on function public.get_next_queue_number() from %I', v_role);
      execute format('revoke all on function public.set_next_queue_number(bigint, uuid) from %I', v_role);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.get_order_queue_status(uuid) to service_role;
    grant execute on function public.get_next_queue_number() to service_role;
    grant execute on function public.set_next_queue_number(bigint, uuid) to service_role;
  end if;
end;
$$;
