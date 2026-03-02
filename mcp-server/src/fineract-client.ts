import axios, { AxiosInstance, AxiosRequestConfig } from 'axios';

export interface FineractConfig {
  baseUrl: string;
  tenantId: string;
  username: string;
  password: string;
  oauthEnabled?: boolean;
  oauthToken?: string;
}

export interface ApiResponse<T = unknown> {
  data: T;
  status: number;
  success: boolean;
  error?: string;
}

export class FineractClient {
  private client: AxiosInstance;
  private config: FineractConfig;

  constructor(config: FineractConfig) {
    this.config = config;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'Fineract-Platform-TenantId': config.tenantId,
    };

    if (config.oauthEnabled && config.oauthToken) {
      headers['Authorization'] = `Bearer ${config.oauthToken}`;
    } else {
      const encoded = Buffer.from(`${config.username}:${config.password}`).toString('base64');
      headers['Authorization'] = `Basic ${encoded}`;
    }

    this.client = axios.create({
      baseURL: config.baseUrl,
      headers,
      timeout: 30000,
    });
  }

  async get<T = unknown>(path: string, params?: Record<string, unknown>): Promise<ApiResponse<T>> {
    try {
      const response = await this.client.get<T>(path, { params });
      return { data: response.data, status: response.status, success: true };
    } catch (err) {
      return this.handleError(err);
    }
  }

  async post<T = unknown>(path: string, body?: unknown, params?: Record<string, unknown>): Promise<ApiResponse<T>> {
    try {
      const config: AxiosRequestConfig = params ? { params } : {};
      const response = await this.client.post<T>(path, body, config);
      return { data: response.data, status: response.status, success: true };
    } catch (err) {
      return this.handleError(err);
    }
  }

  async put<T = unknown>(path: string, body?: unknown): Promise<ApiResponse<T>> {
    try {
      const response = await this.client.put<T>(path, body);
      return { data: response.data, status: response.status, success: true };
    } catch (err) {
      return this.handleError(err);
    }
  }

  async delete<T = unknown>(path: string, params?: Record<string, unknown>): Promise<ApiResponse<T>> {
    try {
      const response = await this.client.delete<T>(path, { params });
      return { data: response.data, status: response.status, success: true };
    } catch (err) {
      return this.handleError(err);
    }
  }

  private handleError(err: unknown): ApiResponse<never> {
    if (axios.isAxiosError(err)) {
      const status = err.response?.status ?? 0;
      const errData = err.response?.data as Record<string, unknown> | undefined;
      const message = (errData?.developerMessage as string)
        ?? (errData?.defaultUserMessage as string)
        ?? err.message;
      return { data: undefined as never, status, success: false, error: message };
    }
    return { data: undefined as never, status: 0, success: false, error: String(err) };
  }

  /** Convenience: format date to Fineract standard */
  static formatDate(date: Date | string): string {
    const d = typeof date === 'string' ? new Date(date) : date;
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' });
  }

  static get dateFormat(): string {
    return 'dd MMMM yyyy';
  }

  static get locale(): string {
    return 'en';
  }
}

export function createClientFromEnv(): FineractClient {
  const config: FineractConfig = {
    baseUrl: process.env.FINERACT_BASE_URL ?? 'https://localhost/fineract-provider/api/v1',
    tenantId: process.env.FINERACT_TENANT_ID ?? 'default',
    username: process.env.FINERACT_USERNAME ?? 'mifos',
    password: process.env.FINERACT_PASSWORD ?? 'password',
    oauthEnabled: process.env.FINERACT_OAUTH_ENABLED === 'true',
    oauthToken: process.env.FINERACT_OAUTH_TOKEN,
  };
  return new FineractClient(config);
}
