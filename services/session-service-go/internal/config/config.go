package config

import (
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
)

// Config holds all configuration for the session service.
type Config struct {
	// Server
	Port  int
	Debug bool

	// Database
	DatabaseURL string

	// Auth / JWT
	AuthJWKSURL string
	// AuthTokenVersionURL is auth-service's token-version lookup; the JWT
	// validator asks it so revoked tokens stop working before they expire.
	AuthTokenVersionURL string
	JWTIssuer           string
	JWTAudience         string
	AuthCookieName      string

	// CORS
	AllowedOrigins []string

	// RetentionChatDays is the chat window of internal/retention (RETENTION_CHAT_DAYS, chart retention.chatDays;
	// 0 keeps the chats).
	RetentionChatDays int
}

// Load reads configuration from environment variables.
func Load() Config {
	return Config{
		Port:  pkgconfig.GetEnvInt("PORT", 8003),
		Debug: pkgconfig.GetEnvBool("DEBUG", false),

		DatabaseURL: pkgconfig.GetEnv("DATABASE_URL", "postgres://kubeast:password@localhost:5432/kubeast?sslmode=disable"),

		AuthJWKSURL:         pkgconfig.GetEnv("AUTH_JWKS_URL", "http://auth-service:8004/api/v1/auth/jwks.json"),
		AuthTokenVersionURL: pkgconfig.GetEnv("AUTH_TOKEN_VERSION_URL", "http://auth-service:8004/api/v1/auth/internal/token-version"),
		JWTIssuer:           pkgconfig.GetEnv("JWT_ISSUER", "kubeast-auth"),
		JWTAudience:         pkgconfig.GetEnv("JWT_AUDIENCE", "kubeast"),
		AuthCookieName:      pkgconfig.GetEnv("AUTH_COOKIE_NAME", "kubeast.token"),

		AllowedOrigins: pkgconfig.LookupEnvList("ALLOWED_ORIGINS", "http://localhost:3000,http://localhost:5173"),

		RetentionChatDays: pkgconfig.GetEnvInt("RETENTION_CHAT_DAYS", 0),
	}
}

// DatabaseURLForPgx converts SQLAlchemy-style URL to pgx-compatible URL.
// Python uses "postgresql+asyncpg://..." but pgx expects "postgres://..."
func (c Config) DatabaseURLForPgx() string {
	url := c.DatabaseURL
	// Strip SQLAlchemy driver prefixes
	for _, prefix := range []string{"postgresql+asyncpg://", "postgresql+psycopg2://", "postgresql://"} {
		if len(url) > len(prefix) && url[:len(prefix)] == prefix {
			return "postgres://" + url[len(prefix):]
		}
	}
	return url
}
