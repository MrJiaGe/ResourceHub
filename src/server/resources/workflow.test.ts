import { applyD1Migrations, createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { expect, it, vi } from "vitest";
import app from "../index";
import type { Env } from "../types";

it("发布受限资源后分别校验 RH 角色和应用自己的 API 权限", async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const site = "https://files.example.com";
  const issuer = "https://identity.example.com/oidc";
  const audience = "https://api.example.com/downloads";
  const endpoint = "https://storage.example.com";
  const content = "release-file";
  const etag = '"build-1"';
  const cfg: Env = {
    ...env,
    SITE_URL: site,
    OIDC_ISSUER: issuer,
    OIDC_JWKS_URI: `${issuer}/bearer-jwks`,
    OIDC_AUDIENCE: audience,
    OIDC_CLIENT_ID: "web-client",
    OIDC_CLIENT_SECRET: "test-client-secret",
    OIDC_ADMIN_ROLES: "admin",
    OIDC_SCOPE_ROLES: "admin",
    SESSION_SECRET: "test-session-secret",
  };

  const keys = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...await exportJWK(keys.publicKey), kid: "workflow-key" };
  const sign = (sub: string, claims: JWTPayload, clientId = "web-client", target: string | string[] = audience) =>
    new SignJWT({ ...claims, client_id: clientId }).setProtectedHeader({ alg: "RS256", typ: "at+jwt", kid: jwk.kid })
      .setIssuer(issuer).setAudience(target).setSubject(sub).setIssuedAt().setExpirationTime("5m").sign(keys.privateKey);
  const [admin, reader, viewer, updater, nextUpdater, machine] = await Promise.all([
    sign("admin-user", { scope: "profile admin" }),
    sign("reader-user", { roles: ["reader"] }),
    sign("viewer-user", { roles: ["viewer"], scope: "admin reader" }, "updater-app"),
    sign("reader-user", { roles: ["reader"] }, "updater-app"),
    sign("reader-user", { roles: ["reader"] }, "next-updater"),
    sign("updater-app", { roles: ["admin", "reader"] }, "updater-app"),
  ]);
  let keyRequests = 0;
  let discoveryRequests = 0;
  const outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.href === `${issuer}/.well-known/openid-configuration`) {
      discoveryRequests++;
      return Response.json({
        issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"], token_endpoint_auth_methods_supported: ["client_secret_post"],
      });
    }
    if (url.href === `${issuer}/bearer-jwks` || url.href === `${issuer}/jwks`) {
      keyRequests++;
      return Response.json({ keys: [jwk] });
    }
    if (url.href === `${issuer}/unavailable-jwks`) return new Response(null, { status: 503 });
    if (url.href === `${endpoint}/private-bucket/private-object.zip`) {
      const headers = new Headers({
        ETag: etag, "Content-Length": String(content.length), "Content-Type": "application/zip", "X-Amz-Request-Id": "private-id",
      });
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).get("Authorization")).toMatch(/^AWS4-HMAC-SHA256/);
      if (init?.method === "HEAD") return new Response(null, { headers });
      expect(new Headers(init?.headers).get("If-Match")).toBe(etag);
      return new Response(content, { headers });
    }
    throw new Error("联合测试不允许其他网络请求");
  });

  const ctx = createExecutionContext();
  const call = (path: string, token?: string, body?: Record<string, unknown>, method = "POST", bindings = cfg) => {
    const headers = new Headers();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    if (body) headers.set("Content-Type", "application/json");
    return app.fetch(new Request(new URL(path, site), { method, headers, body: body ? JSON.stringify(body) : null }), bindings, ctx);
  };
  try {
    const creation = await call("/api/v1/admin/backends", admin, {
      name: "workflow-backend", endpoint, region: "us-east-1", bucket: "private-bucket",
      accessKeyId: "test-access-key", secretAccessKey: "test-secret-key", pathStyle: true,
    });
    expect(creation.status).toBe(201);
    const { backend } = await creation.json() as { backend: { id: string } };
    const resourceInput = {
      allowedClientIds: ["updater-app"],
      slug: "workflow-release", displayName: "Workflow release", fileName: "public-release.zip",
      backendId: backend.id, objectKey: "private-object.zip", permissions: ["reader"],
    };
    const publication = await call("/api/v1/admin/resources", admin, resourceInput);
    expect(publication.status).toBe(201);
    const { resource } = await publication.json() as { resource: { id: string } };
    const infoPath = "/api/v1/resources/workflow-release";
    const downloadPath = "/d/workflow-release";
    expect((await call(infoPath, undefined, undefined, "GET")).status).toBe(404);
    expect((await call(`${infoPath}/download`, viewer)).status).toBe(403);
    expect((await call(`${infoPath}/download`, machine)).status).toBe(403);
    expect((await call("/api/v1/admin/resources", machine, undefined, "GET")).status).toBe(403);

    expect((await call(infoPath, reader, undefined, "GET")).status).toBe(200);
    expect((await call(infoPath, updater, undefined, "GET")).status).toBe(200);
    expect((await call(infoPath, nextUpdater, undefined, "GET")).status).toBe(403);
    const descriptor = await call(`${infoPath}/download`, updater);
    expect(descriptor.status).toBe(200);
    const data = await descriptor.json() as { downloadUrl: string; authRequired: boolean };
    expect(data).toMatchObject({ downloadUrl: `${site}/d/workflow-release`, authRequired: true, fileName: "public-release.zip" });
    expect(JSON.stringify(data)).not.toContain("private-object.zip");
    const download = await call(data.downloadUrl, updater, undefined, "GET");
    expect(download.status).toBe(200);
    expect(download.headers.get("Cache-Control")).toBe("private, no-store");
    expect(download.headers.get("X-ResourceHub-Cache")).toBe("MISS");
    expect(download.headers.get("Content-Length")).toBe(String(content.length));
    expect(download.headers.get("X-Amz-Request-Id")).toBeNull();
    expect(new TextDecoder().decode(await download.arrayBuffer())).toBe(content);
    await waitOnExecutionContext(ctx);

    const resourcePath = `/api/v1/admin/resources/${resource.id}`;
    const newAccess = { ...resourceInput, allowedClientIds: ["next-updater"] };
    const edit = await call(resourcePath, admin, newAccess, "PUT");
    expect(edit.status).toBe(200);
    expect(await edit.json()).toMatchObject({ resource: { allowedClientIds: ["next-updater"] } });
    expect((await call(infoPath, updater, undefined, "GET")).status).toBe(403);
    expect((await call(`${infoPath}/download`, updater)).status).toBe(403);
    expect((await call(downloadPath, updater, undefined, "GET")).status).toBe(403);
    expect((await call(`${infoPath}/download`, nextUpdater)).status).toBe(200);

    const { permissions, ...metadataOnly } = newAccess;
    const update = await call(resourcePath, admin, metadataOnly, "PUT");
    expect(update.status).toBe(400);
    const revoke = await call(resourcePath, admin, { ...newAccess, permissions: ["replacement-role"] }, "PUT");
    expect(revoke.status).toBe(200);
    expect((await call(downloadPath, nextUpdater, undefined, "GET")).status).toBe(403);
    const externalAccess = { audience: "https://mt.example.com/api", clientId: "mt-client", scope: "mt:read" };
    const templatePath = "/api/v1/admin/access-templates";
    const [mt, mtWrongClient, mtNoScope, mtMachine, mtWrongAudience, mtMultipleAudiences] = await Promise.all([
      sign("mt-user", { scope: "admin mt:read" }, externalAccess.clientId, externalAccess.audience),
      sign("mt-user", { scope: "mt:read" }, "other-client", externalAccess.audience),
      sign("mt-user", { roles: ["admin", "mt:read"], scope: "mt:read-more" }, externalAccess.clientId, externalAccess.audience),
      sign(externalAccess.clientId, { scope: "mt:read" }, externalAccess.clientId, externalAccess.audience),
      sign("mt-user", { scope: "mt:read" }, externalAccess.clientId, "https://other.example.com/api"),
      sign("mt-user", { scope: "mt:read" }, externalAccess.clientId, [externalAccess.audience, "https://other.example.com/api"]),
    ]);
    expect((await call(templatePath, mt, undefined, "GET")).status).toBe(401);
    expect((await call("/api/v1/admin/resources", mt, undefined, "GET")).status).toBe(401);
    expect((await call(templatePath, admin, { name: "MT", ...externalAccess, audience })).status).toBe(400);
    const templateResponse = await call(templatePath, admin, { name: "MT", ...externalAccess });
    expect(templateResponse.status).toBe(201);
    const { template } = await templateResponse.json() as { template: typeof externalAccess & { id: string; name: string } };
    expect(template).toMatchObject({ name: "MT", ...externalAccess });
    expect((await call(templatePath, admin, { name: "MT", ...externalAccess })).status).toBe(409);
    const list = await call(templatePath, admin, undefined, "GET");
    expect(await list.json()).toEqual({ templates: [template] });

    const mtSlug = "SDGB_A005_20260610180958_0.opt";
    const mtResource = { ...resourceInput, slug: mtSlug, permissions: [], allowedClientIds: null, externalAccess };
    const mtPublication = await call("/api/v1/admin/resources", admin, mtResource);
    expect(mtPublication.status).toBe(201);
    const mtRecord = (await mtPublication.json() as { resource: { id: string; accessMode: string } }).resource;
    expect(mtRecord).toMatchObject({ slug: mtSlug, accessMode: "restricted", externalAccess });
    expect((await call(`${templatePath}/${template.id}`, admin, undefined, "DELETE")).status).toBe(200);
    const mtLinkPath = `/api/v1/resources/${mtSlug}/download`;
    const mtFilePath = `/d/${mtSlug}`;
    const mtLink = await call(mtLinkPath, mt);
    expect(mtLink.status).toBe(200);
    expect(await mtLink.json()).toMatchObject({ slug: mtSlug, downloadUrl: `${site}${mtFilePath}` });
    expect((await call(mtFilePath.toLowerCase(), mt, undefined, "GET")).status).toBe(404);
    const head = await call(mtFilePath, mt, undefined, "HEAD");
    expect(head.status).toBe(200);
    const file = await call(mtFilePath, mt, undefined, "GET");
    expect(file.status).toBe(200);
    expect(new TextDecoder().decode(await file.arrayBuffer())).toBe(content);
    expect((await call(mtFilePath, undefined, undefined, "GET")).status).toBe(302);
    for (const [token, status] of [
      [mtWrongClient, 403], [mtNoScope, 403], [mtMachine, 403], [mtWrongAudience, 401], [mtMultipleAudiences, 403],
    ] as const) {
      expect((await call(mtLinkPath, token)).status).toBe(status);
      expect((await call(mtFilePath, token, undefined, "GET")).status).toBe(status);
    }
    expect((await call(`${infoPath}/download`, mt)).status).toBe(401);
    const mtAdminPath = `/api/v1/admin/resources/${mtRecord.id}`;
    const { externalAccess: _externalAccess, ...oldClientInput } = mtResource;
    const compatibilityEdit = await call(mtAdminPath, admin, oldClientInput, "PUT");
    expect(compatibilityEdit.status).toBe(200);
    expect(await compatibilityEdit.json()).toMatchObject({ resource: { externalAccess, accessMode: "restricted" } });
    await expect(env.DB.prepare("UPDATE resources SET access_mode = 'public' WHERE id = ?")
      .bind(mtRecord.id).run()).rejects.toThrow(/CHECK constraint failed/);
    const publishedPath = `${mtAdminPath}/published`;
    expect((await call(publishedPath, admin, { published: false }, "PATCH")).status).toBe(200);
    expect((await call(mtFilePath, mt, undefined, "GET")).status).toBe(404);
    expect((await call(publishedPath, admin, { published: true }, "PATCH")).status).toBe(200);
    const updatedMt = await call(mtAdminPath, admin, {
      ...mtResource, externalAccess: { ...externalAccess, scope: "mt:new-scope" },
    }, "PUT");
    expect(updatedMt.status).toBe(200);
    expect((await call(mtLinkPath, mt)).status).toBe(403);
    expect((await call(mtFilePath, mt, undefined, "GET")).status).toBe(403);
    await waitOnExecutionContext(ctx);
    expect(keyRequests).toBe(1);
    expect(discoveryRequests).toBe(0);

    const badConfig = await call(templatePath, admin, undefined, "GET", { ...cfg, OIDC_JWKS_URI: "http://identity.example.com/jwks" });
    expect(badConfig.status).toBe(503);
    expect(await badConfig.json()).toMatchObject({ error: { code: "config_error" } });
    const unavailable = await call(templatePath, admin, undefined, "GET", { ...cfg, OIDC_JWKS_URI: `${issuer}/unavailable-jwks` });
    expect(unavailable.status).toBe(401);
    expect(discoveryRequests).toBe(0);

    const login = await call("/api/v1/auth/login", undefined, undefined, "GET");
    expect(login.status).toBe(302);
    expect(new URL(login.headers.get("Location")!).href).toMatch(`${issuer}/auth?`);
    expect(discoveryRequests).toBe(1);

    const legacy = await call(templatePath, admin, undefined, "GET", { ...cfg, OIDC_JWKS_URI: undefined });
    expect(legacy.status).toBe(200);
    expect(keyRequests).toBe(2);
  } finally {
    outbound.mockRestore();
  }
});
