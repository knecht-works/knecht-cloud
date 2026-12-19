import { readDump } from '#server/utils/dump'

export type DumpDialect = 'mysql' | 'postgres'

export interface ScannedTable {
  name: string
  columns: string[]
  bytes: number
  emails: boolean
}

export interface DumpScan {
  tables: ScannedTable[]
  /** False when the file broke off or could not be read to its end. */
  complete: boolean
}

type OnStatement = (head: Buffer, bytes: number) => void

export interface StatementSplitter {
  write: (chunk: Buffer) => void
  end: () => void
}

// A CREATE TABLE has to fit, an INSERT of a megabyte must not be kept.
const HEAD_BYTES = 64 * 1024
const INTRO_BYTES = 4096
const SAMPLE_CHARS = 4096

const CODE = 0
const STRING = 1
const LINE_COMMENT = 2
const BLOCK_COMMENT = 3
const DASHES = 4
const SLASH_STAR = 5
const IDENTIFIER = 6
const DOLLAR_TAG = 7
const DOLLAR_BODY = 8
const COPY_DATA = 9
const META_COMMAND = 10

class Statement {
  open = false
  private start = 0
  private seen = 0
  private held: Buffer[] = []
  private heldBytes = 0

  constructor(private readonly onStatement: OnStatement) {}

  begin(at: number): void {
    this.open = true
    this.start = at
    this.seen = 0
    this.held = []
    this.heldBytes = 0
  }

  head(chunk: Buffer, end: number): Buffer {
    const rest = chunk.subarray(this.start, Math.max(this.start, Math.min(end, this.start + HEAD_BYTES - this.heldBytes)))
    return this.held.length ? Buffer.concat([...this.held, rest]) : rest
  }

  finish(chunk: Buffer, end: number): void {
    this.onStatement(this.head(chunk, end), this.seen + end - this.start)
    this.drop()
  }

  drop(): void {
    this.open = false
    this.held = []
  }

  carry(chunk: Buffer): void {
    if (!this.open) return
    if (this.heldBytes < HEAD_BYTES) {
      const part = chunk.subarray(this.start, Math.min(chunk.length, this.start + HEAD_BYTES - this.heldBytes))
      this.held.push(part)
      this.heldBytes += part.length
    }
    this.seen += chunk.length - this.start
    this.start = 0
  }

  flush(): void {
    if (this.open) this.onStatement(Buffer.concat(this.held), this.seen)
    this.drop()
  }
}

const DELIMITER_WORD = /^delimiter[ \t]$/i
const DELIMITER_LINE = /^delimiter[ \t]+(\S+)/i

