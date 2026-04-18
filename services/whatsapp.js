/**
 * WhatsApp Service — whatsapp-web.js Client Manager
 *
 * Manages the WhatsApp Web.js client lifecycle:
 * - QR authentication
 * - Session persistence (LocalAuth)
 * - Auto-reconnect with exponential backoff
 * - Keep-alive heartbeat
 * - Message sending
 */

const { Client, LocalAuth } = require('whatsapp-web.js');
const QRCode = require('qrcode');
const path = require('path');
const fs = require('fs');
const crmApi = require('./crm-api');

// --- Configuration ---
const SESSION_ID = process.env.SESSION_ID || 'default';
const AUTH_DIR = path.join(__dirname, '..', '.wwebjs_auth');
if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });

const MAX_QR_RETRIES = 10;
const MAX_RECONNECT_ATTEMPTS = 20;

// --- State ---
let client = null;
let qrDataUrl = null;
let clientReady = false;
let clientInfo = null;
let isReconnecting = false;
let qrRetryCount = 0;
let reconnectAttempts = 0;
let keepAliveInterval = null;
let lastConnectedAt = null;

// Session health file
const SESSION_HEALTH_FILE = path.join(AUTH_DIR, 'session-health.json');

function writeSessionHealth(status) {
    try {
        fs.writeFileSync(SESSION_HEALTH_FILE, JSON.stringify({
            status,
            session_id: SESSION_ID,
            last_active: new Date().toISOString(),
            connected_at: lastConnectedAt,
        }));
    } catch (e) { /* ignore */ }
}

function readSessionHealth() {
    try {
        if (fs.existsSync(SESSION_HEALTH_FILE)) {
            return JSON.parse(fs.readFileSync(SESSION_HEALTH_FILE, 'utf-8'));
        }
    } catch (e) { /* ignore */ }
    return null;
}

// --- Resolve Chrome path (Windows) ---
function findChromePath() {
    const possiblePaths = [
        path.join(process.env.USERPROFILE || process.env.HOME || '', '.cache', 'puppeteer'),
        path.join('C:', 'Users', process.env.USERNAME || 'Lenovo', '.cache', 'puppeteer'),
        path.join('C:', 'Windows', 'system32', 'config', 'systemprofile', '.cache', 'puppeteer'),
    ];

    for (const basePath of possiblePaths) {
        const chromeDir = path.join(basePath, 'chrome');
        if (fs.existsSync(chromeDir)) {
            try {
                const versions = fs.readdirSync(chromeDir).filter(d => d.startsWith('win'));
                if (versions.length > 0) {
                    const exe = path.join(chromeDir, versions[0], 'chrome-win64', 'chrome.exe');
                    if (fs.existsSync(exe)) return exe;
                }
            } catch (e) { /* continue */ }
        }
    }
    return null;
}

// --- Create Client ---
function createClient() {
    const chromePath = findChromePath();
    if (chromePath) console.log(`[WA] Using Chrome: ${chromePath}`);

    return new Client({
        authStrategy: new LocalAuth({
            clientId: SESSION_ID,
            dataPath: AUTH_DIR,
        }),
        webVersionCache: { type: 'none' },
        puppeteer: {
            headless: true,
            executablePath: chromePath || undefined,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-gpu',
                '--disable-dev-shm-usage',
                '--disable-extensions',
                '--no-first-run',
                '--disable-accelerated-2d-canvas',
                '--disable-background-timer-throttling',
                '--disable-renderer-backgrounding',
                '--disable-backgrounding-occluded-windows',
            ],
        },
        takeoverOnConflict: true,
        takeoverTimeoutMs: 0,
        authTimeoutMs: 120000,
        qrMaxRetries: MAX_QR_RETRIES,
    });
}

