/* ============================================================
   银龄知音 · 语音引擎（Web Speech API）
   - 语音合成：中文朗读（语音导览 / 伙伴说话 / 回听原话）
   - 语音识别：点按式（点一下开始、再点一下结束）
   - 浏览器不支持时自动降级，由 UI 提示「打字模式」
   ============================================================ */
(function () {
  'use strict';

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let cloudRecorder = null;
  let cloudStream = null;
  let cloudChunks = [];
  let cloudGen = 0;   // 录音请求代号：stopCloudListen / 超时将其作废，防止 getUserMedia 迟到造成"幽灵录音"

  /* server.py 地址：用户手动配置的 agentProxy 优先；为空时默认连 Render 后端
     （GitHub Pages 首载时 agentProxy 尚未探测/配置，云端 ASR/TTS 必须打到公网后端而非同源） */
  function apiBase() {
    const s = window.YL ? window.YL.get() : null;
    const proxy = ((s && s.settings && s.settings.agentProxy) || '').replace(/\/+$/, '');
    return proxy || 'https://silver-age-friends.onrender.com';
  }

  /* 录音得到的 webm/ogg → 16k 单声道 WAV（火山 ASR 要求的输入格式） */
  function toWav16k(blob) {
    return new Promise(function (resolve, reject) {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ac = new AC();
      const fr = new FileReader();
      fr.onload = function () {
        ac.decodeAudioData(fr.result, function (buf) {
          try {
            const sr = 16000;
            const len = Math.max(1, Math.round(buf.length * sr / buf.sampleRate));
            const pcm = new Float32Array(len);
            const ch = buf.getChannelData(0);
            for (let i = 0; i < len; i++) pcm[i] = ch[Math.floor(i * buf.sampleRate / sr)];
            resolve(new Blob([encodeWav(pcm, sr)], { type: 'audio/wav' }));
          } catch (e) { reject(e); }
          ac.close();
        }, function () { ac.close(); reject(new Error('decode')); });
      };
      fr.onerror = function () { ac.close(); reject(new Error('read')); };
      fr.readAsArrayBuffer(blob);
    });
  }

  function encodeWav(samples, rate) {
    const buf = new ArrayBuffer(44 + samples.length * 2);
    const v = new DataView(buf);
    function wstr(o, s) { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    wstr(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); wstr(8, 'WAVE');
    wstr(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    wstr(36, 'data'); v.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }
    return buf;
  }

  const Voice = {
    /* 是否支持语音识别（不支持则打字兜底） */
    canListen() { return !!SR; },

    /* 是否支持语音合成 */
    canSpeak() { return 'speechSynthesis' in window; },

    /* 是否支持「录音 → 云 ASR」（Phase 4 方言语音输入） */
    canCloudListen() {
      return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) &&
             !!(window.AudioContext || window.webkitAudioContext);
    },

    /* 云 ASR 录音（点按式：点开始、再点结束）。lang 传语言偏好键，elderId 用于音频归属。
       成功 onresult(text, asset)；失败 onerror(err)，err 为 'mic'/'encode'/'network'/'no-text'。 */
    cloudListen(lang, elderId, familyCode, handlers) {
      handlers = handlers || {};
      if (!Voice.canCloudListen()) {
        if (handlers.onerror) handlers.onerror('mic');
        return null;
      }
      cloudChunks = [];
      var gen = ++cloudGen;
      // 8 秒超时保护：getUserMedia 一直 pending 时主动结束本次录音状态（不破坏正常授权流程）
      var timer = setTimeout(function () {
        if (gen === cloudGen && !cloudRecorder) {
          cloudGen++;
          Voice._dropStream();
          if (handlers.onerror) handlers.onerror('mic');
        }
      }, 8000);
      return navigator.mediaDevices.getUserMedia({ audio: true }).then(function (st) {
        clearTimeout(timer);
        // 请求已被 stopCloudListen / 超时取消：释放迟到的 stream，绝不启动录音
        if (gen !== cloudGen) {
          try { st.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
          return null;
        }
        cloudStream = st;
        try { cloudRecorder = new MediaRecorder(st); }
        catch (e) { cloudGen++; Voice.stopCloudListen(); if (handlers.onerror) handlers.onerror('mic'); return; }
        cloudRecorder.ondataavailable = function (ev) { if (ev.data && ev.data.size) cloudChunks.push(ev.data); };
        cloudRecorder.onstop = function () {
          // 在 stopCloudListen() 清理（会把 cloudRecorder 置 null）之前捕获 mimeType，避免读取 null
          const blobMime = (cloudRecorder && cloudRecorder.mimeType) || 'audio/webm';
          console.log('[VOICE DEBUG] onstop fired, chunks=' + cloudChunks.length);
          Voice.stopCloudListen();
          const blob = new Blob(cloudChunks, { type: blobMime });
          console.log('[VOICE DEBUG] wav conversion started');
          toWav16k(blob).then(function (wav) {
            const fd = new FormData();
            fd.append('audio', wav, 'speech.wav');
            let q = '?language=' + encodeURIComponent(lang || 'mandarin');
            if (elderId) q += '&elder_id=' + encodeURIComponent(elderId);
            if (familyCode) q += '&family_code=' + encodeURIComponent(familyCode);
            console.log('[VOICE DEBUG] sending ASR request, wav size=' + wav.size);
            fetch(apiBase() + '/api/asr' + q, { method: 'POST', body: fd })
              .then(function (r) { return r.json(); })
              .then(function (j) {
                if (j && j.text) handlers.onresult(j.text, j);
                else if (handlers.onerror) handlers.onerror('no-text');
              })
              .catch(function () { if (handlers.onerror) handlers.onerror('network'); });
          }).catch(function () { if (handlers.onerror) handlers.onerror('encode'); });
        };
        cloudRecorder.start();
        console.log('[VOICE DEBUG] recorder started');
        return cloudRecorder;
      }).catch(function () { clearTimeout(timer); if (handlers.onerror) handlers.onerror('mic'); return null; });
    },

    stopCloudListen() {
      if (cloudRecorder && cloudRecorder.state !== 'inactive') {
        console.log('[VOICE DEBUG] stop called, recorder state=' + cloudRecorder.state);
        try { cloudRecorder.stop(); return true; } catch (e) { return false; }
      }
      // 没有活跃 recorder（getUserMedia 尚未就绪 / 启动失败）：
      // 作废进行中的请求并释放流，返回 false，由调用方（main.js）复位 recording 状态
      cloudGen++;
      Voice._dropStream();
      return false;
    },

    _dropStream() {
      if (cloudStream) { try { cloudStream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} cloudStream = null; }
      cloudRecorder = null;
    },

    /* ---------- 合成：说一句话 ----------
       Phase 4.5：优先后端百炼 CosyVoice（任何设备/浏览器都能播），
       失败自动回退浏览器 speechSynthesis。 */
    speak(text, opts) {
      opts = opts || {};
      if (!text) { if (opts.onend) opts.onend(); return; }
      Voice._cloudSpeak(text, opts);
    },

    /* 后端 CosyVoice TTS：返回 WAV 音频播放 */
    _cloudSpeak(text, opts) {
      const ok = function () { if (opts.onend) opts.onend(); };
      const fallback = function () {
        if (Voice.canSpeak()) Voice._browserSpeak(text, opts);
        else ok();
      };
      try {
        fetch(apiBase() + '/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: text })
        })
          .then(function (r) { if (!r.ok) throw new Error('tts-' + r.status); return r.blob(); })
          .then(function (blob) {
            const url = URL.createObjectURL(blob);
            const audio = new Audio(url);
            Voice._curAudio = audio;
            audio.onended = function () { URL.revokeObjectURL(url); if (Voice._curAudio === audio) Voice._curAudio = null; ok(); };
            audio.onerror = function () { URL.revokeObjectURL(url); if (Voice._curAudio === audio) Voice._curAudio = null; fallback(); };
            audio.play().catch(function () { URL.revokeObjectURL(url); if (Voice._curAudio === audio) Voice._curAudio = null; fallback(); });
          })
          .catch(function () { fallback(); });
      } catch (e) { fallback(); }
    },

    /* 浏览器 speechSynthesis（兜底） */
    _browserSpeak(text, opts) {
      if (!Voice.canSpeak()) {
        if (opts.onend) opts.onend();
        return;
      }
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = opts.lang || 'zh-CN';
      u.rate = opts.rate || 0.95;
      u.pitch = opts.pitch || 1.05;   // 稍高一点，更亲切
      if (opts.onend) u.onend = opts.onend;
      window.speechSynthesis.speak(u);
    },

    stop() {
      // 停掉 CosyVoice 播放中的音频 + 浏览器语音
      if (Voice._curAudio) { try { Voice._curAudio.pause(); } catch (e) {} Voice._curAudio = null; }
      if (Voice.canSpeak()) window.speechSynthesis.cancel();
    },

    /* ---------- 识别：点按式录音 ---------- */
    listen(handlers) {
      handlers = handlers || {};
      if (!Voice.canListen()) {
        if (handlers.onerror) handlers.onerror('unsupported');
        return null;
      }
      try { recognition = new SR(); } catch (e) {
        if (handlers.onerror) handlers.onerror('unsupported');
        return null;
      }
      recognition.lang = 'zh-CN';
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;

      recognition.onresult = function (ev) {
        const text = ev.results[0][0].transcript;
        if (handlers.onresult) handlers.onresult(text);
      };
      recognition.onerror = function (ev) {
        if (handlers.onerror) handlers.onerror(ev.error || 'error');
      };
      recognition.onend = function () {
        if (handlers.onend) handlers.onend();
      };
      recognition.start();
      return recognition;
    },

    stopListen() {
      if (recognition) { try { recognition.stop(); } catch (e) {} }
    },

    /* ---------- 语音导览 ---------- */
    guide(text) {
      const st = window.YL ? window.YL.get() : null;
      if (st && st.voiceGuideOff) return;
      Voice.speak(text, { rate: 0.9 });
    }
  };

  window.Voice = Voice;
})();
