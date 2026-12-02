import { useEffect, useState } from "react";
import { ApiError, getJson } from "../api";
import { Badge, ErrorState, GlassCard, Loading, t } from "../components/ui";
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
  updatedAt: string;
}

type DetailState =
  | { status: "loading" }
  | { status: "found"; info: PublicResourceInfo; access: "public" | "granted" }
  | { status: "forbidden" }
  | { status: "not_found" }
  | { status: "error" };

export default function ResourcePage({ slug }: { slug: string }) {
  const [state, setState] = useState<DetailState>({ status: "loading" });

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
        else setState({ status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  if (state.status === "loading") return <Loading />;
  if (state.status === "not_found") return <ErrorState title={t.resource.notFoundTitle} hint={t.resource.notFoundHint} />;
  if (state.status === "forbidden") return <ErrorState title={t.resource.forbiddenTitle} hint={t.resource.forbiddenHint} />;
  if (state.status === "error") return <ErrorState title={t.resource.loadFailedTitle} hint={t.resource.loadFailedHint} />;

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
          <p className="hint">
            {state.access === "public" ? t.resource.publicHint : t.resource.grantedHint}
          </p>
        </div>
      </GlassCard>
    </div>
  );
}
