.PHONY: test check pages readme install shiny

test:
	node --test plugins/cas/test.mjs

check:
	for p in plugins/cas plugins/quarto plugins/tastefull plugins/bio; do \
		echo "=== Checking $$p ==="; \
		pi-roam plugin check "$$p"; \
	done

pages:
	node scripts/build-pages.mjs && Rscript -e 'litedown::fuse("site/index.Rmd", "docs/index.html")'

readme:
	quarto render README.qmd --to gfm && python3 -c "p=open('README.md').read().lstrip('\n'); open('README.md','w').write(p)"

install:
	pi-roam plugin install . --yes && pi-roam apply

shiny:
	Rscript -e 'options(shiny.autoreload = TRUE); shiny::runApp("profiles/bioroam/cases/trio-shiny", host = "127.0.0.1", port = 3838, launch.browser = FALSE)'
