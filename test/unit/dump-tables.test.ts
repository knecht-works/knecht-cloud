import { describe, expect, it } from 'vitest'
import { accountTables, classifyTables } from '#server/utils/dump-tables'
import { preselectedTables } from '#shared/utils/dump-tables'

const table = (name: string, columns: string[] = ['id'], bytes = 0, emails = false) => ({ name, columns, bytes, emails })
const scan = (...tables: ReturnType<typeof table>[]) => ({ tables, complete: true })

function grouped(framework: string | null, ...tables: ReturnType<typeof table>[]) {
  const result = classifyTables(framework, scan(...tables))
  return {
    ...Object.fromEntries(result.groups.map(g => [g.id, g.tables.map(t => t.name)])),
    accounts: result.accounts.map(t => t.name),
    other: result.other.map(t => t.name),
  }
}

describe('the tables a stack\'s own tools strip', () => {
  it('are found behind a configured table prefix', () => {
    expect(grouped('craftcms',
      table('craft_elements_sites'),
      table('craft_sessions'),
      table('craft_users', ['id', 'password']),
      table('craft_userpermissions_users'),
      table('craft_commerce_orders', ['id', 'email']),
      table('craft_entries'),
      table('sessions'),
    )).toEqual({
      customers: ['craft_commerce_orders'],
      logs: ['craft_sessions'],
      accounts: ['craft_userpermissions_users', 'craft_users'],
      other: ['craft_elements_sites', 'craft_entries', 'sessions'],
    })
  })

  it('follow the patterns of n98-magerun2 for Magento', () => {
    expect(grouped('magento2',
      table('core_config_data'),
      table('customer_entity', ['entity_id', 'email', 'password_hash']),
      table('customer_entity_varchar'),
      table('customer_group'),
      table('sales_order_item'),
      table('sequence_order_1'),
      table('quote_address', ['email']),
      table('report_viewed_product_index'),
      table('email_contact'),
      table('admin_user', ['user_id', 'password']),
      table('authorization_role'),
      table('catalog_product_entity'),
    )).toEqual({
      customers: ['customer_entity', 'customer_entity_varchar', 'quote_address', 'sales_order_item', 'sequence_order_1'],
      logs: ['email_contact', 'report_viewed_product_index'],
      accounts: ['admin_user', 'authorization_role'],
      other: ['catalog_product_entity', 'core_config_data', 'customer_group'],
    })
  })

  it('cover Shopware, where the customer table goes although it holds passwords', () => {
    expect(grouped('shopware6',
      table('customer', ['id', 'email', 'password']),
      table('order_customer', ['email']),
      table('cart'),
      table('log_entry'),
      table('user', ['id', 'password']),
      table('product'),
    )).toEqual({ customers: ['customer', 'order_customer'], logs: ['cart', 'log_entry'], accounts: ['user'], other: ['product'] })
  })

  it('cover Drupal in every version ddev names', () => {
    for (const framework of ['drupal', 'drupal11', 'drupal7']) {
      expect(grouped(framework,
        table('users_field_data', ['uid', 'mail', 'pass']),
        table('user__roles'),
        table('webform_submission_data'),
        table('cache_render'),
        table('watchdog'),
        table('node'),
      ), framework).toEqual({
        forms: ['webform_submission_data'],
        logs: ['cache_render', 'watchdog'],
        accounts: ['user__roles', 'users_field_data'],
        other: ['node'],
      })
    }
  })

  it('are preselected, unlike what the heuristic finds', () => {
    const result = classifyTables('drupal', scan(table('sessions'), table('webform_submission'), table('comment_field_data', ['cid', 'mail'])))
    expect(result.hasList).toBe(true)
    expect(preselectedTables(result)).toEqual(['webform_submission', 'sessions'])
  })

  it('are unknown for WordPress, which still keeps its account tables', () => {
    const result = classifyTables('wordpress', scan(table('wp_usermeta'), table('wp_users', ['ID', 'user_pass']), table('wp_comments', ['comment_author_email'])))
    expect(result.hasList).toBe(false)
    expect(result.accounts.map(t => t.name)).toEqual(['wp_usermeta', 'wp_users'])
    expect(preselectedTables(result)).toEqual([])
  })
})

describe('the heuristic for every other table', () => {
  it('keeps any table with a password column as accounts and says which column', () => {
    const result = classifyTables('laravel', scan(
      table('users', ['id', 'email', 'password']),
      table('members', ['id', 'passwordHash']),
      table('admins', ['id', 'encrypted_password']),
      table('password_reset_tokens', ['email', 'token']),
      table('settings', ['compass', 'passwordResetRequired']),
    ))
    expect(result.hasList).toBe(false)
    expect(result.accounts).toEqual([
      { name: 'admins', bytes: 0, reason: 'column encrypted_password' },
      { name: 'members', bytes: 0, reason: 'column passwordHash' },
      { name: 'users', bytes: 0, reason: 'column password' },
    ])
    expect(result.groups).toEqual([{ id: 'maybe', tables: [{ name: 'password_reset_tokens', bytes: 0, reason: 'column email' }] }])
    expect(result.other.map(t => t.name)).toEqual(['settings'])
  })

  it('names the columns or the rows that look like personal data, the largest table first', () => {
    const result = classifyTables(null, scan(
      table('newsletter', ['id', 'email'], 10),
      table('orders', ['id', 'billing_email', 'ipAddress', 'firstName', 'last_name', 'street'], 500),
      table('activity', ['id', 'remote_addr', 'zip', 'is_mobile', 'email_template_id'], 40),
      table('searchindex', ['keywords'], 300, true),
      table('pages', ['id', 'title', 'body'], 900),
    ))
    expect(result.groups).toEqual([{
      id: 'maybe',
      tables: [
        { name: 'orders', bytes: 500, reason: 'columns billing_email, ipAddress, firstName' },
        { name: 'searchindex', bytes: 300, reason: 'rows look like email addresses' },
        { name: 'activity', bytes: 40, reason: 'columns remote_addr, zip' },
        { name: 'newsletter', bytes: 10, reason: 'column email' },
      ],
    }])
    expect(result.other).toEqual([{ name: 'pages', bytes: 900 }])
  })

  it('passes on whether the dump was read to its end', () => {
    expect(classifyTables(null, { tables: [], complete: false })).toEqual({ complete: false, hasList: false, groups: [], accounts: [], other: [] })
  })
})

describe('accountTables', () => {
  it('names the stack\'s account tables and those with a password column', () => {
    const tables = [table('wp_usermeta'), table('wp_users', ['user_pass']), table('wp_posts'), table('members', ['pwd'])]
    expect([...accountTables('wordpress', tables)].sort()).toEqual(['members', 'wp_usermeta', 'wp_users'])
  })
})
