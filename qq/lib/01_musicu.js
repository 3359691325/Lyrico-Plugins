import { ag1EncryptBase64, ag1DecryptBase64ToText } from "./03_ag1.js";

export const QQ_MUSICU_API_URL = "https://u.y.qq.com/cgi-bin/musicu.fcg";
export const QQ_MUSICS_API_URL = "https://u.y.qq.com/cgi-bin/musics.fcg";
// 歌词接口（musicu.fcg）沿用 Android lite comm 字段，与搜索路线互不影响
const QQ_MUSICU_COMM = {
  ct: "11",
  cv: "1003006",
  v: "1003006",
  os_ver: "15",
  phonetype: "24122RKC7C",
  tmeAppID: "qqmusiclight",
  nettype: "NETWORK_WIFI"
};
const QQ_CLIENT_SEARCH_URL = "https://shc.y.qq.com/soso/fcgi-bin/client_search_cp";
const QQ_WEB_SEARCH_URL = "https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp";
const DEFAULT_HTTP_TIMEOUTS = {
  connectTimeoutMs: 2000,
  readTimeoutMs: 3500
};
// 搜索接口实测 300–700ms，收紧超时让失败/超时更快暴露，避免白等 5s 再降级
const SEARCH_HTTP_TIMEOUTS = {
  connectTimeoutMs: 1500,
  readTimeoutMs: 2500
};
export const QQ_DESKTOP_COMM = {
  ct: "19",
  cv: "1873",
  uin: "0",
  tmeAppID: "qqmusic"
};

// 可选登录态：配置 cookie（含 uin / qm_keyst）后匿名搜索的 2001 限流会明显宽松。
// 未配置时保持 uin:"0" 匿名行为，与旧版完全一致。
const SESSION_CACHE_KEY = "qq.session.v1";
const SESSION_REFRESH_MS = 24 * 3600 * 1000;
const SESSION_FAIL_COOLDOWN_MS = 24 * 3600 * 1000;
let sessionCookie = "";
let sessionUin = "";
let sessionKey = "";
let sessionAccessToken = "";
let sessionOpenid = "";
let sessionCacheTagValue = "0";
let lastRefreshFailAt = 0;
let lastRefreshFailSig = "";

