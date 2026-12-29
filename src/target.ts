// Neither the user nor the host part may start with "-", and no whitespace or shell characters.
const TARGET = /^(?:[A-Za-z0-9_][A-Za-z0-9_.+-]*@)?[A-Za-z0-9_:[][A-Za-z0-9_.:%[\]-]*$/

export function isValidTarget(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 255 && TARGET.test(value)
}
