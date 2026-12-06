# ADR-0292: The nightly backup leaves the box for the owner's Google Drive, encrypted

|            |                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------- |
| Status     | Accepted                                                                                     |
| Date       | 2026-12-07                                                                                   |
| Deciders   | Owner (2026-12-07, «Server өөрөө google drive илгээдэг байх хэрэгтэй», «Эхлүүлэх»), Claude   |
| Relates    | ADR-0186 #7 (the store's backups), ADR-0188 (the Cloudflare tunnel), ADR-0195 (the watchman) |

## Context

Bto went into real use on 2026-12-07. Every night's backup (`backup.sh`, 02:30) stayed on the
server's single disk: no USB disk was ever mounted and nobody pulled the copy to another PC (the
security review of 2026-12-03). The owner asked that a lost server, with everything on it, be
rebuilt on a new PC from GitHub (the program) and Google Drive (the data), and that the server send
the backup to Google Drive by itself. The repository is public, so no secret may live there.

## Decision

1. **After the night's backup, the server copies it to the owner's Google Drive** with rclone
   (`deploy/store/offsite.sh push`, called by `backup.sh`): the night's folder (centre and edge
   dumps, the roles, the row counts, `store.env`, `edge.env`, the Cloudflare tunnel's files, the
   commit) under `daily/<night>`, and the uploaded files under `storage` with `copy`, never `sync`
   (a file lost on the box is never removed from the Drive). Nights older than
   `OFFSITE_KEEP_DAYS` (30) are removed, the newest always stays; removed files sit 30 more days in
   the Drive's trash.
2. **Encrypted on the box** (rclone `crypt`, names and contents) with a password made at setup,
   shown once to the owner to keep on paper and typed back to prove it was written down. Google and
   anyone signed in to the Drive see only scrambled names.
3. **The Google sign-in is the owner's, once, from a browser on their PC** through an SSH tunnel to
   the box (`ssh -t -L 53682:127.0.0.1:53682 … offsite.sh setup`); scope `drive.file`, so rclone
   sees only the files it wrote. The token and the obscured password live in
   `/etc/bto/rclone.conf` (root, 600), never in the backup or the repository.
4. **A failed upload marks the night FAILED** in `last-run.txt`, so the watchman tells the owner's
   Telegram; the copy on the box is whole. On the 1st of each month the newest night is fetched back
   from the Drive and restored into the scratch database by `restore-drill.sh`
   (`offsite.sh verify`).
5. **A new PC is rebuilt by one script**, `deploy/store/restore-from-drive.sh`: Docker, the Google
   sign-in, the password from paper, the newest night and the files, the settings, the night's
   version built and its databases restored, then the current main, the till server, the Cloudflare
   tunnel, the backup and auto-deploy timers. It refuses a PC where Bto's database already exists.
6. `backup.sh` now also keeps the Cloudflare tunnel's files (`cloudflared.tgz`) and writes
   `commit.txt` (root reading another user's checkout needed `safe.directory`).

## Consequences

- At most one day of typing is lost with the server (the nights are at 02:30).
- The password on paper is the only key: lost, the Drive's copies are unreadable and the box's own
  copies are all that is left. The owner's Google account needs two-step sign-in, since whoever
  holds it can delete the copies (the trash keeps them 30 days).
- The Drive's free 15 GB holds the nights and the files for now; `offsite.sh status` shows the use.
- PosAPI keeps its own data on its own PC and is not part of this backup.
