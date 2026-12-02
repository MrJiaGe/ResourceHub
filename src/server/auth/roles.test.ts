import { describe, expect, it } from "vitest";
import { isAdmin, parseRoles, resolveRoles } from "./roles";

describe("parseRoles", () => {
  it("解析顶层 roles 数组", () => {
    expect(parseRoles({ roles: ["admin", "editor"] }, "roles")).toEqual(["admin", "editor"]);
  });

  it("解析嵌套路径 realm_access.roles", () => {
    expect(parseRoles({ realm_access: { roles: ["admin"] } }, "realm_access.roles")).toEqual(["admin"]);
  });

  it("解析 resource_access.<client>.roles 指定客户端", () => {
    const payload = { resource_access: { app1: { roles: ["r1"] }, app2: { roles: ["r2"] } } };
    expect(parseRoles(payload, "resource_access.app1.roles")).toEqual(["r1"]);
  });

  it("支持 resource_access.*.roles 通配任意客户端", () => {
    const payload = { resource_access: { app1: { roles: ["r1"] }, app2: { roles: ["r2"] } } };
    expect(parseRoles(payload, "resource_access.*.roles")).toEqual(["r1", "r2"]);
  });

  it("缺失 Claim 返回空数组（默认拒绝）", () => {
    expect(parseRoles({}, "roles")).toEqual([]);
    expect(parseRoles({ other: { roles: ["x"] } }, "realm_access.roles")).toEqual([]);
  });

  it("非数组/含非字符串元素时过滤并容忍混合类型", () => {
    expect(parseRoles({ roles: "admin" }, "roles")).toEqual([]);
    expect(parseRoles({ roles: [123, "admin", null] }, "roles")).toEqual(["admin"]);
    expect(parseRoles({ roles: { a: 1 } }, "roles")).toEqual([]);
  });

  it("路径中对象缺失导致中途断裂时返回空数组", () => {
    expect(parseRoles({ resource_access: null }, "resource_access.app1.roles")).toEqual([]);
  });
});

describe("resolveRoles", () => {
  it("roles claim 存在时优先使用，不读取 scope", () => {
    expect(resolveRoles({ roles: ["admin"], scope: "wdtn_admin" }, "roles")).toEqual(["admin"]);
  });

  it("roles claim 为空时回退解析 scope 权限条目", () => {
    expect(resolveRoles({ scope: "openid profile wdtn_admin" }, "roles")).toEqual(
      expect.arrayContaining(["openid", "profile", "wdtn_admin"]),
    );
    expect(resolveRoles({ scope: "openid wdtn_admin" }, "roles")).toContain("wdtn_admin");
    expect(resolveRoles({ scope: "openid profile" }, "roles")).toEqual(["openid", "profile"]);
  });

  it("scope 非字符串或缺失时返回空数组（默认拒绝）", () => {
    expect(resolveRoles({}, "roles")).toEqual([]);
    expect(resolveRoles({ scope: ["wdtn_admin"] }, "roles")).toEqual([]);
  });

  it("scope 条目去重", () => {
    expect(resolveRoles({ scope: "wdtn_admin  wdtn_admin" }, "roles")).toEqual(["wdtn_admin"]);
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
