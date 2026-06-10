const { Telegraf } = require('telegraf');
const {
  AutonomyLevel,
  createSession,
  DroidInteractionMode,
  DroidMessageType,
  resumeSession,
  run,
} = require('@factory/droid-sdk');
const fs = require('fs');
const path = require('path');
const os = require('os');

// 配置
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ALLOWED_USERS = process.env.ALLOWED_USERS
  ? process.env.ALLOWED_USERS.split(',').map(id => parseInt(id.trim()))
  : null;
const DEFAULT_REMINDER_USER = process.env.DEFAULT_REMINDER_USER
  ? parseInt(process.env.DEFAULT_REMINDER_USER)
  : null;
const DROID_MODEL = process.env.DROID_MODEL || 'custom:minimax-m3';
const DROID_PATH = process.env.DROID_PATH || '/root/.local/bin/droid';
const DROID_CWD = process.env.DROID_CWD || '/root/Peter工作空间';
let DROID_TIMEOUT = parseInt(process.env.DROID_TIMEOUT) || 300000;
const SILICONFLOW_API_KEY = process.env.SILICONFLOW_API_KEY || '';
const SILICONFLOW_ASR_MODEL = process.env.SILICONFLOW_ASR_MODEL || 'FunAudioLLM/SenseVoiceSmall';
const SILICONFLOW_ASR_URL = process.env.SILICONFLOW_ASR_URL || 'https://api.siliconflow.cn/v1/audio/transcriptions';
const ASR_TIMEOUT = parseInt(process.env.ASR_TIMEOUT) || 120000;
const GROUP_COMM_MODE = process.env.GROUP_COMM_MODE || 'MENTION_ONLY';

const GROUP_CONFIGS = {
  '<GROUP_CHAT_ID_SHORT>': { cwd: '<GROUP_CWD>', label: '家庭' },
  '<GROUP_CHAT_ID>': { cwd: '<GROUP_CWD>', label: '家庭' },
};
const PRIVATE_CWD = process.env.DROID_CWD || '/home/qinc';
const BOT_INSTANCE_NAME = process.env.BOT_INSTANCE_NAME || 'default';

const SESSION_FILE = process.env.SESSION_FILE || path.join(__dirname, 'sessions.json');
const REMINDER_FILE = process.env.REMINDER_FILE || path.join(__dirname, 'reminders.json');

const CUSTOM_MODELS = {
  'minimax': 'custom:minimax-m3',
  'minimax-m3': 'custom:minimax-m3',
  'minimax-m27': 'custom:minimax-m2.7',
  'glm4': 'custom:glm-4.7',
  'glm5': 'custom:glm-5.1',
  'xfyun': 'custom:astron-code-latest',
};
const BUILTIN_MODELS = {
  'claude-opus': 'claude-opus-4-6',
  'claude-opus-fast': 'claude-opus-4-6-fast',
  'claude-sonnet': 'claude-sonnet-4-6',
  'claude-haiku': 'claude-haiku-4-5-20251001',
  'gpt54': 'gpt-5.4',
  'gpt54-fast': 'gpt-5.4-fast',
  'gpt54-mini': 'gpt-5.4-mini',
  'gpt53-codex': 'gpt-5.3-codex',
  'gpt53-codex-fast': 'gpt-5.3-codex-fast',
  'gpt52': 'gpt-5.2',
  'gpt52-codex': 'gpt-5.2-codex',
  'gemini-pro': 'gemini-3.1-pro-preview',
  'gemini-flash': 'gemini-3-flash-preview',
  'glm5-builtin': 'glm-5.1',
  'kimi': 'kimi-k2.5',
  'minimax-builtin': 'custom:minimax-m3',
  'minimax-m27-builtin': 'minimax-m2.7',
};
const ALL_MODELS = { ...CUSTOM_MODELS, ...BUILTIN_MODELS };

const MODEL_REASONING = {
  'claude-opus-4-6': ['off','low','medium','high','max'],
  'claude-opus-4-6-fast': ['off','low','medium','high','max'],
  'claude-sonnet-4-6': ['off','low','medium','high','max'],
  'claude-haiku-4-5-20251001': ['off','low','medium','high'],
  'gpt-5.4': ['low','medium','high','xhigh'],
  'gpt-5.4-fast': ['low','medium','high','xhigh'],
  'gpt-5.4-mini': ['low','medium','high','xhigh'],
  'gpt-5.3-codex': ['low','medium','high','xhigh'],
  'gpt-5.3-codex-fast': ['low','medium','high','xhigh'],
  'gpt-5.2': ['off','low','medium','high','xhigh'],
  'gpt-5.2-codex': ['low','medium','high','xhigh'],
  'gemini-3.1-pro-preview': ['low','medium','high'],
  'gemini-3-flash-preview': ['minimal','low','medium','high'],
  'glm-5.1': [], 'kimi-k2.5': [], 'custom:minimax-m3': ['high'], 'minimax-m2.7': ['high'],
  'custom:minimax-m2.7': ['high'], 'custom:glm-5.1': [], 'custom:glm-4.7': [], 'custom:astron-code-latest': [],
};

// Instead of passing this environment manually via spawn, the SDK handles execution.
// We just make sure process.env is configured for the SDK.
process.env.PATH = `/home/qinc/.local/bin:/usr/local/go/bin:/home/qinc/.nvm/versions/node/v22.22.0/bin:${process.env.PATH}`;
process.env.HOME = process.env.HOME || '/home/qinc';

const bot = new Telegraf(TELEGRAM_BOT_TOKEN, { handlerTimeout: Infinity });
const userSessions = new Map();
// This map holds the active SDK `Session` instances
const activeSdkSessions = new Map();
let BOT_USERNAME = (process.env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '').toLowerCase();
let BOT_ID = process.env.TELEGRAM_BOT_ID ? Number(process.env.TELEGRAM_BOT_ID) : null;
const processedMessages = new Map();
const MESSAGE_DEDUP_MS = 60 * 1000;

// ==================== 上下文感知 ====================

function getSessionKey(userId, chatId) {
  return `${userId}_${chatId}`;
}

function isGroupChat(chatId) {
  const cid = String(chatId);
  return GROUP_CONFIGS[cid] !== undefined;
}

function getCwdForChat(chatId) {
  const cfg = GROUP_CONFIGS[String(chatId)];
  return cfg ? cfg.cwd : PRIVATE_CWD;
}

function getLabelForChat(chatId) {
  const cfg = GROUP_CONFIGS[String(chatId)];
  return cfg ? cfg.label : '工作';
}

function isTelegramGroup(ctx) {
  return ['group', 'supergroup'].includes(ctx.chat?.type);
}

function refreshBotIdentity(ctx) {
  const info = ctx?.botInfo || bot.botInfo;
  if (info?.username) BOT_USERNAME = info.username.toLowerCase();
  if (info?.id) BOT_ID = info.id;
}

function messageText(ctx) {
  return ctx.message?.text || ctx.message?.caption || '';
}

function extractMentions(text) {
  const mentions = [];
  const pattern = /@([a-zA-Z0-9_]{5,32})/g;
  let match;
  while ((match = pattern.exec(text || '')) !== null) {
    mentions.push(match[1].toLowerCase());
  }
  return mentions;
}

function isReplyToThisBot(ctx) {
  const from = ctx.message?.reply_to_message?.from;
  return Boolean(BOT_ID && from?.id === BOT_ID);
}

function isDirectedAtThisBot(ctx) {
  refreshBotIdentity(ctx);
  if (!isTelegramGroup(ctx)) return true;
  if (ctx.from?.is_bot) return false;
  if (isReplyToThisBot(ctx)) return true;
  if (!BOT_USERNAME) return false;

  const mentions = extractMentions(messageText(ctx));
  if (!mentions.length) return false;
  return mentions[0] === BOT_USERNAME;
}

