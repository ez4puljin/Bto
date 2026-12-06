# ADR-0295: Every change of the centre's database reaches the Drive within minutes

|            |                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------- |
| Status     | Accepted                                                                                          |
| Date       | 2026-12-07                                                                                        |
| Deciders   | Owner (2026-12-07, «Ямар нэг өгөгдөл өөрчлөлт орох бүрт google drive дээр өөрчлөгдөж байхаар», «систем зогсдоггүй байхаар»), Claude |
| Extends    | ADR-0292 (the nightly backup to the owner's Google Drive)                                         |

## Context

ADR-0292 sends one dump a night: a lost server loses the day's typing. The owner asked for every
change to reach Google Drive, and for files already there not to be sent again. Google Drive holds
files; it cannot take a database stream. PostgreSQL already writes every change into its WAL.

## Decision

1. **WAL archiving on the centre's PostgreSQL** (`docker-compose.store.yml`): `archive_mode=on`,
   `archive_timeout=300` (a segment is closed at least every 5 minutes when anything changed), and
   an `archive_command` that gzips each finished segment into `wal-archive` inside the data volume
   (beside `PGDATA`, never in it).
2. **`offsite.sh wal`, every minute** (timer `bto-wal-push`, root, installed by
   `install-backup-timer.sh` and by the night's `backup.sh` when missing) moves the files to the
   Drive under `wal/`, encrypted like the nights; `/var/lib/bto/wal-push.txt` records the round and
   the watchman tells Telegram when it failed or is 30 minutes old.
3. **A physical base each Sunday** (and on the first night with none): `offsite.sh base`
   (`pg_basebackup -Ft -z -X none`) under `base/<stamp>`; the newest two are kept and WAL older than
   the oldest kept base is removed.
4. **Restore**: `restore-from-drive.sh` takes the newest base and every WAL file
   (`offsite.sh fetch-pitr`), lays the base over the new PC's empty cluster (`pitr-prepare.sh` in a
   throwaway container), lets PostgreSQL replay to the last file and open, then runs the current
   main. Without a base it falls back to the night's dump. The edge (the tills) still comes back
   from the night's dump; the tills resend what the centre lacks.
5. The nightly dumps of ADR-0292 stay: 30 days of history, and the monthly restore check.

## Consequences

- A lost server loses at most the last 5 minutes (plus what the last minute's push had not sent).
- Switching archiving on restarts PostgreSQL once (10–20 seconds); the update is merged at night.
- A segment that is closed by the timeout is mostly empty and gzips to a few kilobytes; the base is
  about the database's size, once a week.
- Rehearsed 2026-12-07 with `postgres:18` in Docker: base, rows written after it, WAL pushed through
  rclone crypt, fetched, replayed into a fresh cluster: every row back.
