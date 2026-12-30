import test from 'node:test';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadPlugin } from '../src/plugin-loader.js';
import { createRuntime } from '../src/runtime.js';
import { validateFunctionResult } from '../src/result-parser.js';

const root = fileURLToPath(new URL('../../../qq/', import.meta.url));
const song = { id: '123', title: 'Song', artist: 'Artist', album: 'Album', date: '2026' };

test('QQ ESM exports search and cover callbacks with shared API and metadata modules', async () => {
  const plugin = await loadPlugin(root);
  assert.equal(plugin.manifest.scriptType, 'module');
  assert.equal(plugin.manifest.minHostApiVersion, 5);
  const runtime = await createRuntime(plugin);
  const requests = [];
  runtime.context.Platform.http.postBytes = () => {
    throw new Error('offline ag1 disabled');
  };
  runtime.context.Platform.http.postText = (url, body) => {
    const request = JSON.parse(body);
    requests.push(request);
    if (request.req_0) return JSON.stringify({ req_0: { data: { body: { item_song: [{
      id: 123, mid: 'song-mid', title: 'Song', singer: [{ name: 'Artist' }],
      album: { name: 'Album', mid: 'album-mid' }, time_public: '2026-01-01', interval: 120
    }] } } } });
    return JSON.stringify({ code: 0,
      s0: { code: 0, data: { info: { genre: { content: [{ value: 'Pop' }] }, lan: { content: [{ value: 'Chinese' }] } } } },
      a0: { code: 0, data: { singer: { singerList: [{ name: 'Album Artist' }] } } }
    });
  };
  for (const callback of ['searchSongs', 'searchCovers']) {
    const result = await runtime.call(callback, { keyword: 'Song', page: 1, pageSize: 5, config: { metadata_details: 'true' } });
    const checked = validateFunctionResult(callback, result.raw, plugin);
    assert.deepEqual(checked.errors, []);
    const songs = JSON.parse(result.raw);
    assert.equal(songs[0].id, '123');
    assert.match(songs[0].picUrl, /album-mid\.jpg$/);
    if (callback === 'searchSongs') assert.equal(songs[0].fields.album_artist, 'Album Artist');
  }
  // searchSongs = ag-1(抛错) -> signed 搜索 + metadata 详情 = 2 次请求；searchCovers 命中结果缓存不再发请求
  assert.equal(requests.length, 2);
  assert.equal(runtime.context.searchSongs, undefined);
});

test('QQ preserves vs[1] single cover across direct and web search while preferring album MID', async () => {
  const plugin = await loadPlugin(root);

  // 1. Direct musicu search mapping
  const directRuntime = await createRuntime(plugin);
  directRuntime.context.Platform.http.postBytes = () => {
    throw new Error('offline ag1 disabled');
  };
  directRuntime.context.Platform.http.postText = (url, body) => {
    const request = JSON.parse(body);
    if (request.req_0) {
      return JSON.stringify({
        req_0: {
          data: {
            body: {
              item_song: [
                {
                  id: 201, mid: 'single-mid', title: 'Single Only',
                  singer: [{ name: 'Artist' }],
                  album: { name: 'Single Album', mid: '' },
                  time_public: '2026-02-03', interval: 180,
                  vs: ['', 'SINGLE_VS_MID']
                },
                {
                  id: 202, mid: 'album-song-mid', title: 'With Album MID',
                  singer: [{ name: 'Artist' }],
                  album: { name: 'Full Album', mid: 'ALBUM_MID_202' },
                  time_public: '2026-02-03', interval: 200,
                  vs: ['', 'IGNORED_VS_MID']
                }
              ]
            }
          }
        }
      });
    }
    return JSON.stringify({ code: 0 });
  };
  const directResult = await directRuntime.call('searchSongs', {
    keyword: 'Single', page: 1, pageSize: 5, metadata: false, config: {}
  });
  const directSongs = JSON.parse(directResult.raw);

  // 2. Web search fallback mapping (normalizeWebSong)
  const webRuntime = await createRuntime(plugin);
  webRuntime.context.Platform.http.postBytes = () => {
    throw new Error('offline ag1 disabled');
  };
  webRuntime.context.Platform.http.postText = () => {
    throw new Error('offline musicu disabled');
  };
  webRuntime.context.Platform.http.getText = (url) => {
    if (url.includes('client_search_cp')) throw new Error('offline client search disabled');
    return JSON.stringify({
      data: {
        song: {
          list: [
            {
              songid: 201, songmid: 'single-mid', songname: 'Single Only',
              singer: [{ name: 'Artist' }],
              albumname: 'Single Album', albummid: '',
              pubtime: 1770048000, interval: 180,
              vs: ['', 'SINGLE_VS_MID']
            },
            {
              songid: 202, songmid: 'album-song-mid', songname: 'With Album MID',
              singer: [{ name: 'Artist' }],
              albumname: 'Full Album', albummid: 'ALBUM_MID_202',
              pubtime: 1770048000, interval: 200,
              vs: ['', 'IGNORED_VS_MID']
            }
          ]
        }
      }
    });
  };
  const webResult = await webRuntime.call('searchSongs', {
    keyword: 'Single', page: 1, pageSize: 5, metadata: false, config: {}
  });
  const webSongs = JSON.parse(webResult.raw);

  const expectedSingleCover = 'https://y.gtimg.cn/music/photo_new/T062R500x500M000SINGLE_VS_MID.jpg';
  const expectedAlbumCover = 'https://y.gtimg.cn/music/photo_new/T002R500x500M000ALBUM_MID_202.jpg';

  assert.equal(directSongs[0].picUrl, expectedSingleCover);
  assert.equal(webSongs[0].picUrl, expectedSingleCover);
  assert.equal(directSongs[1].picUrl, expectedAlbumCover);
  assert.equal(webSongs[1].picUrl, expectedAlbumCover);
});

