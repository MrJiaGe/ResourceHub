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
import { formatDate, formatFileSize, joinRoleLines, parseRoleLines } from "../../utils/format";
import { navigate } from "../../router";
import { ExternalApiAccessFields } from "./ExternalApiAccessFields";
import type { ExternalApiAccess } from "../../../server/resources/types";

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
  allowedClientIds: string[] | null;
  externalAccess: ExternalApiAccess | null;
  accessMode: AccessMode;
  revision: number;
  updatedAt: string;
}

interface BackendOption {
  id: string;
  name: string;
  enabled: boolean;
}

type AccessMode = "public" | "restricted";

interface ResourceForm {
  slug: string;
  displayName: string;
  fileName: string;
  description: string;
  backendId: string;
  objectKey: string;
  versionLabel: string;
  sha256: string;
  /** 角色列表（表单形态：每行一个角色） */
  rolesText: string;
  /** 跨 appid 放行勾选；勾选后按 clientIdsText 白名单（空或 * 为通配）放行其他应用令牌 */
  crossApp: boolean;
  /** 跨 appid 白名单（表单形态：每行一个 appid，可填 *） */
  clientIdsText: string;
  externalAccess: ExternalApiAccess | null;
  accessMode: AccessMode;
  cachePolicy: string;
  published: boolean;
  /** 编辑时携带的读到的版本号（并发冲突检测）；新建时为空 */
  revision?: number;
}

const emptyForm: ResourceForm = {
  slug: "",
  displayName: "",
  fileName: "",
  description: "",
  backendId: "",
  objectKey: "",
  versionLabel: "",
  sha256: "",
  rolesText: "",
  crossApp: false,
  clientIdsText: "",
  externalAccess: null,
  accessMode: "public",
  cachePolicy: "public",
  published: true,
};

/**
 * 后端缓存策略 → 表单选项值。
 * public 表示允许 Worker 内部缓存；no-store（含存量值 private-no-store）表示不写内部缓存。
 * 客户端下载响应与此无关，始终不缓存。
 * @param policy 后端返回的 cachePolicy
 * @returns 表单可选项 "public" | "no-store"
 */
function toCachePolicyOption(policy: string): "public" | "no-store" {
  return policy === "public" ? "public" : "no-store";
}

/** 与后端 validate.ts 的 isValidSlug 保持一致：3-64 位，首尾为小写字母或数字 */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

const PAGE_SIZE = 20;

