import { describe, expect, it } from 'vitest'
import { classifyTables } from '#server/utils/dump-tables'
import { formatRowBytes } from '#shared/utils/dump-tables'

const table = (name: string, columns: string[] = ['id'], bytes = 0, emails = false) => ({ name, columns, bytes, emails })
const scan = (...tables: ReturnType<typeof table>[]) => ({ tables, complete: true })

function grouped(...tables: ReturnType<typeof table>[]) {
  const result = classifyTables(scan(...tables))
  return {
    ...Object.fromEntries(result.groups.map(g => [g.id, g.tables.map(t => t.name)])),
    other: result.other.map(t => t.name),
  }
}

describe('classifyTables', () => {
  it('groups caches, queues, sessions and logs by table name without false positives', () => {
    expect(grouped(
      table('cache'),
      table('cache_locks'),
      table('craft_sessions', ['id', 'ip_address']),
      table('phpsessions'),
      table('failed_jobs'),
      table('job_batches'),
      table('message_queue_stats'),
      table('messenger_messages'),
      table('watchdog'),
      table('activity_log', ['id', 'ip']),
      table('public.sessions'),
      table('catalog_product_entity'),
      table('blog_posts'),
      table('changelog'),
      table('templates'),
      table('entries'),
    )).toEqual({
      ephemeral: [
        'activity_log',
        'cache',
        'cache_locks',
        'craft_sessions',
        'failed_jobs',
        'job_batches',
        'message_queue_stats',
        'messenger_messages',
        'phpsessions',
        'public.sessions',
        'watchdog',
      ],
      other: ['blog_posts', 'catalog_product_entity', 'changelog', 'entries', 'templates'],
    })
  })

  it('knows what drush, n98-magerun and Craft leave out of a dump', () => {
    expect(grouped(
      table('cachetags'),
      table('semaphore'),
      table('flood'),
      table('batch'),
      table('key_value_expire'),
      table('accesslog'),
      table('lock_keys'),
      table('customer_visitor'),
      table('password_reset_tokens', ['email', 'token']),
      table('catalog_product_index_price_idx'),
      table('craft_resourcepaths'),
      table('craft_assetindexdata'),
      table('craft_imagetransformindex'),
      table('craft_templatecaches'),
      table('block_content'),
      table('key_value'),
      table('sales_order_status_history'),
    )).toEqual({
      ephemeral: [
        'accesslog',
        'batch',
        'cachetags',
        'catalog_product_index_price_idx',
        'craft_assetindexdata',
        'craft_imagetransformindex',
        'craft_resourcepaths',
        'craft_templatecaches',
        'customer_visitor',
        'flood',
        'key_value_expire',
        'lock_keys',
        'password_reset_tokens',
        'semaphore',
      ],
      other: ['block_content', 'key_value', 'sales_order_status_history'],
    })
  })

  it('finds personal columns in English and German, but not their look-alikes', () => {
    const personal = [
      'username', 'nickname', 'fname', 'gender', 'nationality', 'phone_no', 'cellphone', 'tel', 'ipv6', 'po_box',
      'bic', 'bank_account', 'cc_last_4', 'cc_number_enc', 'credit_card_number', 'cvv', 'ssn', 'social_security_number',
      'passport_number', 'national_id', 'taxvat', 'vat_id', 'tax_number',
      'Vorname', 'Nachname', 'Straße', 'strasse', 'hausnummer', 'PLZ', 'adresse', 'telefonnummer', 'handy', 'mobil_nr',
      'geburtsdatum', 'geschlecht', 'steuernummer', 'ust_id',
    ]
    const harmless = ['hotel', 'public', 'is_mobile', 'product_name', 'store_name', 'block', 'automobil', 'sport']
    const result = classifyTables(scan(...[...personal, ...harmless].map(column => table(`t_${column}`, [column]))))
    expect(result.groups[0]!.tables.map(t => t.name).sort()).toEqual(personal.map(c => `t_${c}`).sort())
    expect(result.other.map(t => t.name).sort()).toEqual(harmless.map(c => `t_${c}`).sort())
  })

  it('groups tables with personal or password columns or email rows, largest first', () => {
    const result = classifyTables(scan(
      table('newsletter', ['id', 'email'], 10),
      table('orders', ['id', 'billing_email', 'ipAddress', 'firstName', 'last_name', 'street'], 500),
      table('members', ['id', 'passwordHash'], 200),
      table('admins', ['id', 'encrypted_password'], 150),
      table('activity', ['id', 'remote_addr', 'zip', 'is_mobile', 'email_template_id'], 40),
      table('searchindex', ['keywords'], 300, true),
      table('settings', ['compass', 'passwordResetRequired'], 50),
      table('pages', ['id', 'title', 'body'], 900),
    ))
    expect(result.groups).toEqual([{
      id: 'personal',
      tables: [
        { name: 'orders', bytes: 500, reason: 'columns billing_email, ipAddress, firstName' },
        { name: 'searchindex', bytes: 300, reason: 'rows look like email addresses' },
        { name: 'members', bytes: 200, reason: 'column passwordHash' },
        { name: 'admins', bytes: 150, reason: 'column encrypted_password' },
        { name: 'activity', bytes: 40, reason: 'columns remote_addr, zip' },
        { name: 'newsletter', bytes: 10, reason: 'column email' },
      ],
    }])
    expect(result.other).toEqual([
      { name: 'pages', bytes: 900 },
      { name: 'settings', bytes: 50 },
    ])
  })

  it('keeps ephemeral tables before personal data in group order', () => {
    const result = classifyTables(scan(
      table('users', ['id', 'email', 'password']),
      table('sessions', ['id', 'ip_address']),
      table('posts'),
    ))
    expect(result.groups.map(g => g.id)).toEqual(['ephemeral', 'personal'])
    expect(result.groups[0]!.tables.map(t => t.name)).toEqual(['sessions'])
    expect(result.groups[1]!.tables.map(t => t.name)).toEqual(['users'])
    expect(result.other.map(t => t.name)).toEqual(['posts'])
  })

  it('passes on whether the dump was read to its end', () => {
    expect(classifyTables({ tables: [], complete: false })).toEqual({ complete: false, groups: [], other: [] })
  })
})

describe('formatRowBytes', () => {
  it('tells an empty table and one below 1 KB apart', () => {
    expect([0, 343, 2048].map(formatRowBytes)).toEqual(['Empty', '< 1 KB', '2 KB'])
  })
})