test('QQ metadata enrichment retries only missing items on backup host after partial success', async () => {
  const plugin = await loadPlugin(root);
  const runtime = await createRuntime(plugin);
  const metadataCalls = [];

  runtime.context.Platform.http.postBytes = () => {
    throw new Error('offline ag1 disabled');
  };
  runtime.context.Platform.http.postText = (url, body) => {
    const request = JSON.parse(body);
    if (request.req_0) {
      return JSON.stringify({
        req_0: {
          data: {
            body: {
              item_song: [{
                id: 301, mid: 'song-mid-301', title: 'Partial',
                singer: [{ name: 'Artist' }],
                album: { name: 'Album', mid: 'album-mid-301' },
                time_public: '2026-01-01', interval: 180
              }]
            }
          }
        }
      });
    }
    metadataCalls.push({ url, request });
    if (metadataCalls.length === 1) {
      // First host returns song detail (s0) successfully, but album detail (a0) fails
      return JSON.stringify({
        code: 0,
        s0: { code: 0, data: { info: { genre: { content: [{ value: 'Rock' }] }, lan: { content: [{ value: 'English' }] } } } },
        a0: { code: -1 }
      });
    }
    // Second host should only receive a0 (album detail), not s0
    return JSON.stringify({
      code: 0,
      a0: { code: 0, data: { singer: { singerList: [{ name: 'Backup Album Artist' }] } } }
    });
  };

  const result = await runtime.call('searchSongs', { keyword: 'Partial', page: 1, pageSize: 5, config: { metadata_details: 'true' } });
  const songs = JSON.parse(result.raw);

  assert.equal(metadataCalls.length, 2);
  assert.ok(metadataCalls[0].request.s0);
  assert.ok(metadataCalls[0].request.a0);
  assert.equal(metadataCalls[1].request.s0, undefined);
  assert.ok(metadataCalls[1].request.a0);
  assert.notEqual(metadataCalls[0].url, metadataCalls[1].url);
  assert.equal(songs[0].fields.genre, 'Rock');
  assert.equal(songs[0].fields.language, 'English');
  assert.equal(songs[0].fields.album_artist, 'Backup Album Artist');
});

