# Kakshagram

A mobile-first, Instagram-inspired Progressive Web App (PWA) built for VIT college class divisions (**Batches B1, B2, and B3**) using plain HTML5, CSS3, Vanilla ES Modules, and Supabase JS v2.

---

## Project Overview

Kakshagram replaces scattered WhatsApp announcements and lost Google Drive links with a structured, role-governed academic feed:
- **Strict `@vit.edu` Authentication** via Google OAuth + Supabase Auth.
- **CR Approval Gate & Google Sheets Logging** during first-time student onboarding.
- **Role-Based Access Control (RBAC)** enforced both in the UI and at the PostgreSQL Row-Level Security (RLS) layer (`student`, `BR`, `ACR`, `CR`).
- **GitHub Pages Ready** using relative asset paths (`./`) and a dedicated Service Worker (`./sw.js`).

---

## Features

1. **Authentication, Onboarding & Approval Flow**
   - Google Sign-In restricted to `@vit.edu` accounts (non-`@vit.edu` logins are signed out immediately).
   - First-time onboarding form (Full Name, PRN, Roll No, Batch B1/B2/B3, Mobile Number).
   - Non-blocking JSON `POST` (`mode: 'no-cors'`) to a Google Apps Script Web App to mirror onboarding records into Google Sheets.
   - Pending CR Approval screen with status refresh and session persistence once approved.

2. **5-Tab Mobile-First UI**
   - **Home:** 24-hour clickable Stories bar + vertical Notices & Deadlines feed with role badges, batch tags, and direct **Open in Drive** buttons.
   - **Reels:** Full-height vertical scroll-snap feed embedding unlisted YouTube Shorts (`https://www.youtube.com/embed/{youtube_id}`) with subject tags.
   - **Inbox (Problem Box):** Students submit queries directly to `CR`, `ACR`, or `BR` and track statuses (`open`, `in_progress`, `resolved`). Authorities see a consolidated task board with 1-click status updates.
   - **Search:** Instant live filtering across notices and Drive resources by keyword, batch (`B1`, `B2`, `B3`), and dynamic subject chips.
   - **Profile & Timetable:** Student ID card + batch-wise weekly timetable with day tabs (`Mon`–`Sat`).

3. **Role-Based Super Admin Controls**
   - `CR`, `ACR`, and `BR`: Create/edit/delete Notice Posts, 24h Stories, and YouTube Shorts Reels; view the Class Directory.
   - `CR` (Super Admin): Approve or reject pending students, promote/demote `BR` & `ACR` roles, and add/edit/delete batch timetable slots.

---

## Tech Stack

- **Frontend:** HTML5, CSS3 (Dark-mode-first Instagram-inspired UI, max-width `450px`), Vanilla JavaScript (ES6 Modules)
- **PWA:** Web App Manifest (`manifest.json`), Service Worker (`sw.js`) with app-shell caching
- **Backend & Database:** Supabase Auth (Google OAuth) + Supabase PostgreSQL + Row-Level Security (RLS) + `@supabase/supabase-js` v2 CDN
- **External Logging:** Google Apps Script Webhook -> Google Sheets

---

## DBMS Schema Overview (`docs/schema.sql`)

The database is normalized to **3NF** across 6 tables:

| Table | Purpose | Key Constraints |
| :--- | :--- | :--- |
| `batches` | Lookup table (`B1`, `B2`, `B3`, `ALL`) | `batch_code` UNIQUE NOT NULL |
| `profiles` | Student/authority accounts linked to `auth.users` | `email` UNIQUE (`@vit.edu`), `prn` UNIQUE, `role` CHECK, `batch_id` FK |
| `posts` | Class notices, Drive resources & 24h stories | `author_id` FK, `batch_id` FK, `is_story` + `expires_at` CHECK |
| `reels` | Unlisted YouTube Shorts revision clips | `author_id` FK, `youtube_id` regex CHECK |
| `tasks` | Problem Box queries targeting `CR`, `ACR`, or `BR` | `student_id` FK, `batch_id` FK, `target_role` & `status` CHECK |
| `timetable` | Batch-wise weekly lecture/lab slots | `batch_id` FK, `day_of_week` CHECK |

