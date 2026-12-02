import { useAuth } from "../../context/AuthContext";
import { GlassCard, Loading, t } from "../../components/ui";
import { navigate } from "../../router";

export default function AdminHome() {
  const { user, loading } = useAuth();

  if (loading) return <Loading />;
  if (!user?.isAdmin) {
    return (
      <GlassCard>
        <h1>{t.admin.needLoginTitle}</h1>
        <p className="subtitle">{t.admin.needLoginHint}</p>
        <div className="actions">
          <a className="btn btn-primary" href="/api/v1/auth/login?return_to=%2Fadmin">
            {t.admin.loginButton}
          </a>
        </div>
      </GlassCard>
    );
  }

  return (
    <div className="container">
      <GlassCard>
        <h1>{t.admin.title}</h1>
        <p className="subtitle">{user.subject}</p>
      </GlassCard>
      <div className="entry-grid">
        <a
          href="/admin/backends"
          className="card"
          onClick={(e) => {
            e.preventDefault();
            navigate("/admin/backends");
          }}
        >
          <h2>{t.admin.backends}</h2>
          <p className="subtitle">{t.admin.backendsDesc}</p>
        </a>
        <a
          href="/admin/resources"
          className="card"
          onClick={(e) => {
            e.preventDefault();
            navigate("/admin/resources");
          }}
        >
          <h2>{t.admin.resources}</h2>
          <p className="subtitle">{t.admin.resourcesDesc}</p>
        </a>
      </div>
    </div>
  );
}
