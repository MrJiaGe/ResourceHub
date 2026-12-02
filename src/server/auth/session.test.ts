import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { deriveKey } from "./crypto";
import { createSession, destroySession, getSession, updateSessionTokens } from "./session";

const SECRET = "test-session-secret";
const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  idp_sub_pair TEXT NOT NULL,
  tokens_encrypted TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);`;

// 独立存储隔离下每个测试需保证表存在（exec 不支持多行 SQL，改用 prepare）
beforeEach(async () => {
  await env.DB.prepare(CREATE_TABLE).run();
});

describe("sessions", () => {
  it("创建并读取会话", async () => {
    const key = await deriveKey(SECRET, "session");
    const id = await createSession(env.DB, key, {
      subPair: "https://idp.test|user-1",
      tokens: { accessToken: "at-1", refreshToken: "rt-1" },
      ttlSeconds: 3600,
    });
    expect(id).toBeTruthy();

    const record = await getSession(env.DB, key, id);
    expect(record).not.toBeNull();
    expect(record!.subPair).toBe("https://idp.test|user-1");
    expect(record!.tokens.accessToken).toBe("at-1");
    expect(record!.tokens.refreshToken).toBe("rt-1");
  });

  it("已过期会话返回 null 并删除记录", async () => {
    const key = await deriveKey(SECRET, "session");
    const id = await createSession(env.DB, key, {
      subPair: "https://idp.test|user-2",
      tokens: { accessToken: "at-2" },
      ttlSeconds: -1,
    });
    const record = await getSession(env.DB, key, id);
    expect(record).toBeNull();

    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions WHERE id = ?").bind(id).first<{ n: number }>();
    expect(count!.n).toBe(0);
  });

  it("销毁会话后不可读取", async () => {
    const key = await deriveKey(SECRET, "session");
    const id = await createSession(env.DB, key, {
      subPair: "https://idp.test|user-3",
      tokens: { accessToken: "at-3" },
      ttlSeconds: 3600,
    });
    await destroySession(env.DB, id);
    expect(await getSession(env.DB, key, id)).toBeNull();
  });

  it("刷新后更新令牌", async () => {
    const key = await deriveKey(SECRET, "session");
    const id = await createSession(env.DB, key, {
      subPair: "https://idp.test|user-4",
      tokens: { accessToken: "at-old", refreshToken: "rt-old" },
      ttlSeconds: 3600,
    });
    await updateSessionTokens(env.DB, key, id, { accessToken: "at-new", refreshToken: "rt-new" });
    const record = await getSession(env.DB, key, id);
    expect(record!.tokens).toEqual({ accessToken: "at-new", refreshToken: "rt-new" });
  });

  it("密文损坏（密钥轮换）时返回 null 并删除记录", async () => {
    const key = await deriveKey(SECRET, "session");
    const id = "tampered-session-id";
    await env.DB
      .prepare("INSERT INTO sessions (id, idp_sub_pair, tokens_encrypted, expires_at, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(id, "https://idp.test|user-5", "v1.not-valid-not-valid", new Date(Date.now() + 3600_000).toISOString(), new Date().toISOString())
      .run();

    const record = await getSession(env.DB, key, id);
    expect(record).toBeNull();
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions WHERE id = ?").bind(id).first<{ n: number }>();
    expect(count!.n).toBe(0);
  });

  it("不同用途派生密钥的密文不能互相解密（密钥隔离）", async () => {
    const sessionKey = await deriveKey(SECRET, "session");
    const stateKey = await deriveKey(SECRET, "auth-state");
    const blob = await (await import("./crypto")).encryptJson(sessionKey, { a: 1 }, "session-tokens");
    await expect((await import("./crypto")).decryptJson(stateKey, blob, "auth-state")).rejects.toThrow();
  });
});