function stripBotAddressing(text) {
  if (!text || !BOT_USERNAME) return text || '';
  const escaped = BOT_USERNAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text
    .replace(new RegExp(`@${escaped}\\b`, 'ig'), '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function stripCommandAddressing(text, commandNames) {
  const names = commandNames.join('|');
  const pattern = new RegExp(`^\\/(${names})(?:@${BOT_USERNAME || '[A-Za-z0-9_]+'})?\\s*`, 'i');
  return stripBotAddressing(String(text || '').replace(pattern, ''));
}

function shouldSkipDuplicate(ctx) {
  const messageId = ctx.message?.message_id;
  const chatId = ctx.chat?.id;
  if (!messageId || !chatId) return false;

  const now = Date.now();
  for (const [key, seenAt] of processedMessages.entries()) {
    if (now - seenAt > MESSAGE_DEDUP_MS) processedMessages.delete(key);
  }

  const key = `${chatId}:${messageId}`;
  if (processedMessages.has(key)) return true;
  processedMessages.set(key, now);
  return false;
}

function buildContextNote(chatId) {
  const base = `[系统: 当前会话 chatId=${chatId} (${getLabelForChat(chatId)})；调用 remind-cli 时请加 --json；提醒类型默认规则：除非用户明确说了"每天/每周/每月"等周期词，否则一律用 --type once（一次性），不要猜测]`;
  if (!String(chatId).startsWith('-')) return base;
  return `${base}\n[群聊协作规则: 当前在多 Bot 群聊中。只回应明确给 Droid 的任务；不要主动评价或接续其他 bot 的输出；如果任务明显属于其他 bot，请用一句话说明应找对应 bot。]`;
}

bot.use(async (ctx, next) => {
  refreshBotIdentity(ctx);
  if (!ctx.message) return next();
  if (shouldSkipDuplicate(ctx)) return;
  if (isTelegramGroup(ctx)) {
    const s = getUserSession(ctx.from.id, cid(ctx));
    if (s.groupCommMode === 'MENTION_ONLY' && !isDirectedAtThisBot(ctx)) return;
  }
  return next();
});

// ==================== 持久化 ====================

function ensureParentDir(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function loadSessions() {
  try {
    if (fs.existsSync(SESSION_FILE)) {
      const data = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
      for (const [key, sess] of Object.entries(data)) {
        userSessions.set(key, {
          ...sess,
          processing: false,
          processingSince: null,
          useSpec: sess.useSpec || false,
          useMission: sess.useMission || false,
          reasoning: sess.reasoning || null,
          groupCommMode: sess.groupCommMode || GROUP_COMM_MODE,
        });
      }
      console.log(`[SESSION] Loaded ${userSessions.size} session(s)`);
    }
  } catch (e) { console.error('[SESSION] Load failed:', e.message); }
}

function saveSessions() {
  try {
    ensureParentDir(SESSION_FILE);
    const data = {};
    for (const [key, sess] of userSessions) {
      data[key] = {
        sessionId: sess.sessionId, model: sess.model, autoLevel: sess.autoLevel,
        useSpec: sess.useSpec, useMission: sess.useMission, reasoning: sess.reasoning,
        groupCommMode: sess.groupCommMode,
      };
    }
    fs.writeFileSync(SESSION_FILE, JSON.stringify(data, null, 2));
  } catch (e) { console.error('[SESSION] Save failed:', e.message); }
}

function getUserSession(userId, chatId) {
  const key = getSessionKey(userId, chatId);
  if (!userSessions.has(key)) {
    userSessions.set(key, {
      sessionId: null, model: DROID_MODEL, autoLevel: 'high',
      processing: false, processingSince: null, useSpec: false, useMission: false, reasoning: null,
      groupCommMode: GROUP_COMM_MODE,
    });
  }
  return userSessions.get(key);
}

// Simplified Stuck checker - now just handles AbortController timeouts
function checkProcessingStuck(s, sdkSessionIdKey) {
  if (!s.processing) return false;
  const stuckLimit = DROID_TIMEOUT + 10000;
  if (s.processingSince && Date.now() - s.processingSince > stuckLimit) {
    console.log(`[STUCK] Processing for ${Math.round((Date.now()-s.processingSince)/1000)}s, auto-resetting`);
    s.processing = false; s.processingSince = null;
    return true;
  }
  return false;
}

loadSessions();

// ==================== 提醒功能 ====================

let reminders = [];

function loadReminders() {
  try {
    if (fs.existsSync(REMINDER_FILE)) {
      reminders = JSON.parse(fs.readFileSync(REMINDER_FILE, 'utf8'));
      console.log(`[REMINDER] Loaded ${reminders.length} reminder(s)`);
    }
  } catch (e) { console.error('[REMINDER] Load failed:', e.message); reminders = []; }
}
function saveReminders() {
  try {
    ensureParentDir(REMINDER_FILE);
    const tmp = REMINDER_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(reminders, null, 2));
    fs.renameSync(tmp, REMINDER_FILE);
  } catch (e) { console.error('[REMINDER] Save failed:', e.message); }
}
function addReminder(chatId, time, text, type='once', exec=false, day=null) {
  const r = {
    id: Date.now().toString(36)+Math.random().toString(36).slice(2,6),
    chatId, time, text, type, exec, day, createdAt: Date.now(),
    lastFiredAt: null,
  };
  reminders.push(r); saveReminders(); return r;
}
function deleteReminder(id) {
  const i = reminders.findIndex(r => r.id === id);
  if (i !== -1) { reminders.splice(i, 1); saveReminders(); return true; }
  return false;
}
function getChatReminders(chatId) { return reminders.filter(r => r.chatId === chatId); }

function localDateTimeStr(d) {
  const y=d.getFullYear(), m=String(d.getMonth()+1).padStart(2,'0'),
        dd=String(d.getDate()).padStart(2,'0'), h=String(d.getHours()).padStart(2,'0'),
        mn=String(d.getMinutes()).padStart(2,'0');
  return `${y}-${m}-${dd} ${h}:${mn}`;
}
function localDateStr(d) { return localDateTimeStr(d).slice(0,10); }

function parseReminderTargetTime(r, now) {
  if (r.type==='daily' || r.type==='weekly' || r.type==='monthly') {
    const [h,mn] = r.time.split(':').map(Number);
    const t = new Date(now);
    t.setHours(h, mn, 0, 0);
    return t;
  }
  if (r.type==='once') {
    const [datePart, timePart] = r.time.split(' ');
    if (!datePart || !timePart) return null;
    const [y,mo,d] = datePart.split('-').map(Number);
    const [h,mn] = timePart.split(':').map(Number);
    return new Date(y, mo-1, d, h, mn, 0);
  }
  return null;
}

function alreadyFiredThisCycle(r, now) {
  if (!r.lastFiredAt) return false;
  const last = new Date(r.lastFiredAt);
  if (r.type==='daily') return localDateStr(last) === localDateStr(now);
  if (r.type==='weekly') {
    const getWeekStart = d => {
      const t = new Date(d);
      t.setHours(0,0,0,0);
      const day = t.getDay();
      const diff = (day === 0 ? -6 : 1 - day);
      t.setDate(t.getDate() + diff);
      return t;
    };
    const lastWeek = getWeekStart(last);
    const nowWeek = getWeekStart(now);
    return lastWeek.getTime() === nowWeek.getTime() && last.getDay() === now.getDay();
  }
  if (r.type==='monthly') return localDateStr(last) === localDateStr(now);
  if (r.type==='once') return true;
  return false;
}

function isRetryableError(errMsg) {
  const s = (errMsg||'').toLowerCase();
  return s.includes('rate_limit') || s.includes('overloaded') || s.includes('network') ||
         s.includes('timeout') || s.includes('429') || s.includes('timed out') ||
         s.includes('econnreset') || s.includes('econnrefused') || s.includes('socket hang up');
}

const WINDOW_MS = 3*60*1000;
const EXPIRE_MS = 5*60*1000;

function checkDueReminders() {
  const now = new Date();
  const due = [];
  for (const r of reminders) {
    if (alreadyFiredThisCycle(r, now)) continue;
    if (r.type==='weekly' && now.getDay() !== r.day) continue;
    if (r.type==='monthly' && now.getDate() !== r.day) continue;
    const target = parseReminderTargetTime(r, now);
    if (!target) continue;
    const diff = now.getTime() - target.getTime();
    if (r.type==='once') {
      if (diff >= 0 && diff < EXPIRE_MS) due.push(r);
    } else {
      if (diff >= 0 && diff < WINDOW_MS) due.push(r);
    }
  }
  return due;
}

const retryQueue = [];
let retryProcessing = false;

function scheduleRetry(chatId, text, errMsg, attempt, maxAttempts) {
  const delays = [30000, 60000, 120000];
  if (attempt >= maxAttempts) {
    bot.telegram.sendMessage(chatId, `❌ 任务重试${maxAttempts}次仍失败: ${text}\n${errMsg.slice(0,200)}`).catch(()=>{});
    return;
  }
  retryQueue.push({ chatId, text, attempt: attempt+1, fireAt: Date.now() + delays[attempt] });
  console.log(`[RETRY] Scheduled retry #${attempt+1} for: ${text.slice(0,50)}`);
  if (!retryProcessing) processRetryQueue();
}

async function processRetryQueue() {
  if (retryQueue.length === 0) { retryProcessing = false; return; }
  retryProcessing = true;
  const item = retryQueue[0];
  const wait = item.fireAt - Date.now();
  if (wait > 0) {
    setTimeout(() => processRetryQueue(), wait);
    return;
  }
  retryQueue.shift();
  const cwd = getCwdForChat(item.chatId);
  try {
    const result = await run(item.text, {
      cwd,
      execPath: DROID_PATH,
      modelId: DROID_MODEL,
    });
    const text = result.text.length > 4000 ? result.text.slice(0,4000)+'...' : result.text;
    bot.telegram.sendMessage(item.chatId, `✅ 重试成功 (#${item.attempt}): ${item.text}\n\n${text}`).catch(()=>{});
  } catch (err) {
    const msg = err.message || '';
    if (isRetryableError(msg)) {
      scheduleRetry(item.chatId, item.text, msg, item.attempt, 3);
    } else {
      bot.telegram.sendMessage(item.chatId, `❌ 任务失败 (不可重试): ${item.text}\n${msg.slice(0,200)}`).catch(()=>{});
    }
  } finally {
    processRetryQueue();
  }
}

loadReminders();

let reminderProcessing = false;

setInterval(async () => {
  if (reminderProcessing) return;
  reminderProcessing = true;
  try {
    try { reminders = JSON.parse(fs.readFileSync(REMINDER_FILE, 'utf8')); } catch(e) {}
    const now = new Date();
    const expiredIds = [];
    for (const r of reminders) {
      if (r.type==='once' && !r.lastFiredAt) {
        const target = parseReminderTargetTime(r, now);
        if (target && now.getTime() - target.getTime() > EXPIRE_MS) {
          expiredIds.push(r);
        }
      }
    }
    for (const r of expiredIds) {
      deleteReminder(r.id);
      try {
        await bot.telegram.sendMessage(r.chatId, `⏰ 提醒已过期: ${r.text}\n(设定时间: ${r.time})`);
      } catch(e) { console.error('[REMINDER] Expire notify failed:', e.message); }
    }

    const dueReminders = checkDueReminders();
    if (dueReminders.length > 0) console.log(`[REMINDER] ${dueReminders.length} reminder(s) due`);
    for (const r of dueReminders) {
      const chatId = r.chatId;
      if (!chatId) continue;
      try {
        if (r.exec) {
          await bot.telegram.sendMessage(chatId, `⏰ 定时任务执行中: ${r.text}`);
          const cwd = getCwdForChat(chatId);
          try {
            // Use SDK run() for execution tasks
            const result = await run(r.text, {
              cwd,
              execPath: DROID_PATH,
              modelId: DROID_MODEL,
            });
            const output = result.text.length > 4000 ? result.text.slice(0,4000)+'...' : result.text;
            await bot.telegram.sendMessage(chatId, `✅ 任务完成: ${r.text}\n\n${output}`);
          } catch (err) {
            const msg = err.message || '';
            if (isRetryableError(msg)) {
              await bot.telegram.sendMessage(chatId, `⚠️ 任务失败，将自动重试: ${r.text}\n${msg.slice(0,200)}`);
              scheduleRetry(chatId, r.text, msg, 0, 3);
            } else {
              await bot.telegram.sendMessage(chatId, `❌ 任务失败: ${r.text}\n${msg.slice(0,300)}`);
            }
          }
        } else {
          await bot.telegram.sendMessage(chatId, `⏰ 提醒: ${r.text}`);
        }
      } catch (e) { console.error(`[REMINDER] Send failed:`, e.message); }
      r.lastFiredAt = Date.now();
      if (r.type==='once') deleteReminder(r.id);
      else saveReminders();
    }
  } catch (e) { console.error('[REMINDER] Check error:', e.message); }
  finally { reminderProcessing = false; }
}, 60*1000);
console.log('[REMINDER] Checker started (every 60s)');

// ==================== Droid SDK 调用 ====================

function isAllowed(userId) {
  if (!ALLOWED_USERS) return true;
  return ALLOWED_USERS.includes(userId);
}

function handleSessionError(err, session) {
  let msg = err.message || 'Unknown error';
  const lowerMsg = msg.toLowerCase();
  const isMinimaxLimit = session.model && session.model.includes('minimax') && (
    lowerMsg.includes('rate_limit') || lowerMsg.includes('429') ||
    lowerMsg.includes('usage limit') || lowerMsg.includes('exec failed')
  );
  if (isMinimaxLimit) {
    const models = Object.keys(CUSTOM_MODELS).concat(Object.keys(BUILTIN_MODELS)).join(', ');
    msg += '\n\n⚠️ MiniMax 已达到使用限制（5小时额度用完）。\n请手动切换其他模型继续对话:\n  /model glm5 — 切换到 GLM-5.1\n  /model xfyun — 切换到讯飞 Coding Plan\n  /model claude-sonnet — 切换到 Claude Sonnet\n可用模型: ' + models;
  }
  return msg;
}

function normalizeAutonomyLevel(level) {
  if (level === 'low') return AutonomyLevel.Low;
  if (level === 'medium') return AutonomyLevel.Medium;
  if (level === 'high') return AutonomyLevel.High;
  return AutonomyLevel.High;
}

function makeSdkSessionOptions(userState, cwd) {
  const opts = {
    cwd,
    execPath: DROID_PATH,
    modelId: userState.model,
    autonomyLevel: normalizeAutonomyLevel(userState.autoLevel),
  };
  if (userState.reasoning) opts.reasoningEffort = userState.reasoning;
  if (userState.useSpec) opts.interactionMode = DroidInteractionMode.Spec;
  if (userState.useMission) opts.interactionMode = DroidInteractionMode.AGI;
  return opts;
}

function applySdkRequestTimeout(sdkSession) {
  try {
    if (sdkSession?._client?._engine) {
      sdkSession._client._engine._defaultTimeout = DROID_TIMEOUT;
    }
  } catch (e) {
    console.error('[DROID SDK] Failed to patch request timeout:', e.message);
  }
}

// 统一的 SDK 对话接口
async function callDroidSDK(promptText, userState, sessionKey, cwd, messageOptions = {}) {
  let sdkSession = activeSdkSessions.get(sessionKey);
  
  if (!sdkSession) {
    const opts = makeSdkSessionOptions(userState, cwd);
    if (userState.sessionId) {
      try {
        console.log(`[DROID SDK] Resuming SDK session ${userState.sessionId} for ${sessionKey}`);
        sdkSession = await resumeSession(userState.sessionId, {
          execPath: DROID_PATH,
        });
      } catch (err) {
        console.log(`[DROID SDK] Resume failed, creating a fresh session: ${err.message}`);
        userState.sessionId = null;
      }
    }
    if (!sdkSession) {
      console.log(`[DROID SDK] Creating new SDK session for ${sessionKey}`);
      sdkSession = await createSession(opts);
    }
    applySdkRequestTimeout(sdkSession);
    activeSdkSessions.set(sessionKey, sdkSession);
    userState.sessionId = sdkSession.sessionId;
    saveSessions();
  }
  applySdkRequestTimeout(sdkSession);

  // Create an abort controller for timeout and stop command
  const ac = new AbortController();
  userState.abortController = ac;
  const timeoutId = setTimeout(() => ac.abort(new Error("Timeout")), DROID_TIMEOUT);

  try {
    console.log(`[DROID SDK] Streaming turn in ${sdkSession.sessionId} ...`);
    const stream = sdkSession.stream(promptText, {
      ...messageOptions,
      abortSignal: ac.signal,
      includePartialMessages: true,
    });
    let fullResponse = '';
    
    for await (const message of stream) {
       if (message.type === DroidMessageType.AssistantTextDelta) {
         fullResponse += message.text;
       } else if (message.type === DroidMessageType.Assistant && !fullResponse) {
         fullResponse += message.text;
       } else if (message.type === DroidMessageType.Error) {
         throw new Error(`Droid internal error: ${message.message}`);
       }
       // Note: We could stream back to telegram here by accumulating chunks and editing messages, 
       // but for stability we'll aggregate first like before.
    }
    return fullResponse.trim();
  } catch (error) {
     if (error.name === 'AbortError' || error.message === 'Timeout') {
        throw new Error('⏱️ 执行超时（' + (DROID_TIMEOUT/1000) + '秒），任务太复杂或模型响应太慢。\n建议:\n  /timeout 300 — 增加超时\n  /model glm5 — 换更快的模型');
     }
     throw new Error(handleSessionError(error, userState));
  } finally {
     clearTimeout(timeoutId);
     userState.abortController = null;
  }
}

// ==================== 命令 ====================

function cid(ctx) { return String(ctx.chat.id); }

bot.command('new', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const key = getSessionKey(uid, cid(ctx));
  const s = getUserSession(uid, cid(ctx));
  
  if (activeSdkSessions.has(key)) {
     const p = activeSdkSessions.get(key);
     if (!p.hasExited) p.close();
     activeSdkSessions.delete(key);
  }
  
  s.sessionId=null; saveSessions();
  const label = getLabelForChat(cid(ctx));
  await ctx.reply(`会话已清空 (${label})，开始新对话。`);
});

