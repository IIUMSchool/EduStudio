# Edu Studio (Supabase)

Vanilla HTML, CSS and JavaScript app for GitHub Pages. Data lives in Supabase (Postgres) with Google sign-in for the admin and a passcode for teachers.

## Files

| File | Purpose |
| --- | --- |
| `supabase-config.js` | Your Project URL, publishable key and admin Gmail (edit this) |
| `schema.sql` | The complete database for a new, empty project, marks included. It stops by itself on a project that has data |
| `update-vNN.sql` | Database changes for the project already in use, run once each, in order |
| `data-layer.js` | Reads, writes, caching and sign-in |
| `app.js`, `features.js`, `v7.js`, `v8.js` | Interface, timetable, calendar, activity log; attendance, relief and access; COCU, messages and tour |
| `student.html`, `student.js` | Student page |
| `rules-engine.js`, `importer.js` | Curriculum rules, CSV/Excel import |
| `marks.html`, `marks.js`, `marks-engine.js`, `marks-charts.js`, `marks.css` | Marks side app (opens at `marks.html`, same database and sign-in) |
| `sw.js`, `manifest.webmanifest`, `icons/` | Installable app and offline cache |
| `.github/workflows/keep-alive.yml` | Stops the Free project pausing |

## Setup

Follow `SETUP-GUIDE.md`. In short: create a project, run `schema.sql`, enable Google sign-in, fill `supabase-config.js`, upload to GitHub Pages.

## Access

- Visitors: view teachers, calendar and the exam schedule. Student records need a sign-in (run `update-v12.sql` once).
- Students: `student.html`, with their student ID. They see only their own timetable, subjects and exams, never marks or attendance (run `update-v14.sql` once). The admin opens or closes it in Settings.
- Teachers: sign in with teacher code and TeacherID. They manage their own subjects, timetable, attendance and enrolments. TeacherIDs and birth dates are not publicly readable.
- Teachers can also use "Sign in with Microsoft" (run `update-v13.sql` once; the Azure provider must be on in Supabase). The first time, they connect the account with their code and TeacherID. The admin sees and removes connections in Access > Microsoft accounts.
- Admin: Google sign-in with the email in `schema.sql` and `supabase-config.js`. Full editing, import, backup and activity log.

## Notes

- Live updates cover assignments, timetable and settings (and students and exams for the admin). Press Refresh for the rest.
- The Free plan has no backups. Use Backup on the Dashboard monthly.
- Keep `supabase-config.js` values to the publishable key only. Never use the secret key.


## Updating an existing project

Upload the new app files first, then run any new `update-vNN.sql` once in Supabase > SQL Editor.

## Marks (side app)

1. Open `marks.html` (or tap Marks in the top bar).
2. Teachers sign in with the same code and passcode. They key in raw marks for their own class or group only. Every signed-in teacher can use Analysis and Slips.
3. Admin sets assessment types, weights, grade ranges, pass mark and terms in Marks > Setup.

Marks are private: the public cannot read them.
