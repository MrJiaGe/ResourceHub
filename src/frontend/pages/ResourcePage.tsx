import { useEffect, useState } from "react";
import { ApiError, getJson, navigateToLogin } from "../api";
import { Badge, ErrorState, GlassCard, Loading, t } from "../components/ui";
import { useAuth } from "../context/AuthContext";
import { formatDate, formatFileSize } from "../utils/format";

interface PublicResourceInfo {
  slug: string;
  displayName: string;
  fileName: string;
  fileSize: number;
  contentType: string;
  description: string;
  versionLabel: string | null;
  sha256: string | null;
  publishedAt: string | null;
  updatedAt: string;
}

type DetailState =
  | { status: "loading" }
  | { status: "found"; info: PublicResourceInfo; access: "public" | "granted" }
  | { status: "forbidden" }
  | { status: "not_found" }
  | { status: "error" };

/**
 * 资源详情页：展示名称、文件名、大小、发布时间等信息并提供下载入口。
 * 受限资源对匿名用户返回 404，因此 404 状态额外提供「登录后重试」并回跳本页。
 * @param slug 资源永久链接标识（来自 /f/{slug}）
 */
export default function ResourcePage({ slug }: { slug: string }) {
  const [state, setState] = useState<DetailState>({ status: "loading" });
  const { user, loading: authLoading } = useAuth();

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    getJson<{ resource: PublicResourceInfo; access: "public" | "granted" }>(`/api/v1/resources/${slug}`)
      .then((json) => {
        if (!cancelled) setState({ status: "found", info: json.resource, access: json.access });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) setState({ status: "not_found" });
        else if (e instanceof ApiError && e.status === 403) setState({ status: "forbidden" });
        // 后端停用、存储不可用等 5xx：统一泛化提示，不透出内部原因
        else setState({ status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  if (state.status === "loading") return <Loading />;

  if (state.status === "not_found") {
    return (
      <ErrorState title={t.resource.notFoundTitle} hint={t.resource.notFoundHint}>
        {!authLoading && !user ? (
          <div className="actions">
            <button type="button" className="btn btn-primary" onClick={() => navigateToLogin(`/f/${slug}`)}>
              {t.resource.loginToRetry}
            </button>
          </div>
        ) : null}
      </ErrorState>
    );
  }

  if (state.status === "forbidden") {
    return <ErrorState title={t.resource.forbiddenTitle} hint={t.resource.forbiddenHint} />;
  }

  if (state.status === "error") {
    return <ErrorState title={t.resource.loadFailedTitle} hint={t.resource.loadFailedHint} />;
  }

  const info = state.info;

  return (
    <div className="container">
      <GlassCard>
        <div className="actions" style={{ marginTop: 0, marginBottom: "0.5rem" }}>
          <Badge tone={state.access === "public" ? "success" : "neutral"}>
            {state.access === "public" ? t.resource.publicBadge : t.resource.grantedBadge}
          </Badge>
        </div>
        <h1>{info.displayName}</h1>
        {info.description ? <p className="subtitle">{info.description}</p> : null}

        <div className="meta-list">
          <div className="row">
            <span className="key">{t.resource.fileName}</span>
            <span className="value">{info.fileName}</span>
          </div>
          <div className="row">
            <span className="key">{t.resource.fileSize}</span>
            <span className="value">{formatFileSize(info.fileSize)}</span>
          </div>
          {/*
            发布时间：publishedAt 为 null 表示历史记录无法恢复真实发布时间，
            此时回退展示 updatedAt，并在值后标注来源，避免把更新时间当作发布时间。
          */}
          <div className="row">
            <span className="key">{t.resource.publishedAt}</span>
            <span className="value">
              {formatDate(info.publishedAt ?? info.updatedAt)}
              {info.publishedAt ? null : <span className="meta-note">{t.resource.publishedAtFallback}</span>}
            </span>
          </div>
          <div className="row">
            <span className="key">{t.resource.updatedAt}</span>
            <span className="value">{formatDate(info.updatedAt)}</span>
          </div>
          {info.versionLabel ? (
            <div className="row">
              <span className="key">{t.resource.version}</span>
              <span className="value">{info.versionLabel}</span>
            </div>
          ) : null}
          {info.sha256 ? (
            <div className="row">
              <span className="key">{t.resource.sha256}</span>
              <span className="value">{info.sha256}</span>
            </div>
          ) : null}
        </div>

        <div className="download-area">
          <a className="btn btn-primary btn-lg" href={`/d/${slug}`}>
            {t.resource.download}
          </a>
          <p className="hint">{state.access === "public" ? t.resource.publicHint : t.resource.grantedHint}</p>
        </div>
      </GlassCard>
    </div>
  );
}
