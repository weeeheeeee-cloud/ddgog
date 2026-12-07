-- 행사 참석 (보호자 링크 ev.html?k=열쇠 에서 참석/불참·인원을 고르고, 선생님은 행사 탭에서 목록 확인)
create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  day date not null,
  note text,
  token text not null unique default substr(replace(gen_random_uuid()::text, '-', ''), 1, 16),
  open boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.event_rsvps (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  phone text not null,
  dog_names text not null,
  attend boolean not null,
  people int not null default 0 check (people between 0 and 20),
  memo text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, phone)
);
alter table public.events enable row level security;
alter table public.event_rsvps enable row level security;
create policy "staff all events" on public.events for all to authenticated using (true) with check (true);
create policy "staff all event_rsvps" on public.event_rsvps for all to authenticated using (true) with check (true);

insert into public.events (title, day) select '12월 행사', '2026-12-13' where not exists (select 1 from public.events);