// --- Attach Events ---
function attachClientEvents(c) {
    c.on('loading_screen', (percent, message) => {
        console.log(`[WA] Loading: ${percent}% — ${message}`);
    });

    c.on('qr', async (qr) => {
        qrRetryCount++;
        console.log(`[WA] QR code received (attempt ${qrRetryCount}/${MAX_QR_RETRIES}).`);
        if (qrRetryCount > MAX_QR_RETRIES) {
            console.log('[WA] Max QR retries reached.');
            qrDataUrl = null;
            return;
        }
        try {
            qrDataUrl = await QRCode.toDataURL(qr);
        } catch (err) {
            console.error('[WA] QR generation error:', err);
        }
    });

    c.on('ready', () => {
        console.log('[WA] Client is ready!');
        clientReady = true;
        isReconnecting = false;
        qrDataUrl = null;
        qrRetryCount = 0;
        reconnectAttempts = 0;
        lastConnectedAt = new Date().toISOString();
        clientInfo = {
            pushname: c.info?.pushname || 'Unknown',
            phone: c.info?.wid?.user || 'Unknown',
            platform: c.info?.platform || 'Unknown',
            connectedAt: lastConnectedAt,
        };
        console.log(`[WA] Connected as ${clientInfo.pushname} (${clientInfo.phone})`);
        writeSessionHealth('connected');
        startKeepAlive();
    });

    c.on('authenticated', () => {
        console.log('[WA] Authenticated. Session saved.');
        qrDataUrl = null;
        qrRetryCount = 0;
        reconnectAttempts = 0;
        writeSessionHealth('authenticated');
    });

    c.on('auth_failure', async (msg) => {
        console.error('[WA] Authentication failure:', msg);
        clientReady = false;
        clientInfo = null;
        qrRetryCount = 0;
        stopKeepAlive();
        writeSessionHealth('auth_failure');

        // Clear corrupted session and reinitialize
        const sessionDir = path.join(AUTH_DIR, `session-${SESSION_ID}`);
        try {
            if (fs.existsSync(sessionDir)) {
                fs.rmSync(sessionDir, { recursive: true, force: true });
                console.log('[WA] Corrupted session cleared.');
            }
        } catch (e) {
            console.error('[WA] Failed to clear session:', e.message);
        }

        setTimeout(async () => {
            console.log('[WA] Reinitializing for fresh QR scan...');
            try { await c.destroy().catch(() => {}); } catch (e) {}
            client = createClient();
            attachClientEvents(client);
            attachMessageHandler(client);
            client.initialize().catch(err => {
                console.error('[WA] Reinit failed:', err.message);
            });
        }, 5000);
    });

    c.on('disconnected', async (reason) => {
        console.log('[WA] Disconnected:', reason);
        clientReady = false;
        clientInfo = null;
        stopKeepAlive();
        writeSessionHealth('disconnected');

        if (isReconnecting) return;
        isReconnecting = true;

        try { await c.destroy().catch(() => {}); } catch (e) {}
        attemptReconnect();
    });

    c.on('change_state', (state) => {
        console.log(`[WA] State changed: ${state}`);
        if (state === 'CONFLICT' || state === 'UNLAUNCHED' || state === 'UNPAIRED') {
            writeSessionHealth(`state_${state.toLowerCase()}`);
        }
    });
}

// --- Reconnect ---
function attemptReconnect() {
    if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
        console.error(`[WA] Max reconnect attempts reached.`);
        isReconnecting = false;
        writeSessionHealth('reconnect_exhausted');
        return;
    }

    reconnectAttempts++;
    const delay = Math.min(5000 * Math.pow(2, reconnectAttempts - 1), 5 * 60 * 1000);
    console.log(`[WA] Reconnect attempt ${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS} in ${Math.round(delay / 1000)}s...`);

    setTimeout(async () => {
        try {
            if (client) {
                try { await client.destroy(); } catch (e) {}
            }
            client = createClient();
            attachClientEvents(client);
            attachMessageHandler(client);
            await client.initialize();
        } catch (err) {
            console.error(`[WA] Reconnect #${reconnectAttempts} failed:`, err.message);
            attemptReconnect();
        }
    }, delay);
}

// --- Keep-alive heartbeat ---
function startKeepAlive() {
    stopKeepAlive();
    keepAliveInterval = setInterval(async () => {
        if (!clientReady || !client) return;
        try {
            const state = await client.getState();
            if (state !== 'CONNECTED') {
                console.log(`[WA] Keep-alive: state is ${state}, reconnecting...`);
                clientReady = false;
                stopKeepAlive();
                try { await client.destroy().catch(() => {}); } catch (e) {}
                isReconnecting = true;
                attemptReconnect();
            } else {
                writeSessionHealth('connected');
            }
        } catch (err) {
            console.error('[WA] Keep-alive check failed:', err.message);
            clientReady = false;
            stopKeepAlive();
            try { await client.destroy().catch(() => {}); } catch (e) {}
            isReconnecting = true;
            attemptReconnect();
        }
    }, 3 * 60 * 1000);
}

function stopKeepAlive() {
    if (keepAliveInterval) {
        clearInterval(keepAliveInterval);
        keepAliveInterval = null;
    }
}

