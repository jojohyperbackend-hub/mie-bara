alter table public.quickorder_stok add column if not exists nama text;
alter table public.quickorder_stok add column if not exists urutan integer not null default 0;

insert into public.quickorder_stok (kode, jumlah, nama, urutan) values
  ('paket_bara', 10, 'Paket Bara', 1),
  ('mie_bara', 50, 'Mie Bara', 2),
  ('es_teh', 50, 'Es Teh', 3),
  ('milk_tea', 50, 'Milk Tea', 4)
on conflict (kode) do update set nama = excluded.nama, urutan = excluded.urutan;

alter table public.quickorder_stok alter column nama set not null;

create table if not exists public.quickorder_stok_komponen (
  nama_menu text not null,
  kode text not null references public.quickorder_stok (kode) on delete cascade,
  per_porsi integer not null default 1,
  primary key (nama_menu, kode),
  constraint quickorder_stok_komponen_per_porsi_range check (per_porsi between 1 and 100)
);

alter table public.quickorder_stok_komponen enable row level security;

insert into public.quickorder_stok_komponen (nama_menu, kode, per_porsi) values
  ('Paket Bara', 'paket_bara', 1),
  ('Paket Bara', 'mie_bara', 1),
  ('Paket Bara', 'es_teh', 1),
  ('Mie Bara', 'mie_bara', 1),
  ('Es Teh', 'es_teh', 1),
  ('Milk Tea', 'milk_tea', 1)
on conflict (nama_menu, kode) do update set per_porsi = excluded.per_porsi;

alter table public.miebaraclient add column if not exists stok_dipakai jsonb;

alter table public.miebaraclient drop constraint if exists miebaraclient_stok_dipakai_shape;
alter table public.miebaraclient add constraint miebaraclient_stok_dipakai_shape
  check (stok_dipakai is null or jsonb_typeof(stok_dipakai) = 'object');

create or replace function public.create_order(
  p_username text,
  p_menu_items jsonb,
  p_total_before_discount integer,
  p_rarity integer,
  p_discount_percent numeric,
  p_total_final integer,
  p_payment_method text,
  p_bundle_qty integer,
  p_customer_token uuid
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
begin
  perform pg_advisory_xact_lock_shared(hashtext('quickorder.queue_seq'));

  if p_bundle_qty > 0 then
    if p_customer_token is null then
      raise exception 'paket_butuh_identitas' using errcode = 'P0001';
    end if;
    if exists (
      select 1
      from public.miebaraclient previous_order
      where previous_order.customer_token = p_customer_token
        and previous_order.bundle_qty > 0
        and previous_order.status in ('menunggu_bayar', 'dikonfirmasi', 'selesai')
    ) then
      raise exception 'paket_sudah_dibeli' using errcode = 'P0001';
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
    customer_token,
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
    p_customer_token,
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

create or replace function public.restore_bundle_stock_on_cancel()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status = 'dibatalkan' and old.status <> 'dibatalkan' then
    if new.stok_dipakai is not null then
      update public.quickorder_stok as stok
      set jumlah = least(100000, stok.jumlah + kembali.value::integer), updated_at = now(), updated_by = new.closed_by
      from jsonb_each_text(new.stok_dipakai) as kembali
      where stok.kode = kembali.key;
    elsif new.bundle_qty > 0 then
      update public.quickorder_stok
      set jumlah = least(100000, jumlah + new.bundle_qty), updated_at = now(), updated_by = new.closed_by
      where kode = 'paket_bara';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.get_bundle_status(p_customer_token uuid)
returns table (sisa integer, sudah_beli boolean)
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
    p_customer_token is not null and exists (
      select 1
      from public.miebaraclient previous_order
      where previous_order.customer_token = p_customer_token
        and previous_order.bundle_qty > 0
        and previous_order.status in ('menunggu_bayar', 'dikonfirmasi', 'selesai')
    );
$$;

create or replace function public.get_menu_availability()
returns table (nama_menu text, sisa integer)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select komponen.nama_menu, min(stok.jumlah / komponen.per_porsi)::integer
  from public.quickorder_stok_komponen komponen
  join public.quickorder_stok stok on stok.kode = komponen.kode
  group by komponen.nama_menu
  order by komponen.nama_menu;
$$;

create or replace function public.change_menu_stock(p_kode text, p_mode text, p_nilai integer, p_kasir_id uuid)
returns table (kode text, nama text, jumlah integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_previous integer;
  v_nama text;
  v_next integer;
begin
  if p_mode is null or p_mode not in ('atur', 'tambah', 'kurang') then
    raise exception 'stok_tidak_valid' using errcode = 'P0001';
  end if;
  if p_nilai is null or p_nilai < 0 or p_nilai > 100000 then
    raise exception 'stok_tidak_valid' using errcode = 'P0001';
  end if;

  select stok.jumlah, stok.nama into v_previous, v_nama
  from public.quickorder_stok stok
  where stok.kode = p_kode
  for update;

  if not found then
    raise exception 'stok_tidak_ditemukan' using errcode = 'P0001';
  end if;

  v_next := case p_mode
    when 'atur' then p_nilai
    when 'tambah' then v_previous + p_nilai
    else v_previous - p_nilai
  end;

  if v_next < 0 or v_next > 100000 then
    raise exception 'stok_tidak_valid' using errcode = 'P0001';
  end if;

  update public.quickorder_stok stok
  set jumlah = v_next, updated_at = now(), updated_by = p_kasir_id
  where stok.kode = p_kode;

  insert into public.kasir_log (kategori, aksi, kasir_id, detail)
  values (
    'stok',
    'stok_menu_diubah',
    p_kasir_id,
    jsonb_build_object('kode', p_kode, 'nama', v_nama, 'cara', p_mode, 'sebelum', v_previous, 'sesudah', v_next)
  );

  return query select p_kode, v_nama, v_next;
end;
$$;

create or replace function public.set_bundle_stock(p_jumlah integer, p_kasir_id uuid)
returns integer
language sql
security definer
set search_path = public, pg_temp
as $$
  select changed.jumlah from public.change_menu_stock('paket_bara', 'atur', p_jumlah, p_kasir_id) as changed;
$$;

revoke all on function public.change_menu_stock(text, text, integer, uuid) from public;
revoke all on function public.get_menu_availability() from public;
revoke all on function public.set_bundle_stock(integer, uuid) from public;

do $$
declare
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = v_role) then
      execute format('revoke all on table public.quickorder_stok_komponen from %I', v_role);
      execute format('revoke all on function public.change_menu_stock(text, text, integer, uuid) from %I', v_role);
      execute format('revoke all on function public.get_menu_availability() from %I', v_role);
      execute format('revoke all on function public.create_order(text, jsonb, integer, integer, numeric, integer, text, integer, uuid) from %I', v_role);
      execute format('revoke all on function public.get_bundle_status(uuid) from %I', v_role);
      execute format('revoke all on function public.set_bundle_stock(integer, uuid) from %I', v_role);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select on table public.quickorder_stok_komponen to service_role;
    grant select on table public.quickorder_stok to service_role;
    grant execute on function public.change_menu_stock(text, text, integer, uuid) to service_role;
    grant execute on function public.get_menu_availability() to service_role;
    grant execute on function public.create_order(text, jsonb, integer, integer, numeric, integer, text, integer, uuid) to service_role;
    grant execute on function public.get_bundle_status(uuid) to service_role;
    grant execute on function public.set_bundle_stock(integer, uuid) to service_role;
  end if;
end;
$$;
