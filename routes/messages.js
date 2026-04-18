/**
 * Message Routes — Send messages, get status
 *
 * POST /api/send          - Send a WhatsApp message
 * GET  /api/status        - Get connection status
 * GET  /api/qr            - Get QR code for authentication
 * POST /api/logout        - Logout and clear session
 * POST /api/restart       - Restart WhatsApp client
 */

const express = require('express');
const router = express.Router();
const whatsapp = require('../services/whatsapp');

/**
 * POST /api/send
 * Body: { phone: "9876543210", message: "Hello" }
 */
router.post('/send', async (req, res) => {
    const { phone, message } = req.body;

    if (!phone || !message) {
        return res.status(400).json({
            success: false,
            error: 'Phone and message are required',
        });
    }

    try {
        const result = await whatsapp.sendMessage(phone, message);
        res.json({
            success: true,
            data: result,
        });
    } catch (err) {
        console.error('[API] Send error:', err.message);
        res.status(503).json({
            success: false,
            error: err.message,
        });
    }
});

/**
 * GET /api/status
 */
router.get('/status', (req, res) => {
    res.json({
        success: true,
        data: whatsapp.getStatus(),
    });
});

/**
 * GET /api/qr
 */
router.get('/qr', (req, res) => {
    res.json({
        success: true,
        data: whatsapp.getQr(),
    });
});

/**
 * POST /api/logout
 */
router.post('/logout', async (req, res) => {
    try {
        await whatsapp.logout();
        res.json({
            success: true,
            message: 'Logged out — QR scan required on next connect.',
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * POST /api/restart
 */
router.post('/restart', async (req, res) => {
    try {
        await whatsapp.restart();
        res.json({
            success: true,
            message: 'WhatsApp client restarting...',
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