// Splits as the mysql client does: quotes with backslash escapes, the three comment forms, and DELIMITER.
// Not covered: dumps made under NO_BACKSLASH_ESCAPES.
function mysqlSplitter(onStatement: OnStatement): StatementSplitter {
  const statement = new Statement(onStatement)
  let mode = CODE
  let quote = 0
  let escaped = false
  let star = false
  let prev = 0
  let lead = 0
  let maybeDelimiter = false
  let delimiter = [59]
  let matched = 0

  return {
    write(chunk) {
      for (let i = 0; i < chunk.length; i++) {
        const c = chunk[i]!
        if (mode === STRING) {
          if (escaped) escaped = false
          else if (c === 92 && quote !== 96) escaped = true
          else if (c === quote) mode = CODE
          continue
        }
        if (mode === LINE_COMMENT) {
          if (c === 10) mode = CODE
          continue
        }
        if (mode === BLOCK_COMMENT) {
          if (c === 47 && star) mode = CODE
          star = c === 42
          continue
        }
        if (mode === DASHES) {
          // Only a comment when whitespace follows: `5--3` is arithmetic.
          if (c <= 32) {
            mode = c === 10 ? CODE : LINE_COMMENT
            if (lead === 2) statement.drop()
            continue
          }
          mode = CODE
        }
        else if (mode === SLASH_STAR) {
          // The client reads `/*!` and `/*+` as code, so their quotes and delimiters count.
          if (c === 33 || c === 43) {
            mode = CODE
          }
          else {
            mode = BLOCK_COMMENT
            star = c === 42
            if (lead === 2) statement.drop()
          }
          continue
        }

        if (!statement.open) {
          if (c <= 32) continue
          statement.begin(i)
          lead = 0
          prev = 0
          matched = 0
          maybeDelimiter = c === 68 || c === 100
        }
        if (lead < 11) lead++
        if (c === 39 || c === 34 || c === 96) {
          mode = STRING
          quote = c
          prev = 0
          matched = 0
          continue
        }
        if (c === 35) {
          mode = LINE_COMMENT
          if (lead === 1) statement.drop()
          prev = 0
          matched = 0
          continue
        }
        if (c === 45 && prev === 45) {
          mode = DASHES
          prev = 0
          continue
        }
        if (c === 42 && prev === 47) {
          mode = SLASH_STAR
          prev = 0
          continue
        }
        if (maybeDelimiter) {
          if (lead === 10) {
            maybeDelimiter = DELIMITER_WORD.test(statement.head(chunk, i + 1).toString('latin1', 0, 10))
          }
          else if (c === 10) {
            maybeDelimiter = false
            if (lead > 10) {
              const word = DELIMITER_LINE.exec(statement.head(chunk, i).toString('latin1'))?.[1]
              if (word) delimiter = [...Buffer.from(word, 'latin1')]
              statement.drop()
              matched = 0
              prev = 0
              continue
            }
          }
        }
        if (c === delimiter[matched]) {
          if (++matched === delimiter.length) {
            matched = 0
            // Inside a DELIMITER line the old delimiter may be part of the new one.
            if (!(maybeDelimiter && lead > 10)) {
              statement.finish(chunk, i + 1)
              prev = 0
              continue
            }
          }
        }
        else {
          matched = c === delimiter[0] ? 1 : 0
        }
        prev = c
      }
      statement.carry(chunk)
    },
    end: () => statement.flush(),
  }
}

const COPY_FROM_STDIN = /^COPY\s[\s\S]*?\sFROM\s+STDIN\b/i

function identifierByte(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c >= 128
}

