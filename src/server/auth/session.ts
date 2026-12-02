// D1 服务端会话：Cookie 仅携带随机会话 ID，令牌加密存储，不暴露给浏览器 JS
import { decryptJson, encryptJson } from "./crypto";

const AAD_SESSION_TOKENS = "session-tokens";

export interface SessionTokens {
  accessToken: string;
  refreshToken?: string;
}

export interface SessionRecord {
  id: string;
  subPair: string;
  tokens: SessionTokens;
}

function newSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

interface SessionRow {
  id: string;
  idp_sub_pair: string;
  tokens_encrypted: string;
  expires_at: string;
}

export async function createSession(
  db: D1Database,
  key: CryptoKey,
  params: { subPair: string; tokens: SessionTokens; ttlSeconds: number },
): Promise<string> {
  const id = newSessionId();
  const nowMs = Date.now();
  const blob = await encryptJson(key, params.tokens, AAD_SESSION_TOKENS);
  await db
    .prepare(
      "INSERT INTO sessions (id, idp_sub_pair, tokens_encrypted, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(id, params.subPair, blob, new Date(nowMs + params.ttlSeconds * 1000).toISOString(), new Date(nowMs).toISOString())
    .run();
  return id;
}

/** 读取会话；不存在、已过期或解密失败均删除记录并返回 null（fail closed） */
export async function getSession(db: D1Database, key: CryptoKey, id: string): Promise<SessionRecord | null> {
  const row = await db
    .prepare("SELECT id, idp_sub_pair, tokens_encrypted, expires_at FROM sessions WHERE id = ?")
    .bind(id)
    .first<SessionRow>();
  if (!row) return null;

  if (row.expires_at <= new Date().toISOString()) {
    await db.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
    return null;
  }

  try {
    const tokens = await decryptJson<SessionTokens>(key, row.tokens_encrypted, AAD_SESSION_TOKENS);
    return { id: row.id, subPair: row.idp_sub_pair, tokens };
  } catch {
    // 密钥轮换或密文损坏：会话不可信，删除并拒绝
    await db.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
    return null;
  }
}

/** 会话内令牌刷新后更新存储 */
export async function updateSessionTokens(
  db: D1Database,
  key: CryptoKey,
  id: string,
  tokens: SessionTokens,
): Promise<void> {
  const blob = await encryptJson(key, tokens, AAD_SESSION_TOKENS);
  await db.prepare("UPDATE sessions SET tokens_encrypted = ? WHERE id = ?").bind(blob, id).run();
}

export async function destroySession(db: D1Database, id: string): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
}
