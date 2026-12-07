import { logger } from '../../foundation/observability/logger.js';
import type {
  WhatsAppDispatchResult,
  WhatsAppGatewayPort,
  WhatsAppSendDocumentCommand,
  WhatsAppSendTemplateCommand,
  WhatsAppSendTextCommand,
} from './whatsapp.port.js';

/**
 * Placeholder adapter used while the separate external WhatsApp API application
 * is pending integration.
 *
 * Per FIELDO.md §18.1 & §25.2: never fabricates SENT or DELIVERED statuses.
 */
export class PlaceholderWhatsAppGatewayAdapter implements WhatsAppGatewayPort {
  async sendTextMessage(cmd: WhatsAppSendTextCommand): Promise<WhatsAppDispatchResult> {
    logger.info(
      { tenantId: cmd.tenantId, correlationId: cmd.correlationId },
      'TODO-WA-1: External WhatsApp API not connected; text message recorded as PENDING_PROVIDER_INTEGRATION',
    );
    return {
      status: 'PENDING_PROVIDER_INTEGRATION',
      providerMessageId: null,
      notice: 'External WhatsApp API integration is pending setup.',
    };
  }

  async sendTemplateMessage(cmd: WhatsAppSendTemplateCommand): Promise<WhatsAppDispatchResult> {
    logger.info(
      { tenantId: cmd.tenantId, templateName: cmd.templateName, correlationId: cmd.correlationId },
      'TODO-WA-1: External WhatsApp API not connected; template message recorded as PENDING_PROVIDER_INTEGRATION',
    );
    return {
      status: 'PENDING_PROVIDER_INTEGRATION',
      providerMessageId: null,
      notice: 'External WhatsApp API integration is pending setup.',
    };
  }

  async sendDocumentMessage(cmd: WhatsAppSendDocumentCommand): Promise<WhatsAppDispatchResult> {
    logger.info(
      { tenantId: cmd.tenantId, filename: cmd.filename, correlationId: cmd.correlationId },
      'TODO-WA-1: External WhatsApp API not connected; document message recorded as PENDING_PROVIDER_INTEGRATION',
    );
    return {
      status: 'PENDING_PROVIDER_INTEGRATION',
      providerMessageId: null,
      notice: 'External WhatsApp API integration is pending setup; share PDF/secure link manually.',
    };
  }
}

// TODO-WA-1: Implement ExternalWhatsAppApiAdapter calling WHATSAPP_API_BASE_URL endpoints.
// TODO-WA-2: Wire POST /api/v1/webhooks/whatsapp with HMAC verification and phone_number_id tenant routing.
