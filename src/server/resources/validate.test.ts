import { describe, expect, it } from "vitest";
import { isValidSlug, validateResourceInput } from "./validate";
import { ValidationError } from "../s3/url";

describe("isValidSlug", () => {
  it("接受合规 slug", () => {
    expect(isValidSlug("launcher")).toBe(true);
    expect(isValidSlug("app-updater")).toBe(true);
    expect(isValidSlug("a1b")).toBe(true);
  });

  it("拒绝不合规 slug", () => {
    expect(isValidSlug("ab")).toBe(false);
    expect(isValidSlug("UPPER")).toBe(false);
    expect(isValidSlug("-start")).toBe(false);
    expect(isValidSlug("end-")).toBe(false);
    expect(isValidSlug("has space")).toBe(false);
    expect(isValidSlug("")).toBe(false);
  });
});

describe("validateResourceInput", () => {
  const valid = {
    slug: "launcher",
    displayName: "Launcher",
    backendId: "backend-1",
    objectKey: "apps/launcher.zip",
    permissions: [],
  };

  it("角色去重并保留原值", () => {
    const { permissions } = validateResourceInput({ ...valid, permissions: ["role,operator", "editor", "editor"] });
    expect(permissions).toEqual(["role,operator", "editor"]);
  });

  it("角色字段只接受显式数组，空数组明确建为公开", () => {
    expect(() => validateResourceInput({ ...valid, permissions: undefined })).toThrow(ValidationError);
    expect(() => validateResourceInput({ ...valid, permissions: null })).toThrow(ValidationError);
    expect(validateResourceInput(valid).accessMode).toBe("public");
  });

  it("拒绝非法 slug / 空 displayName / 空 backendId", () => {
    expect(() => validateResourceInput({ ...valid, slug: "BAD" })).toThrow(ValidationError);
    expect(() => validateResourceInput({ ...valid, displayName: " " })).toThrow(ValidationError);
    expect(() => validateResourceInput({ ...valid, backendId: "" })).toThrow(ValidationError);
  });

  it("拒绝路径穿越与非法 objectKey", () => {
    expect(() => validateResourceInput({ ...valid, objectKey: "../secret" })).toThrow(ValidationError);
    expect(() => validateResourceInput({ ...valid, objectKey: "/abs/path" })).toThrow(ValidationError);
    expect(() => validateResourceInput({ ...valid, objectKey: "a\\b" })).toThrow(ValidationError);
    expect(() => validateResourceInput({ ...valid, objectKey: "" })).toThrow(ValidationError);
  });

  it("拒绝非法 sha256 与非数组 permissions", () => {
    expect(() => validateResourceInput({ ...valid, sha256: "xyz" })).toThrow(ValidationError);
    expect(() => validateResourceInput({ ...valid, permissions: "admin" })).toThrow(ValidationError);
    expect(() => validateResourceInput({ ...valid, permissions: [""] })).toThrow(ValidationError);
  });

  it("接受合法 sha256", () => {
    const sha = "a".repeat(64);
    expect(() => validateResourceInput({ ...valid, sha256: sha })).not.toThrow();
  });
});
