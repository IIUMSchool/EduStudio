# IISM Academic Manager (Supabase): Setup

This guide takes you from nothing to a working app. Allow about 45 minutes. Do the parts in order.

You will use four websites: Supabase (database), Google Cloud (Google sign-in for the admin), GitHub (hosting) and the app itself.

Your values (write them here as you go):

| Item | Your value |
| --- | --- |
| GitHub repository name | `IISM-Manager` (suggested) |
| App address | `https://iism2026.github.io/IISM-Manager/` |
| Supabase Project URL | (from Part 2) |
| Supabase publishable key | (from Part 2) |
| Admin Gmail | ahmadthesecretary@gmail.com |

If your GitHub account name is not `IISM2026`, replace it everywhere below. GitHub turns the account name into lowercase in the address.

---

## Part 0. Try the app first (optional, 2 minutes)

The app starts in demo mode while `supabase-config.js` still has placeholders. Open `index.html` through any local web server, or skip this and go to Part 1. Demo mode keeps changes in memory only.

---

If you already ran the earlier Antigravity `schema.sql` in a Supabase project, do not reuse it as is. Either create a new project, or first run the single `drop table` line at the top of this `schema.sql` (it deletes the old tables and their data), then run the whole file.

---

## Part 1. Create the Supabase project

1. Go to supabase.com and press **Start your project**. Sign in with GitHub or your Gmail.
2. Create an **Organization** if asked. Choose the **Free** plan.
3. Press **New project**.
   - Name: `IISM Academic Manager`
   - Database password: press **Generate a password**, then copy it into a password manager. You will rarely need it.
   - Region: **Southeast Asia (Singapore)**.
4. Press **Create new project** and wait 1 to 2 minutes until the dashboard finishes loading.

---

## Part 2. Copy the project address and key

1. In your project, press the **Connect** button at the top, or open **Settings** (gear icon, bottom left), then **API Keys**.
2. Copy and save two values:
   - **Project URL**, for example `https://abcdwxyz.supabase.co`
   - **Publishable key**, which starts with `sb_publishable_`
3. Do not copy the **secret** key. It must never go into this app or GitHub.

---

## Part 3. Create the tables (run schema.sql)

1. Open `schema.sql` from your project folder in Notepad.
2. Scroll to the last lines. Replace `your-admin-email@gmail.com` with `ahmadthesecretary@gmail.com`. Save.
3. In Supabase, open **SQL Editor** (left menu), then **New query**.
4. Select all text in `schema.sql`, copy it, paste it into the editor.
5. Press **Run**. If a warning appears about "potentially destructive operations", press **Run this query**. The warning appears because the script safely replaces old rules if you run it twice.
6. You should see **Success. No rows returned.**
7. Open **Table Editor**. You should now see these tables: `staff`, `staff_private`, `students`, `student_private`, `classes`, `subjects`, `teaching_assignments`, `venues`, `exam_timetable`, `timetable`, `calendar_events`, `settings`, `activity_log`, `admins`.
8. Open the `admins` table. It should contain one row with your Gmail. If it is empty or shows the placeholder, edit the row so it matches your Gmail exactly.

Optional check for live updates: open **Database**, then **Publications**, then `supabase_realtime`. It should list `students`, `teaching_assignments`, `timetable`, `exam_timetable`, `settings`. Other data (staff, subjects, calendar, activity log) updates when you press **Refresh**.

---

## Part 4. Fill in the app configuration

1. Open `supabase-config.js` in Notepad.
2. Replace the three values:
   ```js
   export const SUPABASE_URL = 'https://abcdwxyz.supabase.co';
   export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_xxxxxxxx';
   export const ADMIN_EMAIL = 'ahmadthesecretary@gmail.com';
   ```
3. Keep the quotation marks. Do not change anything else. Save.

---

## Part 5. Put the app on GitHub

1. Go to github.com and sign in as `IISM2026`.
2. Press **+** (top right), then **New repository**.
   - Repository name: `IISM-Manager`
   - Visibility: **Public** (free GitHub Pages needs a public repository)
   - Press **Create repository**.
3. Press **uploading an existing file** on the new empty repository page.
4. Open your project folder in File Explorer. Select everything inside it (all files, plus the `icons` folder and the `.github` folder) and drag them into the GitHub page.
   - If `.github` is hidden, turn on **View, Show, Hidden items** in File Explorer.
   - If the drag-and-drop skips the `.github` folder, upload it separately later (see the Troubleshooting section).
5. Scroll down and press **Commit changes**.
6. Open the repository **Settings**, then **Pages**. Under **Build and deployment**, set **Source** to **Deploy from a branch**, branch **main**, folder **/ (root)**, then **Save**.
7. Wait 1 to 2 minutes and refresh the page. It shows your address: `https://iism2026.github.io/IISM-Manager/`.

---

## Part 6. Set up Google sign-in (for the admin)

### 6A. Google Cloud

