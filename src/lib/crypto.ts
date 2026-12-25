import "server-only";
import { scryptSync, timingSafeEqual } from "node:crypto";
import { getEncryptionKeyRaw } from "@/lib/env";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(input.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function importAesKey(): Promise<CryptoKey> {
  const raw = await getEncryptionKeyRaw();
  const keyBytes = /^[\da-f]{64}$/i.test(raw) ? hexToBytes(raw) : textEncoder.encode(raw);
  if (keyBytes.length !== 32) {
    throw new Error("ENCRYPTION_KEY must be 32 bytes (use 64 hexadecimal characters)");
  }
  return crypto.subtle.importKey("raw", keyBytes as BufferSource, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export function randomBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

// Preserves the existing `iv.tag.ciphertext` base64url AES-256-GCM wire format using Web Crypto.
export async function encrypt(plain: string): Promise<string> {
  const key = await importAesKey();
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const combined = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource, tagLength: 128 }, key, textEncoder.encode(plain)),
  );
  const ciphertext = combined.subarray(0, combined.length - 16);
  const tag = combined.subarray(combined.length - 16);
  return [iv, tag, ciphertext].map(bytesToBase64Url).join(".");
}

export async function decrypt(encoded: string): Promise<string> {
  const parts = encoded.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new Error("Stored provider key has invalid encrypted format");
  }
  const iv = base64UrlToBytes(parts[0]);
  const tag = base64UrlToBytes(parts[1]);
  const body = base64UrlToBytes(parts[2]);
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error("Stored provider key has invalid encrypted format");
  }
  const combined = new Uint8Array(body.length + tag.length);
  combined.set(body, 0);
  combined.set(tag, body.length);
  const key = await importAesKey();
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource, tagLength: 128 },
    key,
    combined as BufferSource,
  );
  return textDecoder.decode(plaintext);
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(token));
  return bytesToHex(new Uint8Array(digest));
}

export function hashPassword(password: string): string {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const saltHex = bytesToHex(salt);
  const derived = scryptSync(password, Buffer.from(salt), 64);
  return `${saltHex}.${derived.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(".");
  if (!saltHex || !hashHex || !/^[\da-f]+$/i.test(saltHex) || !/^[\da-f]+$/i.test(hashHex)) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
