import { toastError } from './toast.js';

export function isSpeechSupported() {
  // 手机/平板通常不支持原生 API
  return !!(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function attachSpeechButton(inputEl) {
  const btn = document.createElement('button');
  btn.className = 'btn btn-sm btn-ghost speech-btn';
  btn.textContent = '🎤';

  const isMobileDevice = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

  // 如果是移动端，或者浏览器不支持原生的 API
  if (isMobileDevice || !isSpeechSupported()) {
    btn.title = '点击唤起系统键盘，使用自带语音输入';
    btn.style.opacity = '1'; // 不要置灰，让它醒目一点
    btn.onclick = (e) => {
      e.preventDefault();
      inputEl.focus(); // 强行让输入框获取焦点，唤起键盘
      toastSuccess('请点击键盘上的麦克风进行语音输入');
    };
    return btn;
  }

  // --- 以下为电脑端原生 API 逻辑（保持原样） ---
  btn.title = '语音输入';
  let recognizing = false;
  let recognition = null;
  let baseValue = '';

  btn.addEventListener('click', () => {
    if (recognizing) {
      try { recognition && recognition.stop(); } catch { }
      recognizing = false;
      btn.classList.remove('active');
      btn.textContent = '🎤';
      return;
    }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    recognition = new SR();
    recognition.lang = 'zh-CN';
    recognition.continuous = true;
    recognition.interimResults = true;

    // 兼容输入框和富文本编辑器
    baseValue = inputEl.value !== undefined ? inputEl.value : inputEl.innerText;

    recognition.onresult = (e) => {
      let interim = '';
      let final = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) final += t;
        else interim += t;
      }
      const newText = baseValue + (baseValue ? ' ' : '') + final + interim;

      if (inputEl.tagName === 'TEXTAREA' || inputEl.tagName === 'INPUT') {
        inputEl.value = newText;
      } else {
        inputEl.innerText = newText; // 兼容富文本框
      }
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    };

    recognition.onerror = (e) => {
      if (e.error === 'network') toastError('语音识别需要联网');
      else if (e.error === 'not-allowed') toastError('麦克风权限被拒绝');
      else if (e.error !== 'aborted') toastError('语音识别出错：' + e.error);
      recognizing = false;
      btn.classList.remove('active');
      btn.textContent = '🎤';
    };

    recognition.onend = () => {
      recognizing = false;
      btn.classList.remove('active');
      btn.textContent = '🎤';
    };

    try {
      recognition.start();
      recognizing = true;
      btn.classList.add('active');
      btn.textContent = '⏹';
    } catch (e) {
      toastError('启动语音识别失败');
    }
  });

  return btn;
}