// As psql reads a pg_dump: no backslash escapes outside E'' strings, dollar-quoted bodies, nested block comments,
// COPY data up to a line `\.` and backslash commands that end with their line.
function postgresSplitter(onStatement: OnStatement): StatementSplitter {
  const statement = new Statement(onStatement)
  let mode = CODE
  let escapes = false
  let escaped = false
  let depth = 0
  let star = false
  let slash = false
  let prev = 0
  let lead = 0
  let maybeCopy = false
  let tag: number[] = []
  let closer: number[] = []
  let matched = 0
  let lineLength = 0
  let line0 = 0
  let line1 = 0
  let line2 = 0

  return {
    write(chunk) {
      for (let i = 0; i < chunk.length; i++) {
        const c = chunk[i]!
        if (mode === COPY_DATA) {
          if (c === 10) {
            const end = line0 === 92 && line1 === 46 && (lineLength === 2 || (lineLength === 3 && line2 === 13))
            lineLength = 0
            if (end) {
              statement.finish(chunk, i + 1)
              mode = CODE
            }
          }
          else if (lineLength === 0) {
            line0 = c
            lineLength = 1
          }
          else if (lineLength === 1) {
            line1 = c
            lineLength = 2
          }
          else if (lineLength === 2) {
            line2 = c
            lineLength = 3
          }
          else {
            lineLength = 4
            const newline = chunk.indexOf(10, i)
            if (newline === -1) break
            i = newline - 1
          }
          continue
        }
        if (mode === STRING) {
          if (escaped) escaped = false
          else if (c === 92 && escapes) escaped = true
          else if (c === 39) mode = CODE
          continue
        }
        if (mode === IDENTIFIER) {
          if (c === 34) mode = CODE
          continue
        }
        if (mode === LINE_COMMENT || mode === META_COMMAND) {
          if (c === 10) mode = CODE
          continue
        }
        if (mode === BLOCK_COMMENT) {
          if (c === 47 && star) {
            if (--depth === 0) mode = CODE
            star = false
          }
          else if (c === 42 && slash) {
            depth++
            slash = false
          }
          else {
            star = c === 42
            slash = c === 47
          }
          continue
        }
        if (mode === DOLLAR_BODY) {
          if (c === closer[matched]) {
            if (++matched === closer.length) mode = CODE
          }
          else {
            matched = c === 36 ? 1 : 0
          }
          continue
        }
        if (mode === DOLLAR_TAG) {
          if (c === 36) {
            closer = [36, ...tag, 36]
            matched = 0
            mode = DOLLAR_BODY
            continue
          }
          if (tag.length < 64 && identifierByte(c) && !(tag.length === 0 && c >= 48 && c <= 57)) {
            tag.push(c)
            continue
          }
          // `$1` or a lone dollar sign: no quote after all.
          mode = CODE
        }

        if (!statement.open) {
          if (c <= 32) continue
          if (c === 92) {
            mode = META_COMMAND
            continue
          }
          statement.begin(i)
          lead = 0
          prev = 0
          maybeCopy = c === 67 || c === 99
        }
        if (lead < 3) lead++
        if (c === 39) {
          mode = STRING
          escapes = prev === 69 || prev === 101
          escaped = false
          prev = 0
          continue
        }
        if (c === 34) {
          mode = IDENTIFIER
          prev = 0
          continue
        }
        if (c === 45 && prev === 45) {
          mode = LINE_COMMENT
          if (lead === 2) statement.drop()
          prev = 0
          continue
        }
        if (c === 42 && prev === 47) {
          mode = BLOCK_COMMENT
          depth = 1
          star = false
          slash = false
          if (lead === 2) statement.drop()
          prev = 0
          continue
        }
        if (c === 36 && !identifierByte(prev)) {
          mode = DOLLAR_TAG
          tag = []
          prev = 0
          continue
        }
        if (c === 59) {
          if (maybeCopy && COPY_FROM_STDIN.test(statement.head(chunk, i + 1).toString('latin1', 0, INTRO_BYTES))) {
            // The rows belong to the statement: it ends with them.
            mode = COPY_DATA
            lineLength = 4
          }
          else {
            statement.finish(chunk, i + 1)
          }
          prev = 0
          continue
        }
        prev = c
      }
      statement.carry(chunk)
    },
    end: () => statement.flush(),
  }
}

/** Reports every statement with its first bytes and its full length, however the input is cut into chunks. */
export function statementSplitter(dialect: DumpDialect, onStatement: OnStatement): StatementSplitter {
  return dialect === 'postgres' ? postgresSplitter(onStatement) : mysqlSplitter(onStatement)
}

const NAME = '(?:`(?:[^`]|``)+`|"(?:[^"]|"")+"|[\\w$\\u0080-\\uffff]+)'
const TABLE = `(${NAME})(?:\\s*\\.\\s*(${NAME}))?`
const CREATE_TABLE = new RegExp(`^CREATE\\s+(?:UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${TABLE}\\s*\\(`, 'i')
const INSERT = new RegExp(`^(?:INSERT|REPLACE)\\s+(?:(?:LOW_PRIORITY|DELAYED|HIGH_PRIORITY|IGNORE)\\s+)*INTO\\s+${TABLE}\\s*(?:\\(([^)]*)\\))?`, 'i')
const COPY = new RegExp(`^COPY\\s+${TABLE}\\s*(?:\\(([^)]*)\\))?\\s+FROM\\s+STDIN[^\\n]*\\n?`, 'i')
const SEARCH_PATH = new RegExp(`^SET\\s+search_path\\s*(?:=|TO)\\s*(${NAME})`, 'i')
const COLUMN = new RegExp(`^\\s*(${NAME})`)
const NOT_A_COLUMN = {
  mysql: /^(?:PRIMARY|UNIQUE|KEY|INDEX|FULLTEXT|SPATIAL|CONSTRAINT|FOREIGN|CHECK|PERIOD)$/i,
  postgres: /^(?:PRIMARY|UNIQUE|CONSTRAINT|FOREIGN|CHECK|EXCLUDE|LIKE)$/i,
}
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/

