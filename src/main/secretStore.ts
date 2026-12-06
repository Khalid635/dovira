/**
 * v1.8 (Signature core) — generic encrypted secret over Settings.
 *
 * Same pattern as tokenStore (extension token): the value lives in
 * an `*Encrypted` settings key (Electron safeStorage ciphertext,
 * base64) when the OS offers encryption, else in a legacy plaintext
 * key with a warning surfaced to the caller. Used for the RPC token
 * and the user's Gemini API key. Secrets are never logged.
 */
import { randomBytes } from 'node:crypto'
import type { Settings } from './types.ts'
import type { TokenCrypto, TokenStore } from './tokenStore.ts'

export interface SecretKeys {
  encrypted: keyof Settings
  legacy: keyof Settings
}

/** Read a secret ('' when unset or undecryptable). Never throws. */
export function loadSecret(store: TokenStore, crypto: TokenCrypto, keys: SecretKeys): string {
  const settings = store.get()
  const encrypted = settings[keys.encrypted]
  if (typeof encrypted === 'string' && encrypted.length > 0 && crypto.isAvailable()) {
    try {
      const value = crypto.decrypt(encrypted)
      if (value) return value
    } catch {
      // Corrupt ciphertext — fall through to legacy, else ''.
    }
  }
  const legacy = settings[keys.legacy]
  return typeof legacy === 'string' ? legacy : ''
}

/** Persist a secret, encrypted when possible. '' clears both keys. */
export function storeSecret(
  store: TokenStore,
  crypto: TokenCrypto,
  keys: SecretKeys,
  value: string
): 'encrypted' | 'legacy' | 'cleared' {
  if (!value) {
    store.update({ [keys.encrypted]: '', [keys.legacy]: '' } as Partial<Settings>)
    return 'cleared'
  }
  if (crypto.isAvailable()) {
    try {
      const ciphertext = crypto.encrypt(value)
      if (ciphertext) {
        store.update({ [keys.encrypted]: ciphertext, [keys.legacy]: '' } as Partial<Settings>)
        return 'encrypted'
      }
    } catch {
      // Fall through to legacy storage.
    }
  }
  store.update({ [keys.legacy]: value, [keys.encrypted]: '' } as Partial<Settings>)
  return 'legacy'
}

/** Load the RPC token, generating + storing one on first use. */
export function loadOrCreateRpcToken(store: TokenStore, crypto: TokenCrypto): string {
  const keys: SecretKeys = { encrypted: 'rpcTokenEncrypted', legacy: 'rpcToken' }
  const existing = loadSecret(store, crypto, keys)
  if (existing) return existing
  const token = randomBytes(32).toString('hex')
  storeSecret(store, crypto, keys, token)
  return token
}

/** Regenerate the RPC token (old token stops working immediately). */
export function regenerateRpcToken(store: TokenStore, crypto: TokenCrypto): string {
  const token = randomBytes(32).toString('hex')
  storeSecret(store, crypto, { encrypted: 'rpcTokenEncrypted', legacy: 'rpcToken' }, token)
  return token
}

export const GEMINI_KEY_KEYS: SecretKeys = {
  encrypted: 'geminiApiKeyEncrypted',
  legacy: 'geminiApiKey'
}

export const RPC_TOKEN_KEYS: SecretKeys = {
  encrypted: 'rpcTokenEncrypted',
  legacy: 'rpcToken'
}
