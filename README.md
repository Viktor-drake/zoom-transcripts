# 🎙️ Zoom Transcripts — выгрузка и разбор созвонов

Автоматически забирает текстовые расшифровки твоих созвонов из облака Zoom и
превращает их в нормальный конспект: TL;DR, ключевые тезисы, договорённости,
action items. Больше не нужно вручную лазить в Zoom за транскриптами и
переслушивать звонки.

Работает в двух режимах:

- **Скрипт** `zoom-pull.js` — чистый Node, без зависимостей. Качает транскрипты в
  папку. Нужен только Node + платный Zoom. Claude не обязателен.
- **Скилл для Claude Code** — поверх скрипта. Говоришь «разбери созвон с Ивановым»
  — Claude сам качает свежие транскрипты, находит нужный и делает разбор.

---

## Что нужно

- **Node.js 18+** (`node --version`)
- **Платный Zoom** (Pro и выше) — на бесплатном тарифе нет облачной записи и
  авто-транскрипта
- Включённые в настройках Zoom **Cloud recording** + **Audio transcript**
- *(для режима скилла)* установленный **Claude Code**

---

## Установка

### Вариант А — как скилл для Claude Code (рекомендую)

```bash
git clone https://github.com/<твой-логин>/zoom-transcripts.git \
  ~/.claude/skills/zoom-transcripts
```

> Windows: путь к скиллам — `%USERPROFILE%\.claude\skills\zoom-transcripts`

После настройки ключей (ниже) скилл подхватится сам — просто скажи Claude:
«разбери последний созвон в зуме» / «о чём договорились на встрече с …».

### Вариант Б — просто скрипт

```bash
git clone https://github.com/<твой-логин>/zoom-transcripts.git
cd zoom-transcripts
```

Запуск — `node zoom-pull.js`. Транскрипты падают в `./transcripts`.

---

## Настройка Zoom (разово, ~5 минут)

Скрипту нужен доступ к Zoom API через **Server-to-Server OAuth** приложение.

### 1. Создать приложение

1. Зайди на **https://marketplace.zoom.us** под аккаунтом-владельцем
2. **Develop → Build App → Server-to-Server OAuth → Create**, дай имя
3. Вкладка **App Credentials** — скопируй **Account ID**, **Client ID**,
   **Client Secret**
4. Вкладка **Information** — заполни обязательные поля (имя/почта компании),
   иначе не активируется
5. Вкладка **Scopes → Add Scopes** — добавь права на чтение записей и
   пользователей:
   - `cloud_recording:read:list_user_recordings:admin`
   - `cloud_recording:read:recording:admin`
   - `user:read:list_users:admin`
   > Старый интерфейс Zoom: `recording:read:admin` и `user:read:admin`.
   > Принцип — бери права со словами **read** + **admin** по recording и user.
6. Вкладка **Activation → Activate**

### 2. Прописать ключи

```bash
cp .env.example .env      # Windows: copy .env.example .env
```

Открой `.env`, вставь три значения из шага 1.

### 3. Включить транскрипцию

В **https://zoom.us/profile/setting → Recording**:
- включи **Cloud recording**
- включи **Create audio transcript**

И записывай встречи кнопкой **Record to the Cloud** (не локально).

---

## Использование

```bash
node zoom-pull.js
```

Транскрипты появятся в `transcripts/` как `2026-06-05 1003 — Тема.txt` с шапкой
(дата, хост, длительность) и репликами по спикерам. Повторно ничего не качается
(учёт в `.state.json`).

**Тайминг:** Zoom готовит транскрипт 5–30 мин после звонка. Запустил сразу — ещё
может не быть, запусти позже.

### Автозапуск (опционально)

- **Windows** (Планировщик): `schtasks /create /tn "ZoomTranscripts" /tr "node \"%CD%\zoom-pull.js\"" /sc hourly`
- **macOS/Linux** (cron): `0 * * * * cd /path/to/zoom-transcripts && node zoom-pull.js`

---

## ⚠️ Безопасность

- Файл `.env` с твоими ключами **уже в `.gitignore`** — он не попадёт в git.
  Никогда не коммить и не выкладывай его.
- Транскрипты (`transcripts/`) тоже игнорируются — это твои личные разговоры.
- Ключи Zoom = доступ к твоим записям. Утекли — отзови их в Zoom Marketplace
  (Deactivate / Regenerate Secret) и выпусти заново.

---

## Настройки (`.env`)

| Переменная | Назначение |
|---|---|
| `ZOOM_ACCOUNT_ID` / `ZOOM_CLIENT_ID` / `ZOOM_CLIENT_SECRET` | Ключи приложения |
| `LOOKBACK_DAYS` | За сколько дней искать новое (по умолчанию 30) |

---

## Как это устроено

```
Созвон (запись в облако)
   ↓  Zoom сам делает .VTT ~5–30 мин
zoom-pull.js  →  OAuth → /users → /recordings → скачивает .VTT → чистит → .txt
   ↓
(скилл) Claude читает .txt → разбор: TL;DR / тезисы / договорённости / action items
```

## Лицензия

MIT — делай что хочешь, упоминание авторства приветствуется.
