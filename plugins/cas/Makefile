.PHONY: test check readme

test:
	node --test test.mjs

check:
	pi-roam plugin check .

readme:
	quarto render README.qmd --to gfm
