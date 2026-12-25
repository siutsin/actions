.PHONY: lint-markdown
lint-markdown: ## Check Markdown files with rumdl
	@echo "Checking Markdown files..."
	@rumdl check --no-cache .

.PHONY: lint-yaml
lint-yaml: ## Check workflows and actions with ryl
	@echo "Checking YAML files..."
	@ryl check --strict .github/workflows/ */action.yaml

.PHONY: lint-zizmor
lint-zizmor: ## Run zizmor audit on workflows and actions
	@echo "Running zizmor audit..."
	@zizmor --no-config --strict-collection --min-severity high .

.PHONY: test-actions
test-actions: ## Run the tests of the actions
	@echo "Testing actions..."
	@node --test "*/*.test.js"

.PHONY: test
test: lint-markdown lint-yaml lint-zizmor test-actions
	@echo "All validation and quality checks passed!"