function simpleHash(text) {
  let h = 2166136261;
  const s = String(text || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function cookieUin(cookie) {
  const matched = /(?:^|;\s*)uin=o?(\d+)/i.exec(cookie || "");
  return matched ? matched[1] : "";
}

function cookieKey(cookie) {
  const matched = /(?:^|;\s*)(?:qm_keyst|qqmusic_key|musickey)=([^;]+)/i.exec(cookie || "");
  return matched ? matched[1].trim() : "";
}

function cookieField(cookie, name) {
  const matched = new RegExp("(?:^|;\\s*)" + name + "=([^;]*)", "i").exec(cookie || "");
  return matched ? matched[1].trim() : "";
}

function replaceCookieField(cookie, name, value) {
  if (!value) return cookie;
  const parts = String(cookie || "").split(";").map(part => part.trim()).filter(Boolean);
  const out = [];
  let hit = false;
  parts.forEach(part => {
    const eq = part.indexOf("=");
    if (eq < 0) { out.push(part); return; }
    if (part.slice(0, eq).trim() === name) { out.push(name + "=" + value); hit = true; }
    else out.push(part);
  });
  if (!hit) out.push(name + "=" + value);
  return out.join("; ");
}

function replaceCookieKey(cookie, key) {
  const parts = String(cookie || "").split(";").map(part => part.trim()).filter(Boolean);
  const out = [];
  let hit = false;
  parts.forEach(part => {
    const eq = part.indexOf("=");
    if (eq < 0) { out.push(part); return; }
    const name = part.slice(0, eq).trim();
    if (name === "qm_keyst" || name === "qqmusic_key" || name === "musickey") {
      out.push(name + "=" + key);
      hit = true;
    } else {
      out.push(part);
    }
  });
  if (!hit) out.push("qm_keyst=" + key, "qqmusic_key=" + key);
  return out.join("; ");
}

let currentConfigCookieSig = "";

function loadSessionCache() {
  try {
    const raw = Platform.cache && Platform.cache.get(SESSION_CACHE_KEY);
    if (!raw) return null;
    const parts = String(raw).split("|");
    if (parts.length < 3) return null;
    return {
      uin: parts[0], key: parts[1], until: Number(parts[2]) || 0,
      accessToken: parts[3] || "", openid: parts[4] || "",
      sourceSig: parts[5] || ""
    };
  } catch (_) { return null; }
}

function saveSessionCache(uin, key, until, accessToken, openid, sourceSig) {
  try {
    if (Platform.cache) {
      Platform.cache.set(SESSION_CACHE_KEY,
        uin + "|" + key + "|" + String(until) + "|" + (accessToken || "") + "|" + (openid || "") + "|" + (sourceSig || ""),
        60 * 24 * 3600 * 1000);
    }
  } catch (_) {}
}

export function configureSession(config) {
  const cfg = config || {};
  let cookie = String(cfg.cookie == null ? "" : cfg.cookie).trim();
  const configSig = cookie ? simpleHash(cookie) : "";
  let uin = String(cfg.uin == null ? "" : cfg.uin).trim();
  if (!uin && cookie) uin = cookieUin(cookie);
  uin = uin.replace(/\D/g, "");
  let key = cookie ? cookieKey(cookie) : "";
  let accessToken = cookie ? cookieField(cookie, "psrf_qqaccess_token") : "";
  let openid = cookie ? cookieField(cookie, "psrf_qqopenid") : "";
  // 只有设置面板里的原始 Cookie 未变化（或旧缓存无签名）时，才用缓存里续期的新凭据覆盖旧值；
  // 用户刚粘贴了新 Cookie 时优先采用新值，避免被过期旧缓存覆盖回去。
  const stored = loadSessionCache();
  const canApplyCache = !stored || !stored.sourceSig || !configSig || stored.sourceSig === configSig;
  if (uin && stored && stored.uin === uin && canApplyCache) {
    if (stored.key) {
      key = stored.key;
      cookie = replaceCookieKey(cookie, key);
    }
    if (stored.accessToken) {
      accessToken = stored.accessToken;
      cookie = replaceCookieField(cookie, "psrf_qqaccess_token", accessToken);
    }
    if (stored.openid) openid = stored.openid;
  }
  currentConfigCookieSig = configSig;
  sessionCookie = cookie;
  sessionUin = uin;
  sessionKey = key;
  sessionAccessToken = accessToken;
  sessionOpenid = openid;
  sessionCacheTagValue = uin || "0";
  logSessionState();
}

let lastSessionStateLog = "";

function logSessionState() {
  if (!sessionCookie) return;
  const sig = sessionUin + "|" + sessionKey.length + "|" + sessionCookie.length;
  if (sig === lastSessionStateLog) return;
  lastSessionStateLog = sig;
  Platform.log.warn("QQ", "session cookie uin=" + (sessionUin ? sessionUin.slice(0, 2) + "***" : "none") +
    " key=" + (sessionKey ? "len" + sessionKey.length : "none") +
    " cookieLen=" + sessionCookie.length +
    (sessionUin && sessionKey ? " ready" : " incomplete"));
}

export function sessionCacheTag() {
  return sessionCacheTagValue;
}

// 用现有 musickey 调 QQConnectLogin.LoginServer/QQLogin 换一个新的 musickey（滑动续期）。
// 24h 刷新一次；失败不打断搜索，同一份凭据 24h 后再试。
export function refreshSessionIfNeeded() {
  const now = Date.now();
  if (!sessionUin) return false;
  if (!sessionKey && !(sessionAccessToken && sessionOpenid)) return false;
  const stored = loadSessionCache();
  const cacheMatchesConfig = !stored || !stored.sourceSig || !currentConfigCookieSig || stored.sourceSig === currentConfigCookieSig;
  if (stored && stored.uin === sessionUin && cacheMatchesConfig && stored.until > now + SESSION_REFRESH_MS) return false;
  const failSig = sessionUin + "|" + currentConfigCookieSig;
  if (lastRefreshFailAt && lastRefreshFailSig === failSig && (now - lastRefreshFailAt) < SESSION_FAIL_COOLDOWN_MS) return false;
  try {
    // musicid 必须是数字（传字符串会 10006）；musickey 过期时用 access_token + openid 也能换票
    const param = { expired_in: 7776000, musicid: Number(sessionUin) };
    if (sessionKey) param.musickey = sessionKey;
    if (sessionAccessToken && sessionOpenid) {
      param.access_token = sessionAccessToken;
      param.openid = sessionOpenid;
    }
    const body = JSON.stringify({
      req1: { module: "QQConnectLogin.LoginServer", method: "QQLogin", param: param }
    });
    const url = "https://u6.y.qq.com/cgi-bin/musics.fcg?sign=" + zzcSign(body);
    const text = Platform.http.postText(url, body, {
      contentType: "application/json; charset=utf-8",
      headers: sessionHeaders({ "User-Agent": "Mozilla/5.0", "Referer": "https://y.qq.com/" }),
      connectTimeoutMs: 1500,
      readTimeoutMs: 2500
    });
    const res = JSON.parse(text);
    const data = res && res.req1 && res.req1.data;
    const newKey = data && data.musickey;
    if (newKey) {
      sessionKey = String(newKey);
      sessionCookie = replaceCookieKey(sessionCookie, sessionKey);
      if (data.access_token) {
        sessionAccessToken = String(data.access_token);
        sessionCookie = replaceCookieField(sessionCookie, "psrf_qqaccess_token", sessionAccessToken);
      }
      if (data.openid) sessionOpenid = String(data.openid);
      // 服务端给出的有效期（实测 keyExpiresIn=259200，3 天）
      const expiresSec = Number(data.keyExpiresIn) || 259200;
      saveSessionCache(sessionUin, sessionKey, now + expiresSec * 1000, sessionAccessToken, sessionOpenid, currentConfigCookieSig);
      lastRefreshFailAt = 0;
      lastRefreshFailSig = "";
      Platform.log.warn("QQ", "session refresh ok uin=" + sessionUin.substring(0, 2) + "*** expiresH=" + Math.round(expiresSec / 3600));
      return true;
    }
    lastRefreshFailAt = now;
    lastRefreshFailSig = failSig;
    Platform.log.warn("QQ", "session refresh failed code=" + ((res && res.req1 && res.req1.code) || "?") + " (Cookie 可能已失效，请重新获取)");
    return false;
  } catch (error) {
    lastRefreshFailAt = now;
    lastRefreshFailSig = failSig;
    Platform.log.warn("QQ", "session refresh error: " + String(error && error.message ? error.message : error).slice(0, 120));
    return false;
  }
}

export function desktopComm() {
  return sessionUin ? Object.assign({}, QQ_DESKTOP_COMM, { uin: sessionUin }) : QQ_DESKTOP_COMM;
}

export function sessionHeaders(headers) {
  return sessionCookie ? Object.assign({}, headers, { "Cookie": sessionCookie }) : headers;
}

// 匿名搜索配额：命中 2001 后进入冷却（60s 起，逐次翻倍，上限 3 分钟），冷却期内只走 client
const SEARCH_QUOTA_KEY = "qq.search.quota.v1";
const QUOTA_BASE_MS = 60 * 1000;
const QUOTA_MAX_MS = 3 * 60 * 1000;
let quotaUntil = 0;
let quotaStep = 0;
let quotaLoaded = false;

function loadQuota() {
  if (quotaLoaded) return;
  quotaLoaded = true;
  try {
    const stored = Platform.cache && Platform.cache.get(SEARCH_QUOTA_KEY);
    if (stored) {
      const text = String(stored);
      const sep = text.indexOf("|");
      if (sep > 0) {
        quotaUntil = Number(text.slice(0, sep)) || 0;
        quotaStep = Number(text.slice(sep + 1)) || 0;
      }
    }
  } catch (_) {}
}

function saveQuota() {
  try {
    if (Platform.cache) {
      Platform.cache.set(SEARCH_QUOTA_KEY, String(quotaUntil) + "|" + String(quotaStep), QUOTA_MAX_MS);
    }
  } catch (_) {}
}

export function isQuotaLimited() {
  loadQuota();
  return Date.now() < quotaUntil;
}

export function quotaRemainingMs() {
  loadQuota();
  return Math.max(0, quotaUntil - Date.now());
}

export function noteQuotaLimited() {
  loadQuota();
  quotaStep = Math.min(quotaStep + 1, 8);
  const span = Math.min(QUOTA_BASE_MS * Math.pow(2, quotaStep - 1), QUOTA_MAX_MS);
  quotaUntil = Date.now() + span;
  saveQuota();
}

export function noteQuotaOk() {
  loadQuota();
  if (!quotaStep && !quotaUntil) return;
  quotaStep = 0;
  quotaUntil = 0;
  saveQuota();
}

// req_0.code=2001 与 root 级 code=2001 都算命中限流
export function isMusicuRateLimited(response) {
  if (!response || typeof response !== "object") return false;
  const reqCode = response.req_0 && response.req_0.code != null ? Number(response.req_0.code) : 0;
  const rootCode = response.code != null ? Number(response.code) : 0;
  return reqCode === 2001 || rootCode === 2001;
}

const ZZC_PART_1_INDEXES = [23, 14, 6, 36, 16, 40, 7, 19];
const ZZC_PART_2_INDEXES = [16, 1, 32, 12, 19, 27, 8, 5];
const ZZC_SCRAMBLE_VALUES = [89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179];
const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function utf8Bytes(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return bytes;
}

function sha1Bytes(str) {
  const bytes = utf8Bytes(str);
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while ((bytes.length % 64) !== 56) bytes.push(0);
  const hiLen = Math.floor(bitLen / 0x100000000);
  const loLen = bitLen >>> 0;
  bytes.push(
    (hiLen >>> 24) & 0xff, (hiLen >>> 16) & 0xff, (hiLen >>> 8) & 0xff, hiLen & 0xff,
    (loLen >>> 24) & 0xff, (loLen >>> 16) & 0xff, (loLen >>> 8) & 0xff, loLen & 0xff
  );

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Array(80);

  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = ((bytes[offset + i * 4] << 24) |
        (bytes[offset + i * 4 + 1] << 16) |
        (bytes[offset + i * 4 + 2] << 8) |
        bytes[offset + i * 4 + 3]) >>> 0;
    }
    for (let i = 16; i < 80; i++) {
      const t = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = ((t << 1) | (t >>> 31)) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      let f, k;
      if (i < 20) {
        f = (b & c) | ((~b) & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = ((((a << 5) | (a >>> 27)) >>> 0) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = ((b << 30) | (b >>> 2)) >>> 0;
      b = a;
      a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = [];
  const hs = [h0, h1, h2, h3, h4];
  for (let i = 0; i < 5; i++) {
    out.push((hs[i] >>> 24) & 0xff, (hs[i] >>> 16) & 0xff, (hs[i] >>> 8) & 0xff, hs[i] & 0xff);
  }
  return out;
}

function base64Clean(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triple >>> 18) & 63];
    out += BASE64_CHARS[(triple >>> 12) & 63];
    if (has1) out += BASE64_CHARS[(triple >>> 6) & 63];
    if (has2) out += BASE64_CHARS[triple & 63];
  }
  return out.replace(/[\/+=]/g, "");
}

export function zzcSign(text) {
  const digest = sha1Bytes(String(text || ""));
  let hex = "";
  for (let i = 0; i < digest.length; i++) {
    const h = digest[i].toString(16).toUpperCase();
    hex += h.length < 2 ? "0" + h : h;
  }
  let part1 = "";
  for (let i = 0; i < ZZC_PART_1_INDEXES.length; i++) {
    const idx = ZZC_PART_1_INDEXES[i];
    if (idx < hex.length) part1 += hex.charAt(idx);
  }
  let part2 = "";
  for (let i = 0; i < ZZC_PART_2_INDEXES.length; i++) {
    const idx = ZZC_PART_2_INDEXES[i];
    if (idx < hex.length) part2 += hex.charAt(idx);
  }
  const part3 = new Array(20);
  for (let i = 0; i < 20; i++) {
    part3[i] = digest[i] ^ ZZC_SCRAMBLE_VALUES[i];
  }
  return ("zzc" + part1 + base64Clean(part3) + part2).toLowerCase();
}

function buildMusicuBody(comm, module, method, param) {
  return JSON.stringify({
    comm: comm,
    req_0: {
      method: method,
      module: module,
      param: param
    }
  });
}

function postMusicuAt(url, comm, module, method, param, httpOptions) {
  const body = buildMusicuBody(comm, module, method, param);
  const text = Platform.http.postText(url, body, Object.assign({
    contentType: "application/json; charset=utf-8",
    headers: { "User-Agent": "Mozilla/5.0" }
  }, DEFAULT_HTTP_TIMEOUTS, httpOptions || {}));
  return JSON.parse(text);
}

// 歌词接口使用的无签名 musicu.fcg 入口
export function postMusicu(module, method, param, httpOptions) {
  return postMusicuAt(QQ_MUSICU_API_URL, QQ_MUSICU_COMM, module, method, param, httpOptions);
}

// 携带 zzc 签名与 ag-1（AES-128-GCM）请求体加密的 musics.fcg 入口
export function postMusicuDesktopAg1(module, method, param, httpOptions) {
  const body = buildMusicuBody(desktopComm(), module, method, param);
  const url = QQ_MUSICS_API_URL + "?encoding=ag-1&sign=" + zzcSign(body);
  const encryptedBody = ag1EncryptBase64(body);
  const respBase64 = Platform.http.postBytes(url, encryptedBody, Object.assign({
    contentType: "text/plain",
    headers: sessionHeaders({
      "User-Agent": "Mozilla/5.0",
      "Referer": "https://y.qq.com/",
      "Origin": "https://y.qq.com",
      "Accept": "application/octet-stream"
    })
  }, SEARCH_HTTP_TIMEOUTS, httpOptions || {}));
  // 正常响应是「按 21 字节 XOR 后再 base64」；限流/报错时服务端可能回 base64 明文或原始 JSON 文本，
  // 三种形态依次尝试解析，避免解密异常把明文错误吞掉。
  const candidates = [];
  try { candidates.push(ag1DecryptBase64ToText(respBase64)); } catch (_) {}
  try { candidates.push(Platform.base64.decodeText(respBase64)); } catch (_) {}
  candidates.push(String(respBase64 == null ? "" : respBase64));
  let lastError = null;
  for (let i = 0; i < candidates.length; i++) {
    try { return JSON.parse(candidates[i]); } catch (error) { lastError = error; }
  }
  throw lastError || new Error("ag-1 response not parseable");
}

// 携带 zzc 签名的 musics.fcg 桌面搜索入口（明文）
export function postMusicuDesktopSigned(module, method, param, httpOptions) {
  const body = buildMusicuBody(desktopComm(), module, method, param);
  const url = QQ_MUSICS_API_URL + "?sign=" + zzcSign(body);
  const text = Platform.http.postText(url, body, Object.assign({
    contentType: "application/json; charset=utf-8",
    headers: sessionHeaders({
      "User-Agent": "Mozilla/5.0",
      "Referer": "https://y.qq.com/"
    })
  }, SEARCH_HTTP_TIMEOUTS, httpOptions || {}));
  return JSON.parse(text);
}

// 客户端新版 JSON 搜索接口（new_json=1 返回结构与 musicu 一致，不受 musicu 2001 风控影响）
export function getClientSearch(query, page, pageSize, httpOptions) {
  const url = QQ_CLIENT_SEARCH_URL + "?format=json&cr=1&new_json=1&w=" + encodeURIComponent(String(query || "")) +
    "&n=" + Number(pageSize || 20) + "&p=" + Number(page || 1);
  const text = Platform.http.getText(url, Object.assign({
    headers: sessionHeaders({
      "User-Agent": "Mozilla/5.0",
      "Referer": "https://y.qq.com/"
    }),
    connectTimeoutMs: 2500,
    readTimeoutMs: 6000
  }, httpOptions || {}));
  return JSON.parse(text);
}

// 网页版搜索接口；不带 Referer 时会静默返回空结果
export function getWebSearch(query, page, pageSize, httpOptions) {
  const url = QQ_WEB_SEARCH_URL + "?format=json&aggr=1&w=" + encodeURIComponent(String(query || "")) +
    "&n=" + Number(pageSize || 20) + "&p=" + Number(page || 1);
  const text = Platform.http.getText(url, Object.assign({
    headers: sessionHeaders({
      "User-Agent": "Mozilla/5.0",
      "Referer": "https://y.qq.com/"
    }),
    connectTimeoutMs: 1500,
    readTimeoutMs: 2500
  }, httpOptions || {}));
  return JSON.parse(text);
}

export function randomSearchId() {
  return String(Math.floor(10000000000000000 + Math.random() * 80000000000000000));
}
