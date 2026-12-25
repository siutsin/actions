.PHONY: lint-markdown
lint-markdown: ## Check Markdown files with markdownlint
	@echo "Checking Markdown files..."
	@markdownlint "**/*.md" --ignore node_modules/

.PHONY: lint-yaml
lint-yaml: ## Check workflows and actions with yamllint
	@echo "Checking YAML files..."
	@yamllint --strict .github/workflows/ */action.yaml

.PHONY: lint-zizmor
lint-zizmor: ## Run zizmor audit on workflows and actions
	@echo "Running zizmor audit..."
	@zizmor --no-config --strict-collection --min-severity high .

.PHONY: test-actions
test-actions: ## Run the test script of each action
	@echo "Testing actions..."
	@set -e; for t in */test.sh; do echo "$$t"; "./$$t"; done

.PHONY: test
test: lint-markdown lint-yaml lint-zizmor test-actions
	@echo "All validation and quality checks passed!"
