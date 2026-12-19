# Sample dumps

Real output of the tools they are named after, for `test/e2e/dump-import.test.ts`. All of them hold the same
two tables (`entries`, `entry_meta`) with umlauts, an emoji, quotes, a semicolon and comment look-alikes in the rows.

| File | Made with |
| --- | --- |
| `mysqldump-8.sql` | `mysqldump --no-tablespaces db` (MySQL 8.0) |
| `mariadb-dump-11.sql` | `mariadb-dump db` (MariaDB 11.4), starts with the sandbox line |
| `craft-backup.sql` | Craft's backup command on MySQL 8.0: `mysqldump --add-drop-table --comments --create-options --dump-date --no-autocommit --routines --default-character-set=utf8mb4 --set-charset --triggers --no-tablespaces --single-transaction`, once with `--no-data` and once with `--no-create-info` |
| `pg-dump-17.sql` | `pg_dump --no-owner db` (PostgreSQL 17) |

To make them again, load the tables into the official `mysql:8.0`, `mariadb:11.4` and `postgres:17` images and run the commands above.
