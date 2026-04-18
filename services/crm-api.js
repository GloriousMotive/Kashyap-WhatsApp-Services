/**
 * CRM API Service — Communicates with PHP CRM backend.
 *
 * Sends incoming WhatsApp messages to CRM for processing
 * (AI, workflows, automation) and receives replies.
 */

const CRM_API_URL = process.env.CRM_API_URL || 'https://crm.kashyapdigital.in';
const API_TOKEN = process.env.API_TOKEN || '';

class CrmApi {
    /**
     * Send incoming WhatsApp message to CRM for processing.
     *
     * POST {CRM_API_URL}/api/whatsapp/incoming
     *
     * @param {object} data - { phone, message, name, timestamp, media_type, whatsapp_msg_id }
     * @returns {Promise<object>} - { reply, messages[], ai_disabled, message_id }
     */
    async sendIncoming(data) {
        const url = `${CRM_API_URL}/api/whatsapp/incoming`;

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${API_TOKEN}`,
                },
                body: JSON.stringify(data),
            });

            if (!response.ok) {
                console.error(`[CRM-API] Incoming failed: HTTP ${response.status}`);
                return this._emptyResult();
            }

            const result = await response.json();
            return {
                success: result.success || false,
                reply: result.reply || null,
                messages: result.messages || [],
                ai_disabled: result.ai_disabled || false,
                message_id: result.message_id || null,
                is_new: result.is_new || false,
            };
        } catch (err) {
            console.error('[CRM-API] Incoming error:', err.message);
            return this._emptyResult();
        }
    }

    /**
     * Report message delivery status to CRM.
     *
     * @param {string} phone
     * @param {string} status - sent, delivered, read, failed
     * @param {string} whatsappMsgId
     */
    async reportStatus(phone, status, whatsappMsgId) {
        const url = `${CRM_API_URL}/api/whatsapp/message-status`;

        try {
            await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${API_TOKEN}`,
                },
                body: JSON.stringify({ phone, status, whatsapp_msg_id: whatsappMsgId }),
            });
        } catch (err) {
            console.error('[CRM-API] Status report error:', err.message);
        }
    }

    _emptyResult() {
        return {
            success: false,
            reply: null,
            messages: [],
            ai_disabled: false,
            message_id: null,
            is_new: false,
        };
    }
}

module.exports = new CrmApi();
