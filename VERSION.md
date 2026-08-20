# 银龄知音 v1.2 · 社区活动数据系统（Phase 5）

- 版本代号：`银龄知音_v1.2_社区活动数据`
- 升级日期：2026-08-20
- 本版让社区活动**必须有真实、可追溯的数据源**：AI 只负责发现线索/筛选/推荐/解释，**不创造活动/时间/地点/报名方式**；新增 CloudBase `community_activities` 集合，admin 录入为主、AI 线索经子女核实（user_verified）为辅。

## ✅ Phase 5 核心变化

| 项 | 说明 |
|---|---|
| 新集合 `community_activities` | 三轴语义：`source_type(admin\|official\|user)` × `discovered_by(admin\|ai\|user)` × `verification_status(pending\|verified\|rejected)`；含 location 结构化（city/district/street，经纬度预留）、start/end_time、registration、last_verified_at、status |
| admin 录入 | `POST /api/community/admin` 必须带 `X-Admin-Key`（config.env `COMMUNITY_ADMIN_KEY`）；**服务端生成** source_type/discovered_by/verification_status/verified_by/verified_at/last_verified_at/status，客户端字段不可覆盖 |
| AI 线索 | `POST /api/community/clue` → `discovered_by=ai, source_type=user, verification_status=pending, status=draft`，**永不直接进老人端** |
| 子女端核实 | `GET /api/community/pending`（care_relationships 鉴权）+ `POST /api/community/verify`（confirm→verified+active 记 verified_by/verified_at；reject→rejected 永不展示） |
| 归属生命周期 | admin 录入强制无家庭归属；AI/user 线索带 `family_code`（待核实属家庭）；**confirm 后清空 `family_code/elder_id` 成为公共数据**（`verified_by` 保留核实人可追溯）；reject 保留 `family_code` 供追溯 |
| 老人端列表 | `GET /api/community?city=&district=&street=` 只返回 verified+active+未过期+地区匹配；无数据返回明确提示，**不 AI 编** |
| 过期机制 | `end_time` 早于现在 → 不显示为进行中；`last_verified_at` 超 30 天 → 「信息可能已过期，请先核实」灰条 |
| 前端老人端 | elder.html 活动区改 JS 渲染（`#commActivities`），空态/过期/stale/已核实(核实人/时间)展示；删除「即将上线」占位 |
| 前端子女端 | family.html 新增「待核实活动」区（`#famCommPending`）：文案「AI 从聊天中发现了一条可能的活动信息，尚未确认」+ 确认/拒绝按钮 |
| 不动 | Companion/Memory/Family Agent、ASR、TTS、音频存储、`community_places`（地图 POI 未引入） |

## ✅ Phase 5 测试（20/20）

| Case | 结果 |
|---|---|
| admin 无 key / 错 key → 403；正确 key → 成功且服务端字段不可覆盖 | ✅ |
| 老人端列表：只含 verified+active+未过期+本地区 | ✅ |
| 过期活动不显示；跨地区不混入 | ✅ |
| AI 线索 pending 不进老人端 | ✅ |
| 子女端待核实（care_relationships 鉴权，无权限 403） | ✅ |
| confirm → 老人端出现 + 核实人/时间；reject → 永不出现 | ✅ |
| 无数据 → 「暂时没有找到合适活动」 | ✅ |

- 前端 main.js/elder.html/family.html/style.css 改动；`node --check` 全过；页面 200
- 测试数据已清理（community_activities 归零）

## 🗓 真实社区活动录入（2026-08-20）

- 录入 **12 条**真实活动（`source_type=official`，均有 `source_url`），来源：上海市政府门户、石景山公共文化平台、金山/虹口政府网、南沙时间银行、深圳罕见病项目、浙江省人民医院社区健康教育课程表、成长苏州等
- 覆盖：北京石景山、上海普陀/金山、广州南沙、深圳龙岗、杭州拱墅/钱塘、苏州姑苏（**南京暂无合适公开数据**）
- 仅录入**未来时间**（8/20 之后）活动；活动集中 8/22–9/4，临近需按 `last_verified_at` 机制重新核实
- 说明：社区活动线上公开数据时效性强，线上可查的未来活动有限；建议持续从政府/文化平台公告收集更新

## ☁️ CloudBase 集合

- `community_activities`（新增，首次写入自动建）

---

# 银龄知音 v1.1 · 老人原声跨设备云存储（Phase 4B）

- 版本代号：`银龄知音_v1.1_原声云存储`
- 升级日期：2026-08-19
- 本版解决「原始音频跨设备存储 + 有权限播放」：老人录音 WAV 上传 **COS 私有桶**，CloudBase `audio_assets` 只存元数据（storage_path），播放经 `GET /api/audio` 按 `care_relationships.permissions.view_audio` 鉴权后返回**短时预签名 URL**。

## ✅ Phase 4B 核心变化

