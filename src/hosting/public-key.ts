/**
 * Reads the public keys that a token is checked with, in every form that the Python SDK takes, and in
 * no other. Its libraries read PEM in their own way, so this follows them step by step:
 *
 * - `kid`: the first PEM block of the text, `PUBLIC KEY` or `RSA PUBLIC KEY`.
 * - the check: a line `ssh-rsa …`, else the same first PEM block. A text that holds a private key is
 *   refused. Node would quietly take the public half of one.
 */
import { createHash, createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto'

/** The first 16 hex digits of the SHA-256 of the key, or `''` for a text that is no public key. */
export function keyIdOf(pem: string): string {
  const key = pemPublicKey(pem)
  if (key === null) return ''
  return createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16)
}

/**
 * The RSA key to check a signature with, or null when Python would not check with this text. A key
 * that is marked for RSA-PSS is `'rsa-pss'`: Python drops the mark, and Node does not use such a key
 * for the signatures of Voqalize.
 */
export function rsaPublicKey(text: string): KeyObject | 'rsa-pss' | null {
  let key: KeyObject | null = null
  if (text.startsWith('ssh-rsa')) {
    const line = /^(\S+)[ \t]+(\S+)/.exec(text)
    // Another type, such as a certificate, is not tried as PEM.
    if (line !== null && line[1] !== 'ssh-rsa') return null
    if (line !== null) key = sshRsaKey(line[2]!)
  } else if (holdsPrivateKey(text)) {
    return null
  }
  key ??= pemPublicKey(text)
  if (key?.asymmetricKeyType === 'rsa-pss') return 'rsa-pss'
  // Only plain RSA: the algorithm is fixed, and never chosen by the token or by the key.
  return key?.asymmetricKeyType === 'rsa' ? key : null
}

// ─── PEM ──────────────────────────────────────────────────────────────────────

interface PemBlock {
  readonly label: string
  readonly headers: string
  readonly der: Buffer
  /** The text after the block. */
  readonly rest: string
}

/** The next PEM block, null when there is none. Throws for a block that is there and broken. */
function nextBlock(input: string): PemBlock | null {
  const begin = cut(input, '-----BEGIN ')
  const label = begin && cut(begin.after, '-----')
  const body = label && cut(label.after.replace(/^[ \t\r\n]+/, ''), '-----END ')
  const end = body && cut(body.after, '-----')
  if (!label || !body || !end) return null
  if (label.before === '' || label.before !== end.before) throw new Error('the labels of the PEM block differ')
  const split = cut(body.before, '\n\n') ?? cut(body.before, '\r\n\r\n')
  const headers = split?.before ?? ''
  if (headers !== '' && !headers.replace(/\n$/, '').split('\n').every((line) => line.includes(':'))) {
    throw new Error('a header of the PEM block has no colon')
  }
  const base64 = (split?.after ?? body.before).replace(/\p{White_Space}/gu, '')
  const der = Buffer.from(base64, 'base64')
  // Node skips what is not base64, and takes it without its padding.
  if (der.toString('base64') !== base64) throw new Error('the PEM block is not base64')
  return { label: label.before, headers, der, rest: end.after.replace(/^[ \t\r\n]+/, '') }
}

/**
 * The text before and after the first `marker`. Like Python's PEM reader it does not go back after a
 * partial match, so it misses the marker in `------BEGIN `.
 */
function cut(text: string, marker: string): { before: string; after: string } | null {
  let found = 0
  for (let i = 0; i < text.length; i++) {
    found = text[i] === marker[found] ? found + 1 : 0
    if (found === marker.length) return { before: text.slice(0, i + 1 - found), after: text.slice(i + 1) }
  }
  return null
}

function pemPublicKey(text: string): KeyObject | null {
  try {
    const block = nextBlock(text)
    const type = block?.label === 'PUBLIC KEY' ? 'spki' : block?.label === 'RSA PUBLIC KEY' ? 'pkcs1' : null
    if (block === null || type === null) return null
    return createPublicKey({ key: block.der, format: 'der', type })
  } catch {
    return null
  }
}

/** Whether Python would load a private key from this text. It then has nothing to check a signature with. */
function holdsPrivateKey(text: string): boolean {
  try {
    for (let block = nextBlock(text); block !== null; block = nextBlock(block.rest)) {
      switch (block.label) {
        case 'ENCRYPTED PRIVATE KEY':
        case 'DSA PRIVATE KEY':
          return true
        case 'PRIVATE KEY':
          return loads(block.der, 'pkcs8')
        case 'RSA PRIVATE KEY':
          return /^Proc-Type:/m.test(block.headers) || loads(block.der, 'pkcs1')
        case 'EC PRIVATE KEY':
          return /^Proc-Type:/m.test(block.headers) || loads(block.der, 'sec1')
      }
    }
  } catch {
    // A broken block: Python then goes on with the first one, as a public key.
  }
  return false
}

function loads(key: Buffer, type: 'pkcs8' | 'pkcs1' | 'sec1'): boolean {
  try {
    createPrivateKey({ key, format: 'der', type })
    return true
  } catch {
    return false
  }
}

// ─── ssh-rsa ──────────────────────────────────────────────────────────────────

/** The key of an OpenSSH line: three pieces, each with its length in front: `ssh-rsa`, e and n. */
function sshRsaKey(base64: string): KeyObject | null {
  const blob = looseBase64(base64)
  if (blob === null) return null
  const pieces: Buffer[] = []
  for (let at = 0; at < blob.length; ) {
    if (at + 4 > blob.length) return null
    const end = at + 4 + blob.readUInt32BE(at)
    if (end > blob.length) return null
    pieces.push(blob.subarray(at + 4, end))
    at = end
  }
  const [type, e, n] = pieces
  if (pieces.length !== 3 || type!.toString('latin1') !== 'ssh-rsa') return null
  // A first bit that is set would make the number negative.
  if ((e![0] ?? 0) > 0x7f || (n![0] ?? 0) > 0x7f) return null
  const number = (bytes: Buffer): string => bytes.toString('base64url')
  try {
    return createPublicKey({ key: { kty: 'RSA', e: number(e!), n: number(n!) }, format: 'jwk' })
  } catch {
    return null
  }
}

/** Python's `binascii.a2b_base64`: skips what is not base64, ends at a complete padding, null for a cut end. */
function looseBase64(text: string): Buffer | null {
  let digits = ''
  let pads = 0
  for (const char of text) {
    if (char === '=') {
      const place = digits.length % 4
      if (place >= 2 && place + ++pads >= 4) return Buffer.from(digits, 'base64')
    } else if (/[A-Za-z0-9+/]/.test(char)) {
      digits += char
      pads = 0
    }
  }
  return digits.length % 4 === 0 ? Buffer.from(digits, 'base64') : null
}
