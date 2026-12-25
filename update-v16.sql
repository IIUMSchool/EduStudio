-- Edu Studio v16: teachers and staff sign in with Microsoft only.
-- Upload the new app files FIRST, then run this once in Supabase > SQL Editor > New query > Run.
-- Safe to run again. No data is changed or deleted. The admin's Google sign-in is not touched.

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

-- Check: everybody who is NOT connected yet. Connect them in the app: Access > Microsoft accounts.
select s.teacher_code as not_connected_yet, s.name, s.role
from public.staff s where not exists (select 1 from public.staff_logins l where l.teacher_code = s.teacher_code)
order by s.name;