| 项 | 说明 |
|---|---|
| 独立 COS 子账号 | `yinling-zhuyin-cos`，仅 `name/cos:PutObject` + `name/cos:GetObject`，resource 限定 `{bucket}/audio/*`（最小权限，禁用 FullAccess） |
| 配置项 | config.env 新增 `COS_SECRET_ID/COS_SECRET_KEY/COS_BUCKET/COS_REGION`；`COS_ENGINE=mock/mock-fail` 调试开关 |
| 上传 | `save_audio_asset` 升级：COS 可用 → 对象 `audio/{family_code}/{asset_id}.wav`（storage=cloud）；失败 → 本地 `audio_assets/` fallback（storage=local），ASR 不失败 |
| 元数据 | `audio_assets` 新增 `storage_path`（COS 对象路径）、`storage`、`emotion`；**WAV 二进制不进文档库** |
| 播放鉴权 | 新增 `GET /api/audio?asset_id=&member_id=&caregiver_id=`：elder 本人放行；caregiver 必须 `view_audio` 关系（复用 `fam_can`）；无权限 403；返回 `{audio_url, expires_in:600}` |
| 权限模型 | `care_relationships.permissions` 默认新增 `view_audio:true`；**同家庭 ≠ 可播**，最终以关系判断 |
| 私有 | COS 桶保持私有；只返回短时签名 URL，不提供永久公开地址，前端不拼 COS 地址 |
| ASR 不改 | 语音识别逻辑原样，仅 `/api/asr` 响应新增 `storage/storage_path` 字段 |

## ✅ Phase 4B 测试（真实 COS 全过 12/12）

| Case | 场景 | 结果 |
|---|---|---|
| A | 普通话 WAV 上传 → COS 成功（storage=cloud，storage_path=audio/{family}/{id}.wav） | ✅ 真实 |
| B | 粤语上传 → COS 成功 | ✅ 真实 |
| C | CloudBase metadata 记录 storage_path/emotion/created_at | ✅ 真实 |
| D | 有 view_audio 的 caregiver 获短时 URL（expires_in=600） | ✅ 真实 |
| E | 无关系 caregiver → 403 | ✅ 真实 |
| F | 老人本人可播放 | ✅ 真实 |
| G | 短时 URL 真实可访问（200，audio/wav） | ✅ 真实 |
| H | 过期 URL → 403 | ✅ 真实 |
| J | 跨设备/新请求再次播放同一原声 | ✅ 真实 |
| 边界 | 关系存在但 view_audio=false → 403 | ✅ 真实 |
| I | COS 失败 → 本地 fallback（storage=local），ASR/聊天不受影响 | ✅ mock 验证 |

- 前端：voice.js `cloudListen` 补传 `family_code`（audio 归属）；main.js 同步
- 后端兜底：ASR 请求缺 family_code 时按 elder_id 反查成员归属
- 页面 200；`/api/audio` 未知名 404 正常

### 🔧 真实接入排障记录（2026-08-19 深夜）

1. **bucket 名**：真实 bucket 是 fileID `cloud://envId.{bucket}/` 中 `{bucket}`（形如 `6169-{envId}-{APPID}`），不是 `{envId}-{APPID}`
2. **COS 策略 resource 六段式**：account 段必须写 `uid/{APPID}`（COS 只能用 uid 方式；`uid/:` 留空控制台不认）
3. **CAM 模拟器**：仅作诊断；最终以真实 PUT 为准
4. **bucket ACL**：CloudBase 托管桶需在「权限管理 → 访问控制列表」给 `yinling-zhuyin-cos` 加「数据读取+数据写入」
5. **签名算法（关键 bug 修复）**：
   - COS 对象存储**不识别腾讯云 API 的 TC3-HMAC-SHA256**，必须用 COS v5 签名（`q-sign-algorithm=sha1`）
   - `SignKey` 必须取 **16 进制字符串形式**（`hexdigest()`）作为 signature 的 HMAC key，不能用原始二进制
   - Authorization 头签名的 UriPathname **保留 `/`**（预签名 URL 同理）；q-* 参数不进 HttpString 的 HttpParameters
   - PUT 上传**只签 host**（实测 content-type 参与签名会 SignatureDoesNotMatch，COS 不校验未签名字段）
6. **密钥对**：SecretId 在控制台可见、SecretKey 只在创建时显示一次；新建密钥必须**点「显示」复制明文**，两个来自同一密钥

## ⚠️ 测试残留

- COS 桶内 `audio/P4BR01/`、`audio/_probe/`、`audio/_dbg/` 下有几个测试 WAV（子账号最小权限无 DeleteObject，未删除）；如需清理请在 COS 控制台手动删，或后续加 `name/cos:DeleteObject` 授权

---

# 银龄知音 v1.0 · 百炼 CosyVoice 语音朗读（Phase 4.5）

- 版本代号：`银龄知音_v1.0_百炼CosyVoice朗读`
- 升级日期：2026-08-19
- 背景：国产安卓浏览器（华为/小米/OPPO/vivo/UC/微信内置）普遍不支持 speechSynthesis，老人端可能听不到 AI 说话。本版接入**百炼 CosyVoice TTS**，前端朗读优先后端合成，任何设备/浏览器都能播，彻底摆脱对设备语音引擎的依赖。

## ✅ Phase 4.5 核心变化