function ResourcesPageInner() {
  const { showToast } = useToast();
  const { confirmState, ask, close } = useConfirm();
  const [items, setItems] = useState<ResourceSummary[] | null>(null);
  const [backends, setBackends] = useState<BackendOption[] | null>(null);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [editing, setEditing] = useState<{ id: string | null; form: ResourceForm } | null>(null);
  const [busy, setBusy] = useState(false);

  /**
   * 拉取资源列表。
   * @param pageOffset 分页偏移
   */
  const load = useCallback(
    async (pageOffset: number): Promise<void> => {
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
      .catch((error: unknown) => {
        setBackends([]);
        showToast(error instanceof ApiError ? error.message : t.admin.loadFailed, "error");
      });
  }, [showToast]);

  const patchForm = (patch: Partial<ResourceForm>) => {
    setEditing((prev) => (prev ? { ...prev, form: { ...prev.form, ...patch } } : prev));
  };

  /** 表单校验：返回错误文案，null 表示通过 */
  const validate = (form: ResourceForm, isCreate: boolean): string | null => {
    if (isCreate && !SLUG_PATTERN.test(form.slug.trim())) {
      return "Slug 需为 3-64 位小写字母、数字或连字符，且首尾为字母或数字";
    }
    if (!form.displayName.trim()) return "请填写展示名称";
    if (!form.backendId) return "请选择存储后端";
    if (!form.objectKey.trim()) return "请填写 S3 对象 Key";
    if (form.accessMode === "restricted") {
      const access = form.externalAccess;
      if (!access && parseRoleLines(form.rolesText).length === 0) return t.admin.restrictedAccessRequired;
      if (access && (!access.audience.trim() || !access.clientId.trim() || !access.scope.trim())) {
        return t.admin.externalAccessInvalid;
      }
    }
    if (form.crossApp && form.accessMode === "restricted") {
      const ids = parseRoleLines(form.clientIdsText);
      const wildcardCount = ids.filter((id) => id === "*").length;
      if (wildcardCount > 1 || (wildcardCount === 1 && ids.length > 1)) return t.admin.crossAppInvalid;
      if (wildcardCount === 0 && ids.some((id) => !/^[\w-]{3,64}$/.test(id))) return t.admin.crossAppInvalid;
    }
    return null;
  };

  const save = async () => {
    if (!editing) return;
    const isCreate = editing.id === null;
    const form = editing.form;
    const invalid = validate(form, isCreate);
    if (invalid) {
      showToast(invalid, "error");
      return;
    }

    setBusy(true);
    try {
      // permissions 始终显式提交：公开模式为 []，受限模式为逐行解析后的角色
      const permissions = form.accessMode === "restricted" ? parseRoleLines(form.rolesText) : [];
      // 跨 appid：未勾选提交 null（仅本平台应用）；勾选时含 * 或留空提交 []（通配），否则为白名单
      const crossAppIds = parseRoleLines(form.clientIdsText);
      const allowedClientIds = !form.crossApp || form.accessMode !== "restricted"
        ? null
        : crossAppIds.includes("*") || crossAppIds.length === 0 ? [] : crossAppIds;
      const body: Record<string, unknown> = {
        slug: form.slug.trim(),
        displayName: form.displayName.trim(),
        fileName: form.fileName.trim() || undefined,
        description: form.description,
        backendId: form.backendId,
        objectKey: form.objectKey.trim(),
        versionLabel: form.versionLabel.trim() || undefined,
        sha256: form.sha256.trim() || undefined,
        permissions,
        allowedClientIds,
        externalAccess: form.accessMode === "restricted" && form.externalAccess ? {
          audience: form.externalAccess.audience.trim(),
          clientId: form.externalAccess.clientId.trim(),
          scope: form.externalAccess.scope.trim(),
        } : null,
        cachePolicy: form.cachePolicy,
      };
      if (!isCreate && form.revision !== undefined) body.revision = form.revision;
      if (isCreate) {
        body.published = form.published;
        await postJson("/api/v1/admin/resources", body);
      } else {
        await putJson(`/api/v1/admin/resources/${editing.id}`, body);
      }
      showToast(t.admin.saved);
      setEditing(null);
      await load(offset);
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : t.admin.saveFailed, "error");
      if (!isCreate && e instanceof ApiError && e.status === 409) await load(offset);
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
          <Button
            disabled={backends === null || busy}
            onClick={() => setEditing({
              id: null,
              form: { ...emptyForm, backendId: backends?.find((backend) => backend.enabled)?.id ?? "" },
            })}
          >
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
            <Field label={t.admin.slug} hint={editing.id === null ? "/f/{slug} · /d/{slug}" : t.admin.slugImmutableHint}>
              <input
                type="text"
                value={editing.form.slug}
                disabled={editing.id !== null}
                onChange={(e) => patchForm({ slug: e.target.value })}
              />
            </Field>
            <Field label={t.admin.displayName}>
              <input type="text" value={editing.form.displayName} onChange={(e) => patchForm({ displayName: e.target.value })} />
            </Field>
            <Field
              label={t.admin.fileName}
              hint={editing.id === null ? t.admin.fileNameHintCreate : t.admin.fileNameHintEdit}
            >
              <input
                type="text"
                placeholder="launcher-1.0.0.zip"
                value={editing.form.fileName}
                onChange={(e) => patchForm({ fileName: e.target.value })}
              />
            </Field>
            <Field label={t.admin.backend}>
              <select value={editing.form.backendId} onChange={(e) => patchForm({ backendId: e.target.value })}>
                <option value="" disabled>
                  {backends?.some((backend) => backend.enabled) ? t.admin.chooseBackend : t.admin.noEnabledBackends}
                </option>
                {backends?.map((b) => (
                  <option key={b.id} value={b.id} disabled={!b.enabled}>
                    {b.name}
                    {b.enabled ? "" : `（${t.admin.disabled}）`}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t.admin.objectKey} hint={t.admin.objectKeyHint}>
              <input
                type="text"
                placeholder="apps/launcher.zip"
                value={editing.form.objectKey}
                onChange={(e) => patchForm({ objectKey: e.target.value })}
              />
            </Field>
            <Field label={t.admin.versionLabel}>
              <input
                type="text"
                value={editing.form.versionLabel}
                onChange={(e) => patchForm({ versionLabel: e.target.value })}
              />
            </Field>
            <Field label={t.admin.sha256} hint={t.admin.sha256Hint}>
              <input type="text" value={editing.form.sha256} onChange={(e) => patchForm({ sha256: e.target.value })} />
            </Field>
            <Field label={t.admin.accessMode}>
              <select
                value={editing.form.accessMode}
                onChange={(e) => patchForm({ accessMode: e.target.value === "restricted" ? "restricted" : "public" })}
              >
                <option value="public">{t.admin.accessPublic}</option>
                <option value="restricted">{t.admin.accessRestricted}</option>
              </select>
            </Field>
            <Field label={t.admin.cachePolicy} hint={t.admin.cachePolicyHint}>
              <select value={editing.form.cachePolicy} onChange={(e) => patchForm({ cachePolicy: e.target.value })}>
                <option value="public">{t.admin.cachePolicyPublic}</option>
                <option value="no-store">{t.admin.cachePolicyNoStore}</option>
              </select>
            </Field>
          </div>
          {editing.form.accessMode === "restricted" ? (
            <>
              <ExternalApiAccessFields
                key={editing.id ?? "new"}
                value={editing.form.externalAccess}
                onChange={(externalAccess) => patchForm({ externalAccess })}
              />
              <Field label={t.admin.permissions} hint={t.admin.permissionsHint}>
                <textarea
                  rows={4}
                  placeholder={"role-a\nrole-b"}
                  value={editing.form.rolesText}
                  onChange={(e) => patchForm({ rolesText: e.target.value })}
                />
              </Field>
              <Field label={t.admin.crossApp} hint={t.admin.crossAppHint}>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={editing.form.crossApp}
                    onChange={(e) => patchForm({ crossApp: e.target.checked })}
                  />
                  <span>{t.admin.crossApp}</span>
                </label>
              </Field>
              {editing.form.crossApp ? (
                <Field label={`${t.admin.crossApp} - appid 列表`} hint={t.admin.crossAppWildcardHint}>
                  <textarea
                    rows={3}
                    placeholder={"app-a\napp-b\n*"}
                    value={editing.form.clientIdsText}
                    onChange={(e) => patchForm({ clientIdsText: e.target.value })}
                  />
                </Field>
              ) : null}
            </>
          ) : null}
          <Field label={t.admin.description}>
            <textarea value={editing.form.description} onChange={(e) => patchForm({ description: e.target.value })} />
          </Field>
          {editing.id !== null ? <p className="field-hint">{t.admin.metadataHint}</p> : null}
          {editing.id === null ? (
            <Field label={t.admin.status}>
              <select
                value={editing.form.published ? "1" : "0"}
                onChange={(e) => patchForm({ published: e.target.value === "1" })}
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
                  <th>{t.admin.status}</th>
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
                      {item.accessMode === "restricted"
                        ? item.permissions.length > 0
                          ? item.permissions.join("、")
                          : item.externalAccess ? t.admin.externalAccess : t.admin.restrictedNoRoles
                        : t.resource.publicBadge}
                      {item.accessMode === "restricted" && item.allowedClientIds !== null ? (
                        <>
                          <br />
                          {item.allowedClientIds.length === 0
                            ? `${t.admin.crossAppPrefix}: ${t.admin.crossAppWildcardLabel}`
                            : `${t.admin.crossAppPrefix}: ${item.allowedClientIds.join("、")}`}
                        </>
                      ) : null}
                    </td>
                    <td>{formatDate(item.updatedAt)}</td>
                    <td>
                      <div className="actions" style={{ marginTop: 0 }}>
                        <Button variant="ghost" onClick={() => navigate(`/f/${item.slug}`)}>
                          {t.admin.detail}
                        </Button>
                        <Button
                          variant="ghost"
                          onClick={() =>
                            setEditing({
                              id: item.id,
                              form: {
                                slug: item.slug,
                                displayName: item.displayName,
                                fileName: item.fileName,
                                description: item.description,
                                backendId: item.backendId,
                                objectKey: item.objectKey,
                                versionLabel: item.versionLabel ?? "",
                                sha256: item.sha256 ?? "",
                                rolesText: joinRoleLines(item.permissions),
                                crossApp: item.allowedClientIds !== null,
                                clientIdsText: item.allowedClientIds !== null && item.allowedClientIds.length > 0
                                  ? joinRoleLines(item.allowedClientIds)
                                  : item.allowedClientIds !== null ? "*" : "",
                                externalAccess: item.externalAccess,
                                accessMode: item.accessMode === "restricted" || item.permissions.length > 0
                                  ? "restricted"
                                  : "public",
                                cachePolicy: toCachePolicyOption(item.cachePolicy),
                                published: item.published,
                                revision: item.revision,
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
