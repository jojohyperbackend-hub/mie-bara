alter table public.miebaraclient add column if not exists payment_method text not null default 'dana';
alter table public.miebaraclient add column if not exists bundle_qty integer not null default 0;
alter table public.miebaraclient add column if not exists customer_token uuid;

alter table public.miebaraclient drop constraint if exists miebaraclient_payment_method_allowed;
alter table public.miebaraclient add constraint miebaraclient_payment_method_allowed
  check (payment_method in ('dana', 'tunai'));

alter table public.miebaraclient drop constraint if exists miebaraclient_bundle_qty_range;
alter table public.miebaraclient add constraint miebaraclient_bundle_qty_range
  check (bundle_qty between 0 and 1);

alter table public.miebaraclient drop constraint if exists miebaraclient_bundle_requires_customer;
alter table public.miebaraclient add constraint miebaraclient_bundle_requires_customer
  check (bundle_qty = 0 or customer_token is not null);

create unique index if not exists miebaraclient_one_bundle_per_customer
  on public.miebaraclient (customer_token)
  where bundle_qty > 0 and status in ('menunggu_bayar', 'dikonfirmasi', 'selesai');

create table if not exists public.quickorder_stok (
  kode text primary key,
  jumlah integer not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.miebarakasir (id) on delete set null,
  constraint quickorder_stok_kode_format check (kode ~ '^[a-z_]{1,40}$'),
  constraint quickorder_stok_jumlah_range check (jumlah between 0 and 100000)
);

insert into public.quickorder_stok (kode, jumlah) values ('paket_bara', 10) on conflict (kode) do nothing;

alter table public.quickorder_stok enable row level security;

create table if not exists public.kasir_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  kategori text not null,
  aksi text not null,
  kasir_id uuid references public.miebarakasir (id) on delete set null,
  order_id uuid references public.miebaraclient (id) on delete set null,
  queue_code text,
  detail jsonb not null default '{}'::jsonb,
  constraint kasir_log_kategori_allowed check (kategori in ('pesanan', 'auth', 'stok')),
  constraint kasir_log_aksi_length check (char_length(aksi) between 1 and 60),
  constraint kasir_log_detail_shape check (jsonb_typeof(detail) = 'object' and pg_column_size(detail) <= 4096)
);

create index if not exists kasir_log_created_at_idx on public.kasir_log (created_at desc, id desc);
create index if not exists kasir_log_kasir_id_idx on public.kasir_log (kasir_id);
create index if not exists kasir_log_order_id_idx on public.kasir_log (order_id);

alter table public.kasir_log enable row level security;

drop function if exists public.create_order(text, jsonb, integer, integer, numeric, integer);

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
    update public.quickorder_stok as stok
    set jumlah = stok.jumlah - p_bundle_qty, updated_at = now(), updated_by = null
    where stok.kode = 'paket_bara' and stok.jumlah >= p_bundle_qty;
    if not found then
      raise exception 'paket_habis' using errcode = 'P0001';
    end if;
  end if;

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
    customer_token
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
    p_customer_token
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
  if new.status = 'dibatalkan' and old.status <> 'dibatalkan' and new.bundle_qty > 0 then
    update public.quickorder_stok
    set jumlah = jumlah + new.bundle_qty, updated_at = now(), updated_by = new.closed_by
    where kode = 'paket_bara';
  end if;
  return new;
end;
$$;

drop trigger if exists miebaraclient_restore_bundle_stock on public.miebaraclient;
create trigger miebaraclient_restore_bundle_stock
  after update of status on public.miebaraclient
  for each row
  execute function public.restore_bundle_stock_on_cancel();

create or replace function public.get_bundle_status(p_customer_token uuid)
returns table (sisa integer, sudah_beli boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    coalesce((select stok.jumlah from public.quickorder_stok stok where stok.kode = 'paket_bara'), 0),
    p_customer_token is not null and exists (
      select 1
      from public.miebaraclient previous_order
      where previous_order.customer_token = p_customer_token
        and previous_order.bundle_qty > 0
        and previous_order.status in ('menunggu_bayar', 'dikonfirmasi', 'selesai')
    );
$$;

create or replace function public.set_bundle_stock(p_jumlah integer, p_kasir_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_previous integer;
begin
  if p_jumlah is null or p_jumlah < 0 or p_jumlah > 100000 then
    raise exception 'stok_tidak_valid' using errcode = 'P0001';
  end if;
  select stok.jumlah into v_previous from public.quickorder_stok stok where stok.kode = 'paket_bara' for update;
  update public.quickorder_stok
  set jumlah = p_jumlah, updated_at = now(), updated_by = p_kasir_id
  where kode = 'paket_bara';
  insert into public.kasir_log (kategori, aksi, kasir_id, detail)
  values ('stok', 'stok_paket_diubah', p_kasir_id, jsonb_build_object('sebelum', coalesce(v_previous, 0), 'sesudah', p_jumlah));
  return p_jumlah;
end;
$$;

revoke all on table public.quickorder_stok from public;
revoke all on table public.kasir_log from public;
revoke all on function public.create_order(text, jsonb, integer, integer, numeric, integer, text, integer, uuid) from public;
revoke all on function public.get_bundle_status(uuid) from public;
revoke all on function public.set_bundle_stock(integer, uuid) from public;
revoke all on function public.restore_bundle_stock_on_cancel() from public;

do $$
declare
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = v_role) then
      execute format('revoke all on table public.quickorder_stok from %I', v_role);
      execute format('revoke all on table public.kasir_log from %I', v_role);
      execute format('revoke all on function public.create_order(text, jsonb, integer, integer, numeric, integer, text, integer, uuid) from %I', v_role);
      execute format('revoke all on function public.get_bundle_status(uuid) from %I', v_role);
      execute format('revoke all on function public.set_bundle_stock(integer, uuid) from %I', v_role);
      execute format('revoke all on function public.restore_bundle_stock_on_cancel() from %I', v_role);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select on table public.quickorder_stok to service_role;
    grant select, insert on table public.kasir_log to service_role;
    grant execute on function public.create_order(text, jsonb, integer, integer, numeric, integer, text, integer, uuid) to service_role;
    grant execute on function public.get_bundle_status(uuid) to service_role;
    grant execute on function public.set_bundle_stock(integer, uuid) to service_role;
  end if;

  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1
       from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'kasir_log'
     ) then
    alter publication supabase_realtime add table public.kasir_log;
  end if;
end;
$$;