| 项 | 说明 |
|---|---|
| 新增 `dashscope_tts()` | 调百炼 `SpeechSynthesizer` HTTP 接口（非流式，返回 24h 音频 URL 再下载） |
| 新增 `_fix_wav_header()` | 修复 CosyVoice 返回 WAV 的 data chunk 长度错误（服务端声明值异常，浏览器会读错） |
| 新增 `/api/tts` | POST {text} → WAV 音频（`audio/wav`），前端朗读优先调用 |
| 音色 | `longanwen_v3`（龙安温·优雅知性女，适老）；`cosyvoice-v3-flash` 模型（0.8 元/万字符，90 天 1 万字符免费额度） |
| 前端 `voice.js` | `speak()` 改为：CosyVoice 优先 → 失败回退浏览器 speechSynthesis；`stop()` 同时停两路 |
| `/api/status` | tts 返回 `engine: cosyvoice/<model>` |
| config.env.example | 新增 TTS_MODEL / TTS_VOICE 可选覆盖说明 |

## ✅ Phase 4.5 测试

| # | 用例 | 结果 |
|---|---|---|
| 1 | CosyVoice 接口连通（4 个温柔女声音色） | ✅ 全部 200 |
| 2 | `/api/tts` 全链路 | ✅ 200，WAV 24kHz 4 秒 |
| 3 | WAV 头修复 | ✅ data chunk size=实际长度，nframes 正确 |
| 4 | `/api/status` | ✅ tts=cosyvoice, asr=qwen3-asr, llm=dashscope |
| 5 | ASR 上海话回归 | ✅ 今朝天气蛮好，我想去公园兜兜。 |
| 6 | 页面 | ✅ 全部 200 |

- ⚠️ 计费：CosyVoice 按输入字符计费（1 汉字=2 字符），90 天 1 万字符免费额度，Demo/比赛期足够
- 技术栈收敛：LLM=qwen-plus，ASR=qwen3-asr，TTS=CosyVoice，全百炼一套 key

# 银龄知音 v0.9 · 移除火山 TTS（Phase 4.4）

- 版本代号：`银龄知音_v0.9_移除火山TTS`
- 升级日期：2026-08-19
- 按决策彻底移除**火山 TTS**（前端语音输出全部走浏览器 `speechSynthesis`，从未调用 `/api/tts`）：删除 TTS 配置板块与后端代码，火山相关全部清零。

## ✅ Phase 4.4 变化

| 项 | 说明 |
|---|---|
| 删除（server.py） | `volc_tts()`、`/api/tts` 端点、`VOLC_API_KEY`/`TTS_SPEAKER`/`TTS_URL` 常量、status 中 tts 项、启动日志 TTS 打印 |
| 清理（config.env / example） | 删除「语音引擎」板块（VOLC_API_KEY/TTS_SPEAKER）；`ASR_ENGINE` 调试开关说明保留（mock 仍可用） |
| 保留 | 前端语音输出走浏览器原生 `speechSynthesis`（`Voice.speak`），零依赖，功能不受影响 |

## ✅ Phase 4.4 测试

| # | 用例 | 结果 |
|---|---|---|
| 1 | `/api/status` | ✅ llm=dashscope/qwen-plus, asr=qwen3-asr |
| 2 | ASR 上海话 | ✅ 今朝天气蛮好，我想去公园兜兜。 |
| 3 | 页面 | ✅ 全部 200 |

# 银龄知音 v0.8 · 移除火山方舟（Phase 4.3）

- 版本代号：`银龄知音_v0.8_移除火山方舟`
- 升级日期：2026-08-19
- 按决策彻底移除**火山方舟（ARK）LLM 接入**（用户未使用）：LLM 通道收敛为 自定义代理 → 百炼千问；ASR 沿用 qwen3-asr。

## ✅ Phase 4.3 变化

| 项 | 说明 |
|---|---|
| 删除（server.py） | `ARK_API_KEY` / `ARK_MODEL` / `ARK_URL` 常量、`llm_provider()` 中 ARK 优先级 3、`/api/chat` ARK 兜底分支 |
| 更新 | `/api/chat` 未配置提示改为「未配置 LLM（DASHSCOPE_API_KEY 或 LLM_API_KEY）」；`/api/status` chat 只看 `llm_provider()` |
| 清理（config.env / example） | 删除方舟配置块；`ASR_RESOURCE` 移除；语音引擎注释改为「TTS 专用，语音识别已用百炼」 |

## ✅ Phase 4.3 测试

| # | 用例 | 结果 |
|---|---|---|
| 1 | `/api/status` LLM | ✅ dashscope / qwen-plus |
| 2 | 三 Agent（companion/memory/family） | ✅ 全部 llm 引擎 |
| 3 | ASR 上海话 | ✅ qwen3-asr + emotion |
| 4 | 页面 | ✅ 全部 200 |


# 银龄知音 v0.7.1 · ASR 引擎精简为百炼（Phase 4.2）

- 版本代号：`银龄知音_v0.7.1_ASR百炼唯一`
- 升级日期：2026-08-19
- 按决策将 ASR 引擎收敛为**百炼 qwen3-asr-flash-realtime 唯一**：删除火山 ASR 分支与相关代码，引擎优先级简化为 百炼 → mock。

## ✅ Phase 4.2 变化

