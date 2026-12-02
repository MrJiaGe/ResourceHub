import { GlassCard, t } from "../components/ui";
import { useSite } from "../context/SiteContext";

export default function Home() {
  const site = useSite();
  const description = site.siteDescription || "开源资源下载与分发平台";

  return (
    <div className="container">
      <GlassCard>
        <h1>{site.siteName}</h1>
        <p className="subtitle">{description}</p>
        <p className="hint">
          通过资源永久链接获取软件安装包与更新包：详情页 <code>/f/&lt;slug&gt;</code>，直接下载{" "}
          <code>/d/&lt;slug&gt;</code>。
        </p>
      </GlassCard>
    </div>
  );
}
