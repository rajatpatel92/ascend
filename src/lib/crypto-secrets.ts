import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export interface EncryptedSecretEnvelope {
    encrypted: string;
    iv: string;
    authTag: string;
    lastFour: string;
}

const HKDF_SALT = 'ascend-salt-v1';
const HKDF_INFO = 'ibkr-flex-token-v1';
const IV_BYTES = 12; // Standard 96-bit GCM nonce

function deriveAesKey(secretOverride?: string): Buffer {
    const rawSecret = secretOverride ?? process.env.NEXTAUTH_SECRET;
    if (!rawSecret || typeof rawSecret !== 'string' || rawSecret.trim().length < 16) {
        throw new Error('NEXTAUTH_SECRET must be set (minimum 16 characters) to encrypt or decrypt integration tokens.');
    }
    const derived = hkdfSync('sha256', Buffer.from(rawSecret, 'utf8'), Buffer.from(HKDF_SALT, 'utf8'), Buffer.from(HKDF_INFO, 'utf8'), 32);
    return Buffer.from(derived);
}

/**
 * Encrypts a plaintext secret using AES-256-GCM with an HKDF-SHA256 derived key.
 * Never logs or returns the raw plaintext value.
 */
export function encryptSecret(plaintext: string, secretOverride?: string): EncryptedSecretEnvelope {
    if (typeof plaintext !== 'string' || plaintext.trim().length === 0) {
        throw new Error('Secret plaintext cannot be empty.');
    }
    const clean = plaintext.trim();
    const key = deriveAesKey(secretOverride);
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
        encrypted: encrypted.toString('base64'),
        iv: iv.toString('base64'),
        authTag: authTag.toString('base64'),
        lastFour: clean.length >= 4 ? clean.slice(-4) : clean,
    };
}

/**
 * Decrypts an AES-256-GCM secret envelope using the same HKDF-SHA256 derived key.
 */
export function decryptSecret(
    envelope: { encrypted: string; iv: string; authTag: string },
    secretOverride?: string
): string {
    if (!envelope?.encrypted || !envelope?.iv || !envelope?.authTag) {
        throw new Error('Incomplete encrypted secret envelope.');
    }
    const key = deriveAesKey(secretOverride);
    const iv = Buffer.from(envelope.iv, 'base64');
    const authTag = Buffer.from(envelope.authTag, 'base64');
    if (iv.length !== IV_BYTES || authTag.length !== 16) {
        throw new Error('Invalid encrypted secret envelope parameters.');
    }
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([
        decipher.update(Buffer.from(envelope.encrypted, 'base64')),
        decipher.final(),
    ]);
    return decrypted.toString('utf8');
}
