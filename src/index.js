const API_URL = "https://taixiumd5.maksh3979madfw.com/api/md5luckydice/GetSoiCau";
const KV_HISTORY_KEY = "max789_md5_unlimited_logs_v1";
const KV_LAST_ID_KEY = "max789_md5_last_latest_id_v1";

// Dự phòng trong RAM nếu chạy môi trường không có binding KV_MAX789_MD5
const fallbackMemory = {
  logs: [],
  lastLatestId: null
};

function parseSessions(rawData) {
  const list = Array.isArray(rawData)
    ? rawData
    : (rawData?.data || rawData?.list || rawData?.sessions || (rawData?.phien ? [rawData] : []));

  return list.map(item => {
    const id = Number(item.phien ?? item.id ?? item.session);
    const d1 = Number(item.xuc_xac1 ?? item.xuc_xac_1 ?? item.dice1 ?? item.d1);
    const d2 = Number(item.xuc_xac2 ?? item.xuc_xac_2 ?? item.dice2 ?? item.d2);
    const d3 = Number(item.xuc_xac3 ?? item.xuc_xac_3 ?? item.dice3 ?? item.d3);
    const dice = [d1, d2, d3];
    const total = item.tong !== undefined ? Number(item.tong) : (d1 + d2 + d3);

    let outcome = total >= 11 ? "Tài" : "Xỉu";
    if (typeof item.ket_qua === "string") {
      const kq = item.ket_qua.trim().toLowerCase();
      if (kq === "tài" || kq === "tai") outcome = "Tài";
      else if (kq === "xỉu" || kq === "xiu") outcome = "Xỉu";
    }

    return {
      id,
      d1, d2, d3,
      dice,
      maxDice: Math.max(d1, d2, d3),
      total,
      outcome
    };
  }).filter(s => !Number.isNaN(s.id) && s.dice.every(d => !Number.isNaN(d)));
}

function invertOutcome(outcome) {
  return outcome === "Tài" ? "Xỉu" : "Tài";
}

function evaluateFormula(latest, sessions) {
  const id10 = latest.id - 10;
  const id9 = latest.id - 9;
  const nextId = latest.id + 1;

  const s10 = sessions.find(s => s.id === id10);
  const s9 = sessions.find(s => s.id === id9);

  if (!s10 || !s9) {
    return { valid: false, nextId };
  }

  const str10 = String(s10.id);
  const last10 = Number(str10[str10.length - 1]);
  const max10 = s10.maxDice;
  const isEven10 = (last10 + max10) % 2 === 0;

  const result9 = s9.outcome;

  const strNext = String(nextId);
  const firstNext = Number(strNext[0]);
  const lastNext = Number(strNext[strNext.length - 1]);
  const maxLatest = latest.maxDice;
  const isEvenNext = (firstNext + lastNext + maxLatest) % 2 === 0;

  if (max10 === maxLatest) {
    return { valid: true, nextId, prediction: result9 };
  }

  if (isEven10 === isEvenNext) {
    return { valid: true, nextId, prediction: result9 };
  }

  return { valid: true, nextId, prediction: invertOutcome(result9) };
}

async function readLogs(env) {
  if (env?.KV_MAX789_MD5) {
    const raw = await env.KV_MAX789_MD5.get(KV_HISTORY_KEY, { type: "json" });
    return Array.isArray(raw) ? raw : [];
  }
  return fallbackMemory.logs;
}

async function writeLogs(env, logs) {
  if (env?.KV_MAX789_MD5) {
    await env.KV_MAX789_MD5.put(KV_HISTORY_KEY, JSON.stringify(logs));
    return;
  }
  fallbackMemory.logs = logs;
}

async function readLastLatestId(env) {
  if (env?.KV_MAX789_MD5) {
    const val = await env.KV_MAX789_MD5.get(KV_LAST_ID_KEY);
    return val !== null ? Number(val) : null;
  }
  return fallbackMemory.lastLatestId;
}

async function writeLastLatestId(env, id) {
  if (env?.KV_MAX789_MD5) {
    if (id === null || id === undefined) {
      await env.KV_MAX789_MD5.delete(KV_LAST_ID_KEY);
    } else {
      await env.KV_MAX789_MD5.put(KV_LAST_ID_KEY, String(id));
    }
    return;
  }
  fallbackMemory.lastLatestId = id;
}

