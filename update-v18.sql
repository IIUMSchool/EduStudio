-- Edu Studio - update v18: relief records for staff only, and marks only for subjects the admin gave or allowed.
-- Upload the app files FIRST, then run this once in Supabase > SQL Editor > New query > Run. Running it again is harmless.
-- Nothing is deleted by this file. Needs update-v17.sql first. If that is missing, this file stops by itself and changes nothing.

do $$ begin
  if to_regclass('public.semester_archive') is null or to_regclass('public.staff_emails') is null then
    raise exception 'Run update-v16.sql and update-v17.sql first (in that order), then run this file again. Nothing was changed.';
  end if;
end $$;

begin;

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

commit;

notify pgrst, 'reload schema';

-- Check: you should see "yes" two times.
select
  case when not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'relief' and policyname = 'relief_read')
        and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'relief' and policyname = 'relief_staff') then 'yes' else 'NO' end as relief_staff_only,
  case when exists (select 1 from pg_trigger where tgname = 'assign_marks_ok') then 'yes' else 'NO' end as marks_protected,
  (select count(*) from public.teaching_assignments where not removed and marks_ok) as subjects_allowed,
  (select count(*) from public.teaching_assignments where not removed and not marks_ok) as subjects_waiting;
