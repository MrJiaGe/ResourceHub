import { describe, expect, it } from "vitest";
import { ConfigError } from "../auth/config";
import { encryptJson } from "../auth/crypto";
import { decryptSecret, encryptSecret } from "./crypto";
import type { Env } from "../types";

const env = { ENCRYPTION_KEY: "test-encryption-key" } as Env;

describe("S3 凭据加解密", () => {
  it("加密后为 v1 密文且可正确解密", async () => {
    const blob = await encryptSecret(env, "super-secret-key");
    expect(blob.startsWith("v1.")).toBe(true);
    expect(blob).not.toContain("super-secret-key");
    expect(await decryptSecret(env, blob)).toBe("super-secret-key");
  });

  it("每次加密 IV 不同（密文不重复）", async () => {
    const a = await encryptSecret(env, "same-secret");
    const b = await encryptSecret(env, "same-secret");
    expect(a).not.toBe(b);
  });

  it("ENCRYPTION_KEY 缺失时拒绝（fail closed）", async () => {
    await expect(encryptSecret({} as Env, "s")).rejects.toBeInstanceOf(ConfigError);
    await expect(decryptSecret({} as Env, "v1.x.y")).rejects.toBeInstanceOf(ConfigError);
  });

  it("不同用途派生密钥的密文不可解密（密钥用途隔离）", async () => {
    const sessionKey = await (await import("../auth/crypto")).deriveKey("test-encryption-key", "session");
    const crossBlob = await encryptJson(sessionKey, { secret: "x" }, "session-tokens");
    await expect(decryptSecret(env, crossBlob)).rejects.toThrow();
  });

  it("密文损坏时解密失败", async () => {
    await expect(decryptSecret(env, "v1.corrupted.data")).rejects.toThrow();
    await expect(decryptSecret(env, "not-encrypted")).rejects.toThrow();
  });
});
