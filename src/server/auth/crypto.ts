// Web Crypto AES-256-GCM 加解密工具；密钥按用途隔离派生（HKDF）
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const keyCache = new Map<string, Promise<CryptoKey>>();

/**
 * 从会话密钥派生指定用途的 AES-256-GCM 密钥。
 * 同一 SECRET 的不同用途派生为不同密钥（HKDF info = purpose），防止密文跨用途重放。
 * 结果按 (purpose, secret) 缓存，避免每请求重复 KDF 开销。
 */
export async function deriveKey(secret: string, purpose: string): Promise<CryptoKey> {
  const cacheKey = `${purpose}:${secret}`;
  let p = keyCache.get(cacheKey);
  if (!p) {
    p = (async () => {
      const base = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
      return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: encoder.encode("ResourceHub"), info: encoder.encode(purpose) },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
    })();
    keyCache.set(cacheKey, p);
  }
  return p;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** 加密任意 JSON 值；密文格式 v1.<iv>.<ciphertext>（base64url）；purpose 作为 AAD 绑定用途 */
export async function encryptJson(key: CryptoKey, value: unknown, purpose: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(purpose) },
    key,
    encoder.encode(JSON.stringify(value)),
  );
  return `v1.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`;
}

/** 解密 encryptJson 的密文；任何格式或完整性错误均抛出异常，由调用方按拒绝处理 */
export async function decryptJson<T>(key: CryptoKey, blob: string, purpose: string): Promise<T> {
  const parts = blob.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new Error("密文格式无效");
  }
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64Url(parts[1]), additionalData: encoder.encode(purpose) },
    key,
    fromBase64Url(parts[2]),
  );
  return JSON.parse(decoder.decode(plaintext)) as T;
}