**Indexes & Views:**
- Indexes on `posts(subject_tag)`, `posts(batch_id)`, and `tasks(target_role, status)`.
- View `open_tasks_dashboard` joining `tasks`, `profiles`, and `batches` (`security_invoker = true`).
- Helper `SECURITY DEFINER` functions (`is_approved_user()`, `get_my_role()`, `get_my_batch_id()`) prevent RLS recursion while strictly enforcing approval and role boundaries.

---

## Setup Instructions

### 1. Supabase Setup
1. Create a free project at [supabase.com](https://supabase.com).
2. Open **SQL Editor -> New Query**, paste the full contents of [`docs/schema.sql`](./docs/schema.sql), and click **Run**.
3. Go to **Authentication -> Providers -> Google**, enable it, and add your Google Cloud OAuth Client ID and Client Secret.
4. Go to **Authentication -> URL Configuration** and add your Site URL and Redirect URLs:
   - Local testing: `http://127.0.0.1:5500/` (or whichever local port you use)
   - Production GitHub Pages: `https://krypteraaryanah2021.github.io/Kakshagram/`
5. Copy your **Project URL** and **`anon` public key** from **Project Settings -> API** into `js/config.js`. Never expose `service_role` in frontend code.

### 2. Bootstrap the First CR Account
1. Open the app, sign in with your CR's `@vit.edu` Google account, and submit the onboarding form.
2. In Supabase **SQL Editor**, run:
   ```sql
   UPDATE public.profiles
   SET role = 'CR', is_approved = TRUE
   WHERE email = 'your.cr.email@vit.edu';
   ```
3. Click **Refresh Status** in the app—you now have full CR Super Admin access to approve classmates and assign `ACR` / `BR` roles.

### 3. Google Apps Script Setup (Onboarding Sheet Logger)
1. Create a new Google Sheet with header columns:
   `Timestamp | Email | Full Name | PRN | Roll No | Batch | Mobile | Role | Approved`
2. Open **Extensions -> Apps Script**, replace the code with:
   ```javascript
   function doPost(e) {
     const sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
     const data = JSON.parse(e.postData.contents);
     sheet.appendRow([
       data.timestamp || new Date().toISOString(),
       data.email || '',
       data.full_name || '',
       data.prn || '',
       data.roll_no || '',
       data.batch || '',
       data.mobile || '',
       data.role || 'student',
       data.is_approved ? 'TRUE' : 'FALSE'
     ]);
     return ContentService
       .createTextOutput(JSON.stringify({ ok: true }))
       .setMimeType(ContentService.MimeType.JSON);
   }
   ```
3. Click **Deploy -> New deployment -> Web app**:
   - **Execute as:** Me
   - **Who has access:** Anyone
4. Copy the `/exec` Web App URL into `SHEET_WEBHOOK_URL` in `js/config.js`.

---

## GitHub Pages Deployment

1. Commit and push all files (including `index.html`, `manifest.json`, `sw.js`, `css/`, `js/`, `assets/`, `docs/`) to your `main` branch.
2. In your GitHub repository, open **Settings -> Pages**.
3. Under **Build and deployment**, select **Deploy from a branch**, pick `main` and `/ (root)`, and click **Save**.
4. Wait ~1–2 minutes and open `https://krypteraaryanah2021.github.io/Kakshagram/`.
5. On mobile Chrome or Safari, tap **Add to Home Screen / Install App** to install Kakshagram as a standalone PWA.

---

## Folder Structure

```text
Kakshagram/
├── .gitignore
├── README.md
├── index.html
├── manifest.json
├── sw.js
├── assets/
│   ├── icon.svg
│   ├── icon-192.png
│   └── icon-512.png
├── css/
│   └── style.css
├── docs/
│   └── schema.sql
└── js/
    ├── admin.js
    ├── auth.js
    ├── config.js
    ├── feed.js
    └── inbox.js
```
