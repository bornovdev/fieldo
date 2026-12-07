import crypto from 'node:crypto';

export interface PresignedUploadResult {
  uploadUrl: string | null;
  mode: 'S3_PRESIGNED' | 'OBJECT_STORAGE_NOT_CONFIGURED';
  expiresInSeconds: number;
}

export interface StoragePort {
  buildTenantObjectKey(params: { tenantId: string; entityType: string; entityId: string; extension: string }): string;
  createUploadUrl(objectKey: string, mimeType: string): Promise<PresignedUploadResult>;
  createDownloadUrl(objectKey: string): Promise<PresignedUploadResult>;
}

/**
 * Placeholder object storage adapter until S3/R2/MinIO bucket credentials are configured.
 * Generates strict tenant-prefixed object keys (never accepting client-supplied keys).
 */
export class PlaceholderObjectStorageAdapter implements StoragePort {
  buildTenantObjectKey(params: {
    tenantId: string;
    entityType: string;
    entityId: string;
    extension: string;
  }): string {
    const safeExt = params.extension.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'bin';
    const uuid = crypto.randomUUID();
    return `tenants/${params.tenantId}/${params.entityType.toLowerCase()}/${params.entityId}/${uuid}.${safeExt}`;
  }

  async createUploadUrl(_objectKey: string, _mimeType: string): Promise<PresignedUploadResult> {
    return {
      uploadUrl: null,
      mode: 'OBJECT_STORAGE_NOT_CONFIGURED',
      expiresInSeconds: 300,
    };
  }

  async createDownloadUrl(_objectKey: string): Promise<PresignedUploadResult> {
    return {
      uploadUrl: null,
      mode: 'OBJECT_STORAGE_NOT_CONFIGURED',
      expiresInSeconds: 300,
    };
  }
}
