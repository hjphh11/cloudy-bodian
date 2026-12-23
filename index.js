// 波点音乐 (Bodian) for Cloudy, and for MyGo Music.
//
// Bodian's API answers JSON under bd-api.kuwo.cn,
// with headers naming the app, and a session whose token is bound to this
// install's device ID. The plugin keeps both in the host's keychain where
// Cloudy offers one, and in host.storage otherwise.
//
// Everything above the extensions is the MyGo Music source API; the
// `cloudy` export at the bottom adds Cloudy's own pages: discover, radio,
// library, threads and download.

const API = "https://bd-api.kuwo.cn/api/";
const LYRIC = "https://mlyric.kuwo.cn/mobi.s";
const UA = "Dart/3.3 (dart:io)";
const PAGE = 30;
const ARTIST_TRACK_LIMIT = 100;
const ARTIST_ALBUM_LIMIT = 1000;
const PLAYLIST_LIMIT = 1000;
const REQUEST_TIMEOUT = 8000;
// The host gives a call 30 seconds; stop short of it so the answer is ours.
const CALL_BUDGET = 25000;
const SESSION_KEY = "session";
const DEVID_KEY = "devid";
const RECENT_KEY = "recent";
const RECENT_LIMIT = 100;
// The listener's liked songs, as a playlist id Cloudy opens like any other.
const LIKED_ID = "liked";
// What the listener picked for Cloudy's daily styles.
const STYLE_TAGS_KEY = "styleTags";
// The last sign-in or sign-out, for the diagnostics action.
const LAST_AUTH_KEY = "lastAuth";
const PLUGIN_VERSION = "1.1.0";

// Which of Bodian's list sources a playlist is in.
const SOURCE_OTHERS = 4; // playlists listeners made public
const SOURCE_OWN = 5; // the listener's own
const SOURCE_ALBUM = 6; // saved albums
const SOURCE_ARTIST = 7; // followed artists
const SOURCE_LIKED = 13;

// The envelope's code for a session Bodian no longer takes.
const SIGNED_OUT = [-101, 11012];
const NO_STREAM = [20012, 20018, 20019];

function fail(code, message) {
  const error = new Error(message || code);
  error.code = code;
  return error;
}

// maskUid shortens a listener's id for the diagnostics text.
function maskUid(value) {
  const uid = String(value || "").trim();
  if (!uid) return "-";
  if (uid.length <= 4) return uid;
  return uid.slice(0, 2) + "****" + uid.slice(-2);
}

// formatTime is a moment as the listener's clock reads it, for diagnostics.
function formatTime(ms) {
  const at = Number(ms);
  if (!Number.isFinite(at) || at <= 0) return "";
  try {
    const d = new Date(at);
    const pad = (n) => (n < 10 ? "0" + n : String(n));
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  } catch (ignored) {
    return "";
  }
}

// noteAuth remembers how the last sign-in went, without any credential.
function noteAuth(result, message) {
  try {
    host.storage.set(LAST_AUTH_KEY, { at: Date.now(), result: String(result || ""), message: String(message || "") });
  } catch (ignored) {
    // Diagnostics are a convenience; failing to store them breaks nothing.
  }
}

function lastAuth() {
  try {
    const saved = host.storage.get(LAST_AUTH_KEY);
    return saved && typeof saved === "object" ? saved : null;
  } catch (ignored) {
    return null;
  }
}

// wasAborted reports whether a call ended because its caller went away.
function wasAborted(error, signal) {
  if (signal && signal.aborted) return true;
  return !!(error && error.code === "timeout");
}

// deadline is when a whole export has to answer, before the host's own 30s.
function deadline(ms = CALL_BUDGET) {
  return Date.now() + ms;
}

function expired(until) {
  return !!until && Date.now() >= until;
}

function timedOut() {
  return fail("timeout", t("Bodian Music timed out, please try again"));
}

// abortGate links the caller's signal (Cloudy passes one on every call)
// with this request's own timeout, so a call the app no longer wants stops
// its fetch instead of running on.
function abortGate(signal, ms) {
  const controller = new AbortController();
  let byTimeout = false;
  const timer = setTimeout(() => {
    byTimeout = true;
    controller.abort();
  }, Math.max(1, ms));
  const onAbort = () => controller.abort();
  const listening = !!(signal && typeof signal.addEventListener === "function");
  if (signal && signal.aborted) controller.abort();
  else if (listening) signal.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => byTimeout,
    done() {
      clearTimeout(timer);
      if (listening && typeof signal.removeEventListener === "function") signal.removeEventListener("abort", onAbort);
    },
  };
}

// sleep waits ms, giving up early when the caller's signal is aborted.
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(timedOut());
      return;
    }
    let timer = null;
    const onAbort = () => {
      if (timer !== null) clearTimeout(timer);
      reject(timedOut());
    };
    timer = setTimeout(() => {
      if (signal && typeof signal.removeEventListener === "function") signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal && typeof signal.addEventListener === "function") signal.addEventListener("abort", onAbort, { once: true });
  });
}

// notifyAccountChanged tells Cloudy the account row should be asked for
// again, after Bodian let go of an expired session.
function notifyAccountChanged() {
  if (typeof host.emit !== "function") return;
  try {
    host.emit("accountChanged", null);
  } catch (ignored) {
    // An older host knows no events.
  }
}

// safeURL keeps a remote address from naming anything but the web: the app
// would read a file:// URL it was given as a cover or a stream.
function safeURL(value) {
  const url = String(value || "");
  return /^https?:\/\//i.test(url) ? url : "";
}

// coverURL asks for the JPEG of a cover Bodian gives as WebP. The system
// media controls take a cover's bytes as they come, without decoding a
// WebP, so a song played from radio, the home page or a chart showed no
// cover there, while search's JPEG did. Bodian's image server serves the
// same picture as JPEG under the same name.
function coverURL(value) {
  return safeURL(value).replace(/\.webp(?=$|[?#])/i, ".jpg");
}

// t is what the app says in the listener's language: the plugin writes
// English, and locales/zh-CN.json says it in Chinese.
function t(text, values) {
  let out = typeof host.t === "function" ? host.t(text) : text;
  if (values) {
    out = out.replace(/\{(\w+)\}/g, (whole, key) =>
      Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : whole);
  }
  return out;
}

// --- storage ---------------------------------------------------------------

function randomDevid() {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// storedDevid is a device ID Bodian knows this install by, made on first use.
function storedDevid(key) {
  let id = host.storage.get(key);
  if (!id) {
    id = randomDevid();
    host.storage.set(key, id);
  }
  return id;
}

// devid is this install's device ID: Bodian trusts a device it has seen
// before, and a token is only good on the device it was issued to.
function devid() {
  return storedDevid(DEVID_KEY);
}

// freshDevid is a device Bodian has not tied to the listener. It ties a
// device to an account once that one signs in, and gives a scene a finite
// list per device: 睡前 listed its songs, then nothing, and this install's
// own device had nothing left. A device made for this run lists it afresh,
// while the request still carries the listener's session.
let freshDeviceId = "";
function freshDevid() {
  if (!freshDeviceId) freshDeviceId = randomDevid();
  return freshDeviceId;
}

// Cloudy gives plugins with the secrets service a keychain to keep tokens
// in; MyGo Music has only host.storage. A session saved in storage before
// the keychain was there moves over the first time it is read.
function keychain() {
  return host.secrets && typeof host.secrets.get === "function" && typeof host.secrets.set === "function"
    ? host.secrets
    : null;
}

function session() {
  const keyring = keychain();
  if (keyring) {
    const raw = keyring.get(SESSION_KEY);
    if (typeof raw === "string" && raw) {
      try {
        const saved = JSON.parse(raw);
        if (saved && saved.uid && saved.token) return saved;
      } catch (ignored) {
        // Unreadable: treat as signed out.
      }
    }
    const legacy = host.storage.get(SESSION_KEY);
    if (legacy && legacy.uid && legacy.token) {
      keyring.set(SESSION_KEY, JSON.stringify(legacy));
      host.storage.remove(SESSION_KEY);
      return legacy;
    }
    return null;
  }
  return host.storage.get(SESSION_KEY) || null;
}

function setSession(value) {
  const keyring = keychain();
  if (keyring) {
    if (value) keyring.set(SESSION_KEY, JSON.stringify(value));
    else keyring.remove(SESSION_KEY);
    host.storage.remove(SESSION_KEY);
    return;
  }
  if (value) host.storage.set(SESSION_KEY, value);
  else host.storage.remove(SESSION_KEY);
}

async function requireSession() {
  const s = session();
  if (!s) throw fail("signIn", t("Sign in to Bodian Music first"));
  return s;
}

// --- requests --------------------------------------------------------------

function headers(extra, freshDevice, deviceId) {
  const device = deviceId || (freshDevice ? freshDevid() : devid());
  const h = {
    "User-Agent": UA,
    plat: "win",
    channel: "W1",
    ver: "1.1.7",
    svrver: "13",
    "api-ver": "application/json",
    brand: "Windows",
    net: "wifi",
    devid: device,
    qimei36: device,
    ...extra,
  };
  const s = session();
  if (s) {
    h.uid = String(s.uid);
    h.token = s.token;
  }
  return h;
}

async function request(path, { query, method = "GET", body, headers: extra, deadline: until, freshDevice = false, sessionInQuery = true, device, signal } = {}) {
  if (expired(until)) throw timedOut();
  if (signal && signal.aborted) throw timedOut();
  let url = API + path;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null) q.set(k, String(v));
  }
  // Bodian's writes, and some of its reads, take the session in the query
  // as well as the headers. A read from a fresh device sends it in the
  // headers only: a query uid makes it answer with the account's own picks,
  // which can be empty, where the headers alone give the scene's songs.
  const s = sessionInQuery && !freshDevice ? session() : null;
  if (s) {
    q.set("uid", String(s.uid));
    q.set("token", s.token);
  }
  const text = q.toString();
  if (text) url += `?${text}`;
  const init = { method, headers: headers(extra, freshDevice, device) };
  if (body !== undefined) {
    init.method = method === "GET" ? "POST" : method;
    init.body = JSON.stringify(body);
    init.headers["Content-Type"] = "application/json";
  }
  const wait = until ? Math.min(REQUEST_TIMEOUT, until - Date.now()) : REQUEST_TIMEOUT;
  const gate = abortGate(signal, wait);
  init.signal = gate.signal;
  let envelope;
  try {
    const response = await fetch(url, init);
    if (!response.ok) {
      // The API answers its own errors in JSON with a 200, so a status here
      // is the web's, not Bodian's. Keep whichever code says more.
      let code = response.status;
      try {
        const answer = await response.json();
        if (answer && answer.code !== undefined && Number(answer.code) !== 200) code = answer.code;
      } catch (ignored) {
        // Not JSON: the status is all there is.
      }
      throw fail("http", t("Bodian Music answered with an error ({code})", { code }));
    }
    try {
      envelope = await response.json();
    } catch (error) {
      if (gate.signal.aborted) throw error;
      throw fail("invalid", t("Bodian Music returned invalid data"));
    }
  } catch (error) {
    if (gate.signal.aborted) throw timedOut();
    if (error && (error.code === "http" || error.code === "invalid")) throw error;
    throw new Error(t("Can’t reach Bodian Music, check your network"));
  } finally {
    gate.done();
  }
  if (!envelope || typeof envelope !== "object") throw new Error(t("Bodian Music returned invalid data"));
  const code = Number(envelope.code);
  if (code !== 200) {
    if (SIGNED_OUT.includes(code)) {
      // Only the session the request went out with may be cleared: one
      // answered late can't wipe a session a sign-in has just stored.
      const current = session();
      if (!current || (s && current.uid === s.uid && current.token === s.token)) {
        const had = !!current;
        setSession(null);
        forgetLibrary();
        if (had) {
          noteAuth("expired", t("Your Bodian Music session expired, sign in again"));
          notifyAccountChanged();
        }
      }
      throw fail("signIn", t("Your Bodian Music session expired, sign in again"));
    }
    if (NO_STREAM.includes(code)) throw fail("unavailable", t("Bodian Music can’t play this song"));
    // "api" says the answer came, and says no: a probe for a playlist in
    // another of Bodian's lists can go on, a network failure can't.
    throw fail("api", t("Bodian Music answered with an error ({code})", { code: Number.isFinite(code) ? code : "?" }));
  }
  return envelope.data;
}

const get = (path, query, extra) => request(path, { query, ...extra });
const post = (path, body, extra) => request(path, { method: "POST", body, ...extra });

// --- IDs -------------------------------------------------------------------
// MyGo Music IDs are strings of the source's own; ours say what kind of
// thing they name, and a playlist also which of Bodian's lists it's in.

const plID = (source, raw) => `pl-${source || 0}-${raw}`;
const bangID = (raw) => `bang-${raw}`;
const albumID = (raw) => `al-${raw}`;
const artistID = (raw) => `ar-${raw}`;
// A calendar card is a story, not only its song: the same song can come back
// on another day under another story, so the entry's id leads.
const calendarID = (entry, song) => `cal-${entry}-${song}`;

function digits(value) {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text) || Number(text) <= 0) throw fail("unavailable", t("Invalid Bodian Music ID"));
  return text;
}

