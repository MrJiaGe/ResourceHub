// 极简路由：popstate 监听 + navigate；无第三方路由库
import { useSyncExternalStore } from "react";
import { isValidSlug } from "../shared/slug";

export type Route =
  | { name: "home" }
  | { name: "resource"; slug: string }
  | { name: "admin" }
  | { name: "adminBackends" }
  | { name: "adminResources" }
  | { name: "notFound" };

export function matchRoute(pathname: string): Route {
  if (pathname === "/") return { name: "home" };
  if (pathname.startsWith("/f/")) {
    const slug = pathname.slice("/f/".length);
    if (isValidSlug(slug)) return { name: "resource", slug };
  }
  if (pathname === "/admin") return { name: "admin" };
  if (pathname === "/admin/backends") return { name: "adminBackends" };
  if (pathname === "/admin/resources") return { name: "adminResources" };
  return { name: "notFound" };
}

function subscribe(callback: () => void): () => void {
  const handler = () => {
    currentSnapshot = window.location.pathname; // 浏览器前进/后退时同步快照
    callback();
  };
  window.addEventListener("popstate", handler);
  return () => window.removeEventListener("popstate", handler);
}

let currentSnapshot = window.location.pathname;

function getSnapshot(): string {
  return currentSnapshot;
}

/** 当前路径（响应 popstate 与本模块 navigate） */
export function usePathname(): string {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** 站内导航：pushState 并手动触发订阅 */
export function navigate(path: string): void {
  if (path === window.location.pathname) return;
  window.history.pushState(null, "", path);
  currentSnapshot = path;
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
}