bot.command('model', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const key = getSessionKey(uid, cid(ctx));
  const s=getUserSession(uid, cid(ctx)), args=ctx.message.text.split(' ').slice(1);
  if (!args.length) {
    const cl=Object.entries(CUSTOM_MODELS).map(([k,v])=>`  ${k} ${v===s.model?'✅':''}`).join('\n');
    const bl=Object.entries(BUILTIN_MODELS).map(([k,v])=>`  ${k} ${v===s.model?'✅':''}`).join('\n');
    await ctx.reply(`当前: ${s.model} (${getLabelForChat(cid(ctx))})\n\n自定义:\n${cl}\n\n内置:\n${bl}\n\n用法: /model <名称>`);
    return;
  }
  const m=args[0].toLowerCase();
  if (ALL_MODELS[m]) {
    if (activeSdkSessions.has(key)) {
       const p = activeSdkSessions.get(key);
       if (!p.hasExited) p.close();
       activeSdkSessions.delete(key);
    }
    s.sessionId=null; s.model=ALL_MODELS[m]; saveSessions();
    await ctx.reply(`已切换: ${m} (${s.model})\n会话已清空。`);
  } else await ctx.reply(`未知: ${m}\n可用: ${Object.keys(ALL_MODELS).join(', ')}`);
});

