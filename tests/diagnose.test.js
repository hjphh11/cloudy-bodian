import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { api, loadPlugin, localeFile, ok } from "./harness.js";

const session = { uid: "68813768", token: "TOKEN" };

test("the manifest offers the diagnostics action and the code knows the same version", async () => {
  const manifest = JSON.parse(await readFile(new URL("../plugin.json", import.meta.url), "utf8"));
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const setting = (manifest.settings || []).find((item) => item.key === "diagnose");
  assert.ok(setting, "diagnose setting is missing");
  assert.equal(setting.type, "action");
  assert.equal(setting.button, "View status");
  assert.equal(manifest.version, pkg.version);
  const { mod } = await loadPlugin({ handler: api({}), locales: await localeFile() });
  assert.equal(typeof mod.action, "function");
  const text = await mod.action({ key: "diagnose" });
  assert.ok(text.includes("插件版本：" + manifest.version), text);
});

test("a fresh install reports no account, no credentials and a persisted device", async () => {
  const { mod, storage } = await loadPlugin({ handler: api({}), locales: await localeFile() });
  const text = await mod.action({ key: "diagnose" });
  assert.match(text, /账号：未登录/);
  assert.match(text, /凭据：未保存/);
  const devid = storage.get("devid");
  assert.match(devid, /^[0-9a-f]{32}$/);
  assert.ok(text.includes("设备：DEVID " + devid.slice(0, 8) + "…（已持久化）"), text);
  assert.match(text, /最近登录：暂无记录/);
});

test("a signed-in listener sees a masked UID and where the session is kept, never the token", async () => {
  const keychain = await loadPlugin({
    secrets: true,
    storage: { session },
    handler: api({}),
    locales: await localeFile(),
  });
  const text = await keychain.mod.action({ key: "diagnose" });
  assert.match(text, /账号：已登录（UID 68\*\*\*\*68）/);
  assert.match(text, /凭据：已保存在 Cloudy 钥匙串（不显示 Token）/);
  assert.equal(text.includes("TOKEN"), false);
  assert.equal(keychain.storage.get("session"), undefined, "the legacy storage session moved to the keychain");

  const fallback = await loadPlugin({ storage: { session }, handler: api({}), locales: await localeFile() });
  const plain = await fallback.mod.action({ key: "diagnose" });
  assert.match(plain, /凭据：已保存在插件存储（不显示 Token）/);
  assert.equal(plain.includes("TOKEN"), false);
});

test("a failed sign-in is recorded without credentials and shown by diagnose", async () => {
  const { mod, storage } = await loadPlugin({
    handler: api({ "ucenter/login/qrCode": { code: 500, msg: "boom", data: {} } }),
    locales: await localeFile(),
  });
  await assert.rejects(() => mod.signIn({}), /500/);
  assert.equal(storage.get("lastAuth").result, "failed");
  const text = await mod.action({ key: "diagnose" });
  assert.match(text, /最近登录：\d{4}-\d{2}-\d{2} \d{2}:\d{2} · 失败 · /);
  assert.match(text, /账号：未登录/);
});

test("an aborted sign-in is recorded as cancelled", async () => {
  const { mod, storage, calls } = await loadPlugin({ handler: api({}), locales: await localeFile() });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => mod.signIn({ signal: controller.signal }), (error) => error.code === "timeout");
  assert.equal(calls.length, 0);
  assert.equal(storage.get("lastAuth").result, "canceled");
  const text = await mod.action({ key: "diagnose" });
  assert.match(text, /最近登录：.* · 已取消 · /);
});

test("a successful sign-in, sign-out and an expired session are recorded", async () => {
  const locales = await localeFile();
  let status = 3;
  const routes = {
    "ucenter/login/qrCode": ok({ qrCode: "KEY" }),
    "ucenter/login/qrCodeStatus": () => ok({ status }),
    "ucenter/users/login": ok({ id: 68813768, token: "SECRET-TOKEN", userInfo: { nickname: "小音波", headImg: "http://a" } }),
    "ucenter/users/pub/68813768": ok({ userInfo: { id: 68813768, nickname: "小音波", headImg: "http://a" } }),
    "search/music/list": { code: -101, msg: "登录失效", data: {} },
  };
  const { mod, storage, events, secrets } = await loadPlugin({
    secrets: true,
    handler: api(routes),
    locales,
  });

  const profile = await mod.signIn({});
  assert.equal(profile.name, "小音波");
  assert.equal(storage.get("lastAuth").result, "ok");
  let text = await mod.action({ key: "diagnose" });
  assert.match(text, /账号：已登录（UID 68\*\*\*\*68）/);
  assert.match(text, /最近登录：\d{4}-\d{2}-\d{2} \d{2}:\d{2} · 成功 · 登录成功（小音波）/);
  assert.equal(text.includes("SECRET-TOKEN"), false);
  assert.equal(JSON.stringify(storage.get("lastAuth")).includes("SECRET-TOKEN"), false);

  mod.signOut();
  assert.equal(storage.get("lastAuth").result, "signout");
  assert.equal(secrets.get("session"), undefined);
  text = await mod.action({ key: "diagnose" });
  assert.match(text, /账号：未登录/);
  assert.match(text, /最近登录：.* · 已退出 · 已退出登录/);

  // 登录一次再让接口说会话失效，应记录为「登录已失效」并清掉会话。
  status = 3;
  await mod.signIn({});
  assert.ok(secrets.get("session"));
  await assert.rejects(() => mod.search({ query: "x", kind: "tracks" }), (error) => error.code === "signIn");
  assert.equal(storage.get("lastAuth").result, "expired");
  assert.equal(secrets.get("session"), undefined);
  assert.ok(events.some((event) => event.topic === "accountChanged"));
  text = await mod.action({ key: "diagnose" });
  assert.match(text, /最近登录：.* · 登录已失效 · /);
});

test("an unknown action is refused as unsupported", async () => {
  const { mod } = await loadPlugin({ handler: api({}), locales: await localeFile() });
  await assert.rejects(() => mod.action({ key: "nope" }), (error) => error.code === "unsupported");
});