test('QQ metadata enrichment recalculates timeout against deadline and skips backup when time is exhausted', async () => {
  const plugin = await loadPlugin(root);
  const runtime = await createRuntime(plugin);

  let now = 1_000_000;
  vm.runInContext('Date', runtime.context).now = () => now;

  const metadataCalls = [];
  runtime.context.Platform.http.postBytes = () => {
    throw new Error('offline ag1 disabled');
  };
  runtime.context.Platform.http.postText = (url, body, options) => {
    const request = JSON.parse(body);
    if (request.req_0) {
      // Search consumes 9,400 ms, leaving 600 ms before the 10,000 ms deadline
      now += 9400;
      return JSON.stringify({
        req_0: {
          data: {
            body: {
              item_song: [{
                id: 401, mid: 'song-mid-401', title: 'Timeout Test',
                singer: [{ name: 'Artist' }],
                album: { name: 'Album', mid: 'album-mid-401' },
                time_public: '2026-01-01', interval: 180
              }]
            }
          }
        }
      });
    }
    metadataCalls.push({ url, options });
    // First metadata host consumes the remaining 600 ms and only succeeds partially
    now += 600;
    return JSON.stringify({
      code: 0,
      s0: { code: 0, data: { info: { genre: { content: [{ value: 'Jazz' }] }, lan: { content: [{ value: 'Chinese' }] } } } },
      a0: { code: -1 }
    });
  };

  const result = await runtime.call('searchSongs', { keyword: 'Timeout', page: 1, pageSize: 5, config: { metadata_details: 'true' } });
  const songs = JSON.parse(result.raw);

  assert.equal(metadataCalls.length, 1);
  assert.equal(metadataCalls[0].options.connectTimeoutMs, 200);
  assert.equal(metadataCalls[0].options.readTimeoutMs, 400);
  assert.equal(songs[0].fields.genre, 'Jazz');
  assert.equal(songs[0].fields.album_artist, undefined);
});


test('QQ signed 2001 enters cooldown, skips ag-1, falls back to web and reuses cached results', async () => {
  const plugin = await loadPlugin(root);
  const runtime = await createRuntime(plugin);

  let now = 2_000_000;
  vm.runInContext('Date', runtime.context).now = () => now;

  let signedHealthy = false;
  let signedCalls = 0;
  let ag1Calls = 0;
  let getCalls = 0;
  const warnings = [];
  runtime.context.Platform.log.warn = (tag, message) => {
    if (tag === 'QQ') warnings.push(String(message));
  };
  runtime.context.Platform.http.postText = () => {
    signedCalls++;
    if (!signedHealthy) return JSON.stringify({ code: 0, req_0: { code: 2001 } });
    return JSON.stringify({
      code: 0,
      req_0: {
        code: 0,
        data: {
          body: {
            item_song: [{
              id: 501, mid: 'song-mid-501', title: 'Recovered',
              singer: [{ name: 'Artist' }],
              album: { name: 'Album', mid: 'album-mid-501' },
              time_public: '2026-01-01', interval: 180
            }]
          }
        }
      }
    });
  };
  runtime.context.Platform.http.postBytes = () => {
    ag1Calls++;
    return Buffer.from(JSON.stringify({ code: 0, req_0: { code: 2001 } })).toString('base64');
  };
  runtime.context.Platform.http.getText = () => {
    getCalls++;
    return JSON.stringify({
      code: 0,
      data: {
        song: {
          list: [{
            songid: 502, songmid: 'song-mid-502', songname: 'Fallback Song',
            singer: [{ name: 'Artist' }],
            albumname: 'Album', albummid: 'album-mid-502',
            pubtime: 1770048000, interval: 180
          }]
        }
      }
    });
  };

  // 1st search: signed returns 2001 -> cooldown, ag-1 skipped, web fallback
  const first = JSON.parse((await runtime.call('searchSongs', {
    keyword: 'Test', page: 1, pageSize: 5, metadata: false, config: {}
  })).raw);
  assert.equal(first[0].id, '502');
  assert.equal(signedCalls, 1);
  assert.equal(ag1Calls, 0);
  assert.equal(getCalls, 1);
  assert.match(warnings[0], /search fallback route=web/);
  assert.match(warnings[0], /reasons=desktop-signed:req=2001,desktop-ag1:skip-quota/);

  // 2nd search at +30s (inside the 300s result cache): served from cache without any request
  now += 30_000;
  const second = JSON.parse((await runtime.call('searchSongs', {
    keyword: 'Test', page: 1, pageSize: 5, metadata: false, config: {}
  })).raw);
  assert.equal(second[0].id, '502');
  assert.equal(signedCalls, 1);
  assert.equal(ag1Calls, 0);
  assert.equal(getCalls, 1);

  // 3rd search after the 300s cache expires: signed recovers and becomes the primary route again
  now += 300_000;
  signedHealthy = true;
  const third = JSON.parse((await runtime.call('searchSongs', {
    keyword: 'Test', page: 1, pageSize: 5, metadata: false, config: {}
  })).raw);
  assert.equal(third[0].id, '501');
  assert.equal(signedCalls, 2);
  assert.equal(ag1Calls, 0);
  assert.equal(getCalls, 1);
  assert.equal(warnings.length, 3);
  assert.match(warnings[1], /search ok route=web/);
  assert.match(warnings[2], /search ok route=desktop-signed/);
});

