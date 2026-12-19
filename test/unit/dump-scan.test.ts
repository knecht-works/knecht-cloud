import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import AdmZip from 'adm-zip'
import { describe, expect, it } from 'vitest'
import { scanDump, statementSplitter, tableScanner, type DumpDialect } from '#server/utils/dump-scan'

const fixture = (name: string) => readFileSync(join(import.meta.dirname, '../fixtures/dumps', name))
const CHUNK_SIZES = [1, 2, 3, 7, 61, 1 << 20]

function statements(dialect: DumpDialect, input: Buffer | string, size = 1 << 20): string[] {
  const buffer = Buffer.from(input)
  const out: string[] = []
  const splitter = statementSplitter(dialect, (head, bytes) => {
    expect(bytes).toBeGreaterThanOrEqual(head.length)
    out.push(head.toString())
  })
  for (let i = 0; i < buffer.length; i += size) splitter.write(buffer.subarray(i, i + size))
  splitter.end()
  return out
}

function tables(dialect: DumpDialect, input: Buffer | string, size = 1 << 20) {
  const buffer = Buffer.from(input)
  const scanner = tableScanner(dialect)
  for (let i = 0; i < buffer.length; i += size) scanner.write(buffer.subarray(i, i + size))
  scanner.end()
  return scanner.tables()
}

function sameInEveryChunking(dialect: DumpDialect, input: Buffer | string): string[] {
  const whole = statements(dialect, input)
  for (const size of CHUNK_SIZES) expect(statements(dialect, input, size), `chunks of ${size}`).toEqual(whole)
  return whole
}

describe('the MySQL statement splitter', () => {
  it.each(['mysqldump-8.sql', 'mariadb-dump-11.sql', 'craft-backup.sql'])('finds every INSERT of %s whole, however the file is cut', (name) => {
    const sql = fixture(name)
    const inserts = sameInEveryChunking('mysql', sql).filter(s => s.startsWith('INSERT'))
    expect(inserts).toEqual(sql.toString().match(/^INSERT INTO [^]*?\);$/gm))
    expect(inserts.map(s => /`(\w+)`/.exec(s)![1])).toEqual(['entries', 'entry_meta'])
  })

  it('keeps rows on their own lines, raw line breaks and SQL inside values in one statement', () => {
    const pages = 'INSERT INTO `pages` (`id`, `body`) VALUES\n(1, \'How to: run\nINSERT INTO `customers` VALUES (9);\n-- not a comment; really\'),\n(2, \'it\'\'s \\\'quoted\\\'; /* still text */ # too\');'
    const customers = 'INSERT INTO `customers` VALUES\n(1, \'a@example.com\', \'ends with a backslash \\\\\');'
    expect(sameInEveryChunking('mysql', `-- export\n${pages}\n${customers}\n`)).toEqual([pages, customers])
  })

  it('follows DELIMITER, so a trigger body with semicolons is one statement', () => {
    const trigger = 'CREATE TRIGGER t AFTER INSERT ON `pages` FOR EACH ROW BEGIN\n  SET @n = 1;\n  INSERT INTO `customers` VALUES (NEW.id, \';\');\nEND$$'
    const sql = `DROP TABLE x;\nDELIMITER $$\n${trigger}\nDELIMITER ;\nREPLACE INTO \`pages\` VALUES (3);\n`
    expect(sameInEveryChunking('mysql', sql)).toEqual(['DROP TABLE x;', trigger, 'REPLACE INTO `pages` VALUES (3);'])
  })

  it('takes a delimiter of any length and one that holds the old one', () => {
    const sql = 'DELIMITER ;;\nSELECT 1; SELECT 2;;\nDELIMITER END_OF\nSELECT 3 END_OF\ndelimiter ;\nSELECT 4;'
    expect(sameInEveryChunking('mysql', sql)).toEqual(['SELECT 1; SELECT 2;;', 'SELECT 3 END_OF', 'SELECT 4;'])
  })

  it('leaves comments in front of a statement out and reads conditional comments as code', () => {
    const sql = '# a note; with a semicolon\n-- another; one\n/* and; a third */\n/*!40101 SET NAMES \'utf8;mb4\' */;\nSELECT 5--3, 1 -- trailing; note\n;\nSELECT \'x\' /* inline; */ ;'
    expect(sameInEveryChunking('mysql', sql)).toEqual([
      '/*!40101 SET NAMES \'utf8;mb4\' */;',
      'SELECT 5--3, 1 -- trailing; note\n;',
      'SELECT \'x\' /* inline; */ ;',
    ])
  })

  it('reports a last statement that has no delimiter', () => {
    expect(sameInEveryChunking('mysql', 'SELECT 1;\nSELECT 2')).toEqual(['SELECT 1;', 'SELECT 2'])
  })

  it('counts a statement of megabytes without keeping more than its head', () => {
    const insert = `INSERT INTO \`log\` VALUES ${Array.from({ length: 40_000 }, (_, i) => `(${i},'${'x'.repeat(40)}')`).join(',')};`
    const seen: { head: number, bytes: number }[] = []
    const splitter = statementSplitter('mysql', (head, bytes) => seen.push({ head: head.length, bytes }))
    const buffer = Buffer.from(`${insert}\nSELECT 1;`)
    for (let i = 0; i < buffer.length; i += 16_384) splitter.write(buffer.subarray(i, i + 16_384))
    splitter.end()
    expect(seen).toEqual([{ head: 64 * 1024, bytes: insert.length }, { head: 9, bytes: 9 }])
  })
})

