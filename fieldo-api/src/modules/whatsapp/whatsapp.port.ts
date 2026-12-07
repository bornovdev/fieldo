export interface WhatsAppSendTextCommand {
  tenantId: string;
  phoneNumberId: string;
  recipientPhoneE164: string;
  body: string;
  correlationId?: string;
}

export interface WhatsAppSendTemplateCommand {
  tenantId: string;
  phoneNumberId: string;
  recipientPhoneE164: string;
  templateName: string;
  languageCode: string;
  variables: Record<string, string>;
  correlationId?: string;
}

export interface WhatsAppSendDocumentCommand {
  tenantId: string;
  phoneNumberId: string;
  recipientPhoneE164: string;
  documentUrl: string;
  filename: string;
  caption?: string;
  correlationId?: string;
}

export interface WhatsAppDispatchResult {
  status: 'PENDING_PROVIDER_INTEGRATION' | 'QUEUED';
  providerMessageId: string | null;
  notice: string;
}

/**
 * Port for dispatching outbound WhatsApp messages via the separate external
 * WhatsApp API application.
 */
export interface WhatsAppGatewayPort {
  sendTextMessage(cmd: WhatsAppSendTextCommand): Promise<WhatsAppDispatchResult>;
  sendTemplateMessage(cmd: WhatsAppSendTemplateCommand): Promise<WhatsAppDispatchResult>;
  sendDocumentMessage(cmd: WhatsAppSendDocumentCommand): Promise<WhatsAppDispatchResult>;
}