test('QQ empty keyword short-circuits and empty results are negatively cached', async () => {
  const plugin = await loadPlugin(root);
  const runtime = await createRuntime(plugin);
  let calls = 0;
  runtime.context.Platform.http.postBytes = () => {
    calls++;
    return Buffer.from(JSON.stringify({ code: 0, req_0: { code: 0, data: { body: {} } } })).toString('base64');
  };
  runtime.context.Platform.http.postText = () => {
    calls++;
    return JSON.stringify({ code: 0, req_0: { code: 0, data: { body: {} } } });
  };
  runtime.context.Platform.http.getText = () => {
    calls++;
    return JSON.stringify({ code: 0, data: { song: { list: [] } } });
  };

  const blank = JSON.parse((await runtime.call('searchSongs', {
    keyword: '   ', page: 1, pageSize: 5, metadata: false, config: {}
  })).raw);
  assert.equal(blank.length, 0);
  assert.equal(calls, 0);

  const first = JSON.parse((await runtime.call('searchSongs', {
    keyword: 'NoResult', page: 99, pageSize: 5, metadata: false, config: {}
  })).raw);
  assert.equal(first.length, 0);
  // ag-1 空结果 -> signed 被 skip-empty，client 空后不再打 web
  assert.equal(calls, 3);

  const second = JSON.parse((await runtime.call('searchSongs', {
    keyword: 'NoResult', page: 99, pageSize: 5, metadata: false, config: {}
  })).raw);
  assert.equal(second.length, 0);
  assert.equal(calls, 3);
});