| 项 | 说明 |
|---|---|
| 删除 | `volc_asr()`、`_asr_send()`、`ASR_URL`、`ASR_RESOURCE` 常量（火山 ASR 全部移除） |
| 保留 | `volc_tts()`（TTS 仍走火山）、`_extract_pcm()`（百炼共用）、`VOLC_API_KEY`（TTS 用） |
| 引擎优先级 | `/api/asr`：百炼 qwen3-asr（配 `DASHSCOPE_API_KEY`）→ mock（`ASR_ENGINE=mock/mock-fail`） |
| 方言码统一 | `ASR_LANG_MAP` 由火山码（zh-CN/yue-CN）改为百炼码（zh/yue）；`MOCK_ASR_TEXT` key 同步 |
| `/api/status` | asr 返回 `engine: qwen3-asr / mock` |

## ✅ Phase 4.2 测试

| # | 用例 | 结果 |
|---|---|---|
| 1 | 普通话识别 | ✅ engine=qwen3-asr |
| 2 | 上海话识别（language=shanghai） | ✅ 今朝天气蛮好，我想去公园兜兜。 |
| 3 | `/api/status` engine | ✅ qwen3-asr |
| 4 | 页面 + companion 回归 | ✅ 200 + LLM 正常 |


# 银龄知音 v0.7 · 百炼 qwen3-asr 语音接入（Phase 4.1）

- 版本代号：`银龄知音_v0.7_百炼qwen3_asr`
- 升级日期：2026-08-19
- 本版新增 **阿里云百炼 qwen3-asr-flash-realtime** 作为 ASR 第二引擎（项目首选技术栈，配合免费 Token 额度），火山缺省时自动回退，前端零改动。

## ✅ Phase 4.1 核心变化

| 项 | 说明 |
|---|---|
| 新增 `dashscope_asr()` | 走 `wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3-asr-flash-realtime`，server_vad 断句 + `input_audio_transcription` 转写 |
| 引擎优先级 | `/api/asr`：火山（配 `VOLC_API_KEY`）→ 百炼 qwen3-asr（配 `DASHSCOPE_API_KEY`）→ mock；无需改 config.env 即自动生效 |
| 方言能力 | 七大方言（官话/吴/湘/赣/客/闽/粤）+ 20+ 地区口音；上海话归「吴语」大类；方言参数留空自动识别 |
| 情感标签 | 返回 `emotion`（neutral/positive/negative 等），AI 家庭连接 Agent 可直接消费 |
| `/api/status` | asr 返回 `engine: volc/qwen3-asr/mock` |
| 测试音频 | `audio_assets/test_mandarin.wav` / `test_shanghai.wav` + `test_qwen_asr.py` 独立连通性脚本 |

## ✅ Phase 4.1 测试

| # | 用例 | 结果 |
|---|---|---|
| 1 | 普通话识别（HTTP 全链路） | ✅ engine=qwen3-asr |
| 2 | 上海话识别（language=shanghai） | ✅ 今朝天气蛮好，我想去公园兜兜。 |
| 3 | 粤语识别（language=cantonese） | ✅ 今日天氣唔錯，我想去公園行下。 |
| 4 | 情感标签返回 | ✅ emotion=neutral |
| 5 | `/api/status` engine 显示 | ✅ qwen3-asr |
| 6 | 前端页面 + 核心 Agent API 回归 | ✅ 200 + LLM 正常 |

- ⚠️ 真实老人方言口音效果需拿真实语音实测；上海话在官方能力表归「吴语」大类，识别效果以实测为准


# 银龄知音 v0.6 · 方言语音输入（Phase 4）

- 版本代号：`银龄知音_v0.6_方言语音输入`
- 升级日期：2026-08-19
- 本版让老人**不因不会普通话而无法使用**：新增方言偏好，语音输入从「浏览器普通话识别」升级为「云 ASR 方言识别」，并保留原始音频。

## ✅ Phase 4 核心变化

| 项 | 说明 |
|---|---|
| `profile.languagePreference` | mandarin/cantonese/sichuan/shanghai/minnan/hakka/other；老人端首次引导新增「您平时习惯说什么话？」选择 |
| 麦克风引擎 | 老人端改走 **MediaRecorder 录音 → 16k WAV → `POST /api/asr?language=`**；火山不可用自动降级浏览器 Web Speech（Demo 不崩） |
| 方言参数 | 火山 ASR：粤语→`yue-CN`、普通话→`zh-CN`、其余方言留空（火山自动识别上海/闽南/四川/陕西/粤语等） |
| ASR 资源 | 默认升级 **2.0（volc.seedasr.sauc.duration）**，方言支持更全 |
| 原始音频保存 | `audio_assets/` 本地目录存 WAV + 元数据（text/语言/时长/归属）入 CloudBase `audio_assets` 集合，供未来原声/重新识别 |
| 识别失败 | 低负担提示「没听清，再说一遍，或者换个说法告诉我；也可以点打字」（无技术术语） |
| `ASR_ENGINE` 调试 | `mock`/`mock-fail` 无需火山 key 即可演示/测试（含方言模拟与失败模拟） |
| `cb_find` 修复 | 新增 Extended JSON 递归解码（`$numberInt` 等），修复 CloudBase 数值字段读成 dict 的通用 bug |

## ✅ Phase 4 测试（规格六）

