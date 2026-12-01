create sequence if not exists public.queue_seq
  as bigint
  start with 1
  increment by 1
  minvalue 1
  no cycle;

create table if not exists public.miebarakasir (
  id uuid primary key default gen_random_uuid(),
  username text not null,
  password_hash text not null,
  pin_hash text not null,
  created_at timestamptz not null default now(),
  constraint miebarakasir_username_unique unique (username),
  constraint miebarakasir_username_length check (char_length(username) between 1 and 30),
  constraint miebarakasir_password_hash_bcrypt check (password_hash ~ '^\$2[aby]\$[0-9]{2}\$.{53}$'),
  constraint miebarakasir_pin_hash_bcrypt check (pin_hash ~ '^\$2[aby]\$[0-9]{2}\$.{53}$')
);

create table if not exists public.miebaraclient (
  id uuid primary key default gen_random_uuid(),
  username text not null,
  queue_code text not null,
  menu_items jsonb not null,
  total_before_discount integer not null,
  rarity integer not null,
  discount_percent numeric(4, 1) not null,
  total_final integer not null,
  status text not null default 'menunggu_bayar',
  created_at timestamptz not null default now(),
  confirmed_by uuid references public.miebarakasir (id) on delete set null,
  constraint miebaraclient_username_length check (char_length(username) between 1 and 30),
  constraint miebaraclient_queue_code_format check (queue_code ~ '^[1-9][0-9]{0,18}$'),
  constraint miebaraclient_menu_items_shape check (
    jsonb_typeof(menu_items) = 'array'
    and jsonb_array_length(menu_items) between 1 and 10
  ),
  constraint miebaraclient_total_before_discount_range check (total_before_discount between 1 and 5000000),
  constraint miebaraclient_rarity_allowed check (rarity in (0, 5, 10, 15)),
  constraint miebaraclient_discount_percent_range check (discount_percent between 0 and 100),
  constraint miebaraclient_total_final_range check (total_final between 0 and total_before_discount),
  constraint miebaraclient_status_allowed check (status in ('menunggu_bayar', 'dikonfirmasi', 'selesai'))
);

create index if not exists miebaraclient_status_idx on public.miebaraclient (status);
create index if not exists miebaraclient_created_at_idx on public.miebaraclient (created_at);
create index if not exists miebaraclient_queue_code_idx on public.miebaraclient (queue_code);
create index if not exists miebaraclient_confirmed_by_idx on public.miebaraclient (confirmed_by);
create index if not exists miebaraclient_status_created_at_id_idx on public.miebaraclient (status, created_at desc, id desc);
create unique index if not exists miebaraclient_queue_code_per_day_unique
  on public.miebaraclient (queue_code, ((created_at at time zone 'Asia/Jakarta')::date));

alter table public.miebarakasir enable row level security;
alter table public.miebaraclient enable row level security;

create or replace function public.create_order(
  p_username text,
  p_menu_items jsonb,
  p_total_before_discount integer,
  p_rarity integer,
  p_discount_percent numeric,
  p_total_final integer
)
returns table (
  id uuid,
  queue_code text,
  rarity integer,
  discount_percent numeric,
  total_final integer,
  status text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_queue_number bigint;
  v_today_jakarta date := (now() at time zone 'Asia/Jakarta')::date;
begin
  perform pg_advisory_xact_lock_shared(hashtext('quickorder.queue_seq'));

  loop
    v_queue_number := nextval('public.queue_seq');
    exit when not exists (
      select 1
      from public.miebaraclient existing_order
      where existing_order.queue_code = v_queue_number::text
        and (existing_order.created_at at time zone 'Asia/Jakarta')::date = v_today_jakarta
    );
  end loop;

  return query
  insert into public.miebaraclient as inserted_order (
    username,
    queue_code,
    menu_items,
    total_before_discount,
    rarity,
    discount_percent,
    total_final,
    status
  )
  values (
    p_username,
    v_queue_number::text,
    p_menu_items,
    p_total_before_discount,
    p_rarity,
    p_discount_percent,
    p_total_final,
    'menunggu_bayar'
  )
  returning
    inserted_order.id,
    inserted_order.queue_code,
    inserted_order.rarity,
    inserted_order.discount_percent,
    inserted_order.total_final,
    inserted_order.status,
    inserted_order.created_at;
end;
$$;

create or replace function public.reset_queue_seq()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtext('quickorder.queue_seq'));
  alter sequence public.queue_seq restart with 1;
end;
$$;

revoke all on table public.miebarakasir from public;
revoke all on table public.miebaraclient from public;
revoke all on sequence public.queue_seq from public;
revoke all on function public.create_order(text, jsonb, integer, integer, numeric, integer) from public;
revoke all on function public.reset_queue_seq() from public;

do $$
declare
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = v_role) then
      execute format('revoke all on table public.miebarakasir from %I', v_role);
      execute format('revoke all on table public.miebaraclient from %I', v_role);
      execute format('revoke all on sequence public.queue_seq from %I', v_role);
      execute format('revoke all on function public.create_order(text, jsonb, integer, integer, numeric, integer) from %I', v_role);
      execute format('revoke all on function public.reset_queue_seq() from %I', v_role);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update on table public.miebaraclient to service_role;
    grant select on table public.miebarakasir to service_role;
    grant usage on sequence public.queue_seq to service_role;
    grant execute on function public.create_order(text, jsonb, integer, integer, numeric, integer) to service_role;
    grant execute on function public.reset_queue_seq() to service_role;
  end if;

  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1
       from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'miebaraclient'
     ) then
    alter publication supabase_realtime add table public.miebaraclient;
  end if;
end;
$$;
