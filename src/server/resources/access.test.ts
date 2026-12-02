import { describe, expect, it } from "vitest";
import { resolveAccess } from "./access";
import type { AuthUser } from "../types";

const admin: AuthUser = { kind: "user", subPair: "i|a", roles: ["admin"], isAdmin: true };
const user: AuthUser = { kind: "user", subPair: "i|u", roles: ["viewer", "beta-tester"], isAdmin: false };
const plain: AuthUser = { kind: "user", subPair: "i|p", roles: [], isAdmin: false };

describe("resolveAccess（已确认规则）", () => {
  it("只有显式公开资源可匿名访问", () => {
    expect(resolveAccess({ accessMode: "public", permissions: [] }, null).kind).toBe("public");
    expect(resolveAccess({ accessMode: "public", permissions: [] }, null).allowed).toBe(true);
    expect(resolveAccess({ accessMode: "public", permissions: [] }, plain).allowed).toBe(true);
  });

  it("受限资源未登录 → unauthenticated", () => {
    const d = resolveAccess({ accessMode: "restricted", permissions: ["beta-tester"] }, null);
    expect(d.allowed).toBe(false);
    expect(d.kind).toBe("unauthenticated");
  });

  it("任意角色匹配即放行（OR，已确认 #11）", () => {
    expect(resolveAccess({ accessMode: "restricted", permissions: ["beta-tester"] }, user).allowed).toBe(true);
    expect(resolveAccess({ accessMode: "restricted", permissions: ["editor", "beta-tester"] }, user).allowed).toBe(true);
  });

  it("角色不匹配 → forbidden", () => {
    const d = resolveAccess({ accessMode: "restricted", permissions: ["admin"] }, user);
    expect(d.allowed).toBe(false);
    expect(d.kind).toBe("forbidden");
    expect(resolveAccess({ accessMode: "restricted", permissions: ["editor"] }, plain).allowed).toBe(false);
  });

  it("管理员自动放行所有受限资源（已确认 #9）", () => {
    expect(resolveAccess({ accessMode: "restricted", permissions: ["beta-tester"] }, admin).allowed).toBe(true);
    expect(resolveAccess({ accessMode: "restricted", permissions: ["any-role"] }, admin).kind).toBe("granted");
  });

  it("受限资源无角色时拒绝，机器主体不得访问受限资源", () => {
    expect(resolveAccess({ accessMode: "restricted", permissions: [] }, admin).allowed).toBe(false);
    expect(resolveAccess({ accessMode: "restricted", permissions: ["admin"] }, { ...admin, kind: "client" }).allowed).toBe(false);
  });

  it("公开资源对管理员同样放行", () => {
    expect(resolveAccess({ accessMode: "public", permissions: [] }, admin).allowed).toBe(true);
  });
});