| # | 用例 | 结果 |
|---|---|---|
| 1 | 普通话识别 | ✅ mock |
| 2 | 粤语识别 | ✅ mock |
| 3 | 四川话（一个支持的方言） | ✅ mock |
| 4 | 方言+普通话混合 | ✅ mock |
| 5 | 识别失败（mock-fail 返回空） | ✅ |
| 6 | 音频保存（本地文件 + CloudBase 元数据含 text/mime/duration_ms） | ✅ |
| 7 | 识别文字进入 Companion 并得到回复（真实 LLM） | ✅ engine=llm |

- 回归：Phase 1–3 家庭链路冒烟 8/8 通过（cb_find 解码改动未破坏 bind/members/relationships/updates/messages/权限/隔离）
- 前端：main/data/sync/voice `node --check` 全过；页面 200
- 音频测试数据已清理（本地 + CloudBase 归零）
- ⚠️ 真实方言识别需在 config.env 填 `VOLC_API_KEY` 并开通 2.0 ASR 服务；当前可用 `ASR_ENGINE=mock` 演示

## ☁️ CloudBase 集合

- `audio_assets`（新增，首次写入自动建）：asset_id/family_code/elder_id/language/text/mime/duration_ms/url/created_at

---


# 银龄知音 v0.5 · 家庭关系模型（Phase 3：多对多照护）

- 版本代号：`银龄知音_v0.5_多对多照护`
- 升级日期：2026-08-19
- 本版重构家庭关系模型：**Family 从「一个 Elder + 若干 Child」升级为「家庭成员容器 + care_relationships 多对多照护关系」**

## ✅ Phase 3 核心变化

| 项 | 说明 |
|---|---|
| 新集合 `care_relationships` | `{relationship_id, family_id, family_code, caregiver_id, elder_id, relationship_type, permissions{view_updates/view_memories/send_messages}, status, created_at}`——「谁照顾谁」，支持一个 caregiver→多 elder、一个 elder→多 caregiver |
| `family_id` | 确定性映射 `family_id = 'fam-' + family_code`（MVP 不引入 UUID）；elder_id 降级为兼容字段 |
| 角色字段 | 新数据 `role = elder|caregiver`；旧 `role=child` 兼容读取，不再新生成 |
| 懒迁移 | 读取/绑定时自动补齐：旧家庭缺 family_id → 补；缺 care_relationships → 按「每个 caregiver × 全部 elder」自动建全权限关系；不删旧字段 |
| 权限强制 | `/api/family/members`（caregiver 只返回我的长辈）、`/api/family-updates`、`/api/family-messages` 均以 care_relationships 校验，越权 403/denied |
| 子女端 UI | 「我的家人」卡片加长辈选择 chips + 当前查看长辈高亮；今日/了解度/值得关注/问候按当前长辈 elder_id 隔离 |

## ✅ Phase 3 测试（Case A–H）

| Case | 场景 | 结果 |
|---|---|---|
| A | 单老人 + 单 caregiver | ✅ |
| B | 多老人 + 单 caregiver（女儿看爸爸+妈妈） | ✅ |
| C | 单老人 + 多 caregiver（女儿+儿子都看爸爸） | ✅ |
| D | 多对多（女儿→爸妈 / 儿子→仅爸爸） | ✅ |
| E | 儿子不能看妈妈（members/updates 均被拒） | ✅ |
| F | family_update 按 elder_id 隔离不串老人 | ✅ |
| G | family_message 越权（儿子→妈妈）403 | ✅ |
| H | 旧家庭（role=child / 无 family_id / 无关系）自动迁移兼容 | ✅ |

- 运行方式：`python3 _test_phase3.py http://localhost:8080`（已两次全 PASS，幂等）
- 前端：main/data/sync `node --check` 全过；页面 200；`GET /api/family/relationships` 正常
- 云端 P3 测试数据已清理；保留 F53J27（用户预览产生的真实家庭）

## ☁️ CloudBase 集合

- `care_relationships`（新增，首次写入自动建）
- `families` / `family_members`：增量加 `family_id` 字段（懒迁移），旧字段保留

---


# 银龄知音 v0.4 · 家庭双向互动（Phase 2）

- 版本代号：`银龄知音_v0.4_家庭双向互动`
- 升级日期：2026-08-19
- 本版在 v0.3（多长辈）基础上新增：**家庭连接 Agent 从单向通知升级为双向互动——子女可给指定长辈留言，长辈端收件箱显示未读/已读，可由 AI 伙伴朗读**

## ✅ Phase 2 验收清单

