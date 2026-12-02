import { getSiteOrigin } from "./config";

export function isTrustedBrowserOrigin(siteUrl: string | undefined, request: Request): boolean {
  return request.headers.get("Origin") === getSiteOrigin(siteUrl);
}