bot.command('auto', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const s=getUserSession(uid, cid(ctx)), args=ctx.message.text.split(' ').slice(1);
  if (!args.length) { await ctx.reply(`当前: ${s.autoLevel}\n用法: /auto <low|medium|high>`); return; }
  const l=args[0].toLowerCase();
  if (['low','medium','high'].includes(l)) { s.autoLevel=l; await ctx.reply(`权限: ${l}`); }
  else await ctx.reply(`未知: ${l}`);
});

bot.command('session', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const s=getUserSession(uid, cid(ctx));
  await ctx.reply(
    `上下文: ${getLabelForChat(cid(ctx))}\n` +
    `Session: ${s.sessionId||'无'}\n` +
    `模型: ${s.model}\n权限: ${s.autoLevel}\n` +
    `Spec: ${s.useSpec?'开':'关'}\nMission: ${s.useMission?'开':'关'}\n` +
    `Reasoning: ${s.reasoning||'默认'}`
  );
});

bot.command('timeout', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const args=ctx.message.text.split(' ').slice(1);
  if (!args.length) { await ctx.reply(`当前: ${DROID_TIMEOUT/1000}秒\n用法: /timeout <10-600>`); return; }
  const sec=parseInt(args[0]);
  if (isNaN(sec)||sec<10||sec>600) { await ctx.reply('范围: 10-600秒'); return; }
  DROID_TIMEOUT=sec*1000; await ctx.reply(`超时: ${sec}秒`);
});

bot.command('tools', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const cwd = getCwdForChat(cid(ctx));
  const s = getUserSession(uid, cid(ctx));
  await ctx.reply('查询中...');
  try {
    const { Telegraf } = require('telegraf'); // Just a check
    const { exec } = require('child_process');
    // Using simple spawn here as list-tools is a simple one-off
    const proc=require('child_process').spawn('droid', ['exec','-m',s.model,'--auto',s.autoLevel,'--list-tools','-o','json'], {cwd});
    let out=''; proc.stdout.on('data',d=>{out+=d}); proc.stderr.on('data',d=>{out+=d});
    proc.on('close', async ()=>{
      try {
        const tools=JSON.parse(out.trim());
        const lines=tools.map(t=>`${t.currentlyAllowed?'✅':'❌'} ${t.displayName}`);
        const allowed=tools.filter(t=>t.currentlyAllowed).length;
        await ctx.reply(`工具 (${allowed}/${tools.length}, 权限: ${s.autoLevel}):\n\n${lines.join('\n')}`);
      } catch(e) { await ctx.reply(out.trim().slice(0,4000)||'无法获取'); }
    });
  } catch(e) { await ctx.reply(`失败: ${e.message}`); }
});

bot.command('version', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  try {
    const proc=require('child_process').spawn('droid', ['--version']);
    let out=''; proc.stdout.on('data',d=>{out+=d}); proc.stderr.on('data',d=>{out+=d});
    proc.on('close', async ()=>{ await ctx.reply(`Droid CLI: ${out.trim()}`); });
  } catch(e) { await ctx.reply(`失败: ${e.message}`); }
});

bot.command('stop', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const key = getSessionKey(uid, cid(ctx));
  const s=getUserSession(uid, cid(ctx));
  if (!s.processing) { await ctx.reply('当前无任务。'); return; }
  
  // Abort the running request
  if (s.abortController) {
     console.log(`[STOP] Aborting active SDK request`);
     s.abortController.abort();
     s.abortController = null;
  }
  
  // Close the sdk session so we don't leak it if corrupted
  if (activeSdkSessions.has(key)) {
     const p = activeSdkSessions.get(key);
     if (!p.hasExited) p.close();
     activeSdkSessions.delete(key);
  }

  s.processing=false; s.processingSince=null; s.sessionId=null; saveSessions();
  await ctx.reply('已停止，会话已重置。');
});

bot.command('spec', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const s=getUserSession(uid, cid(ctx)), args=ctx.message.text.split(' ').slice(1);
  const key = getSessionKey(uid, cid(ctx));
  if (!args.length) { await ctx.reply(`Spec: ${s.useSpec?'✅ 开':'❌ 关'}\n用法: /spec on|off`); return; }
  const v=args[0].toLowerCase();
  
  if (v==='on' || v==='off') {
    if (activeSdkSessions.has(key)) {
       const p = activeSdkSessions.get(key);
       if (!p.hasExited) p.close();
       activeSdkSessions.delete(key);
    }
  }

  if (v==='on') { s.useSpec=true; s.sessionId=null; saveSessions(); await ctx.reply('✅ Spec 已开启（会话已清空，spec 仅支持新会话）'); }
  else if (v==='off') { s.useSpec=false; saveSessions(); await ctx.reply('❌ Spec 已关闭'); }
  else await ctx.reply('用法: /spec on|off');
});

bot.command('mission', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const key = getSessionKey(uid, cid(ctx));
  const s=getUserSession(uid, cid(ctx)), args=ctx.message.text.split(' ').slice(1);
  if (!args.length) { await ctx.reply(`Mission: ${s.useMission?'✅ 开':'❌ 关'}\n用法: /mission on|off`); return; }
  const v=args[0].toLowerCase();
  if (v==='on' || v==='off') {
    if (activeSdkSessions.has(key)) {
       const p = activeSdkSessions.get(key);
       if (!p.hasExited) p.close();
       activeSdkSessions.delete(key);
    }
  }
  if (v==='on') { s.useMission=true; s.sessionId=null; saveSessions(); await ctx.reply('✅ Mission 已开启 (auto high)'); }
  else if (v==='off') { s.useMission=false; saveSessions(); await ctx.reply('❌ Mission 已关闭'); }
  else await ctx.reply('用法: /mission on|off');
});

bot.command('reason', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const key = getSessionKey(uid, cid(ctx));
  const s=getUserSession(uid, cid(ctx)), args=ctx.message.text.split(' ').slice(1);
  const supported=MODEL_REASONING[s.model]||[];
  if (!args.length) {
    let info=`思考深度: ${s.reasoning||'默认'}\n模型: ${s.model}\n`;
    info+=supported.length>0?`支持: ${supported.join(', ')}`:'该模型不支持调整';
    info+='\n\n用法: /reason <等级> | /reason default';
    await ctx.reply(info); return;
  }
  const v=args[0].toLowerCase();
  if (v==='default'||v==='reset') { s.reasoning=null; saveSessions(); await ctx.reply('已恢复默认。'); return; }
  const valid=['off','low','medium','high','max','xhigh','minimal'];
  if (!valid.includes(v)) { await ctx.reply(`未知: ${v}\n可用: ${valid.join(', ')}`); return; }
  if (supported.length===0) { await ctx.reply(`模型 ${s.model} 不支持。`); return; }
  if (!supported.includes(v)) { await ctx.reply(`${v} 不适用。\n支持: ${supported.join(', ')}`); return; }
  
  if (activeSdkSessions.has(key)) {
     const p = activeSdkSessions.get(key);
     if (!p.hasExited) p.close();
     activeSdkSessions.delete(key);
  }
  s.reasoning=v; saveSessions(); await ctx.reply(`思考深度: ${v}`);
});

bot.command('groupmode', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const s=getUserSession(uid, cid(ctx)), args=ctx.message.text.split(' ').slice(1);
  if (!isTelegramGroup(ctx)) { await ctx.reply('此命令仅在群聊中可用。'); return; }
  if (!args.length) {
    const cur = s.groupCommMode || 'MENTION_ONLY';
    await ctx.reply('当前群聊响应模式: ' + cur + '\n用法: /groupmode [ALL|MENTION_ONLY]');
    return;
  }
  const mode = args[0].toUpperCase();
  if (mode !== 'ALL' && mode !== 'MENTION_ONLY') {
    await ctx.reply('无效模式。可用: ALL, MENTION_ONLY'); return;
  }
  s.groupCommMode = mode;
  const key = getSessionKey(uid, cid(ctx));
  if (activeSdkSessions.has(key)) {
    const p = activeSdkSessions.get(key);
    if (!p.hasExited) p.close();
    activeSdkSessions.delete(key);
  }
  s.sessionId = null;
  saveSessions();
  await ctx.reply('群聊响应模式已切换为: ' + mode + '\n会话已清空。');
});

