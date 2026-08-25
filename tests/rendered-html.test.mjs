import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    {
      ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
      IMAGES: {
        input() {
          throw new Error("image optimization is not used by this page");
        },
      },
    },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("server renders the finished family dining app metadata", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const html = await response.text();
  assert.match(html, /<title>咱家开饭｜离线家庭点餐与菜谱<\/title>/);
  assert.match(html, /manifest\.webmanifest/);
  assert.match(html, /正在打开咱家菜库/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape|react-loading-skeleton/i);
});

test("ships an installable offline shell with optional user-owned cloud sync", async () => {
  const [manifest, serviceWorker, hosting, packageJson] = await Promise.all([
    readFile(new URL("../public/manifest.webmanifest", import.meta.url), "utf8"),
    readFile(new URL("../public/sw.js", import.meta.url), "utf8"),
    readFile(new URL("../.openai/hosting.json", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  const parsedManifest = JSON.parse(manifest);
  assert.equal(parsedManifest.display, "standalone");
  assert.equal(parsedManifest.short_name, "咱家开饭");
  assert.equal(parsedManifest.start_url, "./");
  assert.equal(parsedManifest.scope, "./");
  assert.equal(parsedManifest.icons.length, 2);
  assert.match(serviceWorker, /jiafan-shell-v\d+/);
  assert.match(serviceWorker, /BASE_URL/);
  const hostingConfig = JSON.parse(hosting);
  assert.equal(hostingConfig.d1, null);
  assert.equal(hostingConfig.r2, null);
  assert.match(hostingConfig.project_id, /^appgprj_/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton|drizzle-orm/);
  await Promise.all([
    access(new URL("../public/icon-192.png", import.meta.url)),
    access(new URL("../public/icon-512.png", import.meta.url)),
    access(new URL("../public/og.png", import.meta.url)),
  ]);
});

test("keeps the promised offline data, QR, and mobile browser workflows in the product", async () => {
  const [source, cloudSource, browserCompatSource, appsScript] = await Promise.all([
    readFile(new URL("../app/DinnerApp.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/cloud-sync.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/browser-compat.ts", import.meta.url), "utf8"),
    readFile(new URL("../google-apps-script/Code.gs", import.meta.url), "utf8"),
  ]);
  for (const copy of [
    "生成我的点菜单二维码",
    "扫码收单",
    "导出并发送",
    "导入并合并",
    "恢复导入前版本",
    "菜谱二维码",
  ]) {
    assert.match(source, new RegExp(copy));
  }
  assert.match(source, /indexedDB|loadLocalState/);
  assert.match(source, /jiafan-order/);
  assert.match(source, /jiafan-final/);
  assert.match(source, /jiafan-dish/);
  assert.match(source, /Google Sheet 家庭同步/);
  assert.match(source, /提交点菜单/);
  assert.match(source, /全桌已经点了什么/);
  assert.match(source, /分享点餐链接/);
  assert.match(source, /正在微信里打开/);
  assert.match(source, /在浏览器打开/);
  assert.match(source, /正在加载咱家菜库/);
  assert.match(source, /还没连上家庭菜库/);
  assert.match(source, /syncBeforeInvite/);
  assert.match(cloudSource, /syncWithCloud/);
  assert.match(cloudSource, /createRoleInviteLink/);
  assert.match(cloudSource, /createCurrentRoleInviteLink/);
  assert.match(cloudSource, /FAMILY_INVITE_HASH_KEY = "f"/);
  assert.match(cloudSource, /GUEST_INVITE_HASH_KEY = "o"/);
  assert.match(cloudSource, /legacyToken/);
  assert.match(cloudSource, /reusingCachedFamily/);
  assert.match(cloudSource, /lastSyncedRevision/);
  assert.match(browserCompatSource, /MicroMessenger/);
  assert.match(browserCompatSource, /execCommand\("copy"\)/);
  assert.match(appsScript, /mergeDishes_/);
  assert.match(appsScript, /mergeSubmissions_/);
  assert.match(appsScript, /movePhotosToDrive_/);
  assert.match(appsScript, /SCHEMA_VERSION = '3'/);
  assert.match(appsScript, /ensureSetup_/);
});
