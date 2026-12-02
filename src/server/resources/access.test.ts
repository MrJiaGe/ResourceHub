import { describe, expect, it } from "vitest";
import { resolveAccess } from "./access";
import type { AuthUser } from "../types";

const admin: AuthUser = { subPair: "i|a", roles: ["admin"], isAdmin: true };
const user: AuthUser = { subPair: "i|u", roles: ["viewer", "beta-tester"], isAdmin: false };
const plain: AuthUser = { subPair: "i|p", roles: [], isAdmin: false };

describe("resolveAccess（已确认规则）", () => {
  it("无权限行 = 公开资源（任何人可访问）", () => {
    expect(resolveAccess([], null).kind).toBe("public");
    expect(resolveAccess([], null).allowed).toBe(true);
    expect(resolveAccess([], plain).allowed).toBe(true);
  });

  it("受限资源未登录 → unauthenticated", () => {
    const d = resolveAccess(["beta-tester"], null);
    expect(d.allowed).toBe(false);
    expect(d.kind).toBe("unauthenticated");
  });

  it("任意角色匹配即放行（OR，已确认 #11）", () => {
    expect(resolveAccess(["beta-tester"], user).allowed).toBe(true);
    expect(resolveAccess(["editor", "beta-tester"], user).allowed).toBe(true);
  });

  it("角色不匹配 → forbidden", () => {
    const d = resolveAccess(["admin"], user);
    expect(d.allowed).toBe(false);
    expect(d.kind).toBe("forbidden");
    expect(resolveAccess(["editor"], plain).allowed).toBe(false);
  });

  it("管理员自动放行所有受限资源（已确认 #9）", () => {
    expect(resolveAccess(["beta-tester"], admin).allowed).toBe(true);
    expect(resolveAccess(["any-role"], admin).kind).toBe("granted");
  });

  it("公开资源对管理员同样放行", () => {
    expect(resolveAccess([], admin).allowed).toBe(true);
  });
});
