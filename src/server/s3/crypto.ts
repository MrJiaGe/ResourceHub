// S3 凭据加解密：AES-256-GCM，密钥由 ENCRYPTION_KEY 按用途（s3-credentials）派生
import { ConfigError } from "../auth/config";
import { decryptJson, deriveKey, encryptJson } from "../auth/crypto";
import type { Env } from "../types";

const PURPOSE = "s3-credentials";

/** 获取 S3 凭据加密密钥；ENCRYPTION_KEY 缺失时抛 ConfigError（fail closed） */
export async function getCredentialsKey(env: Env): Promise<CryptoKey> {
  if (!env.ENCRYPTION_KEY) {
    throw new ConfigError("ENCRYPTION_KEY 缺失：无法进行 S3 凭据加解密");
  }
  return deriveKey(env.ENCRYPTION_KEY, PURPOSE);
}

export async function encryptSecret(env: Env, secret: string): Promise<string> {
  const key = await getCredentialsKey(env);
  return encryptJson(key, { secret }, PURPOSE);
}

export async function decryptSecret(env: Env, blob: string): Promise<string> {
  const key = await getCredentialsKey(env);
  const payload = await decryptJson<{ secret: string }>(key, blob, PURPOSE);
  if (typeof payload.secret !== "string") {
    throw new Error("S3 凭据密文内容无效");
  }
  return payload.secret;
}
