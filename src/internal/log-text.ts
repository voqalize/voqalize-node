/**
 * Text from outside, for the log. Anyone who reaches the port chooses the id in the URL, before any
 * check: it must not begin a line of its own, nor send codes to a terminal, nor fill the log.
 */
import { pyRepr } from './py-repr.ts'

/** More than any id of Voqalize's has. */
const LONGEST_ID = 100

const escaped = (char: string): string => (char === ' ' ? char : pyRepr(char).slice(1, -1))

/** The first characters of an id, and how many there were. An ordinary id stays as it is. */
export function cutId(id: string): string {
  if (id.length <= LONGEST_ID) return id
  return `${id.slice(0, LONGEST_ID)}... (${id.length} characters)`
}

/** An id as the log shows it: not too long, and what does not print is written as an escape. */
export function idForLog(id: string): string {
  return cutId(id).replace(/[\p{C}\p{Z}]/gu, escaped)
}

/** A message on one line, without the codes that a terminal obeys. */
export function oneLine(message: string): string {
  return message.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, escaped)
}
