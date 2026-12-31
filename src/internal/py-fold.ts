/**
 * Where `casefold` is not lower, upper, lower: the dotless i stays as it is, and Cherokee folds to its
 * capitals. All other characters were compared too (`parity/python/pyunicode.py`): only those newer than
 * Unicode 15.0 differ, which Python 3.12 leaves as they are.
 */
const DOTLESS_I = '\u0131'
const CHEROKEE = /^[\u13a0-\u13fd\uab70-\uabbf]$/

function foldChar(char: string): string {
  if (char === DOTLESS_I) return char
  if (CHEROKEE.test(char)) return char.toUpperCase()
  // One character at a time: the lower case of a sigma depends on what stands around it, its fold does not.
  let folded = ''
  for (const each of char.toLowerCase().toUpperCase()) folded += each.toLowerCase()
  return folded
}

/** Python's `str.casefold()`. */
export function casefold(text: string): string {
  return text.replace(/[A-Z]+/g, (run) => run.toLowerCase()).replace(/[^\0-\x7f]/gu, foldChar)
}
