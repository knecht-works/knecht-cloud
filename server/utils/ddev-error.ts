// ddev prints its usage text after the error, so the last stderr line is a flag description.
export function ddevErrorLine(stderr: string): string {
  const lines = stderr.trim().split('\n')
  // ddev labels the client's output, so its first line starts with `stderr: `.
  const rejected = lines.map(line => line.replace(/^stderr: /, '')).find(line => /^(psql:\S+ )?ERROR\b/.test(line))
  if (rejected) return rejected
  // The output of a failed image build follows it.
  const start = lines.find(line => line.startsWith('Failed to start '))
  if (start) return start
  const error = lines.findLast(line => line.startsWith('Error: '))
  return error ? error.slice('Error: '.length) : lines.at(-1) ?? ''
}
