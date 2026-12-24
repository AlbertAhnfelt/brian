import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import type { AnalyticsConfig } from '@brian/shared';

declare global {
	interface Env {
		/** Injected by OAuthProvider into the default handler. */
		OAUTH_PROVIDER: OAuthHelpers;
	}

	/** Optional secrets, which `wrangler types` doesn't know about (see .dev.vars.example). */
	interface __BaseEnv_Env extends AnalyticsConfig {
		/** For deleting people from PostHog: a personal API key with the scope person:write. */
		POSTHOG_PRIVATE_KEY?: string;
		POSTHOG_PROJECT_ID?: string;
	}
}
