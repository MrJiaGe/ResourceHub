import { useCallback, useEffect, useState } from "react";
import { ApiError, delJson, getJson, patchJson, postJson, putJson } from "../../api";
import {
  Badge,
  Button,
  Confirm,
  Field,
  GlassCard,
  Loading,
  ToastProvider,
  useConfirm,
  useToast,
  t,
} from "../../components/ui";
import { formatDate, formatFileSize, joinRoleList, parseRoleList } from "../../utils/format";
import { navigate } from "../../router";

interface ResourceSummary {
  id: string;
  slug: string;
  displayName: string;
  fileName: string;
  fileSize: number;
  description: string;
  backendId: string;
  objectKey: string;
  versionLabel: string | null;
  sha256: string | null;
  published: boolean;
  cachePolicy: string;
  permissions: string[];
  updatedAt: string;
}

interface BackendOption {
  id: string;
  name: string;
  enabled: boolean;
}

interface ResourceForm {
  slug: string;
  displayName: string;
  description: string;
  backendId: string;
  objectKey: string;
  versionLabel: string;
  sha256: string;
  permissions: string; // 逗号分隔（表单形态）
  cachePolicy: string;
  published: boolean;
}

const emptyForm: ResourceForm = {
  slug: "",
  displayName: "",
  description: "",
  backendId: "",
  objectKey: "",
  versionLabel: "",
  sha256: "",
  permissions: "",
  cachePolicy: "public",
  published: true,
};

const PAGE_SIZE = 20;