function parsePrefixed(value, prefix) {
  const m = new RegExp(`^${prefix}-(\\d+)$`).exec(String(value ?? ""));
  if (!m) throw fail("unavailable", t("Invalid Bodian Music ID"));
  return m[1];
}

function parsePlaylistID(value) {
  const m = /^pl-(\d+)-(\d+)$/.exec(String(value ?? ""));
  if (!m) throw fail("unavailable", t("Invalid Bodian Music playlist"));
  return { source: Number(m[1]), raw: m[2] };
}

// --- mapping ---------------------------------------------------------------

function artistOf(id, name, image) {
  return { id: artistID(id), name: name || "", imageUrl: safeURL(image) };
}

function toArtist(wire = {}) {
  return artistOf(wire.id || wire.artistId, wire.name, wire.pic);
}

function toAlbum(wire = {}) {
  // A track wire carries its song's id; only an album wire's own id names an
  // album, so a track without an albumId gets none rather than the song's.
  const id = wire.albumId || (wire.album || wire.albumPic ? "" : wire.id) || "";
  const artists = Array.isArray(wire.artists) && wire.artists.length
    ? wire.artists.map(toArtist)
    : wire.artist
      ? [artistOf(wire.artistId, wire.artist)]
      : [];
  // Album wires say showtime, track wires say releaseDate.
  const releasedText = String(wire.showtime || wire.releaseDate || "").slice(0, 10);
  const album = {
    id: id ? albumID(id) : "",
    name: wire.album || wire.name || "",
    imageUrl: coverURL(wire.albumPic || wire.pic),
    artists,
    released: /^\d{4}-\d{2}-\d{2}$/.test(releasedText) ? releasedText : "",
  };
  if (wire.info) album.description = String(wire.info);
  if (Number(wire.musicCount) > 0) album.trackCount = Number(wire.musicCount);
  return album;
}

// Cloudy names a song's comments by its thread; Bodian's are the song's id.
const trackThread = (id) => `track:${id}`;

function toTrack(wire = {}) {
  const artists = Array.isArray(wire.artists) && wire.artists.length
    ? wire.artists.map(toArtist)
    : wire.artist
      ? [artistOf(wire.artistId, wire.artist)]
      : [];
  const pay = wire.payInfo || {};
  const id = String(wire.id ?? wire.rid ?? "");
  return {
    id,
    name: wire.name || wire.songName || "",
    artists,
    album: toAlbum(wire),
    // Bodian counts seconds, MyGo Music milliseconds.
    duration: Math.max(0, Number(wire.duration) || 0) * 1000,
    url: `https://www.kuwo.cn/play_detail/${id}`,
    unavailable: wire.online === 0 || pay.cannotOnlinePlay === 1,
    // Cloudy's comment drawers and Cloudy's threads group go by this.
    thread: id ? trackThread(id) : "",
  };
}

function toPlaylist(wire = {}) {
  const source = Number(wire.sourceType ?? wire.source ?? 0);
  const raw = wire.id ?? wire.playlistId ?? "";
  return {
    id: plID(source, raw),
    name: wire.name || wire.title || "",
    imageUrl: safeURL(wire.pic || wire.cover),
    description: wire.description || "",
    owner: wire.creatorName || wire.creator_name || wire.nickname || "",
    trackCount: Number(wire.musicCount ?? wire.musicnum ?? wire.total) || 0,
    saved: source === SOURCE_OTHERS && !!wire.collect,
  };
}

function toChart(wire = {}) {
  const preview = (Array.isArray(wire.musics) ? wire.musics : [])
    .slice(0, 3)
    .map((song) => ({
      first: song.name || song.songName || "",
      second: (Array.isArray(song.artists) && song.artists.length
        ? song.artists.map((a) => a && a.name).filter(Boolean).join(" / ")
        : song.artist) || "",
    }))
    .filter((line) => line.first);
  return {
    id: bangID(wire.id),
    name: wire.name || "",
    imageUrl: safeURL(wire.pic),
    description: wire.pub ? t("Updated {date}", { date: wire.pub }) : "",
    trackCount: Number(wire.total) || (Array.isArray(wire.musics) ? wire.musics.length : 0),
    ...(preview.length ? { preview } : {}),
  };
}

function toComment(wire = {}) {
  const user = wire.userInfo || {};
  return {
    id: String(wire.id ?? ""),
    author: user.nickname || wire.nickname || "",
    avatarUrl: safeURL(user.headImg || wire.headImg),
    text: wire.content || "",
    time: commentTime(wire.publishTime || wire.createTime),
    likes: Number(wire.likeCount) || 0,
    liked: Number(wire.like) > 0,
  };
}

// Bodian says a comment's time as the app in China does, sometimes with only
// its day; both are read as Beijing time rather than the listener's.
function commentTime(text) {
  const value = String(text || "").trim();
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(value);
  if (!match) {
    match = /^(\d{2})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(value);
    if (!match) return 0;
    match = [match[0], `20${match[1]}`, match[2], match[3], match[4], match[5], match[6]];
  }
  const at = Date.UTC(
    Number(match[1]), Number(match[2]) - 1, Number(match[3]),
    (Number(match[4]) || 0) - 8, Number(match[5]) || 0, Number(match[6]) || 0,
  );
  return Number.isFinite(at) ? at : 0;
}

// --- base64 ----------------------------------------------------------------
// moejs has no atob/btoa: these are small, and the lyrics need UTF-8.

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function b64encode(text) {
  let out = "";
  for (let i = 0; i < text.length; i += 3) {
    const a = text.charCodeAt(i) & 0xff;
    const b = i + 1 < text.length ? text.charCodeAt(i + 1) & 0xff : 0;
    const c = i + 2 < text.length ? text.charCodeAt(i + 2) & 0xff : 0;
    out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < text.length ? B64[((b & 15) << 2) | (c >> 6)] : "=";
    out += i + 2 < text.length ? B64[c & 63] : "=";
  }
  return out;
}

function b64decode(text) {
  const clean = String(text || "").replace(/[^A-Za-z0-9+/]/g, "");
  const bytes = [];
  for (let i = 0; i < clean.length; i += 4) {
    const n = [0, 1, 2, 3].map((k) => B64.indexOf(clean[i + k] || "A"));
    bytes.push(((n[0] << 2) | (n[1] >> 4)) & 0xff);
    if (i + 2 < clean.length) bytes.push(((n[1] << 4) | (n[2] >> 2)) & 0xff);
    if (i + 3 < clean.length) bytes.push(((n[2] << 6) | n[3]) & 0xff);
  }
  return utf8(bytes);
}

