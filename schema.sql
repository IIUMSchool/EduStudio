-- Edu Studio - the complete database for a NEW Supabase project (everything up to v18).
-- For a new, empty project only. A project that is already in use needs only the update-vNN.sql files it has not run yet.
-- Before running, change your-admin-email@gmail.com in the last line.
-- Supabase > SQL Editor > New query > paste the whole file > Run.

-- Safety stop: this file never runs on a project that already holds data.
do $$
declare n bigint := 0;
begin
  if to_regclass('public.staff') is not null then execute 'select count(*) from public.staff' into n; end if;
  if n > 0 then raise exception 'This project already has data, so schema.sql was stopped. Nothing was changed. Run only the newest update file.'; end if;
end $$;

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
    and lower(btrim(sp.teacher_id)) = lower(btrim(p_pass));   -- v11: office and support staff can sign in too
  return v_code;
end $$;

create or replace function public.teacher_login(p_code text, p_pass text) returns boolean
language sql stable security definer set search_path = public as $$
  select public._verify_teacher(p_code, p_pass) is not null;
$$;

-- ===== Teacher writes (own subjects and own timetable only) ==================
-- p_items: [{ "id": "...", "doc": { ...same field names the app uses... } }]
-- ===== v10: lock (the admin can freeze teacher changes) =====================
create or replace function public._lock_check(p_key text, p_who text) returns void
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if p_who = 'ADMIN' then return; end if;
  select data -> 'Lock' into v from public.settings where id = 'app';
  if v is null or coalesce((v ->> 'On')::boolean, false) is not true then return; end if;
  if coalesce((v ->> p_key)::boolean, true) then
    raise exception 'The admin has locked changes (%). Ask the admin to unlock.', p_key;
  end if;
end $$;
revoke all on function public._lock_check(text, text) from public;