function unquote(name: string, dialect: DumpDialect): string {
  if (name.startsWith('`')) return name.slice(1, -1).replaceAll('``', '`')
  if (name.startsWith('"')) return name.slice(1, -1).replaceAll('""', '"')
  return dialect === 'postgres' ? name.toLowerCase() : name
}

function columnsOf(sql: string, from: number, dialect: DumpDialect): string[] {
  const columns: string[] = []
  let start = from
  const take = (end: number) => {
    const name = COLUMN.exec(sql.slice(start, end))?.[1]
    if (name && !NOT_A_COLUMN[dialect].test(name)) columns.push(unquote(name, dialect))
  }
  let depth = 0
  let quote = ''
  for (let i = from; i < sql.length; i++) {
    const ch = sql[i]!
    if (quote) {
      if (ch === '\\' && quote === '\'' && dialect === 'mysql') i++
      else if (ch === quote) quote = ''
    }
    else if (ch === '`' || ch === '"' || ch === '\'') {
      quote = ch
    }
    else if (ch === '(') {
      depth++
    }
    else if (ch === ')') {
      if (depth-- === 0) {
        take(i)
        return columns
      }
    }
    else if (ch === ',' && depth === 0) {
      take(i)
      start = i + 1
    }
  }
  return columns
}

interface Found {
  columns: string[]
  bytes: number
  sample: string
}

/** Collects the tables a dump creates or fills, with their columns, the bytes of their rows and a look at the first rows. */
export function tableScanner(dialect: DumpDialect): StatementSplitter & { tables: () => ScannedTable[] } {
  const found = new Map<string, Found>()
  let schema = 'public'

  function table(first: string, second: string | undefined): Found {
    const last = unquote(second ?? first, dialect)
    const qualifier = dialect === 'postgres' ? (second ? unquote(first, dialect) : schema) : 'public'
    const name = qualifier === 'public' ? last : `${qualifier}.${last}`
    let entry = found.get(name)
    if (!entry) found.set(name, entry = { columns: [], bytes: 0, sample: '' })
    return entry
  }

  function rows(entry: Found, bytes: number, columns: string | undefined, sample: string): void {
    entry.bytes += bytes
    if (!entry.columns.length && columns) entry.columns = columnsOf(`${columns})`, 0, dialect)
    if (entry.sample.length < SAMPLE_CHARS) entry.sample += sample.slice(0, SAMPLE_CHARS - entry.sample.length)
  }

  const splitter = statementSplitter(dialect, (head, bytes) => {
    const first = head[0]! | 32
    if (first === 105 || first === 114) {
      const intro = head.toString('utf8', 0, INTRO_BYTES)
      const m = INSERT.exec(intro)
      if (m) rows(table(m[1]!, m[2]), bytes, m[3], intro.slice(m[0].length))
    }
    else if (first === 99) {
      const text = head.toString('utf8')
      const create = CREATE_TABLE.exec(text)
      if (create) {
        table(create[1]!, create[2]).columns = columnsOf(text, create[0].length, dialect)
        return
      }
      const copy = dialect === 'postgres' ? COPY.exec(text) : null
      if (copy) rows(table(copy[1]!, copy[2]), bytes - Buffer.byteLength(copy[0]), copy[3], text.slice(copy[0].length))
    }
    else if (first === 115 && dialect === 'postgres') {
      const path = SEARCH_PATH.exec(head.toString('utf8', 0, 256))?.[1]
      if (path) schema = unquote(path, dialect)
    }
  })

  return {
    ...splitter,
    tables: () => [...found].map(([name, { columns, bytes, sample }]) => ({ name, columns, bytes, emails: EMAIL.test(sample) })),
  }
}

/** Never fails on what the file holds: a dump that cannot be read to its end reports what was found until there. */
export async function scanDump(file: string, dialect: DumpDialect, signal?: AbortSignal): Promise<DumpScan> {
  const scanner = tableScanner(dialect)
  let complete = true
  try {
    for await (const chunk of await readDump(file)) {
      if (signal?.aborted) break
      scanner.write(chunk as Buffer)
    }
    scanner.end()
  }
  catch {
    complete = false
  }
  return { tables: scanner.tables(), complete }
}
