import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { api, categoryTree, loadPlugin, ok, playlistInfo, track } from "./harness.js";

const session = { uid: "68813768", token: "TOKEN" };

const playlistWire = (over = {}) => ({
  id: 3678,
  name: "热歌歌单",
  pic: "http://img.example/pl.jpg",
  creatorName: "某人",
  description: "一张歌单",
  musicCount: 10,
  sourceType: 4,
  ...over,
});

const treeRoute = ok(categoryTree);

test("the plugin declares Cloudy's extensions, qualities and services", async () => {
  const manifest = JSON.parse(await readFile(new URL("../plugin.json", import.meta.url), "utf8"));
  assert.equal(manifest.id, "bodian");
  assert.equal(manifest.playback, "stream");
  assert.equal(manifest.cloudy.api, 1);
  assert.equal(manifest.cloudy.minVersion, "1.5.5");
  assert.deepEqual(Object.keys(manifest.cloudy.extensions).sort(), ["discover", "download", "library", "radio", "threads"]);
  for (const value of Object.values(manifest.cloudy.extensions)) assert.equal(value, 1);
  assert.deepEqual(manifest.cloudy.qualities.map((q) => q.id), ["standard", "high", "lossless"]);
  assert.ok(manifest.cloudy.services.includes("secrets"));
  assert.ok(manifest.cloudy.services.includes("emit"));
  assert.ok(manifest.permissions.network.includes("bd-api.kuwo.cn"));
  assert.ok(manifest.permissions.network.includes("mlyric.kuwo.cn"));
  // No quality setting: Cloudy's quality row already asks for the level.
  assert.ok(!(manifest.settings || []).some((setting) => setting.key === "quality"));
});

test("Cloudy can be the main platform: sign-in, playlists and liked songs are there", async () => {
  const { mod } = await loadPlugin({ handler: api({}) });
  for (const name of ["signIn", "signOut", "account", "playlists", "liked", "playlist", "lyrics"]) {
    assert.equal(typeof mod[name], "function", `${name} is not exported`);
  }
  for (const name of ["discover", "radio", "library", "threads", "download"]) {
    assert.ok(mod.cloudy && mod.cloudy[name], `cloudy.${name} is not exported`);
  }
});

test("Cloudy's search limit and offset become pn and rn", async () => {
  const { mod, calls } = await loadPlugin({
    handler: api({ "search/music/list": ok({ resultList: [track()] }) }),
  });
  const result = await mod.search({ query: "晴天", kind: "tracks", offset: 40, limit: 20 });
  assert.equal(result.tracks.length, 1);
  assert.equal(result.more, false);
  const query = calls[0].url.searchParams;
  assert.equal(query.get("pn"), "2");
  assert.equal(query.get("rn"), "20");
});

