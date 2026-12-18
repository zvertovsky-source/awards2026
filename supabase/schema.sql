-- =====================================================================
--  Премия друзей — схема базы данных Supabase
--  Запустить целиком в Supabase → SQL Editor → New query → Run
--
--  Идея анонимности:
--    * vote_receipts  — "квитанция": КАКОЙ код проголосовал в КАКОЙ номинации.
--                       Уникальный ключ (code_id, nomination_id) = защита от повторов.
--    * ballots        — "бюллетень": ЗА КОГО проголосовали. Без кода, без времени.
--  Обе записи создаются одной функцией cast_vote() в одной транзакции,
--  но связи между ними в базе нет — по данным нельзя узнать, кто за кого голосовал.
--  Клиенты (anon/authenticated) не имеют прямого доступа к этим таблицам.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- 1. Таблицы
-- ---------------------------------------------------------------------

-- Настройки премии (всегда ровно одна строка)
create table public.settings (
  id         int primary key default 1 check (id = 1),
  title      text not null default 'Премия друзей',
  subtitle   text not null default 'Главная шуточная премия года',
  status     text not null default 'draft' check (status in ('draft', 'open', 'closed'))
);
insert into public.settings (id) values (1);

create table public.nominations (
  id          uuid primary key default gen_random_uuid(),
  title       text not null check (char_length(title) between 1 and 100),
  description text not null default '' check (char_length(description) <= 300),
  emoji       text not null default '🏆' check (char_length(emoji) <= 8),
  sort_order  int  not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);

create table public.candidates (
  id            uuid primary key default gen_random_uuid(),
  nomination_id uuid not null references public.nominations (id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 100),
  description   text not null default '' check (char_length(description) <= 300),
  sort_order    int  not null default 0,
  created_at    timestamptz not null default now(),
  unique (id, nomination_id)               -- нужен для составного внешнего ключа в ballots
);
create index on public.candidates (nomination_id);

-- Администраторы (пользователи Supabase Auth)
create table public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);

-- Коды участников. В базе хранится только SHA-256 хеш кода.
create table public.voter_codes (
  id         uuid primary key default gen_random_uuid(),
  code_hash  text not null unique,
  label      text not null default '',     -- например, имя друга (видно только админу)
  created_at timestamptz not null default now()
);

-- Квитанции: кто (какой код) уже проголосовал в какой номинации
create table public.vote_receipts (
  code_id       uuid not null references public.voter_codes (id) on delete cascade,
  nomination_id uuid not null references public.nominations (id) on delete cascade,
  primary key (code_id, nomination_id)     -- ← надёжная защита от повторного голоса
);

-- Бюллетени: за кого отдан голос. Никаких кодов и временных меток.
create table public.ballots (
  id            uuid primary key default gen_random_uuid(),
  nomination_id uuid not null references public.nominations (id) on delete restrict,
  candidate_id  uuid not null,
  foreign key (candidate_id, nomination_id)
    references public.candidates (id, nomination_id) on delete restrict
);
create index on public.ballots (candidate_id);

-- ---------------------------------------------------------------------
-- 2. Вспомогательные функции
-- ---------------------------------------------------------------------

create function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

