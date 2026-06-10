#!/usr/bin/env node
// Zoom Transcript Puller — забирает облачные транскрипты Zoom в локальную папку.
// Чистый Node (>=18), без зависимостей. Запуск: node zoom-pull.js
//
// Что делает:
//   1. Получает Server-to-Server OAuth токен по Account ID / Client ID / Client Secret из .env
//   2. Перебирает всех пользователей аккаунта
//   3. Для каждого берёт облачные записи за последние LOOKBACK_DAYS дней
//   4. Находит готовые транскрипты (.VTT), скачивает, чистит до читаемого текста
//   5. Складывает .txt в ./transcripts, не качая повторно (учёт в .state.json)

const fs = require('fs');
const path = require('path');

// ── Загрузка .env (мини-парсер, без dotenv) ─────────────────────────────
function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) {
    console.error('❌ Нет файла .env. Скопируй .env.example → .env и впиши свои значения.');
    process.exit(1);
  }
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([\w.]+)\s*=\s*(.*)\s*$/);
    if (m && !line.trim().startsWith('#')) {
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      process.env[m[1]] = v;
    }
  }
}
loadEnv();

const ACCOUNT_ID = process.env.ZOOM_ACCOUNT_ID;
const CLIENT_ID = process.env.ZOOM_CLIENT_ID;
const CLIENT_SECRET = process.env.ZOOM_CLIENT_SECRET;
const LOOKBACK_DAYS = parseInt(process.env.LOOKBACK_DAYS || '30', 10);

if (!ACCOUNT_ID || !CLIENT_ID || !CLIENT_SECRET) {
  console.error('❌ В .env не заполнены ZOOM_ACCOUNT_ID / ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET.');
  process.exit(1);
}

const OUT_DIR = path.join(__dirname, 'transcripts');
const STATE_PATH = path.join(__dirname, '.state.json');

// ── Состояние (что уже скачано) ─────────────────────────────────────────
function loadState() {
  try {
    return new Set(JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')).downloaded || []);
  } catch {
    return new Set();
  }
}
function saveState(set) {
  fs.writeFileSync(STATE_PATH, JSON.stringify({ downloaded: [...set] }, null, 2));
}

// ── OAuth: Server-to-Server token ───────────────────────────────────────
async function getToken() {
  const basic = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
  const url = `https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(ACCOUNT_ID)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}` },
  });
  if (!res.ok) {
    throw new Error(`OAuth ${res.status}: ${await res.text()}`);
  }
  return (await res.json()).access_token;
}