function ResourcesPageInner() {
  const { showToast } = useToast();
  const { confirmState, ask, close } = useConfirm();
  const [items, setItems] = useState<ResourceSummary[] | null>(null);
  const [backends, setBackends] = useState<BackendOption[]>([]);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [editing, setEditing] = useState<{ id: string | null; form: ResourceForm } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (pageOffset: number) => {
      try {
        const json = await getJson<{ resources: ResourceSummary[] }>(
          `/api/v1/admin/resources?limit=${PAGE_SIZE}&offset=${pageOffset}`,
        );
        setItems(json.resources);
        setHasMore(json.resources.length === PAGE_SIZE);
        setOffset(pageOffset);
      } catch (e) {
        setItems([]);
        if (e instanceof ApiError) showToast(e.message, "error");
      }
    },
    [showToast],
  );

  useEffect(() => {
    void load(0);
  }, [load]);

  useEffect(() => {
    getJson<{ backends: BackendOption[] }>("/api/v1/admin/backends")
      .then((json) => setBackends(json.backends))
      .catch(() => setBackends([]));
  }, []);

  const save = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      const form = editing.form;
      const body: Record<string, unknown> = {
        slug: form.slug,
        displayName: form.displayName,
        description: form.description,
        backendId: form.backendId,
        objectKey: form.objectKey,
        versionLabel: form.versionLabel || undefined,
        sha256: form.sha256 || undefined,
        permissions: parseRoleList(form.permissions),
        cachePolicy: form.cachePolicy,
      };
      if (editing.id === null) {
        body.published = form.published;
        await postJson("/api/v1/admin/resources", body);
      } else {
        await putJson(`/api/v1/admin/resources/${editing.id}`, body);
      }
      showToast(t.admin.saved);
      setEditing(null);
      await load(offset);
    } catch (e) {
      if (e instanceof ApiError) showToast(e.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const togglePublished = async (item: ResourceSummary) => {
    try {
      await patchJson(`/api/v1/admin/resources/${item.id}/published`, { published: !item.published });
      await load(offset);
    } catch (e) {
      if (e instanceof ApiError) showToast(e.message, "error");
    }
  };

  const remove = async (id: string) => {
    try {
      await delJson(`/api/v1/admin/resources/${id}`);
      showToast(t.admin.deleted);
      await load(offset);
    } catch (e) {
      if (e instanceof ApiError) showToast(e.message, "error");
    } finally {
      close();
    }
  };

  return (
    <div className="container">
      <GlassCard className="compact">
        <div className="actions" style={{ marginTop: 0 }}>
          <Button onClick={() => setEditing({ id: null, form: { ...emptyForm, backendId: backends[0]?.id ?? "" } })}>
            {t.admin.publish}
          </Button>
          <Button variant="ghost" onClick={() => navigate("/admin")}>
            ← {t.admin.title}
          </Button>
        </div>
      </GlassCard>

      {editing ? (
        <GlassCard>
          <h2>{editing.id === null ? t.admin.publish : t.admin.editResource}</h2>
          <div className="form-grid">
            <Field label={t.admin.slug} hint="/f/{slug} · /d/{slug}">
              <input
                type="text"
                value={editing.form.slug}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, slug: e.target.value } })}
              />
            </Field>
            <Field label={t.admin.displayName}>
              <input
                type="text"
                value={editing.form.displayName}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, displayName: e.target.value } })}
              />
            </Field>
            <Field label={t.admin.backend}>
              <select
                value={editing.form.backendId}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, backendId: e.target.value } })}
              >
                {backends.length === 0 ? <option value="">（{t.common.empty}）</option> : null}
                {backends.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                    {b.enabled ? "" : `（${t.admin.disabled}）`}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t.admin.objectKey}>
              <input
                type="text"
                placeholder="apps/launcher.zip"
                value={editing.form.objectKey}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, objectKey: e.target.value } })}
              />
            </Field>
            <Field label={t.admin.versionLabel}>
              <input
                type="text"
                value={editing.form.versionLabel}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, versionLabel: e.target.value } })}
              />
            </Field>
            <Field label={t.admin.sha256}>
              <input
                type="text"
                value={editing.form.sha256}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, sha256: e.target.value } })}
              />
            </Field>
            <Field label={t.admin.permissions} hint={t.admin.permissionsHint}>
              <input
                type="text"
                value={editing.form.permissions}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, permissions: e.target.value } })}
              />
            </Field>
            <Field label={t.admin.cachePolicy}>
              <select
                value={editing.form.cachePolicy}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, cachePolicy: e.target.value } })}
              >
                <option value="public">{t.admin.cachePolicyPublic}</option>
                <option value="no-store">{t.admin.cachePolicyNoStore}</option>
              </select>
            </Field>
          </div>
          <Field label={t.admin.description}>
            <textarea
              value={editing.form.description}
              onChange={(e) => setEditing({ ...editing, form: { ...editing.form, description: e.target.value } })}
            />
          </Field>
          {editing.id !== null ? (
            <p className="field-hint">
              对象 Key 或后端变更时将重新采集 S3 元数据；permissions 为全量替换语义。
            </p>
          ) : null}
          {editing.id === null ? (
            <Field label="状态">
              <select
                value={editing.form.published ? "1" : "0"}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, published: e.target.value === "1" } })}
              >
                <option value="1">{t.admin.statusPublished}</option>
                <option value="0">{t.admin.statusUnpublished}</option>
              </select>
            </Field>
          ) : null}
          <div className="actions">
            <Button onClick={save} disabled={busy}>
              {t.admin.save}
            </Button>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              {t.admin.cancel}
            </Button>
          </div>
        </GlassCard>
      ) : null}

      <GlassCard className="compact">
        {items === null ? (
          <Loading />
        ) : items.length === 0 ? (
          <p className="hint center">{t.common.empty}</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t.admin.slug}</th>
                  <th>{t.admin.displayName}</th>
                  <th>{t.resource.fileSize}</th>
                  <th>状态</th>
                  <th>{t.admin.permissions}</th>
                  <th>{t.resource.updatedAt}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td>{item.slug}</td>
                    <td>{item.displayName}</td>
                    <td>{formatFileSize(item.fileSize)}</td>
                    <td>
                      <Badge tone={item.published ? "success" : "danger"}>
                        {item.published ? t.admin.statusPublished : t.admin.statusUnpublished}
                      </Badge>
                    </td>
                    <td className="wrap">
                      {item.permissions.length === 0 ? t.resource.publicBadge : joinRoleList(item.permissions)}
                    </td>
                    <td>{formatDate(item.updatedAt)}</td>
                    <td>
                      <div className="actions" style={{ marginTop: 0 }}>
                        <Button variant="ghost" onClick={() => navigate(`/f/${item.slug}`)}>
                          {t.resource.download.replace("文件", "")}
                        </Button>
                        <Button
                          variant="ghost"
                          onClick={() =>
                            setEditing({
                              id: item.id,
                              form: {
                                slug: item.slug,
                                displayName: item.displayName,
                                description: item.description,
                                backendId: item.backendId,
                                objectKey: item.objectKey,
                                versionLabel: item.versionLabel ?? "",
                                sha256: item.sha256 ?? "",
                                permissions: joinRoleList(item.permissions),
                                cachePolicy: ["public", "no-store"].includes(item.cachePolicy)
                                  ? item.cachePolicy
                                  : "no-store",
                                published: item.published,
                              },
                            })
                          }
                        >
                          {t.admin.edit}
                        </Button>
                        <Button variant="ghost" onClick={() => togglePublished(item)}>
                          {item.published ? t.admin.unpublish : t.admin.publishToggle}
                        </Button>
                        <Button
                          variant="danger"
                          onClick={() => ask(t.admin.delete, t.admin.deleteResourceConfirm, () => remove(item.id))}
                        >
                          {t.admin.delete}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="actions">
          <Button variant="ghost" disabled={offset === 0} onClick={() => load(Math.max(0, offset - PAGE_SIZE))}>
            {t.admin.prevPage}
          </Button>
          <Button variant="ghost" disabled={!hasMore} onClick={() => load(offset + PAGE_SIZE)}>
            {t.admin.nextPage}
          </Button>
        </div>
      </GlassCard>

      {confirmState ? (
        <Confirm
          title={confirmState.title}
          message={confirmState.message}
          onConfirm={confirmState.onConfirm}
          onCancel={close}
        />
      ) : null}
    </div>
  );
}

export default function ResourcesPage() {
  return (
    <ToastProvider>
      <ResourcesPageInner />
    </ToastProvider>
  );
}
