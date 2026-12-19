import type { DumpTable, DumpTableGroupId, DumpTables } from '#shared/utils/dump-tables'
import { DUMP_TABLE_GROUPS } from '#shared/utils/dump-tables'

type StackGroup = 'accounts' | 'forms' | 'customers' | 'logs'

interface Stack extends Partial<Record<StackGroup, string>> {
  /** A table every install has: what precedes it in a dump is the configured table prefix. */
  anchor?: string
}

// Only what a stack's own tooling strips, sanitizes or defines as its accounts: a table that is merely
// likely to hold personal data stays with the heuristic, where nothing is preselected.
const STACKS: Record<string, Stack> = {
  craftcms: {
    anchor: 'elements_sites',
    accounts: 'users usergroups usergroups_users userpermissions userpermissions_usergroups userpermissions_users userpreferences',
    customers: 'commerce_orders commerce_subscriptions commerce_paymentsources commerce_customer_discountuses commerce_email_discountuses',
    logs: 'assetindexdata cache imagetransformindex resourcepaths phpsessions sessions',
  },
  drupal: {
    anchor: 'users_field_data',
    accounts: 'users users_field_data users_data user__*',
    forms: 'webform_submission webform_submission_data webform_submission_log',
    logs: 'sessions cache cache_* history search_* watchdog',
  },
  magento2: {
    anchor: 'core_config_data',
    accounts: 'admin* authorization_role authorization_rule ui_bookmark',
    customers: `
      customer_address* customer_entity customer_entity_* customer_grid_flat customer_log customer_visitor
      newsletter_subscriber product_alert* vault_payment_token vault_payment_token_* wishlist wishlist_*
      company company_* magento_giftcardaccount magento_customerbalance magento_customerbalance_history
      magento_customersegment_customer magento_reward magento_reward_history
      sales_order sales_order_address sales_order_aggregated_created sales_order_aggregated_updated sales_order_grid
      sales_order_item sales_order_payment sales_order_status_history sales_order_tax sales_order_tax_item sequence_order_*
      sales_invoice sales_invoice_* sales_invoiced_* sequence_invoice_*
      sales_shipment sales_shipment_* sales_shipping_* sequence_shipment_*
      sales_creditmemo sales_creditmemo_* sequence_creditmemo_*
      sales_recurring_* sales_refunded_* sales_payment_* enterprise_sales_* enterprise_customer_sales_* sales_bestsellers_*
      magento_customercustomattributes_sales_flat_* inventory_reservation
      paypal_billing_agreement* paypal_payment_transaction paypal_settlement_report*
      magento_rma magento_rma_grid magento_rma_status_history magento_rma_shipping_label magento_rma_item_entity sequence_rma_item_*
      magento_sales_order_grid_archive magento_sales_creditmemo_grid_archive magento_sales_invoice_grid_archive
      magento_sales_shipment_grid_archive
      negotiable_quote negotiable_quote_* quote quote_* klarna_* mailchimp_*`,
    logs: `
      log_url log_url_info log_visitor log_visitor_info log_visitor_online report_event report_compared_product_index
      report_viewed_* session persistent_session magento_logging_event magento_logging_event_changes
      email_abandoned_cart email_automation email_campaign email_catalog email_contact email_contact_consent
      email_coupon_attribute email_failed_auth email_importer email_order email_review email_rules email_wishlist`,
  },
  magento: {
    anchor: 'core_config_data',
    accounts: 'admin*',
    customers: `
      customer_address* customer_entity* wishlist*
      sales_order_aggregated* sales_order_tax* sales_flat* sales_recurring_* sales_refunded_* sales_payment_*
      enterprise_sales_* enterprise_customer_sales_* sales_bestsellers_* salesrule_coupon_usage salesrule_customer
      newsletter_problem newsletter_queue* newsletter_subscriber`,
    logs: `
      log_url log_url_info log_visitor log_visitor_info log_visitor_online report_event report_compared_product_index
      report_viewed_* dataflow_batch dataflow_batch_export dataflow_batch_import dataflow_import_data dataflow_session
      importexport_importdata core_session core_email_queue*`,
  },
  shopware6: {
    accounts: 'user',
    customers: `
      customer customer_address customer_tag customer_wishlist customer_wishlist_product document document_file
      newsletter_recipient newsletter_recipient_tag order order_address order_customer order_delivery
      order_delivery_position order_line_item order_line_item_download order_tag order_transaction
      order_transaction_capture order_transaction_capture_refund order_transaction_capture_refund_position
      product_review promotion_persona_customer sales_channel_api_context sales_channel_tracking_customer
      sales_channel_tracking_order state_machine_history swag_paypal_order_transactions
      swag_paypal_transaction_report swag_paypal_vault_token swag_paypal_vault_token_mapping`,
    logs: `
      cart customer_recovery dead_message enqueue messenger_messages import_export_log increment
      elasticsearch_index_task log_entry message_queue_stats notification payment_token refresh_token
      version version_commit version_commit_data webhook_event_log webhook_delivery webhook_stream`,
  },
  wordpress: {
    anchor: 'usermeta',
    accounts: 'users usermeta',
  },
}

