.PHONY: test check readme install shiny

test:
	node --test plugins/cas/test.mjs

check:
	for p in plugins/cas plugins/quarto plugins/tastefull plugins/bio; do \
		echo "=== Checking $$p ==="; \
		pi-roam plugin check "$$p"; \
	done

readme:
	quarto render README.qmd --to gfm

install:
	pi-roam plugin install . --yes && pi-roam apply

shiny:
	Rscript -e 'options(shiny.autoreload = TRUE); shiny::runApp("profiles/bioroam/cases/trio-shiny", host = "127.0.0.1", port = 3838, launch.browser = FALSE)'
