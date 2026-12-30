# Lyrico 插件

[Lyrico](https://github.com/Replica0110/Lyrico) 的搜索源插件集合，提供歌曲信息、歌词和封面。

## 订阅链接

```text
https://github.com/Replica0110/Lyrico-Plugins/releases/latest/download/catalog.json
```

进入插件管理页，点击右上角“＋” → **在线订阅**，粘贴链接，获取列表后选择插件安装。

更新时，在同一菜单点击**检查更新**，再点击插件条目上的更新按钮。

## 可用插件

| 插件 | 歌曲信息 | 歌词 | 封面 |
| --- | --- | --- | --- |
| 网易云音乐 | ✓ | ✓ | ✓ |
| QQ 音乐 | ✓ | ✓ | ✓ |
| 酷狗音乐 | ✓ | ✓ | ✓ |
| 酷我音乐 | ✓ | ✓ | ✓ |
| 汽水音乐 | ✓ | ✓ | ✓ |
| Apple Music | ✓ | ✓ | ✓ |
| MusicBrainz | ✓ | — | ✓ |
| LrcShare | ✓ | ✓ | ✓ |
| LRCLIB | ✓ | ✓ | — |
| Musixmatch | ✓ | ✓ | ✓ |
| AMLL | ✓ | ✓ | — |
| Unison | ✓ | ✓ | — |
| SimpMusic | ✓ | ✓ | — |
| LunaBeat | ✓ | ✓ | — |
| lrc.red | ✓ | ✓ | ✓ |
| PetitLyrics | — | ✓ | — |
| Spotify | ✓ | ✓ | ✓ |
| Discogs | ✓ | — | ✓ |
| Deezer | ✓ | ✓ | ✓ |
| StreetVoice | ✓ | ✓ | ✓ |
| COV (MusicHoarders) | — | — | ✓ |

## 本地导入

从 [Releases](https://github.com/Replica0110/Lyrico-Plugins/releases/latest) 下载 ZIP，在插件管理页选择**本地导入**。

单插件包用于安装指定插件；`Lyrico-Plugins.zip` 可一次导入全部插件。

使用问题见 [使用说明](https://replica0110.github.io/Lyrico/plugins/using.html)，异常请通过 [Issues](https://github.com/Replica0110/Lyrico-Plugins/issues) 反馈。

## QQ 音乐搜索接口：限流分析与规避（v0.6.7）

### 现象

匿名搜索时 `desktop-ag1` / `desktop-signed` 会一起返回 `req_0.code=2001`，插件只能掉到 2–4 秒的 `client` 路线，表现为「时不时卡一下」「切歌后搜不出结果」。

### 实测（同一出口 IP、`uin:"0"`、keyword=周杰伦、每页 20 首）

| 路线 | 端点 / 形态 | 实测结果 |
| --- | --- | --- |
| desktop-ag1 | `u.y.qq.com/cgi-bin/musics.fcg?encoding=ag-1&sign=zzc…`（AES-128-GCM 请求体） | 200，`root=0 req0=0`，20 首，响应 103 KB，21 字节 XOR 解密正常 |
| desktop-signed | `u.y.qq.com/cgi-bin/musics.fcg?sign=zzc…` | 200，400–700 ms，`req0=0` 20 首 |
| desktop-uy | `u.y.qq.com/cgi-bin/musicu.fcg`（无签名） | 前 3 次成功，第 4 次起 `req0=2001` |
| lite-uy | 同端点 + lite comm（`v=1003006`） | 4/4 全部 `req0=2001`（已失效） |
| desktop-shu6 | `shu6.y.qq.com/cgi-bin/musicu.fcg` | TLS 握手超时，约 7 s 才失败 |
| client | `shc.y.qq.com/soso/fcgi-bin/client_search_cp?new_json=1` | 1.3–4.4 s，`code=0`，连发 5/5 稳定 |
| web | `c.y.qq.com/soso/fcgi-bin/search_for_qq_cp` | HTTP 500（已失效） |
| metadata | `musicu.fcg` 批量详情 `s0..a0` | 507 ms 可用，但与搜索共用同一限流桶 |

### 结论

1. `req_0.code=2001` 是**匿名（`uin:"0"`）短窗口配额**：实测约「3 次突发 + 之后每分钟放行 1 个请求」，并按网关节点抖动。`sign` / `ag-1` 只影响触发快慢，一旦触发就是 IP 级共享，`ag1`、`signed` 会一起 2001。
2. `sign` 确实被校验：换成错误的 `zzc0000000000000` 会得到 HTTP 200 空 body。
3. 恢复不是干净的 2 分钟窗口。每 20 s 探测一次得到：`20s 2001 → 40s OK → 61s 2001 → 81s 2001 → 102s OK → 122s 2001 → 142s 2001 → 163s OK`。
4. 旧版把「一次 2001 拿去重试 + 7 条路线顺着打一遍」，会立刻把配额打穿、冷却更长；`shu6`（TLS 超时）、`lite-uy`（永远 2001）、`web`（500）三条死路还在白烧时间与配额。
5. `metadata` 详情走无签名 `musicu.fcg`，和搜索共用同一配额桶；改用 `musics.fcg?sign=zzc…` 同样可用（实测 200，`s0=0` 带 `data.info`）。

### v0.6.7 的规避策略

- **路线收敛**：`desktop-ag1 → desktop-signed → client → web`，删除 `desktop-uy` / `lite-uy` / `desktop-shu6`。
- **全局 2001 冷却**：`req_0.code` 或 root 级 `code` 为 2001 立即进入冷却（60 s 起、逐次翻倍、上限 3 分钟）；冷却期内只走 `client`，且不发 metadata 请求；2001 不再重试，一次就切下一档。
- **搜索结果缓存 60 s**：key 为 `uin.pageSize.page.keyword`（内存 + `Platform.cache`），翻页回退、重复搜索、封面搜索全部复用，不再重复消耗配额。
- **metadata 走签名通道**：优先 `musics.fcg?sign=zzc…`，再退 `musicu.fcg`；冷却期内跳过网络、只应用已缓存字段。
- **可选登录态**：新增 `cookie` 配置（含 `uin` / `qm_keyst`），`comm.uin` 改用真实 uin 并带 `Cookie`，配额明显高于匿名；留空则保持原匿名行为。
- **ag-1 响应解析加固**：明文 / base64 / XOR 密文三种形态依次尝试，解密异常不再吞掉服务端返回的明文错误 JSON。

### v0.6.8 的性能调整

- **默认封面尺寸 1200 → 500**：`y.gtimg.cn` 实测 R1200=373 KB / R800=194 KB / R500=92 KB / R300=40 KB；真机日志里 259 条 `y.gtimg.cn` 请求全部是 `R1200x1200` 且被大量取消，单张最长挂 15.9 s。一屏 20 首光封面就接近 7.5 MB。
- **搜索超时收紧**：`musics.fcg`（ag1 / signed）改为 connect 1500 ms / read 2500 ms（实测 300–700 ms），超时能更快暴露，不再白等 5 s 才降级。
- **6 秒总预算**：前面路线累计耗时超过 6 s 后跳过剩余的 musicu / web 路线，直接走 client。
- **降级路径不再叠加 metadata**：走 client / web 时跳过详情请求（省约 500 ms），先把结果给出去；详情请求仍走签名通道，冷却期照旧跳过。

### v0.6.9 的耗时埋点

- 每次成功搜索记录一条 `QQ search ok route=… searchMs=… metadataMs=… totalMs=… songs=…`（WARNING/PLUGIN 级别，日志导出可见），用于把「搜索 / 详情补全 / 解析」三段耗时分开。
- 命中结果缓存时记录 debug `QQ search cache-hit elapsedMs=… songs=…`。
- 60 s 结果缓存改为纯内存，省掉每次搜索的 `JSON.stringify` 与一次 `Platform.cache` 写入。

### v0.6.10 的空结果短路

真机日志（0.6.8）里出现过一次 `search returned empty elapsedMs=3743 reasons=desktop-ag1:empty,desktop-signed:empty,client:empty,web:err=...`：空关键词 / 翻过尾页时 QQ 三条搜索后端都返回 `code=0` + 空列表，插件却把 4 条路线全跑了一遍，白花 3.7 s。沙箱复现：空关键词、空白关键词、`page=60` 都是 `code=0 songs=0`，而乱码关键词仍返回 20 首，说明「空」就是查询本身没有结果。

- 空关键词（含纯空白）直接返回，不发任何请求。
- musicu 路线返回「非 2001 的空结果」后跳过剩余的 musicu 路线（`skip-empty`），只再试一次 client。
- client 正常返回空列表即结束（web 实测恒 500，不再打）。
- 空结果负缓存 30 s，翻到空页 / 重复空查询不再重复请求 4 条路线。

### v0.6.11 默认关闭元数据补全

Lyrico 宿主会把插件设置项弹回 `defaultValue`（改了「补全元数据」/「封面大小」后自动恢复），插件侧无法保存用户选择。因此把最快档直接写成默认值：

- `metadata_details` 默认 `false`，且插件里改成「只有显式 `true` 才补全」，空配置/默认配置下搜索不再串行等一下详情请求（真机实测省 0.17–0.45 s，总耗时 0.55–0.80 s → 约 0.38–0.54 s）。
- `cover_size` 默认 `500`（沿用 v0.6.8）。

### v0.6.12 冷却期恢复探测 + client 提速

真机 0.6.11 日志：前 3 次都是 `desktop-ag1` 266–410ms（metadataMs=0），第 4 次又撞 `req_0.code=2001`，之后两次都落到 `client`，各 3.3s。匿名配额约 3 次/窗口，这个改不掉，但可以缩短「冷却期」的代价：

- **冷却期内不再跳过 ag1 探测**：2001 失败只要 ~170ms，配额一恢复下次搜索立刻回到 266ms 快路径，不用等整个冷却窗口；同一次搜索内命中 2001 后仍跳过 `desktop-signed`（`skip-quota`）。
- **client 提速**：`client_search_cp` 去掉 `aggr=1`（实测中位 3.09s → 2.32s）。
- **结果缓存 60s → 300s**：重复查同一个词/翻页不再重复消耗配额。

### v0.6.13 设置保存排查

Lyrico 1.9.0 的插件设置页（Miuix / Salt 两种 UI 都一样）**没有自动保存**：改完必须点右上角的 ✓ 图标，看到「已保存」提示才写入 DataStore；直接返回会丢弃改动，再进设置就恢复成旧值。另外 `cover_size` 之前带 `required: true`，一旦存量配置里 `cover_size` 是空串，`save()` 的必填校验会直接 return、静默不保存（其它开关也就一起改了没用）。

- 去掉 `cover_size` 的 `required: true`，消除必填校验拦截保存的可能。
- 改设置流程：插件管理 → QQ 音乐 → 改开关/下拉 → 点右上角 ✓ → 看到「已保存」再返回。

### v0.6.14 登录 Cookie 与自动续期

**怎么拿 Cookie**

1. 手机或电脑浏览器登录 <https://y.qq.com>（QQ / 微信扫码均可）。
2. 取 Cookie：电脑浏览器按 F12 → Network → 点任意一个请求 → Request Headers → 复制整行 `Cookie:` 的内容；手机浏览器可用带「查看 Cookie」的浏览器（Kiwi / Yandex / Via 之类）或抓包工具看 `y.qq.com` 请求头。
3. 这个插件只需要两个字段：`uin`（形如 `uin=o0123456789`）和 `qm_keyst`（等价于 `qqmusic_key`），整行 Cookie 直接粘贴进去也可以。
4. 插件设置 → Cookie → 点右上角 ✓ 保存（先确认日志里有 `version=0.6.14(27)`）。

**自动刷新（滑动续期）**

有 cookie 且能解析出 `uin` + `qm_keyst` 时，每次搜索前会检查是否该刷新：

- 调用 `u6.y.qq.com/cgi-bin/musics.fcg?sign=<zzc 签名>`，`{"req1":{"module":"QQConnectLogin.LoginServer","method":"QQLogin","param":{"expired_in":7776000,"musicid":uin,"musickey":当前 key}}}`，带 Cookie。
- 成功返回 `req1.data.musickey` 就是新 key：写进 `Platform.cache`（`qq.session.v1`，7 天）并替换请求里 cookie 的 `qm_keyst` / `qqmusic_key`；设置面板里存不住也能续。
- 24 小时节流一次，失败 1 小时后重试，失败只打 debug 日志，不影响搜索。
- 已验证的部分：`u6.y.qq.com` 接受本插件现有的 zzc 签名（用假凭据请求返回 `req1.code=10006`，不是签名错误）；真实账号的端到端续期没有实测（沙箱没有可用 cookie）。

### v0.6.15 设置生效诊断

`search ok` 日志追加一段配置摘要 `cfg=md:<0/1>,cover:<尺寸>,cookie:<0/1>`（不打印 cookie 内容），用来区分「宿主没存住设置」和「存住了但没传给插件」：

- `metadata_details` 的开启判定放宽到 `true` / `"true"` / `"1"` / `"on"`。
- 例如在设置里打开「补全元数据」点右上角 ✓ 保存后，搜索日志仍显示 `cfg=md:0,...`，就说明是 Lyrico 的 DataStore 没存住；显示 `cfg=md:1` 说明插件这边已生效。

### v0.6.16 Cookie 状态日志

- 配置了 Cookie 后打一条 `QQ session cookie uin=01*** key=lenNN cookieLen=NNN ready|incomplete`（只摘要，不打印凭据），能直接看出是没传进来、缺 `qm_keyst`，还是解析好了。
- 刷新失败/异常从 debug 提为 warn：`session refresh failed code=…` / `session refresh error: …`，日志导出里可见。

### v0.6.18 路线顺序按压测结果调整

每条路线 300 次（带 Cookie、并发 6）的结果：

| 路线 | 成功 | p50 | 结论 |
| --- | --- | --- | --- |
| desktop-signed | 300/300 | 451ms | 最快最稳 → 主路线 |
| desktop-ag1 | 300/300 | 541ms | JS 端 AES-GCM 有开销 → 次选 |
| web | 294/300（6×HTTP500） | 423ms | 之前误判为死路，其实比 client 快 4 倍 |
| client | 300/300 | 1701ms | 慢但稳 → 最后兜底 |
| desktop-uy | 300/300 | 458ms | 不用（与 signed 同后端，无签名在限流期会被打） |
| lite-uy | 0/300（全 2001） | — | 已删除 |
| desktop-shu6 | 6/12（4 超时 2 错） | 5703ms | 已删除 |

新顺序 `desktop-signed → desktop-ag1 → web → client`；`web` 正常返回空列表时也直接结束，不再继续打 `client`。

### v0.6.19 自动续期修好（musicid 要传数字）

根因：`QQConnectLogin.LoginServer / QQLogin` 的 `musicid` 必须是 JSON 数字。之前插件传的是字符串 `"3359691325"`，服务端一律回 `req1.code=10006`；改成 `Number(uin)` 后：

```
req1.code = 0
data.musickey      新 key（101 字符）
data.keyExpiresIn  259200（3 天）
data.expired_at    1803438719
新 key 搜索实测 root=0 req_0.code=0（旧 key 同时仍可用一段时间）
```

- 刷新时机：缓存里记的过期时间距今不足 24 小时才刷新（3 天有效期 → 大约每 2 天刷一次）。
- 成功后覆盖 `qm_keyst` / `qqmusic_key` 并写入 `Platform.cache`（`qq.session.v1`），插件后续请求自动使用新 key；失败 24 小时后再试。

### v0.6.20 超过 3 天不用也能续期（access_token + openid 兜底）

实测发现 `QQConnectLogin.LoginServer / QQLogin` 除了 `musickey`，也可以用 `access_token + openid` 换票（`musicid` 都传数字）：

| 参数 | req1.code |
| --- | --- |
| 坏 musickey / 不带 musickey | 1000 |
| musickey（有效） | 0，返回新 musickey（keyExpiresIn=259200，3 天） |
| access_token + openid | 0，返回新 musickey，并且刷新 access_token（expired_at 往后延） |
| access_token（不带 openid）/ refresh_token | 1000 |

所以停用超过 3 天、musickey 已过期时，只要 Cookie 里有 `psrf_qqaccess_token` + `psrf_qqopenid`（有效期约 60 天），仍能救回：

- 刷新请求现在同时携带 musickey + access_token + openid。
- 刷新后同步更新 `psrf_qqaccess_token`，缓存 60 天。
- 缓存里的 key 即使过了 `until` 也优先使用（比设置里那份更年轻）。

## 免责声明

本仓库插件仅用于个人学习与技术交流，禁止用于任何商业用途。插件仅在本地运行时调用第三方公开或非公开接口获取歌曲信息、歌词与封面，不存储、不分发任何资源，亦不提供音频播放与下载服务；所有内容版权归原平台及权利人所有。使用风险由使用者自行承担，如涉及侵权请通过 [Issues](https://github.com/Replica0110/Lyrico-Plugins/issues) 联系处理。

## 许可证

本仓库代码基于 [Apache License 2.0](./LICENSE) 开源。
