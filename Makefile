.DEFAULT_GOAL := help
.PHONY: help test typecheck verify doctor clients consumption live

help: ## List targets
	@grep -E '^[a-z_]+:.*## ' $(MAKEFILE_LIST) | sed 's/:.*## /\t/'

test: ## Run the unit tests
	npm test

typecheck: ## tsc --noEmit
	npm run typecheck

verify: test typecheck ## Tests, typecheck, gitleaks when installed
	@if command -v gitleaks >/dev/null 2>&1; then gitleaks dir . --redact --no-banner; else echo "gitleaks not installed: skipped"; fi

doctor: ## Cluster health report (ARGS=...)
	node src/cli.ts doctor $(ARGS)

clients: ## Client counts report (ARGS=...)
	node src/cli.ts clients $(ARGS)

consumption: ## Consumption export report (ARGS=...)
	node src/cli.ts consumption $(ARGS)

live: ## Live proof against the key_rotation lab (needs the reader token)
	./scripts/live.sh