const STACK_GROUPS: StackGroup[] = ['accounts', 'forms', 'customers', 'logs']

function stackOf(framework: string | null): Stack | undefined {
  if (!framework) return undefined
  const id = framework.toLowerCase()
  return STACKS[id] ?? (id.startsWith('drupal') ? STACKS.drupal : undefined)
}

function globs(list: string): RegExp {
  const alternatives = list.trim().split(/\s+/).map(glob => glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*'))
  return new RegExp(`^(?:${alternatives.join('|')})$`, 'i')
}

function stackGroups(framework: string | null, names: string[]): (name: string) => StackGroup | null {
  const stack = stackOf(framework)
  if (!stack) return () => null
  const anchor = stack.anchor
  const prefix = anchor
    ? names.filter(n => n.toLowerCase().endsWith(anchor)).map(n => n.slice(0, n.length - anchor.length)).sort((a, b) => a.length - b.length)[0] ?? ''
    : ''
  const patterns = STACK_GROUPS.flatMap(group => stack[group] ? [{ group, pattern: globs(stack[group]) }] : [])
  return (name) => {
    if (!name.startsWith(prefix)) return null
    const bare = name.slice(prefix.length)
    return patterns.find(p => p.pattern.test(bare))?.group ?? null
  }
}

const PASSWORD_COLUMN = /(?:^|_)(?:pass|passwd|password|pwd)(?:_?(?:hash|digest))?$/
const PERSONAL_COLUMN = new RegExp(`(?:^|_)(?:${[
  'e?mail(?:_?address)?',
  '(?:tele)?phone(?:_?number)?',
  'mobile_?(?:phone|number)',
  'fax',
  'ip(?:_?address)?',
  'remote_?addr(?:ess)?',
  '(?:first|last|sur|full|given|family|middle)_?name',
  'street',
  'address(?:_?(?:line)?_?[0-9])?',
  'zip(?:_?code)?',
  'post(?:al)?_?code',
  'iban',
  'birth_?(?:day|date)',
  'date_?of_?birth',
  'dob',
].join('|')})$`)

const snakeCase = (column: string) => column.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()

interface ClassifiedTable {
  name: string
  columns: string[]
  emails?: boolean
}

type Group = StackGroup | 'maybe' | 'other'

function classifier(framework: string | null, tables: ClassifiedTable[]): (table: ClassifiedTable) => { group: Group, reason?: string } {
  const listed = stackGroups(framework, tables.map(t => t.name))
  return (table) => {
    // A stack's own list wins over the columns: Magento strips customer_entity although it holds password hashes.
    const group = listed(table.name)
    if (group) return { group }
    const password = table.columns.find(c => PASSWORD_COLUMN.test(snakeCase(c)))
    if (password) return { group: 'accounts', reason: `column ${password}` }
    const personal = table.columns.filter(c => PERSONAL_COLUMN.test(snakeCase(c)))
    if (personal.length) return { group: 'maybe', reason: `${personal.length > 1 ? 'columns' : 'column'} ${personal.slice(0, 3).join(', ')}` }
    if (table.emails) return { group: 'maybe', reason: 'rows look like email addresses' }
    return { group: 'other' }
  }
}

export function accountTables(framework: string | null, tables: ClassifiedTable[]): Set<string> {
  const classify = classifier(framework, tables)
  return new Set(tables.filter(t => classify(t).group === 'accounts').map(t => t.name))
}

export function classifyTables(framework: string | null, scan: { tables: (ClassifiedTable & { bytes: number })[], complete: boolean }): DumpTables {
  const classify = classifier(framework, scan.tables)
  const byGroup = new Map<Group, DumpTable[]>()
  for (const table of scan.tables) {
    const { group, reason } = classify(table)
    const list = byGroup.get(group) ?? []
    byGroup.set(group, list)
    list.push({ name: table.name, bytes: table.bytes, ...(reason && { reason }) })
  }
  const sorted = (group: Group) => (byGroup.get(group) ?? []).sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
  const stack = stackOf(framework)
  return {
    complete: scan.complete,
    hasList: !!stack && !!(stack.forms || stack.customers || stack.logs),
    groups: DUMP_TABLE_GROUPS.flatMap(({ id }: { id: DumpTableGroupId }) => byGroup.has(id) ? [{ id, tables: sorted(id) }] : []),
    accounts: sorted('accounts'),
    other: sorted('other'),
  }
}
