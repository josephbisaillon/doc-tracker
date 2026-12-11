# DogTracker

One place for everything about your dogs: medications, vet visits, vaccines, weight,
care routines (nail trims, grooming, flea/tick…), health history, documents, insurance and contacts,
with a calendar that pulls it all together. Mobile-first, and it works well on desktop too.

- **Sign in with a magic link.** Enter your email and tap the link. There are no passwords.
- **Family and sitters.** Invite your partner with full access, or invite a sitter who only sees the
  **Care Plan** for the dogs you choose, between the dates you set.
- **Self-hosted.** One Docker container and a SQLite file. No separate database to run.

## Deploy to your VM

You need a Linux VM with Docker, and a domain or subdomain (e.g. `dogs.example.com`).

1. **DNS:** add an `A` record for your domain pointing at the VM's public IP.
2. **Firewall:** open ports **80** and **443** on the VM / cloud security group.
3. **Copy the project** to the VM (git clone, or `scp -r`).
4. **Configure:**
   ```bash
   cp .env.example .env
   nano .env        # set DOMAIN, APP_URL, ADMIN_EMAILS, TZ and the SMTP settings
   ```
5. **Start it:**
   ```bash
   docker compose up -d --build
   ```
   Caddy fetches a free HTTPS certificate for your domain automatically (it takes a few seconds on first start).
6. Open `https://your-domain`, enter one of the `ADMIN_EMAILS`, and click the link in your email.

To update after changing the code: `docker compose up -d --build`.

### Email (for sign-in links)

DogTracker sends email over SMTP, so any provider works. Set these in `.env`:

| Provider | SMTP_HOST | SMTP_USER | SMTP_PASS |
| --- | --- | --- | --- |
| Gmail | `smtp.gmail.com` | your Gmail address | an [App Password](https://myaccount.google.com/apppasswords) (needs 2-step verification) |
| Resend | `smtp.resend.com` | `resend` | your API key |
| Postmark | `smtp.postmarkapp.com` | server token | server token |

Use port 587. Set `MAIL_FROM` to an address your provider allows you to send from.

**Not set up yet?** Leave `SMTP_HOST` blank and the links are printed in the log instead:
```bash
docker compose logs app | grep token=
```

### Who can sign in

- Everyone in `ADMIN_EMAILS` always has full access, and you can't remove them from inside the app.
  Put both of yours there.
- Anyone else is invited from **More → People & access**:
  - **Family** sees and edits everything and can invite others.
  - **Sitter** sees only the **Care Plan** for the dogs you tick, from the start date through the end date.
    Sitters can mark meds as given, mark care routines as done, and leave notes ("ate all dinner, great walk").
    They can't see weight history, past vet visits, costs, your family-only notes, or anything about other dogs.
    After the end date they can't sign in; to have them back, edit their dates.
- Fill in the care plan in each dog's profile (feeding, walks, behavior, other notes) and in
  **Care plan → House notes** (door code, Wi-Fi, emergency instructions). **More → View care plan** shows
  exactly what a sitter sees.

## Connect an AI assistant

DogTracker has a built-in [MCP](https://modelcontextprotocol.io) server at `https://your-domain/mcp`, so Claude
(or any MCP-capable agent) can answer questions like *"when is Moose's next heartworm dose?"* and do things like
*"log Biscuit's nail trim"* or *"add a vet visit for Moose on the 22nd at 9am"*.

1. In DogTracker go to **More → AI assistant access → Connect an assistant**.
2. Name it and choose **Read only** or **Read & change**.
3. Copy the setup it shows (the token is only shown once):
   - **Claude Code:**
     ```bash
     claude mcp add --transport http dogtracker https://your-domain/mcp --header "Authorization: Bearer dt_…"
     ```
   - **Claude Desktop:** paste the JSON it gives you into `claude_desktop_config.json`
     (Settings → Developer → Edit Config). It uses `npx mcp-remote`, so Node.js must be installed.
   - **Anything else:** Streamable HTTP transport, URL `/mcp`, header `Authorization: Bearer dt_…`.

**Tools the assistant gets**

| Tool | What it does |
| --- | --- |
| `get_overview` | Every dog, what needs attention now, next 30 days |
| `get_dog` | Everything about one dog |
| `list_records`, `search`, `upcoming` | Look things up |
| `log_care_done`, `mark_med_given` | One-step logging (*"nail trim done"*, *"gave the heartworm pill"*) |
| `create_record`, `update_record`, `delete_record` | Add or change anything except deleting a whole dog |

Read-only tokens only get the first five. Everything an assistant changes is labeled "*token name* (AI)" in the app.
Revoke a token in the same screen and it stops working immediately. Tokens can't invite people, create other tokens
or restore backups, and they stop working if the person who created them loses full access.

The same token also works with the REST API (`GET /api/db`, `POST /api/meds`, …) for your own scripts.

## Your data and backups

Everything lives in the `dogtracker-data` Docker volume (`/data` inside the container):

- `dogtracker.db`: the SQLite database
- `uploads/`: documents and photos
- `backups/`: an automatic copy of the database every day, keeping the last 14

Copy the whole volume off the server now and then:

```bash
docker run --rm -v dogtracker_dogtracker-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/dogtracker-$(date +%F).tgz -C /data .
```

(The volume name is your project folder name plus `_dogtracker-data`; `docker volume ls` shows it.)
You can also download a JSON copy of the records from **More → Backup**.

## Run it locally (development)

Requires Node.js 22.13 or newer.

```powershell
npm install
Copy-Item .env.example .env   # then edit: APP_URL=http://localhost:3000, your email in ADMIN_EMAILS, SMTP blank
npm run dev
```

Open http://localhost:3000. With SMTP blank, the sign-in link is printed in the terminal.

## Security notes

- Sign-in links work once, expire after 15 minutes (7 days for invites), and only their hashes are stored.
- Opening a link shows a **Continue** button before signing in, so email security scanners that pre-open links
  can't use them up.
- Sessions are HttpOnly cookies, and they are `Secure` when `APP_URL` is https. Cross-site writes are rejected.
- Sign-in requests are rate-limited, and the response never reveals whether an email has an account.
- Uploaded files are only served to signed-in users allowed to see them, and they are sandboxed so they can't run scripts.
