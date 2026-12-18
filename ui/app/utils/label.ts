// The Save label rule, as docs/api.md states it. The server stays the authority.
export const LABEL_RULE = 'Letters, digits, space, dot, dash and underscore, 1 to 64 characters. Spaces become underscores.'
export const labelProblem = (label: string): string =>
  /^[A-Za-z0-9 _.-]{1,64}$/.test(label) && !/^\.+$/.test(label) ? '' : 'Not a valid label. Use only the characters listed above.'