-- Нормализация кода (регистр, дефисы, пробелы) + хеш
create function public._code_hash(p_code text) returns text
language sql immutable set search_path = public, extensions as $$
  select encode(
    extensions.digest(upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')), 'sha256'),
    'hex');
$$;

-- Запрет "откатывать" статус: draft → open → closed
create function public.settings_guard() returns trigger
language plpgsql as $$
begin
  if auth.uid() is null then return new; end if;      -- SQL Editor: можно (сброс на новый год)
  if old.status = 'closed' and new.status <> 'closed' then
    raise exception 'Голосование уже завершено — вернуть его нельзя';
  end if;
  if old.status = 'open' and new.status = 'draft' then
    raise exception 'Голосование уже началось — вернуться в черновик нельзя';
  end if;
  return new;
end $$;

create trigger settings_guard before update on public.settings
for each row execute function public.settings_guard();

-- ---------------------------------------------------------------------
-- 3. Row Level Security
-- ---------------------------------------------------------------------

alter table public.settings      enable row level security;
alter table public.nominations   enable row level security;
alter table public.candidates    enable row level security;
alter table public.admins        enable row level security;
alter table public.voter_codes   enable row level security;
alter table public.vote_receipts enable row level security;
alter table public.ballots       enable row level security;

-- Публично читаемое: настройки, активные номинации, участники
create policy settings_read on public.settings for select using (true);
create policy settings_admin_update on public.settings for update
  using (public.is_admin()) with check (public.is_admin());

create policy nominations_read on public.nominations for select
  using (is_active or public.is_admin());
create policy nominations_admin_write on public.nominations for all
  using (public.is_admin()) with check (public.is_admin());

create policy candidates_read on public.candidates for select using (true);
create policy candidates_admin_write on public.candidates for all
  using (public.is_admin()) with check (public.is_admin());

-- Админ видит только свою запись
create policy admins_read_self on public.admins for select using (user_id = auth.uid());

-- voter_codes, vote_receipts, ballots: политик НЕТ → прямой доступ закрыт всем.
-- Работа с ними идёт только через функции ниже (security definer).

-- Дополнительно отзываем права на уровне GRANT (второй рубеж защиты)
revoke all on public.voter_codes, public.vote_receipts, public.ballots from anon, authenticated;
revoke all on public.admins from anon;
revoke insert, update, delete, truncate on
  public.settings, public.nominations, public.candidates from anon;

-- ---------------------------------------------------------------------
-- 4. Функции для клиента
-- ---------------------------------------------------------------------

-- Проверка кода. Возвращает список номинаций, где этот код уже голосовал.
create function public.check_code(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_voted uuid[];
begin
  select id into v_id from public.voter_codes where code_hash = public._code_hash(p_code);
  if v_id is null then
    return jsonb_build_object('valid', false, 'voted', '[]'::jsonb);
  end if;
  select coalesce(array_agg(nomination_id), '{}') into v_voted
    from public.vote_receipts where code_id = v_id;
  return jsonb_build_object('valid', true, 'voted', to_jsonb(v_voted));
end $$;

-- Голосование. Все проверки на сервере, всё в одной транзакции.
create function public.cast_vote(p_code text, p_nomination_id uuid, p_candidate_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_code_id uuid;
begin
  if (select status from public.settings where id = 1) <> 'open' then
    raise exception 'voting_not_open';
  end if;

  -- FOR UPDATE: два одновременных запроса с одним кодом выполняются по очереди
  select id into v_code_id from public.voter_codes
   where code_hash = public._code_hash(p_code) for update;
  if v_code_id is null then
    raise exception 'invalid_code';
  end if;

  if not exists (
    select 1 from public.nominations n
    join public.candidates c on c.nomination_id = n.id
    where n.id = p_nomination_id and n.is_active and c.id = p_candidate_id
  ) then
    raise exception 'bad_candidate';
  end if;

  begin
    insert into public.vote_receipts (code_id, nomination_id) values (v_code_id, p_nomination_id);
  exception when unique_violation then
    raise exception 'already_voted';
  end;

  insert into public.ballots (nomination_id, candidate_id) values (p_nomination_id, p_candidate_id);
end $$;

-- Результаты: только после завершения голосования
create function public.get_results()
returns table (
  nom_id uuid, nom_title text, nom_emoji text,
  cand_id uuid, cand_name text, votes bigint, is_winner boolean
)
language plpgsql security definer set search_path = public as $$
begin
  if (select status from public.settings where id = 1) <> 'closed' then
    raise exception 'results_hidden';
  end if;

  return query
  with t as (
    select n.id as nid, n.title as ntitle, n.emoji as nemoji, n.sort_order as nsort,
           c.id as cid, c.name as cname, count(b.id) as cnt
    from public.nominations n
    join public.candidates c on c.nomination_id = n.id
    left join public.ballots b on b.candidate_id = c.id
    where n.is_active
    group by n.id, c.id
  )
  select t.nid, t.ntitle, t.nemoji, t.cid, t.cname, t.cnt,
         (t.cnt > 0 and t.cnt = max(t.cnt) over (partition by t.nid))
  from t
  order by t.nsort, t.ntitle, t.cnt desc, t.cname;
end $$;

-- ---------------------------------------------------------------------
-- 5. Функции для администратора
-- ---------------------------------------------------------------------

-- Генерация кодов: по одному на каждый элемент массива (элемент = имя/метка, можно пустой).
-- Открытые коды возвращаются ОДИН раз, в базе остаётся только хеш.
create function public.admin_generate_codes(p_labels text[])
returns table (out_label text, out_code text)
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  -- 32 символа, без O/0/I/1
  v_label text;
  v_raw   text;
  v_bytes bytea;
  i int;
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  if coalesce(array_length(p_labels, 1), 0) not between 1 and 200 then
    raise exception 'bad_count';
  end if;

  foreach v_label in array p_labels loop
    v_raw := '';
    v_bytes := extensions.gen_random_bytes(10);
    for i in 0..9 loop
      v_raw := v_raw || substr(v_alphabet, (get_byte(v_bytes, i) & 31) + 1, 1);
    end loop;

    insert into public.voter_codes (code_hash, label)
    values (public._code_hash(v_raw), left(trim(coalesce(v_label, '')), 100));

    out_label := left(trim(coalesce(v_label, '')), 100);
    out_code  := substr(v_raw, 1, 5) || '-' || substr(v_raw, 6);
    return next;
  end loop;
end $$;

-- Участие (только количества, НЕ результаты)
create function public.admin_overview() returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  return jsonb_build_object(
    'codes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', vc.id, 'label', vc.label,
        'votes_cast', (select count(*) from public.vote_receipts r where r.code_id = vc.id)
      ) order by vc.created_at) from public.voter_codes vc), '[]'::jsonb),
    'per_nomination', coalesce((
      select jsonb_agg(jsonb_build_object(
        'nomination_id', n.id,
        'votes_cast', (select count(*) from public.vote_receipts r where r.nomination_id = n.id)
      )) from public.nominations n), '[]'::jsonb)
  );
