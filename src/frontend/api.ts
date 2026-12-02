// API 客户端：统一 JSON 请求与错误解析（后端错误结构 { error: { code, message } }）
export class ApiError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError("network_error", "网络请求失败，请稍后重试", 0);
  }

  if (res.status === 204) return undefined as T;

  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    // 非 JSON 响应（如网关错误页）
    if (!res.ok) throw new ApiError("bad_response", `请求失败（HTTP ${res.status}）`, res.status);
    return undefined as T;
  }

  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string } })?.error;
    throw new ApiError(err?.code ?? "unknown", err?.message ?? `请求失败（HTTP ${res.status}）`, res.status);
  }
  return json as T;
}

export const getJson = <T>(url: string) => request<T>("GET", url);
export const postJson = <T>(url: string, body?: unknown) => request<T>("POST", url, body);
export const putJson = <T>(url: string, body: unknown) => request<T>("PUT", url, body);
export const patchJson = <T>(url: string, body: unknown) => request<T>("PATCH", url, body);
export const delJson = <T>(url: string) => request<T>("DELETE", url);

/** 登录跳转：携带 return_to 回原页面（后端有白名单校验） */
export function navigateToLogin(returnTo: string): void {
  window.location.assign(`/api/v1/auth/login?return_to=${encodeURIComponent(returnTo)}`);
}

/**
 * 解析后端返回的登出跳转地址：允许站内相对路径与 http(s) 绝对地址
 * （OIDC End Session Endpoint 可能位于 IdP 域），其余协议一律回落到首页。
 * @param value 后端给出的跳转地址
 * @returns 可安全导航的目标地址
 */
function resolveRedirect(value: string | undefined): string {
  if (!value) return "/";
  try {
    const url = new URL(value, window.location.origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "/";
    return url.href;
  } catch {
    return "/";
  }
}

/**
 * 登出：POST /api/v1/auth/logout 销毁服务端会话，成功后导航到后端给出的地址。
 * 请求体为空 JSON 对象，确保携带 application/json 以通过服务端的媒体类型校验。
 * 失败时抛出 ApiError，由调用方展示可见错误（旧会话可能仍然有效）。
 */
export async function logout(): Promise<void> {
  const json = await postJson<{ redirectTo?: string }>("/api/v1/auth/logout", {});
  window.location.assign(resolveRedirect(json?.redirectTo));
}