bot.command('remind', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const chatId=cid(ctx);
  const args=ctx.message.text.split(' ').slice(1);
  if (args.length<2) {
    await ctx.reply(
      '用法:\n/remind HH:MM 内容\n/remind YYYY-MM-DD HH:MM 内容\n'+
      '/remind daily HH:MM 内容\n/remind weekly 周X HH:MM 内容\n'+
      '/remind monthly X号 HH:MM 内容\n/remind 30m 内容\n\n'+
      '定时任务(exec:前缀):\n/remind 30m exec:检查服务器状态'
    ); return;
  }
  let time, text, type='once', exec=false, day=null;
  const WEEKDAY_MAP={'日':0,'天':0,'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'sun':0,'mon':1,'tue':2,'wed':3,'thu':4,'fri':5,'sat':6};
  const rawText=args.join(' ');
  let actualArgs=[...args];
  if (rawText.match(/\bexec:/i)) {
    exec=true;
    const m=rawText.match(/\bexec:\s*(.+)/i);
    if (m) { text=m[1].trim(); actualArgs=rawText.split(/\bexec:/i)[0].trim().split(/\s+/); }
  }
  if (actualArgs[0]==='weekly'&&actualArgs.length>=3) {
    const wd=actualArgs[1].replace(/周|星期/,'');
    if (!(wd in WEEKDAY_MAP)) { await ctx.reply('星期: 日/一/二/三/四/五/六'); return; }
    if (!/^\d{1,2}:\d{2}$/.test(actualArgs[2])) { await ctx.reply('格式: HH:MM'); return; }
    day=WEEKDAY_MAP[wd]; time=actualArgs[2].padStart(5,'0'); type='weekly';
    if (!exec) text=actualArgs.slice(3).join(' ');
  } else if (actualArgs[0]==='monthly'&&actualArgs.length>=3) {
    const dayNum=parseInt(actualArgs[1].replace(/号|日/,''));
    if (isNaN(dayNum)||dayNum<1||dayNum>31) { await ctx.reply('日期: 1-31号'); return; }
    if (!/^\d{1,2}:\d{2}$/.test(actualArgs[2])) { await ctx.reply('格式: HH:MM'); return; }
    day=dayNum; time=actualArgs[2].padStart(5,'0'); type='monthly';
    if (!exec) text=actualArgs.slice(3).join(' ');
  } else if (actualArgs[0]==='daily'&&actualArgs.length>=2) {
    if (!/^\d{1,2}:\d{2}$/.test(actualArgs[1])) { await ctx.reply('格式: HH:MM'); return; }
    time=actualArgs[1].padStart(5,'0'); type='daily';
    if (!exec) text=actualArgs.slice(2).join(' ');
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(actualArgs[0])&&actualArgs.length>=2) {
    if (!/^\d{1,2}:\d{2}$/.test(actualArgs[1])) { await ctx.reply('格式: HH:MM'); return; }
    time=`${actualArgs[0]} ${actualArgs[1].padStart(5,'0')}`;
    if (!exec) text=actualArgs.slice(2).join(' ');
  } else if (/^\d{1,2}:\d{2}$/.test(actualArgs[0])) {
    const [_h,_m]=actualArgs[0].split(':').map(Number);
    const _t=new Date(); _t.setHours(_h,_m,0,0);
    if (_t<=new Date()) _t.setDate(_t.getDate()+1);
    time=localDateTimeStr(_t);
    if (!exec) text=actualArgs.slice(1).join(' ');
  } else if (/^\d+[dhm]$/.test(actualArgs[0])) {
    const v=parseInt(actualArgs[0]),u=actualArgs[0].slice(-1);
    const ms=u==='d'?v*86400000:u==='h'?v*3600000:v*60000;
    time=localDateTimeStr(new Date(Date.now()+ms));
    if (!exec) text=actualArgs.slice(1).join(' ');
  } else { await ctx.reply('格式错误。'); return; }
  if (!text) { await ctx.reply('缺少内容。'); return; }
  addReminder(chatId, time, text, type, exec, day);
  const dn=['日','一','二','三','四','五','六'];
  const tl=type==='daily'?'每天':type==='weekly'?`每周${dn[day]}`:(type==='monthly'?`每月${day}号`:'一次性');
  await ctx.reply(`${exec?'定时任务':'提醒'}已添加 ✅\n上下文: ${getLabelForChat(chatId)}\n类型: ${tl}\n时间: ${time}\n${exec?'任务':'内容'}: ${text}`);
});

bot.command('list', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const r=getChatReminders(cid(ctx));
  if (!r.length) { await ctx.reply('暂无提醒。'); return; }
  const dn=['日','一','二','三','四','五','六'];
  const lines=r.map((x,i)=>{
    const cycle=x.type==='daily'?'每天':x.type==='weekly'?`每周${dn[x.day]}`:(x.type==='monthly'?`每月${x.day}号`:'一次');
    return `${i+1}. [${cycle}] ${x.exec?'[任务]':'[提醒]'} ${x.time} - ${x.text} (${x.id})`;
  });
  await ctx.reply(`提醒 (${getLabelForChat(cid(ctx))}):\n\n${lines.join('\n')}\n\n删除: /delete <ID或序号>`);
});

bot.command('delete', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const args=ctx.message.text.split(' ').slice(1);
  if (!args.length) { await ctx.reply('用法: /delete <ID或序号>'); return; }
  const cr=getChatReminders(cid(ctx));
  const idx=parseInt(args[0])-1;
  if (idx>=0&&idx<cr.length) { const t=cr[idx]; deleteReminder(t.id); await ctx.reply(`已删除: ${t.time} - ${t.text}`); return; }
  const t=cr.find(x=>x.id===args[0]);
  if (t) { deleteReminder(t.id); await ctx.reply(`已删除: ${t.time} - ${t.text}`); }
  else await ctx.reply('未找到。/list 查看。');
});

bot.command('status', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const s=getUserSession(uid, cid(ctx));
  const chatId=cid(ctx);
  await ctx.reply(
    `上下文: ${getLabelForChat(chatId)}\n` +
    `工作目录: ${getCwdForChat(chatId)}\n` +
    `模型: ${s.model}\n权限: ${s.autoLevel}\n` +
    `会话: ${s.sessionId?s.sessionId.slice(0,8)+'...':'新会话'}\n` +
    `Spec: ${s.useSpec?'开':'关'}\nMission: ${s.useMission?'开':'关'}\n` +
    `Reasoning: ${s.reasoning||'默认'}\n超时: ${DROID_TIMEOUT/1000}s\n` +
    `群聊模式: ${s.groupCommMode||'MENTION_ONLY'}\n` +
    `提醒数: ${getChatReminders(chatId).length}\n` +
    `处理中: ${s.processing?'是':'否'}`
  );
});

function runDroidCli(args, timeoutMs=15000, cwd=PRIVATE_CWD) {
  return new Promise((resolve, reject) => {
    const proc=require('child_process').spawn(DROID_PATH, args, { cwd, env: process.env, timeout: timeoutMs });
    let stdout='', stderr='';
    proc.stdout.on('data', d => { stdout += d; });
    proc.stderr.on('data', d => { stderr += d; });
    proc.on('close', code => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
    proc.on('error', err => reject(err));
  });
}

bot.command('mcp', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const args=ctx.message.text.split(' ').slice(1);
  if (!args.length) {
    await ctx.reply('MCP 管理:\n/mcp list\n/mcp add <名称> <地址>\n/mcp remove <名称>');
    return;
  }
  const sub=args[0].toLowerCase();
  if (sub==='list') {
    const cwd=getCwdForChat(cid(ctx));
    const projectMcpPath=path.join(cwd,'.mcp.json');
    let lines=[];
    if (fs.existsSync(projectMcpPath)) {
      try {
        const data=JSON.parse(fs.readFileSync(projectMcpPath,'utf8'));
        for (const [name,cfg] of Object.entries(data.mcpServers||{})) {
          lines.push(`📂 ${name} (${cfg.type||'stdio'}) ${cfg.url||cfg.command||'-'}`);
        }
      } catch(e) {}
    }
    await ctx.reply(lines.length ? `MCP 服务器:\n\n${lines.join('\n')}` : '暂无项目 MCP。');
    return;
  }
  if (sub==='add') {
    if (args.length<3) { await ctx.reply('用法: /mcp add <名称> <地址>'); return; }
    const {code, stdout, stderr}=await runDroidCli(['mcp','add',args[1],args[2],'--type','http'],15000,getCwdForChat(cid(ctx)));
    await ctx.reply(code===0 ? `✅ MCP 已添加。\n${(stdout||stderr).slice(0,500)}` : `❌ 添加失败:\n${(stderr||stdout).slice(0,500)}`);
    return;
  }
  if (sub==='remove'||sub==='delete'||sub==='rm') {
    if (args.length<2) { await ctx.reply('用法: /mcp remove <名称>'); return; }
    const {code, stdout, stderr}=await runDroidCli(['mcp','remove',args[1]],15000,getCwdForChat(cid(ctx)));
    await ctx.reply(code===0 ? `✅ MCP "${args[1]}" 已删除。` : `❌ 删除失败:\n${(stderr||stdout).slice(0,500)}`);
    return;
  }
  await ctx.reply('未知子命令。可用: list, add, remove');
});

