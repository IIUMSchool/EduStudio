-- Edu Studio v14: student page (timetable, subjects and exams with the student ID).
-- Upload the new app files FIRST, then run this once in Supabase > SQL Editor > New query > Run.
-- Safe to run again. No data is changed or deleted.
-- Marks and attendance are NOT included: a student ID alone never opens them.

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

-- Check: this should show one row with "ready".
select 'ready' as student_page
where to_regprocedure('public.student_view(text)') is not null
  and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'exam_timetable' and policyname = 'exam_timetable_read');
