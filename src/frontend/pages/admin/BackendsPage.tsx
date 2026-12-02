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
import { navigate } from "../../router";

interface BackendSummary {
  id: string;
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  pathStyle: boolean;
  enabled: boolean;
  hasSecret: boolean;
  createdAt: string;
  updatedAt: string;
}

interface BackendForm {
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  pathStyle: boolean;
  enabled: boolean;
}

const emptyForm: BackendForm = {
  name: "",
  endpoint: "",
  region: "",
  bucket: "",
  accessKeyId: "",
  secretAccessKey: "",
  pathStyle: true,
  enabled: true,
};

function BackendsPageInner() {
  const { showToast } = useToast();
  const { confirmState, ask, close } = useConfirm();
  const [items, setItems] = useState<BackendSummary[] | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; form: BackendForm } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const json = await getJson<{ backends: BackendSummary[] }>("/api/v1/admin/backends");
      setItems(json.backends);
    } catch (e) {
      setItems([]);
      if (e instanceof ApiError) showToast(e.message, "error");
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      const body = { ...editing.form };
      if (!body.secretAccessKey) delete (body as Partial<BackendForm>).secretAccessKey;
      if (editing.id === null) {
        await postJson("/api/v1/admin/backends", body);
      } else {
        await putJson(`/api/v1/admin/backends/${editing.id}`, body);
      }
      showToast(t.admin.saved);
      setEditing(null);
      await load();
    } catch (e) {
      if (e instanceof ApiError) showToast(e.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const testConnection = async (id: string) => {
    try {
      const json = await postJson<{ result: { ok: boolean; message: string } }>(
        `/api/v1/admin/backends/${id}/test`,
      );
      showToast(json.result.message, json.result.ok ? "info" : "error");
    } catch (e) {
      if (e instanceof ApiError) showToast(`${t.admin.testFailed}: ${e.message}`, "error");
    }
  };

  const toggleEnabled = async (item: BackendSummary) => {
    try {
      await patchJson(`/api/v1/admin/backends/${item.id}/enabled`, { enabled: !item.enabled });
      await load();
    } catch (e) {
      if (e instanceof ApiError) showToast(e.message, "error");
    }
  };

  const remove = async (id: string) => {
    try {
      await delJson(`/api/v1/admin/backends/${id}`);
      showToast(t.admin.deleted);
      await load();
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
          <Button onClick={() => setEditing({ id: null, form: { ...emptyForm } })}>{t.admin.addBackend}</Button>
          <Button variant="ghost" onClick={() => navigate("/admin")}>
            ← {t.admin.title}
          </Button>
        </div>
      </GlassCard>

      {editing ? (
        <GlassCard>
          <h2>{editing.id === null ? t.admin.addBackend : t.admin.editBackend}</h2>
          <div className="form-grid">
            <Field label={t.admin.backendName}>
              <input
                type="text"
                value={editing.form.name}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, name: e.target.value } })}
              />
            </Field>
            <Field label="Endpoint">
              <input
                type="url"
                placeholder="https://s3.example.com"
                value={editing.form.endpoint}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, endpoint: e.target.value } })}
              />
            </Field>
            <Field label="Region">
              <input
                type="text"
                value={editing.form.region}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, region: e.target.value } })}
              />
            </Field>
            <Field label="Bucket">
              <input
                type="text"
                value={editing.form.bucket}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, bucket: e.target.value } })}
              />
            </Field>
            <Field label="Access Key ID">
              <input
                type="text"
                value={editing.form.accessKeyId}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, accessKeyId: e.target.value } })}
              />
            </Field>
            <Field label="Secret Access Key" hint={editing.id !== null ? t.admin.secretOptionalHint : undefined}>
              <input
                type="password"
                value={editing.form.secretAccessKey}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, secretAccessKey: e.target.value } })}
              />
            </Field>
            <Field label={t.admin.pathStyle}>
              <select
                value={editing.form.pathStyle ? "1" : "0"}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, pathStyle: e.target.value === "1" } })}
              >
                <option value="1">{t.admin.pathStyleOn}</option>
                <option value="0">{t.admin.pathStyleOff}</option>
              </select>
            </Field>
            <Field label={t.admin.enabled}>
              <select
                value={editing.form.enabled ? "1" : "0"}
                onChange={(e) => setEditing({ ...editing, form: { ...editing.form, enabled: e.target.value === "1" } })}
              >
                <option value="1">{t.admin.enabled}</option>
                <option value="0">{t.admin.disabled}</option>
              </select>
            </Field>
          </div>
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
                  <th>{t.admin.backendName}</th>
                  <th>Endpoint</th>
                  <th>Bucket</th>
                  <th>{t.admin.pathStyle}</th>
                  <th>状态</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td>{item.name}</td>
                    <td className="wrap">{item.endpoint}</td>
                    <td>{item.bucket}</td>
                    <td>{item.pathStyle ? t.admin.pathStyleOn : t.admin.pathStyleOff}</td>
                    <td>
                      <Badge tone={item.enabled ? "success" : "danger"}>
                        {item.enabled ? t.admin.enabled : t.admin.disabled}
                      </Badge>
                    </td>
                    <td>
                      <div className="actions" style={{ marginTop: 0 }}>
                        <Button
                          variant="ghost"
                          onClick={() =>
                            setEditing({
                              id: item.id,
                              form: {
                                name: item.name,
                                endpoint: item.endpoint,
                                region: item.region,
                                bucket: item.bucket,
                                accessKeyId: item.accessKeyId,
                                secretAccessKey: "",
                                pathStyle: item.pathStyle,
                                enabled: item.enabled,
                              },
                            })
                          }
                        >
                          {t.admin.edit}
                        </Button>
                        <Button variant="ghost" onClick={() => testConnection(item.id)}>
                          {t.admin.testConnection}
                        </Button>
                        <Button variant="ghost" onClick={() => toggleEnabled(item)}>
                          {item.enabled ? t.admin.disabled : t.admin.enabled}
                        </Button>
                        <Button
                          variant="danger"
                          onClick={() => ask(t.admin.delete, t.admin.deleteBackendConfirm, () => remove(item.id))}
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

export default function BackendsPage() {
  return (
    <ToastProvider>
      <BackendsPageInner />
    </ToastProvider>
  );
}