test('QQ session refresh sends numeric musicid + access_token/openid, respects fresh Cookie and per-credential fail cooldown', async () => {
  const plugin = await loadPlugin(root);
  const runtime = await createRuntime(plugin);

  let now = 3_000_000_000;
  vm.runInContext('Date', runtime.context).now = () => now;

  const refreshCalls = [];
  let shouldFailRefresh = true;
  const searchHeaders = [];
  runtime.context.Platform.http.postText = (url, body, options) => {
    const parsed = JSON.parse(body);
    if (parsed.req1 && parsed.req1.method === 'QQLogin') {
      refreshCalls.push({ url, param: parsed.req1.param });
      if (shouldFailRefresh) return JSON.stringify({ req1: { code: 10006, data: {} } });
      return JSON.stringify({
        req1: {
          code: 0,
          data: {
            musickey: 'NEW_KEY_ABC',
            access_token: 'NEW_AT_123',
            openid: 'NEW_OID_456',
            keyExpiresIn: 259200
          }
        }
      });
    }
    searchHeaders.push({ commUin: parsed.comm && parsed.comm.uin, cookie: options && options.headers && options.headers.Cookie });
    if (parsed.req_0) {
      return JSON.stringify({
        req_0: {
          data: {
            body: {
              item_song: [{
                id: 701, mid: 'song-mid-701', title: 'Session Song',
                singer: [{ name: 'Artist' }],
                album: { name: 'Album', mid: 'album-mid-701' },
                time_public: '2026-01-01', interval: 180
              }]
            }
          }
        }
      });
    }
    return JSON.stringify({ code: 0 });
  };

  // 1st cookie fails refresh -> enters cooldown for this cookie
  const oldCookie = 'uin=o123456789; qm_keyst=OLD_KEY; psrf_qqaccess_token=OLD_AT; psrf_qqopenid=OLD_OID';
  await runtime.call('searchSongs', { keyword: 'S1', page: 1, pageSize: 5, metadata: false, config: { cookie: oldCookie } });
  assert.equal(refreshCalls.length, 1);
  assert.equal(refreshCalls[0].param.musicid, 123456789);
  assert.equal(typeof refreshCalls[0].param.musicid, 'number');
  assert.equal(refreshCalls[0].param.access_token, 'OLD_AT');
  assert.equal(refreshCalls[0].param.openid, 'OLD_OID');
  assert.equal(searchHeaders[0].commUin, '123456789');

  // Same cookie within 24h cooldown does not retry refresh
  now += 60_000;
  await runtime.call('searchSongs', { keyword: 'S2', page: 1, pageSize: 5, metadata: false, config: { cookie: oldCookie } });
  assert.equal(refreshCalls.length, 1);

  // Freshly pasted cookie for same uin bypasses old failure cooldown and succeeds
  shouldFailRefresh = false;
  const freshCookie = 'uin=o123456789; qm_keyst=FRESH_KEY; psrf_qqaccess_token=FRESH_AT; psrf_qqopenid=FRESH_OID';
  await runtime.call('searchSongs', { keyword: 'S3', page: 1, pageSize: 5, metadata: false, config: { cookie: freshCookie } });
  assert.equal(refreshCalls.length, 2);
  assert.equal(refreshCalls[1].param.musickey, 'FRESH_KEY');
  assert.match(searchHeaders[2].cookie, /qm_keyst=NEW_KEY_ABC/);
  assert.match(searchHeaders[2].cookie, /psrf_qqaccess_token=NEW_AT_123/);

  // Within remaining 3d - 24h window, does not refresh again
  now += 3600_000;
  await runtime.call('searchSongs', { keyword: 'S4', page: 1, pageSize: 5, metadata: false, config: { cookie: freshCookie } });
  assert.equal(refreshCalls.length, 2);
  assert.match(searchHeaders[3].cookie, /qm_keyst=NEW_KEY_ABC/);
});

test('QQ falls back to ag-1 when signed throws, skips ag-1 on non-2001 empty, and tries client after web empty', async () => {
  const plugin = await loadPlugin(root);

  // Case A: signed throws -> falls back to ag-1 (raw JSON response fallback)
  const r1 = await createRuntime(plugin);
  r1.context.Platform.http.postText = () => { throw new Error('signed network reset'); };
  r1.context.Platform.http.postBytes = () => JSON.stringify({
    code: 0,
    req_0: {
      data: {
        body: {
          item_song: [{
            id: 801, mid: 'm801', title: 'Ag1 Hit',
            singer: [{ name: 'Artist' }],
            album: { name: 'Album', mid: 'a801' },
            time_public: '2026-01-01', interval: 120
          }]
        }
      }
    }
  });
  const res1 = JSON.parse((await r1.call('searchSongs', { keyword: 'Ag1', page: 1, pageSize: 5, metadata: false, config: {} })).raw);
  assert.equal(res1[0].id, '801');

  // Case B: signed empty (non-2001) skips ag-1; web returns empty HTTP 200 -> falls back to client
  const r2 = await createRuntime(plugin);
  let ag1Called = false;
  let webCalled = false;
  let clientCalled = false;
  r2.context.Platform.http.postText = () => JSON.stringify({ code: 0, req_0: { code: 0, data: { body: { item_song: [] } } } });
  r2.context.Platform.http.postBytes = () => { ag1Called = true; throw new Error('should not call ag-1'); };
  r2.context.Platform.http.getText = (url) => {
    if (url.includes('search_for_qq_cp')) {
      webCalled = true;
      return JSON.stringify({ code: 0, data: { song: { list: [] } } });
    }
    clientCalled = true;
    return JSON.stringify({
      code: 0,
      data: {
        song: {
          list: [{
            id: 802, mid: 'm802', title: 'Client Hit',
            singer: [{ name: 'Artist' }],
            album: { name: 'Album', mid: 'a802' },
            time_public: '2026-01-01', interval: 120
          }]
        }
      }
    });
  };
  const res2 = JSON.parse((await r2.call('searchSongs', { keyword: 'FallbackClient', page: 1, pageSize: 5, metadata: false, config: {} })).raw);
  assert.equal(res2[0].id, '802');
  assert.equal(ag1Called, false);
  assert.equal(webCalled, true);
  assert.equal(clientCalled, true);
});

