import { applyD1Migrations, env } from "cloudflare:test";
import { expect, it } from "vitest";

it("把旧库的公开和受限资源迁移到同一权限记录，并保存现有 Slug", async () => {
  const migrations = env.TEST_MIGRATIONS;
  await applyD1Migrations(env.DB, migrations.slice(0, 3));
  await env.DB.prepare(`INSERT INTO s3_backends
    (id, name, endpoint, region, bucket, access_key_id, secret_encrypted, created_at, updated_at)
    VALUES ('old-backend', 'old', 'https://s3.example.com', 'auto', 'bucket', 'test', 'stub', '2026-01-01', '2026-01-01')`).run();
  for (const slug of ["legacy-private", "legacy-public"]) {
    await env.DB.prepare(`INSERT INTO resources
      (id, slug, display_name, file_name, backend_id, object_key, published, created_at, updated_at)
      VALUES (?, ?, 'Legacy', 'root-key.zip', 'old-backend', 'root-key.zip', 1, '2026-01-01', '2026-01-01')`)
      .bind(slug, slug).run();
  }
  await env.DB.prepare("INSERT INTO resource_permissions VALUES ('legacy-role', 'legacy-private', 'reader')").run();
  await applyD1Migrations(env.DB, migrations);
  const { results } = await env.DB.prepare("SELECT slug, file_name, access_mode, permissions_json FROM resources ORDER BY slug").all();
  expect(results).toEqual([
    { slug: "legacy-private", file_name: "legacy-private.download", access_mode: "restricted", permissions_json: '["reader"]' },
    { slug: "legacy-public", file_name: "legacy-public.download", access_mode: "public", permissions_json: "[]" },
  ]);
  const slugs = await env.DB.prepare("SELECT COUNT(*) AS count FROM resource_slugs").first<number>("count");
  expect(slugs).toBe(2);
});
