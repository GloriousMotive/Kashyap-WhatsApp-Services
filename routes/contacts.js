/**
 * Contact Routes — Check WhatsApp availability
 *
 * POST /api/contact-check  - Check if phone number is on WhatsApp
 * POST /api/contacts-bulk   - Bulk check multiple numbers
 */

const express = require('express');
const router = express.Router();
const whatsapp = require('../services/whatsapp');

/**
 * POST /api/contact-check
 * Body: { phone: "9876543210" }
 * Response: { phone, whatsapp_available, name }
 */
router.post('/contact-check', async (req, res) => {
    const { phone } = req.body;

    if (!phone) {
        return res.status(400).json({
            success: false,
            error: 'Phone is required',
        });
    }

    try {
        const result = await whatsapp.checkContact(phone);
        res.json({
            success: true,
            data: result,
        });
    } catch (err) {
        console.error('[API] Contact check error:', err.message);
        res.status(503).json({
            success: false,
            error: err.message,
        });
    }
});

/**
 * POST /api/contacts-bulk
 * Body: { phones: ["9876543210", "9876543211", ...] }
 * Response: { results: [{ phone, whatsapp_available, name }, ...] }
 */
router.post('/contacts-bulk', async (req, res) => {
    const { phones } = req.body;

    if (!phones || !Array.isArray(phones) || phones.length === 0) {
        return res.status(400).json({
            success: false,
            error: 'phones array is required',
        });
    }

    // Limit to 50 per request to avoid timeouts
    const batch = phones.slice(0, 50);
    const results = [];

    for (const phone of batch) {
        try {
            const result = await whatsapp.checkContact(phone);
            results.push(result);
        } catch (err) {
            results.push({ phone, whatsapp_available: false, name: null });
        }
    }

    res.json({
        success: true,
        data: { results, checked: results.length, total: phones.length },
    });
});

module.exports = router;
