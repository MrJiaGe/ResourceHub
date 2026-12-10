import { getAuthConfig } from "../auth/config";
import { authenticateDownloadBearer, authenticateRequest, readBearerToken } from "../auth/middleware";
import { resolveAccess } from "../resources/access";
import type { ResourceSummary } from "../resources/types";
import type { Env } from "../types";

/** 获取地址与文件传输共用规则。取地址必须使用 Bearer，传输允许匿名公开下载和 RH 浏览器会话。 */
export async function authorizeDownload(env: Env, request: Request, resource: ResourceSummary | null) {
  if (request.method !== "POST" && resource?.accessMode === "public") return resolveAccess(resource);
  const token = readBearerToken(request);
  const external = token && resource?.externalAccess
    ? await authenticateDownloadBearer(env, token, resource.externalAccess)
    : undefined;
  if (external?.kind === "external") {
    return external.allowed ? { allowed: true, kind: "granted" } as const : { allowed: false, kind: "forbidden" } as const;
  }
  const user = external === undefined ? await authenticateRequest(env, request) : external?.user;
  if (!user) {
    if (request.method !== "POST" && resource) return resolveAccess(resource);
    return { allowed: false, kind: "unauthenticated" } as const;
  }
  if (!resource) return { allowed: false, kind: "forbidden" } as const;
  return resolveAccess(resource, user, getAuthConfig(env).clientId);
}