end $$;

-- ---------------------------------------------------------------------
-- 6. Права на выполнение функций
-- ---------------------------------------------------------------------

revoke all on function
  public.is_admin(), public._code_hash(text), public.check_code(text),
  public.cast_vote(text, uuid, uuid), public.get_results(),
  public.admin_generate_codes(text[]), public.admin_overview()
from public, anon, authenticated;

grant execute on function public.is_admin()                        to anon, authenticated;
grant execute on function public.check_code(text)                  to anon, authenticated;
grant execute on function public.cast_vote(text, uuid, uuid)       to anon, authenticated;
grant execute on function public.get_results()                     to anon, authenticated;
grant execute on function public.admin_generate_codes(text[])      to authenticated;
grant execute on function public.admin_overview()                  to authenticated;

-- ---------------------------------------------------------------------
-- 7. Стартовые номинации (можно удалить — всё редактируется в админке)
-- ---------------------------------------------------------------------

insert into public.nominations (title, description, emoji, sort_order) values
  ('Самый смешной человек года', 'Тот, кто чаще всех заставлял нас смеяться', '😂', 1),
  ('Лучший мем года',            'Мем, который мы пересылали друг другу чаще всех', '🐸', 2),
  ('Открытие года',              'Человек или событие, которое удивило в этом году', '✨', 3),
  ('Человек года',               'Главная номинация вечера', '👑', 4);

-- ---------------------------------------------------------------------
-- 8. Назначение администратора (выполнить ПОСЛЕ создания пользователя в Auth)
-- ---------------------------------------------------------------------
-- insert into public.admins (user_id)
-- select id from auth.users where email = 'ВАШ_EMAIL@example.com';

-- ---------------------------------------------------------------------
-- 9. Сброс перед новым годом (выполнять вручную в SQL Editor)
-- ---------------------------------------------------------------------
-- truncate public.ballots, public.vote_receipts, public.voter_codes;
-- update public.settings set status = 'draft' where id = 1;
