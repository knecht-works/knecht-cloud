import { defineStep } from '~/utils/steps/define'

export const httpStep = defineStep({
  type: 'http',
  label: 'HTTP request',
  hint: 'Call an external API or webhook',
  kind: 'det',
  icon: 'i-lucide-globe',
  group: 'Deterministic',
  fields: [
    { key: 'method', label: 'Method', input: 'text', width: 25, required: true, placeholder: 'GET' },
    { key: 'url', label: 'URL', input: 'text', width: 75, required: true, vars: true, placeholder: 'https://example.com/api' },
    { key: 'headers', label: 'Headers (one "Name: value" per line)', input: 'textarea', rows: 2, vars: true },
    { key: 'body', label: 'Body', input: 'textarea', rows: 3, vars: true, hint: 'In a JSON body, a value inside quotes is escaped as text, outside quotes it becomes one JSON value. A body that is not valid JSON fails the step.' },
  ],
  outputs: [
    { path: 'status', hint: 'The HTTP status code' },
    { path: 'body', hint: 'The response body (parsed JSON when possible)' },
  ],
  make: () => ({ type: 'http', method: 'GET', url: '' }),
  meta: step => ({ detail: `${step.method.toUpperCase()} ${step.url}` }),
})