test("a cancelled call stops its fetch", async () => {
  let signalSeen = null;
  const { mod } = await loadPlugin({
    handler: (url, init) => {
      signalSeen = init.signal;
      return new Promise(() => {});
    },
  });
  const controller = new AbortController();
  const pending = mod.search({ query: "x", kind: "tracks", signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(signalSeen && !signalSeen.aborted);
  controller.abort();
  await assert.rejects(pending, (error) => error.code === "timeout");
  assert.equal(signalSeen.aborted, true);
});

test("an already cancelled call reaches neither fetch nor the network", async () => {
  const { mod, calls } = await loadPlugin({ handler: api({}) });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => mod.search({ query: "x", kind: "tracks", signal: controller.signal }),
    (error) => error.code === "timeout",
  );
  assert.equal(calls.length, 0);
});

test("the session lives in Cloudy's keychain, and an old storage session moves over", async () => {
  const { mod, calls, storage, secrets } = await loadPlugin({
    secrets: true,
    storage: { session },
    handler: api({ "search/music/list": ok({ resultList: [] }) }),
  });
  await mod.search({ query: "x", kind: "tracks" });
  assert.equal(calls[0].headers.uid, "68813768");
  assert.equal(calls[0].headers.token, "TOKEN");
  assert.equal(storage.get("session"), undefined);
  assert.deepEqual(JSON.parse(secrets.get("session")), session);

  mod.signOut();
  assert.equal(secrets.get("session"), undefined);
  assert.equal(storage.get("session"), undefined);
});

test("an expired session clears the keychain and tells Cloudy the account changed", async () => {
  const { mod, events, secrets } = await loadPlugin({
    secrets: true,
    storage: { session },
    handler: api({ "search/music/list": { code: -101, msg: "登录失效", data: {} } }),
  });
  await assert.rejects(() => mod.search({ query: "x", kind: "tracks" }), (error) => error.code === "signIn");
  assert.equal(secrets.get("session"), undefined);
  assert.deepEqual(events.map((event) => event.topic), ["accountChanged"]);
});

test("a track carries its comment thread", async () => {
  const { mod } = await loadPlugin({
    handler: api({ "search/music/list": ok({ resultList: [track()] }) }),
  });
  const result = await mod.search({ query: "晴天", kind: "tracks" });
  assert.equal(result.tracks[0].thread, "track:228908");
});

test("discover daily, featured, charts and recommendations fill Cloudy's home", async () => {
  const chartsWire = [
    {
      bangList: [
        {
          id: 16,
          name: "热歌榜",
          pic: "http://img.example/bang.jpg",
          pub: "2026-12-21",
          total: 100,
          musics: [track({ name: "晴天" }), track({ id: 2, name: "七里香", artists: [{ id: 336, name: "周杰伦" }] })],
        },
      ],
    },
  ];
  const { mod, calls } = await loadPlugin({
    handler: api({
      "service/home/module": (url) => {
        const id = url.searchParams.get("moduleId");
        if (id === "3") return ok({ musicList: [track()] });
        if (id === "2") return ok({ songList: [playlistWire(), playlistWire({ id: 2, name: "第二张" }), playlistWire({ id: 3 })] });
        return ok({});
      },
      "service/home/bangNew": ok(chartsWire),
      "service/finds/playlist": ok({
        lists: [
          { cateId: "hot", title: "最热歌单", playLists: [playlistWire({ id: 11 }), playlistWire({ id: 12 })] },
          { cateId: 88, title: "流行歌单", playLists: [playlistWire({ id: 12 }), playlistWire({ id: 13 })] },
        ],
      }),
    }),
  });

  const daily = await mod.cloudy.discover.daily();
  assert.deepEqual(daily.map((song) => song.id), ["228908"]);

  const featured = await mod.cloudy.discover.featured({ limit: 2 });
  assert.deepEqual(featured.map((pl) => pl.name), ["热歌歌单", "第二张"]);

  const charts = await mod.cloudy.discover.charts();
  assert.equal(charts.length, 1);
  assert.equal(charts[0].id, "bang-16");
  assert.equal(charts[0].preview[0].first, "晴天");
  assert.equal(charts[0].preview[1].second, "周杰伦");

  const recommended = await mod.cloudy.discover.recommended();
  assert.deepEqual(recommended.map((pl) => pl.id), ["pl-4-11", "pl-4-12", "pl-4-13"]);

  const high = await mod.cloudy.discover.highQuality({ limit: 2 });
  assert.deepEqual(high.map((pl) => pl.id), ["pl-4-11", "pl-4-12"]);
  assert.ok(calls.some((call) => call.url.pathname.endsWith("/service/finds/playlist")));
});

test("discover category finds Bodian's leaf, maps Cloudy's names, and searches otherwise", async () => {
  const { mod, calls } = await loadPlugin({
    handler: api({
      "service/category/list": treeRoute,
      "service/category/125/playlist": ok({ playLists: [playlistWire({ id: 50 })], total: 1 }),
      "search/playlist/list": ok({ resultList: [playlistWire({ id: 60, name: "华语歌单" })], total: 1 }),
    }),
  });
  const rnb = await mod.cloudy.discover.category({ category: "R&B/Soul", limit: 10 });
  assert.deepEqual(rnb.map((pl) => pl.id), ["pl-4-50"]);
  const catCall = calls.find((call) => call.url.pathname.endsWith("/service/category/125/playlist"));
  assert.ok(catCall, "no request for category 125");
  assert.equal(catCall.url.searchParams.get("rn"), "10");

  const chinese = await mod.cloudy.discover.category({ category: "华语", limit: 10 });
  assert.deepEqual(chinese.map((pl) => pl.id), ["pl-4-60"]);
  const searchCall = calls.find((call) => call.url.pathname.endsWith("/search/playlist/list"));
  assert.equal(searchCall.url.searchParams.get("keyword"), "华语");
  // The tree is only asked for once.
  assert.equal(calls.filter((call) => call.url.pathname.endsWith("/service/category/list")).length, 1);
});

test("discover suggestions bring each kind, in Cloudy's order", async () => {
  const { mod, calls } = await loadPlugin({
    handler: api({
      "search/music/list": ok({ resultList: [track()] }),
      "search/artist/list": ok({ resultList: [{ id: 336, name: "周杰伦", pic: "http://img.example/a.jpg" }] }),
      "search/album/list": ok({ resultList: [{ albumId: 1293, album: "叶惠美" }] }),
      "search/playlist/list": ok({ resultList: [playlistWire()] }),
    }),
  });
  const res = await mod.cloudy.discover.suggestions({ query: "周杰伦" });
  assert.deepEqual(res.order, ["tracks", "artists", "albums", "playlists"]);
  assert.equal(res.tracks[0].id, "228908");
  assert.equal(res.artists[0].id, "ar-336");
  assert.equal(res.albums[0].id, "al-1293");
  assert.equal(res.playlists[0].id, "pl-4-3678");
  assert.ok(calls.every((call) => call.url.searchParams.get("rn") === "4"));
  assert.deepEqual(await mod.cloudy.discover.suggestions({ query: "  " }), {});
});

test("discover styles follow Bodian's category tree and the listener's picks", async () => {
  const { mod, calls, storage } = await loadPlugin({
    handler: api({
      "service/category/list": treeRoute,
      "service/category/88/musics": ok({ musicList: [track({ id: 7 })] }),
      "service/category/125/musics": ok({ musicList: [track({ id: 7 })] }),
    }),
  });
  const styles = await mod.cloudy.discover.styles();
  assert.deepEqual(styles.map((group) => group.name), ["主题", "流派", "心情", "场景"]);
  const genre = styles.find((group) => group.name === "流派");
  assert.deepEqual(genre.tags.map((tag) => tag.id), ["88", "89", "125"]);

  // Without a pick, the first style of 流派 (流行) is the day's.
  const byDefault = await mod.cloudy.discover.styleDaily();
  assert.equal(byDefault.picked.name, "流派");
  assert.deepEqual(byDefault.picked.tags.map((tag) => tag.id), ["88"]);
  assert.deepEqual(byDefault.tracks.map((song) => song.id), ["7"]);

  await mod.cloudy.discover.saveStyleTags({ category: "69", tags: ["125", "not-a-tag"] });
  assert.deepEqual(storage.get("styleTags"), { category: "69", tags: ["125"] });

  const picked = await mod.cloudy.discover.styleDaily();
  assert.deepEqual(picked.picked.tags.map((tag) => tag.id), ["125"]);
  assert.ok(calls.some((call) => call.url.pathname.endsWith("/service/category/125/musics")));
  await assert.rejects(
    () => mod.cloudy.discover.saveStyleTags({ category: "nope", tags: ["1"] }),
    (error) => error.code === "unavailable",
  );
  assert.deepEqual(await mod.cloudy.discover.historyDaily({ date: "2026-12-01" }), []);
  const history = await mod.cloudy.discover.historyDates();
  assert.deepEqual(history.dates, []);
  assert.ok(history.note);
  assert.equal(await mod.cloudy.discover.dislike({ id: "1" }), null);
});

test("radio.fm reads Bodian's recommendation stream a page at a time and wraps around", async () => {
  const { mod, calls } = await loadPlugin({
    handler: api({
      "service/music/recommendList": (url) => {
        const pn = Number(url.searchParams.get("pn"));
        if (pn === 1) return ok({ musicList: [track({ id: 1 }), track({ id: 2 })] });
        if (pn === 2) return ok({ musicList: [track({ id: 3 })] });
        return ok({ musicList: [] });
      },
    }),
  });
  const first = await mod.cloudy.radio.fm({ mode: "DEFAULT" });
  assert.deepEqual(first.map((song) => song.id), ["1", "2"]);
  const second = await mod.cloudy.radio.fm({ mode: "DEFAULT" });
  assert.deepEqual(second.map((song) => song.id), ["3"]);
  const third = await mod.cloudy.radio.fm({ mode: "DEFAULT" });
  assert.deepEqual(third.map((song) => song.id), ["1", "2"]);
  assert.deepEqual(
    calls.map((call) => call.url.searchParams.get("pn")),
    ["1", "2", "3", "1"],
  );
  assert.equal(calls[0].url.searchParams.get("select_card"), "1");
});

test("radio.heartMode plays songs like the seed, falling back to the stream", async () => {
  const { mod, calls } = await loadPlugin({
    handler: api({
      "rec/music/similar/list": ok({ musicList: [track({ id: 228908 }), track({ id: 111 }), track({ id: 112 })] }),
      "service/music/recommendList": ok({ musicList: [track({ id: 9 })] }),
    }),
  });
  const songs = await mod.cloudy.radio.heartMode({ song: "228908", start: "1", playlist: "liked" });
  assert.deepEqual(songs.map((song) => song.id), ["111", "112"]);
  assert.ok(calls.every((call) => call.url.pathname.endsWith("/rec/music/similar/list")));
  assert.equal(calls[0].url.searchParams.get("musicId"), "228908");
  assert.equal(await mod.cloudy.radio.trash({ id: "1" }), null);

  const fallback = await loadPlugin({
    handler: api({
      "rec/music/similar/list": ok({ musicList: [] }),
      "service/music/recommendList": ok({ musicList: [track({ id: 9 })] }),
    }),
  });
  const stream = await fallback.mod.cloudy.radio.heartMode({ song: "228908" });
  assert.deepEqual(stream.map((song) => song.id), ["9"]);
});

test("library.userPlaylists puts the fixed liked playlist first among the listener's own", async () => {
  const { mod } = await loadPlugin({
    storage: { session },
    handler: api({
      "service/playlist/fond": ok({ id: 13, name: "我喜欢", pic: "http://img.example/liked.jpg", musicCount: 2 }),
      "service/playlist/userCreate": ok({ playLists: [{ id: 100, name: "我的歌单", sourceType: 5 }] }),
      "service/collect/4/list": ok({ playLists: [playlistWire({ id: 200, name: "收藏的歌单", sourceType: 4 })] }),
    }),
  });
  const { made, saved } = await mod.cloudy.library.userPlaylists({ user: "68813768" });
  assert.equal(made[0].id, "liked");
  assert.equal(made[0].fixed, true);
  assert.equal(made[0].name, "我喜欢");
  assert.equal(made[0].imageUrl, "http://img.example/liked.jpg");
  assert.equal(made[1].id, "pl-5-100");
  assert.equal(made[1].mine, true);
  assert.equal(saved[0].id, "pl-4-200");
  assert.equal(saved[0].saved, true);
});

test("library.userPlaylists is empty when signed out", async () => {
  const { mod, calls } = await loadPlugin({ handler: api({}) });
  assert.deepEqual(await mod.cloudy.library.userPlaylists({ user: "1" }), { made: [], saved: [] });
  assert.equal(calls.length, 0);
});

test("the liked playlist opens with its songs and its head", async () => {
  const { mod } = await loadPlugin({
    storage: { session },
    handler: api({
      "service/playlist/fond": ok({ id: 13, name: "我喜欢", pic: "http://img.example/liked.jpg", musicCount: 1 }),
      "service/playlist/13/musicList": ok({ total: 1, list: [track()] }),
    }),
  });
  const pl = await mod.playlist({ id: "liked" });
  assert.equal(pl.id, "liked");
  assert.equal(pl.name, "我喜欢");
  assert.equal(pl.fixed, true);
  assert.equal(pl.mine, true);
  assert.equal(pl.trackCount, 1);
  assert.equal(pl.tracks[0].id, "228908");
  const summary = await mod.cloudy.library.summary({ id: "liked" });
  assert.equal(summary.id, "liked");
  assert.equal(summary.tracks, undefined);
});

test("library.summary reads a playlist's head without its songs", async () => {
  const { mod, calls } = await loadPlugin({
    storage: { session },
    handler: api({
      "service/playlist/info/9": (url) =>
        url.searchParams.get("source") === "5" ? ok(playlistInfo()) : ok({ id: 0, name: "" }),
      "service/bang/16/musics": ok({ id: 16, name: "热歌榜", pic: "http://img.example/bang.jpg", pub: "2026-12-21", total: 100 }),
      "service/music_topics/details": ok({ id: 9, name: "话题", description: "说明", pic: "http://img.example/t.jpg", musicCnt: 3 }),
    }),
  });
  const pl = await mod.cloudy.library.summary({ id: "pl-5-9" });
  assert.equal(pl.id, "pl-5-9");
  assert.equal(pl.name, "测试歌单");
  assert.equal(pl.tracks, undefined);
  assert.ok(!calls.some((call) => call.url.pathname.includes("/musicList")));

  const bang = await mod.cloudy.library.summary({ id: "bang-16" });
  assert.equal(bang.id, "bang-16");
  assert.equal(bang.name, "热歌榜");
  assert.equal(bang.trackCount, 100);

  const tp = await mod.cloudy.library.summary({ id: "tp-9" });
  assert.equal(tp.id, "tp-9");
  assert.equal(tp.trackCount, 3);
});

test("library.likedIds lists every liked song once", async () => {
  const { mod } = await loadPlugin({
    storage: { session },
    handler: api({
      "service/playlist/fond": ok({ id: 13 }),
      "service/playlist/13/musicList": (url) =>
        Number(url.searchParams.get("pn")) === 1
          ? ok({ total: 2, list: [track({ id: 1 }), track({ id: 2 })] })
          : ok({ total: 2, list: [] }),
    }),
  });
  assert.deepEqual(await mod.cloudy.library.likedIds({ user: "68813768" }), ["1", "2"]);
});

test("library.details keeps the order asked and leaves out missing songs", async () => {
  const { mod, calls } = await loadPlugin({
    handler: api({
      "service/music/info": (url) => {
        const id = Number(url.searchParams.get("musicId"));
        if (id === 2) return ok({});
        return ok(track({ id, name: `歌 ${id}` }));
      },
    }),
  });
  const tracks = await mod.cloudy.library.details({ ids: ["3", "2", "1", "3"] });
  assert.deepEqual(tracks.map((song) => song.id), ["3", "1"]);
  assert.equal(calls.length, 3);
});

test("library.artistSongs and artistAlbums page with limit and offset", async () => {
  const { mod, calls } = await loadPlugin({
    handler: api({
      "service/artist/music/336": (url) => {
        const pn = Number(url.searchParams.get("pn"));
        if (pn === 2) return ok({ total: 5, resultList: [track({ id: 4 }), track({ id: 5 })] });
        return ok({ total: 5, resultList: [] });
      },
      "service/artist/album/336": (url) =>
        Number(url.searchParams.get("pn")) === 1
          ? ok({ total: 4, resultList: [{ albumId: 1000, album: "A" }, { albumId: 1001, album: "B" }, { albumId: 1002, album: "C" }] })
          : ok({ total: 4, resultList: [] }),
    }),
  });
  const page = await mod.cloudy.library.artistSongs({ id: "ar-336", limit: 2, offset: 2 });
  assert.deepEqual(page.tracks.map((song) => song.id), ["4", "5"]);
  assert.equal(page.total, 5);
  assert.equal(page.more, true);
  const songCall = calls.find((call) => call.url.pathname.endsWith("/service/artist/music/336"));
  assert.equal(songCall.url.searchParams.get("pn"), "2");
  assert.equal(songCall.url.searchParams.get("rn"), "2");

  const albums = await mod.cloudy.library.artistAlbums({ id: "ar-336", limit: 3, offset: 0 });
  assert.deepEqual(albums.albums.map((album) => album.id), ["al-1000", "al-1001", "al-1002"]);
  assert.equal(albums.more, true);
  await mod.cloudy.library.artistAlbums({ id: "ar-336", limit: 3, offset: 3 });
  const lastCall = calls.filter((call) => call.url.pathname.endsWith("/service/artist/album/336")).at(-1);
  assert.equal(lastCall.url.searchParams.get("pn"), "2");
});

test("library.followedArtists reads what Bodian answers and tolerates an empty one", async () => {
  const withList = await loadPlugin({
    storage: { session },
    handler: api({
      "service/collect/7/list": ok({ artists: [{ artistId: 336, name: "周杰伦", pic: "http://img.example/a.jpg" }] }),
    }),
  });
  const list = await withList.mod.cloudy.library.followedArtists();
  assert.equal(list[0].id, "ar-336");
  assert.equal(list[0].name, "周杰伦");

  const empty = await loadPlugin({
    storage: { session },
    handler: api({ "service/collect/7/list": ok({}) }),
  });
  assert.deepEqual(await empty.mod.cloudy.library.followedArtists(), []);
});

test("reordering is reported as unsupported", async () => {
  const { mod } = await loadPlugin({ handler: api({}) });
  await assert.rejects(
    () => mod.cloudy.library.moveTracks({ playlist: "pl-5-9", ids: ["1"], before: "" }),
    (error) => error.code === "unsupported",
  );
});

test("threads comments show the best ones on the first page and the latest ones page on", async () => {
  const { mod, calls } = await loadPlugin({
    handler: api({
      "comments/v3/hot": ok({
        comment_list: [{ id: 100, content: "最热", likeCount: 99, like: 0, createTime: "2026-01-02 03:04:05" }],
        comment_total: 2,
        more: false,
      }),
      "comments/v3/new": (url) => {
        const pn = Number(url.searchParams.get("pn"));
        return ok({
          comment_list: pn === 1
            ? [{ id: 200, content: "最新一", createTime: "2026-01-03 03:04:05" }]
            : [{ id: 201, content: "最新二", createTime: "2026-01-04 03:04:05" }],
          comment_total: 2,
          more: pn === 1,
        });
      },
    }),
  });
  const first = await mod.cloudy.threads.comments({ thread: "track:228908", offset: 0, limit: 5 });
  assert.equal(first.comments[0].text, "最新一");
  assert.equal(first.hot[0].text, "最热");
  assert.equal(first.total, 2);
  assert.equal(first.more, true);
  const newCall = calls.find((call) => call.url.pathname.endsWith("/comments/v3/new"));
  assert.equal(newCall.headers.plat, "android");
  assert.equal(newCall.url.searchParams.get("moduleId"), "228908");
  // Bodian's hot list answers everything when asked for fewer than ten.
  const hotCall = calls.find((call) => call.url.pathname.endsWith("/comments/v3/hot"));
  assert.equal(hotCall.url.searchParams.get("rn"), "30");

  const before = calls.length;
  const second = await mod.cloudy.threads.comments({ thread: "track:228908", offset: 5, limit: 5 });
  assert.equal(second.comments[0].text, "最新二");
  assert.equal(second.hot, undefined);
  const pageCalls = calls.slice(before);
  assert.equal(pageCalls.length, 1, "later pages do not ask for the hot list again");
  assert.equal(pageCalls[0].url.searchParams.get("pn"), "2");
});

test("threads post, like, delete and counts reach Bodian's comment endpoints", async () => {
  const { mod, calls } = await loadPlugin({
    storage: { session },
    handler: api({
      "comments/v3/publish": ok({
        comment_info: {
          id: 31981077,
          content: "好听",
          userInfo: { nickname: "我", headImg: "http://img.example/me.jpg" },
          publishTime: "2026-11-08 12:00:00",
        },
      }),
      "comments/v3/like": ok({}),
      "comments/v3/remove": ok({}),
      "comments/v3/new": ok({ comment_list: [{ id: 1 }], comment_total: 42, more: false }),
    }),
  });
  const posted = await mod.cloudy.threads.post({ thread: "track:228908", text: " 好听 " });
  assert.equal(posted.id, "31981077");
  assert.equal(posted.author, "我");
  const publish = calls.find((call) => call.url.pathname.endsWith("/comments/v3/publish"));
  assert.deepEqual(JSON.parse(publish.body), { moduleType: 2, moduleId: 228908, content: "好听" });
  assert.equal(publish.url.searchParams.get("uid"), "68813768");

  await mod.cloudy.threads.like({ thread: "track:228908", id: "31981077", on: true });
  const like = calls.find((call) => call.url.pathname.endsWith("/comments/v3/like"));
  assert.deepEqual(JSON.parse(like.body), { uid: 68813768, moduleType: 2, moduleId: 228908, commentId: 31981077, op: 1 });

  await mod.cloudy.threads.delete({ thread: "track:228908", id: "31981077" });
  const remove = calls.find((call) => call.url.pathname.endsWith("/comments/v3/remove"));
  assert.deepEqual(JSON.parse(remove.body), { uid: 68813768, moduleType: 2, moduleId: 228908, commentId: 31981077 });

  const counts = await mod.cloudy.threads.counts({ thread: "track:228908" });
  assert.equal(counts.comments, 42);

  await assert.rejects(() => mod.cloudy.threads.comments({ thread: "nope" }), (error) => error.code === "unavailable");
});

test("threads post needs a session and a body", async () => {
  const { mod, calls } = await loadPlugin({ handler: api({}) });
  await assert.rejects(() => mod.cloudy.threads.post({ thread: "track:1", text: "hi" }), (error) => error.code === "signIn");
  assert.equal(calls.length, 0);
});

test("download.stream hands Cloudy the audio at the quality it asks for", async () => {
  const { mod, calls } = await loadPlugin({
    handler: api({
      "play/music/v2/audioUrl": (url) => {
        const br = Number(url.searchParams.get("br"));
        return ok({
          audioUrl: `https://bd-er.kuwo.cn/${br}.flac`,
          format: br === 2000 ? "flac" : "mp3",
          bitrate: br === 2000 ? 2000 : br,
          size: "20.00Mb",
        });
      },
    }),
  });
  const stream = await mod.cloudy.download.stream({ id: "228908", quality: "lossless" });
  assert.equal(stream.type, "flac");
  assert.equal(stream.quality, "lossless");
  assert.equal(calls[0].url.searchParams.get("br"), "2000");
});

test("stream skips hosts Cloudy says sent a broken file", async () => {
  const { mod, calls } = await loadPlugin({
    handler: api({
      "play/music/v2/audioUrl": (url) => {
        const br = Number(url.searchParams.get("br"));
        return ok({
          audioUrl: `https://${br === 20000 ? "bad.example" : "good.example"}/${br}.mp3`,
          format: "mp3",
          bitrate: br === 128 ? 128 : 320,
        });
      },
    }),
  });
  const stream = await mod.stream({ id: "1", quality: "high", avoid: ["bad.example"] });
  assert.equal(stream.url, "https://good.example/320.mp3");
  assert.deepEqual(calls.map((call) => call.url.searchParams.get("br")), ["20000", "320"]);
});