| # | 验收项 | 状态 |
|---|--------|------|
| 1 | 新集合 `family_messages`（message_id/family_code/sender_id/sender_role/receiver_id/content/created_at/read_at） | ✅ 自动创建·实测 |
| 2 | `sender_id` / `receiver_id` 必须属于该 `family_code` 的 `family_members`（越权被拒） | ✅ 实测 |
| 3 | `POST /api/family-messages` 建消息 | ✅ 实测 |
| 4 | `GET /api/family-messages?family_code=&member_id=` 取该成员收发（两端复用） | ✅ 实测 |
| 5 | `POST /api/family-messages/read` 标记已读 | ✅ 实测 |
| 6 | Case A：女儿→爸爸留言，爸爸收件箱收到、女儿已发列表可见 | ✅ 实测 17/17 |
| 7 | Case B：爸爸的消息不出现在妈妈端 | ✅ 实测 |
| 8 | Case C：妈妈的消息不出现在爸爸端 | ✅ 实测 |
| 9 | Case D：关闭重开后仍见未读、已读态持久 | ✅ 实测 |
| 10 | Case E：CloudBase 失败时本地兜底，现有聊天不受影响 | ✅ 云端+本地双跑通过 |
| 11 | 跨家庭读取被阻断（强制 family_code 过滤） | ✅ 实测 |
| 12 | 子女端：全局「给长辈留句话」盒子（多长辈加选择器）+ 值得关注卡片逐长辈回复框 | ✅ 前端实现 |
| 13 | 老人端：收件箱未读样式 + 记忆 Tab/卡片未读红点 + 打开即已读 + 🔊 朗读（昵称用 partnerName 动态） | ✅ 前端实现 |
| 14 | AI 只提示/推荐/草稿，不冒充子女发消息（Section 六） | ✅ 设计保证 |
| 15 | 未做家庭故事/原声/方言/社区活动（Section 八） | ✅ 未做 |

### 🐛 v0.4.1 补丁（同日）：落款用子女自己填的称呼 + 子女端已读回执

| # | 修复项 | 说明 |
|---|--------|------|
| 1 | 「孩子的话」落款 | 原误用 AI 伙伴昵称（如"小福留的"），改为消息发送时记录的 `sender_name`（子女自己填写的称呼，如"小女儿留的"），缺失时回退 `profile.childName` |
| 2 | 朗读文案 | 🔊 改为"「伙伴昵称」为您读「孩子称呼」的留言：…"，不再像"小福说"那样冒充孩子发言 |
| 3 | 子女端已读回执 | 已发历史卡片显示 `✓ 已读`（绿）/ `● 未读`（琥珀），数据源为云端 `read_at`；打开「记忆」页时重新拉取刷新 |
| 4 | 数据模型 | `family_messages` 新增 `sender_name` 字段（≤40 字符），老消息兼容回退 |

## ☁️ CloudBase 集合

- `family_messages`（新增，无需手动创建——首次写入由 CloudBase 自动建）

## 📦 新增/改动文件（相对 v0.3）

| 文件 | 改动 |
|---|---|
| server.py | 新增 `fam_member_exists / fam_add_message / fam_get_messages / fam_mark_read`；新增 `POST/GET /api/family-messages`、`POST /api/family-messages/read`（未动 `/api/family·companion·memory`） |
| assets/js/data.js | 新增 `profile.childMemberId`、`familyMessages`、`inboxMessages` 及 `saveChildMemberId/setFamilyMessages/setInboxMessages`（向后兼容旧 `childMessages`） |
| assets/js/sync.js | 子女端 bind 后回存 `childMemberId` + 拉取 `familyMessages`；老人端新增 `loadElderInbox`（按 `deviceElderId` 拉收件箱）；暴露 `sendMessage/markRead` |
| assets/js/main.js | 子女端：全局留言盒长辈选择器 + 已发历史读云端；值得关注卡片 `appendReplyBox/doSendReply`；老人端 `renderChildMessages`（未读样式+动态昵称朗读）、`markInboxRead`、记忆 Tab/卡片未读红点 |
| family.html | 全局留言盒新增 `#msgElderWrap/#msgElder`（多长辈选择器） |
| elder.html | 记忆 Tab `#storyBadge` 红点；「孩子的话」`#childMsgsBadge` 红点 |
| assets/css/style.css | 新增第 28 节：`.nav-badge` / `.unread-badge` / `.card.msg-unread` |

## ⚠️ 说明

- 决策落地：不做老人→子女反向 UI（交流走微信等）；数据层仍双向，留待后续。
- 朗读昵称不写死「阿福」，统一用 `partnerName()`（长辈端设置里命名，默认小福）。
- 兜底：无 `childMemberId` / CloudBase 不可用时，留言退回本机 localStorage（同设备可见），保证 Demo 不崩。
- 回归：测试中发现 data.js `fresh()` 漏逗号导致整页 JS 加载失败，已修复并 `node --check` 全过。

---


# 银龄知音 v0.3 · 多长辈家庭（Phase 1.5）

- 版本代号：`银龄知音_v0.3_多长辈家庭`
- 升级日期：2026-08-19
- 本版在 v0.2（CloudBase 家庭共享）基础上新增：**一个家庭支持多位长辈，子女端一次展示全部长辈**

## ✅ 多长辈验收清单

| # | 验收项 | 状态 |
|---|--------|------|
| 1 | 新集合 `family_members`（elder/child 成员记录，成员 ID 规则见下） | ✅ 实测 |
| 2 | `GET /api/family/members?family_code=` 返回家庭成员 | ✅ 实测 |
| 3 | `GET /api/family-updates?family_code=&elder_id=` 按长辈过滤 | ✅ 实测 |
| 4 | Case A/B：同一家庭绑定 爸爸 + 妈妈（member_id 自动分配 + 幂等重绑） | ✅ 实测 16/16 |
| 5 | Case C：子女端成员列表含两位长辈（无重复） | ✅ 实测 |
| 6 | Case D/E：爸爸/妈妈的 B 类更新各自归位，互不串 | ✅ 实测 |
| 7 | Case F：旧单长辈家庭（elder_id=familyCode）正常兼容 | ✅ 实测 |
| 8 | 子女端「我的家人」卡片一次展示全部长辈 + 家庭级了解度（突出最了解/最需关心） | ✅ 前端实现 |
| 9 | 长辈端保持一设备一老人（agentProxy 自动回存 elderMemberId） | ✅ 前端实现 |

