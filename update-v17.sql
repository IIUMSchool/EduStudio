-- Edu Studio - update v17: semesters, students who leave or graduate, replacing a teacher, personal look.
-- Run once in Supabase > SQL Editor > New query > Run. Upload the app files first. Running it again is harmless.
-- Nothing is deleted by this file. Needs update-v16.sql first.

do $$ begin
  if to_regclass('public.staff_emails') is null or to_regclass('public.assessments') is null then
    raise exception 'Run update-v16.sql first, then run this file again.';
  end if;
end $$;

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

notify pgrst, 'reload schema';
