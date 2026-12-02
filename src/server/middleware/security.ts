// 安全响应头中间件：附加到所有 Worker 生成的响应（API/下载）
// 注意：流式 Response 的 headers 不可变，必须整体替换响应对象
import type { Context, Next } from "hono";

export async function securityHeaders(c: Context, next: Next): Promise<void> {
  await next();
  const headers = new Headers(c.res.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("X-Frame-Options", "DENY");
  c.res = new Response(c.res.body, {
    status: c.res.status,
    statusText: c.res.statusText,
    headers,
    encodeBody: "manual",
  });
}