## 🔑 成员 ID 规则

- 每个家庭**第一位 elder 的 member_id = family_code**（兼容旧数据 `elder_id==family_code` 的 family_updates）
- 后续 elder 自动分配 `family_code-E1`、`-E2`…；child 的 member_id 即 child_id
- 老人端 `agents.js` 发送 `elder_id = profile.elderMemberId || familyCode`，且显式携带 `family_code`

## ☁️ CloudBase 集合

- 控制台手动创建：`families`（沿用）、**`family_members`（新增）**、`family_updates`（沿用，`elder_id` 字段值从"familyCode"改为"长辈 member_id"）

## 📦 新增/改动文件（相对 v0.2）

| 文件 | 改动 |
|---|---|
| server.py | `fam_upsert_family` 建家同时建成员；新增 `fam_upsert_member / fam_list_members`；`fam_get_updates` 支持 `elder_id`；新增 `GET /api/family/members`；`/api/family/bind` 返回 `elder_id`/`member` |
| assets/js/sync.js | 长辈端绑定携带 name/avatar/member_id 并回存 `elderMemberId`；子女端拉取成员 + 按长辈分区拉更新 |
| assets/js/data.js | 新增 `profile.elderMemberId`、`familyElders`、`cloudLevelB` 及配套 API（向后兼容旧数据） |
| assets/js/agents.js | `elder_id` 用 `elderMemberId \|\| familyCode`；`/api/family` 显式传 `family_code`（1 行级改动） |
| assets/js/main.js | 子女端：`我的家人` 卡片、值得关注按长辈分组、家庭级了解度（只突出两端） |
| family.html | 新增「我的家人」卡片、`#famMeSub` |
| assets/css/style.css | 新增 `.fam-member` / `.levelB-group-title` 等样式（第 27 节） |

## ⚠️ 说明

- 了解度：本机长辈用真实 `understanding`；云端长辈暂用「成员时长 + 已收到状态信号」估算（无真实用户阶段占位，标注清晰，后续可替换）
- 授权过滤沿用现有隐私开关（shareHealth / shareEmotion），按长辈独立判定
- 旧数据零迁移：无 `family_members` 记录的旧家庭，首次绑定即自动补一条 `member_id=family_code` 的成员

---


# 银龄知音 v0.2 · CloudBase 家庭共享（Phase 1）

- 版本代号：`银龄知音_v0.2_家庭共享Phase1`
- 升级日期：2026-08-17
- 本版在 v0.1（agent 可运行版）基础上新增：**老人端 ↔ server.py ↔ CloudBase ↔ 子女端 最小家庭共享闭环**
- 本版未做：memories 集合迁移（Phase 2）、用户登录、复杂权限、公网部署

## ✅ Phase 1 验收清单

| # | 验收项 | 状态 |
|---|--------|------|
| 1 | POST /api/family/bind（elder 建家 / child 加入，幂等） | ✅ 实测 |
| 2 | GET /api/family-updates?family_code=（最近 20 条倒序） | ✅ 实测 |
| 3 | /api/family B 类 → 自动写 family_updates（不改返回结构） | ✅ 实测（Case A） |
| 4 | Case B（下雨）/ Case C（去医院）不产生 family_updates | ✅ 实测 |
| 5 | 子女端刷新后仍能看到 family_message（同 familyCode） | ✅ 端到端实测 |
| 6 | CloudBase 不可用 → 自动回退（storage=local），聊天不受影响 | ✅ 实测 |
| 7 | 跨家庭隔离（只返回本 family_code 数据） | ✅ 实测 |
| 8 | 三 Agent 回归（companion/memory/family）不受影响 | ✅ 实测 |
| 9 | /api/debug/family 默认关闭（CLOUDBASE_DEBUG=1 才启用） | ✅ 实测 |

## ☁️ CloudBase 接入

- 方式：**CloudBase OpenAPI**（`tcb-api.tencentcloudapi.com/api/v2/...`），requests 直连 + TC3-HMAC-SHA256 简化签名（官方 Python 凭证示例），**零新增依赖**
- 集合（控制台手动创建）：`families`、`family_updates`
- 配置（config.env，**密钥仅服务端，不入前端/ZIP**）：
  ```ini
  CLOUDBASE_ENV=你的环境ID
  CLOUDBASE_SECRET_ID=AKID...
  CLOUDBASE_SECRET_KEY=...
  # CLOUDBASE_DEBUG=1     # 仅开发期启用 /api/debug/family，最终提交版必须关闭
  ```
- 兼容读取 `TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY`（腾讯云惯例名）

## 📦 新增/改动文件（相对 v0.1）