bot.command('skill', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const args=ctx.message.text.split(' ').slice(1);
  if (!args.length) { await ctx.reply('Skills 管理:\n/skill list\n/skill install <名称>\n/skill remove <名称>'); return; }
  const sub=args[0].toLowerCase();
  if (sub==='list'||sub==='ls') {
    const {stdout,stderr}=await runDroidCli(['plugin','list'],15000,getCwdForChat(cid(ctx)));
    await ctx.reply(`已安装 Skills/插件:\n\n${(stdout||stderr||'无').slice(0,3500)}`);
    return;
  }
  if (sub==='install'||sub==='i') {
    if (!args[1]) { await ctx.reply('用法: /skill install <名称>'); return; }
    const {code,stdout,stderr}=await runDroidCli(['skill','install',args[1]],60000,getCwdForChat(cid(ctx)));
    await ctx.reply(code===0 ? `✅ Skill 已安装。\n${(stdout||stderr).slice(0,1000)}` : `❌ 安装失败:\n${(stderr||stdout).slice(0,1000)}`);
    return;
  }
  if (sub==='remove'||sub==='uninstall'||sub==='rm') {
    if (!args[1]) { await ctx.reply('用法: /skill remove <名称>'); return; }
    const {code,stdout,stderr}=await runDroidCli(['skill','uninstall',args[1]],30000,getCwdForChat(cid(ctx)));
    await ctx.reply(code===0 ? `✅ 已卸载: ${args[1]}` : `❌ 卸载失败:\n${(stderr||stdout).slice(0,1000)}`);
    return;
  }
  await ctx.reply('未知子命令。可用: list, install, remove');
});

bot.command('plugin', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const args=ctx.message.text.split(' ').slice(1);
  if (!args.length) { await ctx.reply('插件管理:\n/plugin list\n/plugin install <插件@市场>\n/plugin remove <插件>\n/plugin update [插件]'); return; }
  const sub=args[0].toLowerCase();
  const subMap={remove:'uninstall', rm:'uninstall'};
  const cliSub=subMap[sub]||sub;
  const cliArgs=['plugin',cliSub,...args.slice(1)];
  const {code,stdout,stderr}=await runDroidCli(cliArgs, sub==='install'||sub==='update'?60000:30000, getCwdForChat(cid(ctx)));
  await ctx.reply(code===0 ? `✅ 完成。\n${(stdout||stderr||'').slice(0,1500)}` : `❌ 失败:\n${(stderr||stdout||'未知错误').slice(0,1500)}`);
});

bot.command('help', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const label = getLabelForChat(cid(ctx));
  await ctx.reply(
    `命令 (${label}):\n\n`+
    `对话:\n  /ask <内容> - 群聊/私聊提问\n  /droid <内容> - /ask 别名\n  /new - 清空会话\n  /session - 会话信息\n  /stop - 停止任务\n\n`+
    `模型:\n  /model [名称] - 切换模型\n  /tools - 可用工具\n  /version - Droid版本\n\n`+
    `执行:\n  /auto [等级] - 权限(low/medium/high)\n  /timeout <秒> - 超时\n  /status - 完整状态\n\n`+
    `高级:\n  /spec [on|off] - 规格模式\n  /mission [on|off] - 多Agent模式\n  /reason [等级] - 思考深度\n  /groupmode [ALL|MENTION_ONLY] - 群聊响应模式\n\n`+
    `提醒:\n  /remind <时间> <内容>\n  /list - 查看提醒\n  /delete <ID|序号>\n\n`+
    `MCP:\n  /mcp list - 查看 MCP\n  /mcp add <名> <地址> - 添加\n  /mcp remove <名> - 删除\n\n`+
    `Skills/插件:\n  /skill list - 查看 Skills\n  /plugin list - 查看插件\n\n`+
    `多模态:\n  私聊直接发图片、语音、音频、视频、文件即可处理\n  群聊建议用 /ask@${BOT_USERNAME || '本bot'} <内容> 或回复本 bot 的消息\n  如需普通 @ 唤醒，请在 BotFather 关闭 Privacy Mode`
  );
});

bot.command('start', async ctx => {
  const uid=ctx.from.id; if (!isAllowed(uid)) return;
  const label = getLabelForChat(cid(ctx));
  await ctx.reply(`欢迎使用 Droid Bot!\n\n当前上下文: ${label}\n直接发消息即可对话。\n/help 查看命令。`);
});

// ==================== 图片/文件处理 ====================

