# 波点音乐 · Cloudy 音源插件

把[波点音乐](https://www.bodian.com/)接进 [Cloudy](https://github.com/nya-owo/cloudy)，同时保持对 MyGo Music 插件的兼容。本目录就是一个可直接安装的插件文件夹。

## 安装

1. 打开 Cloudy 的 **设置 › 插件 › 添加插件…**，选择本目录（`cloudy-bodian`）。
2. 在音源里选择「波点音乐」。想用它当主平台的话，在登录窗口登录后点「设为主平台」。
3. 插件也可以直接复制到 MyGo Music 的插件目录（Windows 为 `%APPDATA%\MyGo Music\plugins\bodian`）。

> 通过「添加插件…」重新安装本地插件会清空该插件已保存的登录凭据，需要重新扫码；已经装好后只想升级，直接替换已安装目录里的 `plugin.json` 与 `index.js` 后重启 Cloudy，会保留当前登录。

## 登录

在 **设置 › 插件 › 波点音乐** 里点登录，或在登录窗口左侧选「波点音乐」，用波点音乐 App 扫码并在手机上确认。

- 不登录也能用：搜索、排行榜、歌单广场、每日推荐（偶遇心动单曲）、旧版「猜你想听」场景电台、歌词、免费歌曲播放。
- 红心、我的歌单、收藏、评论、私人 FM 等需要登录。
- 波点的 token 绑定本机 `devid`，插件把 `devid` 存在自己的数据目录；会话（uid + token）优先存在 Cloudy 的钥匙串（`secrets` 服务）里，没有钥匙串或在 MyGo Music 中时退回插件存储。旧版本存在 `host.storage` 的会话会在首次读取时自动搬进钥匙串。
- 会话失效时会清掉登录、记录为「登录已失效」并通知 Cloudy 刷新账号。
- 每次登录成功、取消、失败与退出都会记下时间与结果，供插件设置页的「查看状态」按钮查看（不记录 Token）。

### Cloudy 版本要求

- **1.5.5-preview.5 及以上（推荐）**：新增多音源登录窗口与插件账号行，可直接在界面登录「波点音乐」并「设为主平台」。
- **1.5.5-preview.4 及更早**：还没有插件账号与多音源登录入口，无法从界面完成扫码登录、也不能设为非网易云主平台；请先升级 Cloudy。

## 登录与设备诊断

插件设置页有「登录与设备状态」按钮（`type: "action"`，对应导出的 `action`），点「查看状态」会显示：

- 账号：是否已登录与脱敏 UID（如 `68****68`）；
- 凭据：保存在 Cloudy 钥匙串（`secrets`）还是插件存储，未登录时显示未保存；
- 设备：`DEVID` 前 8 位及是否已持久化到插件数据目录（波点 token 与本机 `devid` 绑定）；
- 最近登录：上次登录成功 / 已取消 / 失败 / 已退出 / 登录已失效的时间与原因；
- 插件版本。

不会显示 Token 或完整 `devid`。

## 权限说明

- `permissions.network`：只申请 `bd-api.kuwo.cn`（接口）与 `mlyric.kuwo.cn`（歌词），没有通配域名；封面与音频由 Cloudy 自己加载，不需要额外权限或 `requestHeaders`。
- `cloudy.services`：`secrets`（把会话存进系统钥匙串，没有钥匙串时退回插件存储）与 `emit`（会话失效时通知 Cloudy 刷新账号）。
- `permissions.process`：无，插件不启动任何本机程序。

## 支持的功能

### Cloudy 扩展（`cloudy` 导出）

| 扩展 | 内容 |
| --- | --- |
| `discover` | 首页「每日推荐」「推荐歌单（宝藏歌单库）」「今日为你推荐」（波点精选歌单）。歌单分类筛选：`R&B/Soul`→R&B、`轻音乐`→纯音乐、`电子`→电音、`学习`、`运动` 直接命中波点分类；`华语` 等波点没有的分类自动按关键词搜歌单。另有：搜索联想（单曲/歌手/专辑/歌单四类）、风格推荐（把波点的流派/心情/场景等分类作为可选风格标签，按所选标签取歌）、排行榜（带前三首预览） |
| `radio` | 私人 FM：读波点的 `recommendList`，按页滚动、翻完回到第一页；心动模式：以当前歌曲拉相似歌曲，取不到时回到推荐流 |
| `library` | 主平台支持：我喜欢的音乐作为固定歌单排在最前；自建/收藏歌单；按 id 批量取歌曲；歌手页歌曲与专辑分页加载；关注歌手列表（尽力解析） |
| `threads` | 歌曲评论：精彩评论（`comments/v3/hot`）与最新评论（`comments/v3/new` 分页），发表、点赞、删除、评论数 |
| `download` | `download.stream`：按用户选择的音质返回下载地址，Cloudy 的下载按钮可用 |

### 音质（`qualities`）

| id | 显示 | 实际取流 |
| --- | --- | --- |
| `standard` | 标准 | 128 kbps MP3 |
| `high` | 高品 | 波点 hires 档（`br=20000`）：有 FLAC 给 FLAC，没有给 320k MP3，再没有退 128k MP3 |
| `lossless` | 无损 | 先要 FLAC（`br=2000`），没有再按 `20000`、`128` 退 |

取流会跳过加密/未知格式以及 `file://` 之类非 Web 地址；Cloudy 传入的 `avoid`（曾返回损坏文件的主机）也会被跳过并尝试下一档。

### MyGo Music 兼容导出

保留了原插件的全部导出：`signIn` / `signOut` / `account`、`search`、`suggest`、`home`、`browse`（歌单广场、分类、话题、音乐日历、听歌统计、最近播放、我的）、`stations` / `stationNext`、`playlists` / `playlist`、`liked` / `isLiked` / `like`、歌单增删改与收藏、`album` / `artist`、`comments` / `likeComment` / `postComment`、`lyrics`、`played`、`stream`。在 Cloudy 中，有 `discover` 扩展时首页改用 Cloudy 自己的页面，其余导出仍可被直接调用。

## 已知限制

- 波点的音质档位本身有限：有些歌在 hires 档只返回 128k MP3；具体以接口返回为准。
- 单张歌单最多读取 1000 首。
- **不支持拖拽调整歌单顺序**：`library.moveTracks` 返回 `unsupported`，Cloudy 会把顺序恢复并提示。波点排序接口的参数格式未验证，没有贸然实现。
- **历史日推**（`discover.historyDates` / `historyDaily`）波点不提供，返回空列表并在页面显示说明。
- 「不感兴趣」（`discover.dislike`）与私人 FM 的「不喜欢」（`radio.trash`）波点没有对应接口，调用无效果。
- 关注歌手列表（`library.followedArtists`）读取 `service/collect/7/list`，返回结构没有公开文档，插件会尽力兼容多种字段；取不到时列表为空。
- 删除评论使用 `comments/v3/remove`；参数格式按同一组评论接口推断，未登录状态无法实测，失败时 Cloudy 会显示接口错误。
- 场景电台「睡前」前几次连续请求可能返回相同歌曲（原插件已知的平台行为）。
- 插件运行在 moejs（不是浏览器/Node.js），协程会被 Cloudy 的调用超时中断：所有请求都接入了 Cloudy 传入的 `signal`，取消后 fetch 会立即中止。

## 开发与测试

```bash
node --check index.js   # 语法检查
node --test             # 离线测试（mock host 与 fetch）
```

- `index.js`：唯一的运行文件，不需要构建。
- `plugin.json`：清单，`cloudy` 段声明扩展、音质、服务（`secrets`、`emit`）。
- `locales/zh-CN.json`：界面文案的中文翻译（源码里写英文，用 `host.t()` 取译文）。
- `tests/`：Node 内置测试，覆盖原插件行为（搜索、歌单、评论、歌词、登录、取流阶梯、场景电台、音乐日历、最近播放等）以及 Cloudy 新扩展（首页/发现、分类、风格、建议、库、评论双列表、下载、`avoid`、取消信号、钥匙串会话迁移、状态诊断与登录记录等），共 127 项。

## 致谢与许可

- 核心协议实现移植自 [amqsy/mygo-music-bodian](https://github.com/amqsy/mygo-music-bodian)（MIT）。
- Cloudy 扩展按 [Cloudy 音源插件制作规范](https://github.com/nya-owo/cloudy-netease/blob/main/docs/plugins.zh-CN.md) 编写。
- 本项目以 MIT 许可发布，见 [LICENSE](./LICENSE)。
