/* ============================================================
   银龄知音 · 家庭共享同步层（Phase 1 · CloudBase 可选）
   老人端 / 子女端 → server.py → CloudBase（前端永不直连云）
   - 老人端进入：静默绑定 elder（建家庭 + family_members 成员，回存 elderMemberId）
   - 子女端进入：绑定 child → 拉取成员列表 → 按 elder_id 分别读取 /api/family-updates
   - 多长辈：云端 B 类关注按 elder_id 分区缓存 cloudLevelB，互不覆盖
   - CloudBase 不可用：静默回退，保留 localStorage 现有渲染（Demo 不崩）
   - child_id 仅为 MVP 临时家庭成员标识，非正式用户身份
   ============================================================ */
(function () {
  'use strict';
  var KEY = 'yinling_zhuyin_v2';
  var BIND = '/api/family/bind';
  var UPDATES = '/api/family-updates';
  var MESSAGES = '/api/family-messages';

  function base() {
    var s = window.YL.get();
    return (s.settings.agentProxy || '').replace(/\/+$/, '');
  }
  function familyCode() {
    var urlCode = new URLSearchParams(location.search).get('family');
    return (urlCode || window.YL.get().familyCode || '').trim().toUpperCase();
  }
  function childId() {
    var s = window.YL.get();
    if (s.profile.childId) return s.profile.childId;
    var id = 'c' + Math.random().toString(36).slice(2, 8);
    window.YL.saveProfile({ childId: id });
    return id;
  }
  function post(path, body) {
    return fetch(base() + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  }
  function get(path) {
    return fetch(base() + path).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  }

  /* 把云端 updates 合并进 localStorage.levelB（云端优先，标注 _cloud），供现有渲染使用。
     仅用于「成员列表拉取失败」时的旧行为回退。 */
  function mergeCloudUpdates(list) {
    if (!list || !list.length) return false;
    var mapped = list.filter(function (u) { return u && u.category === 'B'; }).map(function (u) {
      return toLevelB(u, u.elder_id || '');
    });
    if (!mapped.length) return false;
    try {
      var s = JSON.parse(localStorage.getItem(KEY) || '{}');
      var local = (s.levelB || []).filter(function (b) { return !b._cloud; });
      s.levelB = mapped.concat(local).slice(0, 20);
      localStorage.setItem(KEY, JSON.stringify(s));
      return true;
    } catch (e) { return false; }
  }

  /* 云端 update → 现有 levelB 渲染形状（带 _cloud / _elder_id 标注） */
  function toLevelB(u, elderId) {
    var text = u.message || '';
    var src = /疼|痛|不舒服|难受|头晕|血压|血糖|咳嗽|发烧|乏力|没劲|心慌|气短|腿|膝盖/.test(text) ? 'health' : 'emotion';
    var time = (u.created_at || '').slice(5, 16).replace('T', ' ');   // "MM-DD HH:MM"
    return {
      type: src === 'health' ? 'health' : 'lonely',
      quote: u.original_expression || '',
      time: time,
      times: 1,
      suggestion: text,
      src: src,
      _cloud: true,
      _elder_id: u.elder_id || elderId
    };
  }

  /* 按长辈分区缓存云端 B 类关注（互不覆盖，支持多长辈） */
  function mergeCloudUpdatesPerElder(list, elderId) {
    if (!list || !list.length) return false;
    var mapped = list.filter(function (u) { return u && u.category === 'B'; })
      .map(function (u) { return toLevelB(u, elderId); });
    if (!mapped.length) return false;
    window.YL.setCloudLevelB(elderId, mapped);
    return true;
  }

  /* 子女端：拉取「我的长辈」（caregiver 有照护关系的 elder）并分长辈拉取云端更新（失败静默回退） */
  function loadMembers(c, caregiverId) {
    var qs = '?family_code=' + encodeURIComponent(c);
    if (caregiverId) qs += '&caregiver_id=' + encodeURIComponent(caregiverId);
    return get('/api/family/members' + qs).then(function (res2) {
      var elders = [];
      if (res2 && Array.isArray(res2.members)) {
        window.YL.setFamilyElders(res2.members);
        elders = res2.members;
      }
      if (res2 && Array.isArray(res2.relationships)) {
        window.YL.setCareRelationships(res2.relationships);
      }
      if (elders.length && caregiverId) {
        var jobs = elders.map(function (e) {
          return get(UPDATES + '?family_code=' + encodeURIComponent(c) +
                     '&elder_id=' + encodeURIComponent(e.member_id) +
                     '&caregiver_id=' + encodeURIComponent(caregiverId)).then(function (r) {
            if (r && r.updates) mergeCloudUpdatesPerElder(r.updates, e.member_id);
          });
        });
        return Promise.all(jobs);
      }
      // members 拉取失败 / 为空 → 回退：拉该 caregiver 聚合更新（按 elder_id 分区），保持渲染
      if (caregiverId) {
        return get(UPDATES + '?family_code=' + encodeURIComponent(c) +
                   '&caregiver_id=' + encodeURIComponent(caregiverId)).then(function (r2) {
          if (r2 && r2.updates) mergeCloudUpdatesByElder(r2.updates);
        });
      }
      return Promise.resolve();
    }).catch(function () {
      // 网络失败：保留 localStorage 现有渲染（Demo 不崩）
    });
  }

  /* 聚合 updates（无 elder_id 过滤）按 elder_id 分区写入 cloudLevelB（回退路径用） */
  function mergeCloudUpdatesByElder(list) {
    if (!list || !list.length) return false;
    var byElder = {};
    list.forEach(function (u) {
      if (!u || u.category !== 'B') return;
      var eid = u.elder_id || '';
      if (!byElder[eid]) byElder[eid] = [];
      byElder[eid].push(toLevelB(u, eid));
    });
    Object.keys(byElder).forEach(function (eid) {
      window.YL.setCloudLevelB(eid, byElder[eid]);
    });
    return Object.keys(byElder).length > 0;
  }

  /* Phase 2：子女端拉取自己收发全部家庭消息（云端，带 caregiver_id 权限校验）；老人端拉取自己收件箱 */
  function loadChildMessages(c, childMemberId) {
    if (!childMemberId) return Promise.resolve();
    return get(MESSAGES + '?family_code=' + encodeURIComponent(c) +
               '&member_id=' + encodeURIComponent(childMemberId) +
               '&caregiver_id=' + encodeURIComponent(childMemberId)).then(function (r) {
      if (r && r.messages) window.YL.setFamilyMessages(r.messages);
    }).catch(function () {});
  }
  function loadElderInbox(c, elderMemberId) {
    if (!elderMemberId) return Promise.resolve();
    return get(MESSAGES + '?family_code=' + encodeURIComponent(c) +
               '&member_id=' + encodeURIComponent(elderMemberId)).then(function (r) {
      if (r && r.messages) window.YL.setInboxMessages(r.messages);
    }).catch(function () {});
  }
  function sendMessage(body) {
    return post(MESSAGES, body).then(function (r) { return r; }).catch(function () { return null; });
  }
  function markRead(c, memberId, ids) {
    return post(MESSAGES + '/read', { family_code: c, member_id: memberId, message_ids: ids || null })
      .then(function (r) { return r; }).catch(function () { return null; });
  }

  /* 入口：elder 静默绑定（回存成员 ID）；child 绑定后拉取成员 + 分长辈更新并回调刷新（失败静默） */
  function init(done) {
    var page = document.body.getAttribute('data-page');
    var c = familyCode();
    var b = base();
    if (!c || !b) { if (done) done(); return; }
    var role = page === 'elder' ? 'elder' : 'child';
    var body = { family_code: c, role: role };
    if (role === 'elder') {
      var st = window.YL.get();
      body.name = st.profile.elderName || st.profile.elderRole || '长辈';
      body.avatar = st.profile.avatar || '';
      body.member_id = st.profile.elderMemberId || '';   // 重绑定复用已有成员 ID
    } else {
      body.child_id = childId();
      body.name = window.YL.get().profile.childName || '';
    }
    post(BIND, body).then(function (res) {
      if (!res) { if (done) done(); return; }
      if (role === 'elder') {
        var emid = res.elder_id || window.YL.deviceElderId();
        if (res.elder_id) window.YL.saveElderMemberId(res.elder_id);
        loadElderInbox(c, emid).then(function () { if (done) done(); });
      } else {
        var cmid = res.member && res.member.member_id;
        if (cmid) window.YL.saveChildMemberId(cmid);
        if (res.family_id) window.YL.saveFamilyId(res.family_id);
        if (res.relationships) window.YL.setCareRelationships(res.relationships);
        loadMembers(c, cmid).then(function () {
          return loadChildMessages(c, cmid);
        }).then(function () { if (done) done(); });
      }
    }).catch(function () { if (done) done(); });
  }

  window.FamilySync = {
    init: init, familyCode: familyCode, childId: childId,
    loadChildMessages: loadChildMessages, loadElderInbox: loadElderInbox,
    sendMessage: sendMessage, markRead: markRead
  };
})();