create or replace function public.teacher_save_assignments(p_code text, p_pass text, p_items jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_code text; it jsonb; d jsonb; v_id text; v_owner text; v_mode text; n int := 0;
begin
  v_code := public._verify_teacher(p_code, p_pass);
  if v_code is null then raise exception 'Wrong teacher code or passcode'; end if;
  perform public._lock_check('Subjects', v_code);
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 200 then raise exception 'Too many items'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    v_id := it->>'id'; d := it->'doc';
    if coalesce(v_id, '') = '' or length(v_id) > 200 or jsonb_typeof(d) <> 'object' then raise exception 'Bad item'; end if;
    if d->>'TeacherCode' is distinct from v_code then raise exception 'You can only change your own subjects'; end if;
    select teacher_code into v_owner from public.teaching_assignments where id = v_id;
    if v_owner is not null and v_owner <> v_code then raise exception 'That subject belongs to another teacher'; end if;
    if not exists (select 1 from public.subjects where subject_id = d->>'SubjectID') then raise exception 'Unknown subject %', d->>'SubjectID'; end if;
    if v_owner is null then
      select extra->>'Mode' into v_mode from public.subjects where subject_id = d->>'SubjectID';
      if v_mode = 'block' and coalesce(d->>'Class','') <> '' then raise exception 'This subject is taught as a subject block, not a whole class'; end if;
      if v_mode = 'class' and coalesce(d->>'Group','') <> '' then raise exception 'This subject is taught as a whole class, not a subject block'; end if;
    end if;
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
  perform public._lock_check('Timetable', v_code);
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
declare v_code text; o jsonb; v_stu public.students; v_sid text; v_sub text; v_grp text; v_cur text; v_rep text; v_home boolean; n int := 0;
begin
  v_code := public._verify_teacher(p_code, p_pass);
  if v_code is null then raise exception 'Wrong teacher code or passcode'; end if;
  perform public._lock_check('Subjects', v_code);
  if jsonb_typeof(p_ops) <> 'array' or jsonb_array_length(p_ops) > 400 then raise exception 'Too many students at once'; end if;
  for o in select * from jsonb_array_elements(p_ops) loop
    v_sub := o->>'sub';
    v_grp := case when jsonb_typeof(o->'group') = 'string' then btrim(o->>'group') else null end;
    v_rep := case when jsonb_typeof(o->'replace') = 'string' then btrim(o->>'replace') else null end;
    select * into v_stu from public.students where student_id = o->>'id';
    if not found then raise exception 'Student % not found', o->>'id'; end if;
    select subject_id into v_sid from public.subjects where name = v_sub;
    if v_sid is null then raise exception 'Unknown subject %', v_sub; end if;

    v_home := exists (select 1 from public.classes cl where cl.class_id = v_stu.class and cl.homeroom_teacher_code = v_code);

    if not v_home and not exists (
      select 1 from public.teaching_assignments ta
      where ta.teacher_code = v_code and ta.subject_id = v_sid and ta.grade = v_stu.grade and not ta.removed
        and (ta.class = v_stu.class or (ta.class = '' and ta.group_code <> ''))
    ) then raise exception 'You do not teach % to % (Grade %)', v_sub, v_stu.class, v_stu.grade; end if;

    if v_grp is not null then
      if v_stu.intensive_english and v_stu.grade between 7 and 9 and v_sub in
         ('History','Arabic Foreign Language','Islamic History','English First Language','English Second Language') then
        raise exception '% is locked for % (Intensive English)', v_sub, v_stu.name;
      end if;
      if not v_home and exists (select 1 from public.teaching_assignments ta
                 where ta.subject_id = v_sid and ta.grade = v_stu.grade and ta.class = v_stu.class
                   and ta.teacher_code <> v_code and not ta.removed) then
        raise exception 'Class % has another teacher for %', v_stu.class, v_sub;
      end if;
    end if;

    v_cur := v_stu.enrolled_subjects ->> v_sub;
    if not v_home and v_cur is not null and v_cur <> '' and (v_grp is null or v_cur <> v_grp) then
      if not exists (select 1 from public.teaching_assignments ta
                     where ta.teacher_code = v_code and ta.subject_id = v_sid and ta.grade = v_stu.grade and not ta.removed
                       and (ta.class = v_stu.class or ta.group_code = v_cur)) then
        raise exception '% is in another teacher''s group for %', v_stu.name, v_sub;
      end if;
    end if;

    -- switching track: the student leaves another choice of the same track (for example Iqra' -> Quran)
    if v_rep is not null and v_rep <> '' then
      if v_grp is null or not exists (
        select 1 from jsonb_array_elements('[["Quran","Iqra''","Tahfiz"],["Arabic Foreign Language","Malay Non Native","Malay Native","French"],["English First Language","English Second Language"],["Business Studies","Add Math","Art","Geography"],["History","Accounting"]]'::jsonb) s
        where jsonb_exists(s, v_sub) and jsonb_exists(s, v_rep)
      ) then raise exception '% and % are not choices of the same track', v_sub, v_rep; end if;
    end if;

    update public.students
    set enrolled_subjects = (case when v_grp is null then enrolled_subjects - v_sub
                                  else jsonb_set(enrolled_subjects, array[v_sub], to_jsonb(v_grp), true) end) - coalesce(v_rep, '')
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

-- ===== v7: attendance, relief, coordinator access (same as update-v7.sql) =====
-- ===== Relief (cover) records ==============================================
create table if not exists public.relief (
  id text primary key,
  rel_date text not null default '',          -- YYYY-MM-DD
  period int not null default 0,
  absent_code text not null default '',
  relief_code text not null default '',
  entries jsonb not null default '[]'::jsonb,  -- the lessons covered: [{AssignmentId, SubjectID, Grade, Class, Group}]
  note text not null default '',
  by_code text not null default '',
  extra jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists relief_date_idx on public.relief (rel_date);
create index if not exists relief_teacher_idx on public.relief (relief_code);

-- ===== Attendance records (not public: only signed-in teachers and the admin) ==
create table if not exists public.attendance (
  att_date date not null,
  period int not null,                        -- 1..9 lesson period, 0 = homeroom (whole school day)
  session text not null,                      -- teaching assignment id, or HR:<class> for homeroom
  student_id text not null references public.students (student_id) on delete cascade on update cascade,
  status text not null check (status in ('P', 'A', 'L', 'E')),   -- present, absent, late, excused
  owner_code text not null default '',        -- the teacher the lesson belongs to
  marked_by text not null default '',         -- who tapped it (a relief teacher, a coordinator ...)
  marked_at timestamptz not null default now(),
  primary key (att_date, period, session, student_id)
);
create index if not exists attendance_student_idx on public.attendance (att_date, student_id);
create index if not exists attendance_session_idx on public.attendance (session, att_date);

do $$
declare t text;
begin
  foreach t in array array['relief'] loop
    execute format('drop trigger if exists %I_touch on public.%I', t, t);
    execute format('create trigger %I_touch before update on public.%I for each row execute function public.set_updated_at()', t, t);
  end loop;
end $$;

-- ===== Who is who ==========================================================
-- ADMIN (Google sign-in) or a teacher who typed the right passcode.
create or replace function public._who(p_code text, p_pass text) returns text
language plpgsql stable security definer set search_path = public as $$
declare v text;
begin
  if public.is_admin() then return 'ADMIN'; end if;
  v := public._verify_teacher(p_code, p_pass);
  if v is null then raise exception 'Wrong teacher code or passcode'; end if;
  return v;
end $$;

-- Coordinator rule written by the admin in the app (settings row "access").
-- p_perm: Attendance | Relief | Timetable.  p_target: the teacher whose records are touched.
create or replace function public._coord_can(p_code text, p_perm text, p_target text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare a jsonb; c jsonb;
begin
  select data into a from public.settings where id = 'access';
  if a is null then return false; end if;
  c := a -> 'Coordinators' -> p_code;
  if c is null or jsonb_typeof(c) <> 'object' then return false; end if;
  if coalesce(c ->> p_perm, 'false') <> 'true' then return false; end if;
  if p_target is null or p_target = p_code then return true; end if;
  if exists (select 1 from jsonb_array_elements_text(coalesce(c -> 'Teachers', '[]'::jsonb)) t where t = p_target) then return true; end if;
  return exists (
    select 1 from jsonb_array_elements(coalesce(a -> 'Departments', '[]'::jsonb)) d
    where (d ->> 'id') in (select jsonb_array_elements_text(coalesce(c -> 'Depts', '[]'::jsonb)))
      and exists (select 1 from jsonb_array_elements_text(coalesce(d -> 'members', '[]'::jsonb)) m where m = p_target)
  );
end $$;

create or replace function public._att_allowed(p_who text, p_session text, p_date date, p_period int) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare o text; h text;
begin
  if p_who = 'ADMIN' then return true; end if;
  if p_session like 'HR:%' then
    select homeroom_teacher_code into h from public.classes where class_id = substr(p_session, 4);
    if h is null or h = '' then return false; end if;
    return h = p_who or public._coord_can(p_who, 'Attendance', h);
  end if;
  select teacher_code into o from public.teaching_assignments where id = p_session;
  if o is null then return false; end if;
  if o = p_who or public._coord_can(p_who, 'Attendance', o) then return true; end if;
  if p_date is null then return false; end if;
  return exists (
    select 1 from public.relief r
    where r.rel_date = p_date::text and r.period = p_period and r.relief_code = p_who
      and r.entries @> jsonb_build_array(jsonb_build_object('AssignmentId', p_session))
  );
end $$;

-- ===== Attendance: save ====================================================
-- p_rows: [{ "d": "2026-12-16", "p": 3, "s": "<assignment id | HR:class>", "i": "<student id>", "st": "P|A|L|E|" }]
-- st empty = remove the mark.
create or replace function public.att_save(p_code text, p_pass text, p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_who text; r jsonb; v_d date; v_p int; v_s text; v_i text; v_st text; v_owner text; n int := 0; ok jsonb := '{}'::jsonb; k text;
begin
  v_who := public._who(p_code, p_pass);
  perform public._lock_check('Attendance', v_who);
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 600 then raise exception 'Too many rows at once'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    v_d := (r ->> 'd')::date; v_p := (r ->> 'p')::int; v_s := r ->> 's'; v_i := r ->> 'i'; v_st := coalesce(r ->> 'st', '');
    if v_p not between 0 and 9 then raise exception 'Bad period'; end if;
    if v_d > (now() at time zone 'Asia/Kuala_Lumpur')::date + 1 then raise exception 'You cannot mark a future day'; end if;
    if (v_s like 'HR:%') <> (v_p = 0) then raise exception 'Homeroom is period 0'; end if;
    k := v_d::text || '|' || v_p || '|' || v_s;
    if not jsonb_exists(ok, k) then
      if not public._att_allowed(v_who, v_s, v_d, v_p) then raise exception 'You cannot mark this lesson (%)', v_s; end if;
      ok := ok || jsonb_build_object(k, true);
    end if;
    if v_st = '' then
      delete from public.attendance where att_date = v_d and period = v_p and session = v_s and student_id = v_i;
    else
      if v_st not in ('P', 'A', 'L', 'E') then raise exception 'Bad status'; end if;
      if v_s like 'HR:%' then
        select coalesce(homeroom_teacher_code, '') into v_owner from public.classes where class_id = substr(v_s, 4);
      else
        select teacher_code into v_owner from public.teaching_assignments where id = v_s;
      end if;
      insert into public.attendance (att_date, period, session, student_id, status, owner_code, marked_by, marked_at)
      values (v_d, v_p, v_s, v_i, v_st, coalesce(v_owner, ''), case when v_who = 'ADMIN' then 'Admin' else v_who end, now())
      on conflict (att_date, period, session, student_id)
      do update set status = excluded.status, marked_by = excluded.marked_by, marked_at = now();
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ===== Attendance: what was already marked on one day for some students (used for prefill) ====
create or replace function public.att_day(p_code text, p_pass text, p_date date, p_ids text[]) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_who text;
begin
  v_who := public._who(p_code, p_pass);
  if coalesce(array_length(p_ids, 1), 0) > 600 then raise exception 'Too many students'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('p', a.period, 's', a.session, 'i', a.student_id, 'st', a.status, 'by', a.marked_by))
    from public.attendance a where a.att_date = p_date and a.student_id = any (p_ids)
  ), '[]'::jsonb);
end $$;

-- ===== Attendance: one line per lesson marked on a day (counts) ============
create or replace function public.att_overview(p_code text, p_pass text, p_date date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_who text;
begin
  v_who := public._who(p_code, p_pass);
  return coalesce((
    select jsonb_agg(x) from (
      select jsonb_build_object('p', period, 's', session, 'owner', max(owner_code), 'by', max(marked_by),
        'n', count(*), 'P', count(*) filter (where status = 'P'), 'A', count(*) filter (where status = 'A'),
        'L', count(*) filter (where status = 'L'), 'E', count(*) filter (where status = 'E')) as x
      from public.attendance where att_date = p_date group by period, session
    ) q
  ), '[]'::jsonb);
end $$;

-- ===== Attendance: one lesson (or one homeroom) over a date range (monthly export) ====
create or replace function public.att_range(p_code text, p_pass text, p_from date, p_to date, p_session text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_who text;
begin
  v_who := public._who(p_code, p_pass);
  if p_to - p_from > 62 then raise exception 'Choose at most two months'; end if;
  if not public._att_allowed(v_who, p_session, null, null) then raise exception 'You cannot read this attendance'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('d', a.att_date, 'p', a.period, 'i', a.student_id, 'st', a.status, 'by', a.marked_by) order by a.att_date, a.period)
    from public.attendance a where a.session = p_session and a.att_date between p_from and p_to
  ), '[]'::jsonb);
end $$;

-- ===== Relief: save and delete =============================================
-- p_items: [{ "id": "...", "doc": { "Date": "2026-12-16", "Period": 3, "AbsentCode": "ABC", "ReliefCode": "XYZ", "Entries": [...], "Note": "" } }]
-- (relief_save lives in the v8 section below; it also tells the relief teacher.)

create or replace function public.relief_delete(p_code text, p_pass text, p_ids text[]) returns int
language plpgsql security definer set search_path = public as $$
declare v_who text; n int;
begin
  v_who := public._who(p_code, p_pass);
  perform public._lock_check('Relief', v_who);
  if v_who <> 'ADMIN' and not public._coord_can(v_who, 'Relief', v_who) then raise exception 'You do not have access to relief'; end if;
  delete from public.relief where id = any (p_ids);
  get diagnostics n = row_count;
  return n;
end $$;

-- ===== Timetable: coordinators can edit the timetable of teachers in their group ======
-- (replaces teacher_save_slots; a teacher still edits only their own, a coordinator also the teachers the admin gave them)
create or replace function public.teacher_save_slots(p_code text, p_pass text, p_items jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_code text; it jsonb; d jsonb; v_id text; v_owner text; v_entries jsonb; v_color text; v_target text; n int := 0;
begin
  v_code := public._verify_teacher(p_code, p_pass);
  if v_code is null then raise exception 'Wrong teacher code or passcode'; end if;
  perform public._lock_check('Timetable', v_code);
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 200 then raise exception 'Too many items'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    v_id := it ->> 'id'; d := it -> 'doc';
    if coalesce(v_id, '') = '' or length(v_id) > 200 or jsonb_typeof(d) <> 'object' then raise exception 'Bad item'; end if;
    v_target := d ->> 'TeacherCode';
    if v_target is distinct from v_code and not public._coord_can(v_code, 'Timetable', v_target) then raise exception 'You can only change your own timetable'; end if;
    if d ->> 'Day' not in ('Mo', 'Tu', 'We', 'Th', 'Fr') or (d ->> 'Period')::int not between 0 and 9 then raise exception 'Bad day or period'; end if;
    v_entries := coalesce(d -> 'Entries', '[]'::jsonb);
    if jsonb_typeof(v_entries) <> 'array' or jsonb_array_length(v_entries) > 12 then raise exception 'Too many entries in one period'; end if;
    v_color := coalesce(d ->> 'Color', '');
    if v_color <> '' and v_color !~ '^#[0-9a-fA-F]{6}$' then raise exception 'Bad colour'; end if;
    select teacher_code into v_owner from public.timetable where id = v_id;
    if v_owner is not null and v_owner <> v_target then raise exception 'That slot belongs to another teacher'; end if;
    insert into public.timetable (id, teacher_code, day, period, entries, color)
    values (v_id, v_target, d ->> 'Day', (d ->> 'Period')::int, v_entries, v_color)
    on conflict (id) do update set entries = excluded.entries, color = excluded.color, updated_at = now();
    n := n + 1;
  end loop;
  return n;
end $$;

-- ===== Access rules ========================================================
alter table public.relief enable row level security;
alter table public.attendance enable row level security;

revoke all on public.attendance from anon;
revoke insert, update, delete, truncate, references, trigger on public.relief from anon;
grant select on public.relief to anon, authenticated;
grant select, insert, update, delete on public.relief, public.attendance to authenticated;

drop policy if exists relief_read on public.relief;
create policy relief_read on public.relief for select to anon, authenticated using (true);
drop policy if exists relief_admin on public.relief;
create policy relief_admin on public.relief for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists attendance_admin on public.attendance;
create policy attendance_admin on public.attendance for all to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on function public._who(text, text), public._coord_can(text, text, text), public._att_allowed(text, text, date, int) from public, anon, authenticated;
revoke all on function public.att_save(text, text, jsonb), public.att_day(text, text, date, text[]), public.att_overview(text, text, date),
  public.att_range(text, text, date, date, text), public.relief_delete(text, text, text[]),
  public.teacher_save_slots(text, text, jsonb) from public;
grant execute on function public.att_save(text, text, jsonb), public.att_day(text, text, date, text[]), public.att_overview(text, text, date),
  public.att_range(text, text, date, date, text), public.relief_delete(text, text, text[]),
  public.teacher_save_slots(text, text, jsonb) to anon, authenticated;

-- ===== Live updates for relief =============================================
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'relief') then
    alter publication supabase_realtime add table public.relief;
  end if;
exception when undefined_object then null;
end $$;


-- ===== v8: feedback, notifications, sports and COCU (same as update-v8.sql) =====

-- ===== Feedback (read only by the admin) ===================================
create table if not exists public.feedback (
  id text primary key default gen_random_uuid()::text,
  by_code text not null default '',            -- teacher short name, or Admin
  message text not null default '',
  page text not null default '',               -- the tab the person was on
  status text not null default 'new',          -- new | done
  created_at timestamptz not null default now()
);
create index if not exists feedback_by_idx on public.feedback (by_code, created_at);

-- ===== Notifications =======================================================
create table if not exists public.notifications (
  id text primary key default gen_random_uuid()::text,
  title text not null default '',
  body text not null default '',
  tab text not null default '',                -- optional tab to open when tapped
  kind text not null default 'note',           -- note | relief | template name
  to_all boolean not null default true,
  to_codes text[] not null default '{}',       -- used when to_all is false
  by_code text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists notifications_created_idx on public.notifications (created_at desc);

create table if not exists public.notification_reads (
  notif_id text not null references public.notifications (id) on delete cascade,
  teacher_code text not null,
  read_at timestamptz not null default now(),
  primary key (notif_id, teacher_code)
);

alter table public.feedback enable row level security;
alter table public.notifications enable row level security;
alter table public.notification_reads enable row level security;
revoke all on public.feedback, public.notifications, public.notification_reads from anon;
grant select, insert, update, delete on public.feedback, public.notifications, public.notification_reads to authenticated;
drop policy if exists feedback_admin on public.feedback;
create policy feedback_admin on public.feedback for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists notifications_admin on public.notifications;
create policy notifications_admin on public.notifications for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists notification_reads_admin on public.notification_reads;
create policy notification_reads_admin on public.notification_reads for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- ===== Feedback: send (with a spam limit) ==================================
-- At most 1 message per 30 seconds, 3 per hour and 8 per day for each person; the same text twice in a day is refused.
create or replace function public.feedback_submit(p_code text, p_pass text, p_message text, p_page text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_who text; v_name text; m text; n_hour int; n_day int; last_at timestamptz;
begin
  v_who := public._who(p_code, p_pass);
  v_name := case when v_who = 'ADMIN' then 'Admin' else v_who end;
  m := btrim(coalesce(p_message, ''));
  if length(m) < 3 then raise exception 'Please write a little more.'; end if;
  if length(m) > 1000 then raise exception 'Please keep it under 1000 characters.'; end if;
  select max(created_at) into last_at from public.feedback where by_code = v_name;
  if last_at is not null and last_at > now() - interval '30 seconds' then raise exception 'Please wait a moment before sending another message.'; end if;
  select count(*) into n_hour from public.feedback where by_code = v_name and created_at > now() - interval '1 hour';
  if n_hour >= 3 then raise exception 'You have sent 3 messages in the last hour. Please try again later.'; end if;
  select count(*) into n_day from public.feedback where by_code = v_name and created_at > now() - interval '1 day';
  if n_day >= 8 then raise exception 'You have reached today''s limit of 8 messages. Please try again tomorrow.'; end if;
  if exists (select 1 from public.feedback where by_code = v_name and message = m and created_at > now() - interval '1 day') then
    raise exception 'You already sent this message today.';
  end if;
  insert into public.feedback (by_code, message, page) values (v_name, m, left(coalesce(p_page, ''), 40));
  return jsonb_build_object('ok', true, 'left_hour', 2 - n_hour, 'left_day', 7 - n_day);
end $$;

-- ===== Notifications: send (admin only), list (for me), mark read ==========
create or replace function public.notif_send(p_code text, p_pass text, p_title text, p_body text, p_tab text, p_to text[], p_kind text) returns text
language plpgsql security definer set search_path = public as $$
declare v_who text; v_id text; v_codes text[];
begin
  v_who := public._who(p_code, p_pass);
  if v_who <> 'ADMIN' then raise exception 'Only the admin can send notifications'; end if;
  if btrim(coalesce(p_title, '')) = '' then raise exception 'Write a title.'; end if;
  v_codes := coalesce(p_to, '{}');
  if array_length(v_codes, 1) > 120 then raise exception 'Too many recipients'; end if;
  insert into public.notifications (title, body, tab, kind, to_all, to_codes, by_code)
  values (left(btrim(p_title), 120), left(coalesce(p_body, ''), 1500), left(coalesce(p_tab, ''), 30), left(coalesce(nullif(p_kind, ''), 'note'), 30),
          coalesce(array_length(v_codes, 1), 0) = 0, v_codes, 'Admin')
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.notif_list(p_code text, p_pass text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_code text;
begin
  v_code := public._verify_teacher(p_code, p_pass);
  if v_code is null then raise exception 'Wrong teacher code or passcode'; end if;
  return coalesce((
    select jsonb_agg(x order by (x ->> 'at') desc) from (
      select jsonb_build_object('id', n.id, 'title', n.title, 'body', n.body, 'tab', n.tab, 'kind', n.kind, 'at', n.created_at,
        'read', exists (select 1 from public.notification_reads r where r.notif_id = n.id and r.teacher_code = v_code)) as x
      from public.notifications n
      where (n.to_all or v_code = any (n.to_codes)) and n.created_at > now() - interval '60 days'
      order by n.created_at desc limit 60
    ) q
  ), '[]'::jsonb);
end $$;

create or replace function public.notif_read(p_code text, p_pass text, p_ids text[]) returns int
language plpgsql security definer set search_path = public as $$
declare v_code text; n int;
begin
  v_code := public._verify_teacher(p_code, p_pass);
  if v_code is null then raise exception 'Wrong teacher code or passcode'; end if;
  insert into public.notification_reads (notif_id, teacher_code)
  select n2.id, v_code from public.notifications n2
  where n2.id = any (p_ids) and (n2.to_all or v_code = any (n2.to_codes))
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- ===== Relief: same as v7, and the relief teacher gets a notification =======
create or replace function public.relief_save(p_code text, p_pass text, p_items jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_who text; it jsonb; d jsonb; v_id text; v_date date; v_p int; v_ab text; v_re text; v_day text; n int := 0; v_old text; v_what text;
begin
  v_who := public._who(p_code, p_pass);
  perform public._lock_check('Relief', v_who);
  if v_who <> 'ADMIN' and not public._coord_can(v_who, 'Relief', v_who) then raise exception 'You do not have access to relief'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 60 then raise exception 'Too many items'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    v_id := it ->> 'id'; d := it -> 'doc';
    if coalesce(v_id, '') = '' or length(v_id) > 200 or jsonb_typeof(d) <> 'object' then raise exception 'Bad item'; end if;
    v_date := (d ->> 'Date')::date; v_p := (d ->> 'Period')::int; v_ab := d ->> 'AbsentCode'; v_re := d ->> 'ReliefCode';
    if v_p not between 1 and 9 then raise exception 'Bad period'; end if;
    if v_ab = v_re then raise exception 'The relief teacher cannot be the absent teacher'; end if;
    if not exists (select 1 from public.staff where teacher_code = v_ab) or not exists (select 1 from public.staff where teacher_code = v_re) then raise exception 'Unknown teacher'; end if;
    v_day := (array['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'])[extract(isodow from v_date)::int];
    if exists (select 1 from public.timetable t where t.teacher_code = v_re and t.day = v_day and t.period = v_p and jsonb_array_length(t.entries) > 0) then
      raise exception '% already has a lesson in period % on that day', v_re, v_p;
    end if;
    if exists (select 1 from public.relief r where r.rel_date = v_date::text and r.period = v_p and r.relief_code = v_re and r.id <> v_id) then
      raise exception '% already has relief in period % on that day', v_re, v_p;
    end if;
    select relief_code into v_old from public.relief where id = v_id;
    insert into public.relief (id, rel_date, period, absent_code, relief_code, entries, note, by_code)
    values (v_id, v_date::text, v_p, v_ab, v_re, coalesce(d -> 'Entries', '[]'::jsonb), left(coalesce(d ->> 'Note', ''), 300), case when v_who = 'ADMIN' then 'Admin' else v_who end)
    on conflict (id) do update set relief_code = excluded.relief_code, entries = excluded.entries, note = excluded.note, by_code = excluded.by_code, updated_at = now();
    if v_old is distinct from v_re then
      v_what := coalesce((select string_agg(distinct (e ->> 'SubjectID') || ' ' || coalesce(nullif(e ->> 'Class', ''), 'Gr ' || (e ->> 'Grade')), ', ')
                          from jsonb_array_elements(coalesce(d -> 'Entries', '[]'::jsonb)) e), 'a lesson');
      insert into public.notifications (title, body, tab, kind, to_all, to_codes, by_code)
      values ('Relief duty', 'Please cover ' || v_ab || '''s lesson (' || v_what || ') in period ' || v_p || ' on ' || to_char(v_date, 'Dy DD Mon YYYY') || '.' ||
              case when coalesce(d ->> 'Note', '') <> '' then ' Note: ' || left(d ->> 'Note', 300) else '' end,
              'attendance', 'relief', false, array[v_re], case when v_who = 'ADMIN' then 'Admin' else v_who end);
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ===== Sports and COCU: house, club / society, sports / games, uniform body ====
-- p_rows: [{ "id": "<student id>", "house": "Red", "club": "Debate", "sports": "Football", "uniform": "Scout" }]
-- Allowed for the admin and for a coordinator the admin gave the "Sports and COCU" permission.
create or replace function public.cocu_save(p_code text, p_pass text, p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_who text; r jsonb; n int := 0;
begin
  v_who := public._who(p_code, p_pass);
  perform public._lock_check('Cocu', v_who);
  if v_who <> 'ADMIN' and not public._coord_can(v_who, 'Cocu', null) then raise exception 'You do not have access to sports and COCU'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 600 then raise exception 'Too many rows at once'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    update public.students s set
      sport_house = left(coalesce(r ->> 'house', s.sport_house), 60),
      club = left(coalesce(r ->> 'club', s.club), 80),
      props = coalesce(s.props, '{}'::jsonb)
        || jsonb_build_object('Sports / games', left(coalesce(r ->> 'sports', coalesce(s.props ->> 'Sports / games', '')), 80),
                              'Uniform body', left(coalesce(r ->> 'uniform', coalesce(s.props ->> 'Uniform body', '')), 80),
                              'Elite club', left(coalesce(r ->> 'elite', coalesce(s.props ->> 'Elite club', '')), 80)),
      updated_at = now()
    where s.student_id = r ->> 'id';
    n := n + 1;
  end loop;
  return n;
end $$;

-- ===== v9: each teacher's own subject colours (same as update-v9.sql) =====
-- Kept in the settings row "tcolors": { "<teacher code>": { "ISL|10": "#aabbcc" } }. A teacher can only change their own entry.
create or replace function public.teacher_colors_save(p_code text, p_pass text, p_colors jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_who text; k text; v text; clean jsonb := '{}'::jsonb; n int := 0;
begin
  v_who := public._who(p_code, p_pass);
  if v_who = 'ADMIN' then raise exception 'The admin saves colours from the admin screen'; end if;
  if p_colors is null or jsonb_typeof(p_colors) <> 'object' then raise exception 'Bad colours'; end if;
  for k, v in select key, value #>> '{}' from jsonb_each(p_colors) loop
    if length(k) > 40 or v !~ '^#[0-9a-fA-F]{6}$' then continue; end if;
    clean := clean || jsonb_build_object(k, lower(v));
    n := n + 1;
    if n >= 200 then exit; end if;
  end loop;
  insert into public.settings (id, data, updated_at) values ('tcolors', jsonb_build_object(v_who, clean), now())
  on conflict (id) do update
    set data = jsonb_set(coalesce(public.settings.data, '{}'::jsonb), array[v_who], clean, true), updated_at = now();
  return n;
end $$;

-- ===== Access to the functions ==============================================
revoke all on function public.feedback_submit(text, text, text, text), public.notif_send(text, text, text, text, text, text[], text),
  public.notif_list(text, text), public.notif_read(text, text, text[]), public.relief_save(text, text, jsonb), public.cocu_save(text, text, jsonb), public.teacher_colors_save(text, text, jsonb) from public;
grant execute on function public.feedback_submit(text, text, text, text), public.notif_send(text, text, text, text, text, text[], text),
  public.notif_list(text, text), public.notif_read(text, text, text[]), public.relief_save(text, text, jsonb), public.cocu_save(text, text, jsonb), public.teacher_colors_save(text, text, jsonb) to anon, authenticated;

-- ===== Marks =====
create table if not exists public.assessments (
  id text primary key,
  subject_id text not null,
  grade int not null,
  name text not null,
  type text not null default '',
  max_mark numeric not null default 100 check (max_mark > 0),
  term text not null default '',
  assess_date text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists assessments_sg_idx on public.assessments (subject_id, grade);

create table if not exists public.marks (
  assessment_id text not null references public.assessments(id) on delete cascade,
  student_id text not null,
  score numeric,
  absent boolean not null default false,
  entered_by text not null default '',
  updated_at timestamptz not null default now(),
  primary key (assessment_id, student_id)
);
create index if not exists marks_student_idx on public.marks (student_id);

alter table public.assessments enable row level security;
alter table public.marks enable row level security;

drop policy if exists assessments_read on public.assessments;
create policy assessments_read on public.assessments for select to anon, authenticated using (true);
drop policy if exists assessments_admin on public.assessments;
create policy assessments_admin on public.assessments for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists marks_admin on public.marks;
create policy marks_admin on public.marks for all to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.marks from anon;
revoke all on public.assessments from anon;
grant select on public.assessments to anon;
grant select, insert, update, delete on public.assessments, public.marks to authenticated;

-- ===== helpers ===============================================================
-- Who is calling: '*' for the admin, the TeacherCode for a teacher, error otherwise.
create or replace function public._marks_actor(p_code text, p_pass text) returns text
language plpgsql stable security definer set search_path = public as $$
declare v text;
begin
  if public.is_admin() then return '*'; end if;
  v := public._verify_teacher(p_code, p_pass);
  if v is null then raise exception 'Sign in as a teacher or admin first'; end if;
  return v;
end $$;

-- May this actor enter marks for this student in this subject?
create or replace function public._marks_can_edit(p_actor text, p_subject text, p_grade int, p_student text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare s public.students%rowtype; v_name text;
begin
  if p_actor = '*' then return true; end if;
  select * into s from public.students where student_id = p_student;
  if not found or s.grade is distinct from p_grade then return false; end if;
  select name into v_name from public.subjects where subject_id = p_subject;
  return exists (
    select 1 from public.teaching_assignments ta
    where ta.teacher_code = p_actor and ta.subject_id = p_subject and ta.grade = p_grade and not ta.removed
      and ( ta.class = s.class
         or (ta.class = '' and ta.group_code = 'ALL')
         or (ta.class = '' and ta.group_code <> '' and (s.enrolled_subjects ->> v_name) = ta.group_code) ));
end $$;

-- ===== read all marks of one grade (teachers and admin) ======================
create or replace function public.marks_fetch(p_code text, p_pass text, p_grade int) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_actor text; v jsonb;
begin
  v_actor := public._marks_actor(p_code, p_pass);
  select coalesce(jsonb_agg(jsonb_build_array(m.assessment_id, m.student_id, m.score, m.absent)), '[]'::jsonb) into v
  from public.marks m join public.assessments a on a.id = m.assessment_id
  where a.grade = p_grade;
  return v;
end $$;

-- ===== save marks: p_items = [{ "a": assessmentId, "s": studentId, "v": number|null, "ab": bool }] ====
create or replace function public.marks_save(p_code text, p_pass text, p_items jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_actor text; it jsonb; ass public.assessments%rowtype; v_score numeric; v_abs boolean; n int := 0; v_sum text;
begin
  v_actor := public._marks_actor(p_code, p_pass);
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 400 then raise exception 'Too many marks in one save'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into ass from public.assessments where id = it->>'a';
    if not found then raise exception 'Unknown assessment'; end if;
    if not public._marks_can_edit(v_actor, ass.subject_id, ass.grade, it->>'s') then
      raise exception 'You can only enter marks for your own classes (student %)', it->>'s';
    end if;
    v_score := case when jsonb_typeof(it->'v') = 'number' then (it->>'v')::numeric else null end;
    v_abs := coalesce((it->>'ab')::boolean, false);
    if v_score is not null and (v_score < 0 or v_score > ass.max_mark) then
      raise exception 'Mark % is outside 0 to % for %', v_score, ass.max_mark, ass.name;
    end if;
    if v_score is null and not v_abs then
      delete from public.marks where assessment_id = ass.id and student_id = it->>'s';
    else
      insert into public.marks (assessment_id, student_id, score, absent, entered_by)
      values (ass.id, it->>'s', case when v_abs then null else v_score end, v_abs, case when v_actor = '*' then 'ADMIN' else v_actor end)
      on conflict (assessment_id, student_id) do update
        set score = excluded.score, absent = excluded.absent, entered_by = excluded.entered_by, updated_at = now();
    end if;
    n := n + 1;
  end loop;
  if n > 0 then
    v_sum := 'Saved ' || n || ' mark(s)';
    insert into public.activity_log (id, actor, role, action, summary, at_time, teacher_code)
    values (gen_random_uuid()::text, case when v_actor = '*' then 'Admin' else v_actor end,
            case when v_actor = '*' then 'admin' else 'teacher' end, 'marks.save', v_sum, now()::text,
            case when v_actor = '*' then '' else v_actor end);
  end if;
  return n;
end $$;

-- ===== create / change an assessment =========================================
-- p_doc = { id, subject_id, grade, name, type, max_mark, term, date }
create or replace function public.marks_save_assessment(p_code text, p_pass text, p_doc jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare v_actor text; v_id text; v_grade int; v_sub text; v_max numeric; v_old public.assessments%rowtype; v_name text;
begin
  v_actor := public._marks_actor(p_code, p_pass);
  v_id := left(coalesce(p_doc->>'id', ''), 80);
  v_sub := p_doc->>'subject_id';
  v_grade := nullif(p_doc->>'grade', '')::int;
  v_name := left(btrim(coalesce(p_doc->>'name', '')), 80);
  v_max := coalesce(nullif(p_doc->>'max_mark', '')::numeric, 0);
  if v_id = '' or v_name = '' or v_max <= 0 or v_grade is null then raise exception 'Name, maximum mark and grade are needed'; end if;
  if not exists (select 1 from public.subjects where subject_id = v_sub) then raise exception 'Unknown subject'; end if;
  if v_actor <> '*' and not exists (
      select 1 from public.teaching_assignments ta
      where ta.teacher_code = v_actor and ta.subject_id = v_sub and ta.grade = v_grade and not ta.removed) then
    raise exception 'You do not teach this subject in this grade';
  end if;
  select * into v_old from public.assessments where id = v_id;
  if found then
    if v_old.subject_id <> v_sub or v_old.grade <> v_grade then raise exception 'Subject and grade cannot be changed'; end if;
    if v_actor <> '*' and v_old.created_by <> v_actor then raise exception 'Only % (who made it) or the admin can change this', v_old.created_by; end if;
    if exists (select 1 from public.marks where assessment_id = v_id and score > v_max) then
      raise exception 'Some saved marks are higher than the new maximum';
    end if;
    update public.assessments set name = v_name, type = left(coalesce(p_doc->>'type', ''), 40), max_mark = v_max,
      term = left(coalesce(p_doc->>'term', ''), 40), assess_date = left(coalesce(p_doc->>'date', ''), 20), updated_at = now()
    where id = v_id;
  else
    insert into public.assessments (id, subject_id, grade, name, type, max_mark, term, assess_date, created_by)
    values (v_id, v_sub, v_grade, v_name, left(coalesce(p_doc->>'type', ''), 40), v_max,
            left(coalesce(p_doc->>'term', ''), 40), left(coalesce(p_doc->>'date', ''), 20), case when v_actor = '*' then 'ADMIN' else v_actor end);
  end if;
  return v_id;
end $$;

create or replace function public.marks_delete_assessment(p_code text, p_pass text, p_id text) returns void
language plpgsql security definer set search_path = public as $$
declare v_actor text; v_old public.assessments%rowtype;
begin
  v_actor := public._marks_actor(p_code, p_pass);
  select * into v_old from public.assessments where id = p_id;
  if not found then return; end if;
  if v_actor <> '*' and v_old.created_by <> v_actor then raise exception 'Only % (who made it) or the admin can delete this', v_old.created_by; end if;
  delete from public.assessments where id = p_id;
  insert into public.activity_log (id, actor, role, action, summary, at_time, teacher_code)
  values (gen_random_uuid()::text, case when v_actor = '*' then 'Admin' else v_actor end,
          case when v_actor = '*' then 'admin' else 'teacher' end, 'marks.delete', left('Deleted assessment ' || v_old.name || ' (' || v_old.subject_id || ' G' || v_old.grade || ')', 300),
          now()::text, case when v_actor = '*' then '' else v_actor end);
end $$;

revoke all on function public._marks_actor(text, text), public._marks_can_edit(text, text, int, text) from public, anon, authenticated;
revoke all on function public.marks_fetch(text, text, int), public.marks_save(text, text, jsonb),
  public.marks_save_assessment(text, text, jsonb), public.marks_delete_assessment(text, text, text) from public;
grant execute on function public.marks_fetch(text, text, int), public.marks_save(text, text, jsonb),
  public.marks_save_assessment(text, text, jsonb), public.marks_delete_assessment(text, text, text) to anon, authenticated;

-- Marks setup row (types, weights, bands) - the app fills it in; this just gives sensible defaults.
insert into public.settings (id, data) values ('marks', '{
  "Types": [{"name":"Quiz","weight":20},{"name":"Test","weight":30},{"name":"Final","weight":50}],
  "Terms": ["Term 1","Term 2","Term 3"],
  "PassMark": 50,
  "Bands": [{"grade":"A*","min":90},{"grade":"A","min":80},{"grade":"B","min":70},{"grade":"C","min":60},{"grade":"D","min":50},{"grade":"E","min":40},{"grade":"U","min":0}]
}'::jsonb) on conflict (id) do nothing;

-- ===== Student records: signed-in staff only (v12) =====
-- Signed-in teachers and staff (code + passcode), or the admin, get the student list from this function.
create or replace function public.staff_students(p_code text, p_pass text) returns setof public.students
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._who(p_code, p_pass);   -- stops here when the passcode is wrong
  return query select * from public.students order by student_id;
end $$;
revoke all on function public.staff_students(text, text) from public;
grant execute on function public.staff_students(text, text) to anon, authenticated;

-- Visitors can no longer read the table. The admin still can (rule "students_admin").
drop policy if exists students_read on public.students;

-- ===== Sign in with Microsoft (v13) =====
-- Which school Microsoft account belongs to which teacher code. Only the admin can read or change this table.
create table if not exists public.staff_logins (
  teacher_code text primary key references public.staff (teacher_code) on delete cascade on update cascade,
  email text not null unique,
  linked_at timestamptz not null default now()
);
alter table public.staff_logins enable row level security;
revoke all on public.staff_logins from anon;
grant select, insert, update, delete on public.staff_logins to authenticated;
drop policy if exists staff_logins_admin on public.staff_logins;
create policy staff_logins_admin on public.staff_logins for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- The email of the person signed in now, only when they really signed in through Microsoft.
create or replace function public._ms_email() returns text
language sql stable security definer set search_path = public, auth as $$
  select lower(btrim(i.identity_data ->> 'email'))
  from auth.identities i join auth.users u on u.id = i.user_id
  where i.user_id = auth.uid() and i.provider = 'azure' and u.email_confirmed_at is not null
    and coalesce(i.identity_data ->> 'email', '') <> ''
    and coalesce(auth.jwt() -> 'amr', '[]'::jsonb) @> '[{"method":"oauth"}]'::jsonb
  order by i.last_sign_in_at desc nulls last
  limit 1;
$$;
revoke all on function public._ms_email() from public, anon, authenticated;

-- Same check as before (code + passcode), plus the word @microsoft in place of a passcode,
-- which only works together with a Microsoft sign-in that is linked to that code.
create or replace function public._verify_teacher(p_code text, p_pass text) returns text
language plpgsql stable security definer set search_path = public as $$
declare v_code text;
begin
  if coalesce(btrim(p_code), '') = '' or coalesce(btrim(p_pass), '') = '' then return null; end if;
  if btrim(p_pass) = '@microsoft' then
    select l.teacher_code into v_code from public.staff_logins l
    where l.teacher_code = btrim(p_code) and l.email = public._ms_email();
    return v_code;
  end if;
  select s.teacher_code into v_code
  from public.staff s join public.staff_private sp on sp.teacher_code = s.teacher_code
  where s.teacher_code = btrim(p_code)
    and btrim(sp.teacher_id) <> ''
    and lower(btrim(sp.teacher_id)) = lower(btrim(p_pass));
  return v_code;
end $$;
revoke all on function public._verify_teacher(text, text) from public, anon, authenticated;

-- Who is signed in with Microsoft: { email, code }. code is empty until the account is linked.
create or replace function public.staff_microsoft_me() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('email', coalesce(e.email, ''), 'code', coalesce(l.teacher_code, ''))
  from (select public._ms_email() as email) e left join public.staff_logins l on l.email = e.email;
$$;

-- First time only: the teacher proves who they are with their code and TeacherID, and the account is linked.
create or replace function public.staff_microsoft_link(p_code text, p_pass text) returns text
language plpgsql security definer set search_path = public as $$
declare v_email text; v_code text;
begin
  v_email := public._ms_email();
  if v_email is null then raise exception 'Sign in with Microsoft first'; end if;
  if btrim(coalesce(p_pass, '')) = '@microsoft' then raise exception 'Wrong teacher code or passcode'; end if;
  v_code := public._verify_teacher(p_code, p_pass);
  if v_code is null then raise exception 'Wrong teacher code or passcode'; end if;
  if exists (select 1 from public.staff_logins where teacher_code = v_code and email <> v_email) then
    raise exception 'That code is already linked to another Microsoft account. Ask the admin to remove the link first.';
  end if;
  if exists (select 1 from public.staff_logins where email = v_email and teacher_code <> v_code) then
    raise exception 'Your Microsoft account is already linked to another code. Ask the admin to remove the link first.';
  end if;
  insert into public.staff_logins (teacher_code, email) values (v_code, v_email) on conflict do nothing;
  if not exists (select 1 from public.staff_logins where teacher_code = v_code and email = v_email) then
    raise exception 'Could not link the account. Please try again.';
  end if;
  insert into public.activity_log (id, actor, role, action, summary, at_time, teacher_code)
  values (gen_random_uuid()::text, v_code, 'teacher', 'login', v_code || ' linked a Microsoft account (' || v_email || ')',
          to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), v_code);
  return v_code;
end $$;

revoke all on function public.staff_microsoft_me(), public.staff_microsoft_link(text, text) from public, anon;
grant execute on function public.staff_microsoft_me(), public.staff_microsoft_link(text, text) to authenticated;

-- ===== Student page (v14) =====
-- 1. Exams: the student IDs inside each exam are now for signed-in staff only.
create or replace function public.exam_list(p_code text, p_pass text) returns setof public.exam_timetable
language plpgsql stable security definer set search_path = public as $$
declare r public.exam_timetable; v_full boolean;
begin
  v_full := public.is_admin() or public._verify_teacher(p_code, p_pass) is not null;
  for r in select * from public.exam_timetable order by exam_id loop
    if not v_full then r.assigned_student_ids := '[]'::jsonb; end if;
    return next r;
  end loop;
end $$;
revoke all on function public.exam_list(text, text) from public;
grant execute on function public.exam_list(text, text) to anon, authenticated;
drop policy if exists exam_timetable_read on public.exam_timetable;   -- the admin rule stays

-- 2. Wrong student IDs are counted per internet address, to slow down guessing.
create table if not exists public.student_view_miss (
  addr text not null,
  at timestamptz not null default now()
);
create index if not exists student_view_miss_idx on public.student_view_miss (addr, at);
alter table public.student_view_miss enable row level security;
revoke all on public.student_view_miss from anon, authenticated;

-- 3. One student's own page. Read only, one record at a time, initials instead of the name.
create or replace function public.student_view(p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id text := upper(btrim(coalesce(p_id, '')));
  v_addr text; v_hidden jsonb; st public.students; v_subjects jsonb; v_lessons jsonb; v_exams jsonb;
begin
  select coalesce(data -> 'HiddenTabs', '[]'::jsonb) into v_hidden from public.settings where id = 'app';
  v_hidden := coalesce(v_hidden, '[]'::jsonb);
  if v_hidden ? 'studentpage' then return jsonb_build_object('error', 'off'); end if;

  begin
    v_addr := coalesce(current_setting('request.headers', true)::jsonb ->> 'cf-connecting-ip',
                       split_part(current_setting('request.headers', true)::jsonb ->> 'x-forwarded-for', ',', 1), '');
  exception when others then v_addr := ''; end;
  if (select count(*) from public.student_view_miss where addr = v_addr and at > now() - interval '15 minutes') >= 60 then
    return jsonb_build_object('error', 'wait');
  end if;

  if v_id <> '' and length(v_id) <= 40 then
    select * into st from public.students where upper(student_id) = v_id limit 1;
  end if;
  if st.student_id is null then
    delete from public.student_view_miss where at < now() - interval '1 day';
    insert into public.student_view_miss (addr) values (left(v_addr, 80));
    return jsonb_build_object('error', 'unknown');
  end if;

  -- What the student takes, with the teacher: a whole-class teacher wins over a subject block.
  with mine as (
    select s.subject_id, s.name, e.value as grp,
           exists (select 1 from public.teaching_assignments a where a.subject_id = s.subject_id and a.class = st.class
                   and st.class <> '' and a.group_code = '' and not a.removed) as by_class
    from jsonb_each_text(st.enrolled_subjects) e join public.subjects s on s.name = e.key
  )
  select coalesce(jsonb_agg(jsonb_build_object('name', m.name, 'teacher', coalesce(t.names, '')) order by m.name), '[]'::jsonb)
  into v_subjects
  from mine m left join lateral (
    select string_agg(distinct coalesce(nullif(sf.name, ''), a.teacher_code), ', ') as names
    from public.teaching_assignments a left join public.staff sf on sf.teacher_code = a.teacher_code
    where a.subject_id = m.subject_id and not a.removed
      and case when m.by_class then a.class = st.class and a.group_code = ''
               else a.group_code <> '' and (a.grade is null or a.grade = st.grade) and (a.group_code = m.grp or a.group_code = 'ALL') end
  ) t on true;

  -- Lessons from the teachers' timetables that belong to this student.
  select coalesce(jsonb_agg(distinct jsonb_build_object('d', t.day, 'p', t.period, 's', s.name, 't', coalesce(nullif(sf.name, ''), t.teacher_code), 'v', coalesce(nullif(vn.name, ''), e ->> 'Venue', ''))), '[]'::jsonb)
  into v_lessons
  from public.timetable t
  cross join lateral jsonb_array_elements(case when jsonb_typeof(t.entries) = 'array' then t.entries else '[]'::jsonb end) e
  join public.subjects s on s.subject_id = e ->> 'SubjectID'
  left join public.venues vn on vn.venue_id = e ->> 'Venue'
  left join public.staff sf on sf.teacher_code = t.teacher_code
  where case
    when coalesce(e ->> 'Group', '') = 'ALL' then e ->> 'Grade' = st.grade::text
    when coalesce(e ->> 'Group', '') <> '' then
      coalesce(e ->> 'Grade', st.grade::text) = st.grade::text and st.enrolled_subjects ->> s.name = e ->> 'Group'
      and not exists (select 1 from public.teaching_assignments a where a.subject_id = s.subject_id and a.class = st.class
                      and st.class <> '' and a.group_code = '' and not a.removed)
    else e ->> 'Class' = st.class and st.class <> '' and st.enrolled_subjects ? s.name
  end;

  -- Exams, unless the admin has switched the Exams tab off.
  if v_hidden ? 'exams' then v_exams := null;
  else
    select coalesce(jsonb_agg(jsonb_build_object('s', coalesce(s.name, x.subject_id), 'n', x.paper_name, 'd', x.exam_date, 'a', x.start_time, 'b', x.end_time,
      'v', case when x.extra ->> 'VenueMode' = 'class' then st.class else coalesce((
             select string_agg(coalesce(nullif(vn.name, ''), i.id), ' / ' order by i.n)
             from jsonb_array_elements_text(case when jsonb_typeof(x.extra -> 'VenueIDs') = 'array' and jsonb_array_length(x.extra -> 'VenueIDs') > 0
                                                 then x.extra -> 'VenueIDs' else jsonb_build_array(x.venue_id) end) with ordinality i(id, n)
             left join public.venues vn on vn.venue_id = i.id where i.id <> ''), '') end)
      order by x.exam_date, x.start_time), '[]'::jsonb)
    into v_exams
    from public.exam_timetable x left join public.subjects s on s.subject_id = x.subject_id
    where x.assigned_student_ids ? st.student_id;
  end if;

  return jsonb_build_object(
    'id', st.student_id, 'class', st.class, 'grade', st.grade,
    'initials', (select string_agg(left(w, 1), '. ' order by n) || '.' from regexp_split_to_table(btrim(st.name), '\s+') with ordinality q(w, n) where w <> '' and n <= 4),
    'homeroom', coalesce((select coalesce(nullif(sf.name, ''), c.homeroom_teacher_code) from public.classes c
                          left join public.staff sf on sf.teacher_code = c.homeroom_teacher_code where c.class_id = st.class), ''),
    'subjects', v_subjects, 'lessons', v_lessons, 'exams', v_exams);
end $$;
revoke all on function public.student_view(text) from public;
grant execute on function public.student_view(text) to anon, authenticated;

-- ===== Microsoft sign-in only (v16) =====
-- 1. A code with a TeacherID no longer opens anything. Only a linked Microsoft sign-in does.
--    Every teacher action (subjects, timetable, attendance, relief, marks...) goes through this check.
create or replace function public._verify_teacher(p_code text, p_pass text) returns text
language plpgsql stable security definer set search_path = public as $$
declare v_code text;
begin
  if coalesce(btrim(p_code), '') = '' or btrim(coalesce(p_pass, '')) <> '@microsoft' then return null; end if;
  select l.teacher_code into v_code from public.staff_logins l
  where l.teacher_code = btrim(p_code) and l.email = public._ms_email();
  return v_code;
end $$;
revoke all on function public._verify_teacher(text, text) from public, anon, authenticated;

-- 2. The TeacherID is used once only: to connect a Microsoft account that is on the staff email list.
create table if not exists public.staff_emails (
  email text primary key check (email = lower(btrim(email))),
  name text not null default ''
);
alter table public.staff_emails enable row level security;
revoke all on public.staff_emails from anon;
grant select, insert, update, delete on public.staff_emails to authenticated;
drop policy if exists staff_emails_admin on public.staff_emails;
create policy staff_emails_admin on public.staff_emails for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

create or replace function public.staff_microsoft_link(p_code text, p_pass text) returns text
language plpgsql security definer set search_path = public as $$
declare v_email text; v_code text;
begin
  v_email := public._ms_email();
  if v_email is null then raise exception 'Sign in with Microsoft first'; end if;
  if not exists (select 1 from public.staff_emails where email = v_email) then
    raise exception 'This Microsoft account is not on the staff list. Ask the admin to add it.';
  end if;
  select s.teacher_code into v_code
  from public.staff s join public.staff_private sp on sp.teacher_code = s.teacher_code
  where s.teacher_code = btrim(p_code) and btrim(sp.teacher_id) <> '' and lower(btrim(sp.teacher_id)) = lower(btrim(p_pass));
  if v_code is null then raise exception 'Wrong teacher code or TeacherID'; end if;
  if exists (select 1 from public.staff_logins where teacher_code = v_code and email <> v_email) then
    raise exception 'That code is already linked to another Microsoft account. Ask the admin to remove the link first.';
  end if;
  if exists (select 1 from public.staff_logins where email = v_email and teacher_code <> v_code) then
    raise exception 'Your Microsoft account is already linked to another code. Ask the admin to remove the link first.';
  end if;
  insert into public.staff_logins (teacher_code, email) values (v_code, v_email) on conflict do nothing;
  if not exists (select 1 from public.staff_logins where teacher_code = v_code and email = v_email) then
    raise exception 'Could not link the account. Please try again.';
  end if;
  insert into public.activity_log (id, actor, role, action, summary, at_time, teacher_code)
  values (gen_random_uuid()::text, v_code, 'teacher', 'login', v_code || ' linked a Microsoft account (' || v_email || ')',
          to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), v_code);
  return v_code;
end $$;
revoke all on function public.staff_microsoft_link(text, text) from public, anon;
grant execute on function public.staff_microsoft_link(text, text) to authenticated;

notify pgrst, 'reload schema';

-- ===== Semesters, people who leave, replacing a teacher, personal look (v17) =====
-- ===== Semesters =============================================================
-- The normal tables always hold the semester that is running now. When a new semester starts,
-- a copy of the old one is kept here, so it can still be opened (reading only).
-- The settings row "semesters" holds { Current: {id, name, from, to}, Past: [{id, name, from, to}] }.
create table if not exists public.semester_archive (
  semester text not null,
  tbl text not null,
  data jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  primary key (semester, tbl)
);
alter table public.semester_archive enable row level security;
revoke all on public.semester_archive from anon, authenticated;   -- only the functions below touch it

-- '' = the semester that is running now. Closing a semester writes its id here.
alter table public.assessments add column if not exists semester text not null default '';
create index if not exists assessments_semester_idx on public.assessments (semester);

-- First day of the running semester as text ('' = never closed one yet).
create or replace function public._semester_from() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select case when jsonb_array_length(coalesce(data -> 'Past', '[]'::jsonb)) > 0 then data -> 'Current' ->> 'from' end
                   from public.settings where id = 'semesters'), '');
$$;
revoke all on function public._semester_from() from public, anon, authenticated;

-- p = { Close: {id, name, from, to}, Open: {id, name, from, to},
--       Students: [{ id, class, grade, stream, enrolled, status, date }],   (only the students that change)
--       ClearSubjects, ClearTimetable, ClearExams: true | false }
create or replace function public.semester_start(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_old text := p -> 'Close' ->> 'id'; v_new text := p -> 'Open' ->> 'id'; v_set jsonb; t text; v_data jsonb; r jsonb; n int := 0; k int;
begin
  if not public.is_admin() then raise exception 'Only the admin can start a semester'; end if;
  perform pg_advisory_xact_lock(1717);
  if coalesce(v_old, '') = '' or coalesce(v_new, '') = '' or v_old = v_new then raise exception 'Give the new semester another name'; end if;
  if (p -> 'Open' ->> 'from') is null or (p -> 'Open' ->> 'from') !~ '^\d{4}-\d\d-\d\d$' then raise exception 'Choose the first day'; end if;
  if exists (select 1 from public.semester_archive where semester in (v_old, v_new)) then raise exception 'That semester is already closed'; end if;
  select data into v_set from public.settings where id = 'semesters';
  if v_set -> 'Current' ->> 'id' is not null and v_set -> 'Current' ->> 'id' <> v_old then
    raise exception 'Another semester was started meanwhile. Refresh the page first.';
  end if;
  if exists (select 1 from public.attendance where att_date >= (p -> 'Open' ->> 'from')::date) then
    raise exception 'Attendance is already marked on or after that first day. Choose a later day.';
  end if;

  -- 1. keep a copy
  foreach t in array array['staff','classes','subjects','students','teaching_assignments','venues','exam_timetable','timetable','settings'] loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from public.%I x', t) into v_data;
    insert into public.semester_archive (semester, tbl, data) values (v_old, t, v_data);
  end loop;
  update public.assessments set semester = v_old where semester = '';

  -- 2. move, graduate or leave
  for r in select * from jsonb_array_elements(coalesce(p -> 'Students', '[]'::jsonb)) loop
    update public.students s set
      class = coalesce(r ->> 'class', s.class),
      grade = coalesce((r ->> 'grade')::int, s.grade),
      stream = coalesce(r ->> 'stream', s.stream),
      enrolled_subjects = case when jsonb_typeof(r -> 'enrolled') = 'object' then r -> 'enrolled' else s.enrolled_subjects end,
      extra = case when coalesce(r ->> 'status', '') in ('left', 'graduated')
                   then s.extra || jsonb_build_object('Status', r ->> 'status', 'StatusDate', coalesce(r ->> 'date', p -> 'Close' ->> 'to', ''))
                   else s.extra end
    where s.student_id = r ->> 'id';
    get diagnostics k = row_count; n := n + k;
  end loop;

  -- 3. clear what starts fresh
  if (p ->> 'ClearTimetable')::boolean is true or (p ->> 'ClearSubjects')::boolean is true then delete from public.timetable where id is not null; end if;
  if (p ->> 'ClearSubjects')::boolean is true then
    delete from public.teaching_assignments where id is not null;
    update public.subjects set groups = '{}'::jsonb where groups <> '{}'::jsonb;
  end if;
  if (p ->> 'ClearExams')::boolean is true then delete from public.exam_timetable where exam_id is not null; end if;

  insert into public.settings (id, data) values ('semesters', jsonb_build_object('Current', p -> 'Open',
      'Past', jsonb_build_array(p -> 'Close') || coalesce(v_set -> 'Past', '[]'::jsonb)))
  on conflict (id) do update set data = excluded.data, updated_at = now();
  insert into public.activity_log (id, actor, role, action, summary, at_time)
  values (gen_random_uuid()::text, 'Admin', 'admin', 'semester.start', left('Closed ' || (p -> 'Close' ->> 'name') || ', started ' || (p -> 'Open' ->> 'name') || ' (' || n || ' students changed)', 300),
          to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  return jsonb_build_object('students', n);
end $$;

-- Goes back to the semester before, only while nobody has marked attendance or made an assessment in the new one.
create or replace function public.semester_undo() returns text
language plpgsql security definer set search_path = public as $$
declare v_set jsonb; v_prev jsonb; v_id text; v_from text; t text; k text; v_data jsonb; v_cols text;
begin
  if not public.is_admin() then raise exception 'Only the admin can do this'; end if;
  perform pg_advisory_xact_lock(1717);
  select data into v_set from public.settings where id = 'semesters';
  v_prev := v_set -> 'Past' -> 0;
  if v_prev is null then raise exception 'There is no earlier semester'; end if;
  v_id := v_prev ->> 'id'; v_from := v_set -> 'Current' ->> 'from';
  if exists (select 1 from public.attendance where att_date >= v_from::date) or exists (select 1 from public.assessments where semester = '') then
    raise exception 'The new semester is already in use (attendance or marks), so it cannot be undone.';
  end if;
  if not exists (select 1 from public.semester_archive where semester = v_id) then raise exception 'The copy of that semester is missing'; end if;

  foreach t in array array['classes','subjects','students','teaching_assignments','exam_timetable','timetable'] loop
    select data into v_data from public.semester_archive where semester = v_id and tbl = t;
    if t in ('teaching_assignments', 'exam_timetable', 'timetable') then
      execute format('delete from public.%I where updated_at is not null', t);
      execute format('insert into public.%I select * from jsonb_populate_recordset(null::public.%I, $1)', t, t) using v_data;
    else   -- people and classes added since then stay
      k := case t when 'classes' then 'class_id' when 'subjects' then 'subject_id' else 'student_id' end;
      select string_agg(format('%I = excluded.%I', column_name, column_name), ', ') into v_cols
      from information_schema.columns where table_schema = 'public' and table_name = t and column_name <> k;
      execute format('insert into public.%I select * from jsonb_populate_recordset(null::public.%I, $1) on conflict (%I) do update set %s', t, t, k, v_cols) using v_data;
    end if;
  end loop;
  update public.assessments set semester = '' where semester = v_id;
  delete from public.semester_archive where semester = v_id;
  update public.settings set data = jsonb_build_object('Current', v_prev, 'Past', (v_set -> 'Past') - 0), updated_at = now() where id = 'semesters';
  insert into public.activity_log (id, actor, role, action, summary, at_time)
  values (gen_random_uuid()::text, 'Admin', 'admin', 'semester.undo', left('Went back to ' || (v_prev ->> 'name'), 300), to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  return v_prev ->> 'name';
end $$;

-- A past semester for signed-in staff: { staff: [...], students: [...], ... , assessments: [...] }
create or replace function public.semester_read(p_code text, p_pass text, p_id text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  perform public._who(p_code, p_pass);
  select jsonb_object_agg(tbl, case when tbl = 'settings'
           then (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(data) x where x ->> 'id' in ('curriculum', 'marks')) else data end)
  into v from public.semester_archive where semester = p_id;
  if v is null then raise exception 'That semester was not found'; end if;
  return v || jsonb_build_object('assessments', coalesce((select jsonb_agg(to_jsonb(a)) from public.assessments a where a.semester = p_id), '[]'::jsonb));
end $$;

create or replace function public.semester_marks(p_code text, p_pass text, p_id text, p_grade int) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._who(p_code, p_pass);
  if coalesce(p_id, '') = '' then raise exception 'Choose a semester'; end if;
  return coalesce((select jsonb_agg(jsonb_build_array(m.assessment_id, m.student_id, m.score, m.absent))
    from public.marks m join public.assessments a on a.id = m.assessment_id where a.semester = p_id and a.grade = p_grade), '[]'::jsonb);
end $$;

-- ===== Replace a teacher =====================================================
-- Moves the chosen subjects of one teacher to others, with everything that hangs on them in this semester:
-- timetable lessons, attendance already taken, relief records, and the assessments the teacher made.
-- p = { From: "AAA", Date: "2027-01-04", Moves: [{ id: "<assignment id>", to: "BBB" }],
--       Homeroom: "BBB" | "", Invigilate: "BBB" | "", Leave: true | false,
--       Settings: { access: {...}, cocu: {...}, tcolors: {...} } }        (rows the app already changed)
create or replace function public.teacher_replace(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_from text := p ->> 'From'; v_date text := coalesce(nullif(p ->> 'Date', ''), (now() at time zone 'Asia/Kuala_Lumpur')::date::text);
  v_start date; m jsonb; a public.teaching_assignments; v_to text; v_id text; v_slot record; e jsonb; v_target text; v_sid text;
  v_keep jsonb; n_sub int := 0; n_les int := 0; n_clash int := 0; n_att int := 0; k int; key text; v_map jsonb := '{}'::jsonb;
begin
  if not public.is_admin() then raise exception 'Only the admin can replace a teacher'; end if;
  perform pg_advisory_xact_lock(1717);
  if not exists (select 1 from public.staff where teacher_code = v_from) then raise exception 'Unknown teacher'; end if;
  v_start := coalesce(nullif(public._semester_from(), ''), '1900-01-01')::date;

  for m in select * from jsonb_array_elements(coalesce(p -> 'Moves', '[]'::jsonb)) loop
    v_to := m ->> 'to';
    select * into a from public.teaching_assignments where id = m ->> 'id' and teacher_code = v_from;
    if not found then raise exception 'A subject changed meanwhile. Refresh the page and try again.'; end if;
    if v_to = v_from or not exists (select 1 from public.staff where teacher_code = v_to) then raise exception 'Choose the new teacher'; end if;
    -- same rule as assignmentDocId in importer.js
    v_id := regexp_replace(v_to || '_' || a.subject_id || '_' || coalesce(nullif(a.grade, 0)::text, 'x') || '_' || coalesce(nullif(a.class, ''), 'g') || '_' || coalesce(nullif(a.group_code, ''), 'c'), '[^A-Za-z0-9_\-'']', '-', 'g');
    if v_id = a.id then
      update public.teaching_assignments set teacher_code = v_to where id = a.id;
    elsif exists (select 1 from public.teaching_assignments where id = v_id) then
      update public.teaching_assignments set removed = false, teacher_code = v_to, venue = case when removed or venue = '' then a.venue else venue end where id = v_id;
      delete from public.teaching_assignments where id = a.id;
    else
      update public.teaching_assignments set id = v_id, teacher_code = v_to where id = a.id;
    end if;
    v_map := v_map || jsonb_build_object(a.id, jsonb_build_object('id', v_id, 'to', v_to, 's', a.subject_id, 'g', a.grade, 'c', a.class, 'b', a.group_code));
    n_sub := n_sub + 1;

    -- a day where both teachers marked the same student keeps the new teacher's mark
    delete from public.attendance o where o.session = a.id and v_id <> a.id and o.att_date >= v_start and exists (
      select 1 from public.attendance x where x.att_date = o.att_date and x.period = o.period and x.session = v_id and x.student_id = o.student_id);
    update public.attendance set session = v_id, owner_code = v_to where session = a.id and att_date >= v_start;
    get diagnostics k = row_count; n_att := n_att + k;
    update public.relief r set entries = (
        select jsonb_agg(case when x.e ->> 'AssignmentId' = a.id then x.e || jsonb_build_object('AssignmentId', v_id) else x.e end order by x.n)
        from jsonb_array_elements(r.entries) with ordinality x(e, n))
    where r.rel_date >= v_start::text and r.entries @> jsonb_build_array(jsonb_build_object('AssignmentId', a.id));
    update public.assessments set created_by = v_to where created_by = v_from and semester = '' and subject_id = a.subject_id and grade = a.grade;
    if a.group_code <> '' then
      update public.subjects set groups = jsonb_set(groups, array[a.group_code], to_jsonb(v_to)) where subject_id = a.subject_id and groups ->> a.group_code = v_from;
    end if;
  end loop;

  -- timetable: every lesson of a moved subject goes to the same day and period of its new teacher
  for v_slot in select * from public.timetable where teacher_code = v_from and jsonb_typeof(entries) = 'array' and jsonb_array_length(entries) > 0 loop
    v_keep := '[]'::jsonb;
    for e in select * from jsonb_array_elements(v_slot.entries) loop
      key := null;
      if v_map ? coalesce(e ->> 'AssignmentId', '') then key := e ->> 'AssignmentId';
      elsif coalesce(e ->> 'AssignmentId', '') = '' or not exists (select 1 from public.teaching_assignments where id = e ->> 'AssignmentId') then
        select x.key into key from jsonb_each(v_map) x
        where x.value ->> 's' = e ->> 'SubjectID' and coalesce(x.value ->> 'g', '') = coalesce(e ->> 'Grade', '')
          and x.value ->> 'c' = coalesce(e ->> 'Class', '') and x.value ->> 'b' = coalesce(e ->> 'Group', '') limit 1;
      end if;
      if key is null then v_keep := v_keep || jsonb_build_array(e); continue; end if;
      v_target := v_map -> key ->> 'to';
      e := e || jsonb_build_object('AssignmentId', v_map -> key ->> 'id');
      select id into v_sid from public.timetable where teacher_code = v_target and day = v_slot.day and period = v_slot.period limit 1;
      if v_sid is null then
        insert into public.timetable (id, teacher_code, day, period, entries)
        values (replace(v_target || '__' || v_slot.day || v_slot.period, '/', '_'), v_target, v_slot.day, v_slot.period, jsonb_build_array(e));
      else
        if (select jsonb_array_length(entries) from public.timetable where id = v_sid) > 0 then n_clash := n_clash + 1; end if;
        update public.timetable set entries = entries || jsonb_build_array(e) where id = v_sid;
      end if;
      n_les := n_les + 1;
    end loop;
    if jsonb_array_length(v_keep) = 0 then delete from public.timetable where id = v_slot.id;
    else update public.timetable set entries = v_keep where id = v_slot.id; end if;
  end loop;

  if coalesce(p ->> 'Homeroom', '') <> '' then
    if not exists (select 1 from public.staff where teacher_code = p ->> 'Homeroom') then raise exception 'Choose the new teacher'; end if;
    update public.classes set homeroom_teacher_code = p ->> 'Homeroom' where homeroom_teacher_code = v_from;
  end if;
  if coalesce(p ->> 'Invigilate', '') <> '' then
    update public.exam_timetable x set invigilator_teacher_codes = (
        select coalesce(jsonb_agg(distinct case when c = v_from then p ->> 'Invigilate' else c end), '[]'::jsonb) from jsonb_array_elements_text(x.invigilator_teacher_codes) c)
    where x.exam_date >= v_date and x.invigilator_teacher_codes ? v_from;
  end if;
  for key, e in select * from jsonb_each(coalesce(p -> 'Settings', '{}'::jsonb)) loop
    if key not in ('access', 'cocu', 'tcolors') or jsonb_typeof(e) <> 'object' then raise exception 'Bad settings'; end if;
    insert into public.settings (id, data) values (key, e) on conflict (id) do update set data = excluded.data, updated_at = now();
  end loop;
  if (p ->> 'Leave')::boolean is true then
    update public.staff set extra = extra || jsonb_build_object('Status', 'left', 'StatusDate', v_date) where teacher_code = v_from;
  end if;
  insert into public.activity_log (id, actor, role, action, summary, at_time, teacher_code)
  values (gen_random_uuid()::text, 'Admin', 'admin', 'teacher.replace', left('Moved ' || n_sub || ' subject(s) and ' || n_les || ' lesson(s) from ' || v_from
          || coalesce(' to ' || (select string_agg(distinct x.value ->> 'to', ', ') from jsonb_each(v_map) x), '') || case when (p ->> 'Leave')::boolean is true then '. ' || v_from || ' has left.' else '' end, 300),
          to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), v_from);
  return jsonb_build_object('subjects', n_sub, 'lessons', n_les, 'clashes', n_clash, 'attendance', n_att);
end $$;

-- ===== Personal look: colour, light or dark, font. Each person reads and changes only their own ======
create table if not exists public.user_prefs (
  owner text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.user_prefs enable row level security;
revoke all on public.user_prefs from anon, authenticated;

create or replace function public.prefs_get(p_code text, p_pass text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_who text := public._who(p_code, p_pass);
begin
  return (select data from public.user_prefs where owner = v_who);
end $$;

create or replace function public.prefs_save(p_code text, p_pass text, p_data jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_who text := public._who(p_code, p_pass);
begin
  if jsonb_typeof(p_data) <> 'object' or length(p_data::text) > 2000 then raise exception 'Bad settings'; end if;
  insert into public.user_prefs (owner, data) values (v_who, p_data)
  on conflict (owner) do update set data = excluded.data, updated_at = now();
end $$;

-- ===== Who may use the new functions =========================================
revoke all on function public.semester_start(jsonb), public.semester_undo(), public.teacher_replace(jsonb),
  public.semester_read(text, text, text), public.semester_marks(text, text, text, int), public.prefs_get(text, text), public.prefs_save(text, text, jsonb) from public, anon;
grant execute on function public.semester_start(jsonb), public.semester_undo(), public.teacher_replace(jsonb),
  public.semester_read(text, text, text), public.semester_marks(text, text, text, int), public.prefs_get(text, text), public.prefs_save(text, text, jsonb) to authenticated;

-- ===== Functions from before, now aware of semesters and of people who have left ======
-- Same as v16, and a teacher who has left cannot sign in any more.
create or replace function public._verify_teacher(p_code text, p_pass text) returns text
language plpgsql stable security definer set search_path = public as $$
declare v_code text;
begin
  if coalesce(btrim(p_code), '') = '' or btrim(coalesce(p_pass, '')) <> '@microsoft' then return null; end if;
  select l.teacher_code into v_code from public.staff_logins l
  where l.teacher_code = btrim(p_code) and l.email = public._ms_email()
    and not exists (select 1 from public.staff s where s.teacher_code = l.teacher_code and s.extra ->> 'Status' = 'left');
  return v_code;
end $$;

-- Who is signed in with Microsoft: { email, code, left }. A person who has left gets no code.
create or replace function public.staff_microsoft_me() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('email', coalesce(e.email, ''), 'left', coalesce(s.extra ->> 'Status', '') = 'left',
    'code', case when s.extra ->> 'Status' = 'left' then '' else coalesce(l.teacher_code, '') end)
  from (select public._ms_email() as email) e left join public.staff_logins l on l.email = e.email
    left join public.staff s on s.teacher_code = l.teacher_code;
$$;

-- Same as v12, without the students who left before this semester.
create or replace function public.staff_students(p_code text, p_pass text) returns setof public.students
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._who(p_code, p_pass);   -- stops here when the passcode is wrong
  return query select * from public.students s
    where coalesce(s.extra ->> 'Status', '') = '' or coalesce(s.extra ->> 'StatusDate', '') >= public._semester_from()
    order by student_id;
end $$;

-- Same as before, but not for a student who has left.
create or replace function public.teacher_enrol(p_code text, p_pass text, p_ops jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_code text; o jsonb; v_stu public.students; v_sid text; v_sub text; v_grp text; v_cur text; v_rep text; v_home boolean; n int := 0;
begin
  v_code := public._verify_teacher(p_code, p_pass);
  if v_code is null then raise exception 'Wrong teacher code or passcode'; end if;
  perform public._lock_check('Subjects', v_code);
  if jsonb_typeof(p_ops) <> 'array' or jsonb_array_length(p_ops) > 400 then raise exception 'Too many students at once'; end if;
  for o in select * from jsonb_array_elements(p_ops) loop
    v_sub := o->>'sub';
    v_grp := case when jsonb_typeof(o->'group') = 'string' then btrim(o->>'group') else null end;
    v_rep := case when jsonb_typeof(o->'replace') = 'string' then btrim(o->>'replace') else null end;
    select * into v_stu from public.students where student_id = o->>'id';
    if not found then raise exception 'Student % not found', o->>'id'; end if;
    if coalesce(v_stu.extra ->> 'Status', '') <> '' then raise exception '% has left the school', v_stu.name; end if;
    select subject_id into v_sid from public.subjects where name = v_sub;
    if v_sid is null then raise exception 'Unknown subject %', v_sub; end if;

    v_home := exists (select 1 from public.classes cl where cl.class_id = v_stu.class and cl.homeroom_teacher_code = v_code);

    if not v_home and not exists (
      select 1 from public.teaching_assignments ta
      where ta.teacher_code = v_code and ta.subject_id = v_sid and ta.grade = v_stu.grade and not ta.removed
        and (ta.class = v_stu.class or (ta.class = '' and ta.group_code <> ''))
    ) then raise exception 'You do not teach % to % (Grade %)', v_sub, v_stu.class, v_stu.grade; end if;

    if v_grp is not null then
      if v_stu.intensive_english and v_stu.grade between 7 and 9 and v_sub in
         ('History','Arabic Foreign Language','Islamic History','English First Language','English Second Language') then
        raise exception '% is locked for % (Intensive English)', v_sub, v_stu.name;
      end if;
      if not v_home and exists (select 1 from public.teaching_assignments ta
                 where ta.subject_id = v_sid and ta.grade = v_stu.grade and ta.class = v_stu.class
                   and ta.teacher_code <> v_code and not ta.removed) then
        raise exception 'Class % has another teacher for %', v_stu.class, v_sub;
      end if;
    end if;

    v_cur := v_stu.enrolled_subjects ->> v_sub;
    if not v_home and v_cur is not null and v_cur <> '' and (v_grp is null or v_cur <> v_grp) then
      if not exists (select 1 from public.teaching_assignments ta
                     where ta.teacher_code = v_code and ta.subject_id = v_sid and ta.grade = v_stu.grade and not ta.removed
                       and (ta.class = v_stu.class or ta.group_code = v_cur)) then
        raise exception '% is in another teacher''s group for %', v_stu.name, v_sub;
      end if;
    end if;

    -- switching track: the student leaves another choice of the same track (for example Iqra' -> Quran)
    if v_rep is not null and v_rep <> '' then
      if v_grp is null or not exists (
        select 1 from jsonb_array_elements('[["Quran","Iqra''","Tahfiz"],["Arabic Foreign Language","Malay Non Native","Malay Native","French"],["English First Language","English Second Language"],["Business Studies","Add Math","Art","Geography"],["History","Accounting"]]'::jsonb) s
        where jsonb_exists(s, v_sub) and jsonb_exists(s, v_rep)
      ) then raise exception '% and % are not choices of the same track', v_sub, v_rep; end if;
    end if;

    update public.students
    set enrolled_subjects = (case when v_grp is null then enrolled_subjects - v_sub
                                  else jsonb_set(enrolled_subjects, array[v_sub], to_jsonb(v_grp), true) end) - coalesce(v_rep, '')
    where student_id = v_stu.student_id;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.cocu_save(p_code text, p_pass text, p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_who text; r jsonb; n int := 0;
begin
  v_who := public._who(p_code, p_pass);
  perform public._lock_check('Cocu', v_who);
  if v_who <> 'ADMIN' and not public._coord_can(v_who, 'Cocu', null) then raise exception 'You do not have access to sports and COCU'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 600 then raise exception 'Too many rows at once'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    update public.students s set
      sport_house = left(coalesce(r ->> 'house', s.sport_house), 60),
      club = left(coalesce(r ->> 'club', s.club), 80),
      props = coalesce(s.props, '{}'::jsonb)
        || jsonb_build_object('Sports / games', left(coalesce(r ->> 'sports', coalesce(s.props ->> 'Sports / games', '')), 80),
                              'Uniform body', left(coalesce(r ->> 'uniform', coalesce(s.props ->> 'Uniform body', '')), 80),
                              'Elite club', left(coalesce(r ->> 'elite', coalesce(s.props ->> 'Elite club', '')), 80)),
      updated_at = now()
    where s.student_id = r ->> 'id' and coalesce(s.extra ->> 'Status', '') = '';
    n := n + 1;
  end loop;
  return n;
end $$;

-- Same as v7, and the teachers of a past semester can still read their own attendance.
create or replace function public._att_allowed(p_who text, p_session text, p_date date, p_period int) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare o text; h text;
begin
  if p_who = 'ADMIN' then return true; end if;
  if p_session like 'HR:%' then
    select homeroom_teacher_code into h from public.classes where class_id = substr(p_session, 4);
    if coalesce(h, '') <> '' and (h = p_who or public._coord_can(p_who, 'Attendance', h)) then return true; end if;
    -- reading only: the homeroom teacher of a past semester
    return p_date is null and exists (
      select 1 from public.semester_archive x, jsonb_array_elements(x.data) r
      where x.tbl = 'classes' and r ->> 'class_id' = substr(p_session, 4) and coalesce(r ->> 'homeroom_teacher_code', '') <> ''
        and (r ->> 'homeroom_teacher_code' = p_who or public._coord_can(p_who, 'Attendance', r ->> 'homeroom_teacher_code')));
  end if;
  select teacher_code into o from public.teaching_assignments where id = p_session;
  if o is not null and (o = p_who or public._coord_can(p_who, 'Attendance', o)) then return true; end if;
  if p_date is null then   -- reading only: the teacher of a past semester
    return exists (
      select 1 from public.semester_archive x, jsonb_array_elements(x.data) r
      where x.tbl = 'teaching_assignments' and r ->> 'id' = p_session
        and (r ->> 'teacher_code' = p_who or public._coord_can(p_who, 'Attendance', r ->> 'teacher_code')));
  end if;
  if o is null then return false; end if;
  return exists (
    select 1 from public.relief r
    where r.rel_date = p_date::text and r.period = p_period and r.relief_code = p_who
      and r.entries @> jsonb_build_array(jsonb_build_object('AssignmentId', p_session))
  );
end $$;

-- Same as v10, but a closed semester cannot be changed.
create or replace function public.att_save(p_code text, p_pass text, p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_who text; r jsonb; v_d date; v_p int; v_s text; v_i text; v_st text; v_owner text; n int := 0; ok jsonb := '{}'::jsonb; k text;
begin
  v_who := public._who(p_code, p_pass);
  perform public._lock_check('Attendance', v_who);
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 600 then raise exception 'Too many rows at once'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    v_d := (r ->> 'd')::date; v_p := (r ->> 'p')::int; v_s := r ->> 's'; v_i := r ->> 'i'; v_st := coalesce(r ->> 'st', '');
    if v_p not between 0 and 9 then raise exception 'Bad period'; end if;
    if v_d > (now() at time zone 'Asia/Kuala_Lumpur')::date + 1 then raise exception 'You cannot mark a future day'; end if;
    if v_d::text < public._semester_from() then raise exception 'That semester is closed'; end if;
    if (v_s like 'HR:%') <> (v_p = 0) then raise exception 'Homeroom is period 0'; end if;
    k := v_d::text || '|' || v_p || '|' || v_s;
    if not jsonb_exists(ok, k) then
      if not public._att_allowed(v_who, v_s, v_d, v_p) then raise exception 'You cannot mark this lesson (%)', v_s; end if;
      ok := ok || jsonb_build_object(k, true);
    end if;
    if v_st = '' then
      delete from public.attendance where att_date = v_d and period = v_p and session = v_s and student_id = v_i;
    else
      if v_st not in ('P', 'A', 'L', 'E') then raise exception 'Bad status'; end if;
      if v_s like 'HR:%' then
        select coalesce(homeroom_teacher_code, '') into v_owner from public.classes where class_id = substr(v_s, 4);
      else
        select teacher_code into v_owner from public.teaching_assignments where id = v_s;
      end if;
      insert into public.attendance (att_date, period, session, student_id, status, owner_code, marked_by, marked_at)
      values (v_d, v_p, v_s, v_i, v_st, coalesce(v_owner, ''), case when v_who = 'ADMIN' then 'Admin' else v_who end, now())
      on conflict (att_date, period, session, student_id)
      do update set status = excluded.status, marked_by = excluded.marked_by, marked_at = now();
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.marks_fetch(p_code text, p_pass text, p_grade int) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_actor text; v jsonb;
begin
  v_actor := public._marks_actor(p_code, p_pass);
  select coalesce(jsonb_agg(jsonb_build_array(m.assessment_id, m.student_id, m.score, m.absent)), '[]'::jsonb) into v
  from public.marks m join public.assessments a on a.id = m.assessment_id
  where a.grade = p_grade and a.semester = '';
  return v;
end $$;

create or replace function public.marks_save(p_code text, p_pass text, p_items jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_actor text; it jsonb; ass public.assessments%rowtype; v_score numeric; v_abs boolean; n int := 0; v_sum text;
begin
  v_actor := public._marks_actor(p_code, p_pass);
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 400 then raise exception 'Too many marks in one save'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into ass from public.assessments where id = it->>'a';
    if not found then raise exception 'Unknown assessment'; end if;
    if ass.semester <> '' then raise exception 'That semester is closed'; end if;
    if not public._marks_can_edit(v_actor, ass.subject_id, ass.grade, it->>'s') then
      raise exception 'You can only enter marks for your own classes (student %)', it->>'s';
    end if;
    v_score := case when jsonb_typeof(it->'v') = 'number' then (it->>'v')::numeric else null end;
    v_abs := coalesce((it->>'ab')::boolean, false);
    if v_score is not null and (v_score < 0 or v_score > ass.max_mark) then
      raise exception 'Mark % is outside 0 to % for %', v_score, ass.max_mark, ass.name;
    end if;
    if v_score is null and not v_abs then
      delete from public.marks where assessment_id = ass.id and student_id = it->>'s';
    else
      insert into public.marks (assessment_id, student_id, score, absent, entered_by)
      values (ass.id, it->>'s', case when v_abs then null else v_score end, v_abs, case when v_actor = '*' then 'ADMIN' else v_actor end)
      on conflict (assessment_id, student_id) do update
        set score = excluded.score, absent = excluded.absent, entered_by = excluded.entered_by, updated_at = now();
    end if;
    n := n + 1;
  end loop;
  if n > 0 then
    v_sum := 'Saved ' || n || ' mark(s)';
    insert into public.activity_log (id, actor, role, action, summary, at_time, teacher_code)
    values (gen_random_uuid()::text, case when v_actor = '*' then 'Admin' else v_actor end,
            case when v_actor = '*' then 'admin' else 'teacher' end, 'marks.save', v_sum, now()::text,
            case when v_actor = '*' then '' else v_actor end);
  end if;
  return n;
end $$;

create or replace function public.marks_save_assessment(p_code text, p_pass text, p_doc jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare v_actor text; v_id text; v_grade int; v_sub text; v_max numeric; v_old public.assessments%rowtype; v_name text;
begin
  v_actor := public._marks_actor(p_code, p_pass);
  v_id := left(coalesce(p_doc->>'id', ''), 80);
  v_sub := p_doc->>'subject_id';
  v_grade := nullif(p_doc->>'grade', '')::int;
  v_name := left(btrim(coalesce(p_doc->>'name', '')), 80);
  v_max := coalesce(nullif(p_doc->>'max_mark', '')::numeric, 0);
  if v_id = '' or v_name = '' or v_max <= 0 or v_grade is null then raise exception 'Name, maximum mark and grade are needed'; end if;
  if not exists (select 1 from public.subjects where subject_id = v_sub) then raise exception 'Unknown subject'; end if;
  if v_actor <> '*' and not exists (
      select 1 from public.teaching_assignments ta
      where ta.teacher_code = v_actor and ta.subject_id = v_sub and ta.grade = v_grade and not ta.removed) then
    raise exception 'You do not teach this subject in this grade';
  end if;
  select * into v_old from public.assessments where id = v_id;
  if found then
    if v_old.semester <> '' then raise exception 'That semester is closed'; end if;
    if v_old.subject_id <> v_sub or v_old.grade <> v_grade then raise exception 'Subject and grade cannot be changed'; end if;
    if v_actor <> '*' and v_old.created_by <> v_actor then raise exception 'Only % (who made it) or the admin can change this', v_old.created_by; end if;
    if exists (select 1 from public.marks where assessment_id = v_id and score > v_max) then
      raise exception 'Some saved marks are higher than the new maximum';
    end if;
    update public.assessments set name = v_name, type = left(coalesce(p_doc->>'type', ''), 40), max_mark = v_max,
      term = left(coalesce(p_doc->>'term', ''), 40), assess_date = left(coalesce(p_doc->>'date', ''), 20), updated_at = now()
    where id = v_id;
  else
    insert into public.assessments (id, subject_id, grade, name, type, max_mark, term, assess_date, created_by)
    values (v_id, v_sub, v_grade, v_name, left(coalesce(p_doc->>'type', ''), 40), v_max,
            left(coalesce(p_doc->>'term', ''), 40), left(coalesce(p_doc->>'date', ''), 20), case when v_actor = '*' then 'ADMIN' else v_actor end);
  end if;
  return v_id;
end $$;

create or replace function public.marks_delete_assessment(p_code text, p_pass text, p_id text) returns void
language plpgsql security definer set search_path = public as $$
declare v_actor text; v_old public.assessments%rowtype;
begin
  v_actor := public._marks_actor(p_code, p_pass);
  select * into v_old from public.assessments where id = p_id;
  if not found then return; end if;
  if v_old.semester <> '' then raise exception 'That semester is closed'; end if;
  if v_actor <> '*' and v_old.created_by <> v_actor then raise exception 'Only % (who made it) or the admin can delete this', v_old.created_by; end if;
  delete from public.assessments where id = p_id;
  insert into public.activity_log (id, actor, role, action, summary, at_time, teacher_code)
  values (gen_random_uuid()::text, case when v_actor = '*' then 'Admin' else v_actor end,
          case when v_actor = '*' then 'admin' else 'teacher' end, 'marks.delete', left('Deleted assessment ' || v_old.name || ' (' || v_old.subject_id || ' G' || v_old.grade || ')', 300),
          now()::text, case when v_actor = '*' then '' else v_actor end);
end $$;

-- Same as v14, but not for a student who has left.
create or replace function public.student_view(p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id text := upper(btrim(coalesce(p_id, '')));
  v_addr text; v_hidden jsonb; st public.students; v_subjects jsonb; v_lessons jsonb; v_exams jsonb;
begin
  select coalesce(data -> 'HiddenTabs', '[]'::jsonb) into v_hidden from public.settings where id = 'app';
  v_hidden := coalesce(v_hidden, '[]'::jsonb);
  if v_hidden ? 'studentpage' then return jsonb_build_object('error', 'off'); end if;

  begin
    v_addr := coalesce(current_setting('request.headers', true)::jsonb ->> 'cf-connecting-ip',
                       split_part(current_setting('request.headers', true)::jsonb ->> 'x-forwarded-for', ',', 1), '');
  exception when others then v_addr := ''; end;
  if (select count(*) from public.student_view_miss where addr = v_addr and at > now() - interval '15 minutes') >= 60 then
    return jsonb_build_object('error', 'wait');
  end if;

  if v_id <> '' and length(v_id) <= 40 then
    select * into st from public.students where upper(student_id) = v_id and coalesce(extra ->> 'Status', '') = '' limit 1;
  end if;
  if st.student_id is null then
    delete from public.student_view_miss where at < now() - interval '1 day';
    insert into public.student_view_miss (addr) values (left(v_addr, 80));
    return jsonb_build_object('error', 'unknown');
  end if;

  -- What the student takes, with the teacher: a whole-class teacher wins over a subject block.
  with mine as (
    select s.subject_id, s.name, e.value as grp,
           exists (select 1 from public.teaching_assignments a where a.subject_id = s.subject_id and a.class = st.class
                   and st.class <> '' and a.group_code = '' and not a.removed) as by_class
    from jsonb_each_text(st.enrolled_subjects) e join public.subjects s on s.name = e.key
  )
  select coalesce(jsonb_agg(jsonb_build_object('name', m.name, 'teacher', coalesce(t.names, '')) order by m.name), '[]'::jsonb)
  into v_subjects
  from mine m left join lateral (
    select string_agg(distinct coalesce(nullif(sf.name, ''), a.teacher_code), ', ') as names
    from public.teaching_assignments a left join public.staff sf on sf.teacher_code = a.teacher_code
    where a.subject_id = m.subject_id and not a.removed
      and case when m.by_class then a.class = st.class and a.group_code = ''
               else a.group_code <> '' and (a.grade is null or a.grade = st.grade) and (a.group_code = m.grp or a.group_code = 'ALL') end
  ) t on true;

  -- Lessons from the teachers' timetables that belong to this student.
  select coalesce(jsonb_agg(distinct jsonb_build_object('d', t.day, 'p', t.period, 's', s.name, 't', coalesce(nullif(sf.name, ''), t.teacher_code), 'v', coalesce(nullif(vn.name, ''), e ->> 'Venue', ''))), '[]'::jsonb)
  into v_lessons
  from public.timetable t
  cross join lateral jsonb_array_elements(case when jsonb_typeof(t.entries) = 'array' then t.entries else '[]'::jsonb end) e
  join public.subjects s on s.subject_id = e ->> 'SubjectID'
  left join public.venues vn on vn.venue_id = e ->> 'Venue'
  left join public.staff sf on sf.teacher_code = t.teacher_code
  where case
    when coalesce(e ->> 'Group', '') = 'ALL' then e ->> 'Grade' = st.grade::text
    when coalesce(e ->> 'Group', '') <> '' then
      coalesce(e ->> 'Grade', st.grade::text) = st.grade::text and st.enrolled_subjects ->> s.name = e ->> 'Group'
      and not exists (select 1 from public.teaching_assignments a where a.subject_id = s.subject_id and a.class = st.class
                      and st.class <> '' and a.group_code = '' and not a.removed)
    else e ->> 'Class' = st.class and st.class <> '' and st.enrolled_subjects ? s.name
  end;

  -- Exams, unless the admin has switched the Exams tab off.
  if v_hidden ? 'exams' then v_exams := null;
  else
    select coalesce(jsonb_agg(jsonb_build_object('s', coalesce(s.name, x.subject_id), 'n', x.paper_name, 'd', x.exam_date, 'a', x.start_time, 'b', x.end_time,
      'v', case when x.extra ->> 'VenueMode' = 'class' then st.class else coalesce((
             select string_agg(coalesce(nullif(vn.name, ''), i.id), ' / ' order by i.n)
             from jsonb_array_elements_text(case when jsonb_typeof(x.extra -> 'VenueIDs') = 'array' and jsonb_array_length(x.extra -> 'VenueIDs') > 0
                                                 then x.extra -> 'VenueIDs' else jsonb_build_array(x.venue_id) end) with ordinality i(id, n)
             left join public.venues vn on vn.venue_id = i.id where i.id <> ''), '') end)
      order by x.exam_date, x.start_time), '[]'::jsonb)
    into v_exams
    from public.exam_timetable x left join public.subjects s on s.subject_id = x.subject_id
    where x.assigned_student_ids ? st.student_id;
  end if;

  return jsonb_build_object(
    'id', st.student_id, 'class', st.class, 'grade', st.grade,
    'initials', (select string_agg(left(w, 1), '. ' order by n) || '.' from regexp_split_to_table(btrim(st.name), '\s+') with ordinality q(w, n) where w <> '' and n <= 4),
    'homeroom', coalesce((select coalesce(nullif(sf.name, ''), c.homeroom_teacher_code) from public.classes c
                          left join public.staff sf on sf.teacher_code = c.homeroom_teacher_code where c.class_id = st.class), ''),
    'subjects', v_subjects, 'lessons', v_lessons, 'exams', v_exams);
end $$;

-- ===== v18: relief for staff only, marks only for allowed subjects (same as update-v18.sql) =====
-- ===== Relief: signed-in staff only ===========================================
-- True for a person who signed in with Microsoft, is linked to a teacher code, and has not left.
create or replace function public._is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff_logins l where l.email = public._ms_email()
    and not exists (select 1 from public.staff s where s.teacher_code = l.teacher_code and s.extra ->> 'Status' = 'left'));
$$;
revoke all on function public._is_staff() from public, anon;
grant execute on function public._is_staff() to authenticated;

drop policy if exists relief_read on public.relief;    -- this one let everybody read
drop policy if exists relief_staff on public.relief;
create policy relief_staff on public.relief for select to authenticated using ((select public._is_staff()));

-- ===== Marks: only for subjects the admin gave or allowed =====================
-- marks_ok: may the teacher of this row enter marks? Every subject that is there today starts as yes.
alter table public.teaching_assignments add column if not exists marks_ok boolean not null default true;

-- The admin's own changes are allowed at once. What a teacher adds (or adds again) waits for the admin.
create or replace function public._assign_marks_ok() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_admin boolean := public.is_admin() or coalesce(current_setting('request.jwt.claims', true), '') = '';   -- '' = the SQL Editor
begin
  if tg_op = 'INSERT' then
    new.marks_ok := v_admin and coalesce(new.marks_ok, true);
  elsif v_admin then
    new.marks_ok := new.teacher_code <> old.teacher_code or (old.removed and not new.removed) or coalesce(new.marks_ok, old.marks_ok);
  else
    new.marks_ok := old.marks_ok and not (old.removed and not new.removed);
  end if;
  return new;
end $$;
revoke all on function public._assign_marks_ok() from public, anon, authenticated;
drop trigger if exists assign_marks_ok on public.teaching_assignments;
create trigger assign_marks_ok before insert or update on public.teaching_assignments
  for each row execute function public._assign_marks_ok();

-- The admin allows or stops marks for some subjects. Nothing already entered is changed.
create or replace function public.marks_allow(p_ids text[], p_ok boolean) returns int
language plpgsql security definer set search_path = public as $$
declare n int; v_who text;
begin
  if not public.is_admin() then raise exception 'Only the admin can do this'; end if;
  update public.teaching_assignments set marks_ok = coalesce(p_ok, false) where id = any (p_ids);
  get diagnostics n = row_count;
  if n > 0 then
    select string_agg(teacher_code || ' ' || subject_id || ' ' || coalesce(nullif(class, ''), 'G' || coalesce(grade::text, '')), ', ') into v_who
    from public.teaching_assignments where id = any (p_ids);
    insert into public.activity_log (id, actor, role, action, summary, at_time)
    values (gen_random_uuid()::text, 'Admin', 'admin', 'marks.allow', left(case when p_ok then 'Allowed marks: ' else 'Stopped marks: ' end || v_who, 300),
            to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  end if;
  return n;
end $$;
revoke all on function public.marks_allow(text[], boolean) from public, anon;
grant execute on function public.marks_allow(text[], boolean) to authenticated;

-- Same as before, and the subject must be allowed for marks.
create or replace function public._marks_can_edit(p_actor text, p_subject text, p_grade int, p_student text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare s public.students%rowtype; v_name text;
begin
  if p_actor = '*' then return true; end if;
  select * into s from public.students where student_id = p_student;
  if not found or s.grade is distinct from p_grade then return false; end if;
  select name into v_name from public.subjects where subject_id = p_subject;
  return exists (
    select 1 from public.teaching_assignments ta
    where ta.teacher_code = p_actor and ta.subject_id = p_subject and ta.grade = p_grade and not ta.removed and ta.marks_ok
      and ( ta.class = s.class
         or (ta.class = '' and ta.group_code = 'ALL')
         or (ta.class = '' and ta.group_code <> '' and (s.enrolled_subjects ->> v_name) = ta.group_code) ));
end $$;
revoke all on function public._marks_can_edit(text, text, int, text) from public, anon, authenticated;

create or replace function public.marks_save_assessment(p_code text, p_pass text, p_doc jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare v_actor text; v_id text; v_grade int; v_sub text; v_max numeric; v_old public.assessments%rowtype; v_name text;
begin
  v_actor := public._marks_actor(p_code, p_pass);
  v_id := left(coalesce(p_doc->>'id', ''), 80);
  v_sub := p_doc->>'subject_id';
  v_grade := nullif(p_doc->>'grade', '')::int;
  v_name := left(btrim(coalesce(p_doc->>'name', '')), 80);
  v_max := coalesce(nullif(p_doc->>'max_mark', '')::numeric, 0);
  if v_id = '' or v_name = '' or v_max <= 0 or v_grade is null then raise exception 'Name, maximum mark and grade are needed'; end if;
  if not exists (select 1 from public.subjects where subject_id = v_sub) then raise exception 'Unknown subject'; end if;
  if v_actor <> '*' and not exists (
      select 1 from public.teaching_assignments ta
      where ta.teacher_code = v_actor and ta.subject_id = v_sub and ta.grade = v_grade and not ta.removed and ta.marks_ok) then
    raise exception 'The admin has not allowed you to enter marks for this subject and grade';
  end if;
  select * into v_old from public.assessments where id = v_id;
  if found then
    if v_old.semester <> '' then raise exception 'That semester is closed'; end if;
    if v_old.subject_id <> v_sub or v_old.grade <> v_grade then raise exception 'Subject and grade cannot be changed'; end if;
    if v_actor <> '*' and v_old.created_by <> v_actor then raise exception 'Only % (who made it) or the admin can change this', v_old.created_by; end if;
    if exists (select 1 from public.marks where assessment_id = v_id and score > v_max) then
      raise exception 'Some saved marks are higher than the new maximum';
    end if;
    update public.assessments set name = v_name, type = left(coalesce(p_doc->>'type', ''), 40), max_mark = v_max,
      term = left(coalesce(p_doc->>'term', ''), 40), assess_date = left(coalesce(p_doc->>'date', ''), 20), updated_at = now()
    where id = v_id;
  else
    insert into public.assessments (id, subject_id, grade, name, type, max_mark, term, assess_date, created_by)
    values (v_id, v_sub, v_grade, v_name, left(coalesce(p_doc->>'type', ''), 40), v_max,
            left(coalesce(p_doc->>'term', ''), 40), left(coalesce(p_doc->>'date', ''), 20), case when v_actor = '*' then 'ADMIN' else v_actor end);
  end if;
  return v_id;
end $$;

-- Same as before, but a teacher cannot delete an assessment that holds marks of another teacher's students.
create or replace function public.marks_delete_assessment(p_code text, p_pass text, p_id text) returns void
language plpgsql security definer set search_path = public as $$
declare v_actor text; v_old public.assessments%rowtype;
begin
  v_actor := public._marks_actor(p_code, p_pass);
  select * into v_old from public.assessments where id = p_id;
  if not found then return; end if;
  if v_old.semester <> '' then raise exception 'That semester is closed'; end if;
  if v_actor <> '*' and v_old.created_by <> v_actor then raise exception 'Only % (who made it) or the admin can delete this', v_old.created_by; end if;
  if v_actor <> '*' and exists (select 1 from public.marks m where m.assessment_id = p_id
      and not public._marks_can_edit(v_actor, v_old.subject_id, v_old.grade, m.student_id)) then
    raise exception 'This assessment holds marks of students you do not teach. Ask the admin to delete it.';
  end if;
  delete from public.assessments where id = p_id;
  insert into public.activity_log (id, actor, role, action, summary, at_time, teacher_code)
  values (gen_random_uuid()::text, case when v_actor = '*' then 'Admin' else v_actor end,
          case when v_actor = '*' then 'admin' else 'teacher' end, 'marks.delete', left('Deleted assessment ' || v_old.name || ' (' || v_old.subject_id || ' G' || v_old.grade || ')', 300),
          now()::text, case when v_actor = '*' then '' else v_actor end);
end $$;

-- Same as v17. The new teacher may enter marks for the subjects they take over.
create or replace function public.teacher_replace(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_from text := p ->> 'From'; v_date text := coalesce(nullif(p ->> 'Date', ''), (now() at time zone 'Asia/Kuala_Lumpur')::date::text);
  v_start date; m jsonb; a public.teaching_assignments; v_to text; v_id text; v_slot record; e jsonb; v_target text; v_sid text;
  v_keep jsonb; n_sub int := 0; n_les int := 0; n_clash int := 0; n_att int := 0; k int; key text; v_map jsonb := '{}'::jsonb;
begin
  if not public.is_admin() then raise exception 'Only the admin can replace a teacher'; end if;
  perform pg_advisory_xact_lock(1717);
  if not exists (select 1 from public.staff where teacher_code = v_from) then raise exception 'Unknown teacher'; end if;
  v_start := coalesce(nullif(public._semester_from(), ''), '1900-01-01')::date;

  for m in select * from jsonb_array_elements(coalesce(p -> 'Moves', '[]'::jsonb)) loop
    v_to := m ->> 'to';
    select * into a from public.teaching_assignments where id = m ->> 'id' and teacher_code = v_from;
    if not found then raise exception 'A subject changed meanwhile. Refresh the page and try again.'; end if;
    if v_to = v_from or not exists (select 1 from public.staff where teacher_code = v_to) then raise exception 'Choose the new teacher'; end if;
    -- same rule as assignmentDocId in importer.js
    v_id := regexp_replace(v_to || '_' || a.subject_id || '_' || coalesce(nullif(a.grade, 0)::text, 'x') || '_' || coalesce(nullif(a.class, ''), 'g') || '_' || coalesce(nullif(a.group_code, ''), 'c'), '[^A-Za-z0-9_\-'']', '-', 'g');
    if v_id = a.id then
      update public.teaching_assignments set teacher_code = v_to where id = a.id;
    elsif exists (select 1 from public.teaching_assignments where id = v_id) then
      update public.teaching_assignments set removed = false, marks_ok = true, teacher_code = v_to, venue = case when removed or venue = '' then a.venue else venue end where id = v_id;
      delete from public.teaching_assignments where id = a.id;
    else
      update public.teaching_assignments set id = v_id, teacher_code = v_to where id = a.id;
    end if;
    v_map := v_map || jsonb_build_object(a.id, jsonb_build_object('id', v_id, 'to', v_to, 's', a.subject_id, 'g', a.grade, 'c', a.class, 'b', a.group_code));
    n_sub := n_sub + 1;

    -- a day where both teachers marked the same student keeps the new teacher's mark
    delete from public.attendance o where o.session = a.id and v_id <> a.id and o.att_date >= v_start and exists (
      select 1 from public.attendance x where x.att_date = o.att_date and x.period = o.period and x.session = v_id and x.student_id = o.student_id);
    update public.attendance set session = v_id, owner_code = v_to where session = a.id and att_date >= v_start;
    get diagnostics k = row_count; n_att := n_att + k;
    update public.relief r set entries = (
        select jsonb_agg(case when x.e ->> 'AssignmentId' = a.id then x.e || jsonb_build_object('AssignmentId', v_id) else x.e end order by x.n)
        from jsonb_array_elements(r.entries) with ordinality x(e, n))
    where r.rel_date >= v_start::text and r.entries @> jsonb_build_array(jsonb_build_object('AssignmentId', a.id));
    update public.assessments set created_by = v_to where created_by = v_from and semester = '' and subject_id = a.subject_id and grade = a.grade;
    if a.group_code <> '' then
      update public.subjects set groups = jsonb_set(groups, array[a.group_code], to_jsonb(v_to)) where subject_id = a.subject_id and groups ->> a.group_code = v_from;
    end if;
  end loop;

  -- timetable: every lesson of a moved subject goes to the same day and period of its new teacher
  for v_slot in select * from public.timetable where teacher_code = v_from and jsonb_typeof(entries) = 'array' and jsonb_array_length(entries) > 0 loop
    v_keep := '[]'::jsonb;
    for e in select * from jsonb_array_elements(v_slot.entries) loop
      key := null;
      if v_map ? coalesce(e ->> 'AssignmentId', '') then key := e ->> 'AssignmentId';
      elsif coalesce(e ->> 'AssignmentId', '') = '' or not exists (select 1 from public.teaching_assignments where id = e ->> 'AssignmentId') then
        select x.key into key from jsonb_each(v_map) x
        where x.value ->> 's' = e ->> 'SubjectID' and coalesce(x.value ->> 'g', '') = coalesce(e ->> 'Grade', '')
          and x.value ->> 'c' = coalesce(e ->> 'Class', '') and x.value ->> 'b' = coalesce(e ->> 'Group', '') limit 1;
      end if;
      if key is null then v_keep := v_keep || jsonb_build_array(e); continue; end if;
      v_target := v_map -> key ->> 'to';
      e := e || jsonb_build_object('AssignmentId', v_map -> key ->> 'id');
      select id into v_sid from public.timetable where teacher_code = v_target and day = v_slot.day and period = v_slot.period limit 1;
      if v_sid is null then
        insert into public.timetable (id, teacher_code, day, period, entries)
        values (replace(v_target || '__' || v_slot.day || v_slot.period, '/', '_'), v_target, v_slot.day, v_slot.period, jsonb_build_array(e));
      else
        if (select jsonb_array_length(entries) from public.timetable where id = v_sid) > 0 then n_clash := n_clash + 1; end if;
        update public.timetable set entries = entries || jsonb_build_array(e) where id = v_sid;
      end if;
      n_les := n_les + 1;
    end loop;
    if jsonb_array_length(v_keep) = 0 then delete from public.timetable where id = v_slot.id;
    else update public.timetable set entries = v_keep where id = v_slot.id; end if;
  end loop;

  if coalesce(p ->> 'Homeroom', '') <> '' then
    if not exists (select 1 from public.staff where teacher_code = p ->> 'Homeroom') then raise exception 'Choose the new teacher'; end if;
    update public.classes set homeroom_teacher_code = p ->> 'Homeroom' where homeroom_teacher_code = v_from;
  end if;
  if coalesce(p ->> 'Invigilate', '') <> '' then
    update public.exam_timetable x set invigilator_teacher_codes = (
        select coalesce(jsonb_agg(distinct case when c = v_from then p ->> 'Invigilate' else c end), '[]'::jsonb) from jsonb_array_elements_text(x.invigilator_teacher_codes) c)
    where x.exam_date >= v_date and x.invigilator_teacher_codes ? v_from;
  end if;
  for key, e in select * from jsonb_each(coalesce(p -> 'Settings', '{}'::jsonb)) loop
    if key not in ('access', 'cocu', 'tcolors') or jsonb_typeof(e) <> 'object' then raise exception 'Bad settings'; end if;
    insert into public.settings (id, data) values (key, e) on conflict (id) do update set data = excluded.data, updated_at = now();
  end loop;
  if (p ->> 'Leave')::boolean is true then
    update public.staff set extra = extra || jsonb_build_object('Status', 'left', 'StatusDate', v_date) where teacher_code = v_from;
  end if;
  insert into public.activity_log (id, actor, role, action, summary, at_time, teacher_code)
  values (gen_random_uuid()::text, 'Admin', 'admin', 'teacher.replace', left('Moved ' || n_sub || ' subject(s) and ' || n_les || ' lesson(s) from ' || v_from
          || coalesce(' to ' || (select string_agg(distinct x.value ->> 'to', ', ') from jsonb_each(v_map) x), '') || case when (p ->> 'Leave')::boolean is true then '. ' || v_from || ' has left.' else '' end, 300),
          to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), v_from);
  return jsonb_build_object('subjects', n_sub, 'lessons', n_les, 'clashes', n_clash, 'attendance', n_att);
end $$;

notify pgrst, 'reload schema';

-- ===== Your admin Gmail (change this one line) ===============================
insert into public.admins (email) values ('your-admin-email@gmail.com') on conflict (email) do nothing;
