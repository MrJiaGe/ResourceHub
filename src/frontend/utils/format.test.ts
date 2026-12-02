import { describe, expect, it } from "vitest";
import { formatDate, formatFileSize, joinRoleList, parseRoleList } from "./format";

describe("formatFileSize", () => {
  it("字节与边界", () => {
    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(1023)).toBe("1023 B");
    expect(formatFileSize(1024)).toBe("1.0 KB");
  });

  it("KB/MB/GB 进制", () => {
    expect(formatFileSize(1024 * 1024)).toBe("1.0 MB");
    expect(formatFileSize(5 * 1024 * 1024 * 1024)).toBe("5.0 GB");
    expect(formatFileSize(2048)).toBe("2.0 KB");
  });

  it("大数值小数位", () => {
    expect(formatFileSize(1536 * 1024 * 1024)).toBe("1.5 GB");
  });

  it("非法输入返回占位符", () => {
    expect(formatFileSize(-1)).toBe("—");
    expect(formatFileSize(Number.NaN)).toBe("—");
  });
});

describe("formatDate", () => {
  it("格式化合法 ISO 时间", () => {
    const out = formatDate("2026-12-02T00:00:00.000Z");
    expect(out).not.toBe("—");
    expect(out).toContain("2026");
  });

  it("非法输入返回占位符", () => {
    expect(formatDate("")).toBe("—");
    expect(formatDate("not-a-date")).toBe("—");
  });
});

describe("parseRoleList / joinRoleList", () => {
  it("逗号分隔、去空白、去重", () => {
    expect(parseRoleList(" admin , editor ,admin, ")).toEqual(["admin", "editor"]);
    expect(parseRoleList("")).toEqual([]);
    expect(parseRoleList(",,,")).toEqual([]);
  });

  it("join 为逗号分隔", () => {
    expect(joinRoleList(["admin", "editor"])).toBe("admin, editor");
    expect(joinRoleList([])).toBe("");
  });

  it("往返一致", () => {
    const roles = ["a", "b"];
    expect(parseRoleList(joinRoleList(roles))).toEqual(roles);
  });
});