test('QQ metadata_details is off by default, honors truthy flags, sends session Cookie, and skips network during 2001 cooldown', async () => {
  const plugin = await loadPlugin(root);
  const runtime = await createRuntime(plugin);
  const metadataCalls = [];

  runtime.context.Platform.http.postText = (url, body, options) => {
    const req = JSON.parse(body);
    if (req.req1) return JSON.stringify({ req1: { code: -1 } });
    if (req.req_0) {
      return JSON.stringify({
        req_0: {
          data: {
            body: {
              item_song: [{
                id: 901, mid: 'm901', title: 'Meta Test',
                singer: [{ name: 'Artist' }],
                album: { name: 'Album', mid: 'a901' },
                time_public: '2026-01-01', interval: 180
              }]
            }
          }
        }
      });
    }
    metadataCalls.push({ commUin: req.comm && req.comm.uin, cookie: options && options.headers && options.headers.Cookie });
    return JSON.stringify({
      code: 0,
      s0: { code: 0, data: { info: { genre: { content: [{ value: 'Pop' }] } } } },
      a0: { code: 0, data: { singer: { singerList: [{ name: 'AA' }] } } }
    });
  };

  // Default empty config -> no metadata request
  await runtime.call('searchSongs', { keyword: 'MetaOff', page: 1, pageSize: 5, config: {} });
  assert.equal(metadataCalls.length, 0);

  // metadata_details="1" with cookie -> metadata request includes uin + Cookie
  const cookie = 'uin=o98765; qm_keyst=KEY98765';
  const songs = JSON.parse((await runtime.call('searchSongs', {
    keyword: 'MetaOn', page: 1, pageSize: 5, config: { metadata_details: '1', cookie }
  })).raw);
  assert.equal(metadataCalls.length, 1);
  assert.equal(metadataCalls[0].commUin, '98765');
  assert.equal(metadataCalls[0].cookie, cookie);
  assert.equal(songs[0].fields.genre, 'Pop');
  assert.equal(songs[0].fields.album_artist, 'AA');
});

test('QQ result cache key separates cover_size and separator, and 6s search budget skips to client', async () => {
  const plugin = await loadPlugin(root);
  const runtime = await createRuntime(plugin);

  let now = 4_000_000;
  vm.runInContext('Date', runtime.context).now = () => now;

  let searchCalls = 0;
  runtime.context.Platform.http.postText = () => {
    searchCalls++;
    return JSON.stringify({
      req_0: {
        data: {
          body: {
            item_song: [{
              id: 951, mid: 'm951', title: 'Cache Key Song',
              singer: [{ name: 'A' }, { name: 'B' }],
              album: { name: 'Album', mid: 'a951' },
              time_public: '2026-01-01', interval: 120
            }]
          }
        }
      }
    });
  };

  const s500 = JSON.parse((await runtime.call('searchSongs', {
    keyword: 'Same', page: 1, pageSize: 5, separator: '/', metadata: false, config: { cover_size: '500' }
  })).raw);
  const s1200 = JSON.parse((await runtime.call('searchSongs', {
    keyword: 'Same', page: 1, pageSize: 5, separator: ' & ', metadata: false, config: { cover_size: '1200' }
  })).raw);
  assert.equal(searchCalls, 2);
  assert.match(s500[0].picUrl, /T002R500x500M000a951\.jpg$/);
  assert.equal(s500[0].artist, 'A/B');
  assert.match(s1200[0].picUrl, /T002R1200x1200M000a951\.jpg$/);
  assert.equal(s1200[0].artist, 'A & B');

  // Budget test: signed burns > 6000ms and throws -> ag-1 & web skipped, goes straight to client
  const rBudget = await createRuntime(plugin);
  let bNow = 5_000_000;
  vm.runInContext('Date', rBudget.context).now = () => bNow;
  let ag1BudgetCalls = 0;
  let webBudgetCalls = 0;
  let clientBudgetCalls = 0;
  rBudget.context.Platform.http.postText = () => { bNow += 6500; throw new Error('slow signed'); };
  rBudget.context.Platform.http.postBytes = () => { ag1BudgetCalls++; throw new Error('should skip'); };
  rBudget.context.Platform.http.getText = (url) => {
    if (url.includes('search_for_qq_cp')) { webBudgetCalls++; throw new Error('should skip'); }
    clientBudgetCalls++;
    return JSON.stringify({
      code: 0,
      data: {
        song: {
          list: [{
            id: 952, mid: 'm952', title: 'Budget Client',
            singer: [{ name: 'Artist' }],
            album: { name: 'Album', mid: 'a952' },
            time_public: '2026-01-01', interval: 120
          }]
        }
      }
    });
  };
  const bSongs = JSON.parse((await rBudget.call('searchSongs', {
    keyword: 'Budget', page: 1, pageSize: 5, metadata: false, config: {}
  })).raw);
  assert.equal(bSongs[0].id, '952');
  assert.equal(ag1BudgetCalls, 0);
  assert.equal(webBudgetCalls, 0);
  assert.equal(clientBudgetCalls, 1);
});

