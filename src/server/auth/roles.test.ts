import { describe, expect, it } from "vitest";
import { isAdmin, resolveRoles } from "./roles";

describe("resolveRoles", () => {
  it("解析顶层 roles 数组", () => {
    expect(resolveRoles({ roles: ["admin", "editor"] }, "roles")).toEqual(["admin", "editor"]);
  });

  it("解析嵌套路径 realm_access.roles", () => {
    expect(resolveRoles({ realm_access: { roles: ["admin"] } }, "realm_access.roles")).toEqual(["admin"]);
  });

  it("解析 resource_access.<client>.roles 指定客户端", () => {
    const payload = { resource_access: { app1: { roles: ["r1"] }, app2: { roles: ["r2"] } } };
    expect(resolveRoles(payload, "resource_access.app1.roles")).toEqual(["r1"]);
  });

  it("支持 resource_access.*.roles 通配任意客户端", () => {
    const payload = { resource_access: { app1: { roles: ["r1"] }, app2: { roles: ["r2"] } } };
    expect(resolveRoles(payload, "resource_access.*.roles")).toEqual(["r1", "r2"]);
  });

  it("缺失 Claim 返回空数组（默认拒绝）", () => {
    expect(resolveRoles({}, "roles")).toEqual([]);
    expect(resolveRoles({ other: { roles: ["x"] } }, "realm_access.roles")).toEqual([]);
  });

  it("非数组/含非字符串元素时过滤并容忍混合类型", () => {
    expect(resolveRoles({ roles: "admin" }, "roles")).toEqual([]);
    expect(resolveRoles({ roles: [123, "admin", null] }, "roles")).toEqual(["admin"]);
    expect(resolveRoles({ roles: { a: 1 } }, "roles")).toEqual([]);
  });

  it("路径中对象缺失导致中途断裂时返回空数组", () => {
    expect(resolveRoles({ resource_access: null }, "resource_access.app1.roles")).toEqual([]);
  });
});

describe("OIDC_SCOPE_ROLES", () => {
  const scopeRoles = ["api_admin", "api_read"];

  it("默认仅使用角色声明", () => {
    expect(resolveRoles({ scope: "openid profile api_admin" }, "roles")).toEqual([]);
  });

  it("角色声明缺失时仅映射已配置且由令牌授予的同名 scope，并去重", () => {
    const payload = { scope: "openid profile api_admin  api_admin unrelated" };
    expect(resolveRoles(payload, "roles", scopeRoles)).toEqual(["api_admin"]);
  });

  it("优先使用已有角色声明，空值或格式错误也不会回退", () => {
    const scope = "api_admin";
    expect(resolveRoles({ roles: ["reader"], scope }, "roles", scopeRoles)).toEqual(["reader"]);
    expect(resolveRoles({ roles: [], scope }, "roles", scopeRoles)).toEqual([]);
    expect(resolveRoles({ roles: "reader", scope }, "roles", scopeRoles)).toEqual([]);
    expect(resolveRoles({ realm_access: null, scope }, "realm_access.roles", scopeRoles)).toEqual([]);
  });

  it("scope 非字符串或缺失时返回空数组", () => {
    expect(resolveRoles({}, "roles", scopeRoles)).toEqual([]);
    expect(resolveRoles({ scope: ["api_admin"] }, "roles", scopeRoles)).toEqual([]);
  });
});

describe("isAdmin", () => {
  it("角色与管理员角色存在交集即为管理员", () => {
    expect(isAdmin(["editor", "admin"], ["admin"])).toBe(true);
  });

  it("无交集则不是管理员", () => {
    expect(isAdmin(["editor"], ["admin"])).toBe(false);
    expect(isAdmin([], ["admin"])).toBe(false);
  });
});
