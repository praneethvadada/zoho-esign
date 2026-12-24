export const up = [
  `CREATE TABLE zoho_sign_connections (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    account_id VARCHAR(100) NULL COMMENT 'Zoho account/org identifier when known',
    encrypted_refresh_token TEXT NOT NULL COMMENT 'AES-256-GCM, see services/crypto.service.js',
    data_center VARCHAR(16) NOT NULL,
    accounts_server VARCHAR(255) NOT NULL,
    environment ENUM('sandbox','production') NOT NULL,
    scopes VARCHAR(500) NULL,
    connection_status ENUM('connected','disconnected','error') NOT NULL DEFAULT 'connected',
    last_error VARCHAR(1000) NULL,
    connected_by BIGINT UNSIGNED NULL,
    last_verified_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_connections_status (connection_status),
    CONSTRAINT fk_connections_user FOREIGN KEY (connected_by) REFERENCES users (id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE zoho_webhook_events (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    event_hash CHAR(64) NOT NULL COMMENT 'SHA-256 of the raw body, used for de-duplication',
    zoho_request_id VARCHAR(64) NULL,
    operation_type VARCHAR(64) NULL,
    action_id VARCHAR(64) NULL,
    performed_by_email VARCHAR(255) NULL,
    performed_at DATETIME(3) NULL,
    payload JSON NOT NULL,
    processing_status ENUM('received','processed','ignored','failed') NOT NULL DEFAULT 'received',
    error VARCHAR(1000) NULL,
    received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    processed_at DATETIME(3) NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_webhook_event_hash (event_hash),
    KEY idx_webhook_request (zoho_request_id),
    KEY idx_webhook_status (processing_status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE notifications (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id BIGINT UNSIGNED NOT NULL,
    document_id BIGINT UNSIGNED NULL,
    type VARCHAR(50) NOT NULL,
    title VARCHAR(255) NOT NULL,
    message VARCHAR(1000) NOT NULL,
    is_read TINYINT(1) NOT NULL DEFAULT 0,
    read_at DATETIME NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_notifications_user (user_id, is_read, created_at),
    CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT fk_notifications_document FOREIGN KEY (document_id) REFERENCES documents (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

export const down = [
  'DROP TABLE IF EXISTS notifications',
  'DROP TABLE IF EXISTS zoho_webhook_events',
  'DROP TABLE IF EXISTS zoho_sign_connections',
];