describe('the PostgreSQL statement splitter', () => {
  it('reads the rows of a COPY as part of it, up to the end marker', () => {
    const sql = fixture('pg-dump-17.sql')
    const copies = sameInEveryChunking('postgres', sql).filter(s => s.startsWith('COPY'))
    expect(copies).toEqual(sql.toString().match(/^COPY [^]*?^\\\.\n/gm))
    expect(copies).toHaveLength(2)
  })

  it('skips the backslash commands of psql', () => {
    const all = statements('postgres', fixture('pg-dump-17.sql'))
    expect(all[0]).toBe('SET statement_timeout = 0;')
    expect(all.at(-1)).toMatch(/^ALTER TABLE ONLY public\.entry_meta\n {4}ADD CONSTRAINT entry_meta_entry_id_fkey/)
    expect(all.some(s => s.includes('restrict'))).toBe(false)
  })

  it('does not end a statement inside a dollar-quoted body, a string or a quoted name', () => {
    const fn = 'CREATE FUNCTION public.f() RETURNS trigger LANGUAGE plpgsql AS $_$\nBEGIN\n  PERFORM \'a;b\'; RETURN $1; -- $$ not a quote;\nEND;\n$_$;'
    const plain = 'INSERT INTO public."odd;name" VALUES (1, \'it\'\'s; a \\\', E\'esc\\\'aped; \', $$body; $x$ still$$, 5);'
    const comment = 'SELECT 1 /* outer; /* inner; */ still; */ + 2;'
    expect(sameInEveryChunking('postgres', `${fn}\n${plain}\n${comment}\n`)).toEqual([fn, plain, comment])
  })

  it('takes a row that only looks like the end marker as data', () => {
    const copy = 'COPY public.t (a) FROM stdin;\n\\.x\n\\\\.\nplain\n\\.\n'
    expect(sameInEveryChunking('postgres', `${copy}SELECT 1;\n`)).toEqual([copy, 'SELECT 1;'])
  })
})

