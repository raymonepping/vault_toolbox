.DEFAULT_GOAL := help
# Port make open points at; match it to make serve ARGS="--port N" when you change that.
VTBX_PORT ?= 18860
LICENSE_ENV ?= .env
.PHONY: test-vault-up test-vault-down e2e help test typecheck verify doctor clients consumption live serve open ui-install ui-build ui-dev ui-typecheck ui-test

help: ## List targets
	@grep -E '^[a-z0-9_-]+:.*## ' $(MAKEFILE_LIST) | sed 's/:.*## /\t/'

test: ## Run the unit tests
	npm test

typecheck: ## tsc --noEmit
	npm run typecheck

verify: test typecheck ## Tests, typecheck, shellcheck and gitleaks when installed
	@if command -v shellcheck >/dev/null 2>&1; then shellcheck scripts/*.sh && echo "shellcheck: scripts clean"; else echo "shellcheck not installed: skipped"; fi
	@if command -v gitleaks >/dev/null 2>&1; then gitleaks dir . --redact --no-banner; else echo "gitleaks not installed: skipped"; fi

doctor: ## Cluster health report (ARGS=...)
	node src/cli.ts doctor $(ARGS)

clients: ## Client counts report (ARGS=...)
	node src/cli.ts clients $(ARGS)

consumption: ## Consumption export report (ARGS=...)
	node src/cli.ts consumption $(ARGS)

live: ## Live proof against the key_rotation lab (needs the reader token)
	./scripts/live.sh

serve: ## Local API on 127.0.0.1:18860 (ARGS=...)
	node src/cli.ts serve $(ARGS)

open: ## macOS: copy the sign-in key to the clipboard and open the login page (VTBX_PORT=18860)
	pbcopy < .secrets/serve-token && open http://127.0.0.1:$(VTBX_PORT)/login

ui-install: ## Install the UI packages into ui/node_modules
	cd ui && npm ci --no-fund --no-audit

ui-build: ## Build the UI into ui/.output/public (served by make serve)
	cd ui && COPYFILE_DISABLE=1 npx nuxt generate

ui-dev: ## Local development only: serve on 18860 (--dev-ui-port 18861) plus the UI dev server on 18861
	@node src/cli.ts serve --dev-ui-port 18861 $(ARGS) & pid=$$!; trap 'kill $$pid 2>/dev/null' EXIT INT TERM; cd ui && npm run dev

ui-typecheck: ## vue-tsc over the UI (nuxt typecheck)
	cd ui && npx nuxt typecheck

ui-test: ui-typecheck ui-build ## Typecheck, build, then Playwright UI tests and axe scan against fake labs on 18862
	cd ui && npx playwright test

test-vault-up: ## Start the throwaway Vault Enterprise vtbx-vault on 18870 (LICENSE_ENV=path/to/.env)
	LICENSE_ENV=$(LICENSE_ENV) ./scripts/test-vault.sh up

test-vault-down: ## Remove vtbx-vault, its root token file and CA
	./scripts/test-vault.sh down

e2e: ## add, reader, check against the throwaway Vault (LICENSE_ENV=..., KEEP=1 keeps it)
	LICENSE_ENV=$(LICENSE_ENV) KEEP=$(KEEP) ./scripts/e2e.sh
