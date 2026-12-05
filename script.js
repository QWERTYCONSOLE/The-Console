(function() {
  window.__TERMINAL_SCRIPT__ = "(" + (function() {
    function getFakeStorage() {
      const memStore = {};
      return {
        getItem: (k) => memStore[k] || null,
        setItem: (k, v) => { memStore[k] = String(v); },
        removeItem: (k) => { delete memStore[k]; },
        clear: () => { Object.keys(memStore).forEach(k => delete memStore[k]); },
        key: (i) => Object.keys(memStore)[i] || null,
        get length() { return Object.keys(memStore).length; }
      };
    }

    try { window.sessionStorage.getItem('test'); } 
    catch (e) { try { Object.defineProperty(window, 'sessionStorage', { value: getFakeStorage(), configurable: true }); } catch (err) {} }

    try { window.localStorage.getItem('test'); } 
    catch (e) { try { Object.defineProperty(window, 'localStorage', { value: getFakeStorage(), configurable: true }); } catch (err) {} }

    try {
      const savedHistory = localStorage.getItem('retro_console_history');
      window.__CONSOLE_HISTORY__ = savedHistory ? JSON.parse(savedHistory) : (window.__CONSOLE_HISTORY__ || []);
    } catch (e) {
      window.__CONSOLE_HISTORY__ = window.__CONSOLE_HISTORY__ || [];
    }

    let existing = document.getElementById('retro-console-root');
    if (existing) {
      const existingInput = document.getElementById('cmd');
      if (existingInput) existingInput.focus();
      return;
    }

    let container = document.createElement('div');
    container.id = 'retro-console-root';
    
    container.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      width: 100vw;
      height: 100vh;
      background-color: rgba(0, 0, 0, 0.4); 
      color: #00ff66;
      font-family: 'Courier New', Courier, monospace;
      font-size: 1rem;
      box-sizing: border-box;
      padding: 20px;
      overflow-y: auto;
      z-index: 999999;
      transition: background 0.5s, color 0.5s;
      text-align: left;
    `;

    container.innerHTML = `
      <div id="output" style="white-space: pre-wrap; margin-bottom: 10px; text-align: left;">&lt;Console&gt; In-page system initialized. Enter "help" for commands</div>
      <div class="input-line" style="display: flex; align-items: flex-start; margin-top: 10px; text-align: left;">
        <span class="prompt" style="margin-right: 10px; margin-top: 4px; font-weight: bold; flex-shrink: 0;">&lt;QWERTY&gt;</span>
        <textarea id="cmd" rows="1" autocomplete="off" spellcheck="false" autofocus style="background: transparent; border: none; color: inherit; font-family: 'Courier New', Courier, monospace; font-size: 1rem; outline: none; width: 100%; caret-color: inherit; resize: none; overflow: hidden; line-height: 1.2; text-align: left;"></textarea>
      </div>
    `;

    document.body.appendChild(container);

    const matrixCanvas = document.createElement('canvas');
    matrixCanvas.id = 'matrix-canvas';
    document.body.appendChild(matrixCanvas);

    const input = document.getElementById('cmd');
    const output = document.getElementById('output');
    let sessionStartTime = null;
    let commandLog = [];
    let archivedSessions = window.__CONSOLE_HISTORY__;
    let historyIndex = -1;

    const CMD_HISTORY_KEY = 'retro_cmd_history';
    const CMD_HISTORY_MAX = 200;
    let persistentHistory = [];
    try {
      persistentHistory = JSON.parse(localStorage.getItem(CMD_HISTORY_KEY) || '[]');
      if (!Array.isArray(persistentHistory)) persistentHistory = [];
    } catch (e) { persistentHistory = []; }

    function pushPersistentHistory(cmd) {
      if (!cmd) return;
      if (persistentHistory[persistentHistory.length - 1] === cmd) return;
      persistentHistory.push(cmd);
      if (persistentHistory.length > CMD_HISTORY_MAX) persistentHistory.shift();
      try { localStorage.setItem(CMD_HISTORY_KEY, JSON.stringify(persistentHistory)); } catch (e) {}
    }

    const WORKER_URL = 'https://console-ai-js.qwerty12345-1o1.workers.dev';

    // Anonymous IDs sent with AI requests so the Worker can enforce daily limits and spam bans.
    // (A random device ID kept in localStorage + a hash of basic browser traits. No message text is tied to them.)
    function getDeviceId() {
      try {
        let id = localStorage.getItem('retro_did');
        if (!id) {
          id = (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, '0')).join(''));
          localStorage.setItem('retro_did', id);
        }
        return id;
      } catch (e) { return ''; }
    }
    async function computeFingerprint() {
      try {
        const raw = [navigator.userAgent, navigator.language, screen.width + 'x' + screen.height, screen.colorDepth,
          Intl.DateTimeFormat().resolvedOptions().timeZone, navigator.hardwareConcurrency, navigator.deviceMemory,
          navigator.maxTouchPoints, navigator.platform].join('|');
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
      } catch (e) { return ''; }
    }
    const clientIds = { did: getDeviceId(), fp: '' };
    computeFingerprint().then(v => { clientIds.fp = v; });
    // fields every compile request carries so the Worker can count runs per device
    function compileIdentity() {
      let token = '';
      try { token = localStorage.getItem('retro_creator_token') || ''; } catch (e) {}
      return { did: clientIds.did, fp: clientIds.fp, token: token };
    }
    
    const SCRIPT_ORIGIN = (function () {
      try {
        const cur = document.currentScript && document.currentScript.src;
        if (cur) return new URL(cur).origin;
      } catch (e) {}
      const s = document.querySelector('script[src*="script.js"]');
      if (s && s.src) return new URL(s.src).origin;
      return window.location.origin;
    })();

    async function fetchLineCounts() {
      const baseUrl = 'https://raw.githubusercontent.com/QWERTYCONSOLE/The-Console/main/';
      const files = { js: 'script.js', html: 'index.html', css: 'style.css', worker: 'worker.js' };
      const counts = {};
      
      for (const [key, filename] of Object.entries(files)) {
        try {
          const res = await fetch(baseUrl + filename);
          if (res.ok) counts[key] = (await res.text()).split('\n').length;
          else counts[key] = 0;
        } catch (e) { counts[key] = 0; }
      }
      return counts;
    }

    const errorSound = new Audio(SCRIPT_ORIGIN + '/error.mp3');
    errorSound.volume = 0.5;
    errorSound.preload = 'auto';
    let audioUnlocked = false;

    const memeSounds = {
      'worcestershire': new Audio(SCRIPT_ORIGIN + '/Worcestershire sauce meme.mp3'),
      'building': new Audio(SCRIPT_ORIGIN + "/Don't be racist, I Am A Building.mp3")
    };
    
    Object.values(memeSounds).forEach(sound => { sound.preload = 'none'; sound.volume = 0.6; });

    function playError() {
      if (audioUnlocked) { errorSound.currentTime = 0; errorSound.play().catch(e => {}); }
    }

    function playMemeSound(type) {
      if (audioUnlocked && memeSounds[type]) { memeSounds[type].currentTime = 0; memeSounds[type].play().catch(e => {}); }
    }

    input.addEventListener('input', function unlockAudio() {
      if (!audioUnlocked) {
        errorSound.play().then(() => {
          errorSound.pause(); errorSound.currentTime = 0; audioUnlocked = true;
        }).catch(e => {});
      }
      input.removeEventListener('input', unlockAudio);
    });

    let currentMode = 'multi'; 
    let ollamaEnabled = false;
    let linuxWrapper = null; 
    let matrixInterval = null;
    let chatHistory = []; 
    let isChatMode = false;
    let testRunning = false;
    let isTesting = false;
    let tttState = null;
    let customGameState = null;
    let privacyGateActive = false;

    let customCommands = {};
    try { customCommands = JSON.parse(localStorage.getItem('retro_custom_cmds') || '{}'); } catch(e) {}

    const PROVIDER_COLORS = {
      'openai': '#4da6ff', 'nvidia/nemotron-3.5-super-vl:free': '#ff6b6b',
      'recursive/flint-v1.0:free': '#a855f7', 'ollama': '#ffd93d',
      'groq-120b': '#f97316', 'groq-20b': '#ec4899', 'groq-safety': '#eab308',
      'gemini': '#3b82f6', 'cloudflare-ai': '#f59e0b'
    };

    let codeColors = { keyword: '#c678dd', string: '#98c379', number: '#d19a66', comment: '#5c6370', text: '#00ff66' };

    function autoResize() { input.style.height = 'auto'; input.style.height = (input.scrollHeight) + 'px'; }
    function scrollToBottom() { container.scrollTop = container.scrollHeight; }
    input.addEventListener('input', function() { autoResize(); scrollToBottom(); });
    function resetInput() { input.value = ''; autoResize(); }

    function writeLine(text) {
      const line = document.createElement('div');
      line.style.whiteSpace = 'pre-wrap';
      line.style.textAlign = 'left';
      line.textContent = text;
      output.appendChild(line);
      return line;
    }

    function clearOutput(initialText) {
      output.innerHTML = '';
      if (initialText) writeLine(initialText);
    }

    function highlightCode(code, lang) {
      if (typeof code !== 'string') return String(code);
      
      // Use Prism if it's loaded and supports this language
      if (window.Prism && Prism.languages[lang]) {
        try {
          return Prism.highlight(code, Prism.languages[lang], lang);
        } catch (e) {}
      }
      
      let escaped = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      if (lang === 'js') {
        escaped = escaped.replace(/\b(let|const|var|function|return|if|else|for|while|class|new|import|export|from|try|catch|await|async|typeof|instanceof)\b/g, `<span style="color: ${codeColors.keyword}; font-weight: bold;">$1</span>`);
        escaped = escaped.replace(/(['"`])((?:\\.|(?!\1).)*)\1/g, `<span style="color: ${codeColors.string};">$1$2$1</span>`);
        escaped = escaped.replace(/\b(\d+(\.\d+)?)\b/g, `<span style="color: ${codeColors.number};">$1</span>`);
        escaped = escaped.replace(/(\/\/.*)/g, `<span style="color: ${codeColors.comment}; font-style: italic;">$1</span>`);
      } else if (lang === 'py') {
        escaped = escaped.replace(/\b(def|return|if|elif|else|for|while|import|from|as|try|except|finally|with|class|print|in|is|not|and|or|True|False|None)\b/g, `<span style="color: ${codeColors.keyword}; font-weight: bold;">$1</span>`);
        escaped = escaped.replace(/(['"])(.*?)\1/g, `<span style="color: ${codeColors.string};">$1$2$1</span>`);
        escaped = escaped.replace(/(#.*)/g, `<span style="color: ${codeColors.comment}; font-style: italic;">$1</span>`);
      }
      return escaped;
    }

    function escapeHtml(s) {
      return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function formatAIResponse(provider, text) {
      let out = String(text).trim();
      if (provider === 'groq-safety') {
        out += '\n[DISCLAIMER: This response came from the Safety Model. It is designed to check inputs and may not answer complex prompts perfectly.]';
      }
      return '<Console> [' + provider + ']\n' + out;
    }

    function tttRenderBoard(board) {
      let out = '\n';
      for (let i = 0; i < 9; i++) {
        out += ' ' + (board[i] || (i + 1)) + ' ';
        if ((i + 1) % 3 === 0) {
          out += '\n';
          if (i < 6) out += '---+---+---\n';
        } else out += '|';
      }
      return out;
    }

    function tttCheckWin(board, player) {
      const wins = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
      return wins.some(combo => combo.every(idx => board[idx] === player));
    }

    function tttMinimax(newBoard, player) {
      const availSpots = newBoard.map((val, idx) => val === null ? idx : null).filter(val => val !== null);
      if (tttCheckWin(newBoard, 'X')) return { score: -10 };
      else if (tttCheckWin(newBoard, 'O')) return { score: 10 };
      else if (availSpots.length === 0) return { score: 0 };

      const moves = [];
      for (let i = 0; i < availSpots.length; i++) {
        const move = {};
        move.index = availSpots[i];
        newBoard[availSpots[i]] = player;
        if (player === 'O') { const result = tttMinimax(newBoard, 'X'); move.score = result.score; } 
        else { const result = tttMinimax(newBoard, 'O'); move.score = result.score; }
        newBoard[availSpots[i]] = null;
        moves.push(move);
      }

      let bestMove;
      if (player === 'O') {
        let bestScore = -10000;
        for (let i = 0; i < moves.length; i++) { if (moves[i].score > bestScore) { bestScore = moves[i].score; bestMove = i; } }
      } else {
        let bestScore = 10000;
        for (let i = 0; i < moves.length; i++) { if (moves[i].score < bestScore) { bestScore = moves[i].score; bestMove = i; } }
      }
      return moves[bestMove];
    }

    function tttAIMove(board, difficulty) {
      const empty = board.map((val, idx) => val === null ? idx : null).filter(val => val !== null);
      if (empty.length === 0) return -1;
      if (difficulty === 'noob') return empty[Math.floor(Math.random() * empty.length)];

      if (difficulty === 'easy' || difficulty === 'medium') {
        for (let i = 0; i < 9; i++) {
          if (board[i] === null) { board[i] = 'O'; if (tttCheckWin(board, 'O')) { board[i] = null; return i; } board[i] = null; }
        }
        for (let i = 0; i < 9; i++) {
          if (board[i] === null) { board[i] = 'X'; if (tttCheckWin(board, 'X')) { board[i] = null; return i; } board[i] = null; }
        }
        if (difficulty === 'medium' && Math.random() < 0.5) return tttMinimax(board, 'O').index;
      }

      let mistakeChance = 0;
      if (difficulty === 'hard') mistakeChance = 0.15;
      if (difficulty === 'insane') mistakeChance = 0.05;
      if (difficulty === 'master') mistakeChance = 0.01;

      if (mistakeChance > 0 && Math.random() < mistakeChance) return empty[Math.floor(Math.random() * empty.length)];
      if (difficulty === 'hard' || difficulty === 'insane' || difficulty === 'master') return tttMinimax(board, 'O').index;
      return empty[Math.floor(Math.random() * empty.length)];
    }

    function customRenderBoard(state) {
      let out = '\n';
      for (let r = 0; r < state.height; r++) {
        let rowStr = '';
        for (let c = 0; c < state.width; c++) {
          const idx = r * state.width + c;
          const val = state.board[idx];
          let cellContent = val === null ? String(idx + 1).padStart(3, ' ') : '  ' + val + '  ';
          rowStr += cellContent;
          if (c < state.width - 1) rowStr += '|';
        }
        out += rowStr + '\n';
        if (r < state.height - 1) {
          let divStr = '';
          for (let c = 0; c < state.width; c++) divStr += '---+';
          out += divStr + '\n';
        }
      }
      return out;
    }

    function customCheckWin(board, width, height, winLen, player) {
      for (let r = 0; r < height; r++) {
        for (let c = 0; c <= width - winLen; c++) {
          let count = 0;
          for (let i = 0; i < winLen; i++) { if (board[r * width + c + i] === player) count++; else break; }
          if (count === winLen) return true;
        }
      }
      for (let c = 0; c < width; c++) {
        for (let r = 0; r <= height - winLen; r++) {
          let count = 0;
          for (let i = 0; i < winLen; i++) { if (board[(r + i) * width + c] === player) count++; else break; }
          if (count === winLen) return true;
        }
      }
      for (let r = 0; r <= height - winLen; r++) {
        for (let c = 0; c <= width - winLen; c++) {
          let count = 0;
          for (let i = 0; i < winLen; i++) { if (board[(r + i) * width + c + i] === player) count++; else break; }
          if (count === winLen) return true;
        }
      }
      for (let r = 0; r <= height - winLen; r++) {
        for (let c = winLen - 1; c < width; c++) {
          let count = 0;
          for (let i = 0; i < winLen; i++) { if (board[(r + i) * width + c - i] === player) count++; else break; }
          if (count === winLen) return true;
        }
      }
      return false;
    }

    function customAI_Move(state) {
      const empty = state.board.map((val, idx) => val === null ? idx : null).filter(val => val !== null);
      if (empty.length === 0) return -1;

      if (Math.random() < state.slipChance) {
        const adjacent = empty.filter(idx => {
          const r = Math.floor(idx / state.width);
          const c = idx % state.width;
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              if (dr === 0 && dc === 0) continue;
              const nr = r + dr, nc = c + dc;
              if (nr >= 0 && nr < state.height && nc >= 0 && nc < state.width) {
                if (state.board[nr * state.width + nc] !== null) return true;
              }
            }
          }
          return false;
        });
        if (adjacent.length > 0 && Math.random() < 0.8) return adjacent[Math.floor(Math.random() * adjacent.length)];
        return empty[Math.floor(Math.random() * empty.length)];
      }

      for (let i = 0; i < empty.length; i++) {
        state.board[empty[i]] = state.aiPlayer;
        if (customCheckWin(state.board, state.width, state.height, state.winLen, state.aiPlayer)) { state.board[empty[i]] = null; return empty[i]; }
        state.board[empty[i]] = null;
      }
      for (let i = 0; i < empty.length; i++) {
        state.board[empty[i]] = state.player;
        if (customCheckWin(state.board, state.width, state.height, state.winLen, state.player)) { state.board[empty[i]] = null; return empty[i]; }
        state.board[empty[i]] = null;
      }

      const adjacent = empty.filter(idx => {
        const r = Math.floor(idx / state.width);
        const c = idx % state.width;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (dr === 0 && dc === 0) continue;
            const nr = r + dr, nc = c + dc;
            if (nr >= 0 && nr < state.height && nc >= 0 && nc < state.width) {
              if (state.board[nr * state.width + nc] !== null) return true;
            }
          }
        }
        return false;
      });
      
      if (adjacent.length > 0) return adjacent[Math.floor(Math.random() * adjacent.length)];
      return empty[Math.floor(Math.random() * empty.length)];
    }

    function openFilePicker() {
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = '*/*';
      
      fileInput.onchange = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        writeLine(`<Console> [File Selected]: ${file.name}`);
        writeLine(`<Console> [Size]: ${(file.size / 1024).toFixed(2)} KB`);
        writeLine(`<Console> [Type]: ${file.type || 'Unknown'}`);

        if (file.type.startsWith('text/') || file.name.endsWith('.js') || file.name.endsWith('.py') || file.name.endsWith('.json') || file.name.endsWith('.md')) {
          const reader = new FileReader();
          reader.onload = (event) => {
            writeLine(`<Console> [Contents of ${file.name}]:\n`);
            writeLine(event.target.result);
            scrollToBottom();
          };
          reader.readAsText(file);
        } else writeLine(`<Console> [Binary File Loaded. Displaying raw text is not supported for this type.]`);
        scrollToBottom();
      };
      fileInput.click();
    }

    async function runLinux() {
      writeLine('<Console> [Opening Linux Emulator...]');
      writeLine("<Console> Note: To save your device's memory and keep The Console fast, Linux now opens in a separate tab using the official V86 emulator.");
      scrollToBottom();

      const linuxUI = document.createElement('div');
      linuxUI.style.cssText = 'border: 1px solid #00ff66; padding: 15px; margin-top: 10px; background: #050505; max-width: 500px; font-family: monospace; text-align: left;';
      linuxUI.innerHTML = `
        <div style="margin-bottom: 10px;">Select a Linux distribution to boot:</div>
        <select id="linux-distro" style="background: #0d0d0d; color: #00ff66; border: 1px solid #00ff66; padding: 5px; font-family: monospace; width: 100%; margin-bottom: 10px;">
          <option value="archlinux">Arch Linux (15+ MB - Modern, Xorg, Firefox)</option>
          <option value="buildroot">Buildroot Linux (4.9 MB - Minimal, Lua, ping, curl)</option>
          <option value="dsl">Damn Small Linux (50 MB - Historic, Firefox 2.0)</option>
        </select>
        <button id="boot-linux-btn" style="background: #00ff66; color: #000; border: none; padding: 8px 15px; font-weight: bold; cursor: pointer; font-family: monospace; width: 100%;">🚀 Boot Linux in New Tab</button>
      `;
      output.appendChild(linuxUI);
      scrollToBottom();

      const bootBtn = document.getElementById('boot-linux-btn');
      const distroSelect = document.getElementById('linux-distro');

      bootBtn.onclick = () => {
        const distro = distroSelect.value;
        let url = distro === 'archlinux' ? 'https://copy.sh/v86/?profile=archlinux' : distro === 'buildroot' ? 'https://copy.sh/v86/?profile=buildroot' : 'https://copy.sh/v86/?profile=dsl';
        if (url) {
          writeLine(`<Console> Launching ${distro.toUpperCase()}... (Please allow popups for this site)`);
          window.open(url, '_blank');
          linuxUI.remove(); maintainFocus();
        }
      };
    }

    function toggleMatrix() {
      if (matrixInterval) {
        clearInterval(matrixInterval); matrixInterval = null; matrixCanvas.style.display = 'none';
        if (!container.classList.contains('rainbow-mode')) container.style.backgroundColor = 'rgba(0, 0, 0, 0.4)';
        return '<Console> Matrix mode disabled.';
      } else {
        matrixCanvas.style.display = 'block';
        container.style.backgroundColor = 'rgba(0, 0, 0, 0.1)';
        
        const ctx = matrixCanvas.getContext('2d');
        const resizeCanvas = () => { matrixCanvas.width = window.innerWidth; matrixCanvas.height = window.innerHeight; };
        resizeCanvas();
        window.addEventListener('resize', resizeCanvas);

        const chars = " !\"#$%?&'()*+,-./01234567890:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~";   
        const fontsize = 16;   
        const columns = matrixCanvas.width / fontSize;
        const drops = Array(Math.floor(columns)).fill(1);

        matrixInterval = setInterval(() => {
          ctx.fillStyle = "rgba(0, 0, 0, 0.08)";
          ctx.fillRect(0, 0, matrixCanvas.width, matrixCanvas.height);
          const cbMode = container.dataset.cbMode;
          if (cbMode === 'deuteranopia' || cbMode === 'deuteranomaly') ctx.fillStyle = "#ffff00";
          else if (cbMode === 'protanopia' || cbMode === 'protanomaly') ctx.fillStyle = "#00ffff";
          else if (cbMode === 'tritanopia' || cbMode === 'tritanomaly') ctx.fillStyle = "#ff00ff";
          else ctx.fillStyle = "#00ff66";
          
          ctx.font = fontSize + "px monospace";
          for (let i = 0; i < drops.length; i++) {
            const text = chars[Math.floor(Math.random() * chars.length)];
            ctx.fillText(text, i * fontSize, drops[i] * fontSize);
            if (drops[i] * fontSize > matrixCanvas.height && Math.random() > 0.975) drops[i] = 0;
            drops[i]++;
          }
        }, 33);
        return '<Console> 🟩 MATRIX MODE ENGAGED 🟩 (Type "matrix" again to disable)';
      }
    }

    const AGENT_URL = 'http://127.0.0.1:8765';

    async function runTop() {
      writeLine('<Console> [Starting System Monitor...]');
      const fmtBytes = (n) => {
        if (!isFinite(n)) return '?';
        const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
        while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
        return (i === 0 || n >= 100 ? Math.round(n) : n.toFixed(1)) + ' ' + u[i];
      };
      const fmtUptime = (s) => {
        s = Math.floor(s); const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
        return (d ? d + 'd ' : '') + h + 'h ' + m + 'm';
      };

      const topUI = document.createElement('div');
      topUI.style.cssText = 'border: 1px solid #00ff66; padding: 15px; margin-top: 10px; background: #050505; max-width: 560px; font-family: monospace; text-align: left;';
      const sourceEl = document.createElement('div');
      sourceEl.style.cssText = 'color: #aaa; font-size: 12px; margin-bottom: 12px;';
      const rowsEl = document.createElement('div');
      const infoEl = document.createElement('pre');
      infoEl.style.cssText = 'margin: 5px 0 0; white-space: pre-wrap; color: #aaa; font-size: 12px;';
      const stopBtn = document.createElement('button');
      stopBtn.textContent = '✖ Stop Monitoring';
      stopBtn.style.cssText = 'background: transparent; color: #ff6b6b; border: 1px solid #ff6b6b; padding: 5px 10px; cursor: pointer; margin-top: 10px; font-family: monospace;';
      topUI.append(sourceEl, rowsEl, infoEl, stopBtn);
      output.appendChild(topUI);
      scrollToBottom();

      let rowMap = {};
      function setRow(key, label, pct, text, color) {
        let r = rowMap[key];
        if (!r) {
          const el = document.createElement('div'); el.style.marginBottom = '12px';
          const lab = document.createElement('strong'); lab.textContent = label;
          const bg = document.createElement('div'); bg.className = 'bar-bg';
          const fill = document.createElement('div'); fill.className = 'bar-fill'; if (color) fill.style.background = color;
          bg.appendChild(fill);
          const t = document.createElement('span');
          el.append(lab, document.createElement('br'), bg, t);
          rowsEl.appendChild(el);
          r = rowMap[key] = { el, fill, t };
        }
        r.fill.style.width = Math.max(0, Math.min(100, pct || 0)) + '%';
        r.t.textContent = text;
        return r;
      }
      function setCores(r, cores) {
        if (!r.coresEl) {
          r.coresEl = document.createElement('div');
          r.coresEl.style.cssText = 'display: flex; gap: 2px; margin-top: 4px;';
          r.el.appendChild(r.coresEl);
        }
        while (r.coresEl.children.length < cores.length) {
          const b = document.createElement('div'); b.style.cssText = 'flex: 1; height: 24px; background: #111; position: relative;';
          const f = document.createElement('div'); f.style.cssText = 'position: absolute; bottom: 0; left: 0; right: 0; background: #00ff66;';
          b.appendChild(f); r.coresEl.appendChild(b);
        }
        cores.forEach((p, i) => { r.coresEl.children[i].firstChild.style.height = p + '%'; });
      }

      let lagSum = 0, frames = 0, rafId = 0;
      let lastBeat = performance.now(), windowStart = lastBeat;

      const beat = setInterval(() => {
        const n = performance.now();
        if (!document.hidden) lagSum += Math.max(0, n - lastBeat - 50);
        lastBeat = n;
      }, 50);
      const raf = () => { frames++; rafId = requestAnimationFrame(raf); };
      rafId = requestAnimationFrame(raf);

      let pressureState = null, pressureObs = null, pressureSupported = false;
      try {
        if ('PressureObserver' in window && (PressureObserver.knownSources || []).includes('cpu')) {
          pressureObs = new PressureObserver((recs) => { pressureState = recs[recs.length - 1].state; });
          await pressureObs.observe('cpu', { sampleInterval: 1000 });
          pressureSupported = true;
        }
      } catch (e) { pressureObs = null; pressureSupported = false; }

      let battery = null;
      if (navigator.getBattery) navigator.getBattery().then(b => { battery = b; }).catch(() => {});

      // ---- optional local agent (real system stats) ----
      let agentWait = 0; // ticks until we probe for the agent again
      async function probeAgent() {
        const c = new AbortController(); const id = setTimeout(() => c.abort(), 900);
        try {
          const r = await fetch(AGENT_URL + '/stats', { signal: c.signal, cache: 'no-store' });
          return r.ok ? await r.json() : null;
        } catch (e) { return null; } finally { clearTimeout(id); }
      }

      let lastMode = null, stopped = false;
      function stop(manual) {
        if (stopped) return; stopped = true;
        clearInterval(beat); clearInterval(tickId); cancelAnimationFrame(rafId);
        try { if (pressureObs) pressureObs.disconnect(); } catch (e) {}
        if (topUI.isConnected) topUI.remove();
        if (manual) { writeLine('<Console> [System Monitor Stopped]'); maintainFocus(); }
      }
      stopBtn.onclick = () => stop(true);

      const tick = async () => {
        if (stopped) return;
        if (!topUI.isConnected) return stop(false); // e.g. the terminal was cleared
        const now = performance.now();
        const elapsed = Math.max(1, now - windowStart); windowStart = now;
        const hidden = document.hidden;
        const pageBusy = Math.min(100, Math.round(lagSum / elapsed * 100));
        const fps = Math.round(frames / (elapsed / 1000));
        lagSum = 0; frames = 0;

        let agent = null;
        if (agentWait <= 0) { agent = await probeAgent(); if (!agent) agentWait = 10; } else agentWait--;
        if (agent) agentWait = 0; // keep polling every tick while it is up
        if (stopped) return;

        const mode = agent ? 'agent' : 'browser';
        if (mode !== lastMode) { rowsEl.textContent = ''; rowMap = {}; lastMode = mode; }
        sourceEl.textContent = agent
          ? 'Source: local console-agent (real system stats) + browser sensors'
          : 'Source: browser only (estimates). For real Task Manager numbers, run console-agent.js on your PC.';

        const info = [];
        if (agent) {
          const c = agent.cpu, m = agent.mem;
          const rc = setRow('cpu', 'CPU', c.percent, c.percent + '%  ' + c.count + ' threads  ' + c.model);
          setCores(rc, c.cores);
          setRow('mem', 'Memory', Math.round(m.used / m.total * 100), fmtBytes(m.used) + ' / ' + fmtBytes(m.total) + ' (' + Math.round(m.used / m.total * 100) + '%)');
          (agent.disks || []).forEach(d => {
            const pct = Math.round(d.used / d.total * 100);
            setRow('disk:' + d.mount, 'Disk ' + d.mount, pct, fmtBytes(d.used) + ' / ' + fmtBytes(d.total) + ' used (' + pct + '%)', '#4da6ff');
          });
          info.push('System uptime: ' + fmtUptime(agent.uptime) + '  (' + agent.platform + ')');
        } else {
          if (pressureSupported) {
            const map = { nominal: 20, fair: 50, serious: 80, critical: 100 };
            setRow('cpu', 'System CPU pressure', map[pressureState] || 0, pressureState ? pressureState.toUpperCase() + '  (coarse: nominal / fair / serious / critical)' : 'waiting for first sample...');
          } else {
            setRow('cpu', 'System CPU', 0, 'Unavailable in this browser. Run console-agent.js for real CPU %.');
          }
          info.push('CPU threads: ' + (navigator.hardwareConcurrency || '?') + (navigator.deviceMemory ? '   RAM (approx, capped by browser): ' + navigator.deviceMemory + ' GB' : ''));
        }

        // Browser section (always shown)
        setRow('tab', 'This tab: main-thread load', hidden ? 0 : pageBusy, hidden ? 'paused (tab hidden)' : pageBusy + '%', '#ffd93d');
        setRow('fps', 'Frame rate', hidden ? 0 : Math.min(100, fps / 60 * 100), hidden ? 'paused (tab hidden)' : fps + ' FPS');
        if (performance.memory) {
          const used = performance.memory.usedJSHeapSize, lim = performance.memory.jsHeapSizeLimit;
          setRow('heap', 'This tab: JS memory', Math.round(used / lim * 100), fmtBytes(used) + ' / ' + fmtBytes(lim) + ' limit');
        }
        try {
          if (navigator.storage && navigator.storage.estimate) {
            const est = await navigator.storage.estimate();
            let ls = 0;
            try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); ls += (k.length + (localStorage.getItem(k) || '').length) * 2; } } catch (e) {}
            const pct = est.quota ? est.usage / est.quota * 100 : 0;
            setRow('storage', 'This site: browser storage', pct, fmtBytes(est.usage || 0) + ' of ' + fmtBytes(est.quota || 0) + ' quota (' + pct.toFixed(2) + '%)  localStorage: ' + fmtBytes(ls), '#4da6ff');
          }
        } catch (e) {}
        if (battery) {
          const lv = Math.round(battery.level * 100);
          setRow('bat', 'Battery', lv, lv + '%' + (battery.charging ? ' (Charging)' : ''), '#ffd93d');
        }

        const conn = navigator.connection;
        info.push('Network: ' + (navigator.onLine ? 'online' : 'OFFLINE') + (conn ? '  ' + (conn.effectiveType || '?') + ', ~' + (conn.downlink != null ? conn.downlink : '?') + ' Mbps, RTT ' + (conn.rtt != null ? conn.rtt : '?') + ' ms' + (conn.saveData ? ', data saver on' : '') : ''));
        info.push('Console session: ' + fmtUptime(performance.now() / 1000));
        infoEl.textContent = info.join('\n');
      };
      const tickId = setInterval(tick, 1000);
      tick();
    }

    function openSandbox() {
      writeLine('<Console> [Opening Code Sandbox...]');
      const windowFrame = document.createElement('div');
      windowFrame.style.cssText = `border: 2px solid #00ff66; margin-top: 10px; background: #050505; display: flex; flex-direction: column; box-shadow: 0 0 10px rgba(0, 255, 102, 0.2); max-width: 800px; text-align: left;`;
      const titleBar = document.createElement('div');
      titleBar.style.cssText = `background: #00ff66; color: #000; padding: 5px 10px; font-weight: bold; display: flex; justify-content: space-between; align-items: center;`;
      titleBar.innerHTML = `<span>Visual Sandbox Emulator v2.0</span>`;
      const toolbar = document.createElement('div');
      toolbar.style.cssText = `padding: 10px; display: flex; gap: 10px; border-bottom: 1px solid #222;`;
      const selector = document.createElement('select');
      selector.innerHTML = '<option value="web">HTML/CSS/JS</option><option value="py">Python</option>';
      selector.style.cssText = 'background: #0d0d0d; color: #00ff66; border: 1px solid #00ff66; padding: 5px; font-family: monospace;';
      const runBtn = document.createElement('button');
      runBtn.textContent = '▶ Run Code';
      runBtn.style.cssText = 'background: #00ff66; color: #000; border: none; padding: 5px 15px; font-weight: bold; cursor: pointer; font-family: monospace;';
      const closeBtn = document.createElement('button');
      closeBtn.textContent = '✖ Close';
      closeBtn.style.cssText = 'background: transparent; color: #ff6b6b; border: 1px solid #ff6b6b; padding: 5px 15px; cursor: pointer; font-family: monospace; margin-left: auto;';

      toolbar.appendChild(selector); toolbar.appendChild(runBtn); toolbar.appendChild(closeBtn);

      const editor = document.createElement('textarea');
      editor.className = 'sandbox-editor';
      editor.placeholder = '// Write HTML, CSS, or JS here...';
      editor.value = '<h1 style="color: #00ff66; font-family: monospace;">Hello from the Visual Sandbox!</h1>\n<p style="color: white;">You can render actual HTML here.</p>';

      const outputScreen = document.createElement('iframe');
      outputScreen.style.cssText = `background: #ffffff; width: 100%; height: 250px; border: none; border-top: 1px solid #222; display: block;`;

      windowFrame.appendChild(titleBar); windowFrame.appendChild(toolbar); windowFrame.appendChild(editor); windowFrame.appendChild(outputScreen);
      output.appendChild(windowFrame);
      scrollToBottom();

      selector.onchange = () => {
        if (selector.value === 'web') editor.value = '<h1 style="color: #00ff66; font-family: monospace;">Hello from the Visual Sandbox!</h1>\n<p style="color: white;">You can render actual HTML here.</p>';
        else editor.value = 'import sys\nprint("Hello from Python!")\n2 + 2';
      };

      closeBtn.onclick = () => windowFrame.remove();

      runBtn.onclick = async () => {
        const code = editor.value.trim(), lang = selector.value;
        if (lang === 'web') {
          const doc = outputScreen.contentWindow.document;
          doc.open(); doc.write(code); doc.close();
        } else if (lang === 'py') {
          outputScreen.style.background = '#000'; outputScreen.style.color = '#00ff66'; outputScreen.style.fontFamily = 'monospace'; outputScreen.style.padding = '10px'; outputScreen.style.whiteSpace = 'pre-wrap';
          const doc = outputScreen.contentWindow.document;
          doc.open(); doc.write('<div style="padding: 10px; color: #00ff66; background: #000; font-family: monospace; height: 100%;">> Booting Python engine...\n</div>'); doc.close();
          input.disabled = true;
          
          try {
            const py = await getPyodide();
            let pyOutput = '';
            py.setStdout({ batched: (s) => { pyOutput += s + '\n'; } });
            py.setStderr({ batched: (s) => { pyOutput += '[stderr] ' + s + '\n'; } });
            let result = py.runPython(code);
            if (result !== undefined && result !== null) pyOutput += '=> ' + String(result) + '\n';
            doc.body.innerHTML += '<pre style="margin:0; padding: 10px;">' + escapeHtml(pyOutput) + '</pre>';
          } catch (err) {
            doc.body.innerHTML += '<pre style="margin:0; padding: 10px; color: #ff6b6b;">[Python Error]: ' + escapeHtml(err.message) + '</pre>';
          } finally {
            input.disabled = false; maintainFocus();
          }
        }
        scrollToBottom();
      };
    }

    async function fetchWeather(city) {
      try {
        const res = await fetch(`${WORKER_URL}/weather?city=${encodeURIComponent(city)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return `<Console> [Weather]: ${(await res.text()).trim()}`;
      } catch (err) { playError(); return `<Console> [Weather Error]: Could not fetch weather for "${city}". ${err.message}`; }
    }

    async function fetchDefinition(word) {
      try {
        const res = await fetch(`${WORKER_URL}/define?word=${encodeURIComponent(word)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
          const entry = data[0];
          const partOfSpeech = entry.meanings[0].partOfSpeech;
          const definition = entry.meanings[0].definitions[0].definition;
          return `<Console> [${entry.word}] (${partOfSpeech}):\n  ${definition}`;
        }
        playError(); return `<Console> [Definition Error]: No definitions found for "${word}".`;
      } catch (err) { playError(); return `<Console> [Definition Error]: Could not fetch definition for "${word}". ${err.message}`; }
    }

    const zoneList = [
      "Negative Offsets:", " - UTC-12:00 (Baker Island)", " - UTC-11:00 (Samoa)", " - UTC-10:00 (Hawaii)",
      " - UTC-09:30 (Marquesas)", " - UTC-09:00 (Alaska)", " - UTC-08:00 (PST)",
      " - UTC-07:00 (MST)", " - UTC-06:00 (CST)", " - UTC-05:00 (EST)",
      " - UTC-04:00 (AST)", " - UTC-03:30 (Newfoundland)", " - UTC-03:00 (Brazil/Arg)",
      " - UTC-02:00 (S. Georgia)", " - UTC-01:00 (Azores)", "",
      "Baseline:", " - UTC+00:00 (GMT/London)", "",
      "Positive Offsets:", " - UTC+01:00 (CET/Paris)", " - UTC+02:00 (EET/Athens)", " - UTC+03:00 (Moscow/Riyadh)",
      " - UTC+03:30 (Tehran)", " - UTC+04:00 (Dubai)", " - UTC+04:30 (Kabul)",
      " - UTC+05:00 (Karachi)", " - UTC+05:30 (India/IST)", " - UTC+05:45 (Kathmandu)",
      " - UTC+06:00 (Dhaka)", " - UTC+06:30 (Yangon)", " - UTC+07:00 (Bangkok)",
      " - UTC+08:00 (Singapore/Beijing)", " - UTC+08:45 (Eucla)", " - UTC+09:00 (Tokyo/Seoul)",
      " - UTC+09:30 (Adelaide)", " - UTC+10:00 (Sydney)", " - UTC+10:30 (Lord Howe)",
      " - UTC+11:00 (Solomon Islands)", " - UTC+12:00 (Auckland)", " - UTC+12:45 (Chatham)",
      " - UTC+13:00 (Tonga)", " - UTC+13:45 (Chatham DST)", " - UTC+14:00 (Kiritimati)"
    ];

    function parseOffsetTime(offsetStr) {
      let str = String(offsetStr).toUpperCase().replace('UTC', '').replace('GMT', '').trim();
      if (!/^[+-]?\d{1,2}([:.]\d{2})?$/.test(str)) return new Date().toLocaleTimeString('en-US', { timeZone: 'UTC' }) + ' (UTC — invalid offset ignored)';
      let sign = 1;
      if (str.startsWith('-')) { sign = -1; str = str.substring(1); }
      else if (str.startsWith('+')) str = str.substring(1);

      let hours = 0, minutes = 0;
      if (str.includes(':')) { let parts = str.split(':'); hours = parseInt(parts[0], 10) || 0; minutes = parseInt(parts[1], 10) || 0; }
      else if (str.includes('.')) { let val = parseFloat(str); hours = Math.floor(val); minutes = Math.round((val - hours) * 60); }
      else hours = parseInt(str, 10) || 0;

      let totalOffsetMinutes = sign * (hours * 60 + minutes);
      let now = new Date(), utcTime = now.getTime() + (now.getTimezoneOffset() * 60000);
      return new Date(utcTime + (totalOffsetMinutes * 60000)).toLocaleTimeString('en-US');
    }

    async function runInfo() {
      writeLine('<Console> [Gathering System & API Info...]');
      writeLine('\n--- [NETWORK & IP] ---');
      try {
        const ipRes = await fetch('https://ipapi.co/json/');
        if (ipRes.ok) {
          const ipData = await ipRes.json();
          writeLine(`Public IP: ${ipData.ip}`);
          writeLine(`Location: ${ipData.city}, ${ipData.region}, ${ipData.country_name}`);
          writeLine(`ISP / Org: ${ipData.org}`);
          writeLine(`Timezone: ${ipData.timezone}`);
        } else writeLine('IP Fetch: Failed');
      } catch (e) { writeLine('IP Fetch: Blocked or Offline'); }

      writeLine('\n--- [GPU / RENDERER] ---');
      try {
        const canvas = document.createElement('canvas');
        const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
        if (gl) {
          const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
          if (debugInfo) {
            writeLine(`GPU Vendor: ${gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL)}`);
            writeLine(`GPU Renderer: ${gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)}`);
          } else writeLine('GPU Info: WebGL debug extension not supported.');
        } else writeLine('GPU Info: WebGL not supported.');
      } catch (e) { writeLine('GPU Info: Blocked by browser'); }

      writeLine('\n--- [HARDWARE (Estimated)] ---');
      writeLine(`CPU Cores (Logical): ${navigator.hardwareConcurrency || 'Unknown'}`);
      writeLine(`Device Memory (Est): ${navigator.deviceMemory ? navigator.deviceMemory + ' GB' : 'Unknown'}`);
      writeLine(`Max Touch Points: ${navigator.maxTouchPoints || 0}`);
      
      if (navigator.getBattery) {
        try {
          const battery = await navigator.getBattery();
          writeLine(`Battery: ${Math.round(battery.level * 100)}% ${battery.charging ? '(Charging)' : '(Discharging)'}`);
        } catch (e) { writeLine(`Battery: Unavailable`); }
      } else writeLine(`Battery: API not supported`);

      writeLine('\n--- [OS & BROWSER] ---');
      
      const ua = navigator.userAgent;
      let browserName = "Unknown Browser";
      
      if (ua.includes("Lynx")) browserName = "Lynx (Text-based)";
      else if (ua.includes("Tor Browser") || ua.includes("TorBrowser")) browserName = "Tor Browser";
      else if (ua.includes("DuckDuckGo")) browserName = "DuckDuckGo Browser";
      else if (ua.includes("SamsungBrowser")) browserName = "Samsung Internet";
      else if (ua.includes("Opera") || ua.includes("OPR")) browserName = "Opera";
      else if (ua.includes("YaBrowser")) browserName = "Yandex Browser";
      else if (ua.includes("Vivaldi")) browserName = "Vivaldi";
      else if (ua.includes("Edg/") || ua.includes("Edge")) browserName = "Microsoft Edge";
      else if (ua.includes("Brave")) browserName = "Brave";
      else if (ua.includes("UCBrowser") || ua.includes("UC Browser")) browserName = "UC Browser";
      else if (ua.includes("Maxthon")) browserName = "Maxthon";
      else if (ua.includes("QQBrowser")) browserName = "QQ Browser";
      else if (ua.includes("360SE") || ua.includes("360EE")) browserName = "360 Secure Browser";
      else if (ua.includes("Epiphany") || ua.includes("GNOME Web")) browserName = "Epiphany/GNOME Web";
      else if (ua.includes("Midori")) browserName = "Midori";
      else if (ua.includes("Firefox")) browserName = "Mozilla Firefox";
      else if (ua.includes("MSIE") || ua.includes("Trident/")) browserName = "Internet Explorer (Legacy)";
      else if (ua.includes("Chrome")) browserName = "Google Chrome / Chromium";
      else if (ua.includes("Safari")) browserName = "Apple Safari";

      writeLine(`OS (Platform): ${navigator.platform}`);
      writeLine(`Browser: ${browserName}`);
      writeLine(`User Agent: ${navigator.userAgent}`);
      writeLine(`Language: ${navigator.language}`);
      writeLine(`Cookie Enabled: ${navigator.cookieEnabled}`);

      writeLine('\n--- [DISPLAY & SCREEN] ---');
      writeLine(`Screen Resolution: ${window.screen.width}x${window.screen.height}`);
      writeLine(`Available Screen: ${window.screen.availWidth}x${window.screen.availHeight}`);
      writeLine(`Window Size: ${window.innerWidth}x${window.innerHeight}`);
      writeLine(`Color Depth: ${window.screen.colorDepth}-bit`);
      writeLine(`Pixel Ratio: ${window.devicePixelRatio}`);
      writeLine(`Orientation: ${window.screen.orientation ? window.screen.orientation.type : 'Unknown'}`);

      writeLine('\n--- [CLOUD APIS] ---');
      try {
        const res = await fetch(WORKER_URL, { method: 'GET' });
        if (res.ok) {
          const data = await res.json();
          writeLine(`Worker State: ${data.online ? 'online' : 'unknown'} (HTTP ${res.status})`);
          writeLine(`OpenAI Key: ${data.providers.openai}`);
          writeLine(`OpenRouter Key: ${data.providers.openrouter}`);
          if (data.providers.groq) writeLine(`Groq Key: ${data.providers.groq}`);
          if (data.providers.gemini) writeLine(`Gemini Key: ${data.providers.gemini}`);
        } else { playError(); writeLine(`Worker Error: HTTP ${res.status}`); }
      } catch (err) { playError(); writeLine(`Worker Error: Could not reach ${WORKER_URL}`); }
      writeLine('\n<Console> [Info Complete]');
      scrollToBottom();
    }

    async function fetchAIResponse(promptText, isSequential = false, useHistory = true) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 25000); 
        const msgs = useHistory ? chatHistory : [];
        msgs.push({ role: 'user', content: promptText });
        const response = await fetch(WORKER_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({ prompt: promptText, history: msgs, isSequential: isSequential, did: clientIds.did, fp: clientIds.fp, token: (function () { try { return localStorage.getItem('retro_creator_token') || ''; } catch (e) { return ''; } })() }) 
        });
        clearTimeout(timeoutId);
        const data = await response.json();
        
        if (response.ok && data.success) {
          if (useHistory && data.responses && data.responses.length > 0) chatHistory.push({ role: 'assistant', content: data.responses[0].text });
          if (data.creatorToken) { try { localStorage.setItem('retro_creator_token', data.creatorToken); } catch (e) {} }
          return { success: true, responses: data.responses, errors: data.errors, triggerMatrix: data.triggerMatrix, remaining: data.remaining };
        } else {
          playError();
          if (useHistory) chatHistory.pop();
          return { success: false, error: data.error || "Unknown worker error" };
        }
      } catch (err) {
        playError();
        if (useHistory) chatHistory.pop();
        return { success: false, error: "Connection error: Could not reach Cloudflare Worker." };
      }
    }

    async function callOllama(promptText) {
      try {
        const ollamaController = new AbortController();
        const timeoutId = setTimeout(() => ollamaController.abort(), 90000);
        const res = await fetch('http://127.0.0.1:11434/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ollamaController.signal,
          body: JSON.stringify({ model: 'llama3.2:3b', messages: [{ role: 'user', content: promptText }], stream: false })
        });
        clearTimeout(timeoutId);
        const data = await res.json();
        if (data && data.message && data.message.content) return { success: true, text: data.message.content, provider: 'ollama' };
        playError(); return { success: false, error: 'Ollama returned an invalid response.' };
      } catch (err) {
        playError();
        if (err.name === 'AbortError') return { success: false, error: 'Ollama took longer than 90 seconds and was stopped to free up your CPU.' };
        return { success: false, error: 'Ollama connection failed. Is it running? Error: ' + err.message };
      }
    }

    let pyodideInstance = null;
    async function getPyodide() {
      if (pyodideInstance) return pyodideInstance;
      writeLine('<Console> [Downloading Python (Pyodide) engine. This happens only once...]');
      scrollToBottom();
      let loadPyodide;
      try { ({ loadPyodide } = await import('https://cdn.jsdelivr.net/pyodide/v0.25.1/full/pyodide.mjs')); } 
      catch (err) { playError(); throw new Error("CDN import failed: " + err.message); }
      try { pyodideInstance = await loadPyodide({ indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.25.1/full/' }); } 
      catch (err) { playError(); throw new Error("Pyodide init failed: " + err.message); }
      writeLine('<Console> [Python engine ready.]');
      return pyodideInstance;
    }

    function maintainFocus() { if (!input.disabled) input.focus(); }
    setTimeout(maintainFocus, 100);

    function runWhereami() {
      writeLine('<Console> [Requesting location... allow the browser prompt]');
      scrollToBottom();
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          writeLine('<Console> [Location] Lat ' + pos.coords.latitude.toFixed(5) + ', Lon ' + pos.coords.longitude.toFixed(5) + ' (accuracy ~' + Math.round(pos.coords.accuracy) + ' m)');
          scrollToBottom(); maintainFocus();
        },
        (err) => { playError(); writeLine('<Console> [Location Error]: ' + err.message); scrollToBottom(); maintainFocus(); },
        { timeout: 15000 }
      );
    }

    function requirePrivacyConsent(subject, onAgree) {
      if (privacyGateActive) return;
      privacyGateActive = true;
      writeLine('<Console> [WARNING - PRIVACY ADVISORY]');
      writeLine('The "' + subject + '" command will display sensitive system information (Public IP, location, OS, hardware, browser details).');
      writeLine('If you are streaming, recording, or screen-sharing, please PAUSE your stream or END it now.');
      writeLine('Type "agree" to continue, or "end" to cancel.');
      scrollToBottom();

      const handler = (evt) => {
        if (evt.key === 'Enter') {
          evt.preventDefault(); evt.stopImmediatePropagation();
          const val = input.value.trim().toLowerCase();
          if (val === 'agree') {
            privacyGateActive = false; input.removeEventListener('keydown', handler, true);
            writeLine('<Console> [System]: Privacy agreement accepted. Starting ' + subject + '...');
            resetInput(); onAgree();
          } else if (val === 'end') {
            privacyGateActive = false; input.removeEventListener('keydown', handler, true);
            writeLine('<Console> [System]: ' + subject + ' cancelled.');
            resetInput(); maintainFocus();
          } else {
            writeLine('<Console> [System]: Please type "agree" to continue or "end" to cancel.');
            resetInput();
          }
        }
      };
      input.addEventListener('keydown', handler, true);
      maintainFocus();
    }
    
    container.addEventListener('click', (e) => {
      if (window.getSelection().toString().length > 0) return; 
      if (!e.target.classList.contains('inline-picker') && !e.target.closest('.sandbox-editor') && e.target.tagName !== 'SELECT' && e.target.tagName !== 'BUTTON' && e.target.tagName !== 'INPUT' && !e.target.closest('.emulator-wrapper')) maintainFocus();
    });

    input.addEventListener('keydown', async (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        let currentText = input.value.trim().toLowerCase();
        if (currentText === '') return;
        const allCommands = [
          'help', 'test', 'zones', 'weather', 'define', 'calc', 'password', 
          'top', 'matrix', 'save', 'copy', 'whereami', 'share', 'credits', 
          'clear', 'history', 'restore', 'info', 'mode', 'ollama', 'terminal', 
          'linux', 'exit', 'sandbox', 'file', 'note', 'notes', 'wipe', 'wipehistory', 'factoryreset',
          'picker', 'theme', 'rainbow', 'colorblind', 'ascii', 'flip', 
          'roll', 'echo', 'lines', 'chat', 'js?', 'py?', 'meme', 'play', 'ttt', 
          'time', 'c?', 'cpp?', 'rust?', 'cs?', 'java?', 'go?', 'edit', 'doom', 'end'
        ];
        const match = allCommands.find(cmd => cmd.startsWith(currentText));
        if (match) { input.value = match + ' '; autoResize(); }
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (persistentHistory.length === 0) return;
        if (historyIndex < persistentHistory.length - 1) {
          historyIndex++;
          input.value = persistentHistory[persistentHistory.length - 1 - historyIndex];
          autoResize();
        }
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (historyIndex > 0) {
          historyIndex--;
          input.value = persistentHistory[persistentHistory.length - 1 - historyIndex];
          autoResize();
        } else if (historyIndex === 0) {
          historyIndex = -1; input.value = ''; autoResize();
        }
        return;
      }

      if (e.key === 'Enter') {
        if (e.shiftKey) { setTimeout(autoResize, 10); return; }
        e.preventDefault();
        let fullInput = input.value.trim(); 
        if (fullInput === '') return;
        if (privacyGateActive) { resetInput(); return; }
        historyIndex = -1;
        let nowFormatted = new Date().toLocaleTimeString();
        if (!sessionStartTime) sessionStartTime = nowFormatted;
        commandLog.push({ cmd: fullInput, time: nowFormatted });
        pushPersistentHistory(fullInput);
        writeLine('<QWERTY> ' + fullInput);

        if (fullInput.toLowerCase() === 'exit') {
          if (linuxWrapper) { linuxWrapper.remove(); linuxWrapper = null; writeLine('<Console> [Linux emulator closed.]'); } else writeLine('<Console> [No emulator running.]');
          resetInput(); scrollToBottom(); maintainFocus(); return;
        }

        if (fullInput.toLowerCase() === 'end') {
          if (privacyGateActive) { privacyGateActive = false; writeLine('<Console> [System]: Command cancelled.'); } 
          else if (customGameState) { customGameState = null; writeLine('<Console> [Custom Game] Game ended.'); } 
          else if (tttState) { tttState = null; writeLine('<Console> [Tic-Tac-Toe] Game ended.'); } 
          else if (isChatMode) { isChatMode = false; chatHistory = []; writeLine('<Console> Exited Chat Mode. AI memory cleared.'); } 
          else writeLine('<Console> [System]: Nothing to cancel.');
          resetInput(); scrollToBottom(); maintainFocus(); return;
        }

        let parts = fullInput.split(' ');
        let cmdLower = parts[0].toLowerCase();
        let arg = parts.slice(1).join(' ');

        if (cmdLower === 'chat') {
          if (isChatMode) { isChatMode = false; chatHistory = []; writeLine('<Console> Exited Chat Mode. AI memory cleared.'); } 
          else { isChatMode = true; chatHistory = []; writeLine('<Console> Entered Chat Mode. Just type your messages normally. Type "chat" again to exit.'); }
          resetInput(); scrollToBottom(); maintainFocus(); return;
        }

        if (isChatMode) {
          writeLine('<Console> [Thinking...]');
          resetInput(); input.disabled = true;
          let cloudResult = await fetchAIResponse(fullInput, false);

          if (cloudResult.success && cloudResult.responses && cloudResult.responses.length > 0) {
            if (currentMode === 'single') {
              const res = cloudResult.responses[0];
              const line = writeLine(formatAIResponse(res.provider, res.text));
              line.style.color = PROVIDER_COLORS[res.provider] || 'inherit';
            } else {
              cloudResult.responses.forEach(res => {
                const line = writeLine(formatAIResponse(res.provider, res.text) + '\n---');
                line.style.color = PROVIDER_COLORS[res.provider] || 'inherit';
              });
            }
            if (cloudResult.errors && cloudResult.errors.length > 0) {
              cloudResult.errors.forEach(err => {
                const line = writeLine(`<Console> [Error] ${err.provider} failed: ${err.error}`);
                line.style.color = '#ff6b6b';
              });
            }
            if (cloudResult.remaining != null) writeLine('<Console> [AI messages left today: ' + cloudResult.remaining + ']');
            if (cloudResult.triggerMatrix && !matrixInterval) toggleMatrix();
          } else if (ollamaEnabled) {
            writeLine('<Console> [Chat Error]: ' + (cloudResult.error || 'cloud failed') + ' — trying local Ollama...');
            const ollamaResult = await callOllama(fullInput);
            if (ollamaResult.success) {
              const line = writeLine('<Console> [ollama]\n' + ollamaResult.text.trim());
              line.style.color = PROVIDER_COLORS['ollama'];
            } else writeLine('<Console> [Ollama Error]: ' + ollamaResult.error);
          } else {
             writeLine('<Console> [Chat Error]: ' + cloudResult.error);
             writeLine('<Console> Tip: type "ollama on" to enable a local fallback.');
          }
          input.disabled = false; scrollToBottom(); maintainFocus(); return;
        }

        if (fullInput.toLowerCase().startsWith('js?')) {
          let jsCode = fullInput.substring(3).trim();
          writeLine('<Console> [Executing JS...]');
          resetInput(); scrollToBottom();
          try {
            let evalResult = (0, eval)(jsCode);
            if (evalResult !== undefined) {
              const line = document.createElement('div');
              line.style.whiteSpace = 'pre-wrap'; line.style.textAlign = 'left'; 
              line.innerHTML = `<span style="color: ${codeColors.text};">&lt;Console&gt; [Result]:</span><br>` + escapeHtml(String(evalResult));
              output.appendChild(line);
            } else writeLine('<Console> [Result]: Executed successfully (no return value)');
          } catch (err) { playError(); writeLine('<Console> [JS Error]: ' + err.message); }
          scrollToBottom(); maintainFocus(); return;
        }

        if (fullInput.toLowerCase().startsWith('py?')) {
          let pyCode = fullInput.substring(3).trim();
          writeLine('<Console> [Executing Python...]');
          resetInput(); input.disabled = true; scrollToBottom();
          try {
            const py = await getPyodide();
            let pyOutput = '';
            py.setStdout({ batched: (s) => { pyOutput += s + '\n'; } });
            py.setStderr({ batched: (s) => { pyOutput += '[stderr] ' + s + '\n'; } });
            let result = py.runPython(pyCode);
            if (result !== undefined && result !== null) pyOutput += String(result);
            const line = document.createElement('div');
            line.style.whiteSpace = 'pre-wrap'; line.style.textAlign = 'left'; 
            line.innerHTML = `<span style="color: ${codeColors.text};">&lt;Console&gt; [Result]:</span><br>` + escapeHtml(pyOutput);
            output.appendChild(line);
          } catch (err) { playError(); writeLine('<Console> [Python Error]: ' + err.message); }
          input.disabled = false; scrollToBottom(); maintainFocus(); return;
        }

        if (fullInput.toLowerCase().startsWith('rust?') || 
            fullInput.toLowerCase().startsWith('c?') || 
            fullInput.toLowerCase().startsWith('cpp?') || 
            fullInput.toLowerCase().startsWith('cs?') ||
            fullInput.toLowerCase().startsWith('java?') ||
            fullInput.toLowerCase().startsWith('go?')) {
          
          const langMap = { 
            'rust?': 'rust', 'c?': 'c', 'cpp?': 'cpp', 'cs?': 'cs',
            'java?': 'java', 'go?': 'go' 
          };
          const prefix = fullInput.substring(0, fullInput.indexOf('?') + 1).toLowerCase();
          const langName = langMap[prefix];
          let codeToRun = fullInput.substring(prefix.length).trim().replace(/\\n/g, '\n');

          if (!codeToRun) {
             writeLine(`<Console> Usage: ${prefix} [code]`);
             resetInput(); maintainFocus(); return;
          }

          writeLine(`<Console> [Compiling ${langName.toUpperCase()}...]`);
          resetInput(); input.disabled = true; scrollToBottom();

          try {
            const res = await fetch(`${WORKER_URL}/compile`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(Object.assign({
                language: langName,
                code: codeToRun
              }, compileIdentity()))
            });

            const data = await res.json();
            
            if (data.success) {
              const line = document.createElement('div');
              line.style.whiteSpace = 'pre-wrap'; line.style.textAlign = 'left';
              line.innerHTML = `<span style="color: ${codeColors.text};">&lt;Console&gt; [${langName.toUpperCase()} Result]:</span><br>` + escapeHtml(data.output);
              output.appendChild(line);
            } else {
              playError();
              writeLine(`<Console> [${langName.toUpperCase()} Error]: ${data.error}`);
            }
          } catch (err) {
            playError();
            writeLine(`<Console> [Network Error]: Could not reach your worker. ${err.message}`);
          }
          input.disabled = false; scrollToBottom(); maintainFocus(); return;
        }

        if (fullInput.startsWith('*') && fullInput.endsWith('*') && fullInput.length > 2) {
          let promptText = fullInput.substring(1, fullInput.length - 1).trim();
          writeLine('<Console> [Firing all cloud AIs in parallel...]');
          resetInput(); input.disabled = true; scrollToBottom();
          let cloudResult = await fetchAIResponse(promptText, false, false);
          
          if (cloudResult.success && cloudResult.responses && cloudResult.responses.length > 0) {
            if (currentMode === 'single') {
              const res = cloudResult.responses[0];
              const line = writeLine(formatAIResponse(res.provider, res.text) + '\n---');
              line.style.color = PROVIDER_COLORS[res.provider] || 'inherit';
            } else {
              cloudResult.responses.forEach(res => {
                const line = writeLine(formatAIResponse(res.provider, res.text) + '\n---');
                line.style.color = PROVIDER_COLORS[res.provider] || 'inherit';
              });
            }
            if (cloudResult.errors && cloudResult.errors.length > 0) {
              cloudResult.errors.forEach(err => {
                const line = writeLine(`<Console> [Error] ${err.provider} failed: ${err.error}`);
                line.style.color = '#ff6b6b';
              });
            }
            if (cloudResult.remaining != null) writeLine('<Console> [AI messages left today: ' + cloudResult.remaining + ']');
            if (cloudResult.triggerMatrix && !matrixInterval) toggleMatrix();
          } else if (ollamaEnabled) {
            writeLine('<Console> [All cloud APIs failed. Trying local Ollama fallback...]');
            let ollamaResult = await callOllama(promptText);
            if (ollamaResult.success) {
              const line = writeLine('<Console> [ollama]\n' + ollamaResult.text.trim());
              line.style.color = PROVIDER_COLORS['ollama'];
            } else {
              writeLine('<Console> [Ollama Error]: ' + ollamaResult.error);
              if (cloudResult.error) writeLine('<Console> [Cloud Error]: ' + cloudResult.error);
            }
          } else {
            writeLine('<Console> [All cloud APIs failed.]');
            writeLine('<Console> [Ollama fallback is DISABLED. Type "ollama on" to enable local CPU generation.]');
            if (cloudResult.error) writeLine('<Console> [Cloud Error]: ' + cloudResult.error);
          }
          input.disabled = false; scrollToBottom(); maintainFocus(); return;
        }

        if (cmdLower === 'ranbow' || cmdLower === 'reinbow') cmdLower = 'rainbow';

        if (customCommands[cmdLower]) {
          resetInput();
          try { (0, eval)(customCommands[cmdLower]); } catch (err) { playError(); writeLine('<Console> [Custom Cmd Error]: ' + err.message); }
          scrollToBottom(); maintainFocus(); return;
        }

        if (cmdLower.startsWith('utc') || cmdLower.startsWith('+') || cmdLower.startsWith('-')) { arg = fullInput; cmdLower = 'time'; }

        let response = '';
        if (cmdLower === 'test') {
          if (testRunning) { writeLine('<Console> [Test already running]'); resetInput(); maintainFocus(); return; }
          testRunning = true; isTesting = true; resetInput();
          writeLine('<Console> [STARTING MEGA-TEST SEQUENCE...]');
          
          const simulateType = async (text) => {
            if (privacyGateActive) { input.value = 'agree'; autoResize(); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await new Promise(r => setTimeout(r, 300)); }
            input.value = text; input.dispatchEvent(new Event('input', { bubbles: true }));
            await new Promise(r => setTimeout(r, 50));
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            
            await new Promise((resolve) => {
              const start = Date.now();
              const tick = () => { if (!input.disabled || Date.now() - start > 30000) return resolve(); setTimeout(tick, 100); };
              setTimeout(tick, 100);
            });
            
            if (text.includes('lines') || text.includes('weather') || text.includes('info') || text.includes('py?') || text.includes('rust?') || text.includes('c?')) {
              await new Promise(r => setTimeout(r, 2500));
            } else {
              await new Promise(r => setTimeout(r, 400));
            }
          };

          const tour = ["help", "zones", "weather London", "define cat", "calc x3+y3+z3=k", "password", "top", "matrix", "matrix", "copy test", "whereami", "credits", "info", "mode single", "mode multi", "ollama on", "ollama off", "note test", "notes", "picker", "theme #ff0000 #000000", "theme #00ff66 #0d0d0d", "rainbow", "rainbow", "colorblind deuteranopia", "colorblind off", "ascii", "flip", "roll", "roll 80", "echo test", "lines", "js? const arr = [1,2,3,4,5]; const nested = arr.map(x => ({ v: x, sq: x * x })); const fn = (a, b) => a.reduce((acc, c) => acc + c, b); fn(nested.map(o => o.sq), 0); null", "py? import math; data = [{'v': x, 'sq': x * x} for x in range(1, 6)]; total = sum(d['sq'] for d in data); print(math.factorial(10), total); None", "js? 9223372036854775807 + 1", "py? 9223372036854775807 + 1", "js? 2n**128n - 1n", "py? 2**128 - 1", "time", "utc-12", "utc-11", "utc-10", "utc-09:30", "utc-09", "utc-08", "utc-07", "utc-06", "utc-05", "utc-04", "utc-03:30", "utc-03", "utc-02", "utc-01", "utc+00:00", "utc+01", "utc+02", "utc+03", "utc+03:30", "utc+04", "utc+04:30", "utc+05", "utc+05:30", "utc+05:45", "utc+06", "utc+06:30", "utc+07", "utc+08", "utc+08:45", "utc+09", "utc+09:30", "utc+10", "utc+10:30", "utc+11", "utc+12", "utc+12:45", "utc+13", "utc+13:45", "utc+14", "lines"];
          
          for (let i = 0; i < tour.length; i++) {
            writeLine(`<Console> [Test Step ${i + 1}/${tour.length}]: Executing "${tour[i]}"`);
            await simulateType(tour[i]);
          }
          writeLine("<Console> [MEGA-TEST COMPLETE]");
          testRunning = false; isTesting = false; maintainFocus(); return;
        } else if (cmdLower === 'help') {
          response = '<Console> Available commands:\n' +
                     ' - help (shows this menu)\n' +
                     ' - test (runs the automated mega-test tour)\n' +
                     ' - zones (lists all timezone offsets)\n' +
                     ' - weather [city,country] (e.g. "weather London,UK")\n' +
                     ' - define [word] (looks up the definition of a word)\n' +
                     ' - calc [math] (e.g. "calc 5 * 5")\n' +
                     ' - password [length] (generates a secure random password)\n' +
                     ' - top (live monitor: CPU, memory, disk, FPS, network, battery. Run console-agent.js for real system numbers)\n' +
                     ' - matrix (toggles falling code background)\n' +
                     ' - save (downloads terminal history to a text file)\n' +
                     ' - copy [text] (copies text to clipboard - SITE EXCLUSIVE)\n' +
                     ' - whereami (gets your GPS location - SITE EXCLUSIVE)\n' +
                     ' - share [text] (opens native OS share menu - SITE EXCLUSIVE)\n' +
                     ' - credits (shows project credits)\n' +
                     ' - clear (clears terminal & archives current session)\n' +
                     ' - history (views cleared sessions & timestamps)\n' +
                     ' - restore [id] (restores past session output)\n' +
                     ' - info (runs a full system check of APIs, engines, OS, and hardware)\n' +
                     ' - mode single / mode multi (toggle AI response behavior)\n' +
                     ' - ollama on / ollama off (toggle local CPU AI fallback)\n' +
                     ' - chat (starts a persistent conversation with AI memory)\n' +
                     ' - terminal (currently a no-op: the console is already open)\n' +
                     ' - linux (opens a Linux emulator in a new tab)\n' +
                     ' - sandbox (opens a visual JS/Python playground)\n' +
                     ' - file (opens a file picker to load text/code into the terminal)\n' +
                     ' - note [text] (saves a persistent text note)\n' +
                     ' - notes (lists all saved notes)\n' +
                     ' - wipe (deletes all saved notes)\n' +
                     ' - wipehistory (deletes all saved sessions and command history)\n' +
                     ' - factoryreset (wipes ALL local storage data for this site)\n' +
                     ' - picker (opens interactive text & background color pickers)\n' +
                     ' - theme [text_color] [bg_color] (changes console colors)\n' +
                     ' - rainbow (toggles full-screen rainbow mode)\n' +
                     ' - colorblind [mode] (accessibility color palettes)\n' +
                     ' - ascii (prints random ASCII art)\n' +
                     ' - flip (flips a coin)\n' +
                     ' - roll [sides] (rolls a die, defaults to 6 sides)\n' +
                     ' - echo [text] (prints text back)\n' +
                     ' - lines (shows total lines of console code)\n' +
                     ' - meme (plays a random meme sound)\n' +
                     ' - play [sound] (plays a specific meme sound: worcestershire, building)\n' +
                     ' - ttt [difficulty] (starts a game of Tic-Tac-Toe. Difficulties: noob, easy, medium, hard, insane, master)\n' +
                     ' - ttt ag [width] [height] [win] [slip%] [x|o] (Adjustable game. e.g., "ttt ag 5 9 4 5 x")\n' +
                     ' - *[prompt]* (chat with AI by wrapping prompt in asterisks)\n' +
                     '   AI limits: 10 messages per day per AI, 4000 characters per message.\n' +
                     '   Code runs (rust?, c?, cpp?, cs?, java?, go?): 30 per day, 20000 characters.\n' +
                     '   Sending the same message twice within 5 minutes gets you blocked from the AI until Monday.\n' +
                     ' - JS? [code] (run live JavaScript directly in browser)\n' +
                     ' - PY? [code] (run live Python via Pyodide)\n' +
                     ' - RUST? [code] (compile & run Rust via Cloudflare)\n' +
                     ' - C? [code] (compile & run C via Cloudflare)\n' +
                     ' - CPP? [code] (compile & run C++ via Cloudflare)\n' +
                     ' - CS? [code] (compile & run C# via Cloudflare)\n' +
                     ' - JAVA? [code] (compile & run Java via Cloudflare)\n' +
                     ' - GO? [code] (compile & run Go via Cloudflare)\n' +
                     ' - edit [lang] (opens a multiline code editor UI)\n' +
                     ' - doom (opens DOOM 1993 in a new tab)\n' +
                     ' - time (shows local time; "time UTC+5" or just "UTC+5" / "-5" for an offset)\n' +
                     ' - [offset] (shorthand for "time <offset>", e.g. "UTC+02:00" or "-5")\n\n' +
                     'Note: Get ollama because its a local fallback if all of my api keys fail, i got all of them for free so its likely :/\n';
        } else if (cmdLower === 'hack') {
          response = '<Console> Dude thats not how it works, you cant just type hack and its hacked.';
        } else if (cmdLower === 'ttt') {
          if (arg.toLowerCase().startsWith('ag')) {
            const args = arg.split(' ').slice(1);
            if (args.length === 0) response = '<Console> [Custom Game] Usage: ttt ag [width] [height] [win] [slip%] [x|o]\nExample: ttt ag 5 9 4 5 x';
            else if (args.length < 5) response = '<Console> [Custom Game] Invalid arguments. Need 5: width, height, win length, slip %, and player (x/o).\nExample: ttt ag 5 9 4 5 x';
            else {
              const w = parseInt(args[0]), h = parseInt(args[1]), win = parseInt(args[2]), slip = parseFloat(args[3]) / 100, p = args[4].toLowerCase();
              if (isNaN(w) || isNaN(h) || isNaN(win) || isNaN(slip) || (p !== 'x' && p !== 'o')) response = '<Console> [Custom Game] Invalid values. Make sure width/height/win are numbers, slip is a number, and player is x or o.';
              else if (w < 2 || h < 2 || win < 2) response = '<Console> [Custom Game] Board size and win length must be at least 2.';
              else if (w > 20 || h > 20) response = '<Console> [Custom Game] Max board size is 20x20.';
              else if (slip < 0 || slip > 1) response = '<Console> [Custom Game] Slip % must be between 0 and 100.';
              else if (win > w && win > h) response = '<Console> [Custom Game] Win length cannot be larger than both width and height.';
              else {
                customGameState = { width: w, height: h, winLen: win, slipChance: slip, player: p.toUpperCase(), aiPlayer: p === 'x' ? 'O' : 'X', board: Array(w * h).fill(null) };
                let initMsg = `<Console> [Custom Game] Started! Board: ${w}x${h}, Win length: ${win}, AI Slip Chance: ${args[3]}%. You are ${customGameState.player}.\n` + customRenderBoard(customGameState);
                if (customGameState.player === 'O') {
                  const aiMove = customAI_Move(customGameState);
                  customGameState.board[aiMove] = customGameState.aiPlayer;
                  initMsg += `\n<Console> The AI went first in the center.\n` + customRenderBoard(customGameState);
                }
                initMsg += `\nTo play, type "ttt [number]" (e.g. ttt 1).`;
                response = initMsg;
              }
            }
          } else if (customGameState) {
            let move = parseInt(arg);
            if (move >= 1 && move <= customGameState.width * customGameState.height && customGameState.board[move - 1] === null) {
              customGameState.board[move - 1] = customGameState.player;
              if (customCheckWin(customGameState.board, customGameState.width, customGameState.height, customGameState.winLen, customGameState.player)) { response = '<Console> [Custom Game] You win!\n' + customRenderBoard(customGameState); customGameState = null; } 
              else if (!customGameState.board.includes(null)) { response = '<Console> [Custom Game] It\'s a draw!\n' + customRenderBoard(customGameState); customGameState = null; } 
              else {
                const aiMove = customAI_Move(customGameState);
                customGameState.board[aiMove] = customGameState.aiPlayer;
                if (customCheckWin(customGameState.board, customGameState.width, customGameState.height, customGameState.winLen, customGameState.aiPlayer)) { response = '<Console> [Custom Game] The AI wins!\n' + customRenderBoard(customGameState); customGameState = null; } 
                else if (!customGameState.board.includes(null)) { response = '<Console> [Custom Game] It\'s a draw!\n' + customRenderBoard(customGameState); customGameState = null; } 
                else response = '<Console> [Custom Game] Your turn (' + customGameState.player + ').\n' + customRenderBoard(customGameState);
              }
            } else response = '<Console> [Custom Game] Invalid move. Pick an empty spot.\n' + customRenderBoard(customGameState);
          } else if (tttState) {
            let move = parseInt(arg);
            if (move >= 1 && move <= 9 && tttState.board[move - 1] === null) {
              tttState.board[move - 1] = 'X';
              if (tttCheckWin(tttState.board, 'X')) { response = '<Console> [Tic-Tac-Toe] You win!\n' + tttRenderBoard(tttState.board); tttState = null; } 
              else if (!tttState.board.includes(null)) { response = '<Console> [Tic-Tac-Toe] It\'s a draw!\n' + tttRenderBoard(tttState.board); tttState = null; } 
              else {
                const aiMove = tttAIMove(tttState.board, tttState.difficulty);
                tttState.board[aiMove] = 'O';
                if (tttCheckWin(tttState.board, 'O')) { response = '<Console> [Tic-Tac-Toe] The AI wins!\n' + tttRenderBoard(tttState.board); tttState = null; } 
                else if (!tttState.board.includes(null)) { response = '<Console> [Tic-Tac-Toe] It\'s a draw!\n' + tttRenderBoard(tttState.board); tttState = null; } 
                else response = '<Console> [Tic-Tac-Toe] Your turn (X). Type "ttt [1-9]"\n' + tttRenderBoard(tttState.board);
              }
            } else response = '<Console> [Tic-Tac-Toe] Invalid move. Pick an empty spot (1-9).\n' + tttRenderBoard(tttState.board);
          } else {
            const diff = arg.toLowerCase();
            if (['noob', 'easy', 'medium', 'hard', 'insane', 'master'].includes(diff)) {
              tttState = { board: Array(9).fill(null), difficulty: diff };
              customGameState = null;
              response = `<Console> [Tic-Tac-Toe] Game started on ${diff.toUpperCase()} mode. You are X.\n` + tttRenderBoard(tttState.board) + '\nType "ttt [1-9]" to make a move.';
            } else if (diff === '') response = '<Console> [Tic-Tac-Toe] Pick a difficulty: "ttt noob", "ttt easy", "ttt medium", "ttt hard", "ttt insane", or "ttt master".\nOr start an adjustable game: "ttt ag [width] [height] [win] [slip%] [x|o]"';
            else response = '<Console> [Tic-Tac-Toe] Invalid difficulty. Type "ttt" for options.';
          }
        } else if (cmdLower === 'meme') {
          const keys = Object.keys(memeSounds);
          const randomMeme = keys[Math.floor(Math.random() * keys.length)];
          playMemeSound(randomMeme);
          response = `<Console> 🎵 Playing meme sound: [${randomMeme.toUpperCase()}]`;
        } else if (cmdLower === 'play') {
          if (memeSounds[arg]) { playMemeSound(arg); response = `<Console> 🎵 Playing: ${arg}`; } 
          else response = `<Console> Sound not found. Available: ${Object.keys(memeSounds).join(', ')}`;
        } else if (cmdLower === 'copy') {
          if (!arg) response = '<Console> Usage: copy [text]';
          else {
            navigator.clipboard.writeText(arg).catch(err => { playError(); writeLine('<Console> [Clipboard Error] Could not copy. ' + err.message); });
            response = '<Console> [Clipboard] Copied to system clipboard!';
          }
        } else if (cmdLower === 'whereami') {
          if (!navigator.geolocation) { playError(); response = '<Console> Geolocation is not supported by this browser.'; } 
          else {
            if (isTesting) { writeLine('<Console> [whereami skipped during test tour]'); resetInput(); } 
            else {
              resetInput(); requirePrivacyConsent('whereami', runWhereami);
            }
            return;
          }
        } else if (cmdLower === 'share') {
          if (!arg) response = '<Console> Usage: share [text]';
          else if (navigator.share) {
            navigator.share({ text: arg }).then(() => { writeLine('<Console> [Share] Shared successfully!'); scrollToBottom(); }).catch(err => { playError(); writeLine('<Console> [Share Error] Share cancelled or failed.'); scrollToBottom(); });
            response = '';
          } else { playError(); response = '<Console> [Share Error] Native sharing is not supported on this device.'; }
        } else if (cmdLower === 'save') {
          const blob = new Blob([output.textContent], {type: 'text/plain'});
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = 'terminal_history.txt'; a.click();
          response = '<Console> [Saved] Terminal history downloaded as "terminal_history.txt".';
        } else if (cmdLower === 'matrix') {
          response = toggleMatrix();
        } else if (cmdLower === 'top') {
          resetInput(); runTop(); return;
        } else if (cmdLower === 'time') {
          let offsetStr = arg || '';
          if (offsetStr) {
            let displayOffset = offsetStr.toUpperCase().replace('UTC', '').trim();
            if (!displayOffset.startsWith('+') && !displayOffset.startsWith('-')) displayOffset = '+' + displayOffset;
            if (displayOffset === '+') displayOffset = '';
            response = `<Console> [Time]: ${parseOffsetTime(offsetStr)} (UTC${displayOffset})`;
          } else {
            response = `<Console> [Time]: ${new Date().toLocaleTimeString('en-US')} (Local)`;
          }
        } else if (cmdLower === 'edit') {
          resetInput();
          const defaultLang = arg.toLowerCase() || 'c';
          
          const editorUI = document.createElement('div');
          editorUI.style.cssText = 'border: 1px solid #00ff66; padding: 15px; margin-top: 10px; background: #050505; max-width: 700px; font-family: monospace; text-align: left; border-radius: 4px; box-shadow: 0 0 15px rgba(0,255,102,0.2);';
          editorUI.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
              <span style="color: #00ff66; font-weight: bold;">💻 MULTILINE CODE EDITOR</span>
              <select id="edit-lang" style="background: #0d0d0d; color: #00ff66; border: 1px solid #00ff66; padding: 4px; font-family: monospace; outline: none;">
                <option value="c">C</option>
                <option value="cpp">C++</option>
                <option value="rust">Rust</option>
                <option value="cs">C#</option>
                <option value="java">Java</option>
                <option value="go">Go</option>
              </select>
            </div>
            <textarea id="edit-code" spellcheck="false" style="width: 100%; height: 200px; background: #111; color: #fff; border: 1px solid #333; font-family: monospace; font-size: 14px; padding: 10px; box-sizing: border-box; resize: vertical; outline: none; border-radius: 3px; margin-bottom: 10px; white-space: pre; overflow-wrap: normal; overflow-x: auto;"></textarea>
            <div style="display: flex; gap: 10px;">
              <button id="edit-run" style="background: #00ff66; color: #000; border: none; padding: 8px 20px; font-weight: bold; cursor: pointer; font-family: monospace; flex: 1;">▶ Compile & Run</button>
              <button id="edit-close" style="background: transparent; color: #ff6b6b; border: 1px solid #ff6b6b; padding: 8px 20px; cursor: pointer; font-family: monospace;">✖ Close</button>
            </div>
            <pre id="edit-output" style="color: #aaa; margin-top: 10px; font-size: 12px; white-space: pre-wrap; display: none; border-top: 1px solid #333; padding-top: 10px;"></pre>
          `;
          output.appendChild(editorUI);
          scrollToBottom();

          const langSelect = document.getElementById('edit-lang');
          const codeArea = document.getElementById('edit-code');
          const outputArea = document.getElementById('edit-output');
          
          if (['c', 'cpp', 'rust', 'cs', 'java', 'go'].includes(defaultLang)) langSelect.value = defaultLang;

          const boilerplate = {
            'c': '#include <stdio.h>\n\nint main() {\n    printf("Hello from C!\\n");\n    return 0;\n}',
            'cpp': '#include <iostream>\n\nint main() {\n    std::cout << "Hello from C++!" << std::endl;\n    return 0;\n}',
            'rust': 'fn main() {\n    println!("Hello from Rust!");\n}',
            'cs': 'using System;\n\nclass Program {\n    static void Main() {\n        Console.WriteLine("Hello from C#!");\n    }\n}',
            'java': 'public class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello from Java!");\n    }\n}',
            'go': 'package main\n\nimport "fmt"\n\nfunc main() {\n    fmt.Println("Hello from Go!")\n}'
          };

          codeArea.value = boilerplate[langSelect.value] || '';

          langSelect.onchange = () => {
            if (codeArea.value.trim() === '' || Object.values(boilerplate).includes(codeArea.value)) {
              codeArea.value = boilerplate[langSelect.value] || '';
            }
          };

          document.getElementById('edit-close').onclick = () => {
            editorUI.remove();
            maintainFocus();
          };

          document.getElementById('edit-run').onclick = async () => {
            const lang = langSelect.value;
            const code = codeArea.value;
            
            outputArea.style.display = 'block';
            outputArea.textContent = `[Compiling ${lang.toUpperCase()}...]`;
            outputArea.style.color = '#ffd93d';
            
            try {
              const res = await fetch(`${WORKER_URL}/compile`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(Object.assign({ language: lang, code: code }, compileIdentity()))
              });
              const data = await res.json();
              
              if (data.success) {
                outputArea.textContent = data.output;
                outputArea.style.color = '#00ff66';
              } else {
                outputArea.textContent = `Error: ${data.error}`;
                outputArea.style.color = '#ff6b6b';
              }
            } catch (err) {
              outputArea.textContent = `Network Error: ${err.message}`;
              outputArea.style.color = '#ff6b6b';
            }
            scrollToBottom();
          };
          
          maintainFocus();
          return;
        } else if (cmdLower === 'doom') {
          writeLine('<Console> [Booting DOOM (1993)...]');
          writeLine('<Console> Note: Opening DOOM in a new tab to bypass iframe security.');
          window.open('https://silentspacemarine.com/', '_blank');
          response = '<Console> RIP AND TEAR. (Check your new tab!)';
          scrollToBottom();
        } else if (cmdLower === 'calc') {
          if (!arg) response = '<Console> Usage: calc [math expression]';
          else {
            try {
              const safeExpr = arg.replace(/[^0-9\+\-\*\/\.\(\)\s]/g, '');
              const result = (0, eval)(safeExpr);
              response = `<Console> [Calc]: ${safeExpr} = ${result}`;
            } catch (e) { playError(); response = '<Console> [Calc Error]: Invalid math expression.'; }
          }
        } else if (cmdLower === 'password') {
          let len = parseInt(arg);
          if (isNaN(len)) len = 16;
          if (len < 1) len = 16;
          if (len > 128) { playError(); response = '<Console> Max password length is 128.'; }
          else {
            const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()_+";
            let pass = "";

            const limit = 256 - (256 % chars.length);
            const buf = new Uint8Array(len * 2);
            while (pass.length < len) {
              crypto.getRandomValues(buf);
              for (let i = 0; i < buf.length && pass.length < len; i++) {
                if (buf[i] < limit) pass += chars.charAt(buf[i] % chars.length);
              }
            }
            response = `<Console> [Password]: ${pass}`;
          }
        } else if (cmdLower === 'weather') {
          if (!arg) response = '<Console> Usage: weather [city,country]';
          else {
            resetInput(); input.disabled = true; writeLine('<Console> [Fetching weather...]');
            response = await fetchWeather(arg);
            input.disabled = false; maintainFocus();
          }
        } else if (cmdLower === 'define') {
          if (!arg) response = '<Console> Usage: define [word]';
          else {
            resetInput(); input.disabled = true; writeLine('<Console> [Fetching definition...]');
            response = await fetchDefinition(arg);
            input.disabled = false; maintainFocus();
          }
        } else if (cmdLower === 'mode') {
          if (arg === 'single' || arg === 'multi') { currentMode = arg; response = `<Console> AI Response Mode set to: ${currentMode.toUpperCase()}`; } 
          else response = `<Console> Current mode: ${currentMode.toUpperCase()}\nUsage: mode single OR mode multi`;
        } else if (cmdLower === 'ollama') {
          if (arg === 'on') { ollamaEnabled = true; response = '<Console> Ollama fallback ENABLED.'; } 
          else if (arg === 'off') { ollamaEnabled = false; response = '<Console> Ollama fallback DISABLED. Terminal will rely only on cloud APIs.'; } 
          else response = `<Console> Ollama fallback is currently: ${ollamaEnabled ? 'ENABLED' : 'DISABLED'}\nUsage: ollama on OR ollama off`;
        } else if (cmdLower === 'terminal') {
          writeLine('<Console> [Spawning sub-terminal...]');
          resetInput();
          const script = document.createElement('script'); script.textContent = window.__TERMINAL_SCRIPT__;
          document.body.appendChild(script);
          scrollToBottom(); maintainFocus(); return;
        } else if (cmdLower === 'zones') {
          response = '<Console> Available Offsets:\n' + zoneList.join('\n');
        } else if (cmdLower === 'file') {
          openFilePicker(); resetInput(); return;
        } else if (cmdLower === 'info') {
          resetInput();
          try {
            if (isTesting) { input.disabled = true; try { await runInfo(); } finally { input.disabled = false; maintainFocus(); } } 
            else { requirePrivacyConsent('info', async () => { input.disabled = true; try { await runInfo(); } finally { input.disabled = false; maintainFocus(); } }); }
          } catch (e) { input.disabled = false; maintainFocus(); }
          return;
        } else if (cmdLower === 'linux') {
          resetInput(); input.disabled = true;
          try { await runLinux(); } finally { input.disabled = false; maintainFocus(); }
          return;
        } else if (cmdLower === 'sandbox') {
          resetInput(); openSandbox(); maintainFocus(); return;
        } else if (cmdLower === 'note') {
          if (!arg) response = '<Console> Usage: note [your text here]';
          else {
            try {
              const notes = JSON.parse(localStorage.getItem('retro_notes') || '[]');
              notes.push({ time: nowFormatted, text: arg });
              localStorage.setItem('retro_notes', JSON.stringify(notes));
              response = `<Console> [Note Saved]: "${arg}"`;
            } catch (e) { playError(); response = '<Console> [Error]: Could not save note (Storage full or blocked).'; }
          }
        } else if (cmdLower === 'notes') {
          try {
            const notes = JSON.parse(localStorage.getItem('retro_notes') || '[]');
            if (notes.length === 0) response = '<Console> No notes saved. Use "note [text]" to create one.';
            else {
              let noteLines = ['<Console> Saved Notes:'];
              notes.forEach((n, i) => { noteLines.push(`  [${i + 1}] ${n.time} - ${n.text}`); });
              response = noteLines.join('\n');
            }
          } catch (e) { playError(); response = '<Console> [Error]: Could not load notes.'; }
        } else if (cmdLower === 'wipe') {
          try { localStorage.removeItem('retro_notes'); response = '<Console> All saved notes have been wiped.'; } 
          catch (e) { playError(); response = '<Console> [Error]: Could not wipe notes.'; }
        } else if (cmdLower === 'wipehistory') {
          try {
            archivedSessions = [];
            localStorage.removeItem('retro_console_history');
            persistentHistory = [];
            localStorage.removeItem(CMD_HISTORY_KEY);
            sessionStartTime = null; commandLog = []; historyIndex = -1;
            clearOutput('<Console> All session history and command history have been permanently wiped.');
            resetInput(); maintainFocus(); return;
          } catch (e) { playError(); response = '<Console> [Error]: Could not wipe history.'; }
        } else if (cmdLower === 'factoryreset') {
          try {
            const keepDid = localStorage.getItem('retro_did'), keepTok = localStorage.getItem('retro_creator_token');
            localStorage.clear();
            if (keepDid) localStorage.setItem('retro_did', keepDid);
            if (keepTok) localStorage.setItem('retro_creator_token', keepTok);
            writeLine('<Console> [FACTORY RESET] All local storage data cleared. Reloading...');
            setTimeout(() => location.reload(), 1500);
            return;
          } catch (e) { playError(); response = '<Console> [Error]: Could not factory reset.'; }
        } else if (cmdLower === 'rainbow') {
          const isColorblind = ['protanopia', 'protanomaly', 'deuteranopia', 'deuteranomaly', 'tritanopia', 'tritanomaly'].includes(container.dataset.cbMode);
          if (isColorblind) { playError(); response = '<Console> [Accessibility]: Rainbow mode is not compatible with colorblind mode. Please type "colorblind off" first.'; } 
          else if (container.classList.contains('rainbow-mode')) {
            container.classList.remove('rainbow-mode', 'rainbow-bg');
            container.style.color = codeColors.text;
            container.style.backgroundColor = matrixInterval ? 'rgba(0, 0, 0, 0.1)' : 'rgba(0, 0, 0, 0.4)';
            response = '<Console> Rainbow mode disabled.';
          } else { container.classList.add('rainbow-mode', 'rainbow-bg'); response = '<Console> 🌈 RAINBOW MODE ENGAGED 🌈 (Type "rainbow" again to disable)'; }
        } else if (cmdLower === 'colorblind') {
          if (!arg) {
            response = '<Console> Colorblind Modes available:\n - colorblind protanopia\n - colorblind protanomaly\n - colorblind deuteranopia\n - colorblind deuteranomaly\n - colorblind tritanopia\n - colorblind tritanomaly\n - colorblind off';
          } else {
            container.classList.remove('rainbow-mode', 'rainbow-bg');
            container.dataset.cbMode = arg;
            if (arg === 'protanopia') { container.style.color = '#00ffff'; container.style.backgroundColor = 'rgba(0, 0, 0, 0.9)'; codeColors = { keyword: '#00ffff', string: '#ffffff', number: '#aaaaaa', comment: '#666666', text: '#00ffff' }; response = '<Console> Colorblind mode set to: PROTANOPIA'; } 
            else if (arg === 'protanomaly') { container.style.color = '#87ceeb'; container.style.backgroundColor = 'rgba(0, 0, 0, 0.9)'; codeColors = { keyword: '#87ceeb', string: '#ffffff', number: '#aaaaaa', comment: '#666666', text: '#87ceeb' }; response = '<Console> Colorblind mode set to: PROTANOMALY'; } 
            else if (arg === 'deuteranopia') { container.style.color = '#ffff00'; container.style.backgroundColor = 'rgba(0, 0, 40, 0.9)'; codeColors = { keyword: '#ffff00', string: '#ffffff', number: '#aaaaaa', comment: '#666666', text: '#ffff00' }; response = '<Console> Colorblind mode set to: DEUTERANOPIA'; } 
            else if (arg === 'deuteranomaly') { container.style.color = '#ffd700'; container.style.backgroundColor = 'rgba(0, 0, 0, 0.9)'; codeColors = { keyword: '#ffd700', string: '#ffffff', number: '#aaaaaa', comment: '#666666', text: '#ffd700' }; response = '<Console> Colorblind mode set to: DEUTERANOMALY'; } 
            else if (arg === 'tritanopia') { container.style.color = '#ff00ff'; container.style.backgroundColor = 'rgba(0, 40, 40, 0.9)'; codeColors = { keyword: '#ff00ff', string: '#ffffff', number: '#aaaaaa', comment: '#666666', text: '#ff00ff' }; response = '<Console> Colorblind mode set to: TRITANOPIA'; } 
            else if (arg === 'tritanomaly') { container.style.color = '#ffb6c1'; container.style.backgroundColor = 'rgba(0, 20, 20, 0.9)'; codeColors = { keyword: '#ffb6c1', string: '#ffffff', number: '#aaaaaa', comment: '#666666', text: '#ffb6c1' }; response = '<Console> Colorblind mode set to: TRITANOMALY'; } 
            else if (arg === 'off') { container.style.color = '#00ff66'; container.style.backgroundColor = matrixInterval ? 'rgba(0, 0, 0, 0.1)' : 'rgba(0, 0, 0, 0.4)'; codeColors = { keyword: '#c678dd', string: '#98c379', number: '#d19a66', comment: '#5c6370', text: '#00ff66' }; container.dataset.cbMode = 'none'; response = '<Console> Colorblind mode disabled. Restored default.'; } 
            else { playError(); response = '<Console> Unknown mode. Type "colorblind" for options.'; }
          }
        } else if (cmdLower === 'ascii') {
          const art = ["  /\\_/\\  \n ( o.o ) \n  > ^ <  ", "  _____  \n |     | \n |_____| ", "   ___   \n  /___\\  \n  |___|  ", "  .---.  \n /     \\ \n \\     / \n  '---'  "];
          response = art[Math.floor(Math.random() * art.length)];
        } else if (cmdLower === 'flip') {
          response = '<Console> 🪙 ' + (Math.random() < 0.5 ? 'HEADS' : 'TAILS');
        } else if (cmdLower === 'roll') {
          let sides = parseInt(arg);
          if (isNaN(sides) || sides < 2) sides = 6;
          const rollResult = Math.floor(Math.random() * sides) + 1;
          response = `<Console> 🎲 You rolled a d${sides} and got a ${rollResult}!`;
        } else if (cmdLower === 'echo') {
          response = arg || '<Console> (nothing to echo)';
        } else if (cmdLower === 'credits') {
          response = '<Console> Credits\n' +
                     '\n' +
                     'Ideas for The Console and idea of The Console: QWERTY (also known as Mason, RTG elicit and Real Elicit)\n' +
                     '\n' +
                     'Coders:\n' +
                     ' - QWERTY (creator)\n' +
                     ' - Gemini (made ~400 and fired because of usage limits and inefficiency)\n' +
                     ' - DeepSeek (fixed all of Gemini\'s lines of code and made better code)\n' +
                     ' - Brave Search Assistant (corrected few Gemini lines and DeepSeek lines of code)\n' +
                     ' - Claude (fixed bugs, rebuilt the top monitor, wrote console-agent.js and patched the Worker)\n' +
                     ' - Qwen (wrote no code yet)\n' +
                     ' - Kimi AI (wrote no code yet)\n' +
                     ' - ChatGPT (wrote no code yet)\n' +
                     '\n' +
                     'AI responses: Open ai/ChatGPT, Nemotron, Flint (via OpenRouter), and Ollama (local fallback)';
        } else if (cmdLower === 'lines') {
          resetInput(); input.disabled = true;
          writeLine('<Console> [Calculating dynamic line counts...]');
          try {
            const counts = await fetchLineCounts();
            const total = counts.js + counts.html + counts.css + counts.worker;
            response = `<Console> Source code lines (Live from GitHub):\n - index.html: ${counts.html} lines\n - style.css: ${counts.css} lines\n - script.js: ${counts.js} lines\n - Cloudflare Worker: ${counts.worker} lines\n - Total: ${total} lines`;
          } catch (e) { playError(); response = '<Console> [Error]: Could not fetch live line counts.'; }
          input.disabled = false; maintainFocus();
        } else if (cmdLower === 'clear') {
          if (commandLog.length > 0) {
            let textContent = output.textContent;
            if (textContent.includes('Archived Sessions:')) {
                const parts = textContent.split('Archived Sessions:');
                const before = parts[0];
                const after = parts[1] ? parts[1].split('to reload a past console session.').slice(1).join('') : '';
                textContent = before + after;
            }
            archivedSessions.push({ id: archivedSessions.length + 1, start: sessionStartTime, end: nowFormatted, content: textContent, commands: [...commandLog] });
            try { localStorage.setItem('retro_console_history', JSON.stringify(archivedSessions)); } catch (e) {}
          }
          sessionStartTime = null; commandLog = []; historyIndex = -1;
          clearOutput('<Console> Terminal cleared. Type "history" to view archived session logs.');
          resetInput(); maintainFocus(); return;
        } else if (cmdLower === 'history') {
          if (archivedSessions.length === 0) response = '<Console> No archived sessions. Clear the console to create a session entry.';
          else {
            let historyLines = ['<Console> Archived Sessions:'];
            archivedSessions.forEach((sess) => { historyLines.push('  [' + sess.id + '] Started: ' + sess.start + ' | Cleared: ' + sess.end + ' (' + sess.commands.length + ' commands)'); });
            historyLines.push('\nType "restore [id]" to reload a past console session.');
            response = historyLines.join('\n');
          }
        } else if (cmdLower === 'restore') {
          let targetId = parseInt(arg, 10);
          let foundSession = archivedSessions.find(s => s.id === targetId);
          if (foundSession) {
            clearOutput(foundSession.content);
            writeLine('<Console> [ Session #' + foundSession.id + ' restored. Resuming input... ]');
            sessionStartTime = foundSession.start; commandLog = [...foundSession.commands]; historyIndex = -1;
            resetInput(); scrollToBottom(); maintainFocus(); return;
          } else { playError(); response = '<Console> Invalid session ID. Type "history" to view available session IDs.'; }
        } else if (cmdLower === 'picker') {
          container.classList.remove('rainbow-mode', 'rainbow-bg');
          container.dataset.cbMode = 'none';
          codeColors = { keyword: '#c678dd', string: '#98c379', number: '#d19a66', comment: '#5c6370', text: '#00ff66' };

          writeLine('<Console> Color Pickers Activated:');
          const pickerContainer = document.createElement('div');
          pickerContainer.className = 'picker-container';
          
          const textPicker = document.createElement('input');
          textPicker.type = 'color'; textPicker.className = 'inline-picker'; textPicker.value = '#00ff66'; 
          
          const bgPicker = document.createElement('input');
          bgPicker.type = 'color'; bgPicker.className = 'inline-picker'; bgPicker.value = '#000000'; 
          
          textPicker.oninput = (e) => { container.style.color = e.target.value; };
          bgPicker.oninput = (e) => { container.style.backgroundColor = e.target.value; };

          const textLabel = document.createElement('span'); textLabel.textContent = 'Text: ';
          const bgLabel = document.createElement('span'); bgLabel.style.marginLeft = '10px'; bgLabel.textContent = ' Background: ';
          pickerContainer.appendChild(textLabel);
          pickerContainer.appendChild(textPicker);
          pickerContainer.appendChild(bgLabel);
          pickerContainer.appendChild(bgPicker);
          
          output.appendChild(pickerContainer);
          scrollToBottom(); resetInput(); maintainFocus(); return;
        } else if (cmdLower === 'theme') {
          const themeArgs = arg.split(' ');
          if (themeArgs.length >= 2) {
            container.classList.remove('rainbow-mode', 'rainbow-bg');
            container.dataset.cbMode = 'none';
            codeColors = { keyword: '#c678dd', string: '#98c379', number: '#d19a66', comment: '#5c6370', text: '#00ff66' };

            container.style.color = themeArgs[0];
            container.style.backgroundColor = themeArgs[1];
            response = `<Console> Theme updated: Text ${themeArgs[0]}, Background ${themeArgs[1]}\n(Accessibility modes have been reset to default).`;
          } else response = '<Console> Usage: theme [text_color] [bg_color] (e.g., theme #ff0000 #000000)';
        } else {
          response = `<Console> Unknown command: "${cmdLower}". Type "help" for a list of commands.`;
        }

        if (response) {
          const line = writeLine(response);
          if (response.includes('[Error]') || response.includes('[Weather Error]') || response.includes('[Definition Error]')) line.style.color = '#ff6b6b';
        }
        resetInput(); scrollToBottom(); maintainFocus();
      }
    });

    maintainFocus();
  }).toString() + ")();";

  if (!document.getElementById('retro-console-root')) {
    const script = document.createElement('script');
    script.textContent = window.__TERMINAL_SCRIPT__;
    document.body.appendChild(script);
  }
})();
