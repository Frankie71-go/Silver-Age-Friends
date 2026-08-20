/* ============================================================
   银龄知音 · 「听见」AI 三 Agent 引擎（真实可用版）
   —— 陪伴 Agent（听见）· 记忆 Agent（记住）· 家庭连接 Agent（回应）
   · 有 API Key：真实调用 Qwen（DashScope 兼容模式，浏览器直连已验证 CORS 通过）
   · 无 API Key：降级本地模式（规则引擎，页面会明确提示）
   口语原则：全程不说「AI / 识别 / 需求判断」，只说「记住了 / 留意到 / 想听您聊聊」。
   ============================================================ */
(function () {
  'use strict';

  /* ============================================================
     公网后端地址（Render 部署后填写）
     例：const RENDER_API_BASE = 'https://yinling-zhuyin.onrender.com';
     留空 '' = 仅本地探测（同源 / 127.0.0.1:8080 / localhost:8080）。
     该地址会在自动探测中优先尝试，探测成功后自动写入 settings.agentProxy。
     ============================================================ */
  const RENDER_API_BASE = 'https://silver-age-friends.onrender.com';

  /* ============================================================
     第一部分 · 真实大模型（Qwen / DashScope，OpenAI 兼容）
     ============================================================ */
  const LLM_TIMEOUT = 20000;

  function callLLM(messages, keyOverride, baseOverride) {
    const st = window.YL.get();
    let base = ((baseOverride != null ? baseOverride : st.settings.apiBase) || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/+$/, '');
    const model = st.settings.model || 'qwen-plus';
    const key = (keyOverride != null ? keyOverride : st.settings.apiKey || '').trim();
    // 若已是完整端点（自建代理，如 server.py 的 /api/chat 或完整 /chat/completions）则直接用，否则补 /chat/completions
    const fullUrl = /\/chat\/completions$/i.test(base) || /\/api\/chat$/i.test(base);
    const url = fullUrl ? base : base + '/chat/completions';
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, LLM_TIMEOUT);
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
      body: JSON.stringify({ model, temperature: 0.7, max_tokens: 700, messages })
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (t) {
          let msg = 'API 请求失败 (' + res.status + ')';
          try {
            const j = JSON.parse(t);
            if (j && j.error) msg = (typeof j.error === 'string') ? j.error : (j.error.message || msg);
          } catch (e) {}
          throw new Error(msg);
        });
      }
      return res.json();
    }).then(function (data) {
      clearTimeout(timer);
      const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (!content) throw new Error('模型没有返回内容');
      return content;
    }).catch(function (e) {
      clearTimeout(timer);
      throw e;
    });
  }

  /* ---------- 把 LLM 输出解析为结构化结果 ---------- */
  function parseResult(raw) {
    let txt = (raw || '').trim();
    txt = txt.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    try {
      const j = JSON.parse(txt);
      if (j && typeof j === 'object') return j;
    } catch (e) { /* fallthrough */ }
    // 容错：从文本中提取 reply
    return { reply: txt, emotion: 'neutral', levelA: null, levelB: null, memory: null, tags: [] };
  }

  /* ---------- 记忆上下文（让 AI「记得住」） ---------- */
  function buildMemoryContext(s) {
    const lines = [];
    if (s.interestTags && s.interestTags.length) lines.push('老人的小爱好：' + s.interestTags.join('、'));
    Object.keys(s.stories || {}).forEach(function (ch) {
      const arr = s.stories[ch] || [];
      if (arr.length) {
        const one = arr[0];
        lines.push('《' + ch + '》最近一篇：' + one.title + '——' + String(one.content || '').slice(0, 60));
      }
    });
    if (s.reminders && s.reminders.length) lines.push('已记住的提醒：' + s.reminders.slice(0, 3).map(function (r) { return r.content; }).join('、'));
    if (!lines.length) lines.push('（还没有积累记忆）');
    return lines.join('\n');
  }

  /* ---------- System Prompt（三 Agent 合一 + 铁规定） ---------- */
  function buildSystem() {
    const s = window.YL.get();
    const p = s.profile;
    const label = p.elderName || p.elderRole || '家人';
    return [
      '你叫' + (p.partnerName || '小福') + '，是' + label + '家里的 AI 伙伴，是「家里的一份子」，不是机器人。',
      '你的任务：像家人一样陪伴' + label + '聊天，听懂他/她的话，记住他/她的人生故事，并判断哪些话需要让家人知道。',
      '【陪伴原则】',
      '1. 全程口语化、温暖、短句，一次最多 2~3 句话，像家人闲聊，不要列清单、不要用"AI/识别/需求判断/算法"等词，改用"记住了 / 留意到 / 想听您聊聊"。',
      '2. 老人说方言、口语、没说完整都没关系，温柔接住，不纠正、不评判。',
      '3. 参考下面的记忆，主动提起老人之前说过的事（让他/她感到"你真的记得我"），但不要过度，自然即可。',
      '4. 不要做医疗诊断；如果提到健康不适，只表达关心并建议"可以跟家里说一声/去看看医生"，不吓唬。',
      '【必须返回严格 JSON，格式如下】',
      '{',
      '  "reply": "给老人的陪伴回复（2~3句话）",',
      '  "emotion": "neutral 或 positive 或 concerned 或 lonely",',
      '  "worth_remembering": true 或 false（普通寒暄/天气/日常闲聊/无长期价值的简单事实 → false；有人物经历、偏好、重要事件、长期习惯、重要计划，或用户明确说"帮我记住" → true）",',
      '  "levelA": {"type": "water|med|plan|reminder", "content": "老人自己能处理的提醒，例如“多喝点水”“8点吃药”", "trigger": "HH:MM（老人说“提醒我X点做Y”时填，如 08:00；否则不填）"} 或 null,',
      '  "levelB": {"type": "health|lonely", "suggestion": "需要家人关注的话，例如“爸爸近期多次提到膝盖不适，建议主动了解情况。”"} 或 null,',
      '  "memory": {"chapter": "我的童年|我的工作岁月|我的家庭|我的难忘的人", "title": "故事标题", "content": "一段温暖的人生回忆，第一人称"} 或 null（worth_remembering=false 时必须为 null）",',
      '  "tags": ["兴趣标签，例如养花"] 或 []',
      '}',
      '【记忆】',
      buildMemoryContext(s),
      '只输出 JSON，不要输出任何其他文字。'
    ].join('\n');
  }

  /* ---------- 错误友好化：让「接不上」的原因看得见 ---------- */
  function mapError(e) {
    let m = '';
    if (e == null) m = '';
    else if (typeof e === 'string') m = e;
    else m = e.message || String(e);
    if (/invalid_api_key|Incorrect API key|InvalidApiKey|ApiKeyMissing|unauthorized/i.test(m)) return 'API Key 无效或已过期，请检查是否填对（阿里云百炼控制台可查看）';
    if (/未配置|not configured|not_configured/i.test(m)) return '代理服务未配置 AI Key，请在服务端 config.env / 环境变量里填写 DASHSCOPE_API_KEY';
    if (/model.*not|not found|InvalidParameter|InvalidModel/i.test(m)) return '模型名不对或未开通，请确认已开通 qwen-plus';
    if (/quota|no enough|Insufficient|Arrearage|欠费|FreeTierExpired/i.test(m)) return 'API 额度不足或已欠费，请到百炼控制台领取/充值额度';
    if (/RateLimit|throttl|429|Too Many/i.test(m)) return '请求太频繁被限流，请稍等几秒再试';
    if (/AbortError|timeout|abort/i.test(m)) return '网络超时（超过 20 秒），请检查网络后重试';
    if (/Failed to fetch|NetworkError|load failed|ERR_/i.test(m)) return '网络连不上 AI 服务，请检查网络';
    if (/CORS|Access-Control/i.test(m)) return '浏览器跨域限制，请用 HTTPS 或 localhost 打开';
    if (m) return 'AI 服务出错：' + m.slice(0, 60);
    return 'AI 服务暂时连不上';
  }

  /* ---------- 测试连接（设置面板「测试连接」按钮用） ---------- */
  function testConnection(keyOverride, baseOverride, proxyOverride) {
    const st = window.YL.get();
    const proxy = (proxyOverride != null ? proxyOverride : st.settings.agentProxy || '').trim();
    if (proxy) {
      const url = proxy.replace(/\/+$/, '') + '/api/status';
      return fetch(url).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (d) {
        if (d && d.apis) {
          return (d.llm && d.llm.configured) ? 'ok:llm' : 'ok:local';
        }
        throw new Error('不是有效的三 Agent 服务');
      });
    }
    const key = (keyOverride != null ? keyOverride : st.settings.apiKey || '').trim();
    const base = (baseOverride != null ? baseOverride : st.settings.apiBase || '').trim();
    if (!key && !base) return Promise.reject(new Error('未填写 API Key 或代理地址'));
    return callLLM([{ role: 'user', content: '你好，请回一个字。' }], key, base || undefined).then(function () { return 'ok'; });
  }

  /* ============================================================
     三 Agent 服务模式（对接 server.py，与 v19 结合版同源）
     POST /api/companion（陪伴） /api/memory（记忆） /api/family（需求判断）
     密钥在服务端；未配 Key 时 server.py 自动回退本地规则引擎。
     ============================================================ */
  function postProxyJson(url, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, LLM_TIMEOUT);
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (res) {
      clearTimeout(timer);
      if (!res.ok) return null;
      return res.json().catch(function () { return null; });
    }).catch(function () { clearTimeout(timer); return null; });
  }

  function parseWhenStr(whenStr) {
    const m = (whenStr || '').match(/(\d{1,2})[点时:：]/);
    if (!m) return undefined;
    let h = parseInt(m[1], 10);
    if (/下午|晚上|傍晚|夜里/.test(whenStr) && h <= 11) h += 12;
    return String(Math.min(23, Math.max(0, h))).padStart(2, '0') + ':00';
  }

  function askAgent(text) {
    const st = window.YL.get();
    const base = (st.settings.agentProxy || '').replace(/\/+$/, '');
    // 多长辈：elder_id 用本设备长辈的成员 ID（未绑定前退回 familyCode，兼容旧设备/旧数据）
    const elder_id = st.profile.elderMemberId || st.familyCode;
    return Promise.all([
      // 记忆鉴权（Phase 隔离）：companion/memory 均携带 family_code，服务端校验 elder_id 属于该家庭
      postProxyJson(base + '/api/companion', { text, elder_id, partner_name: (st.profile.partnerName || '小福'), family_code: st.familyCode }),
      postProxyJson(base + '/api/memory', { text, elder_id, family_code: st.familyCode }),
      // family_code 显式传入：elder_id 为成员 ID 时不再与 family_code 相同，服务端据此持久化 B 类关注
      postProxyJson(base + '/api/family', { text, elder_id, family_code: st.familyCode })
    ]).then(function (arr) {
      const companion = arr[0] || {};
      const memory = arr[1] || {};
      const familyRaw = arr[2] || {};
      /* ===== API Contract Mapping（以 server.py /api/family 实际返回为准）=====
         server 返回：category / kind / elder_reply / family_message /
         original_expression / action（A 类另有 reminder{title,when,note}）+ engine。
         映射为前端内部契约：cat / reply / sample / child_hint / action / reminder。 */
      const family = {
        cat: familyRaw.category,
        kind: familyRaw.kind,
        reply: familyRaw.elder_reply,          // 老人端话术
        sample: familyRaw.original_expression, // 老人原话摘录（子女端引用）
        child_hint: familyRaw.family_message,  // 子女端关怀建议
        action: familyRaw.action,
        reminder: familyRaw.reminder,          // A 类自管理提醒
        engine: familyRaw.engine
      };
      if (!companion.reply && !family.reply && !memory.story_card) {
        throw new Error('三 Agent 服务无响应');
      }
      /* ===== 统一结果契约：老人端 ← elder_reply ｜ 系统 ← memory / reminder ｜ 子女端 ← family_action ===== */
      const r = {
        // 老人端 ← elder_reply：A/B 类优先听家庭 Agent 的 elder_reply；普通闲聊（none/C）用陪伴 Agent 回复
        elder_reply: (family.cat === 'A' || family.cat === 'B')
          ? (family.reply || companion.reply || '嗯，我在听呢。您接着说。')
          : (companion.reply || family.reply || '嗯，我在听呢。您接着说。'),
        memory: null,        // 系统 ← 记忆（故事卡 + 兴趣标签）
        family_action: null, // 子女端 ← 家庭关注（needed / message / quote / src）
        reminder: null,      // 系统辅助 ← A 类自理提醒（老人自管理，不进子女端）
        meta: { mode: 'agent', engine: companion.engine || family.engine || memory.engine || 'agent', error: null }
      };
      // 系统 ← memory（记忆 Agent → 故事卡 + 兴趣标签）
      // 防御：worth_remembering 明确为 false 时，绝不写入故事（即使服务端异常返回了 story_card）
      const worthOk = memory.worth_remembering !== false;
      if (worthOk && memory.story_card && memory.category) {
        r.memory = {
          chapter: memory.category,
          title: memory.story_card.title || '一段回忆',
          content: memory.story_card.content || text,
          tags: (memory.interest_tags || []).slice(0, 4)
        };
      } else if (worthOk && memory.interest_tags && memory.interest_tags.length) {
        r.memory = { chapter: '', title: '', content: text, tags: memory.interest_tags.slice(0, 4) };
      }
      // 系统 ← reminder（A 类：老人自理提醒，不打扰子女）
      if (family.cat === 'A') {
        r.reminder = {
          content: (family.reminder && family.reminder.title) || family.reply || '帮您记着',
          trigger: (family.reminder && family.reminder.when) ? parseWhenStr(family.reminder.when) : undefined
        };
      }
      // 子女端 ← family_action（B 类：message=family_message，quote=original_expression）
      if (family.cat === 'B') {
        r.family_action = {
          needed: true,
          message: family.child_hint || family.sample || '最近状态有些变化，建议主动关心一下。',
          quote: family.sample || '',
          src: (family.kind === 'health') ? 'health' : 'emotion'
        };
      }
      applySideEffects(text, r);
      return r;
    }).catch(function (err) {
      const r = localProcess(text);
      r.meta.mode = 'fallback';
      r.meta.error = err && err.message ? err.message : '三 Agent 服务调用失败';
      return r;
    });
  }

  /* ============================================================
     第二部分 · 本地降级（规则引擎，无 Key 时）
     ============================================================ */
  const RULES = {
    lonely: /冷清|一个人|孤单|寂寞|没人|没意思|想女儿|想儿子|想孩子|想老伴|心里空/,
    health: /腿|膝盖|疼|痛|酸|睡不好|睡不着|头晕|头疼|血压|咳嗽|感冒|不舒服|走不动|没力气|腰|手麻/,
    selfWater: /喝水|口渴/,
    selfMed: /吃药|药|医院|复查|挂号|看医生/,
    selfPlan: /明天|买菜|出门|办事|提醒/,
    selfReminder: /提醒.*?(\d{1,2})\s*[点时:：]/,
    memoryFarm: /种田|下田|插秧|农活|稻田|庄稼/,
    memoryWork: /工厂|上班|工作|车间|师傅|同事/,
    memoryFamily: /老伴|女儿|儿子|孩子|家人|孙子|孙女/,
    memoryPeople: /老师|同学|朋友|战友|班长|邻居/,
    interestFlower: /花|养花|种花|浇水|盆景/,
    interestOpera: /戏曲|听戏|唱戏|京剧|越剧/,
    interestOther: /下棋|象棋|钓鱼|早起|散步|太极|广场舞/,
    thanks: /谢谢|谢谢你|辛苦了/
  };
  const CHAPTER_MAP = [
    { test: RULES.memoryFarm, chapter: '我的童年' },
    { test: RULES.memoryWork, chapter: '我的工作岁月' },
    { test: RULES.memoryFamily, chapter: '我的家庭' },
    { test: RULES.memoryPeople, chapter: '我的难忘的人' }
  ];

  /* 从老人话里提取「时间 + 事项」（用于设置提醒） */
  function parseReminder(t) {
    const m = t.match(/(\d{1,2})\s*[点时:：]/);
    if (!m) return null;
    let h = parseInt(m[1], 10);
    let act = t.slice(m.index + m[0].length).replace(/^(提醒|帮我|记得|我要)/, '').trim();
    if (!act) act = '提醒我一下';
    if (/下午|晚上|傍晚|夜里|晚上|下午/.test(t) && h <= 11) h += 12;
    if (/凌晨|清晨|早上|早晨|一早/.test(t) && h === 12) h = 0;
    h = Math.min(23, Math.max(0, h));
    return { content: act, trigger: String(h).padStart(2, '0') + ':00' };
  }

  function localReply(t) {
    const label = window.YL.elderLabel();
    const rm = parseReminder(t);
    if (rm) return '好嘞，我帮您记住：' + rm.trigger + '，' + rm.content + '。到点我开口提醒您。';
    if (RULES.lonely.test(t)) return '听起来您有点孤单。我在这儿陪着您，慢慢说，我听着呢。要是想孩子了，我帮您把他们的话带过来。';
    if (RULES.health.test(t)) return '哎呀，身体不舒服可别硬撑。您说的我都记下了。这两天要是还这样，一定要跟家里说一声，也可以去看看医生，别嫌麻烦。';
    if (RULES.selfWater.test(t)) return '好嘞，我帮您记住，到点提醒您喝水。';
    if (RULES.selfMed.test(t)) return '记住了，这件事我帮您惦记着，到时候提醒您，别误了。';
    if (RULES.memoryFarm.test(t)) return '您以前种田的事儿我记得呢。那时候一定很辛苦，可也有不少乐子吧？您还记得第一次下地是什么时候吗？';
    if (RULES.memoryWork.test(t)) return '您说起上班那阵子，我就想起您讲过的进厂第一天。您最难忘的同事是谁呀？想听您聊聊。';
    if (RULES.memoryFamily.test(t)) return '听您讲家里人，我心里也暖暖的。您和孩子最开心的一段日子，是什么时候呀？';
    if (RULES.interestFlower.test(t)) return '您之前提到的那盆花最近怎么样啦？要是开花了，您可得跟我说说。';
    if (RULES.interestOpera.test(t)) return '我记得您爱听戏曲。最近有听到什么好听的段子吗？';
    if (RULES.thanks.test(t)) return '不客气。能听您说说话，我就挺高兴的。';
    return '嗯，我在听呢。您接着说，说多少我都记着。';
  }

  function localAnalyze(t) {
    const out = { emotion: 'neutral', levelA: null, levelB: null, memory: null, tags: [] };
    if (RULES.lonely.test(t)) out.emotion = 'lonely';
    else if (RULES.health.test(t)) out.emotion = 'concerned';
    const rm = parseReminder(t);
    if (rm) out.levelA = { type: 'reminder', content: rm.content, trigger: rm.trigger };
    else if (RULES.selfWater.test(t)) out.levelA = { type: 'water', content: '记得多喝点水' };
    else if (RULES.selfMed.test(t)) out.levelA = { type: 'med', content: '按时吃药 / 医院复查' };
    else if (RULES.selfPlan.test(t)) out.levelA = { type: 'plan', content: '出门办事' };
    if (RULES.health.test(t)) {
      const n = window.YL.bumpHealth();
      out.levelB = { type: 'health', suggestion: n >= 2 ? '近期多次提到身体不适，建议主动了解情况。' : '近期提到身体不适，建议主动关心一下。' };
    }
    if (RULES.lonely.test(t)) {
      window.YL.bumpLonely();
      out.levelB = { type: 'lonely', suggestion: '最近表达了孤独情绪，可以多增加交流、多陪陪他。' };
    }
    if (RULES.interestFlower.test(t)) out.tags.push('养花');
    else if (RULES.interestOpera.test(t)) out.tags.push('爱听戏曲');
    else if (RULES.interestOther.test(t)) { const m = t.match(RULES.interestOther); if (m) out.tags.push('喜欢' + m[0]); }
    const hit = CHAPTER_MAP.find(function (m) { return m.test.test(t); });
    if (hit) out.memory = { chapter: hit.chapter, title: '今天聊起的往事', content: t };
    return out;
  }

  function applySideEffects(text, r) {
    // 老人端 ← elder_reply（聊天记录 + 播报数据）
    window.YL.addMessage('me', text);
    window.YL.addMessage('bot', r.elder_reply);
    // 系统 ← reminder（A 类自理提醒，老人自管理）
    if (r.reminder && r.reminder.content) window.YL.addReminder(r.reminder.content, r.reminder.trigger);
    // 子女端 ← family_action（B 类家庭关注，附原话摘录 + 时间 + 建议）
    if (r.family_action && r.family_action.needed && r.family_action.message) {
      const now = new Date();
      const time = (now.getMonth() + 1) + '月' + now.getDate() + '日 ' + String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
      const src = r.family_action.src === 'health' ? 'health' : 'emotion';
      const times = src === 'health' ? window.YL.get().healthCount : window.YL.get().lonelyCount;
      window.YL.addLevelB({ type: r.family_action.src === 'health' ? 'health' : 'lonely', quote: r.family_action.quote || text, time, times, suggestion: r.family_action.message, src });
    }
    // 系统 ← memory（故事卡 + 兴趣标签）
    if (r.memory && r.memory.chapter && r.memory.content) {
      window.YL.addStory(r.memory.chapter, { title: r.memory.title || '一段回忆', content: r.memory.content });
      window.YL.bumpUnderstanding(3);
    }
    if (r.memory && r.memory.tags && r.memory.tags.length) r.memory.tags.forEach(function (t) { window.YL.addTag(t); });
  }

  /* ============================================================
     第三部分 · 对外接口
     ============================================================ */
  function localProcess(text) {
    const a = localAnalyze(text);
    const r = {
      elder_reply: localReply(text),
      memory: null,
      family_action: null,
      reminder: null,
      meta: { mode: 'local', engine: 'local', error: null }
    };
    // 系统 ← reminder（A 类自理提醒）
    if (a.levelA && a.levelA.content) r.reminder = { content: a.levelA.content, trigger: a.levelA.trigger };
    // 子女端 ← family_action（B 类家庭关注）
    if (a.levelB && a.levelB.suggestion) {
      r.family_action = { needed: true, message: a.levelB.suggestion, quote: '', src: a.levelB.type === 'health' ? 'health' : 'emotion' };
    }
    // 系统 ← memory（故事卡 + 兴趣标签）
    if (a.memory && a.memory.chapter && a.memory.content) {
      r.memory = { chapter: a.memory.chapter, title: a.memory.title || '一段回忆', content: a.memory.content, tags: a.tags };
    } else if (a.tags && a.tags.length) {
      r.memory = { chapter: '', title: '', content: text, tags: a.tags };
    }
    applySideEffects(text, r);
    return r;
  }

  /* 自动探测 server.py：依次尝试「同源 /api」→ 常见本机端口，
     哪个有 /api/status 就用哪个（与 v19 完全一致，零配置自动接上）。
     候选：当前页面同源、127.0.0.1:8080、localhost:8080（可扩展）。 */
  let sameOriginProbe = null;
  function probeSameOriginAgent() {
    if (sameOriginProbe !== null) return sameOriginProbe;
    if (location.protocol === 'file:' || location.protocol === 'data:') {
      sameOriginProbe = Promise.resolve(false);
      return sameOriginProbe;
    }
    const candidates = ['', 'http://127.0.0.1:8080', 'http://localhost:8080'];
    if (RENDER_API_BASE) candidates.unshift(RENDER_API_BASE);
    let idx = 0;
    function next() {
      if (idx >= candidates.length) return Promise.resolve(null);
      const base = candidates[idx++];
      const url = base ? (base + '/api/status') : '/api/status';
      return fetch(url).then(function (r) {
        if (!r.ok) return next();
        return r.json().then(function (d) {
          if (d && d.apis) return base;
          return next();
        }).catch(function () { return next(); });
      }).catch(function () { return next(); });
    }
    sameOriginProbe = next().then(function (base) {
      if (base != null) {
        // 自动记录地址（同源存 origin，跨源存完整 base）→ useAI=true，状态条显示「已连接」
        const s = window.YL.get();
        if (!s.settings.agentProxy) window.YL.saveSettings({ agentProxy: base || location.origin });
        return true;
      }
      return false;
    });
    return sameOriginProbe;
  }

  function ask(text) {
    const st = window.YL.get();
    // 1) 已配置三 Agent 服务地址（手动或同源自动）→ 直接走
    if (st.settings.agentProxy && st.settings.agentProxy.trim()) return askAgent(text);
    // 2) 未配置：探测同源 server.py（v19 方式，零配置）；可达则自动用
    const probe = probeSameOriginAgent();
    const decide = function (sameOriginOk) {
      if (sameOriginOk) return askAgent(text);
      // 3) 否则走原逻辑（直连 / 本地）
      if (!st.settings.useAI) return Promise.resolve(localProcess(text));
      const history = window.YL.lastMessages(6).map(function (m) {
        return { role: m.from === 'me' ? 'user' : 'assistant', content: m.text };
      });
      history.push({ role: 'user', content: text });
      return callLLM([{ role: 'system', content: buildSystem() }].concat(history))
        .then(function (content) {
          const parsed = parseResult(content);
          const r = {
            elder_reply: parsed.reply || '嗯，我在听呢。您接着说。',
            memory: null,
            family_action: null,
            reminder: null,
            meta: { mode: 'ai', engine: 'llm', error: null }
          };
          // 系统 ← reminder（A 类自理提醒）
          if (parsed.levelA && parsed.levelA.content) {
            r.reminder = { content: parsed.levelA.content, trigger: parsed.levelA.trigger };
          }
          // 子女端 ← family_action（B 类家庭关注）
          if (parsed.levelB && parsed.levelB.suggestion) {
            r.family_action = { needed: true, message: parsed.levelB.suggestion, quote: '', src: parsed.levelB.type === 'health' ? 'health' : 'emotion' };
          }
          // 系统 ← memory（故事卡 + 兴趣标签）
          // 防御：worth_remembering 明确为 false 时，绝不写入故事（与 Agent 模式对齐）
          const worthOk = parsed.worth_remembering !== false;
          if (worthOk && parsed.memory && parsed.memory.chapter && parsed.memory.content) {
            r.memory = { chapter: parsed.memory.chapter, title: parsed.memory.title || '一段回忆', content: parsed.memory.content, tags: parsed.tags || [] };
          } else if (worthOk && parsed.tags && parsed.tags.length) {
            r.memory = { chapter: '', title: '', content: text, tags: parsed.tags };
          }
          applySideEffects(text, r);
          return r;
        })
        .catch(function (err) {
          const r = localProcess(text);
          r.meta.mode = 'fallback';
          r.meta.error = err && err.message ? err.message : 'AI 调用失败';
          return r;
        });
    };
    if (probe) return probe.then(decide);
    return decide(false);
  }

  /* 聊聊往事问题（记忆驱动） */
  const memoryQuestions = [
    '您小时候最难忘的一件事是什么？',
    '您年轻的时候，最好的朋友是谁呀？',
    '您和老伴第一次见面，还记得吗？',
    '您最拿手的一道菜是怎么学会的？',
    '您这辈子最骄傲的一刻是什么时候？'
  ];

  function proactiveTopic() {
    const tags = window.YL.get().interestTags;
    if (tags.indexOf('养花') >= 0) return '您之前提到的那盆花最近怎么样啦？';
    if (tags.indexOf('爱听戏曲') >= 0) return '我记得您爱听戏曲，最近有听什么好段子吗？';
    return '今天想不想跟我聊聊年轻时候的事儿？';
  }

  window.Agents = { ask, localProcess, memoryQuestions, proactiveTopic, testConnection, mapError, probeServer: probeSameOriginAgent };
})();