function mimeFromName(name, fallback='application/octet-stream') {
  const ext = path.extname(name || '').toLowerCase();
  const map = {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
    '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
    '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
    '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv',
    '.json': 'application/json', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
  return map[ext] || fallback;
}

async function downloadTelegramBuffer(ctx, fileId, timeout=60000) {
  const fileLink = await ctx.telegram.getFileLink(fileId);
  const https = require('https');
  const http = require('http');
  const urlStr = fileLink.toString();
  const client = urlStr.startsWith('https') ? https : http;
  return new Promise((resolve, reject) => {
    client.get(urlStr, { timeout }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

function cleanAsrText(text) {
  return String(text || '')
    .replace(/<\|[^|]+?\|>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function transcribeWithSiliconFlow(buffer, name, mime) {
  if (!SILICONFLOW_API_KEY) {
    throw new Error('未配置 SILICONFLOW_API_KEY，无法识别语音。');
  }
  if (typeof fetch !== 'function' || typeof FormData !== 'function' || typeof Blob !== 'function') {
    throw new Error('当前 Node.js 版本不支持 fetch/FormData，无法调用语音识别 API。');
  }

  const form = new FormData();
  const blob = new Blob([buffer], { type: mime || 'application/octet-stream' });
  form.append('file', blob, name || 'audio.ogg');
  form.append('model', SILICONFLOW_ASR_MODEL);

  const ac = new AbortController();
  const timeoutId = setTimeout(() => ac.abort(new Error('ASR timeout')), ASR_TIMEOUT);

  try {
    const res = await fetch(SILICONFLOW_ASR_URL, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${SILICONFLOW_API_KEY}`,
      },
      body: form,
      signal: ac.signal,
    });
    const bodyText = await res.text();
    let body;
    try { body = bodyText ? JSON.parse(bodyText) : {}; } catch (e) { body = { raw: bodyText }; }

    if (!res.ok) {
      const detail = body?.message || body?.error?.message || body?.raw || res.statusText;
      throw new Error(`硅基流动语音识别失败 (${res.status}): ${String(detail).slice(0, 300)}`);
    }

    const text = cleanAsrText(body.text);
    if (!text) throw new Error('硅基流动语音识别没有返回文字。');
    return text;
  } catch (e) {
    if (e.name === 'AbortError' || e.message === 'ASR timeout') {
      throw new Error(`硅基流动语音识别超时（${ASR_TIMEOUT / 1000}秒）。`);
    }
    throw e;
  } finally {
    clearTimeout(timeoutId);
  }
}

function buildSdkFileOptions(buffer, name, mime) {
  const mediaType = mime || mimeFromName(name);
  const data = buffer.toString('base64');
  if (['image/jpeg','image/png','image/gif','image/webp'].includes(mediaType)) {
    return { images: [{ type: 'base64', data, mediaType }] };
  }
  return {
    files: [{
      type: 'base64',
      data,
      mediaType,
      mime: mediaType,
      name,
    }],
  };
}

async function handlePhoto(ctx) {
  const uid=ctx.from.id;
  if (!isAllowed(uid)) return;
  const chatId=cid(ctx);
  const key = getSessionKey(uid, chatId);
  const s=getUserSession(uid, chatId);
  checkProcessingStuck(s, key);
  if (s.processing) { await ctx.reply('⏳ 上一个请求还在处理中...'); return; }
  const photos = ctx.message.photo;
  if (!photos || !photos.length) return;
  const photo = photos[photos.length - 1]; // 最大尺寸
  const fileId = photo.file_id;

  console.log(`[PHOTO] ${uid} sent photo, fileId: ${fileId}`);

  s.processing = true; s.processingSince = Date.now();
  let typingInterval = null;
  let tmpPath = null;
  try {
    await ctx.sendChatAction('typing');
    typingInterval = setInterval(() => ctx.sendChatAction('typing').catch(() => {}), 5000);

    const imageBuffer = await downloadTelegramBuffer(ctx, fileId, 30000);

    tmpPath = path.join(os.tmpdir(), `tg_photo_${Date.now()}.jpg`);
    fs.writeFileSync(tmpPath, imageBuffer);
    console.log(`[PHOTO] Saved to ${tmpPath} (${imageBuffer.length} bytes)`);

    const caption = stripBotAddressing(ctx.message.caption || '');
    let prompt = `[图片已保存到: ${tmpPath}]\n`;
    if (caption) prompt = caption + '\n' + prompt;
    prompt += `\n[图片处理规则]：\n- 如果需要分析图片内容，请使用: mmx vision --file ${tmpPath}\n- 如果需要上传到电商网站，请按照 AGENTS.md 中的「电商产品图片上传」规则执行`;

    const cwd=getCwdForChat(chatId);
    const ctxNote=buildContextNote(chatId);
    
    const r = await callDroidSDK(
      `${ctxNote}\n${prompt}`,
      s,
      key,
      cwd,
      buildSdkFileOptions(imageBuffer, path.basename(tmpPath), 'image/jpeg')
    );
    if (r.length>4000) { for(let i=0;i<r.length;i+=4000) await ctx.reply(r.slice(i,i+4000)); }
    else await ctx.reply(r);

  } catch(e) {
    console.error('[PHOTO ERROR]', e.message);
    await ctx.reply(`图片处理出错: ${e.message.slice(0,500)}`);
  } finally {
    if (tmpPath) { try { fs.unlinkSync(tmpPath); } catch(e){} }
    if (typingInterval) clearInterval(typingInterval);
    s.processing = false; s.processingSince = null; s.abortController = null;
  }
}

bot.on('photo', handlePhoto);

// ==================== 文件接收处理 ====================

const FILE_EXTENSIONS = {
  text: ['.csv','.tsv','.txt','.md','.json','.xml','.yaml','.yml','.toml','.ini','.conf','.log','.env','.html','.htm','.css','.js','.ts','.py','.java','.c','.cpp','.h','.go','.rs','.rb','.php','.sh','.bat','.ps1','.sql','.graphql'],
  document: ['.pdf','.doc','.docx','.xls','.xlsx','.ppt','.pptx','.odt','.ods','.odp','.rtf'],
  data: ['.xlsx','.xls','.csv','.tsv','.json','.xml'],
  image: ['.jpg','.jpeg','.png','.gif','.bmp','.webp','.svg','.ico','.tiff','.tif'],
  archive: ['.zip','.tar','.gz','.bz2','.rar','.7z'],
};

function getFileCategory(filename) {
  const ext = path.extname(filename).toLowerCase();
  for (const [cat, exts] of Object.entries(FILE_EXTENSIONS)) {
    if (exts.includes(ext)) return cat;
  }
  return 'unknown';
}

async function handleDocument(ctx) {
  const uid = ctx.from.id;
  if (!isAllowed(uid)) return;
  const chatId = cid(ctx);
  const key = getSessionKey(uid, chatId);
  const s = getUserSession(uid, chatId);
  checkProcessingStuck(s, key);
  if (s.processing) { await ctx.reply('⏳ 上一个请求还在处理中...'); return; }
  
  const doc = ctx.message.document;
  const fileName = doc.file_name || 'unknown';
  const fileId = doc.file_id;
  const fileSize = doc.file_size || 0;
  const fileMime = doc.mime_type || mimeFromName(fileName);
  const caption = stripBotAddressing(ctx.message.caption || '');

  console.log(`[FILE] ${uid} sent: ${fileName} (${(fileSize/1024).toFixed(1)}KB)`);

  if (fileSize > 50 * 1024 * 1024) {
    await ctx.reply('❌ 文件太大，上限 50MB。');
    return;
  }

  s.processing = true; s.processingSince = Date.now();
  let typingInterval = null;
  let tmpPath = null;
  const category = getFileCategory(fileName);
  try {
    await ctx.sendChatAction('typing');
    typingInterval = setInterval(() => ctx.sendChatAction('typing').catch(() => {}), 5000);

    const fileBuffer = await downloadTelegramBuffer(ctx, fileId, 60000);

    const tmpDir = path.join(os.tmpdir(), 'droid-files');
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
    tmpPath = path.join(tmpDir, `${Date.now()}_${fileName}`);
    fs.writeFileSync(tmpPath, fileBuffer);
    console.log(`[FILE] Saved to ${tmpPath} (${fileBuffer.length} bytes)`);

    let prompt;
    if (category === 'image') {
      const noImageModels = Object.values(CUSTOM_MODELS);
      if (noImageModels.includes(s.model)) {
        await ctx.reply('⚠️ 当前模型不支持图片识别。\n切换模型: /model claude-sonnet 或 /model gemini-pro');
        if (typingInterval) clearInterval(typingInterval);
        s.processing = false;
        try { fs.unlinkSync(tmpPath); } catch(e){}
        return;
      }
      prompt = (caption ? caption + '\n' : '') + `请分析这张图片。图片路径: ${tmpPath}`;
    } else if (category === 'text') {
      let content = '';
      try { content = fs.readFileSync(tmpPath, 'utf8'); } catch(e) { content = `[无法读取文件内容: ${e.message}]`; }
      if (content.length > 8000) {
        content = content.slice(0, 8000) + '\n... (文件过长，已截取前8000字符)';
      }
      prompt = (caption ? caption + '\n' : '') + `用户发送了文件 "${fileName}"，内容如下：\n\n${content}\n\n请根据文件内容处理用户的请求。如果用户没有明确指令，请简要总结文件内容。`;
    } else if (category === 'data') {
      prompt = (caption ? caption + '\n' : '') + `用户发送了数据文件 "${fileName}"，文件路径: ${tmpPath}\n请读取并分析这个文件。如果用户没有明确指令，请显示文件内容和简要摘要。`;
    } else if (category === 'document') {
      prompt = (caption ? caption + '\n' : '') + `用户发送了文档 "${fileName}"，文件路径: ${tmpPath}\n请读取并分析这个文档。如果用户没有明确指令，请总结文档内容。`;
    } else if (category === 'archive') {
      prompt = (caption ? caption + '\n' : '') + `用户发送了压缩包 "${fileName}"，文件路径: ${tmpPath}\n请解压并查看内容。`;
    } else {
      prompt = (caption ? caption + '\n' : '') + `用户发送了文件 "${fileName}"，文件路径: ${tmpPath}\n请处理这个文件。`;
    }

    const cwd = getCwdForChat(chatId);
    const r = await callDroidSDK(`${buildContextNote(chatId)}\n${prompt}`, s, key, cwd, buildSdkFileOptions(fileBuffer, fileName, fileMime));
    await sendReplyWithFiles(ctx, chatId, r, cwd);

  } catch (e) {
    console.error('[FILE ERROR]', e.message);
    await ctx.reply(`文件处理出错: ${e.message.slice(0,500)}`);
  } finally {
    if (category === 'text' || category === 'image') {
      if (tmpPath) { try { fs.unlinkSync(tmpPath); } catch(e){} }
    } else {
      if (tmpPath) { setTimeout(() => { try { fs.unlinkSync(tmpPath); } catch(e){} }, 30 * 60 * 1000); }
    }
    if (typingInterval) clearInterval(typingInterval);
    s.processing = false; s.processingSince = null; s.abortController = null;
  }
}

bot.on('document', handleDocument);

async function handleTelegramMedia(ctx, kind) {
  const uid = ctx.from.id;
  if (!isAllowed(uid)) return;
  const chatId = cid(ctx);
  const key = getSessionKey(uid, chatId);
  const s = getUserSession(uid, chatId);
  checkProcessingStuck(s, key);
  if (s.processing) { await ctx.reply('⏳ 上一个请求还在处理中...'); return; }

  const media = ctx.message[kind];
  if (!media) return;

  const fileId = media.file_id;
  const fileSize = media.file_size || 0;
  const caption = stripBotAddressing(ctx.message.caption || '');
  const extByKind = { voice: '.ogg', audio: '.mp3', video: '.mp4', video_note: '.mp4' };
  const name = media.file_name || `telegram_${kind}_${Date.now()}${extByKind[kind] || '.bin'}`;
  const mime = media.mime_type || mimeFromName(name, kind === 'voice' ? 'audio/ogg' : 'application/octet-stream');

  if (fileSize > 50 * 1024 * 1024) {
    await ctx.reply('❌ 文件太大，上限 50MB。');
    return;
  }

  s.processing = true; s.processingSince = Date.now();
  let typingInterval = null;
  let tmpPath = null;
  try {
    await ctx.sendChatAction('typing');
    typingInterval = setInterval(() => ctx.sendChatAction('typing').catch(() => {}), 5000);

    const buffer = await downloadTelegramBuffer(ctx, fileId, 90000);
    const tmpDir = path.join(os.tmpdir(), 'droid-files');
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
    tmpPath = path.join(tmpDir, name);
    fs.writeFileSync(tmpPath, buffer);
    console.log(`[MEDIA] ${uid} sent ${kind}: ${name} (${(buffer.length/1024).toFixed(1)}KB, ${mime})`);

    if (kind === 'voice' || kind === 'audio') {
      const transcript = await transcribeWithSiliconFlow(buffer, name, mime);
      console.log(`[ASR] ${kind} transcribed (${transcript.length} chars)`);
      const mediaLabel = kind === 'voice' ? '语音消息' : '音频文件';
      const prompt = `${buildContextNote(chatId)}\n${caption ? `用户附带说明：${caption}\n` : ''}用户发送了一段${mediaLabel}，硅基流动 ASR 转写内容如下：\n\n${transcript}\n\n请根据这段转写内容直接回复用户。如果内容像是在创建提醒、查询、执行任务，请按用户意图处理。`;
      const cwd = getCwdForChat(chatId);
      const r = await callDroidSDK(prompt, s, key, cwd);
      await sendReplyWithFiles(ctx, chatId, r, cwd);
      return;
    }

    const taskText = kind === 'voice'
      ? '请识别这段语音内容，并根据内容回复用户。'
      : kind === 'audio'
        ? '请识别并分析这段音频内容，并根据内容回复用户。'
        : '请识别并分析这个视频内容，并根据内容回复用户。';
    const prompt = `${buildContextNote(chatId)}\n${caption ? caption + '\n' : ''}${taskText}\n媒体文件名: ${name}\n媒体 MIME: ${mime}\n服务器临时路径: ${tmpPath}`;
    const cwd = getCwdForChat(chatId);
    const r = await callDroidSDK(prompt, s, key, cwd, buildSdkFileOptions(buffer, name, mime));
    await sendReplyWithFiles(ctx, chatId, r, cwd);
  } catch (e) {
    console.error('[MEDIA ERROR]', e.message);
    await ctx.reply(`媒体处理出错: ${e.message.slice(0,500)}`);
  } finally {
    if (tmpPath) setTimeout(() => { try { fs.unlinkSync(tmpPath); } catch(e){} }, 30 * 60 * 1000);
    if (typingInterval) clearInterval(typingInterval);
    s.processing = false; s.processingSince = null; s.abortController = null;
  }
}

bot.on('voice', ctx => handleTelegramMedia(ctx, 'voice'));
bot.on('audio', ctx => handleTelegramMedia(ctx, 'audio'));
bot.on('video', ctx => handleTelegramMedia(ctx, 'video'));
bot.on('video_note', ctx => handleTelegramMedia(ctx, 'video_note'));

// ==================== 文件发送辅助 ====================

async function sendReplyWithFiles(ctx, chatId, text, cwd) {
  const filePathPatterns = [
    /(?:文件(?:已保存|生成|位于|在|路径)|saved to|file (?:at|is|path)|generated at)[:\s]*`?([^\s`]+\.\w{1,10})`?/gi,
    /["'`]((?:\/[\w.\-\u4e00-\u9fff]+)+\.\w{1,10})["'`]/g,
    /\[([^\]]*\.\w{1,10})\]\([^)]*\)/g,
    /^(\/[\w.\-\u4e00-\u9fff]+\/[\w.\-./\u4e00-\u9fff]+\.\w{1,10})$/gm,
  ];

  const foundFiles = new Set();
  for (const pattern of filePathPatterns) {
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const p = match[1];
      if (fs.existsSync(p)) foundFiles.add(p);
      const absPath = path.resolve(cwd, p);
      if (fs.existsSync(absPath)) foundFiles.add(absPath);
    }
  }

  if (text.length > 4000) {
    for (let i = 0; i < text.length; i += 4000) await ctx.reply(text.slice(i, i + 4000));
  } else {
    await ctx.reply(text);
  }

  for (const filePath of foundFiles) {
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > 50 * 1024 * 1024) continue;
      const basename = path.basename(filePath);
      const ext = path.extname(filePath).toLowerCase();

      if (['.jpg','.jpeg','.png','.gif','.bmp','.webp'].includes(ext)) {
        await ctx.replyWithPhoto({ source: filePath }, { caption: basename });
      } else {
        await ctx.replyWithDocument({ source: filePath }, { caption: basename });
      }
      console.log(`[FILE SEND] ${basename} (${(stat.size/1024).toFixed(1)}KB)`);
    } catch (e) {
      console.error(`[FILE SEND ERROR] ${filePath}:`, e.message);
    }
  }
}

// ==================== 消息处理 ====================

async function handleDroidText(ctx, rawText) {
  const uid=ctx.from.id, txt=stripBotAddressing(rawText);
  if (!isAllowed(uid)) return;
  if (!txt) {
    await ctx.reply(`请在命令后写要我处理的内容，例如：/ask@${BOT_USERNAME || 'bot'} 帮我总结这段话`);
    return;
  }
  const chatId=cid(ctx);
  const key = getSessionKey(uid, chatId);
  const s=getUserSession(uid, chatId);
  checkProcessingStuck(s, key);
  if (s.processing) { await ctx.reply('⏳ 上一个请求还在处理中...'); return; }
  console.log(`[MSG] ${uid} (${ctx.from.username||'?'}) @ ${getLabelForChat(chatId)}: ${ctx.message.text}`);

  s.processing=true; s.processingSince=Date.now();
  const cwd=getCwdForChat(chatId);
  let typingInterval=null;
  try {
    await ctx.sendChatAction('typing');
    typingInterval=setInterval(()=>ctx.sendChatAction('typing').catch(()=>{}), 5000);
    const ctxNote=buildContextNote(chatId);
    
    // Call via the SDK memory session!
    const r = await callDroidSDK(`${ctxNote}\n${txt}`, s, key, cwd);
    
    await sendReplyWithFiles(ctx, chatId, r, cwd);
    console.log(`[REPLY] ${uid} @ ${getLabelForChat(chatId)}: ${r.slice(0,100)}...`);
  } catch(e) {
    console.error('[ERROR]', e.message);
    await ctx.reply(`出错了: ${e.message.slice(0,500)}`);
  } finally {
    if (typingInterval) clearInterval(typingInterval);
    s.processing=false; s.processingSince=null; s.abortController=null;
  }
}

bot.command(['ask', 'droid'], async ctx => {
  await handleDroidText(ctx, stripCommandAddressing(ctx.message.text, ['ask', 'droid']));
});

bot.on('text', async ctx => {
  await handleDroidText(ctx, ctx.message.text);
});

bot.catch((err, ctx) => console.error('[BOT ERROR]', err));

const TELEGRAM_COMMANDS = [
  { command: 'start', description: '开始使用' },
  { command: 'help', description: '查看帮助' },
  { command: 'ask', description: '向 Droid 提问' },
  { command: 'droid', description: '向 Droid 提问' },
  { command: 'new', description: '清空会话' },
  { command: 'session', description: '查看会话信息' },
  { command: 'model', description: '切换模型' },
  { command: 'auto', description: '设置工具权限' },
  { command: 'timeout', description: '设置超时时间' },
  { command: 'status', description: '查看完整状态' },
  { command: 'tools', description: '查看可用工具' },
  { command: 'version', description: '查看 Droid 版本' },
  { command: 'stop', description: '停止当前任务' },
  { command: 'spec', description: '切换 Spec 模式' },
  { command: 'mission', description: '切换 Mission 模式' },
  { command: 'reason', description: '调整思考深度' },
  { command: 'groupmode', description: '切换群聊响应模式' },
  { command: 'remind', description: '添加提醒' },
  { command: 'list', description: '查看提醒' },
  { command: 'delete', description: '删除提醒' },
  { command: 'mcp', description: '管理 MCP' },
  { command: 'skill', description: '管理 Skills' },
  { command: 'plugin', description: '管理插件' },
];

console.log('='.repeat(50));
console.log('Telegram + Droid Bot (SDK version)');
console.log('='.repeat(50));
console.log(`Instance: ${BOT_INSTANCE_NAME}`);
console.log(`Model: ${DROID_MODEL}`);
console.log(`Droid: SDK Managed via PATH (${process.env.PATH.split(':')[0]})`);
console.log(`Private CWD: ${PRIVATE_CWD}`);
console.log(`Session file: ${SESSION_FILE}`);
console.log(`Reminder file: ${REMINDER_FILE}`);
for (const [k,v] of Object.entries(GROUP_CONFIGS)) {
  console.log(`Group ${k} -> ${v.cwd} (${v.label})`);
}
console.log(`Timeout: ${DROID_TIMEOUT/1000}s`);
console.log(`Allowed: ${ALLOWED_USERS?ALLOWED_USERS.join(', '):'All'}`);
console.log('='.repeat(50));

async function startBot() {
  const me = await bot.telegram.getMe();
  BOT_USERNAME = me.username.toLowerCase();
  BOT_ID = me.id;
  console.log(`Bot: @${me.username} (${me.id})`);
  await bot.telegram.setMyCommands(TELEGRAM_COMMANDS).catch(e => console.error('[COMMANDS] Failed:', e.message));
  await bot.launch();
  console.log('[STARTED]');
}

startBot().catch(e=>{console.error('[FAILED]',e.message);process.exit(1)});
process.once('SIGINT', ()=>bot.stop('SIGINT'));
process.once('SIGTERM', ()=>bot.stop('SIGTERM'));
