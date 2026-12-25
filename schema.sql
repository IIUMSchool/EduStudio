-- IISM Academic Manager - Supabase schema
-- Run the whole file once in Supabase > SQL Editor > New query > Run.
-- Before running, change your-admin-email@gmail.com in the last section.
--
-- If you already ran the earlier (Antigravity) schema in this project, first run this
-- single line, then run the rest. It deletes the old tables and their data:
--   drop table if exists public.activity_log, public.calendar_events, public.settings, public.timetable, public.exam_timetable, public.venues, public.teaching_assignments, public.student_private, public.students, public.subjects, public.classes, public.staff_private, public.staff, public.admins cascade;

create extension if not exists pgcrypto;

create or replace function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end; $$;

-- ===== Tables ================================================================
create table if not exists public.admins (
  email text primary key,
  created_at timestamptz not null default now()
);

create table if not exists public.staff (
  teacher_code text primary key,
  name text not null default '',
  role text not null default '',
  extra jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.classes (
  class_id text primary key,
  class_name text not null default '',
  grade int,
  section text not null default '',
  stream text not null default '',
  homeroom_teacher_code text not null default '',
  capacity int,
  extra jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.subjects (
  subject_id text primary key,
  name text not null default '',
  groups jsonb not null default '{}'::jsonb,
  exam_papers jsonb not null default '[]'::jsonb,
  exam_papers_by_grade jsonb not null default '{}'::jsonb,
  offered_grades jsonb not null default '[]'::jsonb,
  offered_classes jsonb not null default '[]'::jsonb,
  whole_grade boolean not null default false,
  extra jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.students (
  student_id text primary key,
  name text not null default '',
  gender text not null default '',
  class text not null default '',
  grade int,
  stream text not null default '',
  intensive_english boolean not null default false,
  enrolled_subjects jsonb not null default '{}'::jsonb,
  subject_override_notes text not null default '',
  approved_exception boolean not null default false,
  sport_house text not null default '',
  club text not null default '',
  nationality text not null default '',
  props jsonb not null default '{}'::jsonb,
  extra jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.teaching_assignments (
  id text primary key,
  teacher_code text not null default '',
  subject_id text not null default '',
  grade int,
  class text not null default '',
  group_code text not null default '',
  venue text not null default '',
  notes text not null default '',
  removed boolean not null default false,
  extra jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.venues (
  venue_id text primary key,
  name text not null default '',
  seating_capacity int,
  extra jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.exam_timetable (
  exam_id text primary key,
  subject_id text not null default '',
  paper_name text not null default '',
  grade int,
  exam_date text not null default '',
  start_time text not null default '',
  end_time text not null default '',
  venue_id text not null default '',
  invigilator_teacher_codes jsonb not null default '[]'::jsonb,
  assigned_student_ids jsonb not null default '[]'::jsonb,
  extra jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.timetable (
  id text primary key,
  teacher_code text not null default '',
  day text not null default '',
  period int,
  entries jsonb not null default '[]'::jsonb,
  color text not null default '',
  extra jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.settings (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.calendar_events (
  event_id text primary key,
  title text not null default '',
  start_date text not null default '',
  end_date text not null default '',
  all_day boolean not null default true,
  start_time text not null default '',
  end_time text not null default '',
  type text not null default '',
  color text not null default '',
  notes text not null default '',
  holiday boolean not null default false,
  extra jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.activity_log (
  id text primary key,
  actor text not null default '',
  role text not null default '',
  action text not null default '',
  summary text not null default '',
  at_time text not null default '',
  teacher_code text not null default '',
  created_at timestamptz not null default now()
);

-- Passcodes and birth dates live in admin-only tables, so they never reach visitors.
create table if not exists public.staff_private (
  teacher_code text primary key references public.staff (teacher_code) on delete cascade on update cascade,
  teacher_id text not null default ''
);
create table if not exists public.student_private (
  student_id text primary key references public.students (student_id) on delete cascade on update cascade,
  birth_date text not null default ''
);

create index if not exists students_class_idx on public.students (class);
create index if not exists assignments_teacher_idx on public.teaching_assignments (teacher_code);
create index if not exists timetable_teacher_idx on public.timetable (teacher_code);
create index if not exists activity_at_idx on public.activity_log (at_time desc);

do $$
declare t text;
begin
  foreach t in array array['staff','classes','subjects','students','teaching_assignments','venues','exam_timetable','timetable','settings','calendar_events'] loop
    execute format('drop trigger if exists %I_touch on public.%I', t, t);
    execute format('create trigger %I_touch before update on public.%I for each row execute function public.set_updated_at()', t, t);
  end loop;
end $$;

-- ===== Admin check ===========================================================
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select exists (
    select 1 from auth.users u join public.admins a on lower(a.email) = lower(u.email)
    where u.id = auth.uid() and u.email is not null and u.email_confirmed_at is not null
  );
$$;

-- ===== Teacher passcode (TeacherID) ==========================================
create or replace function public._verify_teacher(p_code text, p_pass text) returns text
language plpgsql stable security definer set search_path = public as $$
declare v_code text;
begin
  if coalesce(btrim(p_code), '') = '' or coalesce(btrim(p_pass), '') = '' then return null; end if;
  select s.teacher_code into v_code
  from public.staff s join public.staff_private sp on sp.teacher_code = s.teacher_code
  where s.teacher_code = btrim(p_code)
    and btrim(sp.teacher_id) <> ''
    and lower(btrim(sp.teacher_id)) = lower(btrim(p_pass))
    and upper(s.role) in ('TEACHER', 'TEACHER AL', 'COORDINATOR', 'HEAD OF IISM AL');
  return v_code;
end $$;

create or replace function public.teacher_login(p_code text, p_pass text) returns boolean
language sql stable security definer set search_path = public as $$
  select public._verify_teacher(p_code, p_pass) is not null;
$$;

-- ===== Teacher writes (own subjects and own timetable only) ==================
-- p_items: [{ "id": "...", "doc": { ...same field names the app uses... } }]
create or replace function public.teacher_save_assignments(p_code text, p_pass text, p_items jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_code text; it jsonb; d jsonb; v_id text; v_owner text; n int := 0;
begin
  v_code := public._verify_teacher(p_code, p_pass);
  if v_code is null then raise exception 'Wrong teacher code or passcode'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 200 then raise exception 'Too many items'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    v_id := it->>'id'; d := it->'doc';
    if coalesce(v_id, '') = '' or length(v_id) > 200 or jsonb_typeof(d) <> 'object' then raise exception 'Bad item'; end if;
    if d->>'TeacherCode' is distinct from v_code then raise exception 'You can only change your own subjects'; end if;
    select teacher_code into v_owner from public.teaching_assignments where id = v_id;
    if v_owner is not null and v_owner <> v_code then raise exception 'That subject belongs to another teacher'; end if;
    if not exists (select 1 from public.subjects where subject_id = d->>'SubjectID') then raise exception 'Unknown subject %', d->>'SubjectID'; end if;
    insert into public.teaching_assignments (id, teacher_code, subject_id, grade, class, group_code, venue, notes, removed)
    values (v_id, v_code, d->>'SubjectID', nullif(d->>'Grade','')::int, coalesce(d->>'Class',''), coalesce(d->>'Group',''),
            left(coalesce(d->>'Venue',''), 120), left(coalesce(d->>'Notes',''), 500), coalesce((d->>'Removed')::boolean, false))
    on conflict (id) do update set venue = excluded.venue, notes = excluded.notes, removed = excluded.removed, updated_at = now();
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.teacher_save_slots(p_code text, p_pass text, p_items jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_code text; it jsonb; d jsonb; v_id text; v_owner text; v_entries jsonb; v_color text; n int := 0;
begin
  v_code := public._verify_teacher(p_code, p_pass);
  if v_code is null then raise exception 'Wrong teacher code or passcode'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 200 then raise exception 'Too many items'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    v_id := it->>'id'; d := it->'doc';
    if coalesce(v_id, '') = '' or length(v_id) > 200 or jsonb_typeof(d) <> 'object' then raise exception 'Bad item'; end if;
    if d->>'TeacherCode' is distinct from v_code then raise exception 'You can only change your own timetable'; end if;
    if d->>'Day' not in ('Mo','Tu','We','Th','Fr') or (d->>'Period')::int not between 0 and 9 then raise exception 'Bad day or period'; end if;
    v_entries := coalesce(d->'Entries', '[]'::jsonb);
    if jsonb_typeof(v_entries) <> 'array' or jsonb_array_length(v_entries) > 12 then raise exception 'Too many entries in one period'; end if;
    v_color := coalesce(d->>'Color', '');
    if v_color <> '' and v_color !~ '^#[0-9a-fA-F]{6}$' then raise exception 'Bad colour'; end if;
    select teacher_code into v_owner from public.timetable where id = v_id;
    if v_owner is not null and v_owner <> v_code then raise exception 'That slot belongs to another teacher'; end if;
    insert into public.timetable (id, teacher_code, day, period, entries, color)
    values (v_id, v_code, d->>'Day', (d->>'Period')::int, v_entries, v_color)
    on conflict (id) do update set entries = excluded.entries, color = excluded.color, updated_at = now();
    n := n + 1;
  end loop;
  return n;
end $$;

-- p_ops: [{ "id": StudentID, "sub": "Subject name", "group": "01" | null }]
create or replace function public.teacher_enrol(p_code text, p_pass text, p_ops jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_code text; o jsonb; v_stu public.students; v_sid text; v_sub text; v_grp text; v_cur text; n int := 0;
begin
  v_code := public._verify_teacher(p_code, p_pass);
  if v_code is null then raise exception 'Wrong teacher code or passcode'; end if;
  if jsonb_typeof(p_ops) <> 'array' or jsonb_array_length(p_ops) > 400 then raise exception 'Too many students at once'; end if;
  for o in select * from jsonb_array_elements(p_ops) loop
    v_sub := o->>'sub';
    v_grp := case when jsonb_typeof(o->'group') = 'string' then btrim(o->>'group') else null end;
    select * into v_stu from public.students where student_id = o->>'id';
    if not found then raise exception 'Student % not found', o->>'id'; end if;
    select subject_id into v_sid from public.subjects where name = v_sub;
    if v_sid is null then raise exception 'Unknown subject %', v_sub; end if;

    if not exists (
      select 1 from public.teaching_assignments ta
      where ta.teacher_code = v_code and ta.subject_id = v_sid and ta.grade = v_stu.grade and not ta.removed
        and (ta.class = v_stu.class or (ta.class = '' and ta.group_code <> ''))
    ) then raise exception 'You do not teach % to % (Grade %)', v_sub, v_stu.class, v_stu.grade; end if;

    if v_grp is not null then
      if v_stu.intensive_english and v_stu.grade between 7 and 9 and v_sub in
         ('History','Arabic Foreign Language','Islamic History','English First Language','English Second Language') then
        raise exception '% is locked for % (Intensive English)', v_sub, v_stu.name;
      end if;
      if exists (select 1 from public.teaching_assignments ta
                 where ta.subject_id = v_sid and ta.grade = v_stu.grade and ta.class = v_stu.class
                   and ta.teacher_code <> v_code and not ta.removed) then
        raise exception 'Class % has another teacher for %', v_stu.class, v_sub;
      end if;
    end if;

    v_cur := v_stu.enrolled_subjects ->> v_sub;
    if v_cur is not null and v_cur <> '' and (v_grp is null or v_cur <> v_grp) then
      if not exists (select 1 from public.teaching_assignments ta
                     where ta.teacher_code = v_code and ta.subject_id = v_sid and ta.grade = v_stu.grade and not ta.removed
                       and (ta.class = v_stu.class or ta.group_code = v_cur)) then
        raise exception '% is in another teacher''s group for %', v_stu.name, v_sub;
      end if;
    end if;

    update public.students
    set enrolled_subjects = case when v_grp is null then enrolled_subjects - v_sub
                                 else jsonb_set(enrolled_subjects, array[v_sub], to_jsonb(v_grp), true) end
    where student_id = v_stu.student_id;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.teacher_log(p_code text, p_pass text, p_id text, p_doc jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  v_code := public._verify_teacher(p_code, p_pass);
  if v_code is null then raise exception 'Wrong teacher code or passcode'; end if;
  insert into public.activity_log (id, actor, role, action, summary, at_time, teacher_code)
  values (left(coalesce(p_id, gen_random_uuid()::text), 80), v_code, 'teacher', left(coalesce(p_doc->>'Action','other'), 60),
          left(coalesce(p_doc->>'Summary',''), 300), left(coalesce(p_doc->>'At', now()::text), 40), v_code)
  on conflict (id) do nothing;
end $$;

-- ===== Access rules ==========================================================
do $$
declare t text;
begin
  foreach t in array array['admins','staff','staff_private','classes','subjects','students','student_private','teaching_assignments','venues','exam_timetable','timetable','settings','calendar_events','activity_log'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

revoke all on public.admins, public.staff_private, public.student_private, public.activity_log from anon;
revoke insert, update, delete, truncate, references, trigger on
  public.staff, public.classes, public.subjects, public.students, public.teaching_assignments,
  public.venues, public.exam_timetable, public.timetable, public.settings, public.calendar_events from anon;
grant select on public.staff, public.classes, public.subjects, public.students, public.teaching_assignments,
  public.venues, public.exam_timetable, public.timetable, public.settings, public.calendar_events to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;

revoke all on function public._verify_teacher(text, text) from public, anon, authenticated;
revoke all on function public.teacher_login(text, text), public.teacher_save_assignments(text, text, jsonb),
  public.teacher_save_slots(text, text, jsonb), public.teacher_enrol(text, text, jsonb),
  public.teacher_log(text, text, text, jsonb) from public;
grant execute on function public.is_admin(), public.teacher_login(text, text), public.teacher_save_assignments(text, text, jsonb),
  public.teacher_save_slots(text, text, jsonb), public.teacher_enrol(text, text, jsonb),
  public.teacher_log(text, text, text, jsonb) to anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['staff','classes','subjects','students','teaching_assignments','venues','exam_timetable','timetable','settings','calendar_events'] loop
    execute format('drop policy if exists %I_read on public.%I', t, t);
    execute format('create policy %I_read on public.%I for select to anon, authenticated using (true)', t, t);
    execute format('drop policy if exists %I_admin on public.%I', t, t);
    execute format('create policy %I_admin on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t, t);
  end loop;
  foreach t in array array['admins','staff_private','student_private','activity_log'] loop
    execute format('drop policy if exists %I_admin on public.%I', t, t);
    execute format('create policy %I_admin on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t, t);
  end loop;
end $$;

-- ===== Live updates (only the tables that change during the day) ============
do $$
declare t text;
begin
  foreach t in array array['students','teaching_assignments','timetable','exam_timetable','settings'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ===== Your admin Gmail (change this one line) ===============================
insert into public.admins (email) values ('your-admin-email@gmail.com') on conflict (email) do nothing;