1. Go to console.cloud.google.com and sign in with `ahmadthesecretary@gmail.com`.
2. At the top, press the project selector, then **New project**. Name it `IISM Manager`, then **Create**, then select it.
3. Open the menu and search for **Google Auth Platform**. Press **Get started**.
   - App name: `IISM Academic Manager`
   - User support email: your Gmail
   - Audience: **External**
   - Contact email: your Gmail
   - Accept the policy and press **Create**.
4. In Google Auth Platform, open **Audience**. Under **Test users**, press **Add users** and add `ahmadthesecretary@gmail.com`. The app can stay in Testing mode because only you sign in with Google.
5. Open **Data Access** and make sure these scopes are listed (add `openid` manually if it is missing): `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`.
6. Open **Clients**, press **Create client**, and choose **Web application**.
   - Name: `IISM Manager Web`
   - **Authorized JavaScript origins**: press **Add URI** and enter `https://iism2026.github.io` (no slash and no path at the end)
   - **Authorized redirect URIs**: press **Add URI** and enter `https://YOUR-PROJECT-REF.supabase.co/auth/v1/callback`. Replace `YOUR-PROJECT-REF.supabase.co` with your Project URL from Part 2.
7. Press **Create**. Copy the **Client ID** and **Client secret**.

### 6B. Supabase

1. In Supabase, open **Authentication**, then **Sign In / Providers** (older dashboards call this **Providers**).
2. Open **Google**, switch **Enable** on, paste the **Client ID** and **Client Secret**, then **Save**.
3. Open **Authentication**, then **URL Configuration**.
   - **Site URL**: `https://iism2026.github.io/IISM-Manager/`
   - **Redirect URLs**: press **Add URL** and add both:
     - `https://iism2026.github.io/IISM-Manager/`
     - `https://iism2026.github.io/IISM-Manager/index.html`
   - Press **Save changes**.

---

## Part 7. Sign in and load the school data

1. Open `https://iism2026.github.io/IISM-Manager/`. The header shows **Live** and the visitor tabs.
2. Press **Admin**, choose your Gmail, and allow access. If Google says the app is not verified, press **Continue** (this is normal in Testing mode).
3. The header shows **Admin** with your Gmail and more tabs appear.
4. Open **Dashboard**. Choose one:
   - **Seed Sample Data** loads the sample school data (about 490 students).
   - **Import** loads your own `IISM-Data-Management.xlsx`.
5. Open **Students**, **Subjects**, **Timetable** and **Calendar** to confirm the data appears.
6. Press **Backup** and keep the file. The Free plan does not include automatic backups, so repeat this every month.

---

## Part 8. Teachers

1. Press **Teacher sign in**.
2. Choose the teacher code and enter the teacher's **TeacherID** (for example `ABCD1234`) as the passcode. Keep **Keep me signed in** ticked to stay signed in on that device.
3. Teachers see **My subjects** and **My timetable**. They can only change their own subjects, timetable and the students enrolled in their own subjects.
4. The TeacherID passcode is a light gate for a school setting. Teachers never need a Google account.

---

## Part 9. Stop the Free project from pausing

Supabase pauses a Free project after one week with no activity.

1. In your GitHub repository, open **Settings**, then **Secrets and variables**, then **Actions**, then **New repository secret**.
2. Add `SUPABASE_URL` (your Project URL) and `SUPABASE_PUBLISHABLE_KEY` (your publishable key), one at a time.
3. Open the **Actions** tab. Select **Keep Supabase Project Alive**, then **Run workflow**, to test it. A green tick means it worked. It then runs by itself twice a week.
4. If the project is ever paused, open the Supabase dashboard and press **Restore project**.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Header still shows no Admin badge after Google sign-in | Your Gmail in the `admins` table does not match the Gmail you signed in with. Fix the row in **Table Editor**, then sign in again. |
| Google error `redirect_uri_mismatch` | The redirect URI in Google Cloud must be exactly `https://YOUR-PROJECT-REF.supabase.co/auth/v1/callback`. |
| After Google sign-in you land on the wrong page | Check **Site URL** and **Redirect URLs** in Supabase (Part 6B), including the trailing slash. |
| Google says "Access blocked" | Add your Gmail under **Audience, Test users** in Google Auth Platform. |
| Page shows "Demo mode" banner | `supabase-config.js` still has placeholder values, or the file on GitHub was not updated. Edit it on GitHub: open the file, press the pencil icon, paste the values, then **Commit changes**. |
| Seed or import says "Sign in as admin to do this" | You are not signed in as admin. Check the header badge. |
| Nothing loads, "Cannot reach Supabase" | The Free project may be paused. Open the Supabase dashboard and press **Restore project**. |
| Old version shows after an update | Hard refresh (Ctrl + Shift + R). On a phone, close the installed app and open it again. |
| `.github` folder missing on GitHub | In the repository press **Add file**, **Create new file**, type `.github/workflows/keep-alive.yml` as the name, paste the file contents, and commit. |

---

## Updating the app later

Replace files in the repository (**Add file**, **Upload files**) and commit. Do not upload over `supabase-config.js` unless you copy your three values back into it.
