import { desktopComm, sessionHeaders, QQ_MUSICU_API_URL, QQ_MUSICS_API_URL, zzcSign, isQuotaLimited, noteQuotaLimited, isMusicuRateLimited } from "./01_musicu.js";

// 补全只消费结构化详情；三个插件单独打包，因此各自包含此工具。
const METADATA_HOST_TTL = 10 * 60 * 1000;
const Metadata = {
  prefix: "qq.metadata.v1.",
  ttl: 7 * 24 * 3600 * 1000,
  memory: new Map(),
  enabled(request) {
    // 默认关闭：Lyrico 的设置开关存不住（改完会被宿主弹回 defaultValue），
    // 所以这里改成「只有显式 true 才补全」，保证空配置/默认配置下搜索不被详情请求拖慢。
    const value = (request.config || {}).metadata_details;
    return request.metadata !== false && (value === true || value === "true" || value === "1" || value === "on");
  },
  get(key) {
    key = this.prefix + key;
    const entry = this.memory.get(key);
    if (entry && entry.until > Date.now()) return entry.value;
    this.memory.delete(key);
    try {
      const raw = Platform.cache && Platform.cache.get(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  },
  set(key, value, ttl = this.ttl) {
    key = this.prefix + key;
    this.memory.set(key, { value, until: Date.now() + ttl });
    try {
      if (Platform.cache) Platform.cache.set(key, JSON.stringify(value), ttl);
    } catch (_) {}
  },
  text(value) {
    return typeof value === "string" ? value.replace(/[\u200B-\u200D\uFEFF]/g, "").trim() : "";
  },
  names(values) {
    const list = Array.isArray(values) ? values : [];
    return [...new Set(list.map(value => this.text(value)).filter(Boolean))];
  },
  people(value) {
    // 这是详情中的署名字段，不是歌词内容；只拆分平台给出的姓名列表。
    if (Array.isArray(value)) return this.names(value);
    return this.names(this.text(value).split(/\s*(?:、|\/|，|,|；|;|\s&\s)\s*/))
      .filter(name => !/^(未知|暂无|无|佚名|unknown|none)$/i.test(name));
  },
  index(value) {
    if (typeof value !== "string" && typeof value !== "number") return "";
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 && number < 1000 ? String(number) : "";
  },
  apply(song, fields, separator) {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) return;
    Object.keys(fields).forEach(key => {
      const value = Array.isArray(fields[key]) ? this.names(fields[key]).join(separator || "/") : this.text(fields[key]);
      if (value && !song.fields[key]) song.fields[key] = value;
    });
    song.trackNumber = song.fields.track_number || song.trackNumber;
    song.discNumber = song.fields.disc_number || song.discNumber;
  },
  select(songs, key, limit) {
    // 只查前 limit 条结果涉及的实体，不扫描整页展开后的所有版本。
    return [...new Set(songs.slice(0, limit).map(key).filter(Boolean))];
  },
  hostOrder() {
    // 详情请求优先走带 zzc 签名的 musics.fcg（实测 200，且不额外消耗匿名 musicu 配额），
    // 再退到无签名 musicu.fcg；shu6 实测 TLS 握手超时，已移除。
    const preferred = this.get("channel");
    const channels = ["signed", "musicu"];
    return channels.indexOf(preferred) > 0
      ? [preferred].concat(channels.filter(name => name !== preferred))
      : channels;
  },
  requestOptions(deadline) {
    const remaining = deadline - Date.now();
    if (remaining < 500) return null;
    const connectTimeoutMs = Math.min(1000, Math.floor(remaining / 3));
    return {
      connectTimeoutMs,
      readTimeoutMs: Math.min(2000, remaining - connectTimeoutMs)
    };
  },
  run(startedAt, fetch) {
    if (this.get("cooldown")) return null;
    const deadline = startedAt + 10000;
    if (!this.requestOptions(deadline)) return null;
    try {
      return fetch(() => this.requestOptions(deadline));
    } catch (error) {
      this.set("cooldown", true, 2 * 60 * 1000);
      Platform.log.warn("Metadata", String(error && error.message ? error.message : error));
      return null;
    }
  }
};

export function enrichMetadata(songs, request, startedAt) {
  if (!Metadata.enabled(request)) return songs;
  // 2001 冷却期内不再发详情请求，避免把匿名配额继续打穿（已缓存的字段照常补上）
  const skipNetwork = isQuotaLimited();
  const songKey = song => (song.internal || {}).songMid || "";
  const albumKey = song => (song.internal || {}).albumMid || "";
  const mids = Metadata.select(songs, songKey, 5).filter(mid => !Metadata.get("song." + mid));
  const albums = Metadata.select(songs, albumKey, 3).filter(mid => !Metadata.get("album." + mid));
  if (!skipNetwork && (mids.length || albums.length)) {
    Metadata.run(startedAt, nextOptions => {
      let pendingMids = mids.slice();
      let pendingAlbums = albums.slice();
      const hosts = Metadata.hostOrder();
      let lastError = null;
      let totalSucceeded = 0;

      for (let h = 0; h < hosts.length && (pendingMids.length || pendingAlbums.length); h++) {
        const options = nextOptions();
        if (!options) break;
        if (isQuotaLimited()) break;

        const body = { comm: desktopComm() };
        pendingMids.forEach((mid, i) => {
          body["s" + i] = {
            module: "music.pf_song_detail_svr", method: "get_song_detail_yqq",
            param: { song_type: 0, song_mid: mid }
          };
        });
        pendingAlbums.forEach((mid, i) => {
          body["a" + i] = {
            module: "music.musichallAlbum.AlbumInfoServer", method: "GetAlbumDetail",
            param: { albumMid: mid }
          };
        });

        const channel = hosts[h];
        const bodyText = JSON.stringify(body);
        const url = channel === "signed"
          ? QQ_MUSICS_API_URL + "?sign=" + zzcSign(bodyText)
          : QQ_MUSICU_API_URL;
        try {
          const root = JSON.parse(Platform.http.postText(url, bodyText, Object.assign({
            contentType: "application/json; charset=utf-8",
            headers: sessionHeaders({ "User-Agent": "Mozilla/5.0", "Referer": "https://y.qq.com/" })
          }, options)));
          if (isMusicuRateLimited(root)) {
            noteQuotaLimited();
            throw new Error("QQ metadata rate limited: code=2001");
          }
          if (root.code != null && Number(root.code) !== 0) {
            throw new Error("QQ metadata root rejected: code=" + root.code);
          }

          let hostSucceeded = 0;
          const nextPendingMids = [];
          pendingMids.forEach((mid, i) => {
            const result = root["s" + i];
            if (!result || Number(result.code) !== 0 || !result.data || !result.data.info) {
              nextPendingMids.push(mid);
              return;
            }
            const info = result.data.info;
            const values = key => Metadata.names(((info[key] || {}).content || []).map(entry => entry && entry.value));
            Metadata.set("song." + mid, { genre: values("genre"), language: values("lan") });
            hostSucceeded++;
          });

          const nextPendingAlbums = [];
          pendingAlbums.forEach((mid, i) => {
            const result = root["a" + i];
            if (!result || Number(result.code) !== 0 || !result.data || !result.data.singer) {
              nextPendingAlbums.push(mid);
              return;
            }
            const artists = result.data.singer.singerList;
            Metadata.set("album." + mid, { album_artist: Metadata.names((Array.isArray(artists) ? artists : []).map(artist => artist && artist.name)) });
            hostSucceeded++;
          });

          pendingMids = nextPendingMids;
          pendingAlbums = nextPendingAlbums;

          if (hostSucceeded > 0) {
            totalSucceeded += hostSucceeded;
            if (!pendingMids.length && !pendingAlbums.length) {
              Metadata.set("channel", channel, METADATA_HOST_TTL);
              return true;
            }
          } else {
            lastError = new Error("QQ metadata response rejected or incomplete");
          }
        } catch (err) {
          lastError = err;
        }
      }

      if (totalSucceeded > 0) return true;
      if (lastError) throw lastError;
      return false;
    });
  }
  songs.forEach(song => {
    Metadata.apply(song, Metadata.get("song." + songKey(song)), request.separator);
    Metadata.apply(song, Metadata.get("album." + albumKey(song)), request.separator);
  });
  return songs;
}
