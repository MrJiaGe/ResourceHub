import { describe, expect, it } from "vitest";
import { clientAllowed, resolveAccess } from "./access";
import type { AuthUser } from "../types";

const OWN_APP = "platform-web";
const OTHER_APP = "updater-app";

const admin: AuthUser = { kind: "user", subPair: "i|a", clientId: OWN_APP, roles: ["admin"], isAdmin: true };
const user: AuthUser = { kind: "user", subPair: "i|u", clientId: OWN_APP, roles: ["viewer", "beta-tester"], isAdmin: false };
const plain: AuthUser = { kind: "user", subPair: "i|p", clientId: OWN_APP, roles: [], isAdmin: false };
// 第三方应用（如更新器 App）签发的用户令牌
const otherUser: AuthUser = { kind: "user", subPair: "i|o", clientId: OTHER_APP, roles: ["viewer"], isAdmin: false };
const m2m: AuthUser = { kind: "client", subPair: "i|m", clientId: OTHER_APP, roles: [], isAdmin: false };

describe("clientAllowed", () => {
  it("本平台应用始终通过应用校验", () => {
    expect(clientAllowed(OWN_APP, null, OWN_APP)).toBe(true);
    expect(clientAllowed(OWN_APP, [], OWN_APP)).toBe(true);
    expect(clientAllowed(OWN_APP, [OTHER_APP], OWN_APP)).toBe(true);
  });

  it("未勾选（null）时仅本平台应用放行", () => {
    expect(clientAllowed(OTHER_APP, null, OWN_APP)).toBe(false);
    expect(clientAllowed(OTHER_APP, null)).toBe(false);
  });

  it("仅空数组表示通配", () => {
    expect(clientAllowed(OTHER_APP, [], OWN_APP)).toBe(true);
    expect(clientAllowed(OTHER_APP, ["*"], OWN_APP)).toBe(false);
  });

  it("白名单命中放行、未命中拒绝", () => {
    expect(clientAllowed(OTHER_APP, [OTHER_APP], OWN_APP)).toBe(true);
    expect(clientAllowed("unknown-app", [OTHER_APP], OWN_APP)).toBe(false);
  });

  it("clientId 缺失时拒绝（防御式）", () => {
    expect(clientAllowed(undefined, [], OWN_APP)).toBe(false);
    expect(clientAllowed(undefined, null, OWN_APP)).toBe(false);
  });
});

describe("resolveAccess（已确认规则）", () => {
  const restricted = (permissions: string[], allowedClientIds: string[] | null = null) => ({
    accessMode: "restricted" as const, permissions, allowedClientIds,
  });

  it("只有显式公开资源可匿名访问", () => {
    expect(resolveAccess({ accessMode: "public", permissions: [], allowedClientIds: null }, null).kind).toBe("public");
    expect(resolveAccess({ accessMode: "public", permissions: [], allowedClientIds: null }, null).allowed).toBe(true);
    expect(resolveAccess({ accessMode: "public", permissions: [], allowedClientIds: null }, plain).allowed).toBe(true);
  });

  it("受限资源未登录 → unauthenticated", () => {
    const d = resolveAccess(restricted(["beta-tester"]), null, OWN_APP);
    expect(d.allowed).toBe(false);
    expect(d.kind).toBe("unauthenticated");
  });

  it("任意角色匹配即放行（OR，已确认 #11）", () => {
    expect(resolveAccess(restricted(["beta-tester"]), user, OWN_APP).allowed).toBe(true);
    expect(resolveAccess(restricted(["editor", "beta-tester"]), user, OWN_APP).allowed).toBe(true);
  });

  it("角色不匹配 → forbidden", () => {
    const d = resolveAccess(restricted(["admin"]), user, OWN_APP);
    expect(d.allowed).toBe(false);
    expect(d.kind).toBe("forbidden");
    expect(resolveAccess(restricted(["editor"]), plain, OWN_APP).allowed).toBe(false);
  });

  it("管理员自动放行所有受限资源（已确认 #9）", () => {
    expect(resolveAccess(restricted(["beta-tester"]), admin, OWN_APP).allowed).toBe(true);
    expect(resolveAccess(restricted(["any-role"]), admin, OWN_APP).kind).toBe("granted");
  });

  it("受限资源无角色时拒绝，机器主体不得访问受限资源", () => {
    expect(resolveAccess(restricted([]), admin, OWN_APP).allowed).toBe(false);
    expect(resolveAccess(restricted(["admin"]), { ...admin, kind: "client" }, OWN_APP).allowed).toBe(false);
  });

  it("公开资源对管理员同样放行", () => {
    expect(resolveAccess({ accessMode: "public", permissions: [], allowedClientIds: null }, admin).allowed).toBe(true);
  });

  it("跨 appid：本平台应用令牌不受勾选状态影响", () => {
    expect(resolveAccess(restricted(["viewer"], null), user, OWN_APP).allowed).toBe(true);
    expect(resolveAccess(restricted(["viewer"], []), user, OWN_APP).allowed).toBe(true);
    expect(resolveAccess(restricted(["viewer"], [OTHER_APP]), user, OWN_APP).allowed).toBe(true);
  });

  it("跨 appid：未勾选时第三方应用令牌即使角色匹配也拒绝", () => {
    const d = resolveAccess(restricted(["viewer"], null), otherUser, OWN_APP);
    expect(d.allowed).toBe(false);
    expect(d.kind).toBe("forbidden");
  });

  it("跨 appid：空数组通配，拒绝非规范的星号存储值", () => {
    expect(resolveAccess(restricted(["viewer"], []), otherUser, OWN_APP).allowed).toBe(true);
    expect(resolveAccess(restricted(["viewer"], ["*"]), otherUser, OWN_APP).allowed).toBe(false);
  });

  it("跨 appid：白名单命中放行、未命中拒绝（双重校验）", () => {
    expect(resolveAccess(restricted(["viewer"], [OTHER_APP]), otherUser, OWN_APP).allowed).toBe(true);
    expect(resolveAccess(restricted(["viewer"], ["another-app"]), otherUser, OWN_APP).allowed).toBe(false);
  });

  it("跨 appid：第三方应用令牌角色不匹配仍拒绝", () => {
    expect(resolveAccess(restricted(["admin"], []), otherUser, OWN_APP).allowed).toBe(false);
  });

  it("M2M 机器令牌在任何跨 appid 配置下均拒绝", () => {
    expect(resolveAccess(restricted(["viewer"], null), m2m, OWN_APP).allowed).toBe(false);
    expect(resolveAccess(restricted(["viewer"], []), m2m, OWN_APP).allowed).toBe(false);
    expect(resolveAccess(restricted(["viewer"], [OTHER_APP]), m2m, OWN_APP).allowed).toBe(false);
  });

  it("平台应用标识缺失时，默认策略拒绝，显式名单与通配仍生效", () => {
    expect(resolveAccess(restricted(["viewer"], null), otherUser).allowed).toBe(false);
    expect(resolveAccess(restricted(["viewer"], []), otherUser).allowed).toBe(true);
    expect(resolveAccess(restricted(["viewer"], [OTHER_APP]), otherUser).allowed).toBe(true);
  });

  it("旧形状资源（无 allowedClientIds 字段）按未勾选处理", () => {
    const legacy = { accessMode: "restricted" as const, permissions: ["viewer"] };
    expect(resolveAccess(legacy, user, OWN_APP).allowed).toBe(true);
    expect(resolveAccess(legacy, otherUser, OWN_APP).allowed).toBe(false);
  });
});
