declare global {
	namespace App {
		interface Platform {
			env: {
				SUPABASE_URL: string;
				SUPABASE_SERVICE_ROLE_KEY: string;
				RESEND_API_KEY: string;
				MAIL_OD: string;
				MAIL_OPIEKUN: string;
				GUS_API_KEY: string;
				ASSETS: { fetch: typeof fetch };
				/**
				 * Workers Rate Limiting — wrangler.jsonc → ratelimits. Opcjonalne:
				 * projekt Cloudflare Pages (produkcja) tych bindingów nie ma.
				 */
				LIMIT_WNIOSKI_IP?: import('$lib/serwer/ochrona').Limiter;
				LIMIT_WNIOSKI_ADRESAT?: import('$lib/serwer/ochrona').Limiter;
				LIMIT_GUS_IP?: import('$lib/serwer/ochrona').Limiter;
			};
			caches: CacheStorage & { default: Cache };
		}
	}
}

export {};