// --- Message Handler ---
function attachMessageHandler(c) {
    c.on('message', async (msg) => {
        if (msg.from === 'status@broadcast') return;

        const fromServer = msg.from.split('@')[1];
        if (fromServer !== 'c.us' && fromServer !== 'lid') return;

        // Resolve phone number
        let phone = null;
        if (fromServer === 'c.us') {
            phone = msg.from.split('@')[0];
        } else {
            try {
                const contact = await msg.getContact();
                phone = contact.number
                    ? String(contact.number).replace(/[^0-9]/g, '')
                    : null;
            } catch (e) {
                console.error('[WA] Could not resolve @lid contact:', e.message);
                return;
            }
        }

        if (!phone || !/^[1-9]\d{6,14}$/.test(phone)) return;

        const messageText = msg.body || '';
        const fromName = msg._data?.notifyName || null;
        const timestamp = msg.timestamp || Math.floor(Date.now() / 1000);

        console.log(`[WA] Incoming from ${phone}: "${messageText.substring(0, 50)}"`);

        // Send to CRM
        const result = await crmApi.sendIncoming({
            phone,
            message: messageText,
            name: fromName,
            timestamp: String(timestamp),
            media_type: msg.hasMedia ? msg.type : null,
            whatsapp_msg_id: msg.id?.id || null,
        });

        // Send replies back to WhatsApp
        if (result.messages && result.messages.length > 0) {
            for (const m of result.messages) {
                if (!m.text) continue;
                if (m.delay_ms > 0) {
                    await new Promise(resolve => setTimeout(resolve, m.delay_ms));
                }
                await c.sendMessage(msg.from, m.text);
                console.log(`[WA] Reply sent to ${phone}${m.delay_ms ? ` (after ${m.delay_ms}ms)` : ''}`);
            }
        } else if (result.reply) {
            await c.sendMessage(msg.from, result.reply);
            console.log(`[WA] Reply sent to ${phone}`);
        }
    });
}

// --- Public API ---

async function sendMessage(phone, message) {
    if (!clientReady || !client) {
        throw new Error('WhatsApp not connected');
    }
    const chatId = phone.replace(/[^0-9]/g, '') + '@c.us';
    const sent = await client.sendMessage(chatId, message);
    return {
        whatsapp_msg_id: sent.id?.id || null,
        timestamp: sent.timestamp,
    };
}

async function checkContact(phone) {
    if (!clientReady || !client) {
        throw new Error('WhatsApp not connected');
    }
    const cleanPhone = phone.replace(/[^0-9]/g, '');
    const contactId = cleanPhone + '@c.us';
    try {
        const isRegistered = await client.isRegisteredUser(contactId);
        let name = null;
        if (isRegistered) {
            try {
                const contact = await client.getContactById(contactId);
                name = contact.pushname || contact.name || null;
            } catch (e) {}
        }
        return { phone: cleanPhone, whatsapp_available: isRegistered, name };
    } catch (err) {
        console.error('[WA] Contact check error:', err.message);
        return { phone: cleanPhone, whatsapp_available: false, name: null };
    }
}

function getStatus() {
    const authExists = fs.existsSync(path.join(AUTH_DIR, `session-${SESSION_ID}`));
    const health = readSessionHealth();
    return {
        connected: clientReady,
        qr_available: !!qrDataUrl,
        info: clientInfo,
        session: SESSION_ID,
        session_saved: authExists,
        uptime: process.uptime(),
        reconnect_attempts: reconnectAttempts,
        is_reconnecting: isReconnecting,
        session_health: health,
    };
}

function getQr() {
    if (clientReady) return { connected: true, qr: null };
    if (!qrDataUrl) return { connected: false, qr: null, message: 'Waiting for QR...' };
    return { connected: false, qr: qrDataUrl };
}

async function logout() {
    try { await client.logout(); } catch (e) {
        console.log('[WA] Logout error (ignored):', e.message);
    }
    clientReady = false;
    clientInfo = null;
    qrDataUrl = null;
    qrRetryCount = 0;
    stopKeepAlive();
    try { await client.destroy(); } catch (e) {}

    const sessionDir = path.join(AUTH_DIR, `session-${SESSION_ID}`);
    if (fs.existsSync(sessionDir)) {
        fs.rmSync(sessionDir, { recursive: true, force: true });
        console.log('[WA] Session cleared.');
    }
}

async function restart() {
    clientReady = false;
    clientInfo = null;
    qrDataUrl = null;
    qrRetryCount = 0;
    stopKeepAlive();
    try { await client.destroy(); } catch (e) {}

    client = createClient();
    attachClientEvents(client);
    attachMessageHandler(client);
    await client.initialize();
}

// --- Initialize ---
function initialize() {
    client = createClient();
    attachClientEvents(client);
    attachMessageHandler(client);
    client.initialize().catch(err => {
        console.error('[WA] Initialize error:', err.message);
    });
}

module.exports = {
    initialize,
    sendMessage,
    checkContact,
    getStatus,
    getQr,
    logout,
    restart,
};