async function handlePoll(env) {
  try {
    const res = await fetch(API_URL, {
      cache: "no-store",
      headers: { "User-Agent": "Mozilla/5.0" }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const rawData = await res.json();
    const sessions = parseSessions(rawData);
    if (!sessions.length) throw new Error("Dữ liệu API trống");

    sessions.sort((a, b) => b.id - a.id);
    const latest = sessions[0];

    let logs = await readLogs(env);
    let lastLatestId = await readLastLatestId(env);
    let changed = false;

    logs.forEach(log => {
      if (log.status === "WAIT") {
        const actual = sessions.find(s => s.id === log.targetSessionId);
        if (actual) {
          log.actualText = `${actual.outcome.toUpperCase()} (${actual.d1}-${actual.d2}-${actual.d3}, ${actual.total}đ)`;
          log.status = log.prediction === actual.outcome ? "WIN" : "LOSE";
          changed = true;
        }
      }
    });

    const calc = evaluateFormula(latest, sessions);

    if (calc.valid && latest.id !== lastLatestId) {
      lastLatestId = latest.id;
      const exists = logs.some(item => item.targetSessionId === calc.nextId);
      if (!exists) {
        logs.unshift({
          targetSessionId: calc.nextId,
          prediction: calc.prediction,
          actualText: "Đang chờ...",
          status: "WAIT"
        });
        // Lưu toàn bộ lịch sử không giới hạn vào KV_MAX789_MD5
        changed = true;
      }
      await writeLastLatestId(env, lastLatestId);
    }

    if (changed) {
      await writeLogs(env, logs);
    }

    return {
      online: true,
      lastError: null,
      latestSession: latest,
      currentPrediction: calc,
      logs
    };
  } catch (err) {
    const logs = await readLogs(env);
    return {
      online: false,
      lastError: err?.message || "Không thể kết nối API",
      latestSession: null,
      currentPrediction: null,
      logs
    };
  }
}

const HTML_PAGE = `<!DOCTYPE html>
<html lang="vi">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>RNG ANALYZER AUTO API - MAX789 MD5</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <link href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css" rel="stylesheet">
    <style>
        @import url('https://fonts.googleapis.com/css2?family=Orbitron:wght@400;600;800&family=Roboto:wght@300;400;500;700&display=swap');
        body {
            font-family: 'Roboto', sans-serif;
            background: radial-gradient(circle at center, #1b2735 0%, #090a0f 100%);
            color: #e0e6ed;
            min-height: 100vh;
        }
        .tech-font { font-family: 'Orbitron', sans-serif; }
        .glow-box {
            box-shadow: 0 0 15px rgba(59, 130, 246, 0.2);
            border: 1px solid rgba(59, 130, 246, 0.3);
        }
        .dice-box {
            background: linear-gradient(135deg, #2a3a4e 0%, #151f2c 100%);
            box-shadow: inset 0 0 10px rgba(0,0,0,0.5);
        }
    </style>
</head>
<body class="p-4 md:p-8">
    <div class="max-w-5xl mx-auto space-y-6">
        <header class="text-center space-y-2 py-2">
            <h1 class="text-3xl md:text-5xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-cyan-400 via-blue-500 to-indigo-500 tech-font">
                RNG ANALYZER AUTO API
            </h1>
            <p class="text-xs md:text-sm text-slate-400 tracking-wider">
                MAX789 MD5 • KV_MAX789_MD5 KHÔNG GIỚI HẠN • TRYCLOUDFLARE
            </p>
        </header>

        <div id="errorAlert" class="hidden bg-red-500/20 border border-red-500/50 text-red-300 p-3 rounded-xl text-xs flex items-center justify-between">
            <span id="errorMessage"><i class="fa-solid fa-triangle-exclamation mr-2"></i> Không thể kết nối API.</span>
            <button onclick="fetchTXData()" class="underline font-bold">Thử lại</button>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-12 gap-6">
            <div class="md:col-span-5 bg-slate-900/80 backdrop-blur rounded-2xl p-6 glow-box space-y-5 flex flex-col justify-between">
                <div>
                    <div class="flex items-center justify-between border-b border-slate-800 pb-3">
                        <h2 class="text-lg font-bold text-cyan-400 flex items-center gap-2">
                            <i class="fa-solid fa-server"></i> Phiên Vừa Mở
                        </h2>
                        <span id="statusBadge" class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-yellow-500/20 text-yellow-400 border border-yellow-500/30 flex items-center gap-1">
                            <i class="fa-solid fa-spinner fa-spin"></i> ĐANG KẾT NỐI
                        </span>
                    </div>

                    <div class="mt-4 space-y-4">
                        <div class="text-center bg-slate-800/40 p-3 rounded-xl border border-slate-700/50">
                            <span class="text-xs text-slate-400 uppercase tracking-wider block">Mã Phiên Live</span>
                            <div id="liveSessionId" class="text-2xl font-bold tech-font text-cyan-300">#------</div>
                            <span id="liveTime" class="text-[11px] text-slate-500 font-mono">Tự động quét mỗi 3s</span>
                        </div>

                        <div class="bg-slate-800/60 p-4 rounded-xl border border-slate-700/50 text-center space-y-3">
                            <span class="text-xs text-slate-400 uppercase tracking-wider block">Kết Quả 3 Xúc Xắc</span>
                            <div class="flex justify-center gap-3">
                                <div id="d1" class="w-12 h-12 rounded-xl dice-box border border-cyan-500/40 flex items-center justify-center text-2xl font-bold text-cyan-300 tech-font">-</div>
                                <div id="d2" class="w-12 h-12 rounded-xl dice-box border border-cyan-500/40 flex items-center justify-center text-2xl font-bold text-cyan-300 tech-font">-</div>
                                <div id="d3" class="w-12 h-12 rounded-xl dice-box border border-cyan-500/40 flex items-center justify-center text-2xl font-bold text-cyan-300 tech-font">-</div>
                            </div>
                            <div class="flex justify-center items-center gap-3 pt-1">
                                <span class="text-sm font-semibold text-slate-300">Tổng điểm: <strong id="liveTotal" class="text-white text-base">0</strong></span>
                                <span id="liveResultBadge" class="px-3 py-0.5 rounded text-xs font-bold bg-slate-700 text-slate-400">---</span>
                            </div>
                        </div>
                    </div>
                </div>

                <button onclick="fetchTXData()" class="w-full bg-cyan-600 hover:bg-cyan-500 text-white font-bold py-2 rounded-xl text-xs transition">
                    <i class="fa-solid fa-rotate mr-1"></i> Tải lại ngay
                </button>
            </div>

            <div class="md:col-span-7 bg-slate-900/80 backdrop-blur rounded-2xl p-6 glow-box flex flex-col justify-center">
                <h2 class="text-xl font-bold text-cyan-400 flex items-center gap-2 border-b border-slate-800 pb-3">
                    <i class="fa-solid fa-chart-line"></i> Dự Đoán Phiên Tiếp Theo
                </h2>

                <div id="predictionCard" class="mt-4 p-6 rounded-xl bg-slate-800/50 border border-slate-700/50 text-center space-y-3">
                    <span class="text-xs font-semibold text-slate-400 uppercase tracking-widest">Dự Đoán Phiên Kế Tiếp</span>
                    <div id="nextSessionText" class="text-sm font-mono text-cyan-300">#------</div>

                    <div id="predictionResult" class="text-5xl font-extrabold tech-font text-slate-500 py-4">
                        CHỜ DỮ LIỆU...
                    </div>
                </div>
            </div>
        </div>

        <div class="bg-slate-900/80 backdrop-blur rounded-2xl p-6 glow-box space-y-4">
            <div class="flex justify-between items-center border-b border-slate-800 pb-3 gap-2">
                <h2 class="text-xl font-bold text-cyan-400 flex items-center gap-2">
                    <i class="fa-solid fa-clock-rotate-left"></i> Lịch Sử Dự Đoán & Kết Quả (<span id="totalLogsCount">0</span>)
                </h2>
                <button onclick="clearLogs()" class="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-200 font-bold text-xs whitespace-nowrap transition">
                    <i class="fa-solid fa-trash mr-1"></i> Xóa lịch sử
                </button>
            </div>

            <div class="overflow-x-auto">
                <table class="w-full text-left text-sm text-slate-300">
                    <thead class="bg-slate-800/60 text-slate-400 uppercase text-xs tech-font">
                        <tr>
                            <th class="p-3">Phiên Dự Đoán</th>
                            <th class="p-3">Dự Đoán</th>
                            <th class="p-3">Kết Quả Thực Tế</th>
                            <th class="p-3">Đúng / Sai</th>
                        </tr>
                    </thead>
                    <tbody id="historyBody" class="divide-y divide-slate-800/60">
                        <tr>
                            <td colspan="4" class="text-center p-4 text-slate-500">Đang tự động kết nối...</td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </div>
    </div>

    <script>
        let predictionLogs = [];

        async function fetchTXData() {
            const errorAlert = document.getElementById('errorAlert');
            const badge = document.getElementById('statusBadge');

            try {
                const res = await fetch('/api/poll', { cache: 'no-store' });
                const data = await res.json();

                if (!data.online || !data.latestSession) {
                    throw new Error(data.lastError || 'Không lấy được dữ liệu từ API');
                }

                errorAlert.classList.add('hidden');
                badge.className = "px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center gap-1";
                badge.innerHTML = '<i class="fa-solid fa-wifi"></i> ONLINE';

                const s = data.latestSession;
                document.getElementById('liveSessionId').innerText = \`#\${s.id}\`;
                document.getElementById('liveTime').innerText = 'Cập nhật tự động mỗi 3s';
                document.getElementById('d1').innerText = s.d1;
                document.getElementById('d2').innerText = s.d2;
                document.getElementById('d3').innerText = s.d3;
                document.getElementById('liveTotal').innerText = s.total;

                const resBadge = document.getElementById('liveResultBadge');
                resBadge.innerText = s.outcome.toUpperCase();
                resBadge.className = s.outcome === 'Tài'
                    ? "px-3 py-0.5 rounded text-xs font-bold bg-red-500/20 text-red-400 border border-red-500/30"
                    : "px-3 py-0.5 rounded text-xs font-bold bg-blue-500/20 text-blue-400 border border-blue-500/30";

                const calc = data.currentPrediction;
                const predEl = document.getElementById('predictionResult');
                if (calc) {
                    document.getElementById('nextSessionText').innerText = \`#\${calc.nextId}\`;
                    if (calc.valid) {
                        predEl.innerText = calc.prediction.toUpperCase();
                        predEl.className = \`text-5xl font-extrabold tech-font py-4 \${calc.prediction === 'Tài'
                            ? 'text-red-500 drop-shadow-[0_0_10px_rgba(239,68,68,0.5)]'
                            : 'text-blue-500 drop-shadow-[0_0_10px_rgba(59,130,246,0.5)]'}\`;
                    } else {
                        predEl.innerText = 'CHỜ...';
                        predEl.className = 'text-4xl font-extrabold tech-font text-slate-500 py-4';
                    }
                }

                predictionLogs = Array.isArray(data.logs) ? data.logs : [];
                renderUI();
            } catch (err) {
                badge.className = "px-2.5 py-1 rounded-full text-[10px] font-bold bg-red-500/20 text-red-400 border border-red-500/30 flex items-center gap-1";
                badge.innerHTML = '<i class="fa-solid fa-plug-circle-xmark"></i> MẤT KẾT NỐI';
                document.getElementById('errorMessage').innerText = \`Lỗi: \${err.message}\`;
                errorAlert.classList.remove('hidden');
                renderUI();
            }
        }

        function renderUI() {
            const tbody = document.getElementById('historyBody');
            document.getElementById('totalLogsCount').innerText = predictionLogs.length;

            if (!predictionLogs.length) {
                tbody.innerHTML = '<tr><td colspan="4" class="text-center p-4 text-slate-500">Chưa có lịch sử dự đoán.</td></tr>';
                return;
            }

            tbody.innerHTML = '';
            predictionLogs.forEach(item => {
                const predBadge = item.prediction === 'Tài'
                    ? '<span class="px-2 py-1 rounded bg-red-500/20 text-red-400 font-bold text-xs border border-red-500/30">TÀI</span>'
                    : '<span class="px-2 py-1 rounded bg-blue-500/20 text-blue-400 font-bold text-xs border border-blue-500/30">XỈU</span>';

                let statusBadge = '<span class="px-2 py-1 rounded bg-yellow-500/20 text-yellow-300 font-bold text-xs border border-yellow-500/30">ĐANG CHỜ</span>';
                if (item.status === 'WIN') {
                    statusBadge = '<span class="px-2 py-1 rounded bg-emerald-500/20 text-emerald-300 font-bold text-xs border border-emerald-500/30">ĐÚNG (WIN)</span>';
                } else if (item.status === 'LOSE') {
                    statusBadge = '<span class="px-2 py-1 rounded bg-rose-500/20 text-rose-300 font-bold text-xs border border-rose-500/30">SAI (LOSE)</span>';
                }

                const tr = document.createElement('tr');
                tr.className = 'hover:bg-slate-800/30 transition border-b border-slate-800/40';
                tr.innerHTML = \`
                    <td class="p-3 font-mono font-bold text-cyan-300">#\${item.targetSessionId}</td>
                    <td class="p-3">\${predBadge}</td>
                    <td class="p-3 text-xs font-mono">\${item.actualText}</td>
                    <td class="p-3">\${statusBadge}</td>
                \`;
                tbody.appendChild(tr);
            });
        }

        async function clearLogs() {
            if (!confirm('Xóa toàn bộ lịch sử dự đoán?')) return;
            await fetch('/api/clear', { method: 'POST' });
            predictionLogs = [];
            renderUI();
        }

        renderUI();
        fetchTXData();
        setInterval(fetchTXData, 3000);
    </script>
</body>
</html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/poll") {
      const payload = await handlePoll(env);
      return new Response(JSON.stringify(payload), {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store"
        }
      });
    }

    if (url.pathname === "/api/clear" && request.method === "POST") {
      await writeLogs(env, []);
      await writeLastLatestId(env, null);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json; charset=utf-8" }
      });
    }

    return new Response(HTML_PAGE, {
      headers: { "Content-Type": "text/html; charset=utf-8" }
    });
  }
};
