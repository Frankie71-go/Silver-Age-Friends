/* ============================================================
   银龄知音 · 数据层 v2（真实可用）
   - 无预设假数据：首次使用由用户引导设置家人档案
   - 存储层抽象：当前 localStorage；未来可替换为后端存储
   ============================================================ */
(function () {
  'use strict';
  const KEY = 'yinling_zhuyin_v2';

  /* ---------- 内置 API Key（比赛体验链接用） ----------
     把百炼 Key 填到这里，所有访问者打开网页即可用真实大模型，无需各自填 Key。
     注意：内置后 Key 会出现在网页源码中，仅供比赛/演示，结束后请作废该 Key。 */
  const BUILTIN_API_KEY = '';

  /* ---------- 生成家庭码 ---------- */
  function genCode() {
    const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  /* ---------- 空态初始数据 ---------- */
  function fresh() {
    return {
      version: 2,
      /* 用户档案（首次使用引导设置） */
      profile: {
        elderRole: '爸爸',        // 爸爸 / 妈妈 / 爷爷 / 奶奶 …
        elderName: '',            // 老人称呼（可空，默认不填则显示 elderRole）
        childName: '',            // 子女昵称（可空）
        partnerName: '',          // 伙伴名字（家人一起命名，默认小福）
        avatar: 'afu-1',          // 伙伴形象：默认豆包版阿福（喝茶），可选其他 5 张阿福 + 小福星/小猫/小熊
        onBoarded: false,
        firstDay: 0,              // 首次使用日期（用于「陪伴天数」）
        sosContacts: [],          // 紧急联系人（老人自设，可空；SOS 弹层一键拨打）
        elderMemberId: '',        // 多长辈（Phase 1）：本设备长辈在家庭里的成员 ID（bind 后回存）
        childMemberId: '',        // Phase 2：子女端自身在家庭里的成员 ID（bind 后回存，用作 sender_id）
        currentElderId: '',       // Phase 3：子女端「当前查看的长辈」member_id（多对多照护关系）
        languagePreference: 'mandarin'   // Phase 4：方言偏好（mandarin/cantonese/sichuan/shanghai/minnan/hakka/other）
      },
      /* AI 设置 */
      settings: {
        apiKey: BUILTIN_API_KEY,  // 内置 Key 作为默认（体验链接所有访问者可用）；空则用户自填
        apiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        model: 'qwen-plus',
        agentProxy: '',           // 三 Agent 服务地址（server.py，如 http://192.168.1.8:8080），填了优先走它
        useAI: !!BUILTIN_API_KEY, // 是否已启用真实 AI
        guideOff: false           // 语音导览开关
      },
      /* 家人绑定 */
      familyCode: genCode(),
      familyId: '',            // Phase 3：家庭内部唯一 ID（= 'fam-' + familyCode，bind 后回存）
      /* 多长辈（Phase 1）：本设备长辈成员 ID + 家庭缓存（旧数据无此字段，读取处均带兜底） */
      familyElders: [],        // 子女端：云端家庭成员缓存 [{member_id, role, name, avatar, ...}]
      cloudLevelB: {},         // 子女端：按 elder_id 分区的云端 B 类关注缓存
      familyMessages: [],      // Phase 2：子女端本地缓存（自己收发全部）
      inboxMessages: [],       // Phase 2：老人端收件箱本地缓存（收到的）
      careRelationships: [],   // Phase 3：子女端照护关系缓存（「我的长辈」据此渲染）
      /* 隐私授权（老人端控制） */
      consents: {
        shareHealth: false,
        shareEmotion: false,
        summaryOn: true,
        alertOn: false,
        communityAnon: false
      },
      /* 数据（从零积累） */
      messages: [],
      stories: { '我的童年': [], '我的工作岁月': [], '我的家庭': [], '我的难忘的人': [] },
      interestTags: [],
      reminders: [],
      levelB: [],
      childMessages: [],
      understanding: 10,
      healthCount: 0,
      lonelyCount: 0,
      todos: [
        { id: 't1', label: '给长辈打个电话', meta: '聊聊今天过得怎么样', done: false },
        { id: 't2', label: '读一篇新故事', meta: '在「记忆」里看看', done: false },
        { id: 't3', label: '给长辈留句话', meta: '打开就能听到', done: false },
        { id: 't4', label: '做一次了解度小测', meta: '看看我有多懂长辈', done: false }
      ],
      quizScore: null,
      /* 社区（长期愿景：经授权匿名汇总） */
      community: {
        loc: '深圳市 · 南山区',
        needs: [],            // 老人说的需要（匿名聚合）
        joined: []            // 报名参加的活动
      }
    };
  }

  /* ---------- 存储层（可替换为后端） ---------- */
  const Store = {
    load() {
      let s = null;
      try {
        const raw = localStorage.getItem(KEY);
        if (raw) s = JSON.parse(raw);
      } catch (e) { /* ignore */ }
      if (!s) { s = fresh(); Store.save(s); return s; }
      // 兜底：已有数据但没配 Key / 没配代理 → 自动套用内置 Key（体验链接所有访问者可用真实 AI）
      if (BUILTIN_API_KEY && !(s.settings && s.settings.apiKey) && !(s.settings && s.settings.agentProxy)) {
        s.settings = s.settings || {};
        s.settings.apiKey = BUILTIN_API_KEY;
        s.settings.useAI = true;
        Store.save(s);
      }
      return s;
    },
    save(s) {
      try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* ignore */ }
    },
    clear() {
      try { localStorage.removeItem(KEY); } catch (e) {}
    }
  };

  /* ---------- 便捷操作 ---------- */
  const API = {
    get() { return Store.load(); },
    update(fn) { const s = Store.load(); fn(s); Store.save(s); return s; },
    reset() { Store.clear(); return fresh(); },

    /* 档案与设置 */
    saveProfile(patch) {
      return API.update(s => {
        Object.assign(s.profile, patch);
        if (patch.onBoarded) s.profile.onBoarded = true;
        if (s.profile.onBoarded && !s.profile.firstDay) s.profile.firstDay = Date.now();
      });
    },
    saveSettings(patch) {
      return API.update(s => {
        Object.assign(s.settings, patch);
        const customBase = !!(s.settings.apiBase && s.settings.apiBase.trim() && s.settings.apiBase !== 'https://dashscope.aliyuncs.com/compatible-mode/v1');
        const agentProxy = !!(s.settings.agentProxy && s.settings.agentProxy.trim());
        s.settings.useAI = !!(s.settings.apiKey && s.settings.apiKey.trim()) || customBase || agentProxy;
      });
    },
    regenerateCode() {
      return API.update(s => { s.familyCode = genCode(); });
    },

    /* 多长辈（Phase 1） */
    saveElderMemberId(id) {
      return API.update(s => { if (id) s.profile.elderMemberId = id; });
    },
    setFamilyElders(list) {
      return API.update(s => { s.familyElders = Array.isArray(list) ? list : []; });
    },
    setCloudLevelB(elderId, items) {
      return API.update(s => {
        s.cloudLevelB = s.cloudLevelB || {};
        s.cloudLevelB[elderId] = Array.isArray(items) ? items : [];
      });
    },

    /* Phase 2：双向家庭消息（本地缓存 + 云端优先） */
    saveChildMemberId(id) {
      return API.update(s => { if (id) s.profile.childMemberId = id; });
    },

    /* Phase 3：家庭关系模型（多对多照护） */
    saveFamilyId(id) {
      return API.update(s => { if (id) s.familyId = id; });
    },
    setCareRelationships(list) {
      return API.update(s => { s.careRelationships = Array.isArray(list) ? list.slice() : []; });
    },
    getCareRelationships() {
      const s = Store.load();
      return s.careRelationships || [];
    },
    saveCurrentElderId(id) {
      return API.update(s => { if (id) s.profile.currentElderId = id; });
    },
    // 方言偏好（Phase 4）：mandarin/cantonese/sichuan/shanghai/minnan/hakka/other
    saveLanguagePreference(lang) {
      return API.update(s => { if (lang) s.profile.languagePreference = lang; });
    },
    languagePreference() {
      const s = Store.load();
      return s.profile.languagePreference || 'mandarin';
    },
    // 当前查看的长辈：显式选择优先，否则取「我的长辈」第一位，否则本机长辈
    currentElderId() {
      const s = Store.load();
      if (s.profile.currentElderId) return s.profile.currentElderId;
      const elders = (s.familyElders || []).filter(m => m.role === 'elder');
      if (elders.length) return elders[0].member_id;
      return s.profile.elderMemberId || s.familyCode || '';
    },
    // 子女端：拉取自己发出 + 收到的全部家庭消息（云端），按时间升序缓存
    setFamilyMessages(list) {
      return API.update(s => { s.familyMessages = Array.isArray(list) ? list.slice() : []; });
    },
    // 老人端：收件箱（云端收到的），按时间升序缓存
    setInboxMessages(list) {
      return API.update(s => { s.inboxMessages = Array.isArray(list) ? list.slice() : []; });
    },

    /* 隐私授权 */
    setConsent(key, val) {
      return API.update(s => { s.consents[key] = !!val; });
    },

    /* 聊天 */
    addMessage(from, text) {
      const now = new Date();
      const hh = String(now.getHours()).padStart(2, '0');
      const mm = String(now.getMinutes()).padStart(2, '0');
      API.update(s => s.messages.push({ from, text, time: hh + ':' + mm }));
    },
    lastMessages(n) {
      const s = Store.load();
      return s.messages.slice(-(n || 10));
    },

    /* 记忆 */
    addStory(chapter, story) {
      return API.update(s => {
        if (!s.stories[chapter]) s.stories[chapter] = [];
        s.stories[chapter].unshift({ title: story.title || '一段回忆', content: story.content || '', lit: true, voice: true, time: story.time || API.todayStr() });
      });
    },
    addTag(tag) {
      if (!tag) return;
      API.update(s => { if (!s.interestTags.includes(tag)) s.interestTags.push(tag); });
    },
    addReminder(content, trigger) {
      if (!content) return;
      API.update(s => {
        const exists = s.reminders.some(x => x.content === content);
        if (!exists) {
          s.reminders.unshift({ id: 'r' + Date.now(), content, type: 'self', status: 'active', time: API.todayStr(), trigger: trigger || '' });
        } else {
          s.reminders = s.reminders.map(x => x.content === content ? Object.assign(x, { trigger: trigger || x.trigger }) : x);
        }
        if (s.reminders.length > 12) s.reminders.pop();
      });
    },

    /* 陪伴天数 */
    getDaysUsed() {
      const s = Store.load();
      if (!s.profile.firstDay) return 1;
      return Math.max(1, Math.floor((Date.now() - s.profile.firstDay) / 86400000) + 1);
    },

    /* 家庭连接 Agent */
    addLevelB(item) {
      return API.update(s => {
        s.levelB.unshift(item);
        if (s.levelB.length > 20) s.levelB.pop();
      });
    },
    bumpHealth() { let c = 0; API.update(s => { s.healthCount += 1; c = s.healthCount; }); return c; },
    bumpLonely() { let c = 0; API.update(s => { s.lonelyCount += 1; c = s.lonelyCount; }); return c; },

    /* 子女留言 */
    addChildMessage(text) {
      return API.update(s => {
        s.childMessages.unshift({ text, time: API.todayStr() + ' ' + new Date().toTimeString().slice(0, 5) });
      });
    },

    /* 清单与小测 */
    markTodo(id, done) {
      API.update(s => { const t = s.todos.find(x => x.id === id); if (t) t.done = done; });
    },
    setQuizScore(score) {
      API.update(s => { s.quizScore = score; s.understanding = Math.min(96, Math.max(10, Math.round(score))); });
    },
    bumpUnderstanding(delta) {
      API.update(s => { s.understanding = Math.min(96, Math.max(5, s.understanding + (delta || 3))); });
    },

    /* 社区（匿名聚合，需授权） */
    addCommunityNeed(text) {
      if (!text) return;
      API.update(s => {
        s.community.needs.unshift({ text, time: API.todayStr() });
        if (s.community.needs.length > 10) s.community.needs.pop();
      });
    },
    joinCommunity(act) {
      API.update(s => { if (!s.community.joined.includes(act)) s.community.joined.unshift(act); });
    },
    setCommunityLoc(loc) {
      API.update(s => { if (loc) s.community.loc = loc; });
    },

    /* 工具 */
    todayStr() {
      const d = new Date();
      return (d.getMonth() + 1) + '月' + d.getDate() + '日';
    },
    partnerName() { return Store.load().profile.partnerName || '小福'; },
    elderLabel() { const p = Store.load().profile; return p.elderName || p.elderRole || '家人'; },

    /* 多长辈（Phase 1）：读取辅助（旧数据无字段 → 兜底） */
    elderMemberId() { return Store.load().profile.elderMemberId || ''; },
    /* 本设备的长辈标识：已回存 member_id 用 member_id，否则退回 familyCode（兼容旧设备/旧数据） */
    deviceElderId() { const s = Store.load(); return s.profile.elderMemberId || s.familyCode || ''; },
    getFamilyElders() { const s = Store.load(); return s.familyElders || []; },
    getCloudLevelB(elderId) {
      const s = Store.load();
      const m = s.cloudLevelB || {};
      return (elderId && m[elderId]) || [];
    }
  };

  window.YL = API;
})();
