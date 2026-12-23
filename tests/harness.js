// A fake host for the plugin, in the shape Cloudy gives one: host, fetch and
// a place to watch what it asks for, so the plugin can be tested without
// Cloudy or the network.
import { readFile } from "node:fs/promises";

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

let loaded = 0;

// loadPlugin imports index.js afresh, with host and fetch as the test says.
// handler(url, init, call) answers the envelope an endpoint would.
export async function loadPlugin({ storage = {}, settings = {}, handler, locales = null, secrets = false } = {}) {
  const state = new Map(Object.entries(clone(storage)));
  const secretState = new Map();
  const calls = [];
  const prompts = [];
  const events = [];

  const keyring = {
    get: (key) => secretState.get(key),
    set: (key, value) => secretState.set(key, value),
    remove: (key) => secretState.delete(key),
  };

  globalThis.host = {
    platform: "linux",
    arch: "x64",
    dir: "/plugin",
    dataDir: "/data",
    storage: {
      get: (key) => clone(state.get(key)),
      set: (key, value) => state.set(key, clone(value)),
      remove: (key) => state.delete(key),
    },
    ...(secrets ? { secrets: keyring } : {}),
    setting: (key) => settings[key] || "",
    language: () => "zh-CN",
    t: (text) => (locales && locales[text]) || text,
    signInPrompt: (prompt) => prompts.push(prompt),
    openURL: () => {},
    emit: (topic, data) => events.push({ topic, data }),
  };

  globalThis.fetch = (address, init = {}) => new Promise((resolve, reject) => {
    const url = new URL(String(address));
    const call = { url, method: (init.method || "GET").toUpperCase(), headers: init.headers || {}, body: init.body, signal: init.signal };
    calls.push(call);
    const signal = init.signal;
    if (signal && signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      if (signal && typeof signal.removeEventListener === "function") signal.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => finish(() => reject(new Error("aborted")));
    if (signal && typeof signal.addEventListener === "function") signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(() => handler(url, init, call))
      .then((answer) => finish(() => {
        // A handler says __response when it means to answer as the web does,
        // with a status and a body that needn't be JSON.
        if (answer && answer.__response) {
          const { status = 200, body = "" } = answer.__response;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            json: async () => JSON.parse(body),
            text: async () => body,
            headers: { getSetCookie: () => [] },
          });
          return;
        }
        resolve({
          ok: true,
          status: 200,
          json: async () => answer,
          text: async () => JSON.stringify(answer),
          headers: { getSetCookie: () => [] },
        });
      }), (error) => finish(() => reject(error)));
  });

  loaded += 1;
  const mod = await import(`../index.js?test=${loaded}`);
  return { mod, calls, prompts, events, storage: state, secrets: secretState, settings };
}

// api answers what the Bodian API would: an envelope with a code.
export function api(routes) {
  return async (url) => {
    const path = url.pathname.replace(/^\/api\//, "");
    const route = routes[path];
    if (!route) return { code: 404, msg: "no route", data: {} };
    return typeof route === "function" ? route(url) : route;
  };
}

// ok wraps data in the envelope the API answers with.
export const ok = (data) => ({ code: 200, msg: "success", data });

export const track = (over = {}) => ({
  id: 228908,
  name: "晴天",
  albumId: 1293,
  album: "叶惠美",
  albumPic: "http://img.example/cover.jpg",
  artist: "周杰伦",
  artistId: 336,
  artists: [{ id: 336, name: "周杰伦", pic: "http://img.example/artist.jpg" }],
  duration: 269,
  online: 1,
  payInfo: { paytype: 3, feeType: { song: "1", vip: "1" }, cannotOnlinePlay: 0 },
  mediaBasicInfo: { gain: -6.5, peak: 0.9 },
  ...over,
});

export const playlistInfo = (over = {}) => ({
  id: 9,
  name: "测试歌单",
  pic: "http://img.example/pl.jpg",
  creatorId: 68813768,
  creatorName: "小音波",
  description: "一张歌单",
  musicCount: 2,
  playNum: 1234,
  sourceType: 5,
  ...over,
});

export const categoryTree = {
  categories: [
    { id: 67, name: "主题", subCategories: [{ id: 77, name: "网红" }, { id: 78, name: "纯音乐" }] },
    { id: 69, name: "流派", subCategories: [{ id: 88, name: "流行" }, { id: 89, name: "摇滚" }, { id: 125, name: "R&B" }] },
    { id: 71, name: "心情", subCategories: [{ id: 102, name: "燃" }] },
    { id: 72, name: "场景", subCategories: [{ id: 110, name: "开车" }, { id: 111, name: "运动" }, { id: 112, name: "学习" }, { id: 114, name: "睡前" }] },
  ],
};

export const localeFile = async () =>
  JSON.parse(await readFile(new URL("../locales/zh-CN.json", import.meta.url), "utf8"));
