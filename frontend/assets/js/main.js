/* ============================================================
   银龄知音 · 页面交互 v2（真实可用）
   老人端 / 子女端 / 落地页
   ============================================================ */
(function () {
  'use strict';

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  /* ---------- 通用 ---------- */
  function initReveal() {
    var els = $$('.reveal');
    if (!('IntersectionObserver' in window)) { els.forEach(function (e) { e.classList.add('in'); }); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); }
      });
    }, { threshold: 0.12 });
    els.forEach(function (e) { io.observe(e); });
  }

  function toast(msg) {
    var el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { el.classList.add('show'); }, 10);
    setTimeout(function () { el.classList.remove('show'); setTimeout(function () { el.remove(); }, 300); }, 2800);
  }

  /* 最近一次 AI 调用失败原因（供模式条提示） */
  var aiFailReason = '';
  window.YL.toast = toast;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  /* ============================================================
     伙伴形象：豆包版阿福（6 张图，默认 afu-1）+ SVG 备选（小福星/小猫/小熊）
     · 家人可以一起选：默认显示豆包阿福，设置里可换其他造型
     ============================================================ */
  var AVATARS = {
    'afu-1': '<img src="assets/img/afu-1.jpg" alt="阿福（喝茶）">',
    'afu-2': '<img src="assets/img/afu-2.jpg" alt="阿福（拿工具）">',
    'afu-3': '<img src="assets/img/afu-3.jpg" alt="阿福（听歌）">',
    'afu-4': '<img src="assets/img/afu-4.jpg" alt="阿福（撑伞）">',
    'afu-5': '<img src="assets/img/afu-5.jpg" alt="阿福（拿灯）">',
    'afu-6': '<img src="assets/img/afu-6.jpg" alt="阿福（听广播）">',
    star: '<svg viewBox="0 0 64 64"><ellipse cx="32" cy="37" rx="21" ry="19" fill="#E07A5F"/><path d="M15 23 Q9 9 24 15 Q17 19 15 23Z" fill="#D96A4C"/><path d="M49 23 Q55 9 40 15 Q47 19 49 23Z" fill="#D96A4C"/><ellipse cx="19" cy="41" rx="4" ry="2.4" fill="#F4A88E"/><ellipse cx="45" cy="41" rx="4" ry="2.4" fill="#F4A88E"/><circle cx="24.5" cy="35" r="3.1" fill="#4A2F23"/><circle cx="39.5" cy="35" r="3.1" fill="#4A2F23"/><circle cx="25.6" cy="33.8" r="1" fill="#fff"/><circle cx="40.6" cy="33.8" r="1" fill="#fff"/><path d="M27 42 Q32 47 37 42" stroke="#8A3E22" stroke-width="2.6" fill="none" stroke-linecap="round"/><path d="M32 19 q-4 -5 0 -8 q4 3 0 8z" fill="#3E7C54"/></svg>',
    cat: '<svg viewBox="0 0 64 64"><path d="M20 20 L16 8 L27 16 L32 12 L37 16 L48 8 L44 20 Q48 36 32 36 Q16 36 20 20Z" fill="#E89A6E"/><path d="M20 22 Q24 20 26 24 M38 24 Q40 20 44 22" stroke="#8A4B2A" stroke-width="2" fill="none"/><circle cx="26" cy="26" r="2.6" fill="#4A2F23"/><circle cx="38" cy="26" r="2.6" fill="#4A2F23"/><path d="M28 31 Q32 35 36 31" stroke="#8A4B2A" stroke-width="2" fill="none" stroke-linecap="round"/><path d="M12 46 Q32 54 52 46 Q52 60 32 60 Q12 60 12 46Z" fill="#E89A6E"/><path d="M20 44 Q14 50 18 56 M44 44 Q50 50 46 56" stroke="#8A4B2A" stroke-width="2" fill="none"/></svg>',
    bear: '<svg viewBox="0 0 64 64"><circle cx="16" cy="18" r="8" fill="#C98D5E"/><circle cx="48" cy="18" r="8" fill="#C98D5E"/><circle cx="16" cy="18" r="4" fill="#EAD0B2"/><circle cx="48" cy="18" r="4" fill="#EAD0B2"/><circle cx="32" cy="34" r="22" fill="#C98D5E"/><ellipse cx="32" cy="32" rx="15" ry="13" fill="#EAD0B2"/><circle cx="24" cy="32" r="2.6" fill="#4A2F23"/><circle cx="40" cy="32" r="2.6" fill="#4A2F23"/><path d="M28 39 Q32 43 36 39" stroke="#4A2F23" stroke-width="2.4" fill="none" stroke-linecap="round"/></svg>'
  };
  var AVATAR_NAMES = {
    'afu-1': '阿福·喝茶', 'afu-2': '阿福·工具', 'afu-3': '阿福·听歌', 'afu-4': '阿福·撑伞', 'afu-5': '阿福·台灯', 'afu-6': '阿福·广播',
    star: '小福星', cat: '小猫', bear: '小熊'
  };
  function avatarHtml(key) { return AVATARS[key] || AVATARS['afu-1']; }
  function currentAvatar() { return window.YL.get().profile.avatar || 'afu-1'; }

  /* ============================================================
     老人端 elder.html
     ============================================================ */
  function initElder() {
    var chat = $('#chat');
    var micBtn = $('#micBtn');
    var micHint = $('#micHint');
    var recording = false;

    /* ---------- 渲染聊天 ---------- */
    function renderChat() {
      if (!chat) return;
      chat.innerHTML = '';
      var msgs = window.YL.get().messages;
      if (!msgs.length) {
        chat.innerHTML =
          '<div class="afu-hero">' +
          '<div class="afu-big">' + avatarHtml(currentAvatar()) + '</div>' +
          '<div style="font-size:28px;font-weight:900;color:var(--c-brand-dark)">' + esc(window.YL.partnerName()) + '一直陪着您</div>' +
          '<div style="font-size:19px;color:var(--c-text-2);margin-top:8px">想说什么，就点一下下面的大麦克风。</div>' +
          '</div>';
        return;
      }
      msgs.forEach(function (m) { appendMsg(m.from, m.text, m.time, false); });
      scrollChat();
    }
    function scrollChat() { if (chat) chat.scrollTop = chat.scrollHeight; }
    function appendMsg(from, text, time, animate) {
      if (!chat) return;
      // 发第一条消息时移除空态大阿福
      var hero = chat.querySelector('.afu-hero');
      if (hero) hero.remove();
      var div = document.createElement('div');
      div.className = 'msg ' + (from === 'me' ? 'me' : 'bot');
      if (animate) div.classList.add('pop');
      var who = from === 'me' ? window.YL.get().profile.elderRole : window.YL.partnerName();
      var av = document.createElement('div');
      av.className = 'avatar';
      av.style.background = from === 'me' ? 'var(--c-blue)' : 'transparent';
      av.innerHTML = from === 'me'
        ? '<svg viewBox="0 0 24 24" fill="currentColor" width="26" height="26"><path d="M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zm0 2c-4.4 0-8 2.2-8 5v3h16v-3c0-2.8-3.6-5-8-5z"/></svg>'
        : avatarHtml(currentAvatar());
      var bub = document.createElement('div');
      bub.className = 'bubble';
      var w = document.createElement('div');
      w.className = 'who';
      w.textContent = who;
      var p = document.createElement('p');
      p.textContent = text;
      var tm = document.createElement('div');
      tm.style.cssText = 'font-size:15px;opacity:.65;margin-top:8px;font-weight:500';
      tm.textContent = time || '';
      bub.appendChild(w); bub.appendChild(p); if (time) bub.appendChild(tm);
      div.appendChild(av); div.appendChild(bub);
      chat.appendChild(div);
    }

    /* ---------- 模式提示条 ---------- */
    function renderModeBanner() {
      var b = $('#modeBanner');
      if (!b) return;
      var st = window.YL.get();
      if (st.settings.useAI && aiFailReason) {
        b.style.display = 'flex';
        b.innerHTML =
          '<svg viewBox="0 0 24 24" fill="currentColor" width="22" height="22"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 5h-2v6h2V7zm0 8h-2v2h2v-2z"/></svg>' +
          '<span class="grow">已填 Key，但 AI 连不上：' + esc(aiFailReason) + '。已用基础模式。</span>' +
          '<button class="mini" id="goAi">去设置</button>';
        $('#goAi').addEventListener('click', function () { openSettings(); });
        return;
      }
      if (st.settings.useAI) {
        b.style.display = 'none';
      } else {
        var isFile = location.protocol === 'file:' || location.protocol === 'data:';
        b.style.display = 'flex';
        b.innerHTML =
          '<svg viewBox="0 0 24 24" fill="currentColor" width="22" height="22"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 5h-2v6h2V7zm0 8h-2v2h2v-2z"/></svg>' +
          (isFile
            ? '<span class="grow">现在是直接打开文件，接不了大模型。<b>请用 http://localhost:8080/elder.html 打开</b>（先运行 server.py），或填 Key 直连。</span>'
            : '<span class="grow">还没接上 AI 大脑，现在是基础模式。</span>') +
          '<button class="mini" id="goAi">' + (isFile ? '填 Key 直连' : '填 Key 启用真实 AI') + '</button>';
        $('#goAi').addEventListener('click', function () { openSettings(); });
      }
    }

    /* ---------- 处理一句话（真实 AI / 本地降级 / 语音命令） ---------- */
    function switchTab(target) {
      $$('[data-elder-tab]').forEach(function (t) {
        t.classList.toggle('active', t.getAttribute('data-elder-tab') === target);
      });
      $('#pageTalk').style.display = target === 'talk' ? 'block' : 'none';
      $('#pageStory').style.display = target === 'story' ? 'block' : 'none';
      $('#pageCommunity').style.display = target === 'community' ? 'block' : 'none';
      if (target === 'story') { renderStories(); renderTags(); renderChildMessages(); markInboxRead(); }
      if (target === 'community') renderCommunity();
    }
    function cnNum(x) { return { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5 }[x] || 1; }
    function voiceCommand(text) {
      if (/看故事|我的故事|故事书|打开故事/.test(text)) return 'story';
      if (/看社区|看看社区|社区活动|老伙伴|社区/.test(text)) return 'community';
      if (/回聊天|说说话|回到聊天|聊聊天|回到说|回到聊天页/.test(text)) return 'talk';
      if (/联系家人|打电话|紧急|救命|找女儿|找儿子|打120/.test(text)) return 'sos';
      return null;
    }
    function handleUtter(text) {
      text = (text || '').trim();
      if (!text) return;
      appendMsg('me', text, '', true);
      scrollChat();
      micHint.textContent = window.YL.partnerName() + '在听……';
      var cmd = voiceCommand(text);
      if (cmd === 'story') { switchTab('story'); var r1 = '好，这就带您去看故事书。'; window.YL.addMessage('bot', r1); appendMsg('bot', r1, '', true); if (window.Voice.canSpeak()) window.Voice.speak(r1); scrollChat(); micHint.textContent = '想说什么，点一下麦克风'; return; }
      if (cmd === 'community') { switchTab('community'); var r2 = '好的，这是社区的街坊活动。'; window.YL.addMessage('bot', r2); appendMsg('bot', r2, '', true); if (window.Voice.canSpeak()) window.Voice.speak(communitySpeakText()); scrollChat(); micHint.textContent = '想说什么，点一下麦克风'; return; }
      if (cmd === 'talk') { switchTab('talk'); var r3 = '好，回到聊天。想说什么就说。'; window.YL.addMessage('bot', r3); appendMsg('bot', r3, '', true); if (window.Voice.canSpeak()) window.Voice.speak(r3); scrollChat(); micHint.textContent = '想说什么，点一下麦克风'; return; }
      if (cmd === 'sos') { openSOS(); var r4 = '好的，这就帮您联系家人。'; window.YL.addMessage('bot', r4); appendMsg('bot', r4, '', true); scrollChat(); micHint.textContent = '想说什么，点一下麦克风'; return; }
      // 语音报名社区活动
      var joinable = $$('[data-join]').map(function (b) { return b.getAttribute('data-join'); });
      var mIdx = text.match(/报名第?([一二三四五1-5])个/);
      var actName = null;
      if (mIdx) actName = joinable[cnNum(mIdx[1]) - 1];
      else {
        var m2 = text.match(/(?:报名|参加|想去)(.+)/);
        if (m2) {
          var key = m2[1].replace(/吧|活动|那个|这个/g, '').trim();
          actName = joinable.filter(function (a) { return a.indexOf(key) >= 0 || key.indexOf(a) >= 0; })[0] || null;
        }
      }
      if (actName) {
        window.YL.joinCommunity(actName);
        renderCommunity();
        var r5 = '好嘞，帮您报名了' + actName + '，到点我会提醒您。';
        window.YL.addMessage('bot', r5); appendMsg('bot', r5, '', true);
        if (window.Voice.canSpeak()) window.Voice.speak(r5);
        scrollChat(); micHint.textContent = '想说什么，点一下麦克风';
        return;
      }
      window.Agents.ask(text).then(function (r) {
        // 老人端 ← elder_reply（上屏 + 播报）
        appendMsg('bot', r.elder_reply, '', true);
        scrollChat();
        micHint.textContent = '想说什么，点一下麦克风';
        if (window.Voice.canSpeak()) window.Voice.speak(r.elder_reply);
        if (r.meta && r.meta.mode === 'fallback') {
          var reason = window.Agents.mapError ? window.Agents.mapError(r.meta.error) : 'AI 暂时连不上';
          aiFailReason = reason;
          toast('AI 连不上：' + reason + '。已用基础模式回复');
          renderModeBanner();
        } else {
          aiFailReason = '';
          renderModeBanner();
        }
        // 系统 ← reminder（A 类自理提醒）
        if (r.reminder && r.reminder.content) { toast('已帮您记下：' + r.reminder.content); renderReminders(); }
        // 子女端 ← family_action（B 类家庭关注）
        if (r.family_action && r.family_action.needed) toast('这件事我会留意，也会跟家里说一声。');
        // 系统 ← memory（故事卡 / 兴趣标签）
        if (r.memory && r.memory.content) { toast('您讲的故事，我记下了。'); if ($('#storyGrid')) renderStories(); }
        if (r.memory && r.memory.tags && r.memory.tags.length) renderTags();
      });
    }

    /* ---------- 麦克风（Phase 4：方言云 ASR 优先，失败降级浏览器识别） ---------- */
    var cloudMode = false;
    function micDone() { micBtn.classList.remove('recording'); recording = false; cloudMode = false; }
    function tryBrowserListen() {
      if (!window.Voice.canListen()) {
        micDone();
        micHint.textContent = '没听清，您再说一遍，或者点“打字”告诉我';
        toast('这个浏览器不支持语音，您可以打字');
        $('#dockType').click();
        return;
      }
      recording = true;
      micBtn.classList.add('recording');
      micHint.textContent = '正在听，您慢慢说……再说一遍请点一下';
      window.Voice.listen({
        onresult: function (t) { micDone(); handleUtter(t); },
        onerror: function () { micDone(); micHint.textContent = '没听清，您再说一遍，或者换个说法告诉我；也可以点“打字”'; toast('没听清，您慢慢说'); },
        onend: function () { micBtn.classList.remove('recording'); if (recording) { recording = false; cloudMode = false; micHint.textContent = '想说什么，点一下麦克风'; } }
      });
    }
    micBtn.addEventListener('click', function () {
      if (recording) {
        // 云端录音：recorder 已就绪 → stop（走 onstop→ASR）；未就绪 → stopCloudListen 返回 false，立即复位 UI
        if (cloudMode) { if (window.Voice.stopCloudListen() === false) micDone(); }
        else window.Voice.stopListen();
        return;
      }
      var lang = window.YL.languagePreference() || 'mandarin';
      if (window.Voice.canCloudListen()) {
        // 云优先：MediaRecorder 录音 → /api/asr（方言参数）
        recording = true; cloudMode = true;
        micBtn.classList.add('recording');
        micHint.textContent = '正在听，您慢慢说……再说一遍请点一下';
        window.Voice.cloudListen(lang, window.YL.deviceElderId() || '', window.YL.get().familyCode || '', {
          onresult: function (t) { micDone(); handleUtter(t); },
          onerror: function () {
            micDone();
            // 云 ASR 不可用/失败 → 降级浏览器识别；仍不支持则低负担提示（无技术术语）
            micHint.textContent = '没听清，您再说一遍，或者换个说法告诉我；也可以点“打字”';
            tryBrowserListen();
          }
        });
      } else {
        tryBrowserListen();
      }
    });

    /* ---------- 打字 ---------- */
    var typeBar = $('#typeBar'), typeInput = $('#typeInput');
    $('#dockType').addEventListener('click', function () {
      var show = typeBar.style.display === 'none' || !typeBar.style.display;
      typeBar.style.display = show ? 'flex' : 'none';
      if (show) typeInput.focus();
    });
    function sendTyped() { var v = typeInput.value.trim(); if (!v) return; typeInput.value = ''; handleUtter(v); }
    $('#sendBtn').addEventListener('click', sendTyped);
    typeInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') sendTyped(); });

    /* ---------- 便捷操作：设提醒 / 声控 ---------- */
    $('#dockRemind').addEventListener('click', function () {
      $('#rmInput').value = '';
      $('#reminderSheet').classList.add('show');
    });
    $('#rmSave').addEventListener('click', function () {
      var v = $('#rmInput').value.trim();
      if (!v) { toast('先写一下几点、干什么'); return; }
      window.Agents.ask(v).then(function () {
        $('#reminderSheet').classList.remove('show');
        renderReminders();
      });
    });
    $$('#rmQuick .chip').forEach(function (c) {
      c.addEventListener('click', function () {
        window.Agents.ask(c.textContent.trim()).then(function () { $('#reminderSheet').classList.remove('show'); renderReminders(); });
      });
    });
    $$('#vcChips .chip').forEach(function (c) {
      c.addEventListener('click', function () {
        var t = c.textContent.trim();
        $('#voiceSheet').classList.remove('show');
        if (t === '我想看故事') { $('#commTab').click(); return; }
        if (t === '给女儿打电话') { $('#sosBtn').click(); return; }
        handleUtter(t);
      });
    });

    /* ---------- 故事书架（预览版风格：章节列表 + 展开回听） ---------- */
    var CHAPTER_ICON = {
      '我的童年': '<svg viewBox="0 0 24 24" fill="none" stroke="#C96F4A" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M9 9h6M9 13h6M9 17h4"/></svg>',
      '我的工作岁月': '<svg viewBox="0 0 24 24" fill="none" stroke="#C96F4A" stroke-width="1.8"><rect x="3" y="7" width="18" height="12" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/></svg>',
      '我的家庭': '<svg viewBox="0 0 24 24" fill="none" stroke="#C96F4A" stroke-width="1.8"><circle cx="8" cy="10" r="3"/><circle cx="17" cy="11" r="2.5"/><path d="M3 19c0-3 2-5 5-5s5 2 5 5M14 19c0-2.5 1.4-4.3 3.5-4.3S21 16.5 21 19"/></svg>',
      '我的难忘的人': '<svg viewBox="0 0 24 24" fill="none" stroke="#C96F4A" stroke-width="1.8"><path d="M12 21s-8-5-8-11a5 5 0 0 1 8-3 5 5 0 0 1 8 3c0 6-8 11-8 11Z"/></svg>'
    };
    function renderStories() {
      var grid = $('#storyGrid');
      if (!grid) return;
      var s = window.YL.get();
      var chapters = Object.keys(s.stories);
      var total = chapters.reduce(function (n, ch) { return n + s.stories[ch].length; }, 0);
      $('#litText').textContent = '已记下 ' + total + ' 篇';
      $('#litProgress').style.width = Math.min(100, total * 8) + '%';
      grid.innerHTML = '';
      if (!total) {
        grid.innerHTML = '<div class="card" style="text-align:center"><div style="font-size:23px;font-weight:700;color:var(--c-brand-dark);margin-bottom:8px">故事书还是空的</div><div style="font-size:18px;color:var(--c-text-2)">跟' + esc(window.YL.partnerName()) + '聊聊过去的事，<br>您讲的故事会慢慢长成一本书。</div></div>';
        return;
      }
      chapters.forEach(function (ch) {
        var items = s.stories[ch];
        if (!items.length) return;
        var card = document.createElement('div');
        card.className = 'chapter-card';
        card.innerHTML =
          '<span class="ch-ico">' + (CHAPTER_ICON[ch] || '') + '</span>' +
          '<div class="ch-mid"><div class="ch-t">' + esc(ch) + '</div><div class="ch-d">' + items.length + ' 篇故事 · 点开听</div></div>' +
          '<span class="ch-badge">📖 ' + items.length + ' 篇</span>';
        var list = document.createElement('div');
        list.className = 'chapter-list';
        list.style.display = 'none';
        items.forEach(function (st) {
          var b = document.createElement('button');
          b.className = 'story-row';
          b.innerHTML = '<span class="sr-t">' + esc(st.title) + '</span><span class="sr-play"><svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><path d="M8 5v14l11-7z"/></svg>听</span>';
          b.addEventListener('click', function () {
            if (window.Voice.canSpeak()) { window.Voice.speak(st.title + '。' + st.content); toast('正在给您读这个故事'); }
            else toast('此浏览器暂不支持语音回听');
          });
          list.appendChild(b);
        });
        card.addEventListener('click', function () {
          var open = list.style.display === 'none';
          list.style.display = open ? 'block' : 'none';
          card.classList.toggle('open', open);
        });
        grid.appendChild(card);
        grid.appendChild(list);
      });
    }

    function renderTags() {
      var box = $('#tagsBox');
      if (!box) return;
      var tags = window.YL.get().interestTags;
      box.innerHTML = '';
      if (!tags.length) { box.innerHTML = '<p style="font-size:19px;color:var(--c-text-2)">还没有记下小爱好。跟' + esc(window.YL.partnerName()) + '聊一聊，就会慢慢记住。</p>'; return; }
      tags.forEach(function (t) {
        var span = document.createElement('span');
        span.className = 'tag';
        span.textContent = t;
        box.appendChild(span);
      });
    }

    // 未读角标（记忆 Tab + 孩子的话卡片）
    function updateChildBadge(n) {
      [$('#storyBadge'), $('#childMsgsBadge')].forEach(function (b) {
        if (!b) return;
        if (n > 0) { b.style.display = 'inline-block'; b.textContent = n > 9 ? '9+' : String(n); }
        else b.style.display = 'none';
      });
    }
    function renderChildMessages() {
      var box = $('#childMsgs');
      if (!box) return;
      var s = window.YL.get();
      var partner = window.YL.partnerName();
      // 云端收件箱（长辈是 receiver）+ 旧本地遗留（向后兼容）
      var cloud = (s.inboxMessages || []).map(function (m) {
        return { text: m.content, time: (m.created_at || '').slice(0, 10), read: !!m.read_at, id: m.message_id, sender: m.sender_name, _cloud: true };
      });
      var local = (s.childMessages || []).map(function (m) {
        return { text: m.text, time: m.time, read: true, _local: true };
      });
      var list = cloud.concat(local).sort(function (a, b) { return String(a.time) < String(b.time) ? 1 : -1; });
      box.innerHTML = '';
      if (!list.length) { box.innerHTML = '<p style="color:var(--c-text-2);font-size:20px">孩子还没有留言，等一等，他们惦记着您呢。</p>'; updateChildBadge(0); return; }
      var unread = 0;
      list.forEach(function (m) {
        if (m._cloud && !m.read) unread++;
        var d = document.createElement('div');
        d.className = 'card' + (m._cloud && !m.read ? ' msg-unread' : '');
        d.style.marginBottom = '12px';
        var who = m._cloud
          ? (m.sender || s.profile.childName || '孩子')     // 落款用子女自己填的称呼，不是 AI 昵称
          : (s.profile.childName || '孩子');
        var meta = '——' + esc(who) + (m._cloud ? '留的' : '写的') + ' · ' + esc(m.time);
        var actions = m._cloud
          ? '<div style="margin-top:10px;display:flex;gap:10px;align-items:center">' +
              '<button class="icon-btn" data-speak style="width:46px;height:46px" aria-label="让' + esc(partner) + '读">🔊</button>' +
              (m.read ? '' : '<span style="font-size:15px;color:var(--c-amber)">● 未读</span>') +
            '</div>'
          : '';
        d.innerHTML = '<div style="font-size:22px">' + esc(m.text) + '</div>' +
          '<div style="font-size:16px;color:var(--c-text-2);margin-top:8px">' + esc(meta) + '</div>' + actions;
        if (m._cloud) {
          d.querySelector('[data-speak]').addEventListener('click', function () {
            var txt = partner + '为您读' + (m.sender || s.profile.childName || '孩子') + '的留言：' + m.text;
            if (window.Voice.canSpeak()) window.Voice.speak(txt);
            else toast('此浏览器暂不支持语音');
          });
        }
        box.appendChild(d);
      });
      updateChildBadge(unread);
    }
    // 打开「孩子的话」即视为已读（乐观本地标记 + 云端回写）
    function markInboxRead() {
      var s = window.YL.get();
      var unread = (s.inboxMessages || []).filter(function (m) { return !m.read_at; });
      if (!unread.length) { updateChildBadge(0); return; }
      var ts = new Date().toISOString();
      var marked = (s.inboxMessages || []).map(function (m) { if (!m.read_at) m.read_at = ts; return m; });
      window.YL.setInboxMessages(marked);
      var c = s.familyCode;
      var emid = window.YL.deviceElderId() || s.profile.elderMemberId;
      var ids = unread.map(function (m) { return m.message_id; });
      if (window.FamilySync && window.FamilySync.markRead) {
        window.FamilySync.markRead(c, emid, ids).then(function () { updateChildBadge(0); });
      }
      updateChildBadge(0);
    }

    /* ---------- 授权 ---------- */
    function bindConsent() {
      $$('[data-consent]').forEach(function (sw) {
        var key = sw.getAttribute('data-consent');
        sw.setAttribute('aria-checked', window.YL.get().consents[key] ? 'true' : 'false');
        sw.addEventListener('click', function () {
          var next = !window.YL.get().consents[key];
          window.YL.setConsent(key, next);
          sw.setAttribute('aria-checked', next ? 'true' : 'false');
          toast(next ? '好的，家里可以知道这件事了' : '好的，这件事先不告诉家里');
        });
      });
    }

    /* ---------- Tab ---------- */
    $$('[data-elder-tab]').forEach(function (tab) {
      tab.addEventListener('click', function () {
        var target = tab.getAttribute('data-elder-tab');
        switchTab(target);
        if (window.Voice.canSpeak()) {
          if (target === 'story') window.Voice.speak('这里是您的故事书。');
          else if (target === 'community') window.Voice.speak(communitySpeakText());
          else window.Voice.speak('想聊天就点中间的大麦克风。');
        }
      });
    });

    /* ---------- 社区·老伙伴（Phase 5：真实活动数据，AI 不创造活动） ---------- */
    var commSpoken = false;
    var commActs = [];
    function parseCommLoc(loc) {
      var parts = (loc || '').split('·').map(function (s) { return s.trim(); }).filter(Boolean);
      return { city: parts[0] || '', district: parts[1] || '', street: parts[2] || '' };
    }
    function fmtTime(iso) {
      if (!iso) return '';
      var m = iso.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
      if (!m) return iso;
      return parseInt(m[2], 10) + '月' + parseInt(m[3], 10) + '日 ' + m[4] + ':' + m[5];
    }
    function communitySpeakText() {
      var joined = window.YL.get().community.joined;
      if (!commActs.length) return '社区里暂时还没有活动，等有了合适活动再告诉您。';
      var txt = '社区里现在有这些活动。';
      commActs.forEach(function (a, i) {
        txt += '第' + (i + 1) + '个，' + a.title + (joined.indexOf(a.title) >= 0 ? '，您已经报名了。' : '，还没有报名。');
      });
      txt += '想去哪个，就说“报名第一个”，或者说活动名字，我就帮您报名。';
      return txt;
    }
    function speakCommunity() { if (window.Voice.canSpeak()) window.Voice.speak(communitySpeakText()); }
    function renderCommunity() {
      var loc = $('#commLoc');
      if (loc) loc.textContent = window.YL.get().community.loc || '未设置';
      var p = parseCommLoc(window.YL.get().community.loc);
      var qs = 'include_stale=1';
      if (p.city) qs += '&city=' + encodeURIComponent(p.city);
      if (p.district) qs += '&district=' + encodeURIComponent(p.district);
      if (p.street) qs += '&street=' + encodeURIComponent(p.street);
      fetch(apiBase() + '/api/community?' + qs)
        .then(function (r) { return r.json(); })
        .then(function (d) {
          commActs = (d && d.activities) || [];
          var box = $('#commActivities');
          var empty = $('#commEmpty');
          if (box) box.innerHTML = '';
          var joined = window.YL.get().community.joined;
          commActs.forEach(function (a) {
            var loc2 = a.location || {};
            var locTxt = loc2.text || [loc2.district, loc2.street].filter(Boolean).join(' ');
            var card = document.createElement('div');
            card.className = 'comm-card';
            var html = '<div><div class="cc-t">' + esc(a.title) + '</div><div class="cc-d">';
            if (a.description) html += esc(a.description) + '<br>';
            if (a.start_time) html += fmtTime(a.start_time) + (a.end_time ? ' – ' + fmtTime(a.end_time) : '');
            if (locTxt) html += ' · ' + esc(locTxt);
            if (a.registration && a.registration.contact) html += '<br>联系：' + esc(a.registration.contact);
            html += '</div>';
            if (a.stale) html += '<div class="cc-stale">信息可能已过期，请先核实</div>';
            if (a.verified_at) html += '<div class="cc-verify">已核实 · ' + (a.verified_by === 'admin' ? '社区管理员' : '家人') + ' · ' + fmtTime(a.verified_at) + '</div>';
            html += '</div>';
            if (a.registration && a.registration.required) {
              html += '<button class="cc-join" data-join="' + esc(a.title) + '">' + (joined.indexOf(a.title) >= 0 ? '已报名' : '报名') + '</button>';
            }
            card.innerHTML = html;
            if (box) box.appendChild(card);
          });
          if (empty) empty.style.display = commActs.length ? 'none' : 'block';
          bindCommJoin();
          if (!commSpoken && window.Voice.canSpeak()) { commSpoken = true; setTimeout(speakCommunity, 400); }
        })
        .catch(function () {
          if ($('#commEmpty')) $('#commEmpty').style.display = 'block';
        });
    }
    function bindCommJoin() {
      $$('#commActivities [data-join]').forEach(function (b) {
        b.onclick = function () {
          var act = b.getAttribute('data-join');
          window.YL.joinCommunity(act);
          renderCommunity();
          toast('已报名「' + act + '」，到点提醒您');
          if (window.Voice.canSpeak()) window.Voice.speak('好，帮您报名了' + act + '。');
        };
      });
    }
    $('#commLocBtn').addEventListener('click', function () {
      $('#locInput').value = window.YL.get().community.loc || '';
      $('#locSheet').classList.add('show');
    });
    $('#locSave').addEventListener('click', function () {
      var v = $('#locInput').value.trim();
      if (v) { window.YL.setCommunityLoc(v); renderCommunity(); toast('已更新社区定位'); }
      $('#locSheet').classList.remove('show');
    });
    $('#locCancel').addEventListener('click', function () { $('#locSheet').classList.remove('show'); });
    $('#commSpeak').addEventListener('click', function () { speakCommunity(); });
    function addNeed(text) {
      text = (text || '').trim();
      if (!text) return;
      window.YL.addCommunityNeed(text);
      toast('已帮您记着，经您授权后会匿名反馈给社区');
    }
    $$('#needChips .chip').forEach(function (c) {
      c.addEventListener('click', function () { addNeed(c.textContent.trim()); });
    });
    $('#needBtn').addEventListener('click', function () {
      var v = prompt('您有什么需要？例如：买菜有点远、想找人下棋');
      if (v) addNeed(v);
    });

    /* ---------- 一键联系家人（长按 2 秒防误触） ---------- */
    var sosTimer = null;
    function openSOS() {
      $('#sosSheet').classList.add('show');
      if (navigator.vibrate) try { navigator.vibrate(60); } catch (e) {}
      if (window.Voice.canSpeak()) window.Voice.speak('要帮您联系家人吗？');
    }
    function sosPress() {
      if (sosTimer) return;
      $('#sosSub').textContent = '松开可取消';
      sosTimer = setTimeout(function () { sosTimer = null; openSOS(); }, 2000);
    }
    function sosRelease() {
      if (sosTimer) { clearTimeout(sosTimer); sosTimer = null; toast('按住 2 秒才会联系家人哦'); }
      $('#sosSub').textContent = '按住 2 秒';
    }
    var sosBtn = $('#sosBtn');
    sosBtn.addEventListener('mousedown', sosPress);
    sosBtn.addEventListener('touchstart', function (e) { e.preventDefault(); sosPress(); }, { passive: false });
    sosBtn.addEventListener('mouseup', sosRelease);
    sosBtn.addEventListener('mouseleave', sosRelease);
    sosBtn.addEventListener('touchend', sosRelease);
    sosBtn.addEventListener('touchcancel', sosRelease);
    $('#sosTip').addEventListener('click', function () { toast('紧急情况：按住红色按钮 2 秒，帮您联系家人或拨打 120'); });

    /* SOS 弹层：用事件委托，兼容静态「120」与动态联系人（含删除） */
    $('#sosSheet').addEventListener('click', function (e) {
      var del = e.target.closest('[data-del]');
      if (del) {
        var idx = parseInt(del.getAttribute('data-del'), 10);
        removeSosContact(idx);
        return;
      }
      var btn = e.target.closest('[data-call]');
      if (!btn) return;
      var name = btn.getAttribute('data-call');
      $('#sosSheet').classList.remove('show');
      toast('正在联系 ' + name + '……');
      if (window.Voice.canSpeak()) window.Voice.speak('正在联系 ' + name + '，请稍等。');
    });

    /* 渲染紧急联系人列表（老人自设） */
    function renderSosContacts() {
      var box = $('#sosContacts');
      if (!box) return;
      var list = window.YL.get().profile.sosContacts || [];
      if (!list.length) {
        box.innerHTML = '<p style="font-size:18px;color:var(--c-text-2);text-align:center;padding:6px 0">还没有设置紧急联系人，先在下面加一个吧</p>';
        return;
      }
      box.innerHTML = list.map(function (c, i) {
        return '<div style="display:flex;gap:10px;align-items:center">'
          + '<button class="btn btn-primary btn-block btn-xl" data-call="' + esc(c) + '" style="flex:1">'
          + '<svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1 11.4 11.4 0 0 0 .57 3.6 1 1 0 0 1-.25 1l-2.22 2.2z"/></svg>'
          + esc(c) + '</button>'
          + '<button class="icon-btn" data-del="' + i + '" aria-label="删除' + esc(c) + '" style="width:52px;height:56px;border:1.5px solid var(--c-border);border-radius:var(--r-md)">🗑</button>'
          + '</div>';
      }).join('');
    }

    function removeSosContact(idx) {
      var s = window.YL.get();
      var list = (s.profile.sosContacts || []).slice();
      list.splice(idx, 1);
      window.YL.saveProfile({ sosContacts: list });
      renderSosContacts();
      toast('已删除该联系人');
    }

    $('#sosAddBtn').addEventListener('click', function () {
      var inp = $('#sosAddInput');
      var v = (inp.value || '').trim();
      if (!v) { toast('请先填写联系人'); return; }
      var s = window.YL.get();
      var list = (s.profile.sosContacts || []).slice();
      list.push(v);
      window.YL.saveProfile({ sosContacts: list });
      inp.value = '';
      renderSosContacts();
      toast('已添加 ' + v);
    });

    renderSosContacts();

    $$('[data-close]').forEach(function (b) { b.addEventListener('click', function () { b.closest('.overlay').classList.remove('show'); }); });

    /* ---------- 聊聊往事：阿福提问（问答卡） ---------- */
    var storyQIdx = 0;
    function nextStoryQ() {
      var qs = window.Agents.memoryQuestions;
      var q = qs[storyQIdx % qs.length];
      storyQIdx++;
      var el = $('#storyQ');
      if (el) el.textContent = q;
      return q;
    }
    var storyQBtn = $('#storyQBtn');
    if (storyQBtn) {
      storyQBtn.addEventListener('click', function () {
        var q = nextStoryQ();
        switchTab('talk');
        if (window.Voice.canSpeak()) window.Voice.speak(q);
        toast(window.YL.partnerName() + '问您：' + q);
        setTimeout(function () { if (window.Voice.canListen() || window.Voice.canCloudListen()) $('#micBtn').click(); }, 900);
      });
      nextStoryQ();
    }

    /* ---------- 顶部按钮：仅保留「设置」；字号 / 语音播报改到设置面板 ---------- */
    function bindSettingSwitches() {
      var lf = $('[data-setting="largeFont"]');
      if (lf) {
        lf.addEventListener('click', function () {
          document.body.classList.toggle('large-font');
          lf.setAttribute('aria-checked', document.body.classList.contains('large-font') ? 'true' : 'false');
          toast(document.body.classList.contains('large-font') ? '字变大了' : '字恢复原来大小');
        });
      }
      var go = $('[data-setting="guideOff"]');
      if (go) {
        go.addEventListener('click', function () {
          var off = !window.YL.get().settings.guideOff;
          window.YL.saveSettings({ guideOff: off });
          go.setAttribute('aria-checked', off ? 'false' : 'true');
          toast(off ? '已静音，不再自动播报' : '已打开语音播报');
        });
      }
    }
    bindSettingSwitches();
    $('#guideAgain').addEventListener('click', function () { if (window.Voice.canSpeak()) window.Voice.speak(welcomeText()); });
    function welcomeText() {
      var p = window.YL.get().profile;
      return '欢迎回来，我是' + (p.partnerName || '小福') + '。想聊天，就点一下中间的大麦克风；想看看您的故事，就点下面的“我的故事”。有事随时叫我。';
    }

    /* ---------- 伙伴形象渲染 ---------- */
    function renderAvatar() {
      var el = $('#partnerAvatar');
      if (el) el.innerHTML = avatarHtml(currentAvatar());
      var bn = $('#brandName');
      if (bn) bn.textContent = window.YL.partnerName();
      var gi = $('#guideIcon');
      if (gi) gi.innerHTML = avatarHtml(currentAvatar());
      var ga = $('#greetAv');
      if (ga) ga.innerHTML = avatarHtml(currentAvatar());
      var gt = $('#guideText');
      if (gt) gt.textContent = window.YL.partnerName() + '跟您说话，不用学就会用';
      renderGreet();
      refreshPartnerTexts();
    }

    /* 把页面里所有 data-pt / data-pt-ph 占位符替换为伙伴名字（唯一 source of truth） */
    function refreshPartnerTexts() {
      var n = window.YL.partnerName();
      document.querySelectorAll('[data-pt]').forEach(function (el) {
        el.textContent = el.getAttribute('data-pt').replace(/\{n\}/g, n);
      });
      document.querySelectorAll('[data-pt-ph]').forEach(function (el) {
        el.setAttribute('placeholder', el.getAttribute('data-pt-ph').replace(/\{n\}/g, n));
      });
    }

    /* ---------- 问候：时段 + 陪伴天数 ---------- */
    function renderGreet() {
      var t = $('#greetTxt'), s = $('#greetSub');
      if (!t) return;
      var h = new Date().getHours();
      var nm = window.YL.partnerName();
      var greet = h < 5 ? '夜深了，' + nm + '陪着您'
        : h < 9 ? '早上好，' + nm + '陪着您'
        : h < 11 ? '上午好，' + nm + '陪着您'
        : h < 14 ? '中午好，' + nm + '陪着您'
        : h < 18 ? '下午好，' + nm + '陪着您'
        : '晚上好，' + nm + '陪着您';
      t.textContent = greet;
      if (s) s.textContent = window.YL.partnerName() + '一直在这儿陪您，想说什么就说～';
      var dc = $('#daysChip');
      if (dc) dc.textContent = '🎂 第 ' + window.YL.getDaysUsed() + ' 天';
    }

    /* ---------- 悬浮提醒 ---------- */
    function renderReminders() {
      var strip = $('#reminderStrip');
      if (!strip) return;
      var list = window.YL.get().reminders.filter(function (r) { return r.status !== 'done'; });
      if (!list.length) { strip.style.display = 'none'; strip.innerHTML = ''; return; }
      strip.style.display = 'block';
      strip.innerHTML = '<div class="rs-t">🔔 ' + esc(window.YL.partnerName()) + '记着的提醒</div>';
      list.slice(0, 4).forEach(function (r) {
        var d = document.createElement('div');
        d.className = 'rs-item';
        d.innerHTML = '<span class="rs-time">' + esc(r.trigger || r.time) + '</span><span class="rs-txt">' + esc(r.content) + '</span>' +
          '<button class="rs-done" data-rid="' + r.id + '" aria-label="完成">✓</button>';
        strip.appendChild(d);
      });
      $$('#reminderStrip .rs-done').forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.getAttribute('data-rid');
          window.YL.update(function (s) { s.reminders.forEach(function (r) { if (r.id === id) r.status = 'done'; }); });
          renderReminders();
          toast('好，这个提醒我先收起来了');
        });
      });
    }

    /* 到点提醒：每分钟检查一次 */
    function tickReminders() {
      var now = new Date();
      var hm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
      var list = window.YL.get().reminders.filter(function (r) { return r.status === 'active' && r.trigger === hm; });
      if (!list.length) return;
      list.forEach(function (r) {
        var msg = '到点了，' + r.content;
        if (window.Voice.canSpeak()) window.Voice.speak(msg);
        toast('🔔 ' + msg);
      });
    }
    setInterval(tickReminders, 30000);

    /* ---------- 设置 ---------- */
    function openSettings() { renderSettings(); $('#settingsSheet').classList.add('show'); }
    $('#settingsBtn').addEventListener('click', openSettings);
    /* 形象选择（设置面板） */
    function bindAvatarPicker(scope) {
      $$(scope + ' .avatar-opt').forEach(function (b) {
        b.addEventListener('click', function () {
          $$(scope + ' .avatar-opt').forEach(function (x) { x.classList.remove('active'); });
          b.classList.add('active');
        });
      });
    }
    bindAvatarPicker('#avatarPicker');
    $('#settingsSave').addEventListener('click', function () {
      var av = $$('#avatarPicker .avatar-opt.active').length ? $$('#avatarPicker .avatar-opt.active')[0].getAttribute('data-avatar') : 'star';
      window.YL.saveProfile({
        elderRole: $('#setRole').value,
        partnerName: $('#setPartner').value.trim() || '小福',
        childName: $('#setChild').value.trim(),
        avatar: av
      });
      window.YL.saveSettings({
        apiKey: $('#setKey').value.trim(),
        model: $('#setModel').value,
        apiBase: $('#setBase').value.trim() || 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        agentProxy: $('#setProxy').value.trim()
      });
      $('#settingsSheet').classList.remove('show');
      toast('已保存');
      renderChat(); renderModeBanner(); renderAvatar();
      if (window.Voice.canSpeak()) window.Voice.speak('都记好了，我是' + (window.YL.get().profile.partnerName || '小福') + '。');
    });
    /* 测试连接（不保存也能测，用输入框当前值；有代理地址优先走代理） */
    $('#testKeyBtn').addEventListener('click', function () {
      var res = $('#testKeyResult');
      var key = $('#setKey').value.trim();
      var base = $('#setBase').value.trim();
      var proxy = $('#setProxy').value.trim();
      if (!key && !base && !proxy) { res.textContent = '请填写 API Key / 代理地址 / 三 Agent 服务地址'; res.style.color = 'var(--c-danger)'; return; }
      res.textContent = '正在测试…'; res.style.color = 'var(--c-text-2)';
      window.Agents.testConnection(key, base, proxy).then(function (engine) {
        // 连接成功 → 立即保存 AI 设置（不用再单独点「保存」，返回聊天页立即生效）
        window.YL.saveSettings({
          apiKey: key,
          model: $('#setModel').value,
          apiBase: base || 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          agentProxy: proxy
        });
        var note = engine === 'ok:llm' ? '（服务端已接真实大模型）' : (engine === 'ok:local' ? '（服务端本地规则引擎，配 Key 后自动升级）' : '');
        res.textContent = '✓ 服务已连接' + note + ' · 自动保存'; res.style.color = 'var(--c-green)';
        $('#aiState').textContent = '已连接真实 AI';
        aiFailReason = '';
        renderModeBanner();
      }).catch(function (e) {
        var reason = window.Agents.mapError ? window.Agents.mapError(e) : '连接失败';
        res.textContent = '✗ ' + reason; res.style.color = 'var(--c-danger)';
      });
    });
    $('#settingsReset').addEventListener('click', function () {
      if (!confirm('确定清空所有数据重新开始吗？')) return;
      window.YL.reset();
      location.reload();
    });
    $('#copyLink').addEventListener('click', function () {
      var url = location.origin + location.pathname.replace('elder.html', 'family.html') + '?family=' + window.YL.get().familyCode;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () { toast('链接已复制，发给家人即可查看'); });
      } else {
        prompt('复制下面的链接发给家人：', url);
      }
    });
    $('#newCode').addEventListener('click', function () {
      window.YL.regenerateCode();
      renderSettings();
      toast('已生成新的家庭码');
    });
    function renderSettings() {
      var s = window.YL.get();
      $('#setRole').value = s.profile.elderRole;
      $('#setPartner').value = s.profile.partnerName;
      $('#setChild').value = s.profile.childName;
      $('#setKey').value = s.settings.apiKey;
      $('#setModel').value = s.settings.model;
      $('#setBase').value = s.settings.apiBase === 'https://dashscope.aliyuncs.com/compatible-mode/v1' ? '' : s.settings.apiBase;
      $('#setProxy').value = s.settings.agentProxy;
      $('#codeShow').textContent = s.familyCode;
      $('#aiState').textContent = s.settings.useAI ? '已连接真实 AI' : '基础模式（未填 Key / 未填服务地址）';
      // 同步常用设置开关状态
      var lf = $('[data-setting="largeFont"]');
      if (lf) lf.setAttribute('aria-checked', document.body.classList.contains('large-font') ? 'true' : 'false');
      var go = $('[data-setting="guideOff"]');
      if (go) go.setAttribute('aria-checked', window.YL.get().settings.guideOff ? 'false' : 'true');
      $$('#avatarPicker .avatar-opt').forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-avatar') === s.profile.avatar);
      });
    }

    /* ---------- 首次引导 ---------- */
    function renderOnboard() {
      var s = window.YL.get();
      if (s.profile.onBoarded) { $('#onboard').classList.remove('show'); return; }
      $('#onboard').classList.add('show');
      bindAvatarPicker('#obAvatarPicker');
      $('#obSkip').addEventListener('click', function () { finishOnboard(); });
      $('#obSave').addEventListener('click', function () {
        var role = $$('#obRoles .chip.active').length ? $$('#obRoles .chip.active')[0].getAttribute('data-role') : '爸爸';
        var pname = $('#obPartner').value.trim() || '小福';
        var av = $$('#obAvatarPicker .avatar-opt.active').length ? $$('#obAvatarPicker .avatar-opt.active')[0].getAttribute('data-avatar') : 'star';
        var lang = $$('#obLangs .chip.active').length ? $$('#obLangs .chip.active')[0].getAttribute('data-lang') : 'mandarin';
        finishOnboard({ role: role, partner: pname, avatar: av, lang: lang });
      });
      $$('#obRoles .chip').forEach(function (c) {
        c.addEventListener('click', function () { $$('#obRoles .chip').forEach(function (x) { x.classList.remove('active'); }); c.classList.add('active'); });
      });
      $$('#obLangs .chip').forEach(function (c) {
        c.addEventListener('click', function () { $$('#obLangs .chip').forEach(function (x) { x.classList.remove('active'); }); c.classList.add('active'); });
      });
    }
    function finishOnboard(patch) {
      patch = patch || {};
      window.YL.saveProfile({
        elderRole: patch.role || '爸爸',
        partnerName: patch.partner || '小福',
        avatar: patch.avatar || 'afu-1',
        languagePreference: patch.lang || 'mandarin',
        onBoarded: true
      });
      $('#onboard').classList.remove('show');
      renderChat(); renderAvatar();
      if (window.Voice.canSpeak()) window.Voice.speak('您好，我是' + (patch.partner || '小福') + '。从今天起，我陪您说说话。');
      toast('欢迎回家，我是' + (patch.partner || '小福'));
    }

    /* ---------- 初始化 ---------- */
    renderChat();
    renderStories();
    renderTags();
    renderChildMessages();
    bindConsent();
    renderModeBanner();
    renderAvatar();
    renderReminders();
    renderOnboard();
    // 页面打开即自动探测 server.py：可达则自动接上，提示条立即消失（无需先发消息）
    if (window.Agents.probeServer) {
      window.Agents.probeServer().then(function () {
        renderModeBanner();
        renderChat();
      });
    }
    setTimeout(function () {
      if (window.Voice.canSpeak() && !window.YL.get().settings.guideOff && window.YL.get().profile.onBoarded) {
        var h = new Date().getHours();
        var say = (h >= 18 || h < 5)
          ? '现在是晚上了，' + window.YL.partnerName() + '陪您说说话。想聊天就点中间的大麦克风，有事随时点下面的联系家人。'
          : welcomeText();
        window.Voice.speak(say);
      }
    }, 700);
    // 家庭共享（Phase 1 · CloudBase 可选）：老人端静默绑定家庭（失败无感）
    if (window.FamilySync) window.FamilySync.init(function () {
      var unread = (window.YL.get().inboxMessages || []).filter(function (m) { return !m.read_at; }).length;
      updateChildBadge(unread);
    });
  }

  /* ============================================================
     子女端 family.html
     ============================================================ */
  function initFamily() {
    /* Tab */
    $$('[data-fam-tab]').forEach(function (tab) {
      tab.addEventListener('click', function () {
        var target = tab.getAttribute('data-fam-tab');
        $$('[data-fam-tab]').forEach(function (t) { t.classList.toggle('active', t === tab); });
        ['today', 'memory', 'me'].forEach(function (p) { $('#fam-' + p).style.display = p === target ? 'block' : 'none'; });
        if (target === 'memory') { renderStoriesFam(); refreshSentMessages(); }
      });
    });

    /* 子女端：重新拉取云端家庭消息（刷新已读回执），静默失败保留本地渲染 */
    function refreshSentMessages() {
      var s = window.YL.get();
      var c = s.familyCode;
      var myId = s.profile.childMemberId;
      if (!window.FamilySync || !c || !myId) { renderChildMsgs(); return; }
      window.FamilySync.loadChildMessages(c, myId).then(function () {
        renderChildMsgs();
      }).catch(function () { renderChildMsgs(); });
    }

    /* 绑定信息（家庭码） */
    function renderBinding() {
      var code = window.YL.get().familyCode;
      var urlCode = new URLSearchParams(location.search).get('family');
      $('#famCode').textContent = urlCode || code;
      $('#famTitle').textContent = window.YL.elderLabel();
      var sub = $('#famMeSub');
      if (sub) {
        var n = getElders().length;
        sub.textContent = n > 1
          ? '已关联 ' + n + ' 位长辈，他们的近况会一起显示在这里。'
          : '长辈在长辈端设置后，这里会显示他们的近况。';
      }
    }

    /* ---------- 多长辈辅助（子女端） ---------- */
    /* 当前展示的长辈列表：云端成员（role=elder）优先；无则退回本机长辈（兼容单长辈/离线） */
    function getElders() {
      var elders = window.YL.getFamilyElders().filter(function (m) { return m.role === 'elder'; });
      if (!elders.length) {
        elders = [{ member_id: window.YL.deviceElderId(), name: window.YL.elderLabel(), role: 'elder', status: 'active', _local: true }];
      }
      return elders;
    }
    /* 长辈选择器（chips）：多长辈时选择「当前查看」，单长辈自动隐藏 */
    function renderElderPicker() {
      var box = $('#elderPicker');
      if (!box) return;
      var elders = getElders();
      box.innerHTML = '';
      if (elders.length <= 1) return;
      var cur = window.YL.currentElderId();
      elders.forEach(function (m) {
        var chip = document.createElement('button');
        chip.className = 'elder-chip' + (m.member_id === cur ? ' active' : '');
        chip.innerHTML = elderEmoji(m) + ' ' + esc(elderName(m));
        chip.addEventListener('click', function () {
          window.YL.saveCurrentElderId(m.member_id);
          renderElderPicker(); renderFamilyMembers();
          renderToday(); renderFamilyGreet(); renderUnderstanding();
        });
        box.appendChild(chip);
      });
    }
    /* 某长辈的全部 B 类关注：云端分区缓存 + 本机长辈的本地 levelB（非 _cloud） */
    function updatesForElder(elderId) {
      var cloud = window.YL.getCloudLevelB(elderId);
      var all = window.YL.get().levelB || [];
      // 本机长辈：本地项（非 _cloud）+ 旧回退合并里归属该长辈的项（_cloud && _elder_id）
      var local = all.filter(function (b) {
        return elderId === window.YL.deviceElderId()
          ? (!b._cloud || b._elder_id === elderId)
          : (b._cloud && b._elder_id === elderId);
      });
      return cloud.concat(local);
    }
    /* 长辈展示名：本机长辈用 elderLabel()，云端长辈用成员 name */
    function elderName(m) {
      if (m._local || m.member_id === window.YL.deviceElderId()) return window.YL.elderLabel();
      return m.name || '长辈';
    }
    /* 长辈代词：按称呼粗判他/她，避免「奶奶→他」错误 */
    function elderPronoun(m) {
      var n = m ? elderName(m) : window.YL.elderLabel();
      if (/妈|奶|婆|姨|姐|姑|婶|妹|女/.test(n)) return '她';
      return '他';
    }
    /* 长辈头像 emoji：按称呼关键词粗判 */
    function elderEmoji(m) {
      var n = elderName(m);
      if (/爷爷|祖父|外公|大爷/.test(n)) return '👴';
      if (/奶奶|祖母|外婆|阿婆/.test(n)) return '👵';
      if (/爸|叔|伯|哥/.test(n)) return '👨';
      if (/妈|婶|姨|姐/.test(n)) return '👩';
      return '👵';
    }
    /* 授权过滤（沿用现有隐私开关） */
    function visibleUpdates(list) {
      var s = window.YL.get();
      return list.filter(function (b) {
        if (b.src === 'health') return s.consents.shareHealth;
        if (b.src === 'emotion') return s.consents.shareEmotion;
        return false;
      });
    }
    /* 一条 B 类关注 → 现有「证据 + 建议」两块卡片 */
    function appendLevelBItem(container, b) {
      var ev = document.createElement('div');
      ev.className = 'evidence';
      ev.innerHTML = '<div class="quote">「' + esc(b.quote) + '」<span class="src">' + esc(b.time) + (b.times >= 2 ? ' · 近期已提到 ' + b.times + ' 次' : '') + '</span></div>' +
        '<button class="play" aria-label="回听原话"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></button>';
      ev.querySelector('.play').addEventListener('click', function () {
        if (window.Voice.canSpeak()) window.Voice.speak(b.quote, { rate: 0.9 }); else toast('此浏览器暂不支持语音回听');
      });
      container.appendChild(ev);
      var sug = document.createElement('div');
      sug.className = 'card';
      sug.style.marginTop = '12px';
      sug.innerHTML = '<div style="display:flex;gap:10px;align-items:flex-start"><span class="badge ' + (b.src === 'health' ? 'amber' : 'blue') + '">' + (b.src === 'health' ? '健康' : '情绪') + '</span><div><div style="font-size:21px;font-weight:600">' + esc(b.suggestion) + '</div><div style="font-size:16px;color:var(--c-text-2);margin-top:6px">可能理解得不准，仅供参考，不代替您和长辈的沟通。</div></div></div>';
      container.appendChild(sug);
    }

    /* 我的家人：展示全部长辈的状态与聊天情况；点击可切换「当前查看」 */
    function renderFamilyMembers() {
      var box = $('#famMembersBox');
      if (!box) return;
      var elders = getElders();
      box.innerHTML = '';
      var cur = window.YL.currentElderId();
      elders.forEach(function (m) {
        var d = document.createElement('div');
        d.className = 'fam-member' + (m.member_id === cur ? ' active' : '');
        d.style.cursor = 'pointer';
        var updates = updatesForElder(m.member_id);
        var latest = updates.length ? (updates[0].suggestion || updates[0].quote) : '';
        var chat = 0;
        if (m._local || m.member_id === window.YL.deviceElderId()) {
          chat = window.YL.get().messages.filter(function (x) { return x.from === 'me'; }).length;
        }
        var badge = updates.length
          ? '<span class="badge amber" style="font-size:14px">' + updates.length + ' 条关注</span>'
          : '<span class="badge green" style="font-size:14px">平稳</span>';
        var latestTxt = latest || (chat > 0 ? '今天聊了 ' + chat + ' 句' : '状态平稳，暂无特别信号');
        d.innerHTML =
          '<div class="fm-avatar">' + elderEmoji(m) + '</div>' +
          '<div class="fm-body">' +
            '<div class="fm-name">' + esc(elderName(m)) + ' ' + badge + '</div>' +
            '<div class="fm-latest">最近：' + esc(latestTxt) + '</div>' +
          '</div>';
        d.addEventListener('click', function () {
          window.YL.saveCurrentElderId(m.member_id);
          renderElderPicker(); renderFamilyMembers();
          renderToday(); renderFamilyGreet(); renderUnderstanding();
        });
        box.appendChild(d);
      });
    }

    /* 首次绑定引导（子女端） */
    function initBindGuide() {
      var guide = $('#bindGuide');
      if (!guide) return;
      var urlCode = new URLSearchParams(location.search).get('family');
      $('#bindCurCode').textContent = window.YL.get().familyCode;
      if (urlCode) {
        var uc = urlCode.toUpperCase();
        window.YL.update(function (s) { s.familyCode = uc; });
        $('#famCode').textContent = uc;
        guide.style.display = 'none';
        return;
      }
      $('#bindBtn').addEventListener('click', function () {
        var v = ($('#bindInput').value || '').trim().toUpperCase();
        if (!v) { toast('请先输入家庭码'); return; }
        window.YL.update(function (s) { s.familyCode = v; });
        guide.style.display = 'none';
        renderBinding(); renderToday(); renderFamilyGreet(); renderUnderstanding(); renderFamilyMembers();
        toast('已连接家庭码 ' + v);
        // 连接新家庭码后立即拉取成员与云端更新（幂等）
        if (window.FamilySync) window.FamilySync.init(function () { renderElderPicker(); renderToday(); renderFamilyGreet(); renderFamilyMembers(); renderUnderstanding(); renderBinding(); renderMsgElderSelect(); renderChildMsgs(); });
      });
      $('#bindInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('#bindBtn').click(); });
    }

    /* 了解度（家庭级）：合并为「对家庭的了解度」，只突出最了解 / 最需关心的长辈 */
    function elderUnderstanding(m) {
      // 本机长辈：用真实了解度；云端长辈：由成员时长 + 已收到的状态信号估算（无真实用户阶段占位）
      if (m._local || m.member_id === window.YL.deviceElderId()) return window.YL.get().understanding;
      var updates = window.YL.getCloudLevelB(m.member_id);
      var days = 0;
      if (m.created_at) days = Math.max(0, Math.floor((Date.now() - new Date(m.created_at).getTime()) / 86400000));
      return Math.min(80, Math.round(10 + Math.min(30, days * 2) + Math.min(30, updates.length * 5)));
    }
    function renderUnderstanding() {
      var elders = getElders();
      var cur = elders.filter(function (m) { return m.member_id === window.YL.currentElderId(); })[0] || elders[0];
      var u = cur ? elderUnderstanding(cur) : window.YL.get().understanding;
      $('#understandPct').textContent = u + '%';
      $('#understandPct2').textContent = u + '%';
      $('#understandBar').style.width = u + '%';
      var tip = $('#understandTip');
      if (tip) {
        if (!cur) {
          tip.textContent = '绑定家庭码后，这里会显示你有多懂长辈。';
        } else if (elders.length > 1) {
          var vals = elders.map(elderUnderstanding);
          var minV = Math.min.apply(null, vals);
          var worst = elders[vals.indexOf(minV)];
          tip.textContent = u < 40
            ? '🌱 才刚开始了解' + elderName(cur) + '。家里最需要关心的是' + elderName(worst) + '（' + minV + '），多打打电话。'
            : '对' + elderName(cur) + '的了解度 ' + u + '%。家里最需要关心的是' + elderName(worst) + '（' + minV + '），多陪陪' + elderPronoun(worst) + '。';
        } else {
          var _pn = elderPronoun(cur);
          if (u < 40) tip.textContent = '🌱 才刚开始从' + elderName(cur) + '自己的视角了解' + _pn + '——多读几篇' + _pn + '讲的故事，会离' + _pn + '更近。';
          else if (u < 75) tip.textContent = '💛 越来越懂' + elderName(cur) + '啦，再读几篇故事、答一次小测，还能更高。';
          else tip.textContent = '🎉 你们已经很懂彼此了！多陪陪' + elderName(cur) + '，了解度还会继续变高。';
        }
      }
    }

    /* 温暖问候（子女端 · 当前长辈视角） */
    function renderFamilyGreet() {
      var s = window.YL.get();
      var h = new Date().getHours();
      var greet = h < 5 ? '夜深了，' : h < 9 ? '早上好，' : h < 11 ? '上午好，' : h < 14 ? '中午好，' : h < 18 ? '下午好，' : '晚上好，';
      var name = s.profile.childName || '家人';
      var emoji = h < 5 ? '🌙' : h < 9 ? '🌅' : h < 11 ? '☀️' : h < 14 ? '🍚' : h < 18 ? '🍵' : '🌙';
      $('#gfEmoji').textContent = emoji;
      $('#gfT').textContent = greet + name;
      var d = $('#gfD');
      var elders = getElders();
      var cur = elders.filter(function (m) { return m.member_id === window.YL.currentElderId(); })[0] || elders[0];
      var chatTotal = 0;
      if (cur && (cur._local || cur.member_id === window.YL.deviceElderId())) {
        chatTotal += s.messages.filter(function (x) { return x.from === 'me'; }).length;
      }
      var curName = cur ? elderName(cur) : window.YL.elderLabel();
      if (chatTotal) d.textContent = '今天和' + curName + '聊了 ' + chatTotal + ' 句，状态平稳。一句问候，就是最好的陪伴～';
      else if (s.understanding >= 40) d.textContent = '慢慢更懂' + curName + '了。今天也别忘了说说话～';
      else d.textContent = '从一句"今天过得怎么样"开始，慢慢靠近' + curName + '。';
    }

    /* 今日（当前长辈视角）：只看选中的长辈，数据按 elder_id 隔离 */
    function renderToday() {
      var s = window.YL.get();
      $('#todayDate').textContent = window.YL.todayStr();
      var elders = getElders();
      var cur = elders.filter(function (m) { return m.member_id === window.YL.currentElderId(); })[0] || elders[0];
      var curName = cur ? elderName(cur) : window.YL.elderLabel();
      // 当前长辈聊天概览（仅本机长辈有真实聊天记录）
      var chatTotal = 0;
      if (cur && (cur._local || cur.member_id === window.YL.deviceElderId())) {
        chatTotal += s.messages.filter(function (x) { return x.from === 'me'; }).length;
      }
      var interest = s.interestTags.slice(0, 2);
      $('#todaySummary').textContent = chatTotal
        ? '今天和' + curName + '聊了 ' + chatTotal + ' 句。' + (interest.length ? '还聊到了' + interest.join('、') + '。' : '')
        : '今天还没有新的聊天记录。等' + curName + '和' + window.YL.partnerName() + '聊几句，这里就会出现近况。';
      var curUpdates = cur ? visibleUpdates(updatesForElder(cur.member_id)) : [];
      var anyVisible = curUpdates.length > 0;
      $('#todayEmotion').textContent = anyVisible ? '有值得关注的' : '平稳';
      $('#todayEmoji').textContent = anyVisible ? '🙏' : '😊';

      // 值得关注（Level B，只渲染当前长辈 + 授权过滤）
      renderLevelBBox([cur]);
    }

    function renderLevelBBox(elders) {
      var box = $('#levelBBox');
      box.innerHTML = '';
      var multi = elders.length > 1;
      var totalUpdates = 0;
      elders.forEach(function (m) {
        var all = updatesForElder(m.member_id);
        if (!all.length) return;
        totalUpdates += all.length;
        var visible = visibleUpdates(all);
        var group = document.createElement('div');
        if (multi) {
          group.innerHTML = '<div class="levelB-group-title">' + elderEmoji(m) + ' ' + esc(elderName(m)) + '</div>';
        }
        if (visible.length) {
          visible.forEach(function (b) { appendLevelBItem(group, b); });
        } else {
          var locked = document.createElement('div');
          locked.className = 'card';
          locked.style.marginTop = '8px';
          locked.innerHTML = '<div style="font-size:18px;font-weight:600;color:var(--c-text)">' + esc(elderName(m)) + ' 有 ' + all.length + ' 条消息需要授权才能看到</div>' +
            '<div style="font-size:16px;margin-top:6px;color:var(--c-text-2)">健康、情绪信息由长辈决定是否分享。去长辈端开启「愿意让家人知道」。</div>';
          group.appendChild(locked);
        }
        // Section 5：值得关注卡片下允许「回复爸妈」
        appendReplyBox(group, m);
        box.appendChild(group);
      });
      if (!totalUpdates) {
        box.innerHTML =
          '<div class="card" style="text-align:center;color:var(--c-text-2)">' +
          '<svg viewBox="0 0 24 24" fill="currentColor" width="40" height="40" style="margin:0 auto 10px"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 9V7h-2v4H8v2h3v3h2v-3h3v-2h-3z"/></svg>' +
          '<div style="font-size:20px;font-weight:600;color:var(--c-text)">暂时没有需要关注的新消息</div>' +
          '<div style="font-size:17px;margin-top:8px">健康、情绪信息需要长辈授权后才会出现在这里。<br>AI 不监控老人，由长辈决定。</div></div>';
      }
    }

    /* 值得关注卡片下的「回复爸妈」框（Section 5） */
    function doSendReply(m, v, done) {
      var s = window.YL.get();
      var childId = s.profile.childMemberId;
      var familyCode = s.familyCode;
      if (childId && familyCode && window.FamilySync) {
        window.FamilySync.sendMessage({
          family_code: familyCode, sender_id: childId, sender_role: 'caregiver',
          sender_name: (window.YL.get().profile.childName || '').trim(),
          receiver_id: m.member_id, content: v
        }).then(function (res) {
          if (res && res.message) {
            var msgs = window.YL.get().familyMessages || [];
            window.YL.setFamilyMessages(msgs.concat([res.message]));
            toast('已带给' + elderName(m) + ' 💌');
          } else { window.YL.addChildMessage(v); toast('已保存到本地（云端暂不可用）'); }
          if (done) done();
        }).catch(function () { window.YL.addChildMessage(v); toast('已保存到本地（云端暂不可用）'); if (done) done(); });
      } else {
        window.YL.addChildMessage(v); toast('已带给长辈 💌'); if (done) done();
      }
    }
    function appendReplyBox(group, m) {
      var wrap = document.createElement('div');
      wrap.style.cssText = 'margin-top:12px;padding-top:12px;border-top:1px dashed var(--c-border)';
      var name = elderName(m);
      wrap.innerHTML =
        '<button class="btn btn-ghost" style="font-size:16px" data-reply-toggle>💬 给' + esc(name) + '留句话</button>' +
        '<div data-reply-panel style="display:none;margin-top:10px">' +
          '<textarea data-reply-text rows="2" style="width:100%;font-family:inherit;font-size:18px;padding:10px 12px;border-radius:var(--r-md);border:2px solid transparent;background:var(--c-surface-2);color:var(--c-text);resize:vertical" placeholder="比如：妈，我今晚给你打电话 ❤️"></textarea>' +
          '<button class="btn btn-primary btn-block" data-reply-send style="margin-top:10px">发送</button>' +
        '</div>';
      group.appendChild(wrap);
      var toggle = wrap.querySelector('[data-reply-toggle]');
      var panel = wrap.querySelector('[data-reply-panel]');
      var sendBtn = wrap.querySelector('[data-reply-send]');
      var textEl = wrap.querySelector('[data-reply-text]');
      toggle.addEventListener('click', function () {
        panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
      });
      sendBtn.addEventListener('click', function () {
        var v = textEl.value.trim();
        if (!v) { toast('先写点什么吧'); return; }
        doSendReply(m, v, function () { textEl.value = ''; panel.style.display = 'none'; });
      });
    }

    /* 社区 · 长辈的生活（子女端，Phase 5 含待核实活动） */
    function renderCommunityFam() {
      var s = window.YL.get();
      $('#famCommLoc').textContent = s.community.loc;
      var desc = $('#famCommDesc');
      if (desc) desc.textContent = window.YL.elderLabel() + '在社区里参加的活动与提过的需要，会出现在这里。';
      var body = $('#famCommBody');
      body.innerHTML = '';

      /* Phase 5：待核实活动（AI 线索 → 子女确认/拒绝 → 确认后长辈端才显示） */
      var pendingBox = $('#famCommPending');
      if (pendingBox) pendingBox.innerHTML = '';
      var fc = s.familyCode;
      var myId = s.profile.childMemberId;
      if (pendingBox && fc && myId) {
        fetch(apiBase() + '/api/community/pending?family_code=' + encodeURIComponent(fc) + '&member_id=' + encodeURIComponent(myId))
          .then(function (r) { return r.json(); })
          .then(function (d) {
            if (!d || !d.pending || !d.pending.length) return;
            var h = '<div style="font-size:18px;font-weight:700;color:var(--c-amber);margin:8px 0 4px">待核实活动</div>';
            h += '<p style="font-size:15px;color:var(--c-text-2);line-height:1.6;margin-bottom:8px">AI 从聊天中发现了一条可能的活动信息，尚未确认。确认后长辈端才会显示。</p>';
            d.pending.forEach(function (a) {
              var loc2 = a.location || {};
              var info = (a.start_time ? fmtTime(a.start_time) : '') + (loc2.district ? ' · ' + esc(loc2.district) : '') + (loc2.text ? ' · ' + esc(loc2.text) : '');
              h += '<div style="border:1px solid var(--c-border);border-radius:var(--r-sm);padding:10px 12px;margin-bottom:8px">';
              h += '<div style="font-size:17px;font-weight:700">' + esc(a.title) + '</div>';
              if (info) h += '<div style="font-size:14px;color:var(--c-text-2);margin:2px 0 6px">' + info + '</div>';
              h += '<button class="fam-pv-btn ok" data-act="' + esc(a.activity_id) + '" data-action="confirm">确认</button> ';
              h += '<button class="fam-pv-btn no" data-act="' + esc(a.activity_id) + '" data-action="reject">拒绝</button>';
              h += '</div>';
            });
            pendingBox.innerHTML = h;
            $$('#famCommPending [data-act]').forEach(function (b) {
              b.onclick = function () {
                fetch(apiBase() + '/api/community/verify', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ activity_id: b.getAttribute('data-act'), action: b.getAttribute('data-action'), family_code: fc, member_id: myId })
                }).then(function (r) { return r.json(); }).then(function () {
                  renderCommunityFam();
                }).catch(function () {});
              };
            });
          }).catch(function () {});
      }

      var joined = s.community.joined;
      var needs = s.community.needs;
      if (!joined.length && !needs.length) {
        body.innerHTML = '<p style="font-size:17px;color:var(--c-text-2)">长辈还没有报名社区活动或提过需要。</p>';
        return;
      }
      if (joined.length) {
        var j = document.createElement('div');
        j.innerHTML = '<div style="font-size:18px;font-weight:700;color:var(--c-green);margin:6px 0 4px">已报名活动</div>';
        joined.forEach(function (a) {
          j.innerHTML += '<div style="display:flex;align-items:center;gap:8px;font-size:17px;padding:6px 0;border-bottom:1px dashed var(--c-border)"><svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18" style="color:var(--c-green)"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>' + esc(a) + '</div>';
        });
        body.appendChild(j);
      }
      if (needs.length) {
        var n = document.createElement('div');
        n.innerHTML = '<div style="font-size:18px;font-weight:700;color:var(--c-amber);margin:10px 0 4px">长辈说过需要（匿名）</div>';
        n.innerHTML += '<p style="font-size:16px;color:var(--c-text-2);line-height:1.7">' + needs.map(function (x) { return '「' + esc(x.text) + '」'; }).join('、') + '——经长辈授权后，会匿名汇总给社区。</p>';
        body.appendChild(n);
      }
    }

    /* 牵挂清单（完成时小庆祝） */
    function confettiAt(el) {
      var colors = ['#CF7A52', '#E8B04B', '#5E7B57', '#D98FA2', '#8FA9C9'];
      for (var i = 0; i < 8; i++) {
        var c = document.createElement('span');
        c.className = 'confetti';
        c.style.background = colors[i % colors.length];
        c.style.left = (10 + Math.random() * 40) + 'px';
        c.style.animationDelay = (Math.random() * 0.15) + 's';
        el.appendChild(c);
        (function (cc) { setTimeout(function () { cc.remove(); }, 900); })(c);
      }
    }
    function renderTodos() {      var box = $('#todoBox');
      box.innerHTML = '';
      window.YL.get().todos.forEach(function (t) {
        var d = document.createElement('div');
        d.className = 'todo' + (t.done ? ' done' : '');
        d.innerHTML = '<button class="check" aria-label="完成"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M5 13l4 4L19 7"/></svg></button>' +
          '<div class="txt">' + esc(t.label) + '<div class="meta">' + esc(t.meta) + '</div></div>';
        d.querySelector('.check').addEventListener('click', function () {
          var next = !t.done;
          window.YL.markTodo(t.id, next);
          d.classList.toggle('done', next);
          if (next) { toast('完成一件，对长辈的了解又多一点 🎉'); confettiAt(d); }
        });
        box.appendChild(d);
      });
    }

    /* 留言（便签样式，更温馨） */
    // 多长辈时显示「送给哪位长辈」选择器；单人时自动隐藏
    function renderMsgElderSelect() {
      var wrap = $('#msgElderWrap');
      var sel = $('#msgElder');
      if (!wrap || !sel) return;
      var elders = getElders();
      if (elders.length > 1) {
        wrap.style.display = 'block';
        sel.innerHTML = elders.map(function (m) {
          return '<option value="' + esc(m.member_id) + '">' + esc(elderName(m)) + '</option>';
        }).join('');
      } else {
        wrap.style.display = 'none';
      }
    }
    $('#msgSend').addEventListener('click', function () {
      var v = $('#msgText').value.trim();
      if (!v) { toast('先写点什么吧'); return; }
      var elders = getElders();
      if (!elders.length) { toast('还没有关联长辈，先在首页绑定家庭码'); return; }
      // 选中的长辈：多选用下拉，单人选唯一一位
      var sel = $('#msgElder');
      var receiver = elders.length > 1 ? elders.filter(function (m) { return m.member_id === sel.value; })[0] : elders[0];
      if (!receiver) { toast('请选择要留言的长辈'); return; }

      var s = window.YL.get();
      var childId = s.profile.childMemberId;
      var familyCode = s.familyCode;

      // 优先走云端（双向跨设备）；无 childMemberId / 未绑定 → 退回本地单设备兜底
      if (childId && familyCode && window.FamilySync) {
        window.FamilySync.sendMessage({
          family_code: familyCode,
          sender_id: childId,
          sender_role: 'caregiver',
          sender_name: (s.profile.childName || '').trim(),
          receiver_id: receiver.member_id,
          content: v
        }).then(function (res) {
          if (res && res.message) {
            var msgs = window.YL.get().familyMessages || [];
            window.YL.setFamilyMessages(msgs.concat([res.message]));
            toast('已带给' + elderName(receiver) + '，下次打开就能听到 💌');
          } else {
            // 云端失败：本地兜底，保证 Demo 不崩、同设备可见
            window.YL.addChildMessage(v);
            toast('已保存到本地（云端暂不可用）');
          }
          $('#msgText').value = '';
          renderChildMsgs();
        }).catch(function () {
          window.YL.addChildMessage(v);
          $('#msgText').value = '';
          toast('已保存到本地（云端暂不可用）');
          renderChildMsgs();
        });
      } else {
        window.YL.addChildMessage(v);
        $('#msgText').value = '';
        toast('已带给长辈，下次打开就能听到 💌');
        renderChildMsgs();
      }
    });
    // 我（子女）发出的家庭消息：云端 familyMessages 中 sender_role=child
    function mySentMessages() {
      var s = window.YL.get();
      var myId = s.profile.childMemberId;
      return (s.familyMessages || []).filter(function (m) {
        return m.sender_role === 'child' && (!myId || m.sender_id === myId);
      });
    }
    function renderChildMsgs() {
      var box = $('#childMsgsFam');
      if (!box) return;
      var s = window.YL.get();
      var cloud = mySentMessages().map(function (m) {
        return { text: m.content, time: (m.created_at || '').slice(0, 10), to: m.receiver_id, read: !!m.read_at, readAt: m.read_at || '', _cloud: true };
      });
      var local = (s.childMessages || []).map(function (m) {
        return { text: m.text, time: m.time, _local: true };
      });
      var list = cloud.concat(local).sort(function (a, b) {
        return String(a.time) < String(b.time) ? 1 : -1;
      });
      box.innerHTML = '';
      if (!list.length) { box.innerHTML = '<p style="font-size:18px;color:var(--c-text-2)">还没有留过话。给长辈留一句，他们打开就能听到。</p>'; return; }
      list.forEach(function (m, i) {
        var d = document.createElement('div');
        d.className = 'sticky-note';
        d.style.transform = 'rotate(' + ((i % 3) - 1) + 'deg)';
        var toLabel = '';
        if (m._cloud && m.to) {
          var e = getElders().filter(function (x) { return x.member_id === m.to; })[0];
          if (e) toLabel = '<div class="sn-time">→ ' + esc(elderName(e)) + '</div>';
        }
        // 已读回执：云端消息按 read_at 显示「✓ 已读 / ● 未读」
        var status = m._cloud
          ? (m.read
              ? '<span class="sn-read" style="float:right">✓ 已读</span>'
              : '<span class="sn-unread" style="float:right">● 未读</span>')
          : '';
        d.innerHTML = '<div class="sn-txt">' + esc(m.text) + '</div>' + toLabel +
          '<div class="sn-time">' + esc(m.time) + status + '</div>';
        box.appendChild(d);
      });
    }

    /* 记忆故事 */
    function renderStoriesFam() {
      var box = $('#storyFam');
      box.innerHTML = '';
      var s = window.YL.get();
      var total = 0;
      Object.keys(s.stories).forEach(function (ch) {
        var items = s.stories[ch];
        if (!items.length) return;
        total += items.length;
        var head = document.createElement('div');
        head.style.cssText = 'font-family:var(--font-serif);font-size:23px;font-weight:700;color:var(--c-brand-dark);margin:20px 0 10px';
        head.textContent = ch;
        box.appendChild(head);
        items.forEach(function (st) {
          var d = document.createElement('div');
          d.className = 'card';
          d.innerHTML = '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px"><div style="font-size:22px;font-weight:700">' + esc(st.title) + '</div>' +
            '<button class="icon-btn" aria-label="回听" style="width:46px;height:46px"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></button></div>' +
            '<p style="font-size:19px;color:var(--c-text-2);margin-top:10px">' + esc(st.content) + '</p>';
          d.querySelector('.icon-btn').addEventListener('click', function () {
            if (window.Voice.canSpeak()) { window.Voice.speak(st.content); window.YL.bumpUnderstanding(2); renderUnderstanding(); toast('听完了，了解度 +2'); }
            else toast('此浏览器暂不支持语音回听');
          });
          box.appendChild(d);
        });
      });
      if (!total) { box.innerHTML = '<p style="font-size:18px;color:var(--c-text-2)">故事书还是空的。等长辈讲几句往事，这里就会慢慢长出来。</p>'; }
    }

    /* 共创 */
    $('#uploadBtn').addEventListener('click', function () { toast('上传老照片（演示）'); });
    $('#memorySave').addEventListener('click', function () {
      var v = $('#memoryNote').value.trim();
      if (v) {
        window.YL.addStory('我的家庭', { title: '孩子写的一段回忆', content: v });
        $('#memoryNote').value = '';
        toast('已写进长辈的故事书');
        renderStoriesFam();
      } else toast('先写一段回忆吧');
    });

    /* 动态回忆小测（从真实故事出题） */
    var quizCard = $('#quizCard');
    function allStories() {
      var s = window.YL.get();
      var out = [];
      Object.keys(s.stories).forEach(function (ch) { s.stories[ch].forEach(function (st) { out.push(st); }); });
      return out;
    }
    function renderQuiz() {
      var arr = allStories();
      quizCard.innerHTML = '<h3 style="font-size:24px;margin-bottom:6px">了解度小测 · 故事回忆</h3>';
      if (!arr.length) {
        quizCard.innerHTML += '<p style="font-size:18px;color:var(--c-text-2)">长辈的故事还不多，先读几篇，再来测测您有多懂他们。</p>';
        return;
      }
      quizCard.innerHTML += '<p style="font-size:17px;color:var(--c-text-2);margin-bottom:10px">从长辈讲过的故事里挑 3 篇，测测您记住了多少。</p>';
      var picked = arr.slice(0, Math.min(3, arr.length));
      var distractors = ['去公园散步', '今天天气不错', '晚饭吃了饺子', '楼下桂花开了', '电视里在播京剧'];
      picked.forEach(function (st, i) {
        var opts = [st.content, distractors[(i + 1) % distractors.length], distractors[(i + 3) % distractors.length]];
        opts.sort(function () { return Math.random() - 0.5; });
        var q = document.createElement('div');
        q.style.marginTop = '14px';
        q.innerHTML = '<div style="font-size:19px;font-weight:700;margin-bottom:8px">' + (i + 1) + '. 《' + esc(st.title) + '》讲了什么？</div>';
        var box = document.createElement('div');
        opts.forEach(function (o) {
          var b = document.createElement('button');
          b.className = 'quiz-opt';
          b.textContent = o.slice(0, 26) + (o.length > 26 ? '…' : '');
          b.addEventListener('click', function () {
            $$('.quiz-opt', q).forEach(function (x) { x.disabled = true; });
            if (o === st.content) { b.classList.add('right'); window.YL.bumpUnderstanding(4); renderUnderstanding(); toast('答对了，了解度 +4'); }
            else { b.classList.add('wrong'); opts.forEach(function (oo) { if (oo === st.content) { var els = $$('.quiz-opt', q); var idx = opts.indexOf(oo); if (els[idx]) els[idx].classList.add('right'); } }); }
          });
          box.appendChild(b);
        });
        q.appendChild(box);
        quizCard.appendChild(q);
      });
    }

    /* 授权与设置 */
    function bindSwitches() {
      $$('[data-switch]').forEach(function (sw) {
        var key = sw.getAttribute('data-switch');
        sw.setAttribute('aria-checked', window.YL.get().consents[key] ? 'true' : 'false');
        sw.addEventListener('click', function () {
          var next = !window.YL.get().consents[key];
          window.YL.setConsent(key, next);
          sw.setAttribute('aria-checked', next ? 'true' : 'false');
          renderToday();
          toast(next ? '已开启' : '已关闭');
        });
      });
    }

    $('#famCall').addEventListener('click', function () { toast('正在呼叫家人……'); });
    $('#famReset').addEventListener('click', function () {
      if (!confirm('确定清空本机所有数据吗？')) return;
      window.YL.reset();
      location.reload();
    });

    renderBinding();
    initBindGuide();
    renderElderPicker();
    renderUnderstanding();
    renderFamilyGreet();
    renderToday();
    renderFamilyMembers();
    renderCommunityFam();
    renderTodos();
    renderChildMsgs();
    renderStoriesFam();
    renderQuiz();
    bindSwitches();
    // 家庭共享（Phase 1 · CloudBase 可选）：子女端绑定 child + 拉取成员/分长辈更新后刷新今日页
    if (window.FamilySync) window.FamilySync.init(function () { renderElderPicker(); renderToday(); renderFamilyGreet(); renderFamilyMembers(); renderUnderstanding(); renderBinding(); renderMsgElderSelect(); renderChildMsgs(); });
  }

  /* ============================================================
     分派
     ============================================================ */
  document.addEventListener('DOMContentLoaded', function () {
    initReveal();
    var page = document.body.getAttribute('data-page');
    if (page === 'elder') initElder();
    else if (page === 'family') initFamily();
  });
})();