describe('the tables of a dump', () => {
  const ENTRIES = ['id', 'title', 'body', 'created_at']
  const META = ['entry_id', 'meta_key', 'meta_value']

  it.each([
    ['mysqldump-8.sql', 'mysql'],
    ['mariadb-dump-11.sql', 'mysql'],
    ['craft-backup.sql', 'mysql'],
    ['pg-dump-17.sql', 'postgres'],
  ] as const)('are found in %s with their columns and the bytes of their rows', (name, dialect) => {
    const sql = fixture(name)
    const found = tables(dialect, sql)
    expect(found.map(t => [t.name, t.columns, t.emails])).toEqual([['entries', ENTRIES, false], ['entry_meta', META, false]])
    expect(found[0]!.bytes).toBeGreaterThan(found[1]!.bytes)
    expect(found[1]!.bytes).toBeGreaterThan(30)
    for (const size of CHUNK_SIZES) expect(tables(dialect, sql, size), `chunks of ${size}`).toEqual(found)
  })

  it('adds up every INSERT of a table and names the columns an INSERT lists', () => {
    const first = 'INSERT INTO `db`.`orders` (`id`, `billing_email`) VALUES (1,\'a@example.com\');'
    const second = 'insert  ignore into orders VALUES (2,\'b@example.com\');'
    const other = 'REPLACE INTO `plain` VALUES (1, \'no address here\');'
    expect(tables('mysql', [first, second, other].join('\n'))).toEqual([
      { name: 'orders', columns: ['id', 'billing_email'], bytes: first.length + second.length, emails: true },
      { name: 'plain', columns: [], bytes: other.length, emails: false },
    ])
  })

  it('lists a table without rows and leaves out keys, constraints and temporary tables', () => {
    const sql = 'CREATE TABLE IF NOT EXISTS `wp_users` (\n  `ID` bigint unsigned NOT NULL,\n  `user_pass` varchar(255) NOT NULL DEFAULT \'a,b)\',\n  `price` decimal(10,2) COMMENT \'net, not gross\',\n  PRIMARY KEY (`ID`),\n  KEY `k` (`user_pass`,`price`),\n  CONSTRAINT `c` CHECK (`price` > 0)\n) ENGINE=InnoDB;\nCREATE TEMPORARY TABLE `scratch` (`id` int);'
    expect(tables('mysql', sql)).toEqual([{ name: 'wp_users', columns: ['ID', 'user_pass', 'price'], bytes: 0, emails: false }])
  })

  it('names a PostgreSQL table with its schema unless that is public', () => {
    const sql = 'CREATE TABLE shop."Order Items" (\n    id integer NOT NULL,\n    "E-Mail" text DEFAULT \'\\\'::text\n);\nCREATE UNLOGGED TABLE public.cache (key text);\nCOPY shop."Order Items" (id, "E-Mail") FROM stdin;\n1\tkim@example.org\n\\.\nSET search_path = legacy, pg_catalog;\nINSERT INTO old VALUES (1);\n'
    expect(tables('postgres', sql)).toEqual([
      { name: 'shop.Order Items', columns: ['id', 'E-Mail'], bytes: 21, emails: true },
      { name: 'cache', columns: ['key'], bytes: 0, emails: false },
      { name: 'legacy.old', columns: [], bytes: 27, emails: false },
    ])
  })

  it('finds nothing in a file that is not a dump', () => {
    expect(tables('mysql', 'just some words; and more\n\'an open quote')).toEqual([])
    expect(tables('postgres', '\\connect db\n$$ never closed')).toEqual([])
  })
})

describe('scanDump', () => {
  const dir = mkdtempSync(join(tmpdir(), 'knecht-dump-scan-'))
  const file = (name: string, content: Buffer) => {
    const path = join(dir, name)
    writeFileSync(path, content)
    return path
  }

  it('reads plain, gzipped and zipped dumps alike', async () => {
    const sql = fixture('mariadb-dump-11.sql')
    const zip = new AdmZip()
    zip.addFile('__MACOSX/._dump.sql', Buffer.from('Mac OS X'))
    zip.addFile('dump.sql', sql)
    const plain = await scanDump(file('plain.sql', sql), 'mysql')
    expect(plain.complete).toBe(true)
    expect(plain.tables.map(t => t.name)).toEqual(['entries', 'entry_meta'])
    expect(await scanDump(file('packed.sql.gz', gzipSync(sql)), 'mysql')).toEqual(plain)
    expect(await scanDump(file('packed.zip', zip.toBuffer()), 'mysql')).toEqual(plain)
  })

  it('reports what it found in a file that breaks off instead of failing', async () => {
    const packed = gzipSync(fixture('mysqldump-8.sql'))
    const scan = await scanDump(file('cut.sql.gz', packed.subarray(0, packed.length - 300)), 'mysql')
    expect(scan.complete).toBe(false)
    expect(scan.tables.map(t => t.name)).toContain('entries')
  })

  it('reports no tables for a file it cannot open', async () => {
    expect(await scanDump(join(dir, 'missing.sql'), 'mysql')).toEqual({ tables: [], complete: false })
  })
})
