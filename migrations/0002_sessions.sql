-- 阶段 2：浏览器登录会话表
-- 令牌以 AES-256-GCM 密文（v1.<iv>.<ciphertext>，purpose=session-tokens）存储，不落明文
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  idp_sub_pair TEXT NOT NULL,
  tokens_encrypted TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_idp_sub_pair ON sessions (idp_sub_pair);