// ── Запрос к Zoom API с пагинацией ──────────────────────────────────────
async function zoomGet(token, urlPath, params = {}) {
  const url = new URL(`https://api.zoom.us/v2${urlPath}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    throw new Error(`GET ${urlPath} → ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

async function listAllUsers(token) {
  const users = [];
  let next = '';
  do {
    const p = { page_size: '300', status: 'active' };
    if (next) p.next_page_token = next;
    const data = await zoomGet(token, '/users', p);
    users.push(...(data.users || []));
    next = data.next_page_token || '';
  } while (next);
  return users;
}

function fmtDate(d) {
  return d.toISOString().slice(0, 10);
}

async function listRecordings(token, userId) {
  // Zoom отдаёт максимум месяц за запрос — бьём диапазон по 30 дней.
  const meetings = [];
  const now = new Date();
  let windowEnd = new Date(now);
  let remaining = LOOKBACK_DAYS;
  while (remaining > 0) {
    const span = Math.min(remaining, 30);
    const windowStart = new Date(windowEnd);
    windowStart.setDate(windowStart.getDate() - span);
    let next = '';
    do {
      const p = { from: fmtDate(windowStart), to: fmtDate(windowEnd), page_size: '300' };
      if (next) p.next_page_token = next;
      const data = await zoomGet(token, `/users/${userId}/recordings`, p);
      meetings.push(...(data.meetings || []));
      next = data.next_page_token || '';
    } while (next);
    windowEnd = windowStart;
    remaining -= span;
  }
  return meetings;
}

// ── VTT → читаемый текст ────────────────────────────────────────────────
function vttToText(vtt) {
  const lines = vtt.split(/\r?\n/);
  const out = [];
  let lastSpeaker = null;
  for (let raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line === 'WEBVTT') continue;
    if (/^\d+$/.test(line)) continue;                 // номер реплики
    if (line.includes('-->')) continue;               // таймкод
    // Реплика вида "Имя: текст"
    const m = line.match(/^([^:]{1,40}):\s*(.*)$/);
    if (m) {
      const speaker = m[1].trim();
      const text = m[2].trim();
      if (speaker === lastSpeaker) {
        out[out.length - 1] += ' ' + text;             // склейка реплик одного спикера
      } else {
        out.push(`${speaker}: ${text}`);
        lastSpeaker = speaker;
      }
    } else {
      out.push(line);
      lastSpeaker = null;
    }
  }
  return out.join('\n');
}

function sanitize(name) {
  return name.replace(/[<>:"/\\|?* -]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

async function downloadTranscript(token, file) {
  const res = await fetch(file.download_url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`download ${res.status}`);
  return res.text();
}

// ── Главный поток ───────────────────────────────────────────────────────
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const state = loadState();
  console.log(`🔑 Получаю токен Zoom...`);
  const token = await getToken();

  console.log(`👥 Загружаю список пользователей...`);
  const users = await listAllUsers(token);
  console.log(`   найдено: ${users.length}`);

  let newCount = 0;
  let skipped = 0;

  for (const user of users) {
    const who = user.email || user.id;
    let meetings;
    try {
      meetings = await listRecordings(token, user.id);
    } catch (e) {
      console.warn(`   ⚠️  ${who}: не удалось получить записи (${e.message})`);
      continue;
    }
    for (const meeting of meetings) {
      const files = meeting.recording_files || [];
      const transcript = files.find(
        (f) => f.file_type === 'TRANSCRIPT' || f.recording_type === 'audio_transcript'
      );
      if (!transcript) continue;
      if (transcript.status && transcript.status !== 'completed') continue;

      const id = transcript.id || `${meeting.uuid}-${transcript.recording_start}`;
      if (state.has(id)) {
        skipped++;
        continue;
      }

      const startIso = meeting.start_time || transcript.recording_start || '';
      const dateStr = startIso.slice(0, 10);
      const timeStr = startIso.slice(11, 16).replace(':', '');  // HHMM, чтобы встречи одного дня не перезаписывались
      const topic = sanitize(meeting.topic || 'meeting');
      const fileName = `${dateStr} ${timeStr} — ${topic}.txt`;
      const filePath = path.join(OUT_DIR, fileName);

      try {
        const vtt = await downloadTranscript(token, transcript);
        const text = vttToText(vtt);
        const header = `# ${meeting.topic || 'Meeting'}\n` +
          `Дата: ${meeting.start_time || dateStr}\n` +
          `Хост: ${who}\n` +
          `Длительность: ${meeting.duration ?? '?'} мин\n` +
          `\n${'─'.repeat(40)}\n\n`;
        fs.writeFileSync(filePath, header + text, 'utf8');
        state.add(id);
        newCount++;
        console.log(`   ✅ ${fileName}`);
      } catch (e) {
        console.warn(`   ⚠️  не скачал «${topic}» (${dateStr}): ${e.message}`);
      }
    }
  }

  saveState(state);
  console.log(`\n📦 Готово. Новых транскриптов: ${newCount}, пропущено (уже было): ${skipped}.`);
  console.log(`   Папка: ${OUT_DIR}`);
}

main().catch((e) => {
  console.error(`\n💥 Ошибка: ${e.message}`);
  process.exit(1);
});