| 文件 | 改动 |
|---|---|
| server.py | +CloudBase 模块（签名/查询/插入/更新）、FAMILY_STORE、`/api/family/bind`、`/api/family-updates`、`/api/debug/family`、`/api/family` B 类持久化钩子 |
| assets/js/sync.js | **新增**：家庭共享同步层（bind / 拉取更新 / 合并 localStorage / 静默失败） |
| assets/js/main.js | initElder/initFamily 各加 1 处 FamilySync 调用 |
| assets/js/agents.js | /api/family 请求补 elder_id（1 行） |
| family.html / elder.html | 各引入 sync.js（1 行） |
| data.js | 未改（localStorage 保留为缓存/兜底） |

## ⚠️ 边界与约束

- `FAMILY_STORE`（进程内存）仅为 **CloudBase 失败时的开发/Demo 兜底，不视为持久化存储**
- `child_id`（`c` + 6 位随机，存 localStorage）仅为 **MVP 临时家庭成员标识，非正式用户身份**；未来正式版接用户认证
- `/api/debug/family` 仅开发调试用，**默认关闭**；正式公网提交前不得开启
- localStorage 保留为本地缓存/离线兜底，CloudBase 可用时云端优先

---


# 银龄知音 v0.1 · agent 可运行版（历史归档）

- 版本代号：`银龄知音_v0.1_agent可运行版`
- 归档日期：2026-08-17
- 归档来源：`/workspace/yinling-zhuyin`（21 文件）→ 完整项目 ZIP（22 文件，含本文件）
- 产品：银龄知音（暂定）·「听见」AI 三 Agent 引擎 · 第二届「小有可为」AI 向善创新挑战赛 · 普惠养老赛道

## ✅ 版本验收清单

| # | 验收项 | 状态 | 说明 |
|---|--------|------|------|
| 1 | server.py 可运行 | ✅ | stdlib 单文件后端，`python3.11 server.py` 直接启动（PORT 默认 8080，可 `PORT=xxxx` 覆盖） |
| 2 | Qwen 已接通 | ✅ | 百炼/DashScope 首选（`DASHSCOPE_API_KEY` + `qwen-plus`），密钥经 config.env / 环境变量注入 |
| 3 | /api/companion 正常 | ✅ | AI 陪伴 Agent：忠实回应 + intent 分类 + 记忆可信度闸门（防编造回忆），LLM 失败回退本地规则 |
| 4 | /api/memory 正常 | ✅ | AI 记忆 Agent：故事卡 + 兴趣标签 + 回忆提问，按 elder_id 存入进程内 MEMORY_STORE |
| 5 | /api/family 正常 | ✅ | AI 家庭连接 Agent：A（自理提醒）/ B（家庭关注）/ none（闲聊）分流 |
| 6 | 三个测试 Case 通过 | ✅ | Case1 冷清→B 类家庭关注；Case2 去医院→A 类自理提醒；Case3 下雨→普通闲聊（端到端实测） |
| 7 | 前后端字段契约已修复 | ✅ | server 返回 `category/elder_reply/family_message/original_expression/action`，前端 askAgent 已按此映射（cat/reply/sample/child_hint/action） |
| 8 | config.env 已配置 | ✅ | 用户本机已配置密钥（DASHSCOPE_API_KEY / VOLC_API_KEY 等）；config.env 含密钥，**不打包分发**，server.py 自动加载 |

## 📐 统一结果契约（Agents.ask() 返回）

```js
{
  elder_reply: "...",                        // 老人端 ← 气泡上屏 + 语音播报
  memory: { chapter, title, content, tags }, // 系统   ← 故事卡 + 兴趣标签落库
  family_action: {                           // 子女端 ← 家庭关注（B 类）
    needed: true,
    message: "...",      // family_message（子女端建议）
    quote: "...",        // original_expression（子女端原话摘录）
    src: "emotion"       // health / emotion（授权过滤）
  },
  reminder: { content, trigger } | null,     // 系统辅助：A 类自理提醒（老人自管理，不进子女端）
  meta: { mode, engine, error }              // 运行信息（fallback 提示）
}
```

- 老人端 ← `elder_reply`
- 系统 ← `memory`（+ `reminder`）
- 子女端 ← `family_action`

## 📦 ZIP 内容（22 文件）

```
index.html  elder.html  family.html  preview.html  server.py  qrcode.png  VERSION.md
assets/css/style.css
assets/js/agents.js  data.js  main.js  voice.js
assets/img/afu-1..6.jpg
```

## 🚀 运行方式

```bash
cd <项目目录>
# 首次：创建 config.env（含 DASHSCOPE_API_KEY 等；参考 server.py 头部说明）
python3.11 server.py          # 或 python3 server.py
# 浏览器打开 http://127.0.0.1:8080/index.html
```

- 老人端：`elder.html`（语音优先聊天 / 我的故事 / 社区预览）
- 子女端：`family.html`（每日摘要 / 值得关注 / 家庭码绑定）
- 三 Agent 服务地址：同源自动探测（`/api/status`），也可在设置中手动填 `http://127.0.0.1:8080`
- LLM 引擎：配置密钥后为 `llm`；未配置自动回退本地规则引擎（页面有模式提示）

## ⚠️ 安全提示

- `config.env` 含密钥，切勿上传网盘 / 资料库 / 公网仓库（server.py 第 43 行注释同此约定）。
- 健康 / 情绪信息发送给子女前需老人授权（长辈端「愿不愿意让家人知道」开关）。
