drop index if exists public.miebaraclient_one_bundle_per_customer;
alter table public.miebaraclient drop constraint if exists miebaraclient_bundle_requires_customer;

create index if not exists miebaraclient_bundle_username_idx
  on public.miebaraclient (lower(btrim(username)), created_at desc)
  where bundle_qty > 0;

drop function if exists public.create_order(text, jsonb, integer, integer, numeric, integer, text, integer, uuid);
drop function if exists public.get_bundle_status(uuid);

create or replace function public.create_order(
  p_username text,
  p_menu_items jsonb,
  p_total_before_discount integer,
  p_rarity integer,
  p_discount_percent numeric,
  p_total_final integer,
  p_payment_method text,
  p_bundle_qty integer
)
returns table (
  id uuid,
  queue_code text,
  rarity integer,
  discount_percent numeric,
  total_final integer,
  status text,
  created_at timestamptz,
  payment_method text,
  bundle_qty integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_queue_number bigint;
  v_today_jakarta date := (now() at time zone 'Asia/Jakarta')::date;
  v_order_id uuid;
  v_kebutuhan jsonb;
  v_kurang text[];
  v_tunggu_detik integer;
begin
  perform pg_advisory_xact_lock_shared(hashtext('quickorder.queue_seq'));

  if p_bundle_qty > 0 then
    perform pg_advisory_xact_lock(hashtext('quickorder.paket:' || lower(btrim(p_username))));
    select ceil(extract(epoch from (max(previous_order.created_at) + interval '3 minutes' - now())))::integer
    into v_tunggu_detik
    from public.miebaraclient previous_order
    where lower(btrim(previous_order.username)) = lower(btrim(p_username))
      and previous_order.bundle_qty > 0
      and previous_order.status in ('menunggu_bayar', 'dikonfirmasi', 'selesai')
      and previous_order.created_at > now() - interval '3 minutes';
    if v_tunggu_detik is not null then
      raise exception 'paket_sudah_dibeli' using errcode = 'P0001', detail = greatest(1, v_tunggu_detik)::text;
    end if;
  end if;

  select coalesce(jsonb_object_agg(kebutuhan.kode, kebutuhan.total), '{}'::jsonb)
  into v_kebutuhan
  from (
    select komponen.kode, sum((item ->> 'qty')::integer * komponen.per_porsi)::integer as total
    from jsonb_array_elements(p_menu_items) as item
    join public.quickorder_stok_komponen komponen on komponen.nama_menu = item ->> 'name'
    group by komponen.kode
  ) kebutuhan;

  perform 1
  from public.quickorder_stok stok
  where stok.kode in (select jsonb_object_keys(v_kebutuhan))
  order by stok.kode
  for update;

  select array_agg(stok.kode order by stok.urutan, stok.kode)
  into v_kurang
  from jsonb_each_text(v_kebutuhan) as kebutuhan
  join public.quickorder_stok stok on stok.kode = kebutuhan.key
  where stok.jumlah < kebutuhan.value::integer;

  if v_kurang is not null then
    if 'paket_bara' = any (v_kurang) then
      raise exception 'paket_habis' using errcode = 'P0001';
    end if;
    raise exception 'stok_habis' using errcode = 'P0001', detail = array_to_string(v_kurang, ',');
  end if;

  update public.quickorder_stok as stok
  set jumlah = stok.jumlah - kebutuhan.value::integer, updated_at = now(), updated_by = null
  from jsonb_each_text(v_kebutuhan) as kebutuhan
  where stok.kode = kebutuhan.key;

  loop
    v_queue_number := nextval('public.queue_seq');
    exit when not exists (
      select 1
      from public.miebaraclient existing_order
      where existing_order.queue_code = v_queue_number::text
        and (existing_order.created_at at time zone 'Asia/Jakarta')::date = v_today_jakarta
    );
  end loop;

  insert into public.miebaraclient as inserted_order (
    username,
    queue_code,
    menu_items,
    total_before_discount,
    rarity,
    discount_percent,
    total_final,
    status,
    payment_method,
    bundle_qty,
    stok_dipakai
  )
  values (
    p_username,
    v_queue_number::text,
    p_menu_items,
    p_total_before_discount,
    p_rarity,
    p_discount_percent,
    p_total_final,
    'menunggu_bayar',
    p_payment_method,
    p_bundle_qty,
    v_kebutuhan
  )
  returning inserted_order.id into v_order_id;

  insert into public.kasir_log (kategori, aksi, order_id, queue_code, detail)
  values (
    'pesanan',
    'pesanan_masuk',
    v_order_id,
    v_queue_number::text,
    jsonb_build_object(
      'username', p_username,
      'total_final', p_total_final,
      'metode_bayar', p_payment_method,
      'paket', p_bundle_qty
    )
  );

  return query
  select
    stored_order.id,
    stored_order.queue_code,
    stored_order.rarity,
    stored_order.discount_percent,
    stored_order.total_final,
    stored_order.status,
    stored_order.created_at,
    stored_order.payment_method,
    stored_order.bundle_qty
  from public.miebaraclient stored_order
  where stored_order.id = v_order_id;
end;
$$;

create or replace function public.get_bundle_status_by_username(p_username text)
returns table (sisa integer, tunggu_detik integer)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    coalesce((
      select min(stok.jumlah / komponen.per_porsi)
      from public.quickorder_stok_komponen komponen
      join public.quickorder_stok stok on stok.kode = komponen.kode
      where komponen.nama_menu = 'Paket Bara'
    ), 0)::integer,
    coalesce((
      select greatest(1, ceil(extract(epoch from (max(previous_order.created_at) + interval '3 minutes' - now()))))::integer
      from public.miebaraclient previous_order
      where p_username is not null
        and lower(btrim(previous_order.username)) = lower(btrim(p_username))
        and previous_order.bundle_qty > 0
        and previous_order.status in ('menunggu_bayar', 'dikonfirmasi', 'selesai')
        and previous_order.created_at > now() - interval '3 minutes'
      having max(previous_order.created_at) is not null
    ), 0);
$$;

alter table public.kasir_log add column if not exists dihapus_at timestamptz;
alter table public.kasir_log add column if not exists dihapus_oleh uuid references public.miebarakasir (id) on delete set null;

alter table public.kasir_log drop constraint if exists kasir_log_kategori_allowed;
alter table public.kasir_log add constraint kasir_log_kategori_allowed
  check (kategori in ('pesanan', 'auth', 'stok', 'sistem'));

create index if not exists kasir_log_tampil_idx on public.kasir_log (id desc) where dihapus_at is null;

revoke all on function public.create_order(text, jsonb, integer, integer, numeric, integer, text, integer) from public;
revoke all on function public.get_bundle_status_by_username(text) from public;

do $$
declare
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = v_role) then
      execute format('revoke all on function public.create_order(text, jsonb, integer, integer, numeric, integer, text, integer) from %I', v_role);
      execute format('revoke all on function public.get_bundle_status_by_username(text) from %I', v_role);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.create_order(text, jsonb, integer, integer, numeric, integer, text, integer) to service_role;
    grant execute on function public.get_bundle_status_by_username(text) to service_role;
    grant select, insert on table public.kasir_log to service_role;
    grant update (dihapus_at, dihapus_oleh) on table public.kasir_log to service_role;
  end if;
end;
$$;