function utf8(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i++];
    let cp;
    if (b < 0x80) cp = b;
    else if (b < 0xe0) cp = ((b & 0x1f) << 6) | (bytes[i++] & 0x3f);
    else if (b < 0xf0) cp = ((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
    else cp = ((b & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
    if (cp > 0xffff) {
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else out += String.fromCharCode(cp);
  }
  return out;
}

// --- signing in ------------------------------------------------------------

async function profileOf(uid, until, signal) {
  const data = await get(`ucenter/users/pub/${uid}`, { fromUid: uid, platform: "ios" }, { deadline: until, signal });
  const user = (data && data.userInfo) || data || {};
  return {
    id: String(user.id || uid),
    name: user.nickname || user.name || t("Bodian Music listener"),
    imageUrl: safeURL(user.headImg || user.avatar),
    page: "me",
  };
}

async function signInFlow(args = {}) {
  const signal = args.signal;
  const ends = Date.now() + 240000;
  host.signInPrompt({ text: t("Getting the sign-in QR code…") });
  const { qrCode } = await get("ucenter/login/qrCode", undefined, { deadline: ends, signal });
  if (!qrCode) throw new Error(t("Bodian Music did not return a sign-in QR code"));
  const content = `https://bodian-oia.kuwo.cn/bodian/download.html?pageName=login_pc&pt=3&id=${encodeURIComponent(qrCode)}`;
  host.signInPrompt({ qr: content, text: t("Scan with the Bodian Music app and confirm on your phone") });

  // Leave the host's time room for the login and the profile.
  const pollUntil = Math.min(Date.now() + 150000, ends - 60000);
  let confirmed = false;
  while (Date.now() < pollUntil) {
    await sleep(1500, signal);
    let status;
    try {
      ({ status } = await get("ucenter/login/qrCodeStatus", { qrCode }, { deadline: ends, signal }));
    } catch (error) {
      if (signal && signal.aborted) throw error;
      continue;
    }
    if (Number(status) === 2) throw new Error(t("The QR code expired, sign in again"));
    if (Number(status) === 3) {
      confirmed = true;
      break;
    }
  }
  if (!confirmed) throw new Error(t("Sign-in was cancelled or timed out"));

  // The phone confirmed it; the session may take a moment to be issued. The
  // login is retried only until a session comes back: the QR code is spent
  // once it does, and the profile is asked for separately.
  let data = null;
  for (let attempt = 0; attempt < 5 && !data; attempt++) {
    if (Date.now() > ends - 20000) break;
    try {
      const answer = await post("ucenter/users/login", { authType: 10, qrCode }, { deadline: ends, signal });
      const id = answer && (answer.id || (answer.userInfo && answer.userInfo.id));
      if (!answer || !answer.token || !id) throw new Error(t("Bodian Music did not return a session"));
      data = answer;
    } catch (error) {
      if (error && error.code === "unavailable") throw error;
      if (signal && signal.aborted) throw error;
      if (attempt === 4) throw error;
      await sleep(1000, signal);
    }
  }
  const uid = data && (data.id || (data.userInfo && data.userInfo.id));
  if (!data || !data.token || !uid) throw new Error(t("Sign-in failed, scan again"));
  setSession({ uid: String(uid), token: data.token });
  forgetLibrary();

  let profile = null;
  try {
    profile = await profileOf(uid, ends, signal);
  } catch (error) {
    if (error && error.code === "signIn") throw error;
    // The session is good; a profile that didn't load leaves the name out.
  }
  if (!profile) profile = { id: String(uid), name: t("Bodian Music listener"), imageUrl: "", page: "me" };
  if (data.userInfo) {
    profile.name = data.userInfo.nickname || profile.name;
    profile.imageUrl = safeURL(data.userInfo.headImg) || profile.imageUrl;
  }
  host.signInPrompt({ text: t("Signed in") });
  return profile;
}

export async function signIn(args = {}) {
  try {
    const account = await signInFlow(args || {});
    const name = account && account.name ? account.name : "";
    noteAuth("ok", name ? t("Signed in") + "（" + name + "）" : t("Signed in"));
    return account;
  } catch (error) {
    const aborted = wasAborted(error, args && args.signal);
    noteAuth(
      aborted ? "canceled" : "failed",
      aborted ? t("Sign-in was cancelled or timed out") : (error && error.message) || t("Sign-in failed, scan again"),
    );
    throw error;
  }
}

export function signOut() {
  setSession(null);
  forgetLibrary();
  noteAuth("signout", t("Signed out"));
}

export async function account(args = {}) {
  const s = session();
  if (!s) return null;
  try {
    return await profileOf(s.uid, undefined, args.signal);
  } catch (error) {
    if (error && error.code === "signIn") return null;
    throw error;
  }
}

// --- search ----------------------------------------------------------------

export async function search({ query, kind = "tracks", offset = 0, limit, signal }) {
  const text = String(query || "").trim();
  if (!text) return { [kind]: [], more: false };
  offset = Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
  // Cloudy names how many it wants; MyGo Music leaves it out.
  const size = Number.isSafeInteger(limit) && limit > 0 && limit <= 100 ? limit : PAGE;
  const pn = Math.floor(offset / size);
  const base = { keyword: text, pn, rn: size };

  if (kind === "tracks") {
    const data = await get("search/music/list", { ...base, correct: 1 }, { signal });
    const list = data.resultList || [];
    return { tracks: list.map(toTrack), more: list.length >= size };
  }
  if (kind === "artists") {
    const data = await get("search/artist/list", base, { signal });
    const list = data.resultList || [];
    return { artists: list.map(toArtist), more: list.length >= size };
  }
  if (kind === "albums") {
    const data = await get("search/album/list", base, { signal });
    const list = data.resultList || [];
    return { albums: list.map(toAlbum), more: list.length >= size };
  }
  if (kind === "playlists") {
    const data = await get("search/playlist/list", base, { signal });
    const list = data.resultList || [];
    return { playlists: list.map(toPlaylist), more: list.length >= size };
  }
  throw fail("unsupported", t("Bodian Music can’t search for that"));
}

export async function suggest({ query, signal }) {
  const text = String(query || "").trim();
  // What listeners type is answered with what they are about to type; an
  // empty box gets Bodian's hot words instead.
  try {
    if (text) {
      const data = await get("search/tip/v2/list", { keyword: text }, { signal });
      return (data.resultList || []).map((w) => w.relword).filter(Boolean).slice(0, 10);
    }
    const data = await get("search/hot/list", undefined, { signal });
    return (data.resultList || []).map((w) => w.key).filter(Boolean).slice(0, 10);
  } catch (error) {
    return [];
  }
}

// --- home and pages --------------------------------------------------------

async function module(id, until, signal) {
  const data = await get("service/home/module", { moduleId: id }, { deadline: until, signal });
  return data || {};
}

async function dailySongs(until, signal) {
  const data = await module(3, until, signal);
  if (data.musicList && data.musicList.length) return data.musicList.map(toTrack);
  const bang = await get("service/bang/16/musics", { pn: 1, rn: 20 }, { deadline: until, signal });
  return (bang.musics || []).map(toTrack);
}

async function charts(until, signal) {
  const groups = await get("service/home/bangNew", undefined, { deadline: until, signal });
  const out = [];
  for (const group of groups || []) {
    for (const bang of group.bangList || []) {
      // The H5 charts Bodian lists have no id, and open nothing.
      if (!bang || !bang.id) continue;
      out.push(toChart(bang));
    }
  }
  return out;
}

async function featuredPlaylists(limit = 30, until, signal) {
  const data = await module(2, until, signal);
  const list = (data.songList || []).map(toPlaylist);
  return limit > 0 ? list.slice(0, limit) : list;
}

// --- radio -----------------------------------------------------------------

// The scenes the radio hub offers. Its own list is the truth; these are the
// ones it always had, for when it answers with nothing (signed out, or away).
function sceneFallback() {
  return [
    { id: 110, name: t("Driving") },
    { id: 111, name: t("Workout") },
    { id: 112, name: t("Study") },
    { id: 114, name: t("Sleep") },
  ];
}

// sceneCover is a picture for a scene the hub gives none for: the cover of
// the first song it lists. It asks as a device Bodian has not seen, so the
// station's own device keeps its songs.
async function sceneCover(scene, until, signal) {
  try {
    const data = await get(`service/category/${scene}/musics`, { pn: 1, rn: 1 }, {
      deadline: until, signal, sessionInQuery: false, device: randomDevid(),
    });
    const wire = (data.musicList || [])[0];
    return wire ? toTrack(wire).album.imageUrl : "";
  } catch (error) {
    return "";
  }
}

async function scenes(until, signal) {
  const out = [];
  const seen = new Set();
  try {
    const data = await get("service/radio/scene_radio", undefined, { deadline: until, signal });
    for (const scene of data.result || []) {
      if (!scene || !scene.id || seen.has(String(scene.id))) continue;
      seen.add(String(scene.id));
      out.push(scene);
    }
  } catch (error) {
    // Signed out, or the hub is away: the category tree may still name them.
  }
  // The hub offers four of the scene category's seven; the rest are scenes
  // of the same kind (夜店, 深夜, 店铺), so they make stations too.
  try {
    const tree = await categoryTreeOf(until, signal);
    const groups = tree.categories || [];
    const group = groups.find((g) => (g.subCategories || []).some((sub) => seen.has(String(sub.id))))
      || groups.find((g) => g.name === "场景");
    for (const sub of (group && group.subCategories) || []) {
      if (!sub || !sub.id || seen.has(String(sub.id))) continue;
      seen.add(String(sub.id));
      out.push({ id: Number(sub.id), name: sub.name });
    }
  } catch (error) {
    // Without the tree, the hub's own scenes stand.
  }
  const bare = out.filter((scene) => !scene.pic);
  if (bare.length) {
    await Promise.all(bare.map(async (scene) => {
      scene.pic = await sceneCover(scene.id, until, signal);
    }));
  }
  if (out.length) return out;
  return sceneFallback();
}

// A station is endless here, so each one remembers how far it has read,
// what it has already played, and the songs it listed to go on with once
// Bodian has no more.
const stationAt = new Map();
const stationPlayed = new Map();
const stationSongs = new Map();
const stationReplay = new Map();
// The last song a station played, to go on with its kind, and how far the
// recommendation stream has been read for it.
const stationSeed = new Map();
const stationGuessAt = new Map();

// rememberStation keeps a station's songs in the order it listed them.
function rememberStation(key, tracks) {
  const all = stationSongs.get(key) || [];
  const known = new Set(all.map((song) => song.id));
  for (const track of tracks) {
    if (known.has(track.id)) continue;
    known.add(track.id);
    all.push(track);
  }
  stationSongs.set(key, all);
}

// replayStation answers the next songs of a station Bodian has run out of:
// its own list again, from where the last replay stopped.
function replayStation(key) {
  const all = stationSongs.get(key) || [];
  if (!all.length) return [];
  let at = stationReplay.get(key) || 0;
  const count = Math.min(PAGE, all.length);
  const out = [];
  for (let i = 0; i < count; i += 1) out.push(all[(at + i) % all.length]);
  stationReplay.set(key, (at + count) % all.length);
  return out;
}

export async function stations(args = {}) {
  const signal = args.signal;
  const until = deadline();
  const out = [
    {
      id: "guess",
      name: t("Guess You Like"),
      description: t("Bodian Music picks, one after another"),
    },
  ];
  for (const scene of await scenes(until, signal)) {
    out.push({
      id: `scene-${scene.id}`,
      name: scene.name || "",
      description: t("Scene radio · {name}", { name: scene.name || "" }),
      imageUrl: safeURL(scene.pic),
    });
  }
  return out;
}

// A scene's songs, read like every other list. A device that has already
// heard a scene gets no more of it (and its account picks can be empty),
// so when that answers nothing a device made for this run asks again, with
// the session in the headers only: a query uid asks for those empty picks.
async function sceneTracks(scene, pn, until, signal, size = PAGE) {
  const path = `service/category/${scene}/musics`;
  const data = await get(path, { pn, rn: size }, { deadline: until, signal });
  const list = data.musicList || [];
  if (list.length || !session()) return list;
  const fresh = await get(path, { pn, rn: size }, { deadline: until, signal, sessionInQuery: false, freshDevice: true });
  return fresh.musicList || [];
}

export async function stationNext({ id, signal }) {
  const key = String(id || "");
  const scene = /^scene-(\d+)$/.exec(key);
  if (key !== "guess" && !scene) throw fail("unavailable", t("Invalid Bodian Music station"));

  const until = deadline();
  const seen = stationPlayed.get(key) || new Set();
  const page = stationAt.get(key) || 0;
  // A page may hold songs the station already played; the listener asked for
  // more, so read on until there is something new.
  for (let tries = 1; tries <= 3; tries += 1) {
    if (expired(until)) throw timedOut();
    const next = page + tries;
    const list = key === "guess"
      ? ((await get("service/music/recommendList", { pn: next, rn: 30, select_card: 1 }, { deadline: until, signal })).musicList || [])
      : await sceneTracks(scene[1], next, until, signal);
    const tracks = list.map(toTrack).filter((track) => track.id && !seen.has(track.id));
    if (tracks.length) {
      stationAt.set(key, next);
      for (const track of tracks) seen.add(track.id);
      stationPlayed.set(key, seen);
      rememberStation(key, tracks);
      stationSeed.set(key, tracks[tracks.length - 1].id);
      return tracks;
    }
  }
  // Bodian listed all it will for this device: a scene gives its songs and
  // then nothing, and a device it has not seen gets the same ones. Go on
  // with songs like the last one, then with the recommendation stream: the
  // app drops a batch whose songs are already in its queue, so a station
  // that handed its own list back would stop there.
  const more = [];
  const seed = stationSeed.get(key);
  if (seed) {
    try {
      for (const track of await calendarRelated(seed, until, signal)) {
        if (!track.id || seen.has(track.id)) continue;
        seen.add(track.id);
        more.push(track);
        if (more.length >= PAGE) break;
      }
    } catch (error) {
      // The similar list is an addition; the station can go on without it.
    }
  }
  if (!more.length) {
    const pn = (stationGuessAt.get(key) || 0) + 1;
    stationGuessAt.set(key, pn);
    try {
      const data = await get("service/music/recommendList", { pn, rn: 30, select_card: 1 }, { deadline: until, signal });
      for (const track of (data.musicList || []).map(toTrack)) {
        if (!track.id || seen.has(track.id)) continue;
        seen.add(track.id);
        more.push(track);
      }
    } catch (error) {
      // Keep the station's own list if the stream can't answer.
    }
  }
  stationAt.set(key, 0);
  stationPlayed.set(key, seen);
  if (more.length) {
    rememberStation(key, more);
    stationSeed.set(key, more[more.length - 1].id);
    return more;
  }
  return replayStation(key);
}

// guessTracks is 猜你想听: a recommendation stream that answers a few songs at
// a time, so a handful of pages make a section.
async function guessTracks(count = 20, until, signal) {
  const batches = await Promise.all([1, 2, 3].map((pn) =>
    get("service/music/recommendList", { pn, rn: 30, select_card: 1 }, { deadline: until, signal })
      .then((data) => data.musicList || [])
      .catch(() => [])));
  const out = [];
  const seen = new Set();
  for (const wire of batches.flat()) {
    const track = toTrack(wire);
    if (!track.id || seen.has(track.id)) continue;
    seen.add(track.id);
    out.push(track);
    if (out.length >= count) break;
  }
  return out;
}

// settle answers what a section fetched, or what it shows without it.
function settle(promise, fallback) {
  return promise.then((value) => ({ value }), (error) => ({ error, fallback }));
}

async function homeSections(until, signal) {
  const sections = [];
  const parts = await Promise.all([
    settle(dailySongs(until, signal), []),
    settle(guessTracks(10, until, signal), []),
    settle(module(4, until, signal), null),
    settle(module(11, until, signal), null),
    settle(themedSections(until, signal), []),
    session() ? settle(module(10, until, signal), null) : { value: null },
    settle(featuredPlaylists(24, until, signal), []),
    settle(charts(until, signal), []),
  ]);
  // A section that failed leaves the rest standing, but a session that ran
  // out is the listener's to answer, not the page's to swallow.
  const failed = parts.filter((part) => part.error);
  const signedOut = failed.find((part) => part.error && part.error.code === "signIn");
  if (signedOut) throw signedOut.error;
  const [daily, guess, lab, video, themes, similar, featured, chartList] =
    parts.map((part) => (part.error ? part.fallback : part.value));

  if (daily.length) {
    sections.push({
      title: t("Daily Picks"),
      pageTitle: t("Daily Picks"),
      subtitle: t("Picked for you every day by Bodian Music"),
      tracks: daily,
      morePage: "daily",
    });
  }
  if (guess.length) {
    sections.push({
      title: t("Guess You Like"),
      subtitle: t("Bodian Music picks, one after another"),
      tracks: guess,
    });
  }
  const labMusic = lab && lab.lab && lab.lab.music;
  if (labMusic && labMusic.id) {
    // The lab's own name, not the calendar story: its song is the lab's pick,
    // while the story has its own page and song.
    sections.push({ title: t("Bodian Lab"), tracks: [toTrack(labMusic)] });
  }
  if (video && Array.isArray(video.video) && video.video.length) {
    sections.push({ title: t("Something Different"), tracks: video.video.map(toTrack) });
  }
  sections.push(...themes);
  const similarTracks = similar && Array.isArray(similar.musicList) ? similar.musicList.map(toTrack) : [];
  if (similarTracks.length) {
    sections.push({
      title: similar.moduleName || t("More Like What You Liked"),
      tracks: similarTracks,
    });
  }
  if (featured.length) {
    sections.push({ title: t("Recommended Playlists"), playlists: featured, morePage: "square" });
  }
  if (chartList.length) {
    sections.push({ title: t("Charts"), playlists: chartList.slice(0, 8), morePage: "charts" });
  }
  // Every section failed: let the app show its error and offer a retry,
  // rather than an empty Home that looks like an account with nothing in it.
  if (!sections.length && failed.length) throw failed[0].error;
  return sections;
}

async function themedSections(until, signal) {
  const out = [];
  const seen = new Set();
  for (const id of [12, 1]) {
    let data;
    try {
      data = await module(id, until, signal);
    } catch (error) {
      continue;
    }
    for (const group of data.songList || []) {
      if (out.length === 3) return out;
      if (!group.title || !Array.isArray(group.songs) || !group.songs.length || seen.has(group.title)) continue;
      seen.add(group.title);
      out.push({ title: group.title, tracks: group.songs.map(toTrack) });
    }
  }
  return out;
}

export async function home(args = {}) {
  const until = deadline();
  return {
    title: t("Discover"),
    subtitle: session() ? t("Bodian Music") : t("Bodian Music · sign in to see your playlists"),
    sections: await homeSections(until, args.signal),
  };
}

const SQUARE_PAGE = 60;
const TOPIC_PAGE = 60;
const CALENDAR_PAGE = 30;

// Bodian's category tree: six groups, each with the leaf ids its playlists
// are filed under. Only the leaves filter; a group's own id answers nothing.
let categoryTree = null;

async function categoryTreeOf(until, signal) {
  if (!categoryTree) categoryTree = await get("service/category/list", undefined, { deadline: until, signal });
  return categoryTree;
}

async function categoryPage(id, page, until, signal, size = SQUARE_PAGE) {
  const pn = Math.max(1, Number(page) || 1);
  const data = await get(`service/category/${digits(id)}/playlist`, { pn, rn: size }, { deadline: until, signal });
  return { playlists: (data.playLists || []).map(toPlaylist), total: Number(data.total) || 0, pn };
}

async function categoryName(id, until, signal) {
  try {
    const tree = await categoryTreeOf(until, signal);
    for (const group of tree.categories || []) {
      for (const sub of group.subCategories || []) {
        if (String(sub.id) === String(id)) return sub.name || "";
      }
    }
  } catch (error) {
    // A category page can still open without its name.
  }
  return "";
}

// 话题: each topic has its own playlist, so a topic card opens like one.
const topicID = (raw) => `tp-${raw}`;

function toTopic(wire = {}) {
  return {
    id: topicID(wire.id),
    name: wire.name || "",
    imageUrl: safeURL(wire.pic),
    description: wire.description || "",
    trackCount: Number(wire.musicCnt) || 0,
  };
}

async function topicPage(page, until, signal) {
  const pn = Math.max(1, Number(page) || 1);
  const data = await get("service/music_topics/list", { pn, rn: TOPIC_PAGE }, { deadline: until, signal });
  return { playlists: (data.lists || []).map(toTopic), total: Number(data.total) || 0, pn };
}

// 音乐日历: a song of the day with the story Bodian tells about it. The card
// shows the story; its source id is the song's.
const CALENDAR_STORIES = "calendarStories";
// The host keeps a page of cards after the plugin has stopped holding it, so
// the stories read are kept for the next run too. The calendar grows a day at
// a time; this holds years of it, and storage grows by a few bytes a day.
const CALENDAR_STORY_LIMIT = 2000;
let calendarStories = null;
let storiesDirty = false;

function calendarStoriesOf() {
  if (!calendarStories) {
    const saved = host.storage.get(CALENDAR_STORIES);
    calendarStories = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  }
  return calendarStories;
}

function rememberStory(id, story) {
  const all = calendarStoriesOf();
  const old = all[id];
  if (old && old.name === story.name && old.imageUrl === story.imageUrl && old.description === story.description) return;
  all[id] = story;
  storiesDirty = true;
}

function saveStories() {
  if (!storiesDirty) return;
  const all = calendarStoriesOf();
  const keys = Object.keys(all);
  // Oldest first, as they were read.
  for (const key of keys.slice(0, Math.max(0, keys.length - CALENDAR_STORY_LIMIT))) delete all[key];
  host.storage.set(CALENDAR_STORIES, all);
  storiesDirty = false;
}

function toCalendarEntry(wire = {}) {
  const entry = String(wire.id || "");
  const song = String(wire.source || "");
  // Bodian files the calendar's song under sourceType 2; another kind of
  // entry would need an endpoint this page does not have.
  if (!entry || !song || Number(wire.sourceType) !== 2) return null;
  const story = {
    name: wire.title || "",
    imageUrl: safeURL(wire.pic),
    description: [wire.tag, wire.showDate].filter(Boolean).join(" · "),
  };
  const id = calendarID(entry, song);
  rememberStory(id, story);
  // song is for the page to ask about; it is not part of the card it hands
  // the app.
  return { id, ...story, song };
}

// A song's info rarely changes; the calendar, the recent list and the stats
// page ask for it by id, and opening one of those cards shouldn't ask again.
const songCache = new Map();

function rememberSong(raw, track) {
  songCache.set(String(raw), track);
  if (songCache.size > 600) songCache.delete(songCache.keys().next().value);
}

async function songByID(raw, until, signal) {
  const key = String(raw);
  const cached = songCache.get(key);
  if (cached) return cached;
  // A song Bodian has taken down answers no info, or says so outright.
  const info = await get("service/music/info", { musicId: raw }, { deadline: until, signal });
  if (!info || !info.id) throw fail("unavailable", t("Bodian Music can’t play this song"));
  const track = toTrack(info);
  rememberSong(key, track);
  return track;
}

// What a calendar card says under its story: the song and who sings it.
function calendarLine(track) {
  const artist = (track.artists || []).map((a) => a.name).filter(Boolean).join(", ");
  return artist ? `${track.name} · ${artist}` : track.name || "";
}

// What listeners of the story's song hear next. The story page is a small
// playlist around it rather than a page that holds a single song.
async function calendarRelated(song, until, signal) {
  const seen = new Set([String(song)]);
  const out = [];
  // Every answer is a taste of what goes with the song; the lists overlap,
  // so a few pages of them make a fuller set than one.
  const wants = [];
  for (const type of [0, 1, 2]) for (const pn of [1, 2]) wants.push({ type, pn });
  const lists = await Promise.all(wants.map(({ type, pn }) =>
    get("rec/music/similar/list", { musicId: song, pn, rn: 20, type }, { deadline: until, signal })
      .catch(() => ({ musicList: [] }))));
  for (const data of lists) {
    for (const wire of data.musicList || []) {
      const track = toTrack(wire);
      if (!track.id || seen.has(track.id)) continue;
      seen.add(track.id);
      out.push(track);
    }
    if (out.length >= 18) break;
  }
  return out.slice(0, 18);
}

async function calendarPage(page, signal) {
  const pn = Math.max(1, Number(page) || 1);
  const until = deadline();
  const data = await get("service/musicCalendar/list/history", { pn, rn: CALENDAR_PAGE }, { deadline: until, signal });
  const list = Array.isArray(data.list) ? data.list : [];
  // A day without a song has nothing to open.
  const entries = list.map(toCalendarEntry).filter(Boolean);
  saveStories();
  // The story alone says little, so the card also names the song it is about.
  const playlists = await Promise.all(entries.map(async ({ song, ...card }) => {
    try {
      return { ...card, owner: calendarLine(await songByID(song, until, signal)) };
    } catch (error) {
      // The card still opens, to say the song can't be played.
      return card;
    }
  }));
  return { playlists, pn, more: list.length >= CALENDAR_PAGE };
}

// --- recent ---------------------------------------------------------------

// The host tells the plugin what plays, and the plugin keeps the list itself:
// Bodian has no recent-songs endpoint, and the app keeps this on the device.
function recentIDs() {
  const saved = host.storage.get(RECENT_KEY);
  if (!Array.isArray(saved)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of saved) {
    const id = String(entry && typeof entry === "object" ? entry.id : entry || "");
    if (!/^\d+$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function played({ id } = {}) {
  const raw = String(id || "").trim();
  if (!/^\d+$/.test(raw) || Number(raw) <= 0) return;
  const list = recentIDs().filter((each) => each !== raw);
  list.unshift(raw);
  host.storage.set(RECENT_KEY, list.slice(0, RECENT_LIMIT));
}

async function recentTracks(limit, until, signal) {
  const ids = recentIDs().slice(0, Math.max(0, Number(limit) || 0));
  const tracks = await Promise.all(ids.map((id) => songByID(id, until, signal).catch(() => null)));
  return tracks.filter(Boolean);
}

// --- listening stats -------------------------------------------------------

function listenedLine(count, seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  let hours = Math.floor(total / 3600);
  let minutes = Math.round((total % 3600) / 60);
  if (minutes === 60) {
    hours += 1;
    minutes = 0;
  }
  return hours
    ? t("Listened to {count} songs · {hours} h {minutes} min", { count, hours, minutes })
    : t("Listened to {count} songs · {minutes} min", { count, minutes });
}

async function statsPage(signal) {
  const s = await requireSession();
  const until = deadline();
  const [data, ranking, report, recent] = await Promise.all([
    get("ucenter/playdata/user_data", { userId: s.uid }, { deadline: until, signal }),
    get("ucenter/playdata/play_ranking", { userId: s.uid }, { deadline: until, signal }),
    get("play/month/report/summary", undefined, { deadline: until, signal }).catch(() => null),
    recentTracks(20, until, signal),
  ]);
  const lines = [listenedLine(Number(data.playcnt) || 0, Number(data.playTime) || 0)];
  const month = report && report.monthReport;
  if (month && (month.monthDesc || month.listenTotal)) {
    lines.push([
      month.monthDesc || "",
      month.listenTotal ? t("{count} songs", { count: month.listenTotal }) : "",
      month.listenChain || "",
    ].filter(Boolean).join(" · "));
  }
  const week = report && report.weekReport;
  if (week && week.name) {
    lines.push(t("This week: {song} · {artist}", { song: week.name, artist: week.artist || "" }));
  }
  const sections = [];
  const top = (ranking.musicList || []).map(toTrack);
  if (top.length) sections.push({ title: t("Most Played"), tracks: top });
  if (week && week.id) {
    const track = await songByID(String(week.id), until, signal).catch(() => null);
    if (track) sections.push({ title: t("This Week"), tracks: [track] });
  }
  if (recent.length) {
    sections.push({ title: t("Recently Played"), tracks: recent, morePage: "recent" });
  }
  if (!sections.length) sections.push({ tracks: [], empty: t("No stats yet") });
  return { title: t("Listening Stats"), description: lines.join("\n"), sections };
}

// --- home and browse -------------------------------------------------------

async function squarePage(page, until, signal) {
  const pn = Math.max(1, Number(page) || 1);
  const data = await get("service/category/playlist", { pn, rn: SQUARE_PAGE }, { deadline: until, signal });
  return { playlists: (data.playLists || []).map(toPlaylist), total: Number(data.total) || 0, pn };
}

export async function browse({ page, signal }) {
  const until = deadline();
  if (page === "daily") {
    return { title: t("Daily Picks"), subtitle: t("Picked for you every day by Bodian Music"), sections: [{ tracks: await dailySongs(until, signal) }] };
  }
  if (page === "charts") {
    return { title: t("Charts"), sections: [{ playlists: await charts(until, signal) }] };
  }
  if (page === "square" || /^square-\d+$/.test(String(page))) {
    const wanted = page === "square" ? 1 : Number(String(page).slice("square-".length));
    const { playlists, total, pn } = await squarePage(wanted, until, signal);
    // The page already says its title; a section titled the same reads twice.
    // The way into the categories sits above the grid, where it's seen without
    // scrolling through it.
    const sections = [
      { links: [{ title: t("Browse by category"), subtitle: t("Pick a category to browse its playlists"), page: "cat" }] },
      { playlists },
    ];
    const shown = (pn - 1) * SQUARE_PAGE + playlists.length;
    const links = [];
    if (shown < total) links.push({ title: t("Next Page"), subtitle: t("Shown {shown} of {total}", { shown, total }), page: `square-${pn + 1}` });
    if (pn > 1) links.push({ title: t("Previous Page"), page: `square-${pn - 1}` });
    if (links.length) sections.push({ title: t("More"), links });
    return { title: t("Playlist Square"), subtitle: t("Playlists Bodian Music listeners shared"), sections };
  }
  if (page === "cat") {
    const tree = await categoryTreeOf(until, signal);
    const sections = (tree.categories || [])
      .filter((group) => Array.isArray(group.subCategories) && group.subCategories.length)
      .map((group) => ({
        title: group.name || "",
        links: group.subCategories.map((sub) => ({ title: sub.name || "", page: `cat-${sub.id}` })),
      }));
    return { title: t("Categories"), subtitle: t("Pick a category to browse its playlists"), sections };
  }
  const cat = /^cat-(\d+)(?:-(\d+))?$/.exec(String(page));
  if (cat) {
    const id = cat[1];
    const wanted = cat[2] ? Number(cat[2]) : 1;
    const [{ playlists, total, pn }, name] = await Promise.all([
      categoryPage(id, wanted, until, signal),
      categoryName(id, until, signal),
    ]);
    const title = name || t("Categories");
    // Bodian's tree lists a few categories it has no playlists for; say so
    // rather than showing a page with nothing on it.
    const sections = [{ playlists, empty: t("No playlists in this category yet") }];
    const shown = (pn - 1) * SQUARE_PAGE + playlists.length;
    const links = [];
    if (shown < total) links.push({ title: t("Next Page"), subtitle: t("Shown {shown} of {total}", { shown, total }), page: `cat-${id}-${pn + 1}` });
    if (pn > 1) links.push({ title: t("Previous Page"), page: `cat-${id}-${pn - 1}` });
    if (links.length) sections.push({ title: t("More"), links });
    return { title, sections };
  }
  if (page === "topics" || /^topics-\d+$/.test(String(page))) {
    const wanted = page === "topics" ? 1 : Number(String(page).slice("topics-".length));
    const { playlists, total, pn } = await topicPage(wanted, until, signal);
    const sections = [{ playlists }];
    const shown = (pn - 1) * TOPIC_PAGE + playlists.length;
    const links = [];
    if (shown < total) links.push({ title: t("Next Page"), subtitle: t("Shown {shown} of {total}", { shown, total }), page: `topics-${pn + 1}` });
    if (pn > 1) links.push({ title: t("Previous Page"), page: `topics-${pn - 1}` });
    if (links.length) sections.push({ title: t("More"), links });
    return { title: t("Topics"), subtitle: t("Bodian Music listeners’ topics"), sections };
  }
  if (page === "calendar" || /^calendar-\d+$/.test(String(page))) {
    const wanted = page === "calendar" ? 1 : Number(String(page).slice("calendar-".length));
    const { playlists, pn, more } = await calendarPage(wanted, signal);
    const sections = [{ playlists, empty: pn > 1 ? "" : t("No calendar entries yet") }];
    const links = [];
    // The calendar answers no total, so a full page is what says there may be
    // another one behind it.
    if (more) links.push({ title: t("Next Page"), page: `calendar-${pn + 1}` });
    if (pn > 1) links.push({ title: t("Previous Page"), page: `calendar-${pn - 1}` });
    if (links.length) sections.push({ title: t("More"), links });
    return { title: t("Music Calendar"), subtitle: t("A song and a story for every day"), sections };
  }
  if (page === "recent") {
    const tracks = await recentTracks(RECENT_LIMIT, until, signal);
    return { title: t("Recently Played"), sections: [{ tracks, empty: t("Nothing played yet") }] };
  }
  if (page === "stats") return statsPage(signal);
  if (page === "me") {
    const s = await requireSession();
    const [[mine, saved], profile] = await Promise.all([
      myPlaylists(s.uid, until, signal),
      profileOf(s.uid, until, signal).catch(() => null),
    ]);
    return {
      title: profile ? profile.name : t("My Bodian Music"),
      imageUrl: profile ? profile.imageUrl : "",
      sections: [
        { title: t("My Playlists"), playlists: mine, empty: t("No playlists yet") },
        { title: t("Saved Playlists"), playlists: saved, empty: t("No saved playlists yet") },
      ],
    };
  }
  throw fail("unsupported", t("There’s no such page"));
}

// --- library ---------------------------------------------------------------

// The ids of the listener's own playlists, and of those they saved, as the
// library lists them: the id a playlist is found by need not be the same.
const ownPlaylistIDs = new Set();
const savedPlaylistIDs = new Set();

async function myPlaylists(uid, until, signal) {
  const data = await get("service/playlist/userCreate", { userId: uid }, { deadline: until, signal });
  // userCreate leaves out sourceType, so toPlaylist alone would make these
  // pl-0-: a playlist the listener made is one Bodian files under source 5.
  const mine = (data.playLists || [])
    .map((wire) => ({ ...toPlaylist(wire), id: plID(SOURCE_OWN, wire.id), mine: true }));
  for (const p of mine) ownPlaylistIDs.add(p.id);
  const saved = [];
  const fresh = new Set();
  let complete = true;
  try {
    for (let pn = 1; pn <= 10; pn++) {
      if (expired(until)) {
        complete = false;
        break;
      }
      const collected = await get("service/collect/4/list", { userId: uid, pn, rn: 100 }, { deadline: until, signal });
      const list = collected.playLists || [];
      for (const p of list) {
        if (Number(p.sourceType) === SOURCE_OTHERS) {
          saved.push({ ...toPlaylist(p), saved: true });
          fresh.add(plID(SOURCE_OTHERS, String(p.id)));
        }
      }
      if (list.length < 100) break;
    }
  } catch (error) {
    // Saved lists are the listener's own; a failure here leaves them out.
    complete = false;
  }
  // A walk that was cut short adds what it saw but doesn't forget the rest.
  if (complete) savedPlaylistIDs.clear();
  for (const id of fresh) savedPlaylistIDs.add(id);
  return [mine, saved];
}

export async function playlists(args = {}) {
  const s = session();
  if (!s) return [];
  const [mine, saved] = await myPlaylists(s.uid, deadline(), args.signal);
  return [...mine, ...saved];
}

// order says which of Bodian's lists to try after the one the id names. A
// topic's playlist is one a listener made (5), while source 4 can hold a
// different playlist that happens to have the same id.
async function playlistSource(raw, source, until, order, signal) {
  const path = `service/playlist/info/${raw}`;
  const tried = [];
  // The listener's own lists come before the rest: an id that names none of
  // them (pl-0-, as a library read before userCreate's source was known left
  // it) is one of theirs, and source 13 answers such an id with the right name
  // and no songs, which ends the search with an empty page.
  for (const st of [source, ...(order || [SOURCE_OWN, SOURCE_OTHERS, SOURCE_LIKED])]) {
    if (!st || tried.includes(st)) continue;
    tried.push(st);
    if (expired(until)) throw timedOut();
    let info;
    try {
      info = await get(path, { source: st }, { deadline: until, signal });
    } catch (error) {
      // Only "not in this list" carries on to the next one; a network
      // failure or a timeout is the listener's answer, not a wrong source.
      if (error && error.code === "api") continue;
      throw error;
    }
    if (info && info.id && info.name) return { info, source: st };
  }
  throw fail("unavailable", t("This playlist is gone, or your account can’t see it"));
}

// A playlist is the listener's own when the library lists it, or when Bodian
// says they made it. The list it was found in is not enough: every search
// result is source 5 too.
function mineNow(info, raw) {
  if (ownPlaylistIDs.has(plID(SOURCE_OWN, raw))) return true;
  const s = session();
  if (!s) return false;
  const creator = Number(info && info.creatorId) || 0;
  return creator !== 0 && creator === Number(s.uid);
}

async function playlistTracks(raw, source, until, signal, size = PLAYLIST_LIMIT) {
  const out = [];
  for (let pn = 1; pn <= 20; pn++) {
    if (expired(until)) break;
    let data;
    try {
      data = await get(`service/playlist/${raw}/musicList`, { pn, rn: size, source }, { deadline: until, signal });
    } catch (error) {
      if (pn === 1) throw error;
      break;
    }
    const list = data.list || [];
    if (!list.length) break;
    out.push(...list.map(toTrack));
    if ((Number(data.total) > 0 && out.length >= Number(data.total)) || out.length >= PLAYLIST_LIMIT) break;
  }
  return out.slice(0, PLAYLIST_LIMIT);
}

export async function playlist({ id, signal }) {
  const until = deadline();
  // Cloudy's main platform shows the listener's liked songs as a fixed
  // playlist of this id.
  if (String(id) === LIKED_ID) {
    const s = await requireSession();
    const pid = await likedPlaylistID(s.uid, until, signal);
    const tracks = pid ? await playlistTracks(pid, SOURCE_OWN, until, signal, 100) : [];
    const head = pid ? await likedInfo(s.uid, until, signal).catch(() => null) : null;
    return {
      id: LIKED_ID,
      name: (head && head.name) || t("Liked Songs"),
      imageUrl: (head && safeURL(head.pic)) || (tracks[0] && tracks[0].album.imageUrl) || "",
      description: "",
      trackCount: tracks.length,
      tracks,
      fixed: true,
      mine: true,
    };
  }
  if (/^cal-\d+-\d+$/.test(String(id))) {
    const [, entry, song] = /^cal-(\d+)-(\d+)$/.exec(String(id));
    const track = await songByID(song, until, signal);
    const related = await calendarRelated(song, until, signal);
    const story = calendarStoriesOf()[calendarID(entry, song)];
    return {
      id: calendarID(entry, song),
      // The story is what the card promised; the song's name is what is left
      // when the card was not the way in.
      name: (story && story.name) || track.name || t("Music Calendar"),
      imageUrl: (story && story.imageUrl) || track.album.imageUrl || "",
      description: story ? story.description : "",
      trackCount: 1 + related.length,
      tracks: [track, ...related],
      // A calendar entry is a page, not a playlist the listener can collect.
      mine: true,
    };
  }
  if (/^tp-\d+$/.test(String(id))) {
    const raw = parsePrefixed(id, "tp");
    const topic = await get("service/music_topics/details", { topicId: raw }, { deadline: until, signal });
    if (!topic || !topic.id) throw fail("unavailable", t("This topic is gone"));
    let pl = null;
    if (topic.playlistId) {
      try {
        // A topic's playlist is one a listener made (5), not one of the
        // square's (4), which may hold another playlist with the same id.
        const { info, source } = await playlistSource(
          String(topic.playlistId), 0, until, [SOURCE_OWN, SOURCE_LIKED, SOURCE_OTHERS], signal);
        const tracks = await playlistTracks(String(topic.playlistId), source, until, signal);
        pl = { ...toPlaylist(info), tracks };
      } catch (error) {
        // The topic's playlist is gone or unreadable; the clips it lists
        // still name songs.
        pl = null;
      }
    }
    if (!pl) {
      const data = await get("service/music_topics/music_list", { topicId: raw, pn: 1, rn: 30 }, { deadline: until, signal });
      const ids = [...new Set((data.lists || []).map((clip) => clip.musicId).filter(Boolean))];
      const infos = await Promise.all(ids.slice(0, 30).map((musicId) =>
        get("service/music/info", { musicId }, { deadline: until, signal }).catch(() => null)));
      pl = {
        id: topicID(raw),
        name: topic.name || "",
        imageUrl: safeURL(topic.pic),
        description: topic.description || "",
        tracks: infos.filter(Boolean).map(toTrack),
      };
    }
    return {
      ...pl,
      id: topicID(raw),
      name: topic.name || pl.name || "",
      imageUrl: safeURL(topic.pic) || pl.imageUrl || "",
      description: topic.description || pl.description || "",
      trackCount: (pl.tracks || []).length,
      // The app offers Save on any playlist page whose Mine is unset; a
      // topic is not a playlist the listener can collect.
      mine: true,
    };
  }
  if (/^bang-\d+$/.test(String(id))) {
    const raw = parsePrefixed(id, "bang");
    const data = await get(`service/bang/${raw}/musics`, { pn: 1, rn: PLAYLIST_LIMIT }, { deadline: until, signal });
    return {
      id: bangID(raw),
      name: data.name || t("Charts"),
      imageUrl: safeURL(data.pic),
      description: data.pub ? t("Updated {date}", { date: data.pub }) : "",
      trackCount: Number(data.total) || (data.musics || []).length,
      tracks: (data.musics || []).map(toTrack),
      // A chart is not a playlist the listener can collect, either.
      mine: true,
    };
  }
  const { source, raw } = parsePlaylistID(id);
  const { info, source: st } = await playlistSource(raw, source, until, undefined, signal);
  const pl = toPlaylist(info);
  pl.mine = mineNow(info, raw);
  // A playlist of the listener's own keeps the id the library lists it under,
  // whichever of Bodian's lists it was found in.
  pl.id = plID(pl.mine ? SOURCE_OWN : st, raw);
  // The id a playlist was found by (5, say) needn't be the one the library
  // lists it under (4), so the raw id says whether it is saved.
  pl.saved = savedPlaylistIDs.has(plID(SOURCE_OTHERS, raw)) || (st === SOURCE_OTHERS && !!info.collect);
  pl.tracks = await playlistTracks(raw, st, until, signal);
  if (!pl.trackCount) pl.trackCount = pl.tracks.length;
  return pl;
}

export async function createPlaylist({ name, signal }) {
  const title = String(name || "").trim();
  if (!title) throw new Error(t("A playlist needs a name"));
  await requireSession();
  const data = await post("service/playlist", { name: title, private: false }, { signal });
  const raw = data && (data.id || data.playlistId);
  if (!raw) throw new Error(t("Bodian Music did not return the new playlist’s ID"));
  const id = plID(SOURCE_OWN, raw);
  ownPlaylistIDs.add(id);
  return { id, name: title, mine: true, trackCount: 0, tracks: [] };
}

export async function renamePlaylist({ id, name, signal }) {
  const title = String(name || "").trim();
  if (!title) throw new Error(t("A playlist needs a name"));
  await requireSession();
  const { raw } = parsePlaylistID(id);
  const info = await get(`service/playlist/info/${raw}`, { source: SOURCE_OWN }, { signal });
  await request("service/playlist", {
    method: "PUT",
    body: { id: Number(raw), name: title, description: info.description || "", pic: info.pic || "", categoryList: [] },
    signal,
  });
}

export async function deletePlaylist({ id, signal }) {
  await requireSession();
  const { raw } = parsePlaylistID(id);
  await request("service/playlist", { method: "DELETE", body: { playlistIds: [Number(raw)] }, signal });
  ownPlaylistIDs.delete(plID(SOURCE_OWN, raw));
}

async function editSongs(path, id, trackIds, signal) {
  await requireSession();
  const { raw } = parsePlaylistID(id);
  const songs = (trackIds || []).map(digits).map(Number);
  if (!songs.length) return;
  await post(path, { playListId: Number(raw), musicIdList: songs }, { signal });
}

export function addToPlaylist({ id, trackIds, signal }) {
  return editSongs("service/playlist/music", id, trackIds, signal);
}

export function removeFromPlaylist({ id, trackIds, signal }) {
  return editSongs("service/playlist/music/delete", id, trackIds, signal);
}

async function collect(source, rawId, on, signal) {
  const s = await requireSession();
  await post("service/collect", {
    source,
    sourceId: [Number(rawId)],
    op: on ? 1 : 2,
    uid: Number(s.uid),
    token: s.token,
  }, { signal });
}

export async function savePlaylist({ id, on, signal }) {
  const key = String(id || "");
  // A chart or a topic is a page, not a playlist to collect; say so rather
  // than failing on its id.
  if (/^(bang|tp)-/.test(key)) throw fail("unsupported", t("Bodian Music can’t save that"));
  const { raw } = parsePlaylistID(key);
  await collect(SOURCE_OTHERS, raw, on, signal);
  const saved = plID(SOURCE_OTHERS, raw);
  if (on) savedPlaylistIDs.add(saved);
  else savedPlaylistIDs.delete(saved);
}

export async function saveAlbum({ id, on, signal }) {
  await collect(SOURCE_ALBUM, parsePrefixed(id, "al"), on, signal);
}

export async function followArtist({ id, on, signal }) {
  await collect(SOURCE_ARTIST, parsePrefixed(id, "ar"), on, signal);
}

async function likedInfo(uid, until, signal) {
  const data = await get("service/playlist/fond", { userId: uid }, { deadline: until, signal });
  return data && typeof data === "object" ? data : {};
}

async function likedPlaylistID(uid, until, signal) {
  const data = await likedInfo(uid, until, signal);
  return String(data && data.id ? data.id : "");
}

let likedCache = null;
let likedLoading = null;
let likedGeneration = 0;

// A session that starts or ends forgets what the last one's library was.
function forgetLibrary() {
  ownPlaylistIDs.clear();
  savedPlaylistIDs.clear();
  likedCache = null;
  likedLoading = null;
  likedGeneration += 1;
}

async function loadLikedIDs(uid, signal) {
  const generation = likedGeneration;
  const until = deadline();
  const pid = await likedPlaylistID(uid, until, signal);
  if (!pid) return [];
  const ids = [];
  for (let pn = 1; pn <= 100; pn++) {
    if (expired(until)) throw timedOut();
    const data = await get(`service/playlist/${pid}/musicList`, { pn, rn: 100, source: SOURCE_OWN }, { deadline: until, signal });
    const list = data.list || [];
    for (const t of list) ids.push(String(t.id));
    if (list.length < 100) break;
  }
  // A like during the walk changed the set it was reading: leave the cache
  // empty so the next ask reads it again rather than the stale snapshot.
  if (generation === likedGeneration) likedCache = { uid, ids, at: Date.now() };
  return ids;
}

// likedIDs answers the whole liked set; callers asking at the same time wait
// on one walk of it rather than each starting their own.
async function likedIDs(uid, signal) {
  if (likedCache && likedCache.uid === uid && Date.now() - likedCache.at < 60000) return likedCache.ids;
  if (likedLoading && likedLoading.uid === uid) return likedLoading.promise;
  const promise = loadLikedIDs(uid, signal);
  likedLoading = { uid, promise };
  try {
    return await promise;
  } finally {
    if (likedLoading && likedLoading.promise === promise) likedLoading = null;
  }
}

export async function liked({ offset = 0, signal } = {}) {
  const s = await requireSession();
  const until = deadline();
  const pid = await likedPlaylistID(s.uid, until, signal);
  if (!pid) return { tracks: [], more: false };
  const page = await get(`service/playlist/${pid}/musicList`, {
    pn: Math.floor(offset / PAGE) + 1,
    rn: PAGE,
    source: SOURCE_OWN,
  }, { deadline: until, signal });
  const list = page.list || [];
  return { tracks: list.map(toTrack), more: list.length >= PAGE };
}

export async function isLiked({ ids, signal }) {
  const s = session();
  if (!s) return Object.fromEntries((ids || []).map((id) => [String(id), false]));
  const liked = new Set(await likedIDs(s.uid, signal));
  return Object.fromEntries((ids || []).map((id) => [String(id), liked.has(String(id))]));
}

export async function like({ id, on, signal }) {
  const s = await requireSession();
  const until = deadline();
  const raw = digits(id);
  const pid = await likedPlaylistID(s.uid, until, signal);
  if (!pid) throw new Error(t("This account has no Liked Songs playlist yet"));
  await post(on ? "service/playlist/music" : "service/playlist/music/delete", {
    playListId: Number(pid),
    musicIdList: [Number(raw)],
  }, { deadline: until, signal });
  // Keep the set the hearts read from in step, rather than dropping it and
  // walking the whole playlist again. A walk already in flight is left to
  // answer its callers but won't store its pre-like snapshot.
  likedGeneration += 1;
  if (likedCache && likedCache.uid === String(s.uid)) {
    const ids = new Set(likedCache.ids);
    if (on) ids.add(raw);
    else ids.delete(raw);
    likedCache = { uid: likedCache.uid, ids: [...ids], at: Date.now() };
  }
}

// --- albums and artists ----------------------------------------------------

export async function album({ id, signal }) {
  const raw = parsePrefixed(id, "al");
  const until = deadline();
  const data = await get(`service/album/${raw}`, undefined, { deadline: until, signal });
  const info = data.albumInfo || {};
  if (!info.id && !info.name) throw fail("unavailable", t("This album isn’t available"));
  const [songs, state] = await Promise.all([
    get(`service/album/music/${raw}`, { pn: 1, rn: 1000 }, { deadline: until, signal }),
    get("service/collect/multipleState", { source: SOURCE_ALBUM, sourceIds: raw }, { deadline: until, signal })
      .catch(() => ({ result: [] })),
  ]);
  const saved = (state.result || []).some((row) => String(row.id) === raw && !!row.collect);
  return {
    album: { ...toAlbum({ ...info, albumId: info.albumId || info.id }), saved },
    tracks: (songs.resultList || []).map(toTrack),
  };
}

export async function artist({ id, signal }) {
  const raw = parsePrefixed(id, "ar");
  const [data, songs, albums, state] = await Promise.all([
    get(`service/artist/${raw}`, undefined, { signal }),
    get(`service/artist/music/${raw}`, { pn: 1, rn: ARTIST_TRACK_LIMIT }, { signal }).catch(() => ({ resultList: [] })),
    get(`service/artist/album/${raw}`, { pn: 1, rn: ARTIST_ALBUM_LIMIT }, { signal }).catch(() => ({ resultList: [] })),
    get("service/collect/multipleState", { source: SOURCE_ARTIST, sourceIds: raw }, { signal }).catch(() => ({ result: [] })),
  ]);
  const info = data.artistInfo || {};
  if (!info.id && !info.name) throw fail("unavailable", t("This artist isn’t available"));
  const followed = (state.result || []).some((r) => String(r.id) === raw && !!r.collect);
  const artistWire = { ...toArtist(info), following: followed };
  if (info.desc) artistWire.brief = String(info.desc);
  if (info.aliasName) {
    const alias = String(info.aliasName).split(/[\/、,，]/).map((s) => s.trim()).filter(Boolean);
    if (alias.length > 1 || (alias.length === 1 && alias[0] !== info.name)) artistWire.alias = alias;
  }
  if (Number(info.musicCnt) > 0) artistWire.trackCount = Number(info.musicCnt);
  if (Number(info.albumCnt) > 0) artistWire.albumCount = Number(info.albumCnt);
  return {
    artist: artistWire,
    tracks: (songs.resultList || []).map(toTrack),
    albums: (albums.resultList || []).map(toAlbum),
  };
}

// --- comments and lyrics ---------------------------------------------------

const COMMENT_HEADERS = { plat: "android" };
const COMMENT_PAGE = 30;

export async function comments({ trackId, offset = 0, signal }) {
  const raw = digits(trackId);
  if (Number(raw) > 2147483647) return { comments: [], total: 0, more: false };
  const data = await get("comments/v3/hot", {
    moduleType: 2,
    moduleId: raw,
    pn: Math.floor(offset / COMMENT_PAGE) + 1,
    rn: COMMENT_PAGE,
  }, { headers: COMMENT_HEADERS, signal });
  return {
    comments: (data.comment_list || []).map(toComment),
    total: Number(data.comment_total) || 0,
    more: !!data.more,
  };
}

export async function likeComment({ trackId, commentId, on, signal }) {
  const s = await requireSession();
  const raw = digits(trackId);
  await post("comments/v3/like", {
    uid: Number(s.uid),
    moduleType: 2,
    moduleId: Number(raw),
    commentId: Number(commentId),
    op: on ? 1 : 2,
  }, { headers: COMMENT_HEADERS, signal });
}

export async function postComment({ trackId, text, signal }) {
  await requireSession();
  const raw = digits(trackId);
  const body = String(text || "").trim();
  if (!body) throw fail("unavailable", t("A comment needs some text"));
  const data = await post("comments/v3/publish", {
    moduleType: 2,
    moduleId: Number(raw),
    content: body,
  }, { headers: COMMENT_HEADERS, signal });
  const wire = (data && (data.comment_info || data.comment)) || {};
  const comment = toComment(wire);
  return {
    ...comment,
    id: comment.id || `local-${Date.now()}`,
    text: comment.text || body,
    time: comment.time || Date.now(),
  };
}

export async function lyrics({ id, signal }) {
  const raw = digits(id);
  const plain = `type=lyric&req=2&lrcx=0&rid=${raw}&songname=&artist=&corp=kuwo&fromchannel=bodian`;
  const url = `${LYRIC}?f=bodian&q=${encodeURIComponent(b64encode(plain))}`;
  const gate = abortGate(signal, 12000);
  try {
    const response = await fetch(url, { signal: gate.signal, headers: { "User-Agent": UA } });
    const body = await response.json();
    // The lyric service wraps what it says in data, unlike the API.
    const payload = (body && body.data) || body || {};
    if (!payload.content) return { lrc: "" };
    return { lrc: b64decode(payload.content) };
  } catch (error) {
    return { lrc: "" };
  } finally {
    gate.done();
  }
}

// --- audio -----------------------------------------------------------------

// Bodian's bit rates: 20000 is its hires tier, which gives a FLAC where the
// song has one and a 320 kbps MP3 where it doesn't; 2000 is the FLAC itself;
// 320, 192 and 128 come back as 128 kbps MP3s.
const BITRATES = {
  standard: [128],
  high: [20000, 320, 128],
  lossless: [2000, 20000, 128],
};

function parseSize(text) {
  const m = /^\s*([\d.]+)\s*([kmg]?)b/i.exec(String(text || ""));
  if (!m) return 0;
  const unit = { "": 1, k: 1024, m: 1024 * 1024, g: 1024 * 1024 * 1024 }[m[2].toLowerCase()] || 1;
  return Math.round(Number(m[1]) * unit);
}

async function audioFor(raw, br, until, signal) {
  const data = await get("play/music/v2/audioUrl", { devId: devid(), musicId: raw, br, freeSign: "" }, { deadline: until, signal });
  if (!data || !data.audioUrl) return null;
  const type = String(data.format || "").toLowerCase();
  if (type !== "mp3" && type !== "flac") return null;
  // The app would play a file:// URL as readily as a stream; only the web is
  // a place a song comes from.
  const url = safeURL(data.audioHttpsUrl) || safeURL(data.audioUrl);
  if (!url) return null;
  return {
    url,
    type,
    bitRate: Number(data.bitrate) || br,
    size: parseSize(data.size),
    level: type === "flac" ? "lossless" : Number(data.bitrate) >= 320 ? "high" : "standard",
  };
}

const LEVELS = { standard: 1, high: 2, lossless: 3 };

// hostOf names the machine a stream comes from, as Cloudy's avoid list does.
function hostOf(url) {
  const m = /^https?:\/\/([^/?#]+)/i.exec(String(url || ""));
  if (!m) return "";
  return m[1].replace(/^[^@]*@/, "").replace(/:\d+$/, "").toLowerCase();
}

async function streamFor(raw, quality, signal, avoid) {
  const asked = BITRATES[quality] ? quality : "high";
  const until = deadline();
  const skip = new Set();
  for (const host of avoid || []) {
    const clean = String(host || "").trim().toLowerCase();
    if (clean) skip.add(clean);
  }
  let best = null;
  for (const br of BITRATES[asked]) {
    if (expired(until)) break;
    let found;
    try {
      found = await audioFor(raw, br, until, signal);
    } catch (error) {
      if (error && error.code === "unavailable") continue;
      throw error;
    }
    if (!found) continue;
    // Cloudy hands back the hosts that sent a broken file, to be passed over.
    if (skip.has(hostOf(found.url))) continue;
    if (!best || LEVELS[found.level] > LEVELS[best.level] || (LEVELS[found.level] === LEVELS[best.level] && found.bitRate > best.bitRate)) {
      best = found;
    }
    if (LEVELS[found.level] >= LEVELS[asked]) break;
  }
  if (!best) throw fail("unavailable", t("Bodian Music can’t play this song"));
  return {
    url: best.url,
    type: best.type,
    size: best.size,
    bitRate: best.bitRate,
    quality: best.level,
    headers: { "User-Agent": UA },
  };
}

export async function stream({ id, quality = "high", avoid, signal }) {
  return streamFor(digits(id), quality, signal, avoid);
}

// --- Cloudy's extensions ---------------------------------------------------
// Cloudy's own pages — discover, radio, the library, comments and downloads —
// call the functions under `cloudy`. MyGo Music ignores this export.

// The playlist categories Cloudy's filter asks for, as Bodian names them.
const CATEGORY_ALIASES = {
  "R&B/Soul": "R&B",
  "R&B": "R&B",
  "轻音乐": "纯音乐",
  "电子": "电音",
};

// findCategory resolves a category name (or id) to Bodian's leaf category.
async function findCategory(wanted, until, signal) {
  const name = String(wanted || "").trim();
  if (!name) return null;
  if (/^\d+$/.test(name)) return { id: name, name: "" };
  const mapped = CATEGORY_ALIASES[name] || name;
  try {
    const tree = await categoryTreeOf(until, signal);
    for (const group of tree.categories || []) {
      for (const sub of (group && group.subCategories) || []) {
        if (sub && (sub.name === mapped || String(sub.id) === mapped)) return { id: String(sub.id), name: sub.name || mapped };
      }
    }
  } catch (error) {
    // A keyword search can still answer for the name.
  }
  return null;
}

// findsPlaylists are Bodian's curated playlist shelves (最热歌单, 流行歌单…).
async function findsPlaylists(until, signal) {
  const data = await get("service/finds/playlist", undefined, { deadline: until, signal });
  const out = [];
  const seen = new Set();
  for (const group of data.lists || []) {
    for (const wire of (group && group.playLists) || []) {
      const playlist = toPlaylist(wire);
      if (!playlist.id || seen.has(playlist.id)) continue;
      seen.add(playlist.id);
      out.push(playlist);
    }
  }
  return out;
}

// A style's songs: Bodian's category musics, the same lists the scenes use.
async function styleTracks(tagId, until, signal) {
  const list = await sceneTracks(String(tagId), 1, until, signal, 30);
  return list.map(toTrack).filter((track) => track.id);
}

const discover = {
  async daily(args = {}) {
    const until = deadline();
    return dailySongs(until, args.signal);
  },
  // Bodian has no "not interested" for the day's picks.
  async dislike() {
    return null;
  },
  async historyDates() {
    return { dates: [], note: t("Bodian Music doesn’t keep past daily picks") };
  },
  async historyDaily() {
    return [];
  },
  async featured({ limit, signal } = {}) {
    const until = deadline();
    const size = Number(limit) > 0 ? Number(limit) : 30;
    return featuredPlaylists(size, until, signal);
  },
  async recommended({ signal } = {}) {
    const until = deadline();
    return findsPlaylists(until, signal);
  },
  async charts({ signal } = {}) {
    const until = deadline();
    return charts(until, signal);
  },
  async category({ category, limit, signal } = {}) {
    const until = deadline();
    const size = Number(limit) > 0 ? Math.min(Number(limit), SQUARE_PAGE) : 30;
    const found = await findCategory(category, until, signal);
    if (found) {
      try {
        const page = await categoryPage(found.id, 1, until, signal, size);
        if (page.playlists.length) return page.playlists.slice(0, size);
      } catch (error) {
        if (signal && signal.aborted) throw error;
        // Fall through to a keyword search.
      }
    }
    const text = String(category || "").trim();
    if (!text) return [];
    const data = await get("search/playlist/list", { keyword: text, pn: 0, rn: size }, { deadline: until, signal });
    return (data.resultList || []).map(toPlaylist).slice(0, size);
  },
  async highQuality({ limit, signal } = {}) {
    const until = deadline();
    const size = Number(limit) > 0 ? Number(limit) : 30;
    const list = await findsPlaylists(until, signal);
    return list.slice(0, size);
  },
  async suggestions({ query, signal } = {}) {
    const text = String(query || "").trim();
    if (!text) return {};
    const until = deadline();
    const base = { keyword: text, pn: 0, rn: 4 };
    const [tracks, artists, albums, playlists] = await Promise.all([
      get("search/music/list", { ...base, correct: 1 }, { deadline: until, signal })
        .then((data) => data.resultList || []).catch((error) => { if (signal && signal.aborted) throw error; return []; }),
      get("search/artist/list", base, { deadline: until, signal })
        .then((data) => data.resultList || []).catch((error) => { if (signal && signal.aborted) throw error; return []; }),
      get("search/album/list", base, { deadline: until, signal })
        .then((data) => data.resultList || []).catch((error) => { if (signal && signal.aborted) throw error; return []; }),
      get("search/playlist/list", base, { deadline: until, signal })
        .then((data) => data.resultList || []).catch((error) => { if (signal && signal.aborted) throw error; return []; }),
    ]);
    const out = { order: ["tracks", "artists", "albums", "playlists"] };
    if (tracks.length) out.tracks = tracks.map(toTrack);
    if (artists.length) out.artists = artists.map(toArtist);
    if (albums.length) out.albums = albums.map(toAlbum);
    if (playlists.length) out.playlists = playlists.map(toPlaylist);
    return out;
  },
  async styles({ signal } = {}) {
    const until = deadline();
    const tree = await categoryTreeOf(until, signal);
    return (tree.categories || [])
      .filter((group) => group && Array.isArray(group.subCategories) && group.subCategories.length)
      .map((group) => ({
        id: String(group.id),
        name: group.name || "",
        tags: group.subCategories
          .filter((sub) => sub && sub.id)
          .map((sub) => ({ id: String(sub.id), name: sub.name || "", category: String(group.id) })),
      }));
  },
  async saveStyleTags({ category, tags, signal } = {}) {
    const until = deadline();
    const tree = await categoryTreeOf(until, signal);
    const group = (tree.categories || []).find((g) => g && String(g.id) === String(category));
    if (!group) throw fail("unavailable", t("No such style category"));
    const allowed = new Set((group.subCategories || []).map((sub) => String(sub.id)));
    const picked = [...new Set((Array.isArray(tags) ? tags : []).map(String))].filter((id) => allowed.has(id));
    if (!picked.length) throw fail("unavailable", t("Pick at least one style"));
    host.storage.set(STYLE_TAGS_KEY, { category: String(group.id), tags: picked });
  },
  async styleDaily({ signal } = {}) {
    const until = deadline();
    const tree = await categoryTreeOf(until, signal);
    const groups = (tree.categories || []).filter((g) => g && Array.isArray(g.subCategories) && g.subCategories.length);
    if (!groups.length) return { picked: { id: "", name: "", tags: [] }, tracks: [] };
    const saved = host.storage.get(STYLE_TAGS_KEY);
    let group = saved && groups.find((g) => String(g.id) === String(saved.category));
    if (!group) group = groups.find((g) => g.name === "流派") || groups[0];
    const subs = (group.subCategories || []).filter((sub) => sub && sub.id);
    if (!subs.length) return { picked: { id: String(group.id), name: group.name || "", tags: [] }, tracks: [] };
    const wanted = saved && String(saved.category) === String(group.id) && Array.isArray(saved.tags)
      ? new Set(saved.tags.map(String))
      : new Set();
    let chosen = subs.filter((sub) => wanted.has(String(sub.id)));
    if (!chosen.length) chosen = subs.slice(0, 1);
    const tags = chosen.map((sub) => ({ id: String(sub.id), name: sub.name || "", category: String(group.id) }));
    let tracks = [];
    try {
      tracks = await styleTracks(chosen[0].id, until, signal);
    } catch (error) {
      if (signal && signal.aborted) throw error;
    }
    return { picked: { id: String(group.id), name: group.name || "", tags }, tracks };
  },
};

// The personal FM: Bodian's recommendation stream, read a page at a time.
const fmAt = new Map();

async function fmSongs(mode, until, signal) {
  const key = String(mode || "");
  let pn = (fmAt.get(key) || 0) + 1;
  let data = await get("service/music/recommendList", { pn, rn: 30, select_card: 1 }, { deadline: until, signal });
  let list = data.musicList || [];
  if (!list.length && pn > 1) {
    pn = 1;
    data = await get("service/music/recommendList", { pn, rn: 30, select_card: 1 }, { deadline: until, signal });
    list = data.musicList || [];
  }
  fmAt.set(key, pn);
  return list.map(toTrack).filter((track) => track.id);
}

const radio = {
  async fm({ mode, signal } = {}) {
    const until = deadline();
    return fmSongs(mode, until, signal);
  },
  // Bodian has no "ban this song" for its stream.
  async trash() {
    return null;
  },
  async heartMode({ song, signal } = {}) {
    const until = deadline();
    const seed = String(song || "").trim();
    const out = [];
    const seen = new Set();
    if (/^\d+$/.test(seed) && Number(seed) > 0) {
      try {
        for (const track of await calendarRelated(seed, until, signal)) {
          if (!track.id || seen.has(track.id)) continue;
          seen.add(track.id);
          out.push(track);
        }
      } catch (error) {
        if (signal && signal.aborted) throw error;
      }
    }
    if (out.length) return out;
    return fmSongs("heart", until, signal);
  },
};

// A playlist's head without its songs, for Cloudy's library.summary.
async function playlistSummary(id, until, signal) {
  const key = String(id || "");
  if (key === LIKED_ID) {
    const s = await requireSession();
    const info = await likedInfo(s.uid, until, signal);
    if (!info || !info.id) throw fail("unavailable", t("This account has no Liked Songs playlist yet"));
    const count = Number(info.musicCount ?? info.musicNum ?? info.musicCnt ?? 0) || 0;
    return {
      id: LIKED_ID,
      name: info.name || t("Liked Songs"),
      imageUrl: safeURL(info.pic || info.cover || ""),
      trackCount: count,
      fixed: true,
      mine: true,
    };
  }
  if (/^bang-\d+$/.test(key)) {
    const raw = parsePrefixed(key, "bang");
    const data = await get(`service/bang/${raw}/musics`, { pn: 1, rn: 1 }, { deadline: until, signal });
    return { ...toChart(data), id: bangID(raw), mine: true };
  }
  if (/^tp-\d+$/.test(key)) {
    const raw = parsePrefixed(key, "tp");
    const topic = await get("service/music_topics/details", { topicId: raw }, { deadline: until, signal });
    if (!topic || !topic.id) throw fail("unavailable", t("This topic is gone"));
    return {
      id: topicID(raw),
      name: topic.name || "",
      imageUrl: safeURL(topic.pic),
      description: topic.description || "",
      trackCount: Number(topic.musicCnt) || 0,
      mine: true,
    };
  }
  if (/^cal-\d+-\d+$/.test(key)) {
    const [, entry, song] = /^cal-(\d+)-(\d+)$/.exec(key);
    const story = calendarStoriesOf()[calendarID(entry, song)];
    const track = await songByID(song, until, signal);
    return {
      id: calendarID(entry, song),
      name: (story && story.name) || track.name || t("Music Calendar"),
      imageUrl: (story && story.imageUrl) || track.album.imageUrl || "",
      description: story ? story.description : "",
      trackCount: 1,
      mine: true,
    };
  }
  const { source, raw } = parsePlaylistID(key);
  const { info, source: st } = await playlistSource(raw, source, until, undefined, signal);
  const pl = toPlaylist(info);
  pl.mine = mineNow(info, raw);
  pl.id = plID(pl.mine ? SOURCE_OWN : st, raw);
  pl.saved = savedPlaylistIDs.has(plID(SOURCE_OTHERS, raw)) || (st === SOURCE_OTHERS && !!info.collect);
  return pl;
}

// Tracks by their ids, in the order asked, leaving out the ones Bodian no
// longer knows.
async function tracksByIDs(ids, until, signal) {
  const list = (Array.isArray(ids) ? ids : []).map((id) => String(id || "").trim()).filter((id) => /^\d+$/.test(id));
  const unique = [...new Set(list)];
  const found = await Promise.all(unique.map(async (id) => {
    try {
      return await songByID(id, until, signal);
    } catch (error) {
      if (signal && signal.aborted) throw error;
      return null;
    }
  }));
  const byID = new Map();
  for (const track of found) if (track) byID.set(track.id, track);
  return unique.map((id) => byID.get(id)).filter(Boolean);
}

async function artistSongsPage(id, limit, offset, until, signal) {
  const raw = parsePrefixed(id, "ar");
  const size = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const off = Math.max(0, Number(offset) || 0);
  const pn = Math.floor(off / size) + 1;
  const data = await get(`service/artist/music/${raw}`, { pn, rn: size }, { deadline: until, signal });
  const list = data.resultList || [];
  const total = Number(data.total) || 0;
  const tracks = list.map(toTrack);
  return { tracks, total, more: total ? off + tracks.length < total : list.length >= size };
}

async function artistAlbumsPage(id, limit, offset, until, signal) {
  const raw = parsePrefixed(id, "ar");
  const size = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const off = Math.max(0, Number(offset) || 0);
  const pn = Math.floor(off / size) + 1;
  const data = await get(`service/artist/album/${raw}`, { pn, rn: size }, { deadline: until, signal });
  const list = data.resultList || [];
  const albums = list.map(toAlbum);
  const total = Number(data.total) || 0;
  return { albums, more: total ? off + albums.length < total : list.length >= size };
}

// Bodian files followed artists with their collects; the shape isn't
// documented, so any list of artists the answer holds is taken, and an
// answer without one leaves the list empty.
async function followedArtists(until, signal) {
  const s = session();
  if (!s) return [];
  try {
    const data = await get("service/collect/7/list", { userId: s.uid, pn: 1, rn: 100 }, { deadline: until, signal });
    const rows = [];
    if (Array.isArray(data)) rows.push(...data);
    else if (data && typeof data === "object") {
      for (const key of ["artists", "artistList", "resultList", "list", "collects", "playLists"]) {
        if (Array.isArray(data[key])) rows.push(...data[key]);
      }
    }
    const out = [];
    const seen = new Set();
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const raw = row.artistId || row.id;
      if (!raw || seen.has(String(raw))) continue;
      seen.add(String(raw));
      out.push(toArtist({
        id: raw,
        name: row.name || row.artistName || row.artist || "",
        pic: row.pic || row.avatar || row.headImg || "",
      }));
    }
    return out;
  } catch (error) {
    if (signal && signal.aborted) throw error;
    return [];
  }
}

const library = {
  async userPlaylists({ signal } = {}) {
    const s = session();
    if (!s) return { made: [], saved: [] };
    const until = deadline();
    const [mine, saved] = await myPlaylists(s.uid, until, signal);
    let liked = null;
    try {
      liked = await playlistSummary(LIKED_ID, until, signal);
    } catch (error) {
      if (error && error.code === "signIn") throw error;
      if (signal && signal.aborted) throw error;
    }
    return { made: liked ? [liked, ...mine] : mine, saved };
  },
  async summary({ id, signal } = {}) {
    return playlistSummary(id, deadline(), signal);
  },
  async moveTracks() {
    throw fail("unsupported", t("Bodian Music can’t change the order of a playlist"));
  },
  async likedIds({ signal } = {}) {
    const s = await requireSession();
    return likedIDs(String(s.uid), signal);
  },
  async details({ ids, signal } = {}) {
    return tracksByIDs(ids, deadline(), signal);
  },
  async artistSongs({ id, limit, offset, signal } = {}) {
    return artistSongsPage(id, limit, offset, deadline(), signal);
  },
  async artistAlbums({ id, limit, offset, signal } = {}) {
    return artistAlbumsPage(id, limit, offset, deadline(), signal);
  },
  async followedArtists({ signal } = {}) {
    return followedArtists(deadline(), signal);
  },
};

function threadTrack(thread) {
  const m = /^(?:track:)?(\d+)$/.exec(String(thread || "").trim());
  if (!m) throw fail("unavailable", t("Invalid Bodian Music comment thread"));
  return m[1];
}

// Cloudy's drawer shows the best comments (hot) above the latest ones; Bodian
// serves them from two endpoints.
async function threadComments(thread, offset, limit, signal) {
  const raw = threadTrack(thread);
  const size = Math.min(Math.max(Number(limit) || COMMENT_PAGE, 1), 50);
  const off = Math.max(0, Number(offset) || 0);
  const pn = Math.floor(off / size) + 1;
  const fresh = await get("comments/v3/new", {
    moduleType: 2,
    moduleId: raw,
    pn,
    rn: size,
  }, { headers: COMMENT_HEADERS, signal });
  const out = {
    comments: (fresh.comment_list || []).map(toComment),
    total: Number(fresh.comment_total) || 0,
    more: !!fresh.more,
  };
  if (off === 0) {
    try {
      // Bodian's hot list answers its whole list when asked for fewer than
      // ten; ask for thirty and keep what Cloudy's page holds.
      const hot = await get("comments/v3/hot", {
        moduleType: 2,
        moduleId: raw,
        pn: 1,
        rn: Math.max(30, size),
      }, { headers: COMMENT_HEADERS, signal });
      const list = (hot.comment_list || []).slice(0, size).map(toComment);
      if (list.length) out.hot = list;
    } catch (error) {
      if (signal && signal.aborted) throw error;
      // Without the best ones the latest still stand.
    }
  }
  return out;
}

async function publishForThread(thread, text, signal) {
  await requireSession();
  const raw = threadTrack(thread);
  const body = String(text || "").trim();
  if (!body) throw fail("unavailable", t("A comment needs some text"));
  const data = await post("comments/v3/publish", {
    moduleType: 2,
    moduleId: Number(raw),
    content: body,
  }, { headers: COMMENT_HEADERS, signal });
  const wire = (data && (data.comment_info || data.comment)) || {};
  const comment = toComment(wire);
  return {
    ...comment,
    id: comment.id || `local-${Date.now()}`,
    text: comment.text || body,
    time: comment.time || Date.now(),
  };
}

async function likeForThread(thread, commentId, on, signal) {
  const s = await requireSession();
  const raw = threadTrack(thread);
  await post("comments/v3/like", {
    uid: Number(s.uid),
    moduleType: 2,
    moduleId: Number(raw),
    commentId: Number(commentId),
    op: on ? 1 : 2,
  }, { headers: COMMENT_HEADERS, signal });
}

async function removeFromThread(thread, commentId, signal) {
  const s = await requireSession();
  const raw = threadTrack(thread);
  const id = digits(commentId);
  await post("comments/v3/remove", {
    uid: Number(s.uid),
    moduleType: 2,
    moduleId: Number(raw),
    commentId: Number(id),
  }, { headers: COMMENT_HEADERS, signal });
}

async function threadCounts(thread, signal) {
  const raw = threadTrack(thread);
  const data = await get("comments/v3/new", {
    moduleType: 2,
    moduleId: raw,
    pn: 1,
    rn: 1,
  }, { headers: COMMENT_HEADERS, signal });
  return { comments: Number(data.comment_total) || 0 };
}

const threads = {
  async comments({ thread, offset, limit, signal } = {}) {
    return threadComments(thread, offset, limit, signal);
  },
  async post({ thread, text, signal } = {}) {
    return publishForThread(thread, text, signal);
  },
  async delete({ thread, id, signal } = {}) {
    await removeFromThread(thread, id, signal);
  },
  async like({ thread, id, on, signal } = {}) {
    await likeForThread(thread, id, on, signal);
  },
  async counts({ thread, signal } = {}) {
    return threadCounts(thread, signal);
  },
};

const download = {
  // Cloudy downloads with its own fetch of the URL, so the song's bytes can
  // be saved under the quality asked for.
  async stream({ id, quality, signal } = {}) {
    return streamFor(digits(id), quality || "high", signal, undefined);
  },
};

export const cloudy = {
  discover,
  radio,
  library,
  threads,
  download,
};

// --- Cloudy's actions ------------------------------------------------------

// action is the plugin settings page's button (type: "action"). The string it
// returns is shown to the listener as is; it never contains a token.
export async function action({ key } = {}) {
  if (key !== "diagnose") throw fail("unsupported", t("Unknown action: {key}", { key: String(key || "") }));
  const saved = session();
  const keyring = keychain();
  const device = devid();
  let persisted = false;
  try {
    persisted = host.storage.get(DEVID_KEY) === device;
  } catch (ignored) {
    persisted = false;
  }
  const lines = [];
  if (saved) {
    lines.push(t("Account: signed in (UID {uid})", { uid: maskUid(saved.uid) }));
    lines.push(keyring
      ? t("Credentials: kept in Cloudy's keychain (the token is not shown)")
      : t("Credentials: kept in the plugin's storage (the token is not shown)"));
  } else {
    lines.push(t("Account: not signed in"));
    lines.push(t("Credentials: none"));
  }
  lines.push(t("Device: DEVID {id}… ({state})", {
    id: String(device).slice(0, 8),
    state: persisted ? t("persisted") : t("not persisted"),
  }));
  const last = lastAuth();
  if (last) {
    const labels = {
      ok: t("succeeded"),
      canceled: t("cancelled"),
      signout: t("signed out"),
      expired: t("session expired"),
      failed: t("failed"),
    };
    const label = labels[String(last.result)] || labels.failed;
    const message = String(last.message || "");
    const outcome = message ? label + " · " + message : label;
    lines.push(t("Last sign-in: {when} · {result}", {
      when: formatTime(last.at) || "-",
      result: outcome,
    }));
  } else {
    lines.push(t("Last sign-in: none yet"));
  }
  lines.push(t("Plugin version: {version}", { version: PLUGIN_VERSION }));
  return lines.join("\n");
}
