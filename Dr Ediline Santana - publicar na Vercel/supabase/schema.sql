create extension if not exists pgcrypto;

create table if not exists public.site_config (
  id boolean primary key default true check (id = true),
  days integer[] not null default array[1,2,3,4,5,6],
  times jsonb not null default '{"1":["09:00","10:00","11:00","13:00","14:00","15:00","16:00","17:00"],"2":["09:00","10:00","11:00","13:00","14:00","15:00","16:00","17:00"],"3":["09:00","10:00","11:00","13:00","14:00","15:00","16:00","17:00"],"4":["09:00","10:00","11:00","13:00","14:00","15:00","16:00","17:00"],"5":["09:00","10:00","11:00","13:00","14:00","15:00","16:00","17:00"],"6":["09:00","10:00","11:00","13:00","14:00","15:00","16:00","17:00"]}'::jsonb,
  ntfy_enabled boolean not null default false,
  ntfy_server text not null default 'https://ntfy.sh',
  ntfy_topic text not null default '',
  hero_image_url text not null default '/assets/ediline-santana.png',
  updated_at timestamptz not null default now()
);

create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  service text not null check (char_length(service) between 2 and 120),
  appointment_date date not null,
  appointment_time time not null,
  client_name text not null check (char_length(client_name) between 3 and 120),
  phone text not null check (char_length(phone) between 10 and 30),
  status text not null default 'pendente' check (status in ('pendente','confirmado','cancelado')),
  created_at timestamptz not null default now()
);

create table if not exists public.admin_users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique check (username = lower(username) and username ~ '^[a-z0-9._-]{3,40}$'),
  password_hash text not null,
  password_salt text not null,
  is_owner boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.appointments add column if not exists location text not null default 'feira';
alter table public.site_config add column if not exists hero_image_url text not null default '/assets/ediline-santana.png';

create table if not exists public.site_gallery (
  id uuid primary key default gen_random_uuid(),
  object_path text not null unique,
  image_url text not null,
  procedure text not null check (char_length(procedure) between 2 and 120),
  caption text not null default '' check (char_length(caption) <= 180),
  created_at timestamptz not null default now()
);

drop index if exists public.appointments_one_active_slot;
create unique index if not exists appointments_one_active_slot
  on public.appointments (appointment_date, appointment_time, location)
  where status <> 'cancelado';

alter table public.site_config enable row level security;
alter table public.appointments enable row level security;
alter table public.admin_users enable row level security;
alter table public.site_gallery enable row level security;
revoke all on public.site_config, public.appointments, public.admin_users, public.site_gallery from anon, authenticated;
grant all on public.site_config, public.appointments, public.admin_users, public.site_gallery to service_role;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('clinic-media','clinic-media',true,6291456,array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public=true,file_size_limit=6291456,allowed_mime_types=array['image/jpeg','image/png','image/webp'];

insert into public.site_config (id) values (true) on conflict (id) do nothing;

create or replace function public.reserve_appointment(
  p_service text,
  p_date date,
  p_time time,
  p_location text,
  p_client_name text,
  p_phone text
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  cfg public.site_config%rowtype;
  new_id uuid;
begin
  -- Serialize reservations around the single clinic schedule, even if requests race.
  perform pg_advisory_xact_lock(8142071);
  select * into cfg from public.site_config where id = true;
  if not found then raise exception 'Agenda não configurada'; end if;
  if p_date <= current_date or p_service is null or char_length(trim(p_service)) not between 2 and 120
     or p_location is null or p_location not in ('feira','santo_estevao')
     or p_client_name is null or char_length(trim(p_client_name)) not between 3 and 120
     or p_phone is null or char_length(p_phone) not between 10 and 30 then
    raise exception 'Dados do agendamento inválidos';
  end if;
  if not (extract(dow from p_date)::integer = any(cfg.days))
     or not (coalesce(cfg.times -> (extract(dow from p_date)::integer)::text, '[]'::jsonb) ? to_char(p_time, 'HH24:MI')) then
    raise exception 'Horário não disponível';
  end if;
  if exists (select 1 from public.appointments a where a.appointment_date=p_date and a.appointment_time=p_time and a.location=p_location and a.status <> 'cancelado') then
    raise exception 'Horário ocupado';
  end if;
  insert into public.appointments(service,appointment_date,appointment_time,location,client_name,phone)
  values(trim(p_service),p_date,p_time,p_location,trim(p_client_name),trim(p_phone)) returning id into new_id;
  return new_id;
end;
$$;

drop function if exists public.reserve_appointment(text,date,time,text,text);
revoke all on function public.reserve_appointment(text,date,time,text,text,text) from public, anon, authenticated;
grant execute on function public.reserve_appointment(text,date,time,text,text,text) to service_role;
