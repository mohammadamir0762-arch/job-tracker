# Job Tracker (Internship Tracker)

A Chrome extension that saves every internship and job you apply to, on any site, and keeps the status up to date for you.

All data stays in your browser. The extension has no server and makes no network requests of its own.

## Features

- **Saves applications automatically** when you apply on a site you turn on.
- **Imports your existing applications** from a site's "My applications" page, including every page of the list.
- **Background status checks** that read your application pages in a hidden page, so no tabs pop up.
- **Shows the site's own words**, like "Not Selected" or "Shortlisted", next to the status.
- **Second check:** each status is read a second way. If the two results disagree, the app is marked "(?)" so you can check it on the site.
- **Gmail:** reads status emails you open.
- **Notes, interview dates and reminders** for each application.
- **Works on any site.** It doesn't rely on a fixed list: it finds the rows, columns and status on the page itself.

## Install

1. Download this repo (Code → Download ZIP) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick the unzipped folder.
4. Pin the extension and open its dashboard.

## How to use

1. Open the dashboard, go to **Sites**, and connect the job sites you use. Chrome asks for permission for each site, and your past applications are imported automatically.
2. Click **Check now** at any time to update the statuses.
3. Turn on **Settings → Check automatically** to keep them up to date in the background.

To start over, use **Settings → Delete all and import again**.

## Privacy

- Everything is stored in Chrome's local storage on your computer.
- No analytics, no ads, no server. The page security policy blocks all network requests from the extension (`connect-src 'none'`).
- The extension only reads the sites you allow.

## Permissions

| Permission | Why |
|---|---|
| storage | Save your applications and settings locally |
| alarms | Run the background status check |
| notifications | Tell you when a status changes |
| scripting, activeTab | Read job pages you allow; add the current page from the popup |
| offscreen | Read pages in a hidden background page instead of opening tabs |
| declarativeNetRequestWithHostAccess | Let your application pages load in that hidden page (only for the extension's own hidden frames) |
| host access (optional) | Asked per site, only for the sites you choose |

## Files

- `background.js`: storage, imports, background checks
- `content.js`: reads applications and their status from pages
- `gmail.js`: reads status emails in Gmail
- `common.js`: shared helpers (status words, matching)
- `dashboard.*`, `popup.*`: the user interface
- `reader.*`: the hidden page used for background reading