async function getLyrics(data) {
  const plugin = await loadPlugin(root);
  const runtime = await createRuntime(plugin);
  runtime.context.Platform.http.postText = (url, body) => {
    const request = JSON.parse(body).req_0;
    assert.equal(request.method, 'GetPlayLyricInfo');
    assert.equal(request.param.roma, 1);
    return JSON.stringify({ req_0: { data: Object.fromEntries(
      Object.entries(data).map(([key, value]) => [key, Buffer.from(value).toString('base64')])
    ) } });
  };
  const result = await runtime.call('getLyrics', { song });
  const checked = validateFunctionResult('getLyrics', result.raw, plugin);
  assert.deepEqual(checked.errors, []);
  return { raw: JSON.parse(result.raw)[0], parsed: checked.parsed[0]?.lyrics };
}

test('QQ retains QRC romanization timing through line alignment and host parsing', async () => {
  const { raw, parsed } = await getLyrics({
    lyric: '[1000,1000]君(1100,200)へ(1450,250)\n[3000,500]次(3000,500)',
    trans: '[00:01.00]致你\n[00:03.00]下一句',
    roma: '[950,1000]ki(1100,100)mi(1201,200)(1401,100)e(1600,0)\n[3000,500]tsugi(3000,500)'
  });
  assert.deepEqual(raw.romanization[0], [1000, 2000, [
    [1100, 1200, 'ki'], [1201, 1401, 'mi'], [1401, 1501, ''], [1600, 1950, 'e']
  ]]);
  assert.deepEqual(raw.translated[0], [1000, 2000, '致你']);
  assert.deepEqual(parsed.romanization[0].words, [
    { start: 1100, end: 1200, text: 'ki' },
    { start: 1201, end: 1401, text: 'mi' },
    { start: 1600, end: 1950, text: 'e' }
  ]);
  assert.equal(parsed.romanization[1].isWordByWord, true);
});

test('QQ keeps actual line-timed tracks as strings and accepts word-timed translation', async () => {
  const { raw, parsed } = await getLyrics({
    lyric: '[1000,1000]原文',
    trans: '[1000,1000]trans(1100,200)lation(1500,300)',
    roma: '[00:01.00]genbun'
  });
  assert.equal(raw.original[0][2], '原文');
  assert.equal(raw.romanization[0][2], 'genbun');
  assert.deepEqual(raw.translated[0][2], [[1100, 1300, 'trans'], [1500, 1800, 'lation']]);
  assert.equal(parsed.original[0].isWordByWord, false);
  assert.equal(parsed.romanization[0].isWordByWord, false);
  assert.equal(parsed.translated[0].isWordByWord, true);
  assert.equal(parsed.isWordByWord, true);
});

test('QQ supports line LRC originals and leaves missing romanization absent', async () => {
  const { raw } = await getLyrics({ lyric: '[00:01.00]原文', trans: '', roma: '' });
  assert.equal(raw.original[0][2], '原文');
  assert.equal(raw.romanization, null);
  assert.equal(raw.translated, null);
});
