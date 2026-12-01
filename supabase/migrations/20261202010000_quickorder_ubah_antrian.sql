alter table public.miebaraclient add column if not exists antrian_urut double precision;

update public.miebaraclient
set antrian_urut = extract(epoch from created_at)
where antrian_urut is null;

alter table public.miebaraclient alter column antrian_urut set default extract(epoch from now());
alter table public.miebaraclient alter column antrian_urut set not null;

drop index if exists public.miebaraclient_antrian_aktif_idx;
create index if not exists miebaraclient_antrian_aktif_idx
  on public.miebaraclient (antrian_urut, id)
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
          and (earlier_order.antrian_urut, earlier_order.id) < (target_order.antrian_urut, target_order.id)
      )
      else 0
    end
  from public.miebaraclient target_order
  where target_order.id = p_order_id;
$$;

create or replace function public.update_order_queue(
  p_order_id uuid,
  p_nomor bigint,
  p_posisi integer,
  p_kasir_id uuid
)
returns table (queue_code text, posisi integer, jumlah_aktif integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_target public.miebaraclient%rowtype;
  v_ordered uuid[];
  v_without uuid[];
  v_old_position integer;
  v_new_position integer;
  v_total integer;
  v_new_code text;
  v_index integer;
begin
  if p_nomor is null and p_posisi is null then
    raise exception 'antrian_tidak_valid' using errcode = 'P0001';
  end if;
  if p_nomor is not null and (p_nomor < 1 or p_nomor > 9999) then
    raise exception 'antrian_tidak_valid' using errcode = 'P0001';
  end if;
  if p_posisi is not null and p_posisi < 1 then
    raise exception 'antrian_tidak_valid' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtext('quickorder.urutan_antrian'));

  select array_agg(active_order.id order by active_order.antrian_urut, active_order.id)
  into v_ordered
  from public.miebaraclient active_order
  where active_order.status in ('menunggu_bayar', 'dikonfirmasi');

  select * into v_target
  from public.miebaraclient target_order
  where target_order.id = p_order_id
  for update;

  if not found then
    raise exception 'pesanan_tidak_ditemukan' using errcode = 'P0001';
  end if;
  if v_target.status not in ('menunggu_bayar', 'dikonfirmasi') then
    raise exception 'pesanan_tidak_aktif' using errcode = 'P0001';
  end if;

  v_total := coalesce(array_length(v_ordered, 1), 0);
  v_old_position := array_position(v_ordered, p_order_id);
  v_new_code := v_target.queue_code;

  if p_nomor is not null and p_nomor::text <> v_target.queue_code then
    if exists (
      select 1
      from public.miebaraclient other_order
      where other_order.id <> p_order_id
        and other_order.queue_code = p_nomor::text
        and (other_order.created_at at time zone 'Asia/Jakarta')::date = (v_target.created_at at time zone 'Asia/Jakarta')::date
    ) then
      raise exception 'antrian_dipakai' using errcode = 'P0001', detail = p_nomor::text;
    end if;
    update public.miebaraclient
    set queue_code = p_nomor::text
    where id = p_order_id;
    v_new_code := p_nomor::text;
    insert into public.kasir_log (kategori, aksi, kasir_id, order_id, queue_code, detail)
    values (
      'pesanan',
      'nomor_antrian_diubah',
      p_kasir_id,
      p_order_id,
      v_new_code,
      jsonb_build_object('username', v_target.username, 'nomor_lama', v_target.queue_code, 'nomor_baru', v_new_code)
    );
  end if;

  v_new_position := v_old_position;

  if p_posisi is not null then
    v_new_position := least(p_posisi, v_total);
    if v_new_position <> v_old_position then
      v_without := array_remove(v_ordered, p_order_id);
      v_ordered := v_without[1:v_new_position - 1] || p_order_id || v_without[v_new_position:];
      for v_index in 1 .. array_length(v_ordered, 1) loop
        update public.miebaraclient
        set antrian_urut = v_index
        where id = v_ordered[v_index]
          and antrian_urut <> v_index;
      end loop;
      insert into public.kasir_log (kategori, aksi, kasir_id, order_id, queue_code, detail)
      values (
        'pesanan',
        'urutan_antrian_diubah',
        p_kasir_id,
        p_order_id,
        v_new_code,
        jsonb_build_object('username', v_target.username, 'urutan_lama', v_old_position, 'urutan_baru', v_new_position)
      );
    end if;
  end if;

  return query select v_new_code, v_new_position, v_total;
end;
$$;

revoke all on function public.update_order_queue(uuid, bigint, integer, uuid) from public;

do $$
declare
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = v_role) then
      execute format('revoke all on function public.update_order_queue(uuid, bigint, integer, uuid) from %I', v_role);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.update_order_queue(uuid, bigint, integer, uuid) to service_role;
    grant execute on function public.get_order_queue_status(uuid) to service_role;
  end if;
end;
$$;
