import { useEffect, useState } from "react";
import { ApiError, navigateToLogin } from "./api";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { SiteProvider, useSite } from "./context/SiteContext";
import { Button, ErrorState, ToastProvider, t, useToast } from "./components/ui";
import { matchRoute, navigate, usePathname } from "./router";
import Home from "./pages/Home";
import ResourcePage from "./pages/ResourcePage";
import AdminHome from "./pages/admin/AdminHome";
import BackendsPage from "./pages/admin/BackendsPage";
import ResourcesPage from "./pages/admin/ResourcesPage";

type Theme = "light" | "dark";

function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

function Header() {
  const site = useSite();
  const { user, loading, logout } = useAuth();
  const { showToast } = useToast();
  const pathname = usePathname();
  const [loggingOut, setLoggingOut] = useState(false);
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem("theme");
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const toggleTheme = () => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    localStorage.setItem("theme", next);
    setTheme(next);
  };

  const onLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
    } catch (e) {
      // 登出失败不可静默：旧会话可能仍然有效
      const message = e instanceof ApiError ? e.message : "登出失败，请稍后重试";
      showToast(`登出失败：${message}`, "error");
      setLoggingOut(false);
    }
  };

  const onLink = (path: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    navigate(path);
  };

  return (
    <header className="app-header">
      <a href="/" className="brand" onClick={onLink("/")}>
        {site.siteLogoUrl ? <img src={site.siteLogoUrl} alt="" /> : null}
        {site.siteName}
      </a>
      <span className="spacer" />
      {user?.isAdmin ? (
        <a href="/admin" className="btn btn-ghost" onClick={onLink("/admin")}>
          {t.site.admin}
        </a>
      ) : null}
      <Button variant="ghost" onClick={toggleTheme} title={t.site.themeToggle}>
        {theme === "dark" ? "浅色" : "深色"}
      </Button>
      {!loading && user ? (
        <Button variant="ghost" onClick={() => void onLogout()} disabled={loggingOut}>
          {t.site.logout}
        </Button>
      ) : null}
      {!loading && !user ? (
        <Button variant="ghost" onClick={() => navigateToLogin(pathname)}>
          {t.site.login}
        </Button>
      ) : null}
    </header>
  );
}

function Routes() {
  const pathname = usePathname();
  const route = matchRoute(pathname);
  switch (route.name) {
    case "home":
      return <Home />;
    case "resource":
      return <ResourcePage slug={route.slug} />;
    case "admin":
      return <AdminHome />;
    case "adminBackends":
      return <BackendsPage />;
    case "adminResources":
      return <ResourcesPage />;
    default:
      return <ErrorState title="404" hint="页面不存在" />;
  }
}

export default function App() {
  return (
    <SiteProvider>
      <AuthProvider>
        <ToastProvider>
          <Header />
          <main className="app-main">
            <Routes />
          </main>
        </ToastProvider>
      </AuthProvider>
    </SiteProvider>
  );
}
