-- Edu Studio v12: student records for signed-in staff only.
-- Upload the new app files FIRST, then run this once in Supabase > SQL Editor > New query > Run.
-- Safe to run again. No data is changed or deleted.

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

-- Check: this should show one row only, students_admin.
select policyname, cmd, roles from pg_policies where schemaname = 'public' and tablename = 'students';

-- To undo: create policy students_read on public.students for select to anon, authenticated using (true);
