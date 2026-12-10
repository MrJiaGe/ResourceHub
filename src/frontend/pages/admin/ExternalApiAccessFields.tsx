import { useEffect, useState } from "react";
import type { ExternalApiAccess, ExternalApiAccessTemplate } from "../../../server/resources/types";
import { ApiError, delJson, getJson, postJson } from "../../api";
import { Button, Confirm, Field, t, useConfirm, useToast } from "../../components/ui";

const templatePath = "/api/v1/admin/access-templates";
const emptyAccess = { audience: "", clientId: "", scope: "" };

export function ExternalApiAccessFields({ value, onChange }: {
  value: ExternalApiAccess | null;
  onChange: (value: ExternalApiAccess | null) => void;
}) {
  const [templates, setTemplates] = useState<ExternalApiAccessTemplate[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "failed">("loading");
  const { showToast } = useToast();
  const { confirmState, ask, close } = useConfirm();
  const enabled = value !== null;

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    getJson<{ templates: ExternalApiAccessTemplate[] }>(templatePath)
      .then(({ templates }) => {
        if (!active) return;
        setTemplates(templates);
        setLoadState("ready");
      })
      .catch(() => { if (active) setLoadState("failed"); });
    return () => { active = false; };
  }, [enabled]);

  function selectTemplate(id: string) {
    setSelectedId(id);
    const template = templates.find((item) => item.id === id);
    if (template) onChange({ audience: template.audience, clientId: template.clientId, scope: template.scope });
  }

  function changeAccess(field: keyof ExternalApiAccess, text: string) {
    setSelectedId("");
    onChange({ ...(value ?? emptyAccess), [field]: text });
  }

  async function saveTemplate() {
    if (!value) return;
    setBusy(true);
    try {
      const { template } = await postJson<{ template: ExternalApiAccessTemplate }>(templatePath, {
        name: name.trim(),
        audience: value.audience.trim(),
        clientId: value.clientId.trim(),
        scope: value.scope.trim(),
      });
      setTemplates((current) => [...current, template].sort((a, b) => a.name.localeCompare(b.name)));
      setSelectedId(template.id);
      onChange({ audience: template.audience, clientId: template.clientId, scope: template.scope });
      setName("");
      showToast(t.admin.saved, "success");
    } catch (error) {
      showToast(error instanceof ApiError ? error.message : t.admin.loadFailed, "error");
    } finally {
      setBusy(false);
    }
  }

  async function deleteTemplate(id: string) {
    setBusy(true);
    try {
      await delJson(`${templatePath}/${id}`);
      setTemplates((current) => current.filter((template) => template.id !== id));
      setSelectedId("");
      showToast(t.admin.deleted, "success");
    } catch (error) {
      showToast(error instanceof ApiError ? error.message : t.admin.loadFailed, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Field label={t.admin.externalAccess} hint={t.admin.externalAccessHint}>
        <span className="checkbox-row">
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy}
            onChange={(event) => {
              setSelectedId("");
              setLoadState("loading");
              onChange(event.target.checked ? emptyAccess : null);
            }}
          />
        </span>
      </Field>
      {value && (
        <>
          <div className="form-grid">
            <Field label={t.admin.accessTemplate} hint={loadState === "failed" ? t.admin.loadFailed : undefined}>
              <select value={selectedId} disabled={busy} onChange={(event) => selectTemplate(event.target.value)}>
                <option value="">{t.admin.accessTemplateManual}</option>
                {templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
              </select>
            </Field>
            <Field label={t.admin.externalAudience}>
              <input type="url" value={value.audience} disabled={busy}
                onChange={(event) => changeAccess("audience", event.target.value)} />
            </Field>
            <Field label={t.admin.externalClientId}>
              <input value={value.clientId} disabled={busy}
                onChange={(event) => changeAccess("clientId", event.target.value)} />
            </Field>
            <Field label={t.admin.externalScope}>
              <input value={value.scope} disabled={busy} onChange={(event) => changeAccess("scope", event.target.value)} />
            </Field>
          </div>
          <div className="form-grid">
            <Field label={t.admin.accessTemplateName}>
              <input maxLength={80} value={name} disabled={busy} onChange={(event) => setName(event.target.value)} />
            </Field>
          </div>
          <div className="actions">
            <Button variant="ghost" disabled={busy || loadState === "loading" || !name.trim() || !value.audience.trim() ||
              !value.clientId.trim() || !value.scope.trim()} onClick={() => void saveTemplate()}>
              {t.admin.saveAccessTemplate}
            </Button>
            {selectedId && <Button variant="danger" disabled={busy} onClick={() => ask(
              t.admin.deleteAccessTemplate, t.admin.deleteAccessTemplateConfirm, () => void deleteTemplate(selectedId),
            )}>{t.admin.deleteAccessTemplate}</Button>}
          </div>
        </>
      )}
      {confirmState && <Confirm {...confirmState} onCancel={close} onConfirm={() => {
        close();
        confirmState.onConfirm();
      }} />}
    </>
  );
}
