// 登录状态上下文：GET /api/v1/auth/me（失败/401 视为未登录）
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiError, getJson, logout as logoutRequest, navigateToLogin } from "../api";

export interface AuthUser {
  subject: string;
  roles: string[];
  isAdmin: boolean;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  refresh: () => Promise<void>;
  login: (returnTo: string) => void;
  /** 服务端登出；失败时 reject ApiError（旧会话可能仍有效，由调用方提示） */
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  refresh: async () => undefined,
  login: () => undefined,
  logout: async () => undefined,
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const me = await getJson<AuthUser>("/api/v1/auth/me");
      setUser(me);
    } catch (e) {
      // 401/503 均视为未登录（fail closed，不展示管理入口）
      setUser(null);
      if (e instanceof ApiError && e.code === "config_error") {
        console.warn("认证服务未配置：", e.message);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = useCallback((returnTo: string) => navigateToLogin(returnTo), []);
  // 登出成功后由 api.logout 负责跳转；本地状态无需刷新（页面即将离开）
  const logout = useCallback(() => logoutRequest(), []);

  return <AuthContext.Provider value={{ user, loading, refresh, login, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
