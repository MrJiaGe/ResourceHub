// S3 后端相关类型定义
export interface BackendInput {
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  /** 创建时必填；更新时省略表示保留现有凭据 */
  secretAccessKey?: string;
  pathStyle: boolean;
  enabled?: boolean;
}

export interface BackendRecord {
  id: string;
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretEncrypted: string;
  revision: number;
  pathStyle: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 对外返回的后端信息：永不包含 Secret */
export interface BackendSummary {
  id: string;
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  pathStyle: boolean;
  enabled: boolean;
  hasSecret: true;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  status?: number;
  message: string;
}